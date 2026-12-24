import { normalizeMedicineText } from './normalization.js';
import { getFdaLabelEvidence, type FdaEvidenceResult } from './fda-evidence.js';
import { medicationPipelineDebug } from './diagnostics.js';

type Ingredient = {
  ingredientName: string;
  normalizedIngredient: string;
  strengthText?: string;
  strengthValue?: number;
  strengthUnit?: string;
};

type VerifiedMedication = {
  medicationRecordId: string;
  name: string;
  strength: string | null;
  route: string | null;
  frequency: string | null;
  catalogueMatch: {
    status: string;
    medicineCatalogueId?: string;
    confirmationSource?: 'CLINICIAN' | 'SYSTEM_AUTO_MATCH';
    brandName?: string;
    ingredients: Ingredient[];
  };
};

type Lab = {
  labResultId: string;
  testName: string;
  normalizedTestName: string;
  valueNumber: number | null;
  valueText: string;
  unit: string | null;
  referenceRangeText: string | null;
  abnormalFlag: string;
  createdAt: Date | string;
};

type Allergy = { state: string; answers: Array<{ answer?: string; details?: string; question?: string }>; entries?: Array<{ substance?: string; reaction?: string | null; reactionType?: string; severity?: string; source?: string; verificationStatus?: string }> };

const CONDITION_TERMS: Record<string, string[]> = {
  HYPERTENSION: ['hypertension', 'high blood pressure'],
  TYPE_2_DIABETES: ['diabetes', 'diabetes mellitus', 'type 2 diabetes'],
  DYSLIPIDEMIA: ['dyslipidemia', 'hyperlipidemia', 'high cholesterol'],
  PCOS: ['polycystic ovary syndrome', 'pcos'],
};

const LAB_TERMS: Array<{ code: string; aliases: string[] }> = [
  { code: 'POTASSIUM', aliases: ['potassium', 'serum k', 'k+'] },
  { code: 'SODIUM', aliases: ['sodium', 'serum na', 'na+'] },
  { code: 'RENAL_FUNCTION', aliases: ['creatinine', 'egfr', 'glomerular filtration', 'renal function', 'kidney function', 'bun', 'blood urea'] },
  { code: 'LIVER_FUNCTION', aliases: ['alt', 'ast', 'alanine aminotransferase', 'aspartate aminotransferase', 'liver function', 'hepatic function', 'bilirubin'] },
  { code: 'GLUCOSE', aliases: ['glucose', 'blood sugar', 'hba1c', 'hemoglobin a1c'] },
  { code: 'BLOOD_COUNT', aliases: ['complete blood count', 'cbc', 'hemoglobin', 'platelet', 'neutrophil'] },
];

function norm(value: string): string {
  return normalizeMedicineText(value).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function containsTerm(text: string, term: string): boolean {
  const haystack = ` ${norm(text)} `;
  const needle = ` ${norm(term)} `;
  return Boolean(norm(term)) && haystack.includes(needle);
}

function sectionText(evidence: FdaEvidenceResult): Array<{ section: string; text: string; setId?: string; sourceUrl: string }> {
  return evidence.records.flatMap((record) => [
    ...record.sections.drugInteractions.map((text) => ({ section: 'DRUG_INTERACTIONS', text, setId: record.setId, sourceUrl: record.sourceUrl })),
    ...record.sections.contraindications.map((text) => ({ section: 'CONTRAINDICATIONS', text, setId: record.setId, sourceUrl: record.sourceUrl })),
    ...record.sections.warnings.map((text) => ({ section: 'WARNINGS', text, setId: record.setId, sourceUrl: record.sourceUrl })),
    ...record.sections.adverseReactions.map((text) => ({ section: 'ADVERSE_REACTIONS', text, setId: record.setId, sourceUrl: record.sourceUrl })),
    ...record.sections.boxedWarning.map((text) => ({ section: 'BOXED_WARNING', text, setId: record.setId, sourceUrl: record.sourceUrl })),
    ...record.sections.useInSpecificPopulations.map((text) => ({ section: 'SPECIAL_POPULATIONS', text, setId: record.setId, sourceUrl: record.sourceUrl })),
  ]);
}

function evidenceSnippet(text: string, term: string): string {
  const normalized = norm(text);
  const target = norm(term);
  const index = normalized.indexOf(target);
  if (index < 0) return text.slice(0, 1200);
  return text.slice(Math.max(0, index - 300), Math.min(text.length, index + target.length + 700));
}

export async function runMedicationSafetyScreening(input: {
  medications: VerifiedMedication[];
  allergy: Allergy;
  conditions: string[];
  labs: Lab[];
  labAiConsentGranted: boolean;
}) {
  const confirmed = input.medications.filter((med) =>
    med.catalogueMatch.status === 'CONFIRMED' &&
    med.catalogueMatch.confirmationSource === 'CLINICIAN' &&
    med.catalogueMatch.medicineCatalogueId &&
    med.catalogueMatch.ingredients.length > 0,
  );
  const unconfirmed = input.medications.filter((med) => !confirmed.includes(med));
  medicationPipelineDebug('safety.screen.start', { medicationCount: input.medications.length, confirmedMedicationCount: confirmed.length, unconfirmedMedicationCount: unconfirmed.length });

  const uniqueIngredients = new Map<string, { name: string; medicationRecordIds: string[]; aliases: string[] }>();
  for (const medication of confirmed) {
    for (const ingredient of medication.catalogueMatch.ingredients) {
      const key = norm(ingredient.normalizedIngredient || ingredient.ingredientName);
      if (!key) continue;
      const entry = uniqueIngredients.get(key) ?? {
        name: ingredient.ingredientName,
        medicationRecordIds: [],
        aliases: [ingredient.ingredientName, ingredient.normalizedIngredient],
      };
      if (!entry.medicationRecordIds.includes(medication.medicationRecordId)) entry.medicationRecordIds.push(medication.medicationRecordId);
      uniqueIngredients.set(key, entry);
    }
  }

  const allIngredientEntries = [...uniqueIngredients.entries()];
  const MAX_SCREENED_INGREDIENTS = 20;
  const ingredientEntries = allIngredientEntries.slice(0, MAX_SCREENED_INGREDIENTS);
  const evidenceByIngredient = new Map<string, FdaEvidenceResult>();
  // Bounded concurrency and bounded ingredient count prevent uncontrolled FDA calls.
  for (let index = 0; index < ingredientEntries.length; index += 4) {
    const batch = ingredientEntries.slice(index, index + 4);
    const results = await Promise.all(batch.map(([, item]) => getFdaLabelEvidence([item.name])));
    batch.forEach(([key], batchIndex) => evidenceByIngredient.set(key, results[batchIndex]));
  }

  medicationPipelineDebug('safety.fda.complete', { ingredientCount: ingredientEntries.length, evidenceFoundCount: [...evidenceByIngredient.values()].filter((item) => item.status === 'EVIDENCE_FOUND').length, unavailableCount: [...evidenceByIngredient.values()].filter((item) => item.status === 'UNAVAILABLE').length });

  const findings: Array<Record<string, unknown>> = [];
  const incompleteChecks: Array<Record<string, unknown>> = [];

  // A repeated active ingredient across separately verified products is a
  // potential duplicate-therapy signal, not an automatic prescribing error.
  for (const [key, ingredient] of ingredientEntries) {
    if (ingredient.medicationRecordIds.length > 1) {
      findings.push({
        id: `DUPLICATE_INGREDIENT_${key}`,
        type: 'DUPLICATE_ACTIVE_INGREDIENT_ACROSS_PRODUCTS',
        status: 'POTENTIAL_DUPLICATE_REQUIRES_CLINICIAN_REVIEW',
        ingredient: ingredient.name,
        medicationRecordIds: ingredient.medicationRecordIds,
        evidenceSource: 'APEXCARE_VERIFIED_MEDICATION_RECORDS_AND_CATALOGUE_MATCHES',
        interpretationBoundary: 'The same active ingredient appears in more than one active medication record. Confirm whether this is intentional, duplicate documentation or overlapping therapy.',
      });
    }
  }

  if (allIngredientEntries.length > MAX_SCREENED_INGREDIENTS) {
    incompleteChecks.push({
      code: 'INGREDIENT_SCREENING_LIMIT_REACHED',
      omittedIngredientCount: allIngredientEntries.length - MAX_SCREENED_INGREDIENTS,
      message: `Screening is limited to ${MAX_SCREENED_INGREDIENTS} confirmed ingredients per assessment to bound external evidence requests. Remaining ingredients require a subsequent review.`,
    });
  }

  if (unconfirmed.length) {
    incompleteChecks.push({
      code: 'MEDICINE_CATALOGUE_MATCH_NOT_CONFIRMED',
      medicationRecordIds: unconfirmed.map((med) => med.medicationRecordId),
      message: 'These active prescription records do not have a clinician-confirmed catalogue identity and were excluded from ingredient-level screening.',
    });
  }

  // Drug-drug: inspect each pair in both labels. Only explicit ingredient-name
  // mentions are surfaced; they are not automatically labelled a confirmed interaction.
  let pairCount = 0;
  for (let i = 0; i < ingredientEntries.length; i += 1) {
    for (let j = i + 1; j < ingredientEntries.length; j += 1) {
      pairCount += 1;
      const [keyA, ingredientA] = ingredientEntries[i];
      const [keyB, ingredientB] = ingredientEntries[j];
      const evidenceA = evidenceByIngredient.get(keyA);
      const evidenceB = evidenceByIngredient.get(keyB);
      const mentionsBInALabel = evidenceA
        ? sectionText(evidenceA).filter((item) => item.section === 'DRUG_INTERACTIONS')
            .find((item) => ingredientB.aliases.some((alias) => containsTerm(item.text, alias)))
        : undefined;
      const mentionsAInBLabel = evidenceB
        ? sectionText(evidenceB).filter((item) => item.section === 'DRUG_INTERACTIONS')
            .find((item) => ingredientA.aliases.some((alias) => containsTerm(item.text, alias)))
        : undefined;
      const directMention = mentionsBInALabel ?? mentionsAInBLabel;
      if (directMention) {
        findings.push({
          id: `DDI_${keyA}_${keyB}`,
          type: 'DRUG_DRUG_LABEL_TEXT_MENTION',
          status: 'POTENTIAL_ISSUE_REQUIRES_CLINICIAN_REVIEW',
          ingredients: [ingredientA.name, ingredientB.name],
          medicationRecordIds: [...ingredientA.medicationRecordIds, ...ingredientB.medicationRecordIds],
          evidenceSource: 'openFDA_DRUG_LABEL',
          evidenceSection: directMention.section,
          sourceSetId: directMention.setId ?? null,
          sourceUrl: directMention.sourceUrl,
          evidenceExcerpt: evidenceSnippet(directMention.text, ingredientB.name),
          interpretationBoundary: 'A label text mention is a screening signal, not a confirmed patient-specific interaction or severity assessment.',
        });
      } else {
        incompleteChecks.push({
          code: 'PAIR_NOT_ESTABLISHED_BY_AVAILABLE_LABELS',
          ingredients: [ingredientA.name, ingredientB.name],
          evidenceStatus: evidenceA?.status !== 'EVIDENCE_FOUND' || evidenceB?.status !== 'EVIDENCE_FOUND'
            ? 'FDA_LABEL_EVIDENCE_INCOMPLETE'
            : 'NO_DIRECT_PAIR_MENTION_IDENTIFIED_IN_RETRIEVED_LABELS',
          message: 'No direct pair mention was identified in the retrieved labels. This is not evidence that the combination has no interaction.',
        });
      }
    }
  }
  if (!pairCount && ingredientEntries.length < 2) {
    incompleteChecks.push({
      code: 'INSUFFICIENT_CONFIRMED_INGREDIENTS_FOR_PAIR_SCREEN',
      message: 'At least two clinician-confirmed active ingredients are required for pairwise screening.',
    });
  }

  // Drug-condition: only surface a condition when its explicit term occurs in a
  // contraindication/warning section for a confirmed ingredient.
  for (const [key, ingredient] of ingredientEntries) {
    const evidence = evidenceByIngredient.get(key);
    if (!evidence) continue;
    for (const item of sectionText(evidence).filter((section) => ['CONTRAINDICATIONS', 'WARNINGS', 'BOXED_WARNING'].includes(section.section))) {
      for (const conditionCode of input.conditions) {
        const terms = CONDITION_TERMS[conditionCode] ?? [];
        const matched = terms.find((term) => containsTerm(item.text, term));
        if (matched) {
          findings.push({
            id: `CONDITION_${key}_${conditionCode}`,
            type: 'DRUG_CONDITION_LABEL_TEXT_MENTION',
            status: 'POTENTIAL_ISSUE_REQUIRES_CLINICIAN_REVIEW',
            ingredient: ingredient.name,
            conditionCode,
            medicationRecordIds: ingredient.medicationRecordIds,
            evidenceSource: 'openFDA_DRUG_LABEL',
            evidenceSection: item.section,
            sourceSetId: item.setId ?? null,
            sourceUrl: item.sourceUrl,
            evidenceExcerpt: evidenceSnippet(item.text, matched),
            interpretationBoundary: 'A condition term in a label section requires clinical interpretation; it is not an automated contraindication determination.',
          });
        }
      }
    }
  }

  // Allergy/reaction: do not equate any reported reaction with a confirmed allergy.
  const reportedAllergyText = [
    ...input.allergy.answers
      .filter((answer) => answer.answer?.toUpperCase() === 'YES')
      .map((answer) => [answer.question, answer.details].filter(Boolean).join(' ')),
    ...(input.allergy.entries ?? []).map((entry) => [entry.substance, entry.reaction, entry.reactionType].filter(Boolean).join(' ')),
  ].join(' ');
  if (input.allergy.state === 'REACTION_REPORTED_REQUIRES_CLINICIAN_REVIEW') {
    let matchedAllergy = false;
    for (const [key, ingredient] of ingredientEntries) {
      const aliases = ingredient.aliases;
      const matched = aliases.find((alias) => containsTerm(reportedAllergyText, alias));
      if (matched) {
        matchedAllergy = true;
        findings.push({
          id: `ALLERGY_${key}`,
          type: 'REPORTED_REACTION_INGREDIENT_NAME_MATCH',
          status: 'POTENTIAL_ISSUE_REQUIRES_CLINICIAN_REVIEW',
          ingredient: ingredient.name,
          medicationRecordIds: ingredient.medicationRecordIds,
          evidenceSource: 'APEXCARE_GENERAL_HISTORY',
          evidenceExcerpt: evidenceSnippet(reportedAllergyText, matched),
          interpretationBoundary: 'Patient-reported reaction text matches an ingredient name. Confirm whether this was an allergy, intolerance, side effect or another event.',
        });
      }
    }
    if (!matchedAllergy) {
      incompleteChecks.push({
        code: 'REPORTED_REACTION_NOT_MAPPED_TO_INGREDIENT',
        message: 'A medicine reaction was reported but could not be mapped to a confirmed catalogue ingredient from the available history text.',
      });
    }
  } else if (['NOT_ASSESSED', 'UNKNOWN', 'DECLINED'].includes(input.allergy.state)) {
    incompleteChecks.push({
      code: 'ALLERGY_STATUS_NOT_CONFIRMED',
      message: 'Allergy/reaction status is incomplete. Missing information is not equivalent to no known allergies.',
    });
  }

  // Lab-related review: only link a verified lab to an explicit monitoring term
  // in an FDA warning/precaution section. No numeric thresholds are inferred.
  const labEvidenceFindings: Array<Record<string, unknown>> = [];
  for (const [key, ingredient] of ingredientEntries) {
    const evidence = evidenceByIngredient.get(key);
    if (!evidence) continue;
    const warningSections = sectionText(evidence).filter((item) =>
      ['WARNINGS', 'BOXED_WARNING', 'CONTRAINDICATIONS', 'SPECIAL_POPULATIONS'].includes(item.section),
    );
    for (const lab of input.labs) {
      const labText = `${lab.testName} ${lab.normalizedTestName}`;
      const labGroup = LAB_TERMS.find((group) => group.aliases.some((alias) => containsTerm(labText, alias)));
      if (!labGroup) continue;
      const evidenceMatch = warningSections.find((item) =>
        LAB_TERMS.find((group) => group.code === labGroup.code)?.aliases.some((alias) => containsTerm(item.text, alias)),
      );
      if (!evidenceMatch) continue;
      labEvidenceFindings.push({
        id: `LAB_${key}_${lab.labResultId}`,
        type: 'MEDICINE_LABEL_LAB_MONITORING_TEXT_MATCH',
        status: 'MONITORING_REVIEW_REQUIRES_CLINICIAN',
        ingredient: ingredient.name,
        medicationRecordIds: ingredient.medicationRecordIds,
        labResultId: lab.labResultId,
        labTestName: lab.testName,
        value: lab.valueNumber ?? lab.valueText,
        unit: lab.unit,
        referenceRange: lab.referenceRangeText,
        abnormalFlag: lab.abnormalFlag,
        labCollectedAt: lab.createdAt,
        evidenceSource: 'openFDA_DRUG_LABEL',
        evidenceSection: evidenceMatch.section,
        sourceSetId: evidenceMatch.setId ?? null,
        sourceUrl: evidenceMatch.sourceUrl,
        evidenceExcerpt: evidenceSnippet(evidenceMatch.text, labGroup.aliases.find((alias) => containsTerm(evidenceMatch.text, alias)) ?? labGroup.aliases[0]),
        interpretationBoundary: 'This is a label-text and verified-lab association, not a determination that the result is medication-caused or outside a clinical threshold.',
      });
    }
  }
  findings.push(...labEvidenceFindings);

  for (const [key, ingredient] of ingredientEntries) {
    const evidence = evidenceByIngredient.get(key);
    if (evidence?.status !== 'EVIDENCE_FOUND') {
      incompleteChecks.push({
        code: 'INGREDIENT_LABEL_EVIDENCE_INCOMPLETE',
        ingredient: ingredient.name,
        evidenceStatus: evidence?.status ?? 'UNAVAILABLE',
        message: 'No usable FDA label evidence was retrieved for this confirmed ingredient. This does not indicate absence of risk.',
      });
    }
  }

  const evidenceStatuses = [...evidenceByIngredient.values()].map((item) => item.status);
  const evidenceCoverage = !ingredientEntries.length || evidenceStatuses.every((status) => status === 'UNAVAILABLE')
    ? 'UNAVAILABLE'
    : evidenceStatuses.every((status) => status === 'EVIDENCE_FOUND')
      ? 'FDA_LABELS_RETRIEVED_FOR_ALL_CONFIRMED_INGREDIENTS'
      : 'PARTIAL';

  medicationPipelineDebug('safety.screen.complete', { findingCount: findings.length, incompleteCheckCount: incompleteChecks.length, evidenceCoverage });
  return {
    generatedAt: new Date().toISOString(),
    engineVersion: 'apexcare-medication-safety-v2',
    screeningStatus: incompleteChecks.length ? 'PARTIAL' : 'COMPLETED_WITH_AVAILABLE_EVIDENCE',
    evidenceCoverage,
    confirmedMedicationCount: confirmed.length,
    excludedUnconfirmedMedicationCount: unconfirmed.length,
    confirmedIngredientCount: ingredientEntries.length,
    pairwiseIngredientComparisons: pairCount,
    findings,
    incompleteChecks,
    fdaEvidenceSummary: ingredientEntries.map(([key, ingredient]) => ({
      ingredient: ingredient.name,
      status: evidenceByIngredient.get(key)?.status ?? 'UNAVAILABLE',
      recordCount: evidenceByIngredient.get(key)?.records.length ?? 0,
      retrievedAt: evidenceByIngredient.get(key)?.retrievedAt ?? null,
      limitations: evidenceByIngredient.get(key)?.limitations ?? ['No FDA evidence result was available.'],
    })),
    adverseReactionEvidence: ingredientEntries.flatMap(([key, ingredient]) => {
      const evidence = evidenceByIngredient.get(key);
      return (evidence?.records ?? []).flatMap((record) => record.sections.adverseReactions.map((excerpt) => ({
        ingredient: ingredient.name,
        source: 'openFDA_DRUG_LABEL',
        sourceSetId: record.setId ?? null,
        sourceUrl: record.sourceUrl,
        effectiveTime: record.effectiveTime ?? null,
        excerpt,
        interpretationBoundary: 'This is general label adverse-reaction information. It does not establish that this patient experienced the reaction or that a medicine caused a symptom.',
      })));
    }),
    labAiConsentGranted: input.labAiConsentGranted,
    safetyBoundary: [
      'This is a conservative evidence-screening aid, not a complete drug-interaction database or medication safety clearance.',
      'Only active medication records with clinician-confirmed catalogue matches were included in ingredient-level screening.',
      'FDA label text matches are screening signals and do not establish patient-specific causality, severity or contraindication.',
      'No mention in a retrieved label does not establish absence of risk.',
      'No medication start, stop, dose change or treatment recommendation is generated.',
      'Lab associations are limited to verified results and explicit label text; no numeric clinical thresholds are applied.',
    ],
  };
}
