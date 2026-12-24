import { createHash } from 'node:crypto';
import { medicationPipelineDebug } from './medicine/diagnostics.js';
import { ApexCareGeneralHistory, MedicationDraft, MedicationRecord, MedicationReconciliation, PrescriptionDocument } from './models.js';

type CatalogueMatch = {
  status?: string; confirmationSource?: string; medicineCatalogueId?: unknown; brandName?: string; dosageForm?: string; releaseType?: string;
  ingredients?: Array<{ normalizedIngredient?: string; ingredientName?: string; strengthText?: string; strengthValue?: number; strengthUnit?: string }>;
};
type MedicationLike = {
  name?: string; strength?: string; dose?: string; route?: string;
  frequency?: string; duration?: string; instructions?: string; catalogueMatch?: CatalogueMatch;
};
type HistoryMedication = MedicationLike & { status?: 'CURRENT' | 'PREVIOUS' | 'UNSURE'; source?: string; verificationStatus?: string; notes?: string };

function norm(value?: string): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function normalizeStrength(value?: string): string {
  return norm(value).replace(/\bmilligrams?\b/g, 'mg').replace(/\bmicrograms?\b/g, 'mcg')
    .replace(/\bgrams?\b/g, 'g').replace(/\s+/g, '');
}

function normalizeRoute(value?: string): string {
  const route = norm(value).replace(/\./g, '');
  const aliases: Record<string, string> = { oral: 'ORAL', po: 'ORAL', bymouth: 'ORAL', topical: 'TOPICAL', transdermal: 'TOPICAL', iv: 'INTRAVENOUS', intravenous: 'INTRAVENOUS', im: 'INTRAMUSCULAR', intramuscular: 'INTRAMUSCULAR', sc: 'SUBCUTANEOUS', subcutaneous: 'SUBCUTANEOUS', inhalation: 'INHALATION', inhaled: 'INHALATION' };
  return aliases[route.replace(/\s+/g, '')] ?? route.toUpperCase().replace(/\s+/g, '_');
}

// Route is a medication direction, not a medicine identity key. This lets the
// engine find the same medicine first and report route differences separately.
function sameCore(a: MedicationLike, b: MedicationLike): boolean {
  return Boolean(norm(a.name) && norm(a.name) === norm(b.name)
    && normalizeStrength(a.strength) && normalizeStrength(a.strength) === normalizeStrength(b.strength));
}

// Conservative spelling-variation detector for reconciliation only. It does not
// establish a medicine identity: a single review finding is created instead of
// generating both MEDICATION_MISSING and UNLISTED_CURRENT_MEDICATION. Strength,
// route and available directions must agree, and the name must differ by one
// character (common OCR/transcription omission/substitution).
function editDistanceAtMostOne(left: string, right: string): boolean {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0; let j = 0; let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else { i += 1; j += 1; }
  }
  if (i < left.length || j < right.length) edits += 1;
  return edits <= 1;
}

function compactMedicineName(value?: string): string {
  return norm(value).replace(/\s+/g, '');
}

export function isLikelyMedicineNameTypo(a: MedicationLike, b: MedicationLike): boolean {
  const leftName = compactMedicineName(a.name);
  const rightName = compactMedicineName(b.name);
  if (leftName.length < 6 || rightName.length < 6 || leftName === rightName) return false;
  if (!editDistanceAtMostOne(leftName, rightName)) return false;
  if (!normalizeStrength(a.strength) || normalizeStrength(a.strength) !== normalizeStrength(b.strength)) return false;
  if (!normalizeRoute(a.route) || normalizeRoute(a.route) !== normalizeRoute(b.route)) return false;
  // Do not group near-name medicines when the available directions conflict.
  if (directionsDiffer(a, b)) return false;
  return true;
}
type DirectionField = 'dose' | 'frequency' | 'duration' | 'instructions';
function directionValue(item: MedicationLike, key: DirectionField): string | undefined { return item[key]; }

function normalizeDose(value?: string): string {
  return norm(value).replace(/\btablets?\b|\btabs?\b|\bcapsules?\b|\bcaps?\b/g, 'unit').replace(/\s+/g, ' ');
}

function normalizeDuration(value?: string): string {
  const text = norm(value);
  const days = text.match(/^(\d+(?:\.\d+)?)\s*(day|days|week|weeks|month|months)$/);
  if (!days) return text;
  const amount = Number(days[1]);
  const unit = days[2].startsWith('week') ? 7 : days[2].startsWith('month') ? 30 : 1;
  return `days:${amount * unit}`;
}

function parseSchedule(value?: string): [number, number, number] | null {
  const match = String(value ?? '').trim().match(/^(\d+)\s*[-–]\s*(\d+)\s*[-–]\s*(\d+)$/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function frequencyEquivalent(a?: string, b?: string): boolean {
  const leftSchedule = parseSchedule(a);
  const rightSchedule = parseSchedule(b);
  if (leftSchedule && rightSchedule) return leftSchedule.every((value, index) => value === rightSchedule[index]);
  const canonical = (value?: string): string => {
    const schedule = parseSchedule(value);
    if (schedule) return `daily:${schedule.reduce((sum, item) => sum + item, 0)}`;
    const text = norm(value);
    if (/once daily|once a day|daily|every day/.test(text)) return 'daily:1';
    if (/twice daily|two times daily|bd|bid/.test(text)) return 'daily:2';
    if (/three times daily|thrice daily|tds|tid/.test(text)) return 'daily:3';
    if (/four times daily|qid/.test(text)) return 'daily:4';
    return text;
  };
  const left = canonical(a); const right = canonical(b);
  return Boolean(left && right && left === right);
}

export function directionsDiffer(a: MedicationLike, b: MedicationLike): boolean {
  const doseA = normalizeDose(a.dose); const doseB = normalizeDose(b.dose);
  if (doseA && doseB && doseA !== doseB) return true;
  const durationA = normalizeDuration(a.duration); const durationB = normalizeDuration(b.duration);
  if (durationA && durationB && durationA !== durationB) return true;
  const instructionA = norm(a.instructions); const instructionB = norm(b.instructions);
  if (instructionA && instructionB && instructionA !== instructionB) return true;
  const leftRoute = normalizeRoute(a.route); const rightRoute = normalizeRoute(b.route);
  if (leftRoute && rightRoute && leftRoute !== rightRoute) return true;
  const leftFrequency = norm(a.frequency); const rightFrequency = norm(b.frequency);
  return Boolean(leftFrequency && rightFrequency && !frequencyEquivalent(a.frequency, b.frequency));
}

export function directionsIncomplete(a: MedicationLike, b: MedicationLike): boolean {
  const fields: DirectionField[] = ['dose', 'frequency'];
  return fields.some((key) => !norm(directionValue(a, key)) || !norm(directionValue(b, key)))
    || !normalizeRoute(a.route) || !normalizeRoute(b.route);
}

function itemHasConfirmedCatalogue(item: MedicationLike): boolean {
  return item.catalogueMatch?.status === 'CONFIRMED' && item.catalogueMatch.confirmationSource === 'CLINICIAN' && Boolean(item.catalogueMatch.medicineCatalogueId);
}

function normalizeIngredientStrength(value: string): string {
  const normalized = String(value ?? '').normalize('NFKC').toLowerCase().trim()
    .replace(/\bmicrograms?\b/g, 'mcg')
    .replace(/\bmilligrams?\b/g, 'mg')
    .replace(/\bgrams?\b/g, 'g')
    .replace(/\bmcg\b/g, 'mcg')
    .replace(/\bmg\b/g, 'mg')
    .replace(/\bg\b/g, 'g')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, '');
  // Normalize simple mass quantities to micrograms. Preserve all other
  // dimensions (e.g. mg/ml) so unlike concentrations are never conflated.
  return normalized.replace(/(\d+(?:\.\d+)?)(mcg|mg|g)(?![a-z])/g, (_match, amount: string, unit: string) => {
    const value = Number(amount);
    if (!Number.isFinite(value)) return `${amount}${unit}`;
    const micrograms = unit === 'g' ? value * 1_000_000 : unit === 'mg' ? value * 1_000 : value;
    return `${Number(micrograms.toFixed(6))}mcg`;
  });
}

function ingredientSignature(match?: CatalogueMatch): string | null {
  if (match?.status !== 'CONFIRMED' || !match.medicineCatalogueId || !match.ingredients?.length) return null;
  const rows = match.ingredients.map((item) => {
    const ingredient = norm(item.normalizedIngredient || item.ingredientName);
    const rawStrength = item.strengthText || (item.strengthValue !== undefined && item.strengthUnit
      ? `${item.strengthValue}${item.strengthUnit}` : '');
    const strength = normalizeIngredientStrength(rawStrength);
    return ingredient && strength ? `${ingredient}:${strength}` : '';
  });
  if (rows.some((row) => !row)) return null;
  return rows.sort().join('|');
}

export function compareConfirmedProducts(a: MedicationLike, b: MedicationLike): 'MATCH' | 'DIFFERENT' | 'INCOMPLETE' {
  const left = a.catalogueMatch;
  const right = b.catalogueMatch;
  const leftSignature = ingredientSignature(left);
  const rightSignature = ingredientSignature(right);
  if (!leftSignature || !rightSignature) return 'INCOMPLETE';
  if (leftSignature !== rightSignature) return 'DIFFERENT';
  // Tablet/capsule wording is retained as metadata but is not a hard identity
  // mismatch. Release type remains important (e.g. immediate vs extended release).
  if (!norm(left?.releaseType) || !norm(right?.releaseType)) return 'INCOMPLETE';
  if (norm(left?.releaseType) !== norm(right?.releaseType)) return 'DIFFERENT';
  return 'MATCH';
}

type IdentityCandidate = { item: HistoryMedication; index: number; comparison: 'MATCH' | 'DIFFERENT' | 'INCOMPLETE' };
export function resolveConfirmedIdentityCandidates(
  prescribed: MedicationLike,
  reported: HistoryMedication[],
): { kind: 'MATCH' | 'DIFFERENT' | 'INCOMPLETE' | 'AMBIGUOUS' | 'NONE'; candidates: IdentityCandidate[] } {
  const candidates = reported
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.status === 'CURRENT')
    .map(({ item, index }) => ({ item, index, comparison: compareConfirmedProducts(prescribed, item) }))
    .filter(({ item, comparison }) => sameCore(prescribed, item)
      || (norm(item.name) && norm(item.name) === norm(prescribed.name))
      || (itemHasConfirmedCatalogue(prescribed) && itemHasConfirmedCatalogue(item) && comparison === 'MATCH'));
  const comparable = candidates.filter(({ item }) => itemHasConfirmedCatalogue(prescribed) && itemHasConfirmedCatalogue(item));
  if (!comparable.length) return { kind: 'NONE', candidates };
  const matches = comparable.filter(({ comparison }) => comparison === 'MATCH');
  const differences = comparable.filter(({ comparison }) => comparison === 'DIFFERENT');
  const incomplete = comparable.filter(({ comparison }) => comparison === 'INCOMPLETE');
  if (matches.length > 1 || (matches.length && (differences.length || incomplete.length))) {
    return { kind: 'AMBIGUOUS', candidates: comparable };
  }
  if (matches.length === 1) return { kind: 'MATCH', candidates: matches };
  if (differences.length) return { kind: 'DIFFERENT', candidates: differences };
  if (incomplete.length) return { kind: 'INCOMPLETE', candidates: incomplete };
  return { kind: 'NONE', candidates };
}

/**
 * Builds a versioned comparison only after both source records are available:
 * a clinic-clinician-finalized MedicationDraft from a VERIFIED prescription and
 * a RECORDED ApexCareGeneralHistory. It never mutates prescription or medication records.
 */
export async function buildMedicationReconciliation(patientId: string, clinicOrganizationId: string) {
  const history = await ApexCareGeneralHistory.findOne({
    patientId, clinicOrganizationId, status: 'RECORDED',
  }).sort({ recordedAt: -1, updatedAt: -1 }).lean();
  if (!history) { medicationPipelineDebug('reconciliation.sources.missing', { missing: 'history' }); return null; }

  const document = await PrescriptionDocument.findOne({
    patientId, clinicOrganizationId, status: 'VERIFIED',
  }).sort({ capturedAt: -1, verifiedAt: -1, updatedAt: -1 }).lean();
  if (!document) { medicationPipelineDebug('reconciliation.sources.missing', { missing: 'verified_prescription' }); return null; }
  const draft = await MedicationDraft.findOne({
    prescriptionDocumentId: document._id, patientId, clinicOrganizationId, status: 'VERIFIED',
  }).sort({ createdAt: -1 }).lean();
  if (!draft?.finalizedAt) { medicationPipelineDebug('reconciliation.sources.missing', { missing: 'finalized_verified_draft' }); return null; }
  // The draft is accepted as the current regimen only after the clinic clinician
  // calls the existing finalize endpoint. This also handles unchanged medicines
  // that were already active and therefore were not duplicated as MedicationRecords.
  const prescribedBase = (draft.medications ?? []).map((item: any) => ({
    name: item.name, strength: item.strength, dose: item.dose, route: item.route,
    frequency: item.frequency, duration: item.duration, instructions: item.instructions,
  }));
  if (!prescribedBase.length) return null;
  const activeRecords = await MedicationRecord.find({ patientId, clinicOrganizationId, status: 'ACTIVE' })
    .select('name strength route catalogueMatch updatedAt').lean();
  const prescribed = prescribedBase.map((item: MedicationLike) => {
    const possibleLinks = activeRecords.filter((record: any) => norm(record.name) === norm(item.name)
      && normalizeStrength(record.strength) === normalizeStrength(item.strength));
    // Never attach an arbitrary catalogue identity when duplicate active records exist.
    const linked = possibleLinks.length === 1 ? possibleLinks[0] : undefined;
    return { ...item, ...(linked?.catalogueMatch ? { catalogueMatch: linked.catalogueMatch as CatalogueMatch } : {}) };
  });

  const historyUpdatedAt = history.updatedAt ?? history.recordedAt ?? history.createdAt;
  const catalogueVersionFingerprint = activeRecords.map((record: any) => ({
    id: String(record._id), updatedAt: record.updatedAt, catalogueMatch: record.catalogueMatch,
  }));
  const fingerprint = createHash('sha256').update([
    'medication-reconciliation-algorithm:v2', // invalidate findings produced by the previous exact-name-only matcher
    String(patientId), String(document._id), String(document.currentUploadVersion ?? 1),
    String(draft._id), String(draft.analysisVersion ?? 1), String(draft.finalizedAt ?? ''), String(history._id),
    new Date(historyUpdatedAt).toISOString(), JSON.stringify(catalogueVersionFingerprint),
  ].join('|')).digest('hex');
  const existing = await MedicationReconciliation.findOne({ clinicOrganizationId, sourceFingerprint: fingerprint }).lean();
  if (existing) return existing;

  const reported = (history.medicationEntries ?? []) as HistoryMedication[];
  medicationPipelineDebug('reconciliation.compare.start', { prescribedCount: prescribed.length, reportedCount: reported.length });
  const discrepancies: Array<Record<string, unknown>> = [];
  const matchedHistoryIndexes = new Set<number>();

  for (const prescribedMedication of prescribed as MedicationLike[]) {
    const currentMatches = reported.map((item, index) => ({ item, index }))
      .filter(({ item }) => item.status === 'CURRENT' && sameCore(prescribedMedication, item));
    const nameOnlyMatches = reported.map((item, index) => ({ item, index }))
      .filter(({ item }) => item.status === 'CURRENT' && norm(item.name) && norm(item.name) === norm(prescribedMedication.name));
    const identityResolution = resolveConfirmedIdentityCandidates(prescribedMedication, reported);

    if (identityResolution.kind === 'DIFFERENT') {
      const differing = identityResolution.candidates;
      differing.forEach(({ index }) => matchedHistoryIndexes.add(index));
      discrepancies.push({
        type: 'PRODUCT_IDENTITY_DIFFERENCE', severity: 'CLINICIAN_REVIEW',
        prescribedMedication,
        ...(differing.length === 1
          ? { reportedMedication: differing[0].item }
          : { reportedMedications: differing.map(({ item }) => item) }),
        status: 'OPEN',
        message: 'Clinician-confirmed catalogue identities differ in ingredient, strength or release type. Review before treating these products as equivalent.',
      });
      continue;
    }
    if (identityResolution.kind === 'AMBIGUOUS') {
      identityResolution.candidates.forEach(({ index }) => matchedHistoryIndexes.add(index));
      discrepancies.push({
        type: 'POSSIBLE_DUPLICATE', severity: 'REVIEW', prescribedMedication,
        reportedMedications: identityResolution.candidates.map(({ item }) => item),
        status: 'OPEN',
        message: 'Multiple current entries have conflicting or ambiguous clinician-confirmed catalogue identities. Review each entry before reconciliation.',
      });
      continue;
    }
    if (identityResolution.kind === 'INCOMPLETE') {
      identityResolution.candidates.forEach(({ index }) => matchedHistoryIndexes.add(index));
      discrepancies.push({
        type: 'INSUFFICIENT_INFORMATION', severity: 'REVIEW', prescribedMedication,
        ...(identityResolution.candidates.length === 1
          ? { reportedMedication: identityResolution.candidates[0].item }
          : { reportedMedications: identityResolution.candidates.map(({ item }) => item) }),
        status: 'OPEN',
        message: 'Clinician-confirmed catalogue identity is incomplete. Ingredient strength, dosage form or release information is missing, so product equivalence cannot be established.',
      });
      continue;
    }

    const identityMatches = identityResolution.kind === 'MATCH'
      ? identityResolution.candidates
      : currentMatches;
    if (!identityMatches.length && nameOnlyMatches.length === 1) {
      const match = nameOnlyMatches[0];
      const reportedMedication = match.item;
      matchedHistoryIndexes.add(match.index);
      if (!normalizeStrength(prescribedMedication.strength) || !normalizeStrength(reportedMedication.strength) || !normalizeRoute(prescribedMedication.route) || !normalizeRoute(reportedMedication.route)) {
        discrepancies.push({ type: 'INSUFFICIENT_INFORMATION', severity: 'REVIEW', prescribedMedication, reportedMedication, status: 'OPEN', message: 'Medicine name appears to match, but strength or route is missing. Confirm before declaring a match.' });
      } else if (normalizeStrength(prescribedMedication.strength) !== normalizeStrength(reportedMedication.strength)) {
        discrepancies.push({ type: 'DOSE_DIFFERENCE', severity: 'CLINICIAN_REVIEW', prescribedMedication, reportedMedication, status: 'OPEN', message: 'The reported medicine strength differs from the verified clinic prescription.' });
      } else if (normalizeRoute(prescribedMedication.route) && normalizeRoute(reportedMedication.route) && normalizeRoute(prescribedMedication.route) !== normalizeRoute(reportedMedication.route)) {
        discrepancies.push({ type: 'DIRECTIONS_DIFFERENCE', severity: 'CLINICIAN_REVIEW', prescribedMedication, reportedMedication, status: 'OPEN', message: 'The reported route differs from the verified clinic prescription.' });
      }
      continue;
    }
    // Handle a likely one-character OCR/transcription typo without silently
    // declaring the medicines equivalent. One review finding replaces the
    // misleading missing + unlisted pair, and the clinician can resolve it.
    if (!identityMatches.length) {
      const nearNameMatches = reported.map((item, index) => ({ item, index }))
        .filter(({ item }) => item.status === 'CURRENT' && isLikelyMedicineNameTypo(prescribedMedication, item));
      if (nearNameMatches.length === 1) {
        const match = nearNameMatches[0];
        matchedHistoryIndexes.add(match.index);
        discrepancies.push({
          type: 'INSUFFICIENT_INFORMATION', severity: 'REVIEW',
          prescribedMedication, reportedMedication: match.item, status: 'OPEN',
          message: 'The medicine names differ by one character, while strength, route and available directions agree. This may be an OCR or transcription spelling error. Confirm the medicine identity before treating the entries as equivalent.',
        });
        continue;
      }
      if (nearNameMatches.length > 1) {
        nearNameMatches.forEach(({ index }) => matchedHistoryIndexes.add(index));
        discrepancies.push({
          type: 'POSSIBLE_DUPLICATE', severity: 'REVIEW', prescribedMedication,
          reportedMedications: nearNameMatches.map(({ item }) => item), status: 'OPEN',
          message: 'More than one current medication has a near-identical name and matching strength and route. Confirm the correct medicine identity.',
        });
        continue;
      }
    }

    if (identityMatches.length > 1) {
      discrepancies.push({ type: 'POSSIBLE_DUPLICATE', severity: 'REVIEW', prescribedMedication, reportedMedications: identityMatches.map(({ item, index }) => { matchedHistoryIndexes.add(index); return item; }), status: 'OPEN', message: 'Multiple current history entries match this prescribed medicine.' });
      continue;
    }
    if (identityMatches.length === 1) {
      const match = identityMatches[0];
      matchedHistoryIndexes.add(match.index);
      const productComparison = compareConfirmedProducts(prescribedMedication, match.item);
      if (productComparison === 'DIFFERENT') {
        discrepancies.push({ type: 'PRODUCT_IDENTITY_DIFFERENCE', severity: 'CLINICIAN_REVIEW', prescribedMedication, reportedMedication: match.item, status: 'OPEN', message: 'Clinician-confirmed catalogue identities differ in ingredient, strength or release type. Review before treating these products as equivalent.' });
      } else if (productComparison === 'INCOMPLETE' && (prescribedMedication.catalogueMatch?.status === 'CONFIRMED' || match.item.catalogueMatch?.status === 'CONFIRMED')) {
        discrepancies.push({ type: 'INSUFFICIENT_INFORMATION', severity: 'REVIEW', prescribedMedication, reportedMedication: match.item, status: 'OPEN', message: 'A catalogue identity is missing ingredient strength or release information. Product equivalence cannot be established.' });
      } else if (directionsDiffer(prescribedMedication, match.item)) {
        discrepancies.push({ type: 'DIRECTIONS_DIFFERENCE', severity: 'REVIEW', prescribedMedication, reportedMedication: match.item, status: 'OPEN', message: 'Patient-reported directions differ from the verified clinic prescription.' });
      } else if (directionsIncomplete(prescribedMedication, match.item)) {
        discrepancies.push({ type: 'INSUFFICIENT_INFORMATION', severity: 'REVIEW', prescribedMedication, reportedMedication: match.item, status: 'OPEN', message: 'Medicine identity and strength match, but dose, frequency or route information is incomplete.' });
      } else {
        discrepancies.push({ type: 'MATCHED', severity: 'INFO', prescribedMedication, reportedMedication: match.item, status: 'NOT_REQUIRED', message: 'Medicine identity, strength, route and available directions match. This does not establish adherence.' });
      }
      continue;
    }
    const previousMatch = reported.map((item, index) => ({ item, index }))
      .find(({ item }) => item.status === 'PREVIOUS' && sameCore(prescribedMedication, item));
    if (previousMatch) {
      matchedHistoryIndexes.add(previousMatch.index);
      discrepancies.push({ type: 'PATIENT_REPORTED_STOPPED', severity: 'CLINICIAN_REVIEW', prescribedMedication, reportedMedication: previousMatch.item, status: 'OPEN', message: 'A currently prescribed medicine is reported as previous/stopped. Do not change the prescription automatically.' });
    } else {
      discrepancies.push({ type: 'MEDICATION_MISSING', severity: 'CLINICIAN_REVIEW', prescribedMedication, status: 'OPEN', message: 'A current prescribed medicine was not found in the patient-reported current medication history.' });
    }
  }

  reported.forEach((entry, index) => {
    if (matchedHistoryIndexes.has(index) || entry.status === 'UNSURE') return;
    if (entry.status === 'PREVIOUS') {
      discrepancies.push({ type: 'HISTORY_ONLY', severity: 'INFO', reportedMedication: entry, status: 'NOT_REQUIRED', message: 'Historical medicine is not present in the current verified prescription; it is not automatically discontinued.' });
    } else if (entry.status === 'CURRENT') {
      discrepancies.push({ type: 'UNLISTED_CURRENT_MEDICATION', severity: 'CLINICIAN_REVIEW', reportedMedication: entry, status: 'OPEN', message: 'Patient reports currently taking a medicine that is not present in the current verified clinic prescription.' });
    }
  });

  const hasClinicalExceptions = discrepancies.some((item) => item.severity === 'CLINICIAN_REVIEW' || item.severity === 'REVIEW');
  const historyComplete = history.medicationHistoryCompleteness === 'COMPLETE_AS_REPORTED';
  const status = hasClinicalExceptions ? 'REQUIRES_CLINICIAN_REVIEW'
    : !historyComplete || reported.some((item) => item.status === 'UNSURE') ? 'INSUFFICIENT_INFORMATION'
      : 'NO_DISCREPANCY_DETECTED';

  const allergyStatus = history.allergyStatus ?? 'NOT_ASSESSED';
  const allergyInterpretation = allergyStatus === 'KNOWN_ALLERGY'
    ? 'Reported allergy/reaction entries require clinician interpretation; do not treat unverified reports as confirmed.'
    : allergyStatus === 'NO_KNOWN_ALLERGIES_REPORTED'
      ? 'No known allergies were reported during intake; this is a reported state, not proof that no allergy exists.'
      : 'Allergy status is unknown or not assessed. Do not interpret missing information as no known allergies.';
  // Version allocation is concurrency-safe: the unique patient/version index
  // elects one writer. A losing concurrent writer retries with the next version.
  const payload = {
    patientId, clinicOrganizationId, apexcareOrganizationId: document.apexcareOrganizationId,
    prescriptionDocumentId: document._id, prescriptionUploadVersion: document.currentUploadVersion ?? 1,
    medicationDraftId: draft._id, medicationDraftAnalysisVersion: draft.analysisVersion ?? 1,
    generalHistoryId: history._id, generalHistoryUpdatedAt: historyUpdatedAt,
    sourceFingerprint: fingerprint, status, discrepancies,
    allergySnapshot: { status: allergyStatus, entries: history.allergyEntries ?? [], interpretation: allergyInterpretation },
    summary: status === 'NO_DISCREPANCY_DETECTED'
      ? 'No discrepancy detected from the available verified prescription and recorded medication history. This is not proof of adherence.'
      : status === 'INSUFFICIENT_INFORMATION'
        ? 'Medication history is incomplete or contains uncertain entries. Clarification is required before concluding that no discrepancy exists.'
        : 'One or more medication differences require treating clinic clinician review.',
    generatedAt: new Date(),
  };

  let record: any = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const latest = await MedicationReconciliation.findOne({ patientId, clinicOrganizationId })
      .sort({ version: -1 }).select('version').lean();
    try {
      record = await MedicationReconciliation.create({ ...payload, version: (latest?.version ?? 0) + 1 });
      break;
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const sameSource = await MedicationReconciliation.findOne({ clinicOrganizationId, sourceFingerprint: fingerprint }).lean();
      if (sameSource) return sameSource;
      // Another source version was committed concurrently. Retry allocation.
    }
  }
  if (!record) throw new Error('Unable to allocate a unique medication reconciliation version after concurrent updates.');
  medicationPipelineDebug('reconciliation.compare.complete', { findingCount: discrepancies.length, status, version: record.version });
  await MedicationReconciliation.updateMany(
    { patientId, clinicOrganizationId, _id: { $ne: record._id }, status: { $ne: 'OUTDATED' } },
    { $set: { status: 'OUTDATED' } },
  );
  return record.toObject();
}
