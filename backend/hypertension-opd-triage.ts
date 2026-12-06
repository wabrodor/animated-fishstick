/** Deterministic routing rules from APEX_HTN_OPD_ADULT v1.1 draft.
 * This module never diagnoses, prescribes, or determines clinical disposition.
 */
export const HYPERTENSION_OPD_PROTOCOL_ID = 'APEX_HTN_OPD_ADULT' as const;
export const HYPERTENSION_OPD_PROTOCOL_VERSION = '1.1' as const;

export type ScreenAnswer = 'YES' | 'NO' | 'UNKNOWN';
export type EligibilityAnswer = 'NO' | 'YES' | 'POSSIBLE' | 'UNKNOWN';
export type TriageLevel = 'RED' | 'ORANGE' | 'YELLOW' | 'BLUE' | 'GREEN' | 'NEEDS_CLINICIAN_REVIEW';
export type PathwayStatus = 'ADULT_ELIGIBLE' | 'PAEDIATRIC_HANDOFF' | 'OBSTETRIC_HANDOFF' | 'ELIGIBILITY_REVIEW';
export type AssignedQueue = 'EMERGENCY' | 'CLINICIAN_URGENT' | 'CLINICIAN_PRIORITY' | 'CLINICIAN_ROUTINE' | 'CLINICIAN_REVIEW_REQUIRED' | 'SPECIALTY_HANDOFF';

export type EmergencyScreen = {
  focalNeurologicalDeficit: ScreenAnswer;
  alteredConsciousness: ScreenAnswer;
  seizure: ScreenAnswer;
  suddenSevereHeadache: ScreenAnswer;
  acuteVisualLoss: ScreenAnswer;
  chestPain: ScreenAnswer;
  severeBreathlessness: ScreenAnswer;
  aorticSyndromeConcern: ScreenAnswer;
  syncopeOrInstability: ScreenAnswer;
};

export type NonRedSymptom = 'ISOLATED_HEADACHE' | 'NOSEBLEED' | 'ANXIETY_PANIC' | 'DIZZINESS' | 'PALPITATIONS' | 'MILD_BREATHLESSNESS';

export type ClinicBpReading = {
  id: string;
  systolic: number;
  diastolic: number;
  source: 'CLINIC' | 'HOME_PATIENT_REPORTED' | 'HOME_DEVICE_IMPORT' | 'OTHER';
  standardizedRepeat: boolean;
  quality: 'VALID' | 'QUESTIONABLE' | 'INVALID';
};

export type HypertensionOpdTriageInput = {
  ageYears?: number | null;
  pregnancyStatus?: EligibilityAnswer;
  postpartumWithinSixWeeks?: ScreenAnswer;
  emergencyScreen: Partial<EmergencyScreen>;
  clinicianSuspectsAcuteOrganInjury?: ScreenAnswer;
  nonRedSymptoms?: Partial<Record<NonRedSymptom, ScreenAnswer>>;
  measurementContextComplete: boolean;
  measurementQuestionable?: boolean;
  repeatReadings: ClinicBpReading[];
  initialScreeningReading?: ClinicBpReading;
  knownHypertensionMedicationIssue?: boolean;
  clinicianSignificantRise?: boolean;
  clinicianApprovedPriorityModifier?: boolean;
};

export type HypertensionOpdTriageResult = {
  protocolId: typeof HYPERTENSION_OPD_PROTOCOL_ID;
  protocolVersion: typeof HYPERTENSION_OPD_PROTOCOL_VERSION;
  triageLevel: TriageLevel;
  reasonCodes: string[];
  pathwayStatus: PathwayStatus;
  measurementQuality: 'VALID' | 'INCOMPLETE' | 'QUESTIONABLE';
  usedReadingIds: string[];
  meanSystolic?: number;
  meanDiastolic?: number;
  highestObservedSystolic?: number;
  highestObservedDiastolic?: number;
  highestReadingId?: string;
  requiresImmediateAcknowledgement: boolean;
  assignedQueue: AssignedQueue;
  requiresSpecialtyNotification: boolean;
};

const emergencyReasonCodes: Record<keyof EmergencyScreen, string> = {
  focalNeurologicalDeficit: 'FOCAL_NEURO_DEFICIT',
  alteredConsciousness: 'ALTERED_CONSCIOUSNESS',
  seizure: 'SEIZURE',
  suddenSevereHeadache: 'SUDDEN_SEVERE_HEADACHE',
  acuteVisualLoss: 'ACUTE_VISUAL_LOSS',
  chestPain: 'CHEST_PAIN',
  severeBreathlessness: 'SEVERE_BREATHLESSNESS',
  aorticSyndromeConcern: 'AORTIC_SYNDROME_CONCERN',
  syncopeOrInstability: 'SYNCOPE_OR_INSTABILITY',
};

const nonRedReasonCodes: Record<NonRedSymptom, string> = {
  ISOLATED_HEADACHE: 'NON_RED_CONCERNING_SYMPTOM',
  NOSEBLEED: 'NON_RED_CONCERNING_SYMPTOM',
  ANXIETY_PANIC: 'NON_RED_CONCERNING_SYMPTOM',
  DIZZINESS: 'NON_RED_CONCERNING_SYMPTOM',
  PALPITATIONS: 'NON_RED_CONCERNING_SYMPTOM',
  MILD_BREATHLESSNESS: 'NON_RED_CONCERNING_SYMPTOM',
};

function validClinicReading(reading: ClinicBpReading): boolean {
  return reading.source === 'CLINIC'
    && reading.quality === 'VALID'
    && Number.isFinite(reading.systolic)
    && Number.isFinite(reading.diastolic)
    && reading.systolic >= 40 && reading.systolic <= 300
    && reading.diastolic >= 20 && reading.diastolic <= 200
    && reading.systolic > reading.diastolic;
}

function mean(values: number[]): number | undefined {
  if (!values.length) return undefined;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

export function evaluateHypertensionOpdTriage(input: HypertensionOpdTriageInput): HypertensionOpdTriageResult {
  const reasonCodes = new Set<string>();
  const emergencyAnswers = Object.keys(emergencyReasonCodes) as (keyof EmergencyScreen)[];
  let redTriggered = false;

  for (const key of emergencyAnswers) {
    const answer = input.emergencyScreen[key] ?? 'UNKNOWN';
    if (answer === 'YES') {
      redTriggered = true;
      reasonCodes.add(emergencyReasonCodes[key]);
    } else if (answer === 'UNKNOWN') {
      reasonCodes.add('EMERGENCY_SCREEN_INCOMPLETE');
    }
  }
  if (input.clinicianSuspectsAcuteOrganInjury === 'YES') {
    redTriggered = true;
    reasonCodes.add('CLINICIAN_SUSPECTS_ACUTE_ORGAN_INJURY');
  } else if (input.clinicianSuspectsAcuteOrganInjury === 'UNKNOWN') {
    reasonCodes.add('EMERGENCY_SCREEN_INCOMPLETE');
  }

  const pathwayStatus = getPathwayStatus(input);
  const adultEligible = pathwayStatus === 'ADULT_ELIGIBLE';
  if (pathwayStatus === 'PAEDIATRIC_HANDOFF') reasonCodes.add('PAEDIATRIC_HANDOFF');
  if (pathwayStatus === 'OBSTETRIC_HANDOFF') reasonCodes.add('PREGNANCY_OR_POSTPARTUM_HANDOFF');
  if (pathwayStatus === 'ELIGIBILITY_REVIEW') reasonCodes.add('PATHWAY_ELIGIBILITY_REVIEW_REQUIRED');

  const clinicRepeats = input.repeatReadings.filter((reading) => reading.standardizedRepeat && validClinicReading(reading));
  const usedReadingIds = clinicRepeats.map((reading) => reading.id);
  const validObservedReadings = [
    ...clinicRepeats,
    ...(input.initialScreeningReading && validClinicReading(input.initialScreeningReading) ? [input.initialScreeningReading] : []),
  ];
  const highestReading = validObservedReadings.reduce<ClinicBpReading | undefined>((highest, reading) => {
    if (!highest || Math.max(reading.systolic, reading.diastolic) > Math.max(highest.systolic, highest.diastolic)) return reading;
    return highest;
  }, undefined);
  const meanSystolic = clinicRepeats.length === 3 ? mean(clinicRepeats.map((reading) => reading.systolic)) : undefined;
  const meanDiastolic = clinicRepeats.length === 3 ? mean(clinicRepeats.map((reading) => reading.diastolic)) : undefined;

  const initial = input.initialScreeningReading && validClinicReading(input.initialScreeningReading)
    ? input.initialScreeningReading
    : undefined;
  const initialVeryHigh = !!initial && (initial.systolic >= 180 || initial.diastolic >= 120);
  const repeatVeryHigh = clinicRepeats.some((reading) => reading.systolic >= 180 || reading.diastolic >= 120);
  if (adultEligible && clinicRepeats.some((reading) => reading.systolic >= 180)) reasonCodes.add('SBP_GE_180');
  if (adultEligible && clinicRepeats.some((reading) => reading.diastolic >= 120)) reasonCodes.add('DBP_GE_120');

  const nonRedPresent = (Object.keys(nonRedReasonCodes) as NonRedSymptom[])
    .some((symptom) => input.nonRedSymptoms?.[symptom] === 'YES');
  if (nonRedPresent) reasonCodes.add('NON_RED_CONCERNING_SYMPTOM');
  if (input.knownHypertensionMedicationIssue) reasonCodes.add('MEDICATION_ISSUE');
  if (input.clinicianSignificantRise || input.clinicianApprovedPriorityModifier) reasonCodes.add('HIGH_RISK_MODIFIER');

  const enoughReadings = clinicRepeats.length === 3;
  const measurementQuality = input.measurementQuestionable
    || input.repeatReadings.some((reading) => reading.standardizedRepeat && reading.quality !== 'VALID')
    ? 'QUESTIONABLE'
    : enoughReadings && input.measurementContextComplete
      ? 'VALID'
      : 'INCOMPLETE';
  if (measurementQuality === 'INCOMPLETE') reasonCodes.add('BP_MEASUREMENT_INCOMPLETE');
  if (measurementQuality === 'QUESTIONABLE') reasonCodes.add('BP_MEASUREMENT_QUESTIONABLE');

  let triageLevel: TriageLevel;
  if (redTriggered) {
    triageLevel = 'RED';
  } else if (pathwayStatus !== 'ADULT_ELIGIBLE') {
    triageLevel = 'NEEDS_CLINICIAN_REVIEW';
  } else if (repeatVeryHigh) {
    triageLevel = 'ORANGE';
  } else if (Object.keys(emergencyReasonCodes).some((key) => (input.emergencyScreen as Record<string, ScreenAnswer | undefined>)[key] == null || (input.emergencyScreen as Record<string, ScreenAnswer | undefined>)[key] === 'UNKNOWN')
    || input.clinicianSuspectsAcuteOrganInjury === 'UNKNOWN'
    || measurementQuality !== 'VALID') {
    triageLevel = 'NEEDS_CLINICIAN_REVIEW';
  } else {
    if (initialVeryHigh) reasonCodes.add('INITIAL_VERY_HIGH_READING_NOT_CONFIRMED');
    if (meanSystolic !== undefined && meanSystolic >= 160 && meanSystolic < 180) reasonCodes.add('REPEATED_SBP_GE_160');
    if (meanDiastolic !== undefined && meanDiastolic >= 100 && meanDiastolic < 120) reasonCodes.add('REPEATED_DBP_GE_100');
    const yellow = initialVeryHigh || nonRedPresent || input.knownHypertensionMedicationIssue === true
      || input.clinicianSignificantRise === true || input.clinicianApprovedPriorityModifier === true
      || (meanSystolic !== undefined && meanSystolic >= 160 && meanSystolic < 180)
      || (meanDiastolic !== undefined && meanDiastolic >= 100 && meanDiastolic < 120);
    const blue = (meanSystolic !== undefined && meanSystolic >= 140 && meanSystolic < 160)
      || (meanDiastolic !== undefined && meanDiastolic >= 90 && meanDiastolic < 100);
    triageLevel = yellow ? 'YELLOW' : blue ? 'BLUE' : 'GREEN';
  }

  const assignedQueue: AssignedQueue = triageLevel === 'RED' ? 'EMERGENCY'
    : triageLevel === 'ORANGE' ? 'CLINICIAN_URGENT'
      : triageLevel === 'YELLOW' ? 'CLINICIAN_PRIORITY'
        : triageLevel === 'NEEDS_CLINICIAN_REVIEW' ? pathwayStatus === 'PAEDIATRIC_HANDOFF' || pathwayStatus === 'OBSTETRIC_HANDOFF' ? 'SPECIALTY_HANDOFF' : 'CLINICIAN_REVIEW_REQUIRED'
          : 'CLINICIAN_ROUTINE';

  return {
    protocolId: HYPERTENSION_OPD_PROTOCOL_ID,
    protocolVersion: HYPERTENSION_OPD_PROTOCOL_VERSION,
    triageLevel,
    reasonCodes: [...reasonCodes],
    pathwayStatus,
    measurementQuality,
    usedReadingIds,
    ...(meanSystolic !== undefined ? { meanSystolic } : {}),
    ...(meanDiastolic !== undefined ? { meanDiastolic } : {}),
    ...(highestReading ? {
      highestObservedSystolic: Math.max(...validObservedReadings.map((reading) => reading.systolic)),
      highestObservedDiastolic: Math.max(...validObservedReadings.map((reading) => reading.diastolic)),
      highestReadingId: highestReading.id,
    } : {}),
    requiresImmediateAcknowledgement: triageLevel === 'RED' || triageLevel === 'ORANGE',
    assignedQueue,
    requiresSpecialtyNotification: pathwayStatus === 'PAEDIATRIC_HANDOFF' || pathwayStatus === 'OBSTETRIC_HANDOFF',
  };
}

function getPathwayStatus(input: HypertensionOpdTriageInput): PathwayStatus {
  if (input.ageYears === undefined || input.ageYears === null || !Number.isFinite(input.ageYears) || input.ageYears < 0) return 'ELIGIBILITY_REVIEW';
  if (input.ageYears < 18) return 'PAEDIATRIC_HANDOFF';
  if (input.pregnancyStatus === 'YES' || input.pregnancyStatus === 'POSSIBLE' || input.postpartumWithinSixWeeks === 'YES') return 'OBSTETRIC_HANDOFF';
  if (input.pregnancyStatus === undefined || input.pregnancyStatus === 'UNKNOWN'
    || input.postpartumWithinSixWeeks === undefined || input.postpartumWithinSixWeeks === 'UNKNOWN') return 'ELIGIBILITY_REVIEW';
  return 'ADULT_ELIGIBLE';
}
