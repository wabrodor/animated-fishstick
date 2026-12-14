import { CareProtocol } from './models.js';

export type ChronicCondition = 'HYPERTENSION' | 'TYPE_2_DIABETES' | 'DYSLIPIDEMIA' | 'PCOS';

export type CareProtocolMilestoneDefinition = {
  key: string;
  label: string;
  offsetDays: number;
  sequence: number;
  reviewRequired?: boolean;
};

export type CareProtocolDefinition = {
  protocolKey: string;
  version: string;
  condition: ChronicCondition;
  jurisdiction: string;
  durationDays: number;
  milestones: CareProtocolMilestoneDefinition[];
  sourceDocument?: string;
  clinicalGuidance?: string;
};

// Seed only the protocol that is currently defined by the Phase 3 clinical workflow.
// Additional disease protocols should be added as versioned database records after
// their clinical schedules are approved; do not invent review intervals here.
const DEFAULT_PROTOCOLS: CareProtocolDefinition[] = [
  {
    protocolKey: 'HYPERTENSION',
    version: '1.0',
    condition: 'HYPERTENSION',
    jurisdiction: 'IN',
    durationDays: 90,
      sourceDocument: 'Indian Guidelines on Hypertension (I.G.H.)-V. 2025–2026, Journal of the Association of Physicians of India, Vol 74 Issue 5 Supplement 1.',
      clinicalGuidance: [
        'Scope: adult hypertension care-plan support; clinician makes diagnosis and treatment decisions.',
        'Office classification (adults not on antihypertensive treatment and without acute illness): optimal <120/<80; normal <130/<85; high-normal SBP 130–139 or DBP 85–89; mild hypertension SBP 140–160 or DBP 90–100; moderate SBP 160–180 or DBP 100–110; severe SBP ≥180 or DBP ≥110. If systolic and diastolic categories differ, use the higher category. Diagnosis/classification should use clinician-recorded readings across separate occasions; do not apply these cutoffs to a single reading as diagnosis.',
        'Treatment context: consider overall cardiovascular risk, established CVD, CKD, diabetes, familial hypercholesterolemia, hypertension-mediated organ damage, age, frailty, orthostatic hypotension, comorbidities and concurrent treatments. High-normal BP with high-risk conditions warrants clinician assessment for earlier pharmacotherapy; established hypertension generally needs lifestyle measures and clinician-managed pharmacotherapy. AI must not prescribe, change medicines, diagnose or set an individual target.',
        'Target context from guideline: commonly aim around 120–129/70–79 mm Hg where appropriate; avoid below 120/70. Individualize for age 65–80, age >80, frailty, orthostatic hypotension, limited life expectancy and comorbidities; clinician decides target.',
        'Routine evaluation may include urinalysis, hemoglobin, fasting glucose, serum creatinine, potassium, total cholesterol and ECG. Consider additional tests such as lipid profile, uric acid, urine albumin-creatinine ratio, echocardiogram or abdominal ultrasound when clinically indicated; account for access/cost and surface missing results without assuming them.',
        'Lifestyle support: DASH-style diet rich in fruits/vegetables and low-fat dairy with less saturated/total fat; sodium <2.4 g/day (salt <6 g/day); regular suitable aerobic activity (e.g. brisk walking 30 min on most days); tobacco cessation; avoid alcohol ideally or discuss moderation; sleep 7–8 hours; support long-term adherence. Tailor to nutrition assessment and clinician-documented limitations.',
        'Exclude BP measurement technique and home monitoring instructions from care-plan guidance. Use configured care-plan milestones as the default schedule; patient-specific goals/tasks may vary with documented context and must explain deviations for clinician review.'
      ].join(' '),
    milestones: [
      { key: 'DAY_0_BASELINE', label: 'Day 0 baseline', offsetDays: 0, sequence: 1, reviewRequired: true },
      { key: 'DAY_3_LAB_MILESTONE', label: 'Day 3 laboratory milestone', offsetDays: 3, sequence: 1, reviewRequired: true },
      { key: 'DAY_7_EARLY_REVIEW', label: 'Day 7 early execution review', offsetDays: 7, sequence: 1, reviewRequired: true },
      { key: 'DAY_14_RESPONSE_REVIEW', label: 'Day 14 response review', offsetDays: 14, sequence: 1, reviewRequired: true },
      { key: 'DAY_30_MAJOR_CHECKPOINT', label: 'Day 30 major checkpoint', offsetDays: 30, sequence: 1, reviewRequired: true },
      { key: 'DAY_60_OPTIMIZATION', label: 'Day 60 optimization review', offsetDays: 60, sequence: 1, reviewRequired: true },
      { key: 'DAY_90_OUTCOME', label: 'Day 90 outcome', offsetDays: 90, sequence: 1, reviewRequired: true },
    ],
  },
];

export async function resolveCareProtocol(condition: ChronicCondition, version?: string) {
  const query = version
    ? { condition, version }
    : { condition, status: 'ACTIVE' as const };

  const existing = await CareProtocol.findOne(query).lean();
  if (existing) return existing;

  const fallback = DEFAULT_PROTOCOLS.find((protocol) => protocol.condition === condition && (!version || protocol.version === version));
  if (!fallback) throw new Error(`CARE_PROTOCOL_NOT_CONFIGURED:${condition}${version ? `:${version}` : ''}`);

  try {
    await CareProtocol.updateOne(
      { protocolKey: fallback.protocolKey, version: fallback.version },
      { $setOnInsert: fallback },
      { upsert: true },
    );
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
  }

  const seeded = await CareProtocol.findOne({ protocolKey: fallback.protocolKey, version: fallback.version, status: 'ACTIVE' }).lean();
  if (!seeded) throw new Error(`CARE_PROTOCOL_RESOLUTION_FAILED:${condition}`);
  return seeded;
}
