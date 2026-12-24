import { afterEach, describe, expect, it, vi } from 'vitest';
import { runMedicationSafetyScreening } from '../medicine/medication-safety-engine.js';
import * as fda from '../medicine/fda-evidence.js';

afterEach(() => vi.restoreAllMocks());

describe('medication safety evidence screening', () => {
  it('does not screen unconfirmed catalogue matches as verified ingredients', async () => {
    vi.spyOn(fda, 'getFdaLabelEvidence').mockResolvedValue({
      status: 'UNAVAILABLE',
      queriedIngredients: [],
      records: [],
      limitations: [],
      retrievedAt: new Date().toISOString(),
    });
    const result = await runMedicationSafetyScreening({
      medications: [{
        medicationRecordId: 'med-1',
        name: 'OCR medicine',
        strength: '10 mg',
        route: 'oral',
        frequency: 'daily',
        catalogueMatch: { status: 'PENDING_CONFIRMATION', ingredients: [] },
      }],
      allergy: { state: 'NOT_ASSESSED', answers: [] },
      conditions: ['HYPERTENSION'],
      labs: [],
      labAiConsentGranted: false,
    });
    expect(result.confirmedIngredientCount).toBe(0);
    expect(result.excludedUnconfirmedMedicationCount).toBe(1);
    expect(result.incompleteChecks.some((item: any) => item.code === 'MEDICINE_CATALOGUE_MATCH_NOT_CONFIRMED')).toBe(true);
  });

  it('excludes legacy system auto-matches until a clinician reconfirms identity', async () => {
    const lookup = vi.spyOn(fda, 'getFdaLabelEvidence').mockResolvedValue({
      status: 'EVIDENCE_FOUND', queriedIngredients: ['ingredient a'], records: [], limitations: [], retrievedAt: new Date().toISOString(),
    });
    const result = await runMedicationSafetyScreening({
      medications: [{
        medicationRecordId: 'legacy-med', name: 'Product A', strength: '5 mg', route: 'oral', frequency: 'daily',
        catalogueMatch: { status: 'CONFIRMED', confirmationSource: 'SYSTEM_AUTO_MATCH', medicineCatalogueId: 'legacy-catalogue', ingredients: [{ ingredientName: 'Ingredient A', normalizedIngredient: 'ingredient a' }] },
      }],
      allergy: { state: 'NO_MEDICINE_REACTION_REPORTED', answers: [] }, conditions: [], labs: [], labAiConsentGranted: false,
    });
    expect(result.confirmedIngredientCount).toBe(0);
    expect(result.excludedUnconfirmedMedicationCount).toBe(1);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not call no FDA label match a clean interaction result', async () => {
    vi.spyOn(fda, 'getFdaLabelEvidence').mockResolvedValue({
      status: 'NO_LABEL_MATCH',
      queriedIngredients: ['ingredient a'],
      records: [],
      limitations: ['No label does not mean no risk.'],
      retrievedAt: new Date().toISOString(),
    });
    const result = await runMedicationSafetyScreening({
      medications: [{
        medicationRecordId: 'med-1',
        name: 'Product A',
        strength: '5 mg',
        route: 'oral',
        frequency: 'daily',
        catalogueMatch: {
          status: 'CONFIRMED',
          confirmationSource: 'CLINICIAN',
          medicineCatalogueId: 'catalogue-1',
          brandName: 'Product A',
          ingredients: [{ ingredientName: 'Ingredient A', normalizedIngredient: 'ingredient a' }],
        },
      }],
      allergy: { state: 'NO_MEDICINE_REACTION_REPORTED', answers: [] },
      conditions: [],
      labs: [],
      labAiConsentGranted: false,
    });
    expect(result.evidenceCoverage).toBe('PARTIAL');
    expect(result.incompleteChecks.some((item: any) => item.evidenceStatus === 'NO_DIRECT_PAIR_MENTION_IDENTIFIED_IN_RETRIEVED_LABELS')).toBe(false);
    expect(result.fdaEvidenceSummary[0].status).toBe('NO_LABEL_MATCH');
  });

  it('compares each confirmed ingredient pair and only flags direct label mentions', async () => {
    vi.spyOn(fda, 'getFdaLabelEvidence').mockImplementation(async (names: string[]) => ({
      status: 'EVIDENCE_FOUND',
      queriedIngredients: names,
      records: [{
        source: 'openFDA_DRUG_LABEL',
        setId: 'label-1',
        brandNames: [],
        genericNames: names,
        manufacturerNames: [],
        sections: {
          boxedWarning: [],
          contraindications: [],
          drugInteractions: names[0] === 'ingredient a' ? ['Concomitant use with Ingredient B may increase exposure.'] : [],
          warnings: [],
          adverseReactions: [],
          useInSpecificPopulations: [],
        },
        sourceUrl: 'https://open.fda.gov/apis/drug/label/',
      }],
      limitations: [],
      retrievedAt: new Date().toISOString(),
    }));
    const meds = ['Ingredient A', 'Ingredient B', 'Ingredient C'].map((name, index) => ({
      medicationRecordId: `med-${index}`,
      name: `Product ${index}`,
      strength: '10 mg',
      route: 'oral',
      frequency: 'daily',
      catalogueMatch: {
        status: 'CONFIRMED',
        medicineCatalogueId: `catalogue-${index}`,
        brandName: `Product ${index}`,
        ingredients: [{ ingredientName: name, normalizedIngredient: name.toLowerCase() }],
      },
    }));
    const result = await runMedicationSafetyScreening({
      medications: meds,
      allergy: { state: 'NO_MEDICINE_REACTION_REPORTED', answers: [] },
      conditions: [],
      labs: [],
      labAiConsentGranted: false,
    });
    expect(result.pairwiseIngredientComparisons).toBe(3);
    expect(result.findings.some((item: any) => item.type === 'DRUG_DRUG_LABEL_TEXT_MENTION')).toBe(true);
    expect(result.incompleteChecks.filter((item: any) => item.code === 'PAIR_NOT_ESTABLISHED_BY_AVAILABLE_LABELS')).toHaveLength(2);
  });

  it('links a verified lab only when a retrieved warning section explicitly mentions its monitoring term', async () => {
    vi.spyOn(fda, 'getFdaLabelEvidence').mockResolvedValue({
      status: 'EVIDENCE_FOUND',
      queriedIngredients: ['ingredient a'],
      records: [{
        source: 'openFDA_DRUG_LABEL',
        setId: 'label-lab',
        brandNames: [],
        genericNames: ['ingredient a'],
        manufacturerNames: [],
        sections: {
          boxedWarning: [],
          contraindications: [],
          drugInteractions: [],
          warnings: ['Monitor serum potassium and renal function during treatment.'],
          adverseReactions: [],
          useInSpecificPopulations: [],
        },
        sourceUrl: 'https://open.fda.gov/apis/drug/label/',
      }],
      limitations: [],
      retrievedAt: new Date().toISOString(),
    });
    const result = await runMedicationSafetyScreening({
      medications: [{
        medicationRecordId: 'med-lab',
        name: 'Product A',
        strength: '5 mg',
        route: 'oral',
        frequency: 'daily',
        catalogueMatch: {
          status: 'CONFIRMED',
          confirmationSource: 'CLINICIAN',
          medicineCatalogueId: 'catalogue-lab',
          brandName: 'Product A',
          ingredients: [{ ingredientName: 'Ingredient A', normalizedIngredient: 'ingredient a' }],
        },
      }],
      allergy: { state: 'NO_MEDICINE_REACTION_REPORTED', answers: [] },
      conditions: [],
      labs: [{
        labResultId: 'lab-1',
        testName: 'Serum Potassium',
        normalizedTestName: 'potassium',
        valueNumber: 5.2,
        valueText: '5.2',
        unit: 'mmol/L',
        referenceRangeText: '3.5-5.1',
        abnormalFlag: 'HIGH',
        createdAt: new Date().toISOString(),
      }],
      labAiConsentGranted: false,
    });
    expect(result.findings.some((item: any) => item.type === 'MEDICINE_LABEL_LAB_MONITORING_TEXT_MATCH')).toBe(true);
  });

});
