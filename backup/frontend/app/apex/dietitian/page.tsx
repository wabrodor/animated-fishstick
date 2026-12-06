'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ClipboardCheck, Clock3, RefreshCw, Send, Utensils } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexDietitianQueue, submitDietitianAssessment } from '@/lib/api';
import type { ApexCareEnrollment } from '@/types/api';

type AssessmentData = {
  dietaryPattern?: string;
  foodPreferences?: string;
  allergiesOrIntolerances?: string;
  activityLevel?: string;
  nutritionGoals?: string;
};

function fullName(item: ApexCareEnrollment) {
  const name = item.patient?.name;
  return name ? [name.first, name.last].filter(Boolean).join(' ') : `Patient ${item.patientId.slice(-6)}`;
}
function activeConditions(item: ApexCareEnrollment) {
  return item.patient?.conditions?.filter((condition) => condition.status !== 'INACTIVE') ?? [];
}
function conditionText(item: ApexCareEnrollment) {
  const conditions = activeConditions(item);
  return conditions.length ? [...new Set(conditions.map((condition) => condition.code.replaceAll('_', ' ')))].join(' · ') : 'Condition not recorded';
}
function hasHypertension(item: ApexCareEnrollment) {
  return activeConditions(item).some((condition) => condition.code === 'HYPERTENSION');
}
function stringField(data: Record<string, unknown> | undefined, key: keyof AssessmentData) {
  const value = data?.[key];
  return typeof value === 'string' ? value : '';
}

export default function DietitianQueue() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_DIETITIAN']}><DietitianContent /></ApexRoleGate></Gate>;
}

function DietitianContent() {
  const [items, setItems] = useState<ApexCareEnrollment[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [remarks, setRemarks] = useState('');
  const [dietaryPattern, setDietaryPattern] = useState('');
  const [foodPreferences, setFoodPreferences] = useState('');
  const [allergiesOrIntolerances, setAllergiesOrIntolerances] = useState('');
  const [activityLevel, setActivityLevel] = useState('');
  const [nutritionGoals, setNutritionGoals] = useState('');
  const [referralCaseId, setReferralCaseId] = useState('');
  const [queueError, setQueueError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadQueue = useCallback(async (silent = false) => {
    if (!silent) setQueueError(null);
    try {
      setItems(await apexDietitianQueue());
    } catch (e) {
      if (!silent) setQueueError(e instanceof Error ? e.message : 'Unable to load dietitian queue.');
    }
  }, []);

  useEffect(() => { void loadQueue(); }, [loadQueue]);
  const selected = useMemo(() => items?.find((item) => item._id === selectedId) ?? null, [items, selectedId]);
  const selectedEligible = Boolean(selected && hasHypertension(selected));
  const canCreateAssessment = selectedEligible;
  const formReadOnly = false;

  function openAssessment(item: ApexCareEnrollment) {
    const data = item.assessment?.assessmentData;
    setSelectedId(item._id);
    setRemarks(item.assessment?.remarks ?? '');
    setDietaryPattern(stringField(data, 'dietaryPattern'));
    setFoodPreferences(stringField(data, 'foodPreferences'));
    setAllergiesOrIntolerances(stringField(data, 'allergiesOrIntolerances'));
    setActivityLevel(stringField(data, 'activityLevel'));
    setNutritionGoals(stringField(data, 'nutritionGoals'));
    setReferralCaseId('');
    setSubmitError(null);
    setSubmitMessage(null);
  }

  async function saveAssessment() {
    if (!selected) return;
    if (!hasHypertension(selected)) {
      setSubmitError('Nutrition plans are currently available for hypertension enrollments only.');
      return;
    }
    if (canCreateAssessment && !remarks.trim()) {
      setSubmitError('Add the dietitian assessment notes before saving the nutrition plan.');
      return;
    }
    if (!canCreateAssessment) return;

    setBusy(true);
    setSubmitError(null);
    setSubmitMessage(null);
    try {
      const result = await submitDietitianAssessment(selected.patientId, {
        remarks: remarks.trim(),
        reviewReason: referralCaseId ? 'CLINICIAN_REFERRAL' : 'ROUTINE_90_DAY',
        ...(referralCaseId ? { referralCaseId } : {}),
        assessmentData: {
          dietaryPattern: dietaryPattern.trim(),
          foodPreferences: foodPreferences.trim(),
          allergiesOrIntolerances: allergiesOrIntolerances.trim(),
          activityLevel: activityLevel.trim(),
          nutritionGoals: nutritionGoals.trim(),
          schemaVersion: 1,
        },
      });
      const submittedAssessment = result.assessment;
      // Reflect the accepted submission immediately; do not rely on a page reload
      // or on the queue refresh completing before the form updates.
      setItems((current) => current?.map((item) => item._id === selected._id ? {
        ...item,
        dietitianAssessmentStatus: 'COMPLETED',
        assessment: {
          remarks: submittedAssessment?.remarks ?? remarks.trim(),
          assessmentData: submittedAssessment?.assessmentData ?? {
            dietaryPattern: dietaryPattern.trim(),
            foodPreferences: foodPreferences.trim(),
            allergiesOrIntolerances: allergiesOrIntolerances.trim(),
            activityLevel: activityLevel.trim(),
            nutritionGoals: nutritionGoals.trim(),
            schemaVersion: 1,
          },
          completedAt: new Date().toISOString(),
        },
        nutritionPlan: result.nutritionPlan,
      } : item) ?? current);

      setSubmitMessage(result.carePlanAttached
        ? `Nutrition plan v${result.nutritionPlan.version} saved and attached to the active care plan. No clinician approval is required.`
        : `Nutrition plan v${result.nutritionPlan.version} saved. It will attach automatically when a clinician activates a care plan.`);
      await loadQueue(true);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : 'Unable to submit dietitian assessment.');
      // The API may have accepted the assessment before a later scheduling step
      // failed. Refresh the queue so the UI shows the server's real status.
      await loadQueue(true);
    } finally {
      setBusy(false);
    }
  }

  const pendingCount = items?.filter((item) => !item.nutritionPlan).length ?? 0;
  const generatingCount = items?.filter((item) => item.nutritionPlan && new Date(item.nutritionPlan.nextReviewAt) <= new Date()).length ?? 0;

  return <ApexShell title="Dietitian workspace" subtitle="Create and review nutrition plans separately. Nutrition plans do not require clinician approval and attach to the active care plan.">
    <section className="grid g3 section dietitian-stat-grid">
      <div className="card glass stat"><Utensils size={19} /><small>Patients handed off</small><strong>{items?.length ?? '…'}</strong></div>
      <div className="card glass stat"><ClipboardCheck size={19} /><small>Nutrition plans to complete</small><strong>{pendingCount}</strong></div>
      <div className="card glass stat"><Clock3 size={19} /><small>90-day reviews due</small><strong>{generatingCount}</strong></div>
    </section>

    <div className="apex-dietitian-layout">
      <section className="card glass page-enter apex-workflow-panel">
        <div className="section-head">
          <div><div className="eyebrow">Dietitian handoff queue</div><h2>Enrolled patients</h2><span className="muted">New ApexCare enrollments are sent to the dietitian queue at enrollment.</span></div>
          <button className="secondary compact-action" onClick={() => void loadQueue()} disabled={busy}><RefreshCw size={14} /> Refresh</button>
        </div>
        {queueError && <div className="alert alert-error" role="alert">{queueError}</div>}
        {items === null && !queueError && <div className="empty-state"><RefreshCw size={22} /><b>Loading dietitian queue</b><span>Retrieving coordinator handoffs.</span></div>}
        {items?.map((item) => {
          const eligible = hasHypertension(item);
          const isSelected = item._id === selectedId;
          const status = item.nutritionPlan?.status || (item.assessment ? 'READY' : 'NEEDS_REVIEW');
          const variant = status === 'ACTIVE' ? 'success' : status === 'SUPERSEDED' ? 'danger' : 'warn';
          return <button type="button" className={`apex-dietitian-queue-item ${isSelected ? 'selected' : ''}`} key={item._id} onClick={() => openAssessment(item)}>
            <span className="apex-dietitian-avatar"><Utensils size={17} /></span>
            <span className="apex-dietitian-item-body"><b>{fullName(item)}</b><small>{conditionText(item)}{item.patient?.phone ? ` · ${item.patient.phone}` : ''}</small><small>{eligible ? (item.nutritionPlan ? `Nutrition plan ${item.nutritionPlan.status.toLowerCase()} · review ${new Date(item.nutritionPlan.nextReviewAt).toLocaleDateString()}` : 'Nutrition plan needed') : 'Unsupported condition for current nutrition workflow'}</small></span>
            <span className={`badge ${variant}`}>{eligible ? status.replaceAll('_', ' ') : 'REVIEW'}</span>
          </button>;
        })}
        {items?.length === 0 && <div className="empty-state"><CheckCircle2 size={24} /><b>No dietitian handoffs yet</b><span>New active ApexCare enrollments will appear here automatically.</span></div>}
      </section>

      <section className="card glass page-enter apex-workflow-panel apex-assessment-panel">
        <div className="section-head"><div><div className="eyebrow">Nutrition plan</div><h2>{selected ? fullName(selected) : 'Select a patient'}</h2><span className="muted">Dietitian-owned plan · no doctor approval · reviewed every 90 days or after clinician referral.</span></div><ClipboardCheck size={20} /></div>
        {!selected && <div className="empty-state"><Utensils size={24} /><b>Choose a patient from the queue</b><span>Enter the dietitian’s assessment and relevant food/lifestyle context.</span></div>}
        {selected && <>
          {submitError && <div className="alert alert-error" role="alert"><AlertCircle size={16} /> <span>{submitError}</span></div>}
          {submitMessage && <div className="apex-success-message" role="status"><CheckCircle2 size={17} /><span>{submitMessage}</span></div>}
          <div className="apex-selected-patient-summary">
            <div><span>Condition</span><b>{conditionText(selected)}</b></div>
            <div><span>Contact status</span><b>{selected.coordinatorCallStatus || 'CONTACTED'}</b></div>
            <div><span>Nutrition plan</span><b>{selected.nutritionPlan ? selected.nutritionPlan.status : 'Not created'}</b></div>
            {selected.patient?.phone && <div><span>Phone</span><b>{selected.patient.phone}</b></div>}
          </div>
          {!selectedEligible && <div className="apex-workflow-warning"><AlertCircle size={18} /><span>Nutrition plans are currently available for hypertension enrollments only.</span></div>}
          <div className="form-grid apex-dietitian-form">
            <label className="field field-full"><span>Review trigger</span><select value={referralCaseId ? `REFERRAL:${referralCaseId}` : 'ROUTINE'} onChange={(event) => setReferralCaseId(event.target.value.startsWith('REFERRAL:') ? event.target.value.slice(9) : '')}><option value="ROUTINE">Routine 90-day review</option>{(selected.dietitianReferrals || []).map((referral) => <option key={referral._id} value={`REFERRAL:${referral._id}`}>Clinician referral · {referral.reason}</option>)}</select></label>
            <label className="field field-full"><span>Dietitian notes <b aria-hidden="true">*</b></span><textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={5} maxLength={5000} disabled={formReadOnly || !selectedEligible} placeholder="Record consultation findings, barriers, context and agreed nutrition recommendations." /></label>
            <label className="field field-full"><span>Typical dietary pattern</span><textarea value={dietaryPattern} onChange={(e) => setDietaryPattern(e.target.value)} rows={3} maxLength={1500} disabled={formReadOnly || !selectedEligible} placeholder="Meals, timing, staples, eating out, salt/sugar patterns and other reported habits." /></label>
            <label className="field"><span>Food preferences and restrictions</span><textarea value={foodPreferences} onChange={(e) => setFoodPreferences(e.target.value)} rows={3} maxLength={1000} disabled={formReadOnly || !selectedEligible} placeholder="Preferences, cultural foods, affordability or access constraints." /></label>
            <label className="field"><span>Food allergies or intolerances</span><textarea value={allergiesOrIntolerances} onChange={(e) => setAllergiesOrIntolerances(e.target.value)} rows={3} maxLength={1000} disabled={formReadOnly || !selectedEligible} placeholder="Record reported allergies or intolerances; do not assume none." /></label>
            <label className="field"><span>Physical activity and daily routine</span><textarea value={activityLevel} onChange={(e) => setActivityLevel(e.target.value)} rows={3} maxLength={1000} disabled={formReadOnly || !selectedEligible} placeholder="Patient-reported activity, work routine and barriers." /></label>
            <label className="field"><span>Agreed nutrition goals</span><textarea value={nutritionGoals} onChange={(e) => setNutritionGoals(e.target.value)} rows={3} maxLength={1500} disabled={formReadOnly || !selectedEligible} placeholder="Document goals agreed with the patient." /></label>
          </div>
          {selected.nutritionPlan && <p className="apex-form-note">Current plan: v{selected.nutritionPlan.version} · {selected.nutritionPlan.status} · next review {new Date(selected.nutritionPlan.nextReviewAt).toLocaleDateString()}.</p>}
          <div className="apex-assessment-actions">
            {canCreateAssessment && <button className="primary" onClick={() => void saveAssessment()} disabled={busy || !remarks.trim()}><Send size={15} /> {busy ? 'Saving…' : 'Save nutrition plan'}</button>}
          </div>
        </>}
      </section>
    </div>
  </ApexShell>;
}
