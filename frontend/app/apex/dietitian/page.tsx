'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  FileText,
  HeartPulse,
  Leaf,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import {
  apexDietitianOverview,
  apexDietitianQueue,
  searchApexDietitianActivePlans,
  submitDietitianAssessment,
} from '@/lib/api';
import type {
  ApexCareActiveNutritionPlan,
  ApexCareActiveNutritionPlanPage,
  ApexCareDietitianOverview,
  ApexCareEnrollment,
} from '@/types/api';

type AssessmentData = {
  dietaryPattern?: string;
  foodPreferences?: string;
  allergiesOrIntolerances?: string;
  activityLevel?: string;
  nutritionGoals?: string;
};

type WorkspaceTab = 'PENDING' | 'ACTIVE';

function fullName(item: ApexCareEnrollment) {
  const name = item.patient?.name;
  return name ? [name.first, name.last].filter(Boolean).join(' ') : `Patient ${item.patientId.slice(-6)}`;
}

function patientName(item: ApexCareActiveNutritionPlan) {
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

function planConditionText(item: ApexCareActiveNutritionPlan) {
  const conditions = item.patient?.conditions?.filter((condition) => condition.status !== 'INACTIVE') ?? [];
  return conditions.length ? [...new Set(conditions.map((condition) => condition.code.replaceAll('_', ' ')))].join(' · ') : 'Condition not recorded';
}

function hasHypertension(item: ApexCareEnrollment) {
  return activeConditions(item).some((condition) => condition.code === 'HYPERTENSION');
}

function stringField(data: Record<string, unknown> | undefined, key: keyof AssessmentData) {
  const value = data?.[key];
  return typeof value === 'string' ? value : '';
}

function workReasonLabel(reason: string) {
  if (reason === 'CLINICIAN_REFERRAL') return 'Clinician referral';
  if (reason === 'REVIEW_DUE') return 'Review due';
  return 'Initial nutrition plan';
}

function formatDate(value?: string | null) {
  if (!value) return 'Not scheduled';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not scheduled' : date.toLocaleDateString();
}

export default function DietitianQueue() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_DIETITIAN']}><DietitianContent /></ApexRoleGate></Gate>;
}

function DietitianContent() {
  const [tab, setTab] = useState<WorkspaceTab>('PENDING');
  const [items, setItems] = useState<ApexCareEnrollment[] | null>(null);
  const [overview, setOverview] = useState<ApexCareDietitianOverview | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [remarks, setRemarks] = useState('');
  const [dietaryPattern, setDietaryPattern] = useState('');
  const [foodPreferences, setFoodPreferences] = useState('');
  const [allergiesOrIntolerances, setAllergiesOrIntolerances] = useState('');
  const [activityLevel, setActivityLevel] = useState('');
  const [nutritionGoals, setNutritionGoals] = useState('');
  const [referralCaseId, setReferralCaseId] = useState('');
  const [queueError, setQueueError] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [activeSearch, setActiveSearch] = useState('');
  const [activePage, setActivePage] = useState(1);
  const [activeResults, setActiveResults] = useState<ApexCareActiveNutritionPlanPage | null>(null);
  const [activeLoading, setActiveLoading] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [expandedActivePlanId, setExpandedActivePlanId] = useState<string | null>(null);

  const loadQueue = useCallback(async (silent = false) => {
    if (!silent) {
      setQueueError(null);
      setOverviewError(null);
      setRefreshing(true);
    }
    const [queueResult, overviewResult] = await Promise.allSettled([
      apexDietitianQueue(),
      apexDietitianOverview(),
    ]);
    if (queueResult.status === 'fulfilled') setItems(queueResult.value);
    else if (!silent) setQueueError(queueResult.reason instanceof Error ? queueResult.reason.message : 'Unable to load pending nutrition work.');
    if (overviewResult.status === 'fulfilled') setOverview(overviewResult.value);
    else if (!silent) setOverviewError(overviewResult.reason instanceof Error ? overviewResult.reason.message : 'Unable to load workload summary.');
    if (!silent) setRefreshing(false);
  }, []);

  useEffect(() => { void loadQueue(); }, [loadQueue]);

  useEffect(() => {
    if (tab !== 'ACTIVE') return;
    const query = activeSearch.trim();
    if (query.length < 2) {
      setActiveResults(null);
      setActiveError(null);
      setActiveLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setActiveLoading(true);
      setActiveError(null);
      try {
        const result = await searchApexDietitianActivePlans(query, activePage, 20);
        if (!cancelled) setActiveResults(result);
      } catch (error) {
        if (!cancelled) setActiveError(error instanceof Error ? error.message : 'Unable to search active nutrition plans.');
      } finally {
        if (!cancelled) setActiveLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, activeSearch, activePage]);

  const selected = useMemo(() => items?.find((item) => item._id === selectedId) ?? null, [items, selectedId]);
  const selectedEligible = Boolean(selected && hasHypertension(selected));

  function openAssessment(item: ApexCareEnrollment) {
    if (selectedId === item._id) {
      setSelectedId(null);
      return;
    }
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
    if (!selected || !selectedEligible) return;
    if (!remarks.trim()) {
      setSubmitError('Add the dietitian consultation notes before saving the nutrition plan.');
      return;
    }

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
      setSubmitMessage(result.carePlanAttached
        ? `Nutrition plan v${result.nutritionPlan.version} saved and attached to the active care plan.`
        : `Nutrition plan v${result.nutritionPlan.version} saved. It will attach when a clinician activates a care plan.`);
      setSelectedId(null);
      await loadQueue(true);
      if (tab === 'ACTIVE' && activeSearch.trim().length >= 2) {
        const refreshed = await searchApexDietitianActivePlans(activeSearch.trim(), activePage, 20);
        setActiveResults(refreshed);
      }
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Unable to submit dietitian assessment.');
      await loadQueue(true);
    } finally {
      setBusy(false);
    }
  }

  function changeTab(next: WorkspaceTab) {
    setTab(next);
    setSelectedId(null);
    setSubmitError(null);
    setSubmitMessage(null);
    setActiveError(null);
  }

  const pendingCount = items?.length ?? 0;

  return <ApexShell title="Dietitian workspace" subtitle="Work only on nutrition assessments, clinician referrals and reviews that need your attention.">
    <section className="dietitian-hero card glass page-enter">
      <div className="dietitian-hero-icon"><Leaf size={23} /></div>
      <div className="dietitian-hero-copy">
        <div className="eyebrow">Nutrition care workspace</div>
        <h2>Focused nutrition care, without the clutter.</h2>
        <p>Pending work is separated from active nutrition plans. Search active plans only when you need to find an existing patient.</p>
      </div>
      <button type="button" className="secondary compact-action dietitian-refresh" onClick={() => void loadQueue()} disabled={refreshing || busy}>
        <RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} /> Refresh
      </button>
    </section>

    <section className="dietitian-stats grid g4 section" aria-label="Dietitian workload summary">
      <div className="card glass dietitian-stat"><span className="dietitian-stat-icon amber"><ClipboardCheck size={18} /></span><div><small>Pending assessments</small><strong>{overview?.pendingAssessments ?? (items === null ? '…' : pendingCount)}</strong></div></div>
      <div className="card glass dietitian-stat"><span className="dietitian-stat-icon blue"><Users size={18} /></span><div><small>Assigned referrals</small><strong>{overview?.assignedReferrals ?? '…'}</strong></div></div>
      <div className="card glass dietitian-stat"><span className="dietitian-stat-icon amber"><Clock3 size={18} /></span><div><small>Reviews due</small><strong>{overview?.reviewsDue ?? '…'}</strong></div></div>
      <div className="card glass dietitian-stat"><span className="dietitian-stat-icon green"><Activity size={18} /></span><div><small>Active plans</small><strong>{overview?.activePlans ?? '…'}</strong></div></div>
    </section>
    {overviewError && <div className="alert alert-error section" role="status">{overviewError}</div>}
    {submitMessage && <div className="apex-success-message section" role="status"><CheckCircle2 size={17} /><span>{submitMessage}</span></div>}

    <section className="card glass dietitian-queue-panel page-enter">
      <div className="dietitian-workspace-tabs" role="tablist" aria-label="Nutrition plan worklists">
        <button type="button" role="tab" aria-selected={tab === 'PENDING'} className={tab === 'PENDING' ? 'is-active' : ''} onClick={() => changeTab('PENDING')}>
          <ClipboardList size={16} /> Pending work <span>{items?.length ?? '…'}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'ACTIVE'} className={tab === 'ACTIVE' ? 'is-active' : ''} onClick={() => changeTab('ACTIVE')}>
          <HeartPulse size={16} /> Active plans <span>{overview?.activePlans ?? '…'}</span>
        </button>
      </div>

      {tab === 'PENDING' && <>
        <div className="dietitian-list-heading">
          <div><div className="eyebrow">Requires action</div><h2>Pending nutrition work</h2><p>Only initial assessments, assigned clinician referrals and due reviews are shown.</p></div>
          <span className="dietitian-count">{items?.length ?? '…'} patients</span>
        </div>
        {queueError && <div className="alert alert-error" role="alert">{queueError}</div>}
        {submitError && <div className="alert alert-error" role="alert"><AlertCircle size={16} /> <span>{submitError}</span></div>}
        {items === null && !queueError && <div className="empty-state"><RefreshCw size={22} /><b>Loading pending nutrition work</b><span>Retrieving only patients who need an assessment, referral response or review.</span></div>}
        <div className="dietitian-patient-list">
          {items?.map((item) => {
            const eligible = hasHypertension(item);
            const isSelected = item._id === selectedId;
            const reasons = item.dietitianWorkReasons?.length ? item.dietitianWorkReasons : ['INITIAL_ASSESSMENT'];
            return <article className={`dietitian-patient-card ${isSelected ? 'is-expanded' : ''}`} key={item._id}>
              <button type="button" className="dietitian-patient-trigger" onClick={() => openAssessment(item)} aria-expanded={isSelected} aria-controls={`dietitian-assessment-${item._id}`}>
                <span className="dietitian-patient-avatar"><UserRound size={19} /></span>
                <span className="dietitian-patient-copy">
                  <b>{fullName(item)}</b>
                  <small><HeartPulse size={12} /> {conditionText(item)}</small>
                  <small>{item.patient?.phone || 'Phone number not available'}</small>
                  <span className="dietitian-reason-tags">{reasons.map((reason) => <span key={reason}>{workReasonLabel(reason)}</span>)}</span>
                </span>
                <span className={`badge ${eligible ? 'warn' : 'danger'}`}>{eligible ? 'ACTION REQUIRED' : 'CLINICAL SCOPE CHECK'}</span>
                <ChevronDown className="dietitian-expand-icon" size={18} />
              </button>
              {isSelected && <div className="dietitian-inline-assessment" id={`dietitian-assessment-${item._id}`}>
                <div className="dietitian-inline-heading">
                  <div><div className="eyebrow">Patient assessment</div><h3>{fullName(item)}</h3><p>Record dietitian findings and agreed nutrition goals. This does not change medication or clinician-approved care-plan decisions.</p></div>
                  <span className="dietitian-secure-label"><ShieldCheck size={14} /> Protected workspace</span>
                </div>
                <div className="dietitian-patient-context">
                  <div><span>Condition</span><b>{conditionText(item)}</b></div>
                  <div><span>Coordinator contact</span><b>{item.coordinatorCallStatus || 'Not recorded'}</b></div>
                  <div><span>Current nutrition plan</span><b>{item.nutritionPlan ? item.nutritionPlan.status : 'Not created'}</b></div>
                  {item.nutritionPlan?.nextReviewAt && <div><span>Review date</span><b>{formatDate(item.nutritionPlan.nextReviewAt)}</b></div>}
                  {item.patient?.phone && <div><span>Phone</span><b>{item.patient.phone}</b></div>}
                </div>
                {!eligible && <div className="apex-workflow-warning"><AlertCircle size={18} /><span>The current nutrition-plan submission workflow supports hypertension enrollments only. This patient is visible for scope review, but submission is disabled.</span></div>}
                <div className="dietitian-form-section">
                  <div className="dietitian-form-section-title"><span className="dietitian-section-icon"><ClipboardCheck size={16} /></span><div><b>Assessment details</b><small>Capture patient-reported information and the goals agreed during consultation.</small></div></div>
                  <div className="dietitian-form-grid">
                    <label className="field dietitian-field-full"><span>Review trigger</span><select value={referralCaseId ? `REFERRAL:${referralCaseId}` : 'ROUTINE'} onChange={(event) => setReferralCaseId(event.target.value.startsWith('REFERRAL:') ? event.target.value.slice(9) : '')}><option value="ROUTINE">Routine nutrition review</option>{(item.dietitianReferrals || []).map((referral) => <option key={referral._id} value={`REFERRAL:${referral._id}`}>Clinician referral · {referral.reason}</option>)}</select></label>
                    <label className="field dietitian-field-full"><span>Dietitian consultation notes <b aria-hidden="true">*</b></span><textarea value={remarks} onChange={(event) => setRemarks(event.target.value)} rows={4} maxLength={5000} disabled={!eligible} placeholder="Consultation findings, barriers, relevant context and agreed recommendations." /></label>
                    <label className="field"><span>Typical dietary pattern</span><textarea value={dietaryPattern} onChange={(event) => setDietaryPattern(event.target.value)} rows={3} maxLength={1500} disabled={!eligible} placeholder="Meals, timing, staples, eating out and reported habits." /></label>
                    <label className="field"><span>Food preferences and restrictions</span><textarea value={foodPreferences} onChange={(event) => setFoodPreferences(event.target.value)} rows={3} maxLength={1000} disabled={!eligible} placeholder="Cultural foods, preferences, affordability and access constraints." /></label>
                    <label className="field"><span>Food allergies or intolerances</span><textarea value={allergiesOrIntolerances} onChange={(event) => setAllergiesOrIntolerances(event.target.value)} rows={3} maxLength={1000} disabled={!eligible} placeholder="Record reported allergies or intolerances; do not assume none." /></label>
                    <label className="field"><span>Physical activity and daily routine</span><textarea value={activityLevel} onChange={(event) => setActivityLevel(event.target.value)} rows={3} maxLength={1000} disabled={!eligible} placeholder="Patient-reported activity, work routine and barriers." /></label>
                    <label className="field dietitian-field-full"><span>Agreed nutrition goals</span><textarea value={nutritionGoals} onChange={(event) => setNutritionGoals(event.target.value)} rows={3} maxLength={1500} disabled={!eligible} placeholder="Document measurable goals agreed with the patient." /></label>
                  </div>
                </div>
                {item.nutritionPlan && <p className="apex-form-note">Current plan: v{item.nutritionPlan.version} · {item.nutritionPlan.status} · next review {formatDate(item.nutritionPlan.nextReviewAt)}.</p>}
                <div className="dietitian-form-actions"><span><ShieldCheck size={14} /> Existing authentication and submission API retained.</span>{eligible && <button type="button" className="primary" onClick={() => void saveAssessment()} disabled={busy || !remarks.trim()}><Send size={15} /> {busy ? 'Saving…' : item.nutritionPlan ? 'Save review and update plan' : 'Save nutrition plan'}</button>}</div>
              </div>}
            </article>;
          })}
        </div>
        {items?.length === 0 && <div className="empty-state"><CheckCircle2 size={24} /><b>No pending nutrition work</b><span>Patients will appear here when an initial assessment, assigned referral or review requires your attention.</span></div>}
      </>}

      {tab === 'ACTIVE' && <>
        <div className="dietitian-list-heading">
          <div><div className="eyebrow">Search existing records</div><h2>Active nutrition plans</h2><p>Active patient records are fetched only after you enter a search term.</p></div>
          <span className="dietitian-count">{activeResults?.pagination.total ?? '—'} matches</span>
        </div>
        <label className="dietitian-active-search">
          <Search size={18} />
          <input value={activeSearch} onChange={(event) => { setActiveSearch(event.target.value); setActivePage(1); setActiveResults(null); setExpandedActivePlanId(null); }} placeholder="Search patient name, phone or MRN…" aria-label="Search active nutrition plans by patient name, phone or medical record number" />
          {activeSearch && <button type="button" onClick={() => { setActiveSearch(''); setActiveResults(null); setExpandedActivePlanId(null); }} aria-label="Clear search">Clear</button>}
        </label>
        {activeSearch.trim().length < 2 && <div className="empty-state compact"><Search size={22} /><b>Search active patients</b><span>Enter at least 2 characters to retrieve matching active nutrition plans. The full active patient list is never loaded.</span></div>}
        {activeLoading && <div className="empty-state compact"><RefreshCw size={20} className="button-spinner" /><b>Searching active plans…</b></div>}
        {activeError && <div className="alert alert-error" role="alert">{activeError}</div>}
        {activeResults && !activeLoading && activeResults.data.length === 0 && <div className="empty-state compact"><Users size={22} /><b>No matching active plans</b><span>Try another patient name, phone number or MRN.</span></div>}
        <div className="dietitian-active-results">
          {activeResults?.data.map((plan) => {
            const expanded = expandedActivePlanId === plan._id;
            return <article className={`dietitian-active-plan-card ${expanded ? 'is-expanded' : ''}`} key={plan._id}>
              <button type="button" className="dietitian-active-plan-trigger" onClick={() => setExpandedActivePlanId(expanded ? null : plan._id)} aria-expanded={expanded}>
                <span className="dietitian-patient-avatar active"><HeartPulse size={19} /></span>
                <span className="dietitian-patient-copy"><b>{patientName(plan)}</b><small>{planConditionText(plan)} · {plan.patient?.phone || 'Phone not available'}</small><small>Plan v{plan.version} · Next review {formatDate(plan.nextReviewAt)}</small></span>
                <span className="badge success">ACTIVE</span>
                <ChevronDown className="dietitian-expand-icon" size={18} />
              </button>
              {expanded && <div className="dietitian-active-plan-detail">
                <div><span>Plan summary</span><p>{plan.summary}</p></div>
                {plan.dietaryPattern && <div><span>Dietary pattern</span><p>{plan.dietaryPattern}</p></div>}
                {plan.nutritionGoals && <div><span>Agreed goals</span><p>{plan.nutritionGoals}</p></div>}
                {plan.foodPreferences && <div><span>Food preferences</span><p>{plan.foodPreferences}</p></div>}
                {plan.allergiesOrIntolerances && <div><span>Allergies / intolerances</span><p>{plan.allergiesOrIntolerances}</p></div>}
                {plan.activityLevel && <div><span>Activity and routine</span><p>{plan.activityLevel}</p></div>}
              </div>}
            </article>;
          })}
        </div>
        {activeResults && activeResults.pagination.pages > 1 && <div className="dietitian-pagination">
          <span>Page {activeResults.pagination.page} of {activeResults.pagination.pages}</span>
          <div><button type="button" className="secondary compact-action" disabled={activePage <= 1 || activeLoading} onClick={() => setActivePage((page) => Math.max(1, page - 1))}>Previous</button><button type="button" className="secondary compact-action" disabled={activePage >= activeResults.pagination.pages || activeLoading} onClick={() => setActivePage((page) => page + 1)}>Next</button></div>
        </div>}
      </>}
    </section>
  </ApexShell>;
}
