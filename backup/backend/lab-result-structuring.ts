import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { LabDocument, LabResult, Patient } from './models.js';
import { env, medicalDocumentStructuring } from './config.js';
import { buildLabExtractionBuffer, extractLabCandidatesWithProviderDetailed, type LabExtractionCandidate } from './lab-ai-extraction.js';
import type { MedicalOcrLine } from './medical-document-ocr.js';
import { enqueueOutboxEvent } from './outbox.js';

export const LAB_RESULT_PARSER_VERSION = 4;
const LAB_EXTRACTION_PROMPT_VERSION = 'lab-extraction-v3';
const LAB_EXTRACTION_SCHEMA_VERSION = 'lab-candidate-v2';
const PROCESSING_LEASE_MS = 10 * 60 * 1000;

type LabDocumentReference = { _id: Types.ObjectId; clinicOrganizationId: Types.ObjectId; patientId: Types.ObjectId; apexcareOrganizationId: Types.ObjectId };

async function enqueueStructuredResults(document: LabDocumentReference, processingVersion: number) {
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
  { canonical: 'HBA1C', aliases: ['GLYCATED HEMOGLOBIN (HBA1C)', 'HBA1C', 'HB A1C', 'GLYCATED HEMOGLOBIN', 'GLYCATED HAEMOGLOBIN', 'GLYCOSYLATED HEMOGLOBIN'] },
  { canonical: 'FASTING_GLUCOSE', aliases: ['FASTING PLASMA GLUCOSE', 'FASTING BLOOD GLUCOSE', 'FASTING GLUCOSE', 'FASTING BLOOD SUGAR', 'FBS'] },
  { canonical: 'ESTIMATED_AVERAGE_GLUCOSE', aliases: ['ESTIMATED AVERAGE GLUCOSE', 'AVERAGE GLUCOSE', 'EAG'] },
  { canonical: 'GLUCOSE', aliases: ['BLOOD GLUCOSE', 'BLOOD SUGAR', 'GLUCOSE'] },
  { canonical: 'TOTAL_CHOLESTEROL', aliases: ['TOTAL CHOLESTEROL', 'CHOLESTEROL TOTAL'] },
  { canonical: 'HDL', aliases: ['HDL CHOLESTEROL', 'HDL'] },
  { canonical: 'LDL', aliases: ['LDL CHOLESTEROL (DIRECT)', 'LDL CHOLESTEROL', 'LDL'] },
  { canonical: 'TRIGLYCERIDES', aliases: ['TRIGLYCERIDES', 'TRIGLYCERIDE', 'TG'] },
  { canonical: 'CREATININE', aliases: ['SERUM CREATININE', 'CREATININE'] },
  { canonical: 'EGFR', aliases: ['ESTIMATED GLOMERULAR FILTRATION RATE (EGFR)', 'ESTIMATED GFR (EGFR)', 'ESTIMATED GFR', 'EGFR'] },
  { canonical: 'UREA', aliases: ['BLOOD UREA', 'UREA'] },
  { canonical: 'HEMOGLOBIN', aliases: ['HEMOGLOBIN', 'HAEMOGLOBIN', 'HB'] },
  { canonical: 'WBC', aliases: ['TOTAL LEUCOCYTE COUNT', 'WHITE BLOOD CELL COUNT', 'WBC', 'TLC'] },
  { canonical: 'PLATELET_COUNT', aliases: ['PLATELET COUNT', 'PLATELETS', 'PLATELET'] },
  { canonical: 'TSH', aliases: ['THYROID STIMULATING HORMONE', 'TSH'] },
  { canonical: 'ALT', aliases: ['ALANINE AMINOTRANSFERASE', 'SGPT', 'ALT'] },
  { canonical: 'AST', aliases: ['ASPARTATE AMINOTRANSFERASE', 'SGOT', 'AST'] },
] as const;

function logStep(message: string, details: Record<string, string | number | boolean> = {}) {
  // Do not log patient details, report text, lab values or internal IDs.
  console.info(`[Lab Structuring] ${message}`, details);
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findTest(testName: string) {
  const normalized = normalizeName(testName);
  const matches = KNOWN_TESTS.flatMap((test) => test.aliases.map((alias) => ({ test, alias })))
    .filter(({ alias }) => new RegExp(`(?:^|\\b)${escapeRegExp(alias)}(?:\\b|$)`, 'i').test(normalized))
    .sort((a, b) => b.alias.length - a.alias.length);
  return matches[0] ?? null;
}

function parseNumber(value: string): number | undefined {
  const normalized = value.replace(/,/g, '').trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) return undefined;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : undefined;
}

function parseReferenceRange(value: string): { low?: number; high?: number; text?: string } {
  const text = value.trim();
  const range = text.match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(-?\d+(?:\.\d+)?)/i);
  if (range) {
    return { low: Number(range[1]), high: Number(range[2]), text };
  }

  const below = text.match(/^(?:below|under|less\s+than|<)\s*=?\s*(\d+(?:\.\d+)?)$/i);
  if (below) return { high: Number(below[1]), text };

  const above = text.match(/^(?:above|over|greater\s+than|>)\s*=?\s*(\d+(?:\.\d+)?)$/i);
  if (above) return { low: Number(above[1]), text };

  return text ? { text } : {};
}

function abnormalFlag(value: number | undefined, low: number | undefined, high: number | undefined) {
  if (value === undefined) return 'UNKNOWN' as const;
  if (low !== undefined && value < low) return 'LOW' as const;
  if (high !== undefined && value > high) return 'HIGH' as const;
  if (low !== undefined || high !== undefined) return 'NORMAL' as const;
  return 'UNKNOWN' as const;
}

/** Parse a table row already formatted as: test | result | unit | reference range. */
function parseTableRow(line: string, occurrence: number) {
  const cells = line.split('|').map((cell) => cell.trim()).filter(Boolean);
  if (cells.length < 2) return null;

  const [testName, rawValue, unit, rawRange] = cells;
  const test = findTest(testName);
  if (!test) return null;

  const valueMatch = rawValue.match(/^([<>]=?\s*)?([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/);
  if (!valueMatch) return null;

  const comparator = valueMatch[1]?.replace(/\s+/g, '') ?? '';
  const valueText = `${comparator}${valueMatch[2]}`;
  const valueNumber = comparator ? undefined : parseNumber(valueMatch[2]);
  const reference = parseReferenceRange(rawRange ?? '');

  return {
    normalizedTestName: test.test.canonical,
    testName,
    ...(valueNumber !== undefined ? { valueNumber } : {}),
    valueText,
    ...(unit ? { unit } : {}),
    ...(reference.low !== undefined ? { referenceLow: reference.low } : {}),
    ...(reference.high !== undefined ? { referenceHigh: reference.high } : {}),
    ...(reference.text ? { referenceRangeText: reference.text } : {}),
    abnormalFlag: abnormalFlag(valueNumber, reference.low, reference.high),
    sourceText: line.trim().slice(0, 1000),
    extractionConfidence: 0.98,
    occurrence,
  };
}

/** Fallback for reports where the OCR service returns a full result on one line. */
function parseSingleLine(line: string, occurrence: number) {
  const test = findTest(line);
  if (!test) return null;

  // Use the longest alias, then read the first value immediately after it.
  const alias = test.alias;
  const aliasIndex = line.toUpperCase().indexOf(alias);
  if (aliasIndex < 0) return null;
  const tail = line.slice(aliasIndex + alias.length).replace(/^[\s|:=()-]+/, '');
  const valueMatch = tail.match(/^([<>]=?\s*)?([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(.*)$/);
  if (!valueMatch) return null;

  const comparator = valueMatch[1]?.replace(/\s+/g, '') ?? '';
  const valueText = `${comparator}${valueMatch[2]}`;
  const valueNumber = comparator ? undefined : parseNumber(valueMatch[2]);
  const rest = valueMatch[3].replace(/[|]/g, ' ').trim();
  const rangeMatch = rest.match(/((?:below|under|less\s+than|above|over|greater\s+than)\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:-|–|to)\s*\d+(?:\.\d+)?)/i);
  const reference = parseReferenceRange(rangeMatch?.[1] ?? '');
  const unit = rest.replace(rangeMatch?.[1] ?? '', '').trim().split(/\s+/)[0];

  return {
    normalizedTestName: test.test.canonical,
    testName: line.slice(0, aliasIndex + alias.length).trim(),
    ...(valueNumber !== undefined ? { valueNumber } : {}),
    valueText,
    ...(unit ? { unit } : {}),
    ...(reference.low !== undefined ? { referenceLow: reference.low } : {}),
    ...(reference.high !== undefined ? { referenceHigh: reference.high } : {}),
    ...(reference.text ? { referenceRangeText: reference.text } : {}),
    abnormalFlag: abnormalFlag(valueNumber, reference.low, reference.high),
    sourceText: line.trim().slice(0, 1000),
    extractionConfidence: 0.9,
    occurrence,
  };
}

export function parseStructuredLabResults(extractedText: string) {
  const lines = extractedText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const occurrences = new Map<string, number>();
  const results: Array<NonNullable<ReturnType<typeof parseTableRow>>> = [];

  for (const line of lines) {
    // First try the new table-row format, then the older one-line format.
    const parsed = parseTableRow(line, 0) ?? parseSingleLine(line, 0);
    if (!parsed) continue;

    const occurrence = occurrences.get(parsed.normalizedTestName) ?? 0;
    occurrences.set(parsed.normalizedTestName, occurrence + 1);
    results.push({ ...parsed, occurrence });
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
  document: LabDocumentReference,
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
  logStep('Step 1: Claiming this report for structuring.');
  const document = await claimLabResultStructuring(documentId, now, processingVersion);
  if (!document) {
    const completed = await LabDocument.findOne({ _id: documentId, ...(processingVersion === 1 ? { $or: [{ processingVersion: 1 }, { processingVersion: { $exists: false } }] } : { processingVersion }), extractionStatus: 'COMPLETED', structuringStatus: 'COMPLETED' }).select('_id clinicOrganizationId patientId apexcareOrganizationId').lean();
    if (completed) await enqueueStructuredResults(completed, processingVersion);
    logStep('Report was already processed or is currently being processed.');
    return { processed: false, idempotent: true };
  }

  let persistedResultCount = 0;
  try {
    const extractedText = document.extractedText ?? '';
    const ocrLines: MedicalOcrLine[] = (document.ocrLines ?? []).map((line) => ({
      text: line.text,
      ...(line.confidence != null ? { confidence: line.confidence } : {}),
      page: line.page ?? 1,
      ...(Array.isArray(line.boundingBox) ? { boundingBox: line.boundingBox as unknown as number[][] } : {}),
    }));

    // Step 2: Keep only the laboratory table. Patient details above the table are excluded.
    const labTableText = buildLabExtractionBuffer(extractedText, [], ocrLines);
    logStep('Step 2: Prepared a patient-redacted laboratory table.', { tableCharacters: labTableText.length });

    // Step 3: Parse simple table rows without AI wherever possible.
    // These results are saved before the AI call, so an AI error cannot remove them.
    const deterministicResults = parseStructuredLabResults(labTableText);
    logStep('Step 3: Deterministic parser finished.', { resultCount: deterministicResults.length });
    const deterministicCandidates: PersistableLabCandidate[] = deterministicResults.map((result) => ({
      ...result,
      extractionMethod: 'DETERMINISTIC_RULES',
    }));
    persistedResultCount += await persistLabCandidates(document, deterministicCandidates, processingVersion);
    logStep('Saved deterministic results.', { savedCount: deterministicCandidates.length });

    const patientConsent = env.EXTERNAL_AI_PROCESSING_ENABLED
      ? await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('labAiProcessingConsent.status').lean()
      : null;
    const externalLabAiEnabled = env.EXTERNAL_AI_PROCESSING_ENABLED && env.AI_ENABLED && medicalDocumentStructuring.enabled && patientConsent?.labAiProcessingConsent?.status === 'GRANTED';
    logStep('Step 4: Checked external AI permission.', { enabled: externalLabAiEnabled });

    let providerCandidates: LabExtractionCandidate[] = [];
    let providerAttempted = false;
    let rejectedCandidateCount = 0;
    let rejectedCandidateCodes: string[] = [];
    let rejectedCandidateDetails: Array<{ index: number; code: string }> = [];

    // Do not call AI for rows that deterministic parsing has already handled.
    const rowsStillNeedingAi = externalLabAiEnabled
      ? buildLabExtractionBuffer(extractedText, deterministicResults.map((result) => result.sourceText), ocrLines)
      : '';

    if (externalLabAiEnabled && rowsStillNeedingAi) {
      providerAttempted = true;
      logStep('Step 5: Starting AI extraction for rows not already parsed.');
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
      logStep('AI extraction finished.', { acceptedCount: providerCandidates.length, rejectedCount: rejectedCandidateCount });

      const aiCandidates: PersistableLabCandidate[] = providerCandidates.map((result) => ({
        ...result,
        extractionMethod: 'DEEPSEEK',
      }));
      persistedResultCount += await persistLabCandidates(document, aiCandidates, processingVersion);
      logStep('Saved AI-verified results.', { savedCount: aiCandidates.length });
    } else if (externalLabAiEnabled) {
      logStep('AI not needed. Deterministic parsing already handled the available rows.', { savedCount: persistedResultCount });
    } else {
      logStep('AI skipped because configuration or patient consent is not enabled.', { savedCount: persistedResultCount });
    }

    const hasRejectedCandidates = rejectedCandidateCodes.some(isManualReviewRejection);
    // A rejected AI row must not fail the entire document when other verified
    // results were already persisted. Manual review is required only when no
    // source-verified result could be saved.
    const requiresManualReview = persistedResultCount === 0;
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
      logStep('No source-verified results could be saved. Manual review is required.', { rejectedCount: rejectedCandidateCount });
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
          structuringError: hasRejectedCandidates ? `AI_CANDIDATES_REJECTED:${rejectedCandidateDetails
            .filter((rejection) => isManualReviewRejection(rejection.code))
            .map((rejection) => `${rejection.index}:${rejection.code}`)
            .join('|')}`.slice(0, 800) : undefined,
          extractionWarningCode: hasRejectedCandidates
            ? 'AI_CANDIDATES_REJECTED'
            : (persistedResultCount === 0 ? (document.extractionWarningCode ?? 'NO_LAB_CANDIDATES') : document.extractionWarningCode),
          processingStage: 'COMPLETED',
          safeLastErrorCode: undefined,
        },
        $unset: { structuringStartedAt: 1 },
      },
    );
    if (completedUpdate.modifiedCount !== 1) throw new Error('LAB_STRUCTURING_COMPLETION_NOT_PERSISTED');
    logStep('Lab result structuring completed.', { savedResultCount: persistedResultCount, rejectedCount: rejectedCandidateCount });

    await enqueueStructuredResults(document, processingVersion);
    return {
      processed: true,
      idempotent: false,
      resultCount: persistedResultCount,
      rejectedCandidateCount,
    };
  } catch (error) {
    const message = error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message) ? error.message : 'LAB_RESULT_STRUCTURING_FAILED';
    logStep('Structuring failed.', { reason: message });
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
