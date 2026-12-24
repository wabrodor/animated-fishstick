import { describe, expect, it } from 'vitest';
import {
  compareConfirmedProducts,
  resolveConfirmedIdentityCandidates,
} from '../medication-reconciliation.js';

function medication(overrides: any = {}): any {
  return {
    name: 'Metformin 500 mg',
    strength: '500 mg',
    route: 'oral',
    dose: '1 tablet',
    frequency: 'twice daily',
    status: 'CURRENT',
    catalogueMatch: {
      status: 'CONFIRMED',
      confirmationSource: 'CLINICIAN',
      medicineCatalogueId: 'catalogue-a',
      dosageForm: 'tablet',
      releaseType: 'immediate',
      ingredients: [{
        ingredientName: 'Metformin',
        normalizedIngredient: 'metformin',
        strengthText: '500 mg',
      }],
    },
    ...overrides,
  };
}

describe('confirmed medication catalogue identity', () => {
  it('treats equivalent mass units as the same ingredient strength', () => {
    const prescribed = medication();
    const reported = medication({
      catalogueMatch: {
        ...prescribed.catalogueMatch,
        medicineCatalogueId: 'catalogue-b',
        ingredients: [{
          ingredientName: 'Metformin',
          normalizedIngredient: 'metformin',
          strengthText: '0.5 g',
        }],
      },
    });

    expect(compareConfirmedProducts(prescribed, reported)).toBe('MATCH');
    expect(resolveConfirmedIdentityCandidates(prescribed, [reported]).kind).toBe('MATCH');
  });

  it('does not let same name, strength and route override different confirmed ingredients', () => {
    const prescribed = medication();
    const reported = medication({
      catalogueMatch: {
        ...prescribed.catalogueMatch,
        medicineCatalogueId: 'catalogue-b',
        ingredients: [{
          ingredientName: 'Gliclazide',
          normalizedIngredient: 'gliclazide',
          strengthText: '500 mg',
        }],
      },
    });

    expect(compareConfirmedProducts(prescribed, reported)).toBe('DIFFERENT');
    expect(resolveConfirmedIdentityCandidates(prescribed, [reported]).kind).toBe('DIFFERENT');
  });

  it('does not infer equivalence when release type is missing', () => {
    const prescribed = medication();
    const reported = medication({
      catalogueMatch: {
        ...prescribed.catalogueMatch,
        medicineCatalogueId: 'catalogue-b',
        releaseType: undefined,
      },
    });

    expect(compareConfirmedProducts(prescribed, reported)).toBe('INCOMPLETE');
    expect(resolveConfirmedIdentityCandidates(prescribed, [reported]).kind).toBe('INCOMPLETE');
  });

  it('matches a different brand when the confirmed ingredient identity is equivalent', () => {
    const prescribed = medication();
    const reported = medication({
      name: 'Generic Metformin',
      catalogueMatch: {
        ...prescribed.catalogueMatch,
        medicineCatalogueId: 'catalogue-b',
      },
    });

    expect(resolveConfirmedIdentityCandidates(prescribed, [reported]).kind).toBe('MATCH');
  });

  it('marks conflicting multiple catalogue candidates as ambiguous', () => {
    const prescribed = medication();
    const equivalent = medication({
      name: 'Generic Metformin',
      catalogueMatch: {
        ...prescribed.catalogueMatch,
        medicineCatalogueId: 'catalogue-b',
      },
    });
    const different = medication({
      catalogueMatch: {
        ...prescribed.catalogueMatch,
        medicineCatalogueId: 'catalogue-c',
        ingredients: [{
          ingredientName: 'Gliclazide',
          normalizedIngredient: 'gliclazide',
          strengthText: '500 mg',
        }],
      },
    });

    expect(resolveConfirmedIdentityCandidates(prescribed, [equivalent, different]).kind).toBe('AMBIGUOUS');
  });
});
