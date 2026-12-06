import { describe, expect, it } from 'vitest';
import { evaluateHypertensionOpdTriage, type HypertensionOpdTriageInput, type ScreenAnswer } from '../hypertension-opd-triage.js';

const allNo: Record<string, ScreenAnswer> = {
  focalNeurologicalDeficit: 'NO',
  alteredConsciousness: 'NO',
  seizure: 'NO',
  suddenSevereHeadache: 'NO',
  acuteVisualLoss: 'NO',
  chestPain: 'NO',
  severeBreathlessness: 'NO',
  aorticSyndromeConcern: 'NO',
  syncopeOrInstability: 'NO',
};

function inputFor(
  pressures: Array<[number, number]> = [[120, 75], [122, 76], [118, 74]],
  overrides: Partial<HypertensionOpdTriageInput> = {},
): HypertensionOpdTriageInput {
  return {
    ageYears: 45,
    pregnancyStatus: 'NO',
    postpartumWithinSixWeeks: 'NO',
    emergencyScreen: { ...allNo },
    measurementContextComplete: true,
    repeatReadings: pressures.map(([systolic, diastolic], index) => ({
      id: `repeat-${index + 1}`,
      systolic,
      diastolic,
      source: 'CLINIC',
      standardizedRepeat: true,
      quality: 'VALID',
    })),
    ...overrides,
  };
}

describe('adult hypertension OPD deterministic routing rules (draft v1.1)', () => {
  it('routes RED for chest pain with repeat BP 184/124', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[184, 124], [182, 120], [180, 120]], { emergencyScreen: { ...allNo, chestPain: 'YES' } }));
    expect(result.triageLevel).toBe('RED');
    expect(result.assignedQueue).toBe('EMERGENCY');
    expect(result.reasonCodes).toContain('CHEST_PAIN');
    expect(result.reasonCodes).toContain('SBP_GE_180');
    expect(result.requiresImmediateAcknowledgement).toBe(true);
  });

  it('routes RED for new focal neurological symptoms even when BP is 168/104', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[168, 104], [166, 102], [170, 106]], { emergencyScreen: { ...allNo, focalNeurologicalDeficit: 'YES' } }));
    expect(result.triageLevel).toBe('RED');
    expect(result.reasonCodes).toContain('FOCAL_NEURO_DEFICIT');
  });

  it('routes RED for facial droop / speech difficulty at a low BP', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[136, 84], [134, 82], [138, 86]], { emergencyScreen: { ...allNo, focalNeurologicalDeficit: 'YES' } }));
    expect(result.triageLevel).toBe('RED');
  });

  it('routes ORANGE when any one standardized reading reaches 184/122', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[184, 122], [150, 90], [148, 88]]));
    expect(result.triageLevel).toBe('ORANGE');
    expect(result.assignedQueue).toBe('CLINICIAN_URGENT');
    expect(result.requiresImmediateAcknowledgement).toBe(true);
  });

  it('routes YELLOW for mean repeat BP 170/106', () => {
    expect(evaluateHypertensionOpdTriage(inputFor([[168, 104], [170, 106], [172, 108]])).triageLevel).toBe('YELLOW');
  });

  it('routes BLUE for mean repeat BP 152/94', () => {
    expect(evaluateHypertensionOpdTriage(inputFor([[150, 92], [152, 94], [154, 96]])).triageLevel).toBe('BLUE');
  });

  it('uses systolic OR diastolic for ORANGE', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[184, 112], [150, 90], [148, 88]]));
    expect(result.triageLevel).toBe('ORANGE');
    expect(result.reasonCodes).toContain('SBP_GE_180');
  });

  it('routes YELLOW for mean DBP 112 even when mean SBP is below 160', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[136, 110], [138, 112], [140, 114]]));
    expect(result.triageLevel).toBe('YELLOW');
    expect(result.reasonCodes).toContain('REPEATED_DBP_GE_100');
  });

  it('routes RED for severe breathlessness at low BP', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[132, 82], [130, 80], [134, 84]], { emergencyScreen: { ...allNo, severeBreathlessness: 'YES' } }));
    expect(result.triageLevel).toBe('RED');
    expect(result.reasonCodes).toContain('SEVERE_BREATHLESSNESS');
  });

  it('routes pregnancy/postpartum cases out of the adult threshold engine', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[184, 122], [182, 120], [180, 120]], { pregnancyStatus: 'POSSIBLE' }));
    expect(result.triageLevel).toBe('NEEDS_CLINICIAN_REVIEW');
    expect(result.pathwayStatus).toBe('OBSTETRIC_HANDOFF');
    expect(result.assignedQueue).toBe('SPECIALTY_HANDOFF');
    expect(result.requiresSpecialtyNotification).toBe(true);
    expect(result.reasonCodes).not.toContain('SBP_GE_180');
  });

  it('keeps an isolated headache from becoming RED; high BP still routes ORANGE', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[186, 116], [180, 110], [178, 108]], {
      nonRedSymptoms: { ISOLATED_HEADACHE: 'YES' },
    }));
    expect(result.triageLevel).toBe('ORANGE');
    expect(result.reasonCodes).not.toContain('SUDDEN_SEVERE_HEADACHE');
  });

  it('requires clinician review when an emergency screen answer is unknown', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[132, 82], [130, 80], [134, 84]], {
      emergencyScreen: { ...allNo, chestPain: 'UNKNOWN' },
    }));
    expect(result.triageLevel).toBe('NEEDS_CLINICIAN_REVIEW');
    expect(result.reasonCodes).toContain('EMERGENCY_SCREEN_INCOMPLETE');
    expect(result.assignedQueue).toBe('CLINICIAN_REVIEW_REQUIRED');
  });

  it('requires eligibility review when age or pregnancy status is unknown', () => {
    const missingAge = evaluateHypertensionOpdTriage(inputFor([[120, 75], [122, 76], [118, 74]], { ageYears: undefined }));
    const unknownPregnancy = evaluateHypertensionOpdTriage(inputFor([[120, 75], [122, 76], [118, 74]], { pregnancyStatus: 'UNKNOWN' }));
    expect(missingAge.pathwayStatus).toBe('ELIGIBILITY_REVIEW');
    expect(missingAge.triageLevel).toBe('NEEDS_CLINICIAN_REVIEW');
    expect(unknownPregnancy.pathwayStatus).toBe('ELIGIBILITY_REVIEW');
  });

  it('routes paediatric patients to the paediatric handoff without adult BP classification', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[184, 122], [182, 120], [180, 120]], { ageYears: 17 }));
    expect(result.pathwayStatus).toBe('PAEDIATRIC_HANDOFF');
    expect(result.triageLevel).toBe('NEEDS_CLINICIAN_REVIEW');
    expect(result.assignedQueue).toBe('SPECIALTY_HANDOFF');
  });

  it('returns ORANGE from an available valid repeat despite an incomplete three-reading set', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[184, 122]], { measurementContextComplete: false }));
    expect(result.triageLevel).toBe('ORANGE');
    expect(result.measurementQuality).toBe('INCOMPLETE');
  });

  it('does not treat a very-high screening value as confirmed when repeats are below ORANGE', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[158, 98], [156, 96], [154, 94]], {
      initialScreeningReading: { id: 'screen-1', systolic: 184, diastolic: 124, source: 'CLINIC', standardizedRepeat: false, quality: 'VALID' },
    }));
    expect(result.triageLevel).toBe('YELLOW');
    expect(result.reasonCodes).toContain('INITIAL_VERY_HIGH_READING_NOT_CONFIRMED');
  });

  it('does not silently downgrade two repeat readings to GREEN', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([[120, 75], [122, 76]], { measurementContextComplete: false }));
    expect(result.triageLevel).toBe('NEEDS_CLINICIAN_REVIEW');
    expect(result.measurementQuality).toBe('INCOMPLETE');
  });

  it('preserves clinic readings separately from home readings and computes only from clinic repeats', () => {
    const result = evaluateHypertensionOpdTriage(inputFor([
      [150, 92], [152, 94], [154, 96],
    ], {
      repeatReadings: [
        ...[[150, 92], [152, 94], [154, 96]].map(([systolic, diastolic], index) => ({ id: `clinic-${index + 1}`, systolic, diastolic, source: 'CLINIC' as const, standardizedRepeat: true, quality: 'VALID' as const })),
        { id: 'home-1', systolic: 220, diastolic: 140, source: 'HOME_PATIENT_REPORTED', standardizedRepeat: true, quality: 'VALID' },
      ],
    }));
    expect(result.triageLevel).toBe('BLUE');
    expect(result.usedReadingIds).toEqual(['clinic-1', 'clinic-2', 'clinic-3']);
    expect(result.meanSystolic).toBe(152);
    expect(result.reasonCodes).not.toContain('SBP_GE_180');
  });

  it('preserves the source protocol identity and exposes no treatment recommendation', () => {
    const result = evaluateHypertensionOpdTriage(inputFor());
    expect(result.protocolId).toBe('APEX_HTN_OPD_ADULT');
    expect(result.protocolVersion).toBe('1.1');
    expect(result).not.toHaveProperty('medication');
    expect(result).not.toHaveProperty('treatment');
  });
});
