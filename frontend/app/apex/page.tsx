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

function patientLabel(patientId: string) {
  return `Patient · ${patientId.slice(-6).toUpperCase()}`;
}

export default function ApexDashboard() {
  return (
    <Gate fallbackPath="/apex/login">
      <ApexRoleGate allowed={['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST', 'APEXCARE_DOCTOR']}>
        <ApexHome />
      </ApexRoleGate>
    </Gate>
  );
}

function ApexHome() {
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
      currentRole = JSON.parse(localStorage.getItem('apexcare_user') || '{}').roles?.[0] || null;
    } catch {
      currentRole = null;
    }

    let failedCount = 0;
    let totalRequests = 0;

    if (currentRole === 'APEXCARE_COORDINATOR') {
      const [queueResult, referralResult, caseResult] = await Promise.allSettled([
        apexCoordinatorQueue(),
        apexReferrals(),
        apexServiceCases(),
      ]);
      totalRequests = 3;
      if (queueResult.status === 'fulfilled') setCoordinator(queueResult.value);
      if (referralResult.status === 'fulfilled') setReferrals(referralResult.value);
      if (caseResult.status === 'fulfilled') setCases(caseResult.value);
      failedCount = [queueResult, referralResult, caseResult].filter((result) => result.status === 'rejected').length;
    } else if (currentRole === 'APEXCARE_DOCTOR') {
      const [planReviewResult, medicationReviewResult] = await Promise.allSettled([apexCarePlanFallbackQueue(), apexClinicalReviewQueue()]);
      totalRequests = 2;
      if (planReviewResult.status === 'fulfilled') setFallbackDrafts(planReviewResult.value);
      if (medicationReviewResult.status === 'fulfilled') setMedicationCases(medicationReviewResult.value);
      failedCount = [planReviewResult, medicationReviewResult].filter((result) => result.status === 'rejected').length;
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
      setRole(user.roles?.[0] || null);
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
      if (reviewCase.apexcareAssignedUserId && reviewCase.apexcareAssignedUserId !== currentUserId) throw new Error('This case is assigned to another ApexCare doctor.');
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
  const doctorView = role === 'APEXCARE_DOCTOR';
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

  if (!doctorView && !dietitianView && coordinator === null && referrals === null && cases === null && error) {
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
      return name ? [name.first, name.last].filter(Boolean).join(' ') : `Patient …${item.patientId.slice(-6)}`;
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

  return (
    <ApexShell
      title={coordinatorView ? 'Coordinator workspace' : doctorView ? 'ApexCare doctor workspace' : 'Good morning.'}
      subtitle={coordinatorView ? 'Move each patient from clinic handoff into a complete, coordinator-recorded general history.' : doctorView ? 'Review medication escalations and eligible backup care-plan drafts. Clinic clinicians remain the primary approvers.' : dietitianView ? 'Work from assigned service cases and practical nutrition care.' : 'A focused ApexCare operations workspace.'}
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
          <h2>{coordinatorView ? 'Start with the patient, not the contact status.' : doctorView ? 'Review each escalation with its source evidence.' : dietitianView ? 'Focus on the next care action.' : 'Work from the patient journey.'}</h2>
          <p>{coordinatorView
            ? 'Contact is one step. The next intake stage is a guided general medical history, using Yes / No / Unknown answers and follow-up questions only when relevant.'
            : doctorView ? 'The clinic clinician remains the primary care-plan approver. ApexCare reviews only escalated medication cases and drafts that have passed the backend fallback window.' : 'Use the live queues below to open the relevant workflow. Counts reflect API responses, not static targets.'}</p>
        </div>
        <div className="hero-actions apex-dashboard-hero-actions">
          <button type="button" className="secondary" onClick={() => void load(true)} disabled={refreshing}>
            <RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          {coordinatorView && <Link className="primary" href="/apex/queue">Open coordinator queue <ArrowUpRight size={14} /></Link>}
          {dietitianView && <Link className="primary" href="/apex/dietitian">Open dietitian queue <ArrowUpRight size={14} /></Link>}
          {!coordinatorView && !dietitianView && !doctorView && <Link className="primary" href="/apex/services">Open service cases <ArrowUpRight size={14} /></Link>}
        </div>
      </section>

      <section className="grid g3 section apex-dashboard-stats" aria-label="ApexCare workload summary">
        <div className="card glass stat page-enter apex-dashboard-stat">
          <PhoneCall size={19} aria-hidden="true" />
          <small>{coordinatorView ? 'Coordinator queue' : doctorView ? 'Fallback plan drafts' : 'Assigned care queue'}</small>
          <strong>{coordinatorView ? queueItems.length : doctorView ? fallbackDrafts?.length ?? '…' : openCases.length}</strong>
          <span className="muted">{coordinatorView ? 'Patient handoffs awaiting next action' : doctorView ? 'Eligible after clinic review window' : 'Open service cases'}</span>
        </div>
        <div className="card glass stat page-enter apex-dashboard-stat">
          <ClipboardList size={19} aria-hidden="true" />
          <small>{doctorView ? 'Medication reviews' : 'Clinic referrals'}</small>
          <strong>{doctorView ? medicationCases?.length ?? '…' : referralItems.length}</strong>
          <span className="muted">{doctorView ? 'Cases awaiting an ApexCare decision' : 'Referral records returned by the backend'}</span>
        </div>
        <div className="card glass stat page-enter apex-dashboard-stat">
          {dietitianView ? <Utensils size={19} aria-hidden="true" /> : <Users size={19} aria-hidden="true" />}
          <small>{doctorView ? 'Unclaimed medication reviews' : 'Open service cases'}</small>
          <strong>{doctorView ? medicationCases?.filter((item) => !item.apexcareAssignedUserId).length ?? '…' : openCases.length}</strong>
          <span className="muted">{doctorView ? 'Available to claim from the review queue' : 'Dietitian and specialist handoffs'}</span>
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
                <b>{patientLabel(item.patientId)}</b>
                <span>Call status: {(item.coordinatorCallStatus || 'PENDING').replaceAll('_', ' ')}</span>
                <span>General history: {item.generalHistoryStatus?.replaceAll('_', ' ') || 'NOT RETURNED BY API'}</span>
                <small>Due: {displayDate(item.coordinatorCallDueAt)}</small>
              </div>
              <Link className="secondary compact-action" href="/apex/queue">Open <ArrowUpRight size={13} /></Link>
            </article>
          )) : doctorView ? (medicationCases || []).slice(0, 5).map((item) => (
            <article className="apex-dashboard-list-row" key={item._id}>
              <div className="apex-dashboard-row-icon"><ShieldCheck size={16} aria-hidden="true" /></div>
              <div className="apex-dashboard-row-content"><b>Patient …{item.patientId.slice(-6)}</b><span>{item.reasonCode?.replaceAll('_', ' ') || 'Medication review'}</span><small>{item.reason || 'Compare the source prescription with proposed medication details.'}</small></div>
              <a className="secondary compact-action" href="#apex-medication-reviews">Review <ArrowUpRight size={13} /></a>
            </article>
          )) : serviceItems.slice(0, 5).map((item) => (
            <article className="apex-dashboard-list-row" key={item._id}>
              <div className="apex-dashboard-row-icon"><HeartPulse size={16} aria-hidden="true" /></div>
              <div className="apex-dashboard-row-content">
                <b>{patientLabel(item.patientId)}</b>
                <span>{item.service.replaceAll('_', ' ')} · {item.status.replaceAll('_', ' ')}</span>
                <small>{item.reason || 'No handoff reason recorded.'}</small>
              </div>
              <Link className="secondary compact-action" href={dietitianView ? '/apex/dietitian' : '/apex/services'}>Open <ArrowUpRight size={13} /></Link>
            </article>
          ))}

          {((coordinatorView && queueItems.length === 0) || (doctorView && medicationCases?.length === 0 && fallbackDrafts?.length === 0) || (!coordinatorView && !doctorView && serviceItems.length === 0)) && (
            <div className="empty-state compact">
              <CheckCircle2 size={22} />
              <b>No immediate work</b>
              <span>New handoffs will appear here when the backend returns them.</span>
            </div>
          )}
          <Link className="secondary full-action" href={coordinatorView ? '/apex/queue' : doctorView ? '#apex-medication-reviews' : dietitianView ? '/apex/dietitian' : '/apex/services'}>
            View full queue <ArrowUpRight size={14} />
          </Link>
        </div>

        {coordinatorView ? (
          <div className="card glass page-enter apex-dashboard-panel">
            <div className="section-head apex-dashboard-section-head">
              <div><div className="eyebrow">Next intake step</div><h2>General medical history</h2><span className="muted">Doctor-led baseline intake · medication history stays separate.</span></div>
              <FileText size={20} aria-hidden="true" />
            </div>
            <div className="apex-history-steps">
              <div className="apex-history-step"><span>1</span><div><b>Ask a clear Yes / No question</b><small>Allow Unknown or Declined when the patient cannot or does not wish to answer.</small></div></div>
              <div className="apex-history-step"><span>2</span><div><b>Show conditional follow-ups</b><small>If symptoms are present, collect duration, onset, severity and associated symptoms.</small></div></div>
              <div className="apex-history-step"><span>3</span><div><b>Record a trustworthy baseline</b><small>Cover past medical, family, social, allergy, relevant reproductive and prior investigation history.</small></div></div>
            </div>
            <div className="apex-history-note">
              <ShieldCheck size={17} aria-hidden="true" />
              <p>Queue API history status: {queueItems.filter((item) => Boolean(item.generalHistoryStatus)).length} of {queueItems.length} records currently return this field; {queueItems.filter((item) => item.generalHistoryStatus === 'RECORDED').length} recorded and {queueItems.filter((item) => item.generalHistoryStatus === 'IN_PROGRESS').length} in progress. Missing values are shown as “NOT RETURNED BY API”, not assumed to be “NOT_STARTED”.</p>
            </div>
            <div className="apex-history-note"><ShieldCheck size={17} aria-hidden="true" /><p>Coordinators can save drafts and record the completed history. Recorded information is retained as patient history; no clinician approval or rejection is required.</p></div>
            <Link className="secondary full-action" href="/apex/queue">Continue with patient handoffs <ArrowUpRight size={14} /></Link>
          </div>
        ) : doctorView ? (
          <div className="card glass page-enter apex-dashboard-panel" id="apex-fallback-reviews">
            <div className="section-head apex-dashboard-section-head"><div><div className="eyebrow">Clinic clinician fallback</div><h2>Care-plan drafts eligible for backup review</h2><span className="muted">Only drafts returned by the backend’s fallback-eligibility window appear here.</span></div><ShieldCheck size={20} aria-hidden="true" /></div>
            <div className="apex-history-note"><FileText size={17} aria-hidden="true" /><p>Routine approval remains with the assigned clinic clinician. Use fallback approval only for an eligible initial draft when the clinic review window has expired. Amendment drafts must return to the assigned clinic clinician.</p></div>
            {fallbackMessage && <div className="alert" role="status" aria-live="polite">{fallbackMessage}</div>}
            {fallbackDrafts === null ? <div className="empty-state compact"><span className="loading-orb" /><b>Loading eligible drafts…</b></div> : fallbackDrafts.length === 0 ? <div className="empty-state compact"><CheckCircle2 size={22} /><b>No eligible fallback drafts</b><span>Clinic clinician review continues to be the standard approval path.</span></div> : <div className="apex-fallback-draft-list">
              {fallbackDrafts.map((draft) => <article className="apex-fallback-draft glass-subtle" key={draft._id}>
                <div className="apex-fallback-draft-head"><div><b>{draft.condition.replaceAll('_', ' ')} · Patient …{draft.patientId.slice(-6)}</b><span>{draft.draftType === 'AMENDMENT' ? `Amendment based on plan v${draft.basedOnVersion || 'unknown'}` : 'Initial care-plan draft'} · Eligible {draft.fallbackEligibleAt ? displayDate(draft.fallbackEligibleAt) : 'per backend queue'}</span></div><StatusBadge value={draft.status} tone="warn" /></div>
                <p>{draft.plan.summary}</p>
                {draft.changeSummary && <p className="muted">{draft.changeSummary}</p>}
                {draft.plan.safetyNotes.length > 0 && <div className="apex-fallback-safety"><b>Safety notes</b><ul>{draft.plan.safetyNotes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}</ul></div>}
                <details><summary>Review proposed goals and follow-up</summary><ul>{draft.plan.goals.map((goal, index) => <li key={`${index}-${goal.title}`}>{goal.title}{goal.target ? ` · ${goal.target}` : ''}</li>)}{draft.plan.tasks.map((task, index) => <li key={`${index}-${task.title}`}>Day {task.dueDay}: {task.title}</li>)}</ul></details>
                {draft.draftType === 'AMENDMENT' ? <p className="muted">This amendment requires review by the assigned clinic clinician.</p> : confirmFallbackId === draft._id ? <div className="apex-fallback-confirm" role="alertdialog" aria-label="Confirm fallback approval"><p>Confirm that the clinic review window has elapsed and you have reviewed the plan and safety notes. This activates the plan for the patient.</p><div className="toolbar"><button type="button" className="secondary" onClick={() => setConfirmFallbackId(null)} disabled={approvingFallbackId === draft._id}>Cancel</button><button type="button" className="primary" onClick={() => void approveFallback(draft)} disabled={approvingFallbackId === draft._id}>{approvingFallbackId === draft._id ? 'Approving…' : 'Confirm fallback approval'}</button></div></div> : <button type="button" className="secondary" onClick={() => setConfirmFallbackId(draft._id)}>Review fallback approval</button>}
              </article>)}
            </div>}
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
                  <b>{patientLabel(referral.patientId)}</b>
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

      {doctorView && <section className="card glass section page-enter apex-dashboard-panel" id="apex-medication-reviews">
        <div className="section-head apex-dashboard-section-head"><div><div className="eyebrow">ApexCare clinical review</div><h2>Medication verification escalations</h2><span className="muted">Review the source prescription and extracted candidates before recording a decision.</span></div><ShieldCheck size={20} aria-hidden="true" /></div>
        {reviewError && <div className="alert alert-error" role="alert">{reviewError}</div>}
        {medicationCases === null ? <div className="empty-state compact"><span className="loading-orb" /><b>Loading medication reviews…</b></div> : medicationCases.length === 0 ? <div className="empty-state compact"><CheckCircle2 size={22} /><b>No medication escalations</b><span>New cases routed by the clinic will appear here.</span></div> : <div className="apex-fallback-draft-list">{medicationCases.map((reviewCase) => {
          const assignedToOther = Boolean(reviewCase.apexcareAssignedUserId && reviewCase.apexcareAssignedUserId !== currentUserId);
          return <article className="apex-fallback-draft glass-subtle" key={reviewCase._id}>
            <div className="apex-fallback-draft-head"><div><b>Patient …{reviewCase.patientId.slice(-6)} · {reviewCase.reasonCode?.replaceAll('_', ' ') || 'Medication review'}</b><span>{reviewCase.reason || 'Review the prescription and proposed medication extraction.'}</span></div><StatusBadge value={reviewCase.status} tone="warn" /></div>
            <p className="muted">{reviewCase.apexcareAssignedUserId ? assignedToOther ? 'Assigned to another ApexCare doctor.' : 'Claimed by you.' : 'Unclaimed review. Claim is recorded in the audit trail.'}</p>
            <button type="button" className="secondary" onClick={() => void openMedicationReview(reviewCase)} disabled={assignedToOther || reviewLoadingId === reviewCase._id || Boolean(selectedMedicationCase?._id === reviewCase._id && medicationDetail)}>{reviewLoadingId === reviewCase._id ? 'Opening review…' : assignedToOther ? 'Assigned to another doctor' : selectedMedicationCase?._id === reviewCase._id && medicationDetail ? 'Review open' : reviewCase.apexcareAssignedUserId ? 'Continue review' : 'Claim and review'}</button>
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
          <div><div className="eyebrow">Operational snapshot</div><h2>{doctorView ? 'Patient history reference' : 'Service and referral queues'}</h2><span className="muted">Use these links to open the workflow; this summary does not change any status.</span></div>
          <CalendarClock size={20} aria-hidden="true" />
        </div>
        <div className="apex-dashboard-queue-grid">
          {doctorView ? <div className="apex-dashboard-queue-link"><span><FileText size={16} /> History is available in clinic Patient 360</span><b>Reference</b></div> : <Link className="apex-dashboard-queue-link" href="/apex/queue"><span><PhoneCall size={16} /> Coordinator calls due</span><b>{queueItems.length}</b></Link>}
          {!doctorView && <Link className="apex-dashboard-queue-link" href="/apex/queue"><span><ClipboardList size={16} /> Clinic referrals</span><b>{referralItems.length}</b></Link>}
          {!doctorView && <Link className="apex-dashboard-queue-link" href="/apex/services"><span><Users size={16} /> Open service cases</span><b>{openCases.length}</b></Link>}
          {!doctorView && <Link className="apex-dashboard-queue-link" href="/apex/queue"><span><Clock3 size={16} /> Pending call outcomes</span><b>{queueItems.filter((item) => !item.coordinatorCallStatus || item.coordinatorCallStatus === 'PENDING').length}</b></Link>}
        </div>
      </section>
    </ApexShell>
  );
}
