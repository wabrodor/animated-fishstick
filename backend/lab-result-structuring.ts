import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { LabDocument, LabResult, Patient } from './models.js';
import { env, medicalDocumentStructuring } from './config.js';
import { extractLabCandidatesWithProviderDetailed, type LabExtractionCandidate } from './lab-ai-extraction.js';
import { enqueueOutboxEvent } from './outbox.js';

export const LAB_RESULT_PARSER_VERSION = 3;
const LAB_EXTRACTION_PROMPT_VERSION = 'lab-extraction-v2';
const LAB_EXTRACTION_SCHEMA_VERSION = 'lab-candidate-v1';
const PROCESSING_LEASE_MS = 10 * 60 * 1000;

async function enqueueStructuredResults(document: { _id: unknown; clinicOrganizationId: unknown; patientId: unknown; apexcareOrganizationId: unknown }, processingVersion: number) {
  await enqueueOutboxEvent({
    organizationId: String(document.clinicOrganizationId),
    eventKey: `LAB_RESULTS_STRUCTURED:${String(document._id)}:v${LAB_RESULT_PARSER_VERSION}:p${processingVersion}`,
    eventType: 'LAB_RESULTS_STRUCTURED',
    aggregateType: 'LabDocument',
    aggregateId: String(document._id),
    payload: { documentId: String(document._id), patientId: String(document.patientId), clinicOrganizationId: String(document.clinicOrganizationId), apexcareOrganizationId: String(document.apexcareOrganizationId), processingVersion },
  });
}

const KNOWN_TESTS = [
  { canonical: 'HBA1C', aliases: ['HBA1C', 'HB A1C', 'GLYCATED HEMOGLOBIN', 'GLYCOSYLATED HEMOGLOBIN'] },
  { canonical: 'FASTING_GLUCOSE', aliases: ['FASTING GLUCOSE', 'FASTING BLOOD SUGAR', 'FBS'] },
  { canonical: 'GLUCOSE', aliases: ['GLUCOSE', 'BLOOD GLUCOSE', 'BLOOD SUGAR'] },
  { canonical: 'CREATININE', aliases: ['CREATININE'] },
  { canonical: 'UREA', aliases: ['UREA', 'BLOOD UREA'] },
  { canonical: 'HEMOGLOBIN', aliases: ['HEMOGLOBIN', 'HB'] },
  { canonical: 'WBC', aliases: ['WBC', 'TOTAL LEUCOCYTE COUNT', 'WHITE BLOOD CELL COUNT'] },
  { canonical: 'PLATELET_COUNT', aliases: ['PLATELET COUNT', 'PLATELETS', 'PLATELET'] },
  { canonical: 'TOTAL_CHOLESTEROL', aliases: ['TOTAL CHOLESTEROL', 'CHOLESTEROL TOTAL'] },
  { canonical: 'LDL', aliases: ['LDL', 'LDL CHOLESTEROL'] },
  { canonical: 'HDL', aliases: ['HDL', 'HDL CHOLESTEROL'] },
  { canonical: 'TRIGLYCERIDES', aliases: ['TRIGLYCERIDES', 'TRIGLYCERIDE'] },
  { canonical: 'TSH', aliases: ['TSH', 'THYROID STIMULATING HORMONE'] },
  { canonical: 'ALT', aliases: ['ALT', 'SGPT', 'ALANINE AMINOTRANSFERASE'] },
  { canonical: 'AST', aliases: ['AST', 'SGOT', 'ASPARTATE AMINOTRANSFERASE'] },
] as const;

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findTest(line: string) {
  const normalized = normalizeName(line);
  const matches = KNOWN_TESTS.flatMap((test) => test.aliases.map((alias) => ({ test, alias })))
    .filter(({ alias }) => new RegExp(`(?:^|\\b)${escapeRegExp(alias)}(?:\\b|$)`, 'i').test(normalized))
    .sort((a, b) => b.alias.length - a.alias.length);
  return matches[0] ?? null;
}

function parseNumber(value: string): number | undefined {
  const normalized = value.replace(/,/g, '').trim();
  const match = normalized.match(/^-?\d+(?:\.\d+)?$/);
  return match ? Number(normalized) : undefined;
}

function parseReferenceRange(value: string): { low?: number; high?: number; text?: string } {
  const match = value.match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(-?\d+(?:\.\d+)?)/i);
  if (!match) return {};
  return { low: Number(match[1]), high: Number(match[2]), text: match[0].replace(/\s+/g, ' ').trim() };
}

function abnormalFlag(value: number | undefined, low: number | undefined, high: number | undefined, explicit?: string) {
  if (explicit) {
    const flag = explicit.toUpperCase();
    if (flag === 'H' || flag === 'HIGH') return 'HIGH' as const;
    if (flag === 'L' || flag === 'LOW') return 'LOW' as const;
  }
  if (value === undefined) return 'UNKNOWN' as const;
  if (low !== undefined && value < low) return 'LOW' as const;
  if (high !== undefined && value > high) return 'HIGH' as const;
  if (low !== undefined || high !== undefined) return 'NORMAL' as const;
  return 'UNKNOWN' as const;
}

function parseLine(line: string, occurrence: number) {
  const found = findTest(line);
  if (!found) return null;

  const alias = found.alias;
  const afterName = line.slice(line.toUpperCase().indexOf(alias) + alias.length).trim().replace(/^[:=|-]+\s*/, '');
  const valueMatch = afterName.match(/^([<>]=?\s*)?(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(.*)$/);
  if (!valueMatch) return null;

  const comparator = valueMatch[1]?.trim().replace(/\s+/g, '') ?? '';
  const value = comparator ? undefined : parseNumber(valueMatch[2]);
  if (!comparator && value === undefined) return null;
  let rest = valueMatch[3].trim();
  const valueText = `${comparator}${valueMatch[2]}`;
  let explicitFlag: string | undefined;
  const flagMatch = rest.match(/(?:^|\s)(HIGH|LOW|H|L)\s*$/i);
  if (flagMatch) {
    explicitFlag = flagMatch[1];
    rest = rest.slice(0, flagMatch.index).trim();
  }

  const rangeMatch = rest.match(/(?:^|\s)(-?\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(-?\d+(?:\.\d+)?)(?:\s|$)/i);
  let referenceLow: number | undefined;
  let referenceHigh: number | undefined;
  let referenceRangeText: string | undefined;
  if (rangeMatch) {
    referenceLow = Number(rangeMatch[1]);
    referenceHigh = Number(rangeMatch[2]);
    referenceRangeText = `${rangeMatch[1]}-${rangeMatch[2]}`;
    rest = `${rest.slice(0, rangeMatch.index)} ${rest.slice((rangeMatch.index ?? 0) + rangeMatch[0].length)}`.trim();
  }

  const unitMatch = rest.match(/^([a-zA-Z%µμ/][a-zA-Z0-9%µμ/._^-]*)/);
  const unit = unitMatch?.[1];
  const flag = abnormalFlag(value, referenceLow, referenceHigh, explicitFlag);
  const sourceText = line.trim().slice(0, 1000);
  return {
    normalizedTestName: found.test.canonical,
    testName: found.alias.replace(/\b\w/g, (c) => c.toUpperCase()),
    ...(value !== undefined ? { valueNumber: value } : {}),
    valueText,
    unit,
    referenceLow,
    referenceHigh,
    referenceRangeText,
    abnormalFlag: flag,
    sourceText,
    extractionConfidence: referenceLow !== undefined || referenceHigh !== undefined || unit ? 0.98 : 0.9,
    occurrence,
  };
}

function splitCandidateLines(extractedText: string): string[] {
  const sourceLines = extractedText.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const aliases = KNOWN_TESTS.flatMap((test) => test.aliases)
    .sort((a, b) => b.length - a.length);
  const aliasPattern = new RegExp(
    `(?:^|\\s)(${aliases.map(escapeRegExp).join('|')})(?=\\s*[:=\\-]?\\s*(?:[<>]\\s*)?-?\\d)`,
    'ig',
  );
  const candidates: string[] = [];

  for (const sourceLine of sourceLines) {
    const matches = [...sourceLine.matchAll(aliasPattern)];
    if (matches.length <= 1) {
      candidates.push(sourceLine);
      continue;
    }

    for (let index = 0; index < matches.length; index += 1) {
      const start = matches[index].index ?? 0;
      const end = index + 1 < matches.length
        ? (matches[index + 1].index ?? sourceLine.length)
        : sourceLine.length;
      const candidate = sourceLine.slice(start, end).trim();
      if (candidate) candidates.push(candidate);
    }
  }

  return candidates;
}

export function parseStructuredLabResults(extractedText: string) {
  const lines = splitCandidateLines(extractedText);
  const occurrences = new Map<string, number>();
  const results: Array<NonNullable<ReturnType<typeof parseLine>>> = [];
  for (const line of lines) {
    const base = parseLine(line, 0);
    if (!base) continue;
    const occurrence = occurrences.get(base.normalizedTestName) ?? 0;
    occurrences.set(base.normalizedTestName, occurrence + 1);
    results.push({ ...base, occurrence });
  }
  return results;
}

export async function claimLabResultStructuring(documentId: string, now = new Date(), processingVersion = 1) {
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const generationFilter = processingVersion === 1 ? { $or: [{ processingVersion: 1 }, { processingVersion: { $exists: false } }] } : { processingVersion };
  return LabDocument.findOneAndUpdate(
    {
      _id: documentId,
      $and: [generationFilter],
      extractionStatus: 'COMPLETED',
      $or: [
        { structuringStatus: { $in: ['NOT_STARTED', 'FAILED'] } },
        { structuringStatus: 'PROCESSING', structuringStartedAt: { $lte: staleBefore } },
      ],
    },
    { $set: { structuringStatus: 'PROCESSING', structuringStartedAt: now, structuringError: undefined, processingStage: 'AI_EXTRACTION' }, $inc: { processingAttempts: 1 } },
    { new: true },
  ).lean();
}

type PersistableLabCandidate = {
  testName: string;
  normalizedTestName: string;
  valueNumber?: number;
  valueText: string;
  unit?: string;
  referenceLow?: number;
  referenceHigh?: number;
  referenceRangeText?: string;
  abnormalFlag: 'HIGH' | 'LOW' | 'NORMAL' | 'UNKNOWN';
  sourceText: string;
  sourcePage?: number;
  extractionConfidence: number;
  occurrence: number;
  extractionMethod: 'DETERMINISTIC_RULES' | 'DEEPSEEK';
};

function stableAiResultSuffix(candidate: PersistableLabCandidate): string {
  const source = candidate.sourceText.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return createHash('sha256')
    .update(`${candidate.normalizedTestName}:${source}`)
    .digest('hex')
    .slice(0, 24);
}

function resultKeyFor(documentId: unknown, candidate: PersistableLabCandidate, processingVersion: number): string {
  const prefix = `${String(documentId)}:${LAB_RESULT_PARSER_VERSION}:p${processingVersion}`;
  if (candidate.extractionMethod === 'DEEPSEEK') {
    // A source-derived key remains stable when the provider changes output ordering on retry.
    return `${prefix}:AI:${candidate.normalizedTestName}:${stableAiResultSuffix(candidate)}`;
  }
  return `${prefix}:${candidate.normalizedTestName}:${candidate.occurrence}`;
}

async function persistLabCandidates(
  document: { _id: Types.ObjectId; clinicOrganizationId: Types.ObjectId; patientId: Types.ObjectId; apexcareOrganizationId: Types.ObjectId },
  candidates: PersistableLabCandidate[],
  processingVersion: number,
): Promise<number> {
  if (candidates.length === 0) return 0;
  const operations = candidates.map((result) => {
    const resultKey = resultKeyFor(document._id, result, processingVersion);
    return {
      updateOne: {
        filter: { organizationId: document.clinicOrganizationId, resultKey },
        update: {
          $setOnInsert: {
            organizationId: document.clinicOrganizationId,
            apexcareOrganizationId: document.apexcareOrganizationId,
            patientId: document.patientId,
            labDocumentId: document._id,
            testName: result.testName,
            normalizedTestName: result.normalizedTestName,
            valueNumber: result.valueNumber,
            valueText: result.valueText,
            unit: result.unit,
            referenceLow: result.referenceLow,
            referenceHigh: result.referenceHigh,
            referenceRangeText: result.referenceRangeText,
            abnormalFlag: result.abnormalFlag,
            sourceText: result.sourceText,
            sourcePage: result.sourcePage,
            extractionConfidence: result.extractionConfidence,
            extractionMethod: result.extractionMethod,
            extractionModel: result.extractionMethod === 'DEEPSEEK' ? medicalDocumentStructuring.model : undefined,
            parserVersion: LAB_RESULT_PARSER_VERSION,
            resultKey,
          },
        },
        upsert: true,
      },
    };
  });
  await LabResult.bulkWrite(operations, { ordered: false });
  return candidates.length;
}

function isManualReviewRejection(code: string): boolean {
  return code !== 'LAB_EXTRACTION_DUPLICATE_CANDIDATE';
}

export async function processLabResultStructuring(documentId: string, now = new Date(), processingVersion = 1) {
  const document = await claimLabResultStructuring(documentId, now, processingVersion);
  if (!document) {
    const completed = await LabDocument.findOne({ _id: documentId, ...(processingVersion === 1 ? { $or: [{ processingVersion: 1 }, { processingVersion: { $exists: false } }] } : { processingVersion }), extractionStatus: 'COMPLETED', structuringStatus: 'COMPLETED' }).select('_id clinicOrganizationId patientId apexcareOrganizationId').lean();
    if (completed) await enqueueStructuredResults(completed, processingVersion);
    return { processed: false, idempotent: true };
  }

  let persistedResultCount = 0;
  try {
    const extractedText = document.extractedText ?? '';
    const ocrLines = (document.ocrLines ?? []).map((line) => ({
      text: line.text,
      ...(line.confidence != null ? { confidence: line.confidence } : {}),
      page: line.page ?? 1,
    }));

    // Persist deterministic results before calling the external provider. Provider
    // failure must not discard independently extracted, source-grounded candidates.
    const deterministicResults = parseStructuredLabResults(extractedText);
    const deterministicCandidates: PersistableLabCandidate[] = deterministicResults.map((result) => ({
      ...result,
      extractionMethod: 'DETERMINISTIC_RULES',
    }));
    persistedResultCount += await persistLabCandidates(document, deterministicCandidates, processingVersion);

    const patientConsent = env.EXTERNAL_AI_PROCESSING_ENABLED
      ? await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('labAiProcessingConsent.status').lean()
      : null;
    const externalLabAiEnabled = env.EXTERNAL_AI_PROCESSING_ENABLED && env.AI_ENABLED && medicalDocumentStructuring.enabled && patientConsent?.labAiProcessingConsent?.status === 'GRANTED';

    let providerCandidates: LabExtractionCandidate[] = [];
    let providerAttempted = false;
    let rejectedCandidateCount = 0;
    let rejectedCandidateCodes: string[] = [];
    let rejectedCandidateDetails: Array<{ index: number; code: string }> = [];
    if (externalLabAiEnabled) {
      providerAttempted = true;
      const providerExtraction = await extractLabCandidatesWithProviderDetailed(
        extractedText,
        ocrLines,
        undefined,
        deterministicResults.map((result) => result.sourceText),
      );
      providerCandidates = providerExtraction.candidates;
      rejectedCandidateCount = providerExtraction.rejectedCount;
      rejectedCandidateCodes = providerExtraction.rejections.map((rejection) => rejection.code);
      rejectedCandidateDetails = providerExtraction.rejections;

      const aiCandidates: PersistableLabCandidate[] = providerCandidates.map((result) => ({
        ...result,
        extractionMethod: 'DEEPSEEK',
      }));
      persistedResultCount += await persistLabCandidates(document, aiCandidates, processingVersion);
    }

    const hasRejectedCandidates = rejectedCandidateCodes.some(isManualReviewRejection);
    const requiresManualReview = hasRejectedCandidates || persistedResultCount === 0;
    if (requiresManualReview) {
      const reason = hasRejectedCandidates
        ? 'LAB_AI_CANDIDATES_REQUIRE_MANUAL_REVIEW'
        : 'LAB_NO_STRUCTURED_RESULTS_MANUAL_REVIEW';
      const rejectionSummary = rejectedCandidateDetails
        .filter((rejection) => isManualReviewRejection(rejection.code))
        .map((rejection) => `${rejection.index}:${rejection.code}`)
        .join('|')
        .slice(0, 800);
      const partialUpdate = await LabDocument.updateOne(
        { _id: document._id, clinicOrganizationId: document.clinicOrganizationId, extractionStatus: 'COMPLETED', structuringStatus: 'PROCESSING' },
        {
          $set: {
            structuringStatus: 'FAILED',
            structuringProvider: providerAttempted ? 'DEEPSEEK' : 'DETERMINISTIC_RULES',
            structuringModel: providerAttempted ? medicalDocumentStructuring.model : undefined,
            structuringPromptVersion: providerAttempted ? LAB_EXTRACTION_PROMPT_VERSION : undefined,
            structuringSchemaVersion: LAB_EXTRACTION_SCHEMA_VERSION,
            structuringVersion: LAB_RESULT_PARSER_VERSION,
            structuredResultCount: persistedResultCount,
            structuringError: rejectionSummary ? `${reason}:${rejectionSummary}` : reason,
            processingStage: 'FAILED',
            safeLastErrorCode: hasRejectedCandidates ? 'LAB_STRUCTURING_PARTIAL_REVIEW' : 'LAB_NO_STRUCTURED_RESULTS',
          },
          $unset: { structuringStartedAt: 1 },
        },
      );
      if (partialUpdate.modifiedCount !== 1) throw new Error('LAB_STRUCTURING_PARTIAL_STATUS_NOT_PERSISTED');
      return {
        processed: true,
        idempotent: false,
        partial: true,
        requiresManualReview: true,
        resultCount: persistedResultCount,
        rejectedCandidateCount,
        rejectedCandidates: rejectedCandidateDetails.filter((rejection) => isManualReviewRejection(rejection.code)),
      };
    }

    // Supersede only older unverified parser/processing generations after the
    // current generation has completed without candidate validation failures.
    await LabResult.updateMany(
      {
        organizationId: document.clinicOrganizationId,
        labDocumentId: document._id,
        reviewStatus: 'UNVERIFIED',
        resultKey: { $not: { $regex: `:${LAB_RESULT_PARSER_VERSION}:p${processingVersion}:` } },
      },
      { $set: { reviewStatus: 'SUPERSEDED' } },
    );

    const completedUpdate = await LabDocument.updateOne(
      { _id: document._id, clinicOrganizationId: document.clinicOrganizationId, $and: [processingVersion === 1 ? { $or: [{ processingVersion: 1 }, { processingVersion: { $exists: false } }] } : { processingVersion }], extractionStatus: 'COMPLETED', structuringStatus: 'PROCESSING' },
      {
        $set: {
          structuringStatus: 'COMPLETED',
          structuringProvider: providerAttempted ? 'DEEPSEEK' : 'DETERMINISTIC_RULES',
          structuringModel: providerAttempted ? medicalDocumentStructuring.model : undefined,
          structuringPromptVersion: providerAttempted ? LAB_EXTRACTION_PROMPT_VERSION : undefined,
          structuringSchemaVersion: LAB_EXTRACTION_SCHEMA_VERSION,
          structuringVersion: LAB_RESULT_PARSER_VERSION,
          structuredAt: now,
          structuredResultCount: persistedResultCount,
          structuringError: undefined,
          extractionWarningCode: persistedResultCount === 0 ? (document.extractionWarningCode ?? 'NO_LAB_CANDIDATES') : document.extractionWarningCode,
          processingStage: 'COMPLETED',
          safeLastErrorCode: undefined,
        },
        $unset: { structuringStartedAt: 1 },
      },
    );
    if (completedUpdate.modifiedCount !== 1) throw new Error('LAB_STRUCTURING_COMPLETION_NOT_PERSISTED');

    await enqueueStructuredResults(document, processingVersion);
    return {
      processed: true,
      idempotent: false,
      resultCount: persistedResultCount,
      rejectedCandidateCount,
    };
  } catch (error) {
    const message = error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message) ? error.message : 'LAB_RESULT_STRUCTURING_FAILED';
    await LabDocument.updateOne(
      { _id: document._id, $and: [processingVersion === 1 ? { $or: [{ processingVersion: 1 }, { processingVersion: { $exists: false } }] } : { processingVersion }], structuringStatus: 'PROCESSING' },
      {
        $set: {
          structuringStatus: 'FAILED',
          structuringError: message.slice(0, 1000),
          structuredResultCount: persistedResultCount,
          processingStage: 'FAILED',
          safeLastErrorCode: 'LAB_STRUCTURING_FAILED',
        },
        $unset: { structuringStartedAt: 1 },
      },
    );
    throw error;
  }
}
