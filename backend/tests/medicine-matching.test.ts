import { describe, expect, it } from 'vitest';
import { buildMedicineSearchTrigrams, normalizeMedicineText } from '../medicine/normalization.js';
import { catalogueIdentityWarnings } from '../medicine/identity-verification.js';

describe('medicine matching normalization primitives', () => {
  it('normalizes case, trademark marks and punctuation', () => {
    expect(normalizeMedicineText('  ATORVASTATIN® 10 MG ')).toBe('atorvastatin 10 mg');
  });

  it('retrieves similar spellings with overlapping trigrams without treating them as identity proof', () => {
    const ocr = buildMedicineSearchTrigrams('Amodipine');
    const catalogue = buildMedicineSearchTrigrams('Amlodipine');
    const overlap = ocr.filter((gram) => catalogue.includes(gram));
    expect(overlap.length).toBeGreaterThanOrEqual(4);
    expect(ocr).toContain('mod');
  });

  it('flags ingredient and strength review instead of silently confirming a mismatch', () => {
    const warnings = catalogueIdentityWarnings({
      prescriptionStrength: '10 mg',
      ingredients: [{ strengthText: '5mg' }],
      dosageFormAvailable: false,
    });
    expect(warnings).toContain('STRENGTH_MISMATCH');
    expect(warnings).toContain('PRESCRIPTION_INGREDIENTS_REQUIRE_SOURCE_REVIEW');
    expect(warnings).toContain('DOSAGE_FORM_NOT_AVAILABLE_IN_CATALOGUE');
  });

  it('accepts equivalent unit spacing and ordering for a combination strength', () => {
    const warnings = catalogueIdentityWarnings({
      prescriptionStrength: '500 mg + 5 mg',
      ingredients: [{ strengthText: '5mg' }, { strengthText: '500mg' }],
      dosageFormAvailable: true,
    });
    expect(warnings).not.toContain('STRENGTH_MISMATCH');
  });

  it('warns when the selected catalogue composition does not match the prescription name', () => {
    const warnings = catalogueIdentityWarnings({
      prescriptionName: 'Amlodipine',
      catalogueBrandName: 'Amlodipine AT',
      prescriptionStrength: '5 mg',
      ingredients: [
        { ingredientName: 'Amlodipine', strengthText: '5mg' },
        { ingredientName: 'Atenolol', strengthText: '50mg' },
      ],
      dosageFormAvailable: true,
    });
    expect(warnings).toContain('PRESCRIPTION_NAME_DOES_NOT_MATCH_CATALOGUE');
  });
});
