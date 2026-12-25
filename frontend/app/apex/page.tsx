'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  FileText,
  HeartPulse,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
  Users,
  Utensils,
  Building2,
} from 'lucide-react';
import { Gate } from '@/components/Shell';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { apexCarePlanFallbackQueue, apexClinicalReviewCase, apexClinicalReviewQueue, apexCoordinatorQueue, apexDietitianOverview, apexDietitianQueue, apexReferrals, apexServiceCases, claimApexClinicalReview, decideApexClinicalReview, fallbackApproveCarePlan, fetchApexCarePrescriptionImage } from '@/lib/api';
import type { ApexCareDietitianOverview, ApexCareEnrollment, ApexCareFallbackDraft, ApexCareMedicationReviewCase, ApexCareMedicationReviewDetail, ApexCareReferral, DietitianServiceCase } from '@/types/api';

function StatusBadge({ value, tone = 'blue' }: { value: string; tone?: 'blue' | 'success' | 'warn' | 'danger' }) {
  return <span className={`badge ${tone}`}>{value.replaceAll('_', ' ')}</span>;
}

function displayDate(value?: string | null) {
  if (!value) return 'Date not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date not recorded' : date.toLocaleDateString();
}

type ApexPatientSummary = {
  name?: { first?: string; last?: string };
  medicalRecordNumber?: string;
} | null | undefined;

function patientDisplayName(patient: ApexPatientSummary) {
  const fullName = [patient?.name?.first, patient?.name?.last]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return fullName || 'Patient name unavailable';
}

function patientMeta(patient: ApexPatientSummary, clinicName?: string | null) {
  return [patient?.medicalRecordNumber ? `MRN ${patient.medicalRecordNumber}` : null, clinicName || null]
    .filter(Boolean)
    .join(' · ') || 'Patient record';
}

function patientInitials(patient: ApexPatientSummary) {
  const first = patient?.name?.first?.trim() || '';
  const last = patient?.name?.last?.trim() || '';
  const initials = `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
  return initials || 'P';
}

function primaryApexRole(roles: unknown): string | null {
  if (!Array.isArray(roles)) return null;
  const knownRoles = ['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST'];
  return knownRoles.find((role) => roles.includes(role)) || null;
}

export default function ApexDashboard() {
  return (
    <Gate fallbackPath="/apex/login">
      <ApexRoleGate allowed={['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST']}>
        <ApexHome />
      </ApexRoleGate>
    </Gate>
  );
}

function ApexHome() {
  return <ApexHomeContent />;
}

function ApexHomeContent() {
  const [role, setRole] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState('');
  const [coordinator, setCoordinator] = useState<ApexCareEnrollment[] | null>(null);
  const [referrals, setReferrals] = useState<ApexCareReferral[] | null>(null);
  const [cases, setCases] = useState<DietitianServiceCase[] | null>(null);
  const [dietitianItems, setDietitianItems] = useState<ApexCareEnrollment[] | null>(null);
  const [dietitianOverview, setDietitianOverview] = useState<ApexCareDietitianOverview | null>(null);
  const [fallbackDrafts, setFallbackDrafts] = useState<ApexCareFallbackDraft[] | null>(null);
  const [confirmFallbackId, setConfirmFallbackId] = useState<string | null>(null);
  const [approvingFallbackId, setApprovingFallbackId] = useState<string | null>(null);
  const [fallbackMessage, setFallbackMessage] = useState<string | null>(null);
  const [medicationCases, setMedicationCases] = useState<ApexCareMedicationReviewCase[] | null>(null);
  const [selectedMedicationCase, setSelectedMedicationCase] = useState<ApexCareMedicationReviewCase | null>(null);
  const [medicationDetail, setMedicationDetail] = useState<ApexCareMedicationReviewDetail | null>(null);
  const [medicationImageUrl, setMedicationImageUrl] = useState<string | null>(null);
  const [reviewLoadingId, setReviewLoadingId] = useState<string | null>(null);
  const [reviewDecision, setReviewDecision] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [reviewReason, setReviewReason] = useState('');
  const [reviewActionBusy, setReviewActionBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    let currentRole: string | null = null;
    try {
      currentRole = primaryApexRole(JSON.parse(localStorage.getItem('apexcare_user') || '{}').roles);
    } catch {
      currentRole = null;
    }

    let failedCount = 0;
    let totalRequests = 0;

    if (currentRole === 'APEXCARE_COORDINATOR') {
      const [queueResult, referralResult, caseResult, planReviewResult, medicationReviewResult] = await Promise.allSettled([
        apexCoordinatorQueue(),
        apexReferrals(),
        apexServiceCases(),
        apexCarePlanFallbackQueue(),
        apexClinicalReviewQueue(),
      ]);
      totalRequests = 5;
      if (queueResult.status === 'fulfilled') setCoordinator(queueResult.value);
      if (referralResult.status === 'fulfilled') setReferrals(referralResult.value);
      if (caseResult.status === 'fulfilled') setCases(caseResult.value);
      if (planReviewResult.status === 'fulfilled') setFallbackDrafts(planReviewResult.value);
      if (medicationReviewResult.status === 'fulfilled') setMedicationCases(medicationReviewResult.value);
      failedCount = [queueResult, referralResult, caseResult, planReviewResult, medicationReviewResult].filter((result) => result.status === 'rejected').length;
    } else if (currentRole === 'APEXCARE_DIETITIAN') {
      const [dietitianResult, overviewResult] = await Promise.allSettled([
        apexDietitianQueue(),
        apexDietitianOverview(),
      ]);
      totalRequests = 2;
      if (dietitianResult.status === 'fulfilled') setDietitianItems(dietitianResult.value);
      if (overviewResult.status === 'fulfilled') setDietitianOverview(overviewResult.value);
      failedCount = [dietitianResult, overviewResult].filter((result) => result.status === 'rejected').length;
    } else {
      const [caseResult] = await Promise.allSettled([apexServiceCases()]);
      totalRequests = 1;
      if (caseResult.status === 'fulfilled') setCases(caseResult.value);
      failedCount = caseResult.status === 'rejected' ? 1 : 0;
    }

    if (totalRequests > 0 && failedCount === totalRequests) {
      setError('Unable to load the operational queue available to this role. Check your connection and permissions.');
    } else if (failedCount > 0) {
      setError('Some dashboard data could not be loaded. Refresh before relying on these counts.');
    }
    setLoaded(true);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    try {
      const user = JSON.parse(localStorage.getItem('apexcare_user') || '{}');
      setRole(primaryApexRole(user.roles));
      setCurrentUserId(user.id || '');
    } catch {
      setRole(null);
    }
    void load();
  }, [load]);

  useEffect(() => () => { if (medicationImageUrl) URL.revokeObjectURL(medicationImageUrl); }, [medicationImageUrl]);

  async function openMedicationReview(reviewCase: ApexCareMedicationReviewCase) {
    setReviewLoadingId(reviewCase._id); setReviewError(null); setMedicationDetail(null); setMedicationImageUrl(null); setSelectedMedicationCase(reviewCase);
    try {
      let currentUserId = '';
      try { currentUserId = JSON.parse(localStorage.getItem('apexcare_user') || '{}').id || ''; } catch { currentUserId = ''; }
      if (reviewCase.apexcareAssignedUserId && reviewCase.apexcareAssignedUserId !== currentUserId) throw new Error('This case is assigned to another ApexCare coordinator.');
      if (!reviewCase.apexcareAssignedUserId) await claimApexClinicalReview(reviewCase._id);
      const detail = await apexClinicalReviewCase(reviewCase._id);
      setMedicationDetail(detail);
      const image = await fetchApexCarePrescriptionImage(reviewCase.patientId, reviewCase.prescriptionDocumentId);
      setMedicationImageUrl(URL.createObjectURL(image));
    } catch (cause) { setReviewError(cause instanceof Error ? cause.message : 'Unable to open medication review.'); }
    finally { setReviewLoadingId(null); }
  }

  async function submitApexMedicationDecision() {
    if (!selectedMedicationCase || !reviewDecision) return;
    if (reviewDecision === 'REJECT' && !reviewReason.trim()) { setReviewError('Enter a reason before rejecting the medication review.'); return; }
    setReviewActionBusy(true); setReviewError(null);
    try {
      await decideApexClinicalReview(selectedMedicationCase._id, { decision: reviewDecision, reason: reviewDecision === 'REJECT' ? reviewReason.trim() : undefined });
      setMedicationCases((current) => current?.filter((item) => item._id !== selectedMedicationCase._id) ?? []);
      setSelectedMedicationCase(null); setMedicationDetail(null); setMedicationImageUrl(null); setReviewDecision(null); setReviewReason('');
      setFallbackMessage('Medication review decision recorded.');
    } catch (cause) { setReviewError(cause instanceof Error ? cause.message : 'Unable to record medication review decision.'); }
    finally { setReviewActionBusy(false); }
  }

  async function approveFallback(draft: ApexCareFallbackDraft) {
    setApprovingFallbackId(draft._id);
    setFallbackMessage(null);
    try {
      await fallbackApproveCarePlan(draft.patientId, draft._id);
      setFallbackDrafts((current) => current?.filter((item) => item._id !== draft._id) ?? []);
      setConfirmFallbackId(null);
      setFallbackMessage('Fallback approval recorded. The clinic clinician can see the active plan in Patient 360.');
    } catch (cause) {
      setFallbackMessage(cause instanceof Error ? cause.message : 'Unable to approve this fallback draft.');
    } finally {
      setApprovingFallbackId(null);
    }
  }

  const coordinatorView = role === 'APEXCARE_COORDINATOR';
  const dietitianView = role === 'APEXCARE_DIETITIAN';
  const clinicalReviewView = coordinatorView;
  const queueItems = coordinator || [];
  const referralItems = referrals || [];
  const serviceItems = cases || [];
  const openCases = serviceItems.filter((item) => !['COMPLETED', 'CANCELLED'].includes(item.status));

  if (!loaded) {
    return (
      <ApexShell title="ApexCare workspace" subtitle="Loading your operational queues.">
        <section className="grid g3 section apex-dashboard-stats" aria-label="Loading dashboard">
          {[1, 2, 3].map((item) => <div className="card glass skeleton-stat" key={item} />)}
        </section>
      </ApexShell>
    );
  }

  if (!clinicalReviewView && !dietitianView && coordinator === null && referrals === null && cases === null && error) {
    return (
      <ApexShell title="ApexCare workspace unavailable" subtitle="The dashboard could not load any operational data.">
        <section className="card glass alert-error section apex-dashboard-error" role="alert">
          <div><b>Unable to load ApexCare operations</b><p>{error}</p></div>
          <button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}>Retry</button>
        </section>
      </ApexShell>
    );
  }

  if (dietitianView) {
    const pendingPatients = dietitianItems || [];
    const patientName = (item: ApexCareEnrollment) => {
      const name = item.patient?.name;
      return name ? [name.first, name.last].filter(Boolean).join(' ') : 'Patient name unavailable';
    };
    const patientConditions = (item: ApexCareEnrollment) => {
      const conditions = item.patient?.conditions?.filter((condition) => condition.status !== 'INACTIVE') || [];
      return conditions.length ? [...new Set(conditions.map((condition) => condition.code.replaceAll('_', ' ')))].join(' · ') : 'Condition not recorded';
    };
    const reasonLabel = (reason: string) => reason === 'CLINICIAN_REFERRAL' ? 'Clinician referral' : reason === 'REVIEW_DUE' ? 'Review due' : 'Initial assessment';

    return (
      <ApexShell title="Dietitian overview" subtitle="A focused workspace for pending assessments, clinician referrals, due reviews and active nutrition plans.">
        {error && <div className="card glass alert-error section apex-dashboard-error" role="status"><div><b>Dietitian overview warning</b><p>{error}</p></div><button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}>Retry</button></div>}
        <section className="hero glass page-enter workspace-hero apex-dashboard-hero dietitian-overview-hero">
          <div className="apex-dashboard-hero-copy">
            <div className="eyebrow">Nutrition care · ApexCare</div>
            <h2>Focus on patients who need nutrition attention.</h2>
            <p>Pending work is limited to initial assessments after coordinator contact, assigned clinician referrals and nutrition reviews that are due. Active plans stay out of the work queue and can be found through search.</p>
          </div>
          <div className="hero-actions apex-dashboard-hero-actions">
            <button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />{refreshing ? 'Refreshing…' : 'Refresh overview'}</button>
            <Link className="primary" href="/apex/dietitian">Open dietitian workspace <ArrowUpRight size={14} /></Link>
          </div>
        </section>

        <section className="grid g4 section apex-dashboard-stats dietitian-overview-stats" aria-label="Dietitian workload summary">
          <div className="card glass stat page-enter apex-dashboard-stat"><ClipboardCheck size={19} /><small>Pending assessments</small><strong>{dietitianOverview?.pendingAssessments ?? '…'}</strong><span className="muted">Coordinator contact completed</span></div>
          <div className="card glass stat page-enter apex-dashboard-stat"><Users size={19} /><small>Assigned referrals</small><strong>{dietitianOverview?.assignedReferrals ?? '…'}</strong><span className="muted">Clinician-requested nutrition support</span></div>
          <div className="card glass stat page-enter apex-dashboard-stat"><CalendarClock size={19} /><small>Reviews due</small><strong>{dietitianOverview?.reviewsDue ?? '…'}</strong><span className="muted">Active plans past their review date</span></div>
          <div className="card glass stat page-enter apex-dashboard-stat"><HeartPulse size={19} /><small>Active plans</small><strong>{dietitianOverview?.activePlans ?? '…'}</strong><span className="muted">Count only; patient details are not loaded</span></div>
        </section>

        <section className="grid g2 section apex-dashboard-main-grid dietitian-overview-grid">
          <div className="card glass page-enter apex-dashboard-panel">
            <div className="section-head apex-dashboard-section-head"><div><div className="eyebrow">Priority worklist</div><h2>Patients needing attention</h2><span className="muted">Only actionable patients are returned by the backend.</span></div><ClipboardList size={20} /></div>
            {dietitianItems === null ? <div className="empty-state compact"><span className="loading-orb" /><b>Loading pending work…</b></div> : pendingPatients.slice(0, 6).map((item) => (
              <article className="apex-dashboard-list-row" key={item._id}>
                <div className="apex-dashboard-row-icon"><Users size={16} /></div>
                <div className="apex-dashboard-row-content">
                  <b>{patientName(item)}</b>
                  <span>{patientConditions(item)}</span>
                  <small>{(item.dietitianWorkReasons || ['INITIAL_ASSESSMENT']).map(reasonLabel).join(' · ')}</small>
                </div>
                <Link className="secondary compact-action" href="/apex/dietitian">Open <ArrowUpRight size={13} /></Link>
              </article>
            ))}
            {dietitianItems !== null && pendingPatients.length === 0 && <div className="empty-state compact"><CheckCircle2 size={22} /><b>No pending nutrition work</b><span>New eligible assessments, referrals and due reviews will appear here.</span></div>}
            <Link className="secondary full-action" href="/apex/dietitian">Open pending worklist <ArrowUpRight size={14} /></Link>
          </div>

          <div className="card glass page-enter apex-dashboard-panel">
            <div className="section-head apex-dashboard-section-head"><div><div className="eyebrow">Separate workspaces</div><h2>Pending vs active plans</h2><span className="muted">Keep operational work separate from longitudinal plan lookup.</span></div><Activity size={20} /></div>
            <div className="dietitian-overview-workflow">
              <div><span className="dietitian-overview-step-icon pending"><ClipboardCheck size={17} /></span><div><b>Pending work</b><small>Initial nutrition assessments, clinician referrals and reviews due. Patient assessment opens inline in the worklist.</small></div></div>
              <div><span className="dietitian-overview-step-icon active"><Activity size={17} /></span><div><b>Active nutrition plans</b><small>Search by patient name, phone or MRN. Active patient details are fetched only for matching search results.</small></div></div>
              <div><span className="dietitian-overview-step-icon secure"><ShieldCheck size={17} /></span><div><b>Protected workflow</b><small>Existing ApexCare authentication, dietitian role checks and nutrition-plan submission permissions remain in place.</small></div></div>
            </div>
            <Link className="secondary full-action" href="/apex/dietitian">Open nutrition workspace <ArrowUpRight size={14} /></Link>
          </div>
        </section>
      </ApexShell>
    );
  }

  if (coordinatorView) {
    const contactPendingCount = queueItems.filter((item) => (item.coordinatorCallStatus || 'PENDING') !== 'CONTACTED').length;
    const historyIncompleteCount = queueItems.filter((item) => item.generalHistoryStatus !== 'RECORDED').length;
    const reviewCount = (medicationCases?.length || 0) + (fallbackDrafts?.length || 0);

    return (
      <ApexShell title="Coordinator overview" subtitle="A clear view of clinic handoffs, patient-history intake and items needing ApexCare review.">
        {error && <div className="apex-ops-error" role="status"><div><b>Some dashboard data could not be loaded</b><p>{error}</p></div><button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}>Retry</button></div>}

        <section className="apex-ops-hero page-enter">
          <div className="apex-ops-hero-copy">
            <span className="apex-ops-kicker"><i /> APEXCARE NETWORK OPERATIONS</span>
            <h2>Keep every clinic moving.</h2>
            <p>Start with patients awaiting contact or history completion. Open a clinic portfolio view when you need to review workload across partner clinics.</p>
          </div>
          <div className="apex-ops-hero-actions">
            <button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />{refreshing ? 'Refreshing…' : 'Refresh'}</button>
            <Link className="primary" href="/apex/clinics">Open clinics <ArrowUpRight size={15} /></Link>
          </div>
        </section>

        <section className="apex-ops-stats" aria-label="Coordinator workload summary">
          <article className="apex-ops-stat"><span className="apex-ops-stat-icon"><Users size={18} /></span><div><small>Active patient handoffs</small><strong>{coordinator === null ? '—' : queueItems.length}</strong><span>In the coordinator worklist</span></div></article>
          <article className="apex-ops-stat"><span className="apex-ops-stat-icon warning"><PhoneCall size={18} /></span><div><small>Contact still needed</small><strong>{coordinator === null ? '—' : contactPendingCount}</strong><span>Awaiting a call outcome</span></div></article>
          <article className="apex-ops-stat"><span className="apex-ops-stat-icon info"><ClipboardCheck size={18} /></span><div><small>History to complete</small><strong>{coordinator === null ? '—' : historyIncompleteCount}</strong><span>Stage 1 or Stage 2 outstanding</span></div></article>
          <article className="apex-ops-stat"><span className="apex-ops-stat-icon review"><ShieldCheck size={18} /></span><div><small>Clinical reviews</small><strong>{fallbackDrafts === null || medicationCases === null ? '—' : reviewCount}</strong><span>Care-plan or medication review</span></div></article>
        </section>

        <section className="apex-ops-main-grid">
          <article className="apex-ops-panel apex-ops-handoffs">
            <header className="apex-ops-panel-head">
              <div><span className="apex-ops-kicker">NEXT ACTIONS</span><h2>Patient handoffs</h2><p>Patients with a coordinator action still outstanding.</p></div>
              <span className="apex-ops-count">{coordinator === null ? '—' : queueItems.length}</span>
            </header>
            {coordinator === null ? <div className="apex-ops-empty apex-ops-unavailable"><span><RefreshCw size={19} /></span><b>Patient handoffs could not be loaded</b><p>We could not retrieve this queue. Refresh before assuming there is no pending work.</p><button type="button" className="secondary compact-action" onClick={() => void load(true)} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Retry queue'}</button></div> : queueItems.length ? <div className="apex-ops-handoff-list">{queueItems.slice(0, 6).map((item) => {
              const callStatus = item.coordinatorCallStatus || 'PENDING';
              const historyStatus = item.generalHistoryStatus || 'NOT_STARTED';
              return (
                <article className="apex-ops-handoff" key={item._id}>
                  <span className="apex-ops-avatar" aria-hidden="true">{patientInitials(item.patient)}</span>
                  <div className="apex-ops-handoff-main">
                    <div className="apex-ops-handoff-title"><b>{patientDisplayName(item.patient)}</b><span>{item.clinic?.name || 'Partner clinic'}</span></div>
                    <small>{patientMeta(item.patient)}</small>
                    <div className="apex-ops-pills">
                      <span className={callStatus === 'CONTACTED' ? 'done' : 'pending'}>Call · {callStatus.replaceAll('_', ' ')}</span>
                      <span className={historyStatus === 'RECORDED' ? 'done' : 'pending'}>History · {historyStatus.replaceAll('_', ' ')}</span>
                    </div>
                  </div>
                  <div className="apex-ops-handoff-action"><small>Due {displayDate(item.coordinatorCallDueAt)}</small><Link href={`/apex/patients/${item._id}`}>Open record <ArrowUpRight size={13} /></Link></div>
                </article>
              );
            })}</div> : <div className="apex-ops-empty"><span><CheckCircle2 size={20} /></span><b>No patient handoffs need attention</b><p>New clinic enrollments and incomplete histories will appear here.</p></div>}
            <footer className="apex-ops-panel-foot"><Link href="/apex/queue">Open complete work queue <ArrowUpRight size={14} /></Link><span>{coordinator === null ? 'Queue unavailable' : queueItems.length > 6 ? `Showing 6 of ${queueItems.length}` : `${queueItems.length} in queue`}</span></footer>
          </article>

          <aside className="apex-ops-side-stack">
            <article className="apex-ops-panel apex-ops-process-panel">
              <header className="apex-ops-panel-head"><div><span className="apex-ops-kicker">COORDINATOR INTAKE</span><h2>Two-stage patient history</h2><p>Keep the two collection stages distinct.</p></div><FileText size={19} /></header>
              <div className="apex-ops-stage"><span>01</span><div><b>General medical history</b><small>Conditions, family and social history, allergies and adverse reactions.</small></div></div>
              <div className="apex-ops-stage"><span>02</span><div><b>Medication history</b><small>Current and previous medicines, strength, dose, schedule, source and documents.</small></div></div>
              <div className="apex-ops-process-note"><ShieldCheck size={15} /><p>Save drafts between stages. Record the history only when both stages and their completeness states have been reviewed.</p></div>
              <Link className="apex-ops-inline-link" href="/apex/queue">Continue intake <ArrowUpRight size={14} /></Link>
            </article>

            <article className="apex-ops-panel apex-ops-shortcut-panel">
              <header className="apex-ops-panel-head"><div><span className="apex-ops-kicker">WORKSPACES</span><h2>Quick access</h2></div></header>
              <Link href="/apex/clinics"><Building2 size={16} /><span><b>Clinic portfolio</b><small>Workload by partner clinic</small></span><ArrowUpRight size={14} /></Link>
              <Link href="/apex/patients"><Users size={16} /><span><b>Patient directory</b><small>Find an enrolled patient</small></span><ArrowUpRight size={14} /></Link>
              <Link href="/apex/queue"><ClipboardList size={16} /><span><b>Clinic referrals</b><small>{referrals === null ? 'Unavailable' : `${referralItems.length} awaiting staff follow-up`}</small></span><ArrowUpRight size={14} /></Link>
              <Link href="/apex/services"><HeartPulse size={16} /><span><b>Service cases</b><small>{cases === null ? 'Unavailable' : `${openCases.length} active cases`}</small></span><ArrowUpRight size={14} /></Link>
              <Link href="/apex/nutrition-reviews"><CalendarClock size={16} /><span><b>Nutrition reviews</b><small>Reviews due across clinics</small></span><ArrowUpRight size={14} /></Link>
            </article>
          </aside>
        </section>

        <section className="apex-ops-review-grid" aria-label="Additional review queues">
          <details className="apex-ops-review-accordion" id="apex-fallback-reviews">
            <summary><span className="apex-ops-review-icon"><ClipboardCheck size={17} /></span><span><b>Eligible care-plan reviews</b><small>Fallback approvals after the clinic review window</small></span><strong>{fallbackDrafts === null ? '…' : fallbackDrafts.length}</strong><ArrowUpRight size={15} /></summary>
            <div className="apex-ops-review-content">
              <p className="apex-ops-review-intro">Only initial drafts past the clinic review window are eligible for ApexCare fallback approval. Amendments remain with the assigned clinic clinician.</p>
              {fallbackMessage && <div className="alert" role="status" aria-live="polite">{fallbackMessage}</div>}
              {fallbackDrafts === null ? error ? <div className="empty-state compact"><b>Fallback review queue unavailable</b><span>Refresh the dashboard to retry this queue.</span></div> : <div className="empty-state compact"><span className="loading-orb" /><b>Loading eligible drafts…</b></div> : fallbackDrafts.length === 0 ? <div className="empty-state compact"><CheckCircle2 size={22} /><b>No eligible fallback drafts</b></div> : <div className="apex-fallback-draft-list">{fallbackDrafts.map((draft) => <article className="apex-fallback-draft glass-subtle" key={draft._id}>
                <div className="apex-fallback-draft-head"><div><b>{patientDisplayName(draft.patient)} · {draft.condition.replaceAll('_', ' ')}</b><span>{patientMeta(draft.patient, draft.clinic?.name)} · {draft.draftType === 'AMENDMENT' ? `Amendment based on plan v${draft.basedOnVersion || 'unknown'}` : 'Initial care-plan draft'} · Eligible {draft.fallbackEligibleAt ? displayDate(draft.fallbackEligibleAt) : 'per backend queue'}</span></div><StatusBadge value={draft.status} tone="warn" /></div>
                <p>{draft.plan.summary}</p>{draft.changeSummary && <p className="muted">{draft.changeSummary}</p>}
                {draft.plan.safetyNotes.length > 0 && <div className="apex-fallback-safety"><b>Safety notes</b><ul>{draft.plan.safetyNotes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}</ul></div>}
                <details><summary>Review proposed goals and follow-up</summary><ul>{draft.plan.goals.map((goal, index) => <li key={`${index}-${goal.title}`}>{goal.title}{goal.target ? ` · ${goal.target}` : ''}</li>)}{draft.plan.tasks.map((task, index) => <li key={`${index}-${task.title}`}>Day {task.dueDay}: {task.title}</li>)}</ul></details>
                {draft.draftType === 'AMENDMENT' ? <p className="muted">This amendment requires review by the assigned clinic clinician.</p> : confirmFallbackId === draft._id ? <div className="apex-fallback-confirm" role="alertdialog" aria-label="Confirm fallback approval"><p>Confirm the clinic review window has elapsed and you reviewed the plan and safety notes. This activates the plan for the patient.</p><div className="toolbar"><button type="button" className="secondary" onClick={() => setConfirmFallbackId(null)} disabled={approvingFallbackId === draft._id}>Cancel</button><button type="button" className="primary" onClick={() => void approveFallback(draft)} disabled={approvingFallbackId === draft._id}>{approvingFallbackId === draft._id ? 'Approving…' : 'Confirm fallback approval'}</button></div></div> : <button type="button" className="secondary" onClick={() => setConfirmFallbackId(draft._id)}>Review fallback approval</button>}
              </article>)}</div>}
            </div>
          </details>

          <details className="apex-ops-review-accordion" id="apex-medication-reviews">
            <summary><span className="apex-ops-review-icon medication"><ShieldCheck size={17} /></span><span><b>Medication verification escalations</b><small>Review prescriptions routed from partner clinics</small></span><strong>{medicationCases === null ? '…' : medicationCases.length}</strong><ArrowUpRight size={15} /></summary>
            <div className="apex-ops-review-content">
              <p className="apex-ops-review-intro">Review the source prescription and proposed medication candidates before recording an ApexCare decision.</p>
              {reviewError && <div className="alert alert-error" role="alert">{reviewError}</div>}
              {medicationCases === null ? error ? <div className="empty-state compact"><b>Medication review queue unavailable</b><span>Refresh the dashboard to retry this queue.</span></div> : <div className="empty-state compact"><span className="loading-orb" /><b>Loading medication reviews…</b></div> : medicationCases.length === 0 ? <div className="empty-state compact"><CheckCircle2 size={22} /><b>No medication escalations</b><span>New cases routed by clinics will appear here.</span></div> : <div className="apex-fallback-draft-list">{medicationCases.map((reviewCase) => {
                const assignedToOther = Boolean(reviewCase.apexcareAssignedUserId && reviewCase.apexcareAssignedUserId !== currentUserId);
                return <article className="apex-fallback-draft glass-subtle" key={reviewCase._id}>
                  <div className="apex-fallback-draft-head"><div><b>{patientDisplayName(reviewCase.patient)} · {reviewCase.reasonCode?.replaceAll('_', ' ') || 'Medication review'}</b><span>{patientMeta(reviewCase.patient, reviewCase.clinic?.name)} · {reviewCase.reason || 'Review the prescription and proposed medication extraction.'}</span></div><StatusBadge value={reviewCase.status} tone="warn" /></div>
                  <p className="muted">{reviewCase.apexcareAssignedUserId ? assignedToOther ? 'Assigned to another ApexCare coordinator.' : 'Claimed by you.' : 'Unclaimed review. Claim is recorded in the audit trail.'}</p>
                  <button type="button" className="secondary" onClick={() => void openMedicationReview(reviewCase)} disabled={assignedToOther || reviewLoadingId === reviewCase._id || Boolean(selectedMedicationCase?._id === reviewCase._id && medicationDetail)}>{reviewLoadingId === reviewCase._id ? 'Opening review…' : assignedToOther ? 'Assigned to another coordinator' : selectedMedicationCase?._id === reviewCase._id && medicationDetail ? 'Review open' : reviewCase.apexcareAssignedUserId ? 'Continue review' : 'Claim and review'}</button>
                  {selectedMedicationCase?._id === reviewCase._id && <div className="apex-medication-review-detail">
                    {medicationDetail ? <>
                      <div className="apex-history-note"><FileText size={17} /><p><b>{medicationDetail.document?.fileName || 'Prescription image'}</b><br />{medicationDetail.document?.clinicalReviewReason || 'Compare the source document with every proposed medication field.'}</p></div>
                      {medicationImageUrl ? <a href={medicationImageUrl} target="_blank" rel="noreferrer" className="apex-prescription-preview-link"><img className="apex-prescription-preview" src={medicationImageUrl} alt="Source prescription for clinical verification" /></a> : <div className="empty-state compact"><b>Loading source prescription…</b></div>}
                      <div className="apex-medication-candidate-list"><b>Proposed medication candidates</b>{medicationDetail.draft?.medications?.length ? medicationDetail.draft.medications.map((medicine, index) => <div className="apex-medication-candidate" key={`${index}-${medicine.name}`}><b>{medicine.name}{medicine.strength ? ` · ${medicine.strength}` : ''}</b><span>{[medicine.dose, medicine.route, medicine.frequency, medicine.duration].filter(Boolean).join(' · ') || 'Dose details not extracted'}</span>{medicine.instructions && <small>{medicine.instructions}</small>}{medicine.sourceText && <small className="muted">Source text: {medicine.sourceText}</small>}</div>) : <p className="muted">No proposed medicines were returned with this case.</p>}</div>
                      {medicationDetail.events.length > 0 && <details className="apex-medication-audit"><summary>Review history</summary><ul>{medicationDetail.events.map((event) => <li key={event._id}>{event.eventType.replaceAll('_', ' ')} · {event.actorType.replaceAll('_', ' ')} · {event.createdAt ? new Date(event.createdAt).toLocaleString() : 'time not recorded'}{event.reason ? ` · ${event.reason}` : ''}</li>)}</ul></details>}
                      {reviewDecision ? <div className="apex-fallback-confirm" role="alertdialog" aria-label="Confirm medication review decision"><p>{reviewDecision === 'APPROVE' ? 'Confirm that you reviewed the prescription image and the proposed medication details.' : 'Confirm rejection of this medication review. A reason is required and will be recorded.'}</p>{reviewDecision === 'REJECT' && <label className="field"><span>Rejection reason</span><textarea rows={3} maxLength={1000} value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} /></label>}<div className="toolbar"><button type="button" className="secondary" onClick={() => setReviewDecision(null)} disabled={reviewActionBusy}>Cancel</button><button type="button" className="primary" onClick={() => void submitApexMedicationDecision()} disabled={reviewActionBusy || reviewDecision === 'REJECT' && !reviewReason.trim()}>{reviewActionBusy ? 'Saving…' : reviewDecision === 'APPROVE' ? 'Confirm approval' : 'Confirm rejection'}</button></div></div> : <div className="toolbar"><button type="button" className="secondary" onClick={() => setReviewDecision('REJECT')}>Reject with reason</button><button type="button" className="primary" onClick={() => setReviewDecision('APPROVE')}>Review and approve</button></div>}
                    </> : reviewLoadingId === reviewCase._id ? <div className="empty-state compact"><span className="loading-orb" /><b>Loading source details…</b></div> : null}
                  </div>}
                </article>;
              })}</div>}
            </div>
          </details>
        </section>
      </ApexShell>
    );
  }

  return (
    <ApexShell
      title={coordinatorView ? 'Coordinator workspace' : clinicalReviewView ? 'Coordinator and clinical review workspace' : 'Good morning.'}
      subtitle={coordinatorView ? 'Move each patient through the two-stage history intake: general medical history first, then medication entry.' : clinicalReviewView ? 'Review medication escalations and eligible backup care-plan drafts. Clinic clinicians remain the primary approvers.' : dietitianView ? 'Work from assigned service cases and practical nutrition care.' : 'A focused ApexCare operations workspace.'}
    >
      {error && (
        <div className="card glass alert-error section apex-dashboard-error" role="status">
          <div><b>Dashboard data warning</b><p>{error}</p></div>
          <button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}>Retry</button>
        </div>
      )}

      <section className="hero glass page-enter workspace-hero apex-dashboard-hero">
        <div className="apex-dashboard-hero-copy">
          <div className="eyebrow">ApexCare operations · Today</div>
          <h2>{coordinatorView ? 'Start with the patient, not the contact status.' : clinicalReviewView ? 'Review each escalation with its source evidence.' : dietitianView ? 'Focus on the next care action.' : 'Work from the patient journey.'}</h2>
          <p>{coordinatorView
            ? 'Contact is one step. The coordinator history has two stages: Stage 1 records general health and allergies; Stage 2 records current or previous medicines and supporting documents.'
            : clinicalReviewView ? 'The clinic clinician remains the primary care-plan approver. ApexCare reviews only escalated medication cases and drafts that have passed the backend fallback window.' : 'Use the live queues below to open the relevant workflow. Counts reflect API responses, not static targets.'}</p>
        </div>
        <div className="hero-actions apex-dashboard-hero-actions">
          <button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}>
            <RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          {coordinatorView && <Link className="primary" href="/apex/queue">Open coordinator queue <ArrowUpRight size={14} /></Link>}
          {dietitianView && <Link className="primary" href="/apex/dietitian">Open dietitian queue <ArrowUpRight size={14} /></Link>}
          {!coordinatorView && !dietitianView && !clinicalReviewView && <Link className="primary" href="/apex/services">Open service cases <ArrowUpRight size={14} /></Link>}
        </div>
      </section>

      <section className="grid g3 section apex-dashboard-stats" aria-label="ApexCare workload summary">
        <div className="card glass stat page-enter apex-dashboard-stat">
          <PhoneCall size={19} aria-hidden="true" />
          <small>{coordinatorView ? 'Coordinator queue' : clinicalReviewView ? 'Fallback plan drafts' : 'Assigned care queue'}</small>
          <strong>{coordinatorView ? queueItems.length : clinicalReviewView ? fallbackDrafts?.length ?? '…' : openCases.length}</strong>
          <span className="muted">{coordinatorView ? 'Patient handoffs awaiting next action' : clinicalReviewView ? 'Eligible after clinic review window' : 'Open service cases'}</span>
        </div>
        <div className="card glass stat page-enter apex-dashboard-stat">
          <ClipboardList size={19} aria-hidden="true" />
          <small>{clinicalReviewView ? 'Medication reviews' : 'Clinic referrals'}</small>
          <strong>{clinicalReviewView ? medicationCases?.length ?? '…' : referralItems.length}</strong>
          <span className="muted">{clinicalReviewView ? 'Cases awaiting an ApexCare decision' : 'Referral records returned by the backend'}</span>
        </div>
        <div className="card glass stat page-enter apex-dashboard-stat">
          {dietitianView ? <Utensils size={19} aria-hidden="true" /> : <Users size={19} aria-hidden="true" />}
          <small>{clinicalReviewView ? 'Unclaimed medication reviews' : 'Open service cases'}</small>
          <strong>{clinicalReviewView ? medicationCases?.filter((item) => !item.apexcareAssignedUserId).length ?? '…' : openCases.length}</strong>
          <span className="muted">{clinicalReviewView ? 'Available to claim from the review queue' : 'Dietitian and specialist handoffs'}</span>
        </div>
      </section>

      <section className="grid g2 section apex-dashboard-main-grid">
        <div className="card glass page-enter apex-dashboard-panel">
          <div className="section-head apex-dashboard-section-head">
            <div><div className="eyebrow">Next actions</div><h2>{coordinatorView ? 'Patient handoffs' : dietitianView ? 'Service work' : 'Active work'}</h2><span className="muted">Live items from the connected ApexCare queues.</span></div>
            <Activity size={20} aria-hidden="true" />
          </div>

          {coordinatorView ? queueItems.slice(0, 5).map((item) => (
            <article className="apex-dashboard-list-row" key={item._id}>
              <div className="apex-dashboard-row-icon"><PhoneCall size={16} aria-hidden="true" /></div>
              <div className="apex-dashboard-row-content">
                <b>{patientDisplayName(item.patient)}</b>
                <span>Call status: {(item.coordinatorCallStatus || 'PENDING').replaceAll('_', ' ')}</span>
                <span>General history: {item.generalHistoryStatus?.replaceAll('_', ' ') || 'NOT RETURNED BY API'}</span>
                <small>Due: {displayDate(item.coordinatorCallDueAt)}</small>
              </div>
              <Link className="secondary compact-action" href="/apex/queue">Open <ArrowUpRight size={13} /></Link>
            </article>
          )) : clinicalReviewView ? (medicationCases || []).slice(0, 5).map((item) => (
            <article className="apex-dashboard-list-row" key={item._id}>
              <div className="apex-dashboard-row-icon"><ShieldCheck size={16} aria-hidden="true" /></div>
              <div className="apex-dashboard-row-content"><b>{patientDisplayName(item.patient)}</b><span>{item.reasonCode?.replaceAll('_', ' ') || 'Medication review'}</span><small>{item.reason || 'Compare the source prescription with proposed medication details.'}</small></div>
              <a className="secondary compact-action" href="#apex-medication-reviews">Review <ArrowUpRight size={13} /></a>
            </article>
          )) : serviceItems.slice(0, 5).map((item) => (
            <article className="apex-dashboard-list-row" key={item._id}>
              <div className="apex-dashboard-row-icon"><HeartPulse size={16} aria-hidden="true" /></div>
              <div className="apex-dashboard-row-content">
                <b>{patientDisplayName(item.patient)}</b>
                <span>{item.service.replaceAll('_', ' ')} · {item.status.replaceAll('_', ' ')}</span>
                <small>{item.reason || 'No handoff reason recorded.'}</small>
              </div>
              <Link className="secondary compact-action" href={dietitianView ? '/apex/dietitian' : '/apex/services'}>Open <ArrowUpRight size={13} /></Link>
            </article>
          ))}

          {((coordinatorView && queueItems.length === 0) || (clinicalReviewView && medicationCases?.length === 0 && fallbackDrafts?.length === 0) || (!coordinatorView && !clinicalReviewView && serviceItems.length === 0)) && (
            <div className="empty-state compact">
              <CheckCircle2 size={22} />
              <b>No immediate work</b>
              <span>New handoffs will appear here when the backend returns them.</span>
            </div>
          )}
          <Link className="secondary full-action" href={coordinatorView ? '/apex/queue' : clinicalReviewView ? '#apex-medication-reviews' : dietitianView ? '/apex/dietitian' : '/apex/services'}>
            View full queue <ArrowUpRight size={14} />
          </Link>
        </div>

        {coordinatorView ? (
          <div className="card glass page-enter apex-dashboard-panel">
            <div className="section-head apex-dashboard-section-head">
              <div><div className="eyebrow">Two-stage intake</div><h2>Patient medical history</h2><span className="muted">Stage 1 · General history and allergies · Stage 2 · Medication entry.</span></div>
              <FileText size={20} aria-hidden="true" />
            </div>
            <div className="apex-history-steps">
              <div className="apex-history-step"><span>1</span><div><b>Stage 1 · General medical history</b><small>Ask structured Yes / No / Unknown questions, use conditional follow-ups and record allergies and adverse reactions.</small></div></div>
              <div className="apex-history-step"><span>2</span><div><b>Stage 2 · Medication entry</b><small>Record current and previous medicines, strength, dose, schedule, route, source and verification status. Request supporting documents when needed.</small></div></div>
              <div className="apex-history-step"><span>3</span><div><b>Save a complete, attributable history</b><small>Save a draft between stages; record the history only after both stages and their completeness states are reviewed.</small></div></div>
            </div>
            <div className="apex-history-note">
              <ShieldCheck size={17} aria-hidden="true" />
              <p>Queue API history status: {queueItems.filter((item) => Boolean(item.generalHistoryStatus)).length} of {queueItems.length} records currently return this field; {queueItems.filter((item) => item.generalHistoryStatus === 'RECORDED').length} recorded and {queueItems.filter((item) => item.generalHistoryStatus === 'IN_PROGRESS').length} in progress. Missing values are shown as “NOT RETURNED BY API”, not assumed to be “NOT_STARTED”.</p>
            </div>
            <div className="apex-history-note"><ShieldCheck size={17} aria-hidden="true" /><p>Coordinators can save drafts and record the completed history. Recorded information is retained as patient history; no clinician approval or rejection is required.</p></div>
            <Link className="secondary full-action" href="/apex/queue">Continue with patient handoffs <ArrowUpRight size={14} /></Link>
          </div>
        ) : (
          <div className="card glass page-enter apex-dashboard-panel">
            <div className="section-head apex-dashboard-section-head">
              <div><div className="eyebrow">Handoff status</div><h2>Referral pipeline</h2><span className="muted">Recent clinic referrals and escalation status.</span></div>
              <ClipboardList size={20} aria-hidden="true" />
            </div>
            {referralItems.slice(0, 5).map((referral) => (
              <article className="apex-dashboard-list-row" key={referral._id}>
                <div className="apex-dashboard-row-icon"><ClipboardList size={16} aria-hidden="true" /></div>
                <div className="apex-dashboard-row-content">
                  <b>{patientDisplayName(referral.patient)}</b>
                  <span>{referral.condition || 'Chronic-care referral'}</span>
                  <small>Referred: {displayDate(referral.referredAt)}</small>
                </div>
                <StatusBadge value={referral.staffEscalatedAt ? 'ESCALATED' : (referral.status || 'PENDING')} tone={referral.staffEscalatedAt ? 'danger' : 'blue'} />
              </article>
            ))}
            {!referralItems.length && <div className="empty-state compact"><CheckCircle2 size={22} /><b>No new clinic referrals</b></div>}
            <Link className="secondary full-action" href="/apex/queue">Review handoffs <ArrowUpRight size={14} /></Link>
          </div>
        )}
      </section>

      {coordinatorView && <section className="card glass section page-enter apex-dashboard-panel" id="apex-fallback-reviews">
        <div className="section-head apex-dashboard-section-head"><div><div className="eyebrow">Clinic clinician fallback</div><h2>Eligible care-plan drafts</h2><span className="muted">Only initial drafts past the clinic review window are eligible for ApexCare fallback approval. Amendments remain with the assigned clinic clinician.</span></div><ShieldCheck size={20} aria-hidden="true" /></div>
        <div className="apex-history-note"><FileText size={17} aria-hidden="true" /><p>Review the draft, patient context, proposed goals and safety notes. The assigned clinic clinician remains the standard approval path.</p></div>
        {fallbackMessage && <div className="alert" role="status" aria-live="polite">{fallbackMessage}</div>}
        {fallbackDrafts === null ? error ? <div className="empty-state compact"><b>Fallback review queue unavailable</b><span>Refresh the dashboard to retry this queue.</span></div> : <div className="empty-state compact"><span className="loading-orb" /><b>Loading eligible drafts…</b></div> : fallbackDrafts.length === 0 ? <div className="empty-state compact"><CheckCircle2 size={22} /><b>No eligible fallback drafts</b></div> : <div className="apex-fallback-draft-list">{fallbackDrafts.map((draft) => <article className="apex-fallback-draft glass-subtle" key={draft._id}>
          <div className="apex-fallback-draft-head"><div><b>{draft.condition.replaceAll('_', ' ')} · {patientDisplayName(draft.patient)}</b><span>{draft.draftType === 'AMENDMENT' ? `Amendment based on plan v${draft.basedOnVersion || 'unknown'}` : 'Initial care-plan draft'} · Eligible {draft.fallbackEligibleAt ? displayDate(draft.fallbackEligibleAt) : 'per backend queue'}</span></div><StatusBadge value={draft.status} tone="warn" /></div>
          <p>{draft.plan.summary}</p>{draft.changeSummary && <p className="muted">{draft.changeSummary}</p>}
          {draft.plan.safetyNotes.length > 0 && <div className="apex-fallback-safety"><b>Safety notes</b><ul>{draft.plan.safetyNotes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}</ul></div>}
          <details><summary>Review proposed goals and follow-up</summary><ul>{draft.plan.goals.map((goal, index) => <li key={`${index}-${goal.title}`}>{goal.title}{goal.target ? ` · ${goal.target}` : ''}</li>)}{draft.plan.tasks.map((task, index) => <li key={`${index}-${task.title}`}>Day {task.dueDay}: {task.title}</li>)}</ul></details>
          {draft.draftType === 'AMENDMENT' ? <p className="muted">This amendment requires review by the assigned clinic clinician.</p> : confirmFallbackId === draft._id ? <div className="apex-fallback-confirm" role="alertdialog" aria-label="Confirm fallback approval"><p>Confirm the clinic review window has elapsed and you reviewed the plan and safety notes. This activates the plan for the patient.</p><div className="toolbar"><button type="button" className="secondary" onClick={() => setConfirmFallbackId(null)} disabled={approvingFallbackId === draft._id}>Cancel</button><button type="button" className="primary" onClick={() => void approveFallback(draft)} disabled={approvingFallbackId === draft._id}>{approvingFallbackId === draft._id ? 'Approving…' : 'Confirm fallback approval'}</button></div></div> : <button type="button" className="secondary" onClick={() => setConfirmFallbackId(draft._id)}>Review fallback approval</button>}
        </article>)}</div>}
      </section>}

      {coordinatorView && <section className="card glass section page-enter apex-dashboard-panel" id="apex-medication-reviews">
        <div className="section-head apex-dashboard-section-head"><div><div className="eyebrow">ApexCare clinical review</div><h2>Medication verification escalations</h2><span className="muted">Review the source prescription and extracted candidates before recording a decision.</span></div><ShieldCheck size={20} aria-hidden="true" /></div>
        {reviewError && <div className="alert alert-error" role="alert">{reviewError}</div>}
        {medicationCases === null ? error ? <div className="empty-state compact"><b>Medication review queue unavailable</b><span>Refresh the dashboard to retry this queue.</span></div> : <div className="empty-state compact"><span className="loading-orb" /><b>Loading medication reviews…</b></div> : medicationCases.length === 0 ? <div className="empty-state compact"><CheckCircle2 size={22} /><b>No medication escalations</b><span>New cases routed by the clinic will appear here.</span></div> : <div className="apex-fallback-draft-list">{medicationCases.map((reviewCase) => {
          const assignedToOther = Boolean(reviewCase.apexcareAssignedUserId && reviewCase.apexcareAssignedUserId !== currentUserId);
          return <article className="apex-fallback-draft glass-subtle" key={reviewCase._id}>
            <div className="apex-fallback-draft-head"><div><b>{patientDisplayName(reviewCase.patient)} · {reviewCase.reasonCode?.replaceAll('_', ' ') || 'Medication review'}</b><span>{reviewCase.reason || 'Review the prescription and proposed medication extraction.'}</span></div><StatusBadge value={reviewCase.status} tone="warn" /></div>
            <p className="muted">{reviewCase.apexcareAssignedUserId ? assignedToOther ? 'Assigned to another ApexCare coordinator.' : 'Claimed by you.' : 'Unclaimed review. Claim is recorded in the audit trail.'}</p>
            <button type="button" className="secondary" onClick={() => void openMedicationReview(reviewCase)} disabled={assignedToOther || reviewLoadingId === reviewCase._id || Boolean(selectedMedicationCase?._id === reviewCase._id && medicationDetail)}>{reviewLoadingId === reviewCase._id ? 'Opening review…' : assignedToOther ? 'Assigned to another coordinator' : selectedMedicationCase?._id === reviewCase._id && medicationDetail ? 'Review open' : reviewCase.apexcareAssignedUserId ? 'Continue review' : 'Claim and review'}</button>
            {selectedMedicationCase?._id === reviewCase._id && <div className="apex-medication-review-detail">
              {medicationDetail ? <>
                <div className="apex-history-note"><FileText size={17} /><p><b>{medicationDetail.document?.fileName || 'Prescription image'}</b><br />{medicationDetail.document?.clinicalReviewReason || 'Compare the source document with every proposed medication field.'}</p></div>
                {medicationImageUrl ? <a href={medicationImageUrl} target="_blank" rel="noreferrer" className="apex-prescription-preview-link"><img className="apex-prescription-preview" src={medicationImageUrl} alt="Source prescription for clinical verification" /></a> : <div className="empty-state compact"><b>Loading source prescription…</b></div>}
                <div className="apex-medication-candidate-list"><b>Proposed medication candidates</b>{medicationDetail.draft?.medications?.length ? medicationDetail.draft.medications.map((medicine, index) => <div className="apex-medication-candidate" key={`${index}-${medicine.name}`}><b>{medicine.name}{medicine.strength ? ` · ${medicine.strength}` : ''}</b><span>{[medicine.dose, medicine.route, medicine.frequency, medicine.duration].filter(Boolean).join(' · ') || 'Dose details not extracted'}</span>{medicine.instructions && <small>{medicine.instructions}</small>}{medicine.sourceText && <small className="muted">Source text: {medicine.sourceText}</small>}</div>) : <p className="muted">No proposed medicines were returned with this case.</p>}</div>
                {medicationDetail.events.length > 0 && <details className="apex-medication-audit"><summary>Review history</summary><ul>{medicationDetail.events.map((event) => <li key={event._id}>{event.eventType.replaceAll('_', ' ')} · {event.actorType.replaceAll('_', ' ')} · {event.createdAt ? new Date(event.createdAt).toLocaleString() : 'time not recorded'}{event.reason ? ` · ${event.reason}` : ''}</li>)}</ul></details>}
                {reviewDecision ? <div className="apex-fallback-confirm" role="alertdialog" aria-label="Confirm medication review decision"><p>{reviewDecision === 'APPROVE' ? 'Confirm that you reviewed the prescription image and the proposed medication details.' : 'Confirm rejection of this medication review. A reason is required and will be recorded.'}</p>{reviewDecision === 'REJECT' && <label className="field"><span>Rejection reason</span><textarea rows={3} maxLength={1000} value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} /></label>}<div className="toolbar"><button type="button" className="secondary" onClick={() => setReviewDecision(null)} disabled={reviewActionBusy}>Cancel</button><button type="button" className="primary" onClick={() => void submitApexMedicationDecision()} disabled={reviewActionBusy || reviewDecision === 'REJECT' && !reviewReason.trim()}>{reviewActionBusy ? 'Saving…' : reviewDecision === 'APPROVE' ? 'Confirm approval' : 'Confirm rejection'}</button></div></div> : <div className="toolbar"><button type="button" className="secondary" onClick={() => setReviewDecision('REJECT')}>Reject with reason</button><button type="button" className="primary" onClick={() => setReviewDecision('APPROVE')}>Review and approve</button></div>}
              </> : reviewLoadingId === reviewCase._id ? <div className="empty-state compact"><span className="loading-orb" /><b>Loading source details…</b></div> : null}
            </div>}
          </article>;
        })}</div>}
      </section>}

      <section className="card glass section page-enter apex-dashboard-panel">
        <div className="section-head apex-dashboard-section-head">
          <div><div className="eyebrow">Operational snapshot</div><h2>Service and referral queues</h2><span className="muted">Use these links to open the workflow; this summary does not change any status.</span></div>
          <CalendarClock size={20} aria-hidden="true" />
        </div>
        <div className="apex-dashboard-queue-grid">
          {coordinatorView && <Link className="apex-dashboard-queue-link" href="/apex/queue"><span><PhoneCall size={16} /> Coordinator calls due</span><b>{queueItems.length}</b></Link>}
          <Link className="apex-dashboard-queue-link" href="/apex/queue"><span><ClipboardList size={16} /> Clinic referrals</span><b>{referralItems.length}</b></Link>
          <Link className="apex-dashboard-queue-link" href="/apex/services"><span><Users size={16} /> Open service cases</span><b>{openCases.length}</b></Link>
          {coordinatorView && <Link className="apex-dashboard-queue-link" href="/apex/queue"><span><Clock3 size={16} /> Pending call outcomes</span><b>{queueItems.filter((item) => !item.coordinatorCallStatus || item.coordinatorCallStatus === 'PENDING').length}</b></Link>}
        </div>
      </section>
    </ApexShell>
  );
}
