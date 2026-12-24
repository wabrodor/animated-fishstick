'use client';
import { patientCommunicationPreferenceSummary } from '@/lib/communication-preferences';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CheckCircle2, ClipboardList, Clock3, FileText, History, Mail, MessageSquare, PhoneCall, RefreshCw, X } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCareExpertOpinions, apexCoordinatorQueue, apexReferrals, fetchApexCareExpertOpinionFile, recordApexCareReferralFollowUp, submitApexCareExpertOpinion, updateCoordinatorCall } from '@/lib/api';
import type { ApexCareEnrollment, ApexCareExpertOpinion, ApexCareReferral, ApexCareReferralFollowUp } from '@/types/api';

function historyLabel(status?: ApexCareEnrollment['generalHistoryStatus']) {
  switch (status) {
    case 'IN_PROGRESS': return 'History in progress';
    case 'RECORDED': return 'History recorded';
    case 'NOT_STARTED':
    default: return 'History not started';
  }
}

function historyAction(status?: ApexCareEnrollment['generalHistoryStatus']) {
  if (status === 'RECORDED') return 'View recorded Stage 1 & 2 history';
  return status === 'IN_PROGRESS' ? 'Continue Stage 1 & 2 history' : 'Start Stage 1 & 2 history';
}

export default function ApexQueue() {
  return (
    <Gate fallbackPath="/apex/login">
      <ApexRoleGate allowed={['APEXCARE_COORDINATOR']}>
        <QueueContent />
      </ApexRoleGate>
    </Gate>
  );
}

function QueueContent() {
  const [items, setItems] = useState<ApexCareEnrollment[] | null>(null);
  const [referrals, setReferrals] = useState<ApexCareReferral[] | null>(null);
  const [referralError, setReferralError] = useState<string | null>(null);
  const [selectedReferral, setSelectedReferral] = useState<ApexCareReferral | null>(null);
  const [followUpChannel, setFollowUpChannel] = useState<ApexCareReferralFollowUp['channel']>('PHONE');
  const [followUpOutcome, setFollowUpOutcome] = useState<ApexCareReferralFollowUp['outcome']>('CONTACTED');
  const [followUpNotes, setFollowUpNotes] = useState('');
  const [savingReferralFollowUp, setSavingReferralFollowUp] = useState(false);
  const [referralFollowUpMessage, setReferralFollowUpMessage] = useState<string | null>(null);
  const [clinicId, setClinicId] = useState<string | undefined>();
  const [clinicResolved, setClinicResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [expertOpinions, setExpertOpinions] = useState<ApexCareExpertOpinion[] | null>(null);
  const [opinionError, setOpinionError] = useState<string | null>(null);
  const [opinionBusy, setOpinionBusy] = useState<string | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, string>>({});
  const [recommendations, setRecommendations] = useState<Record<string, string>>({});

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get('clinicId');
    setClinicId(value || undefined);
    setClinicResolved(true);
  }, []);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    try {
      setItems(await apexCoordinatorQueue(clinicId, 500));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load coordinator queue.');
    } finally {
      setRefreshing(false);
    }
  }, [clinicId]);

  const loadOpinions = useCallback(async () => {
    setOpinionError(null);
    try { setExpertOpinions(await apexCareExpertOpinions(clinicId, 500)); }
    catch (e) { setOpinionError(e instanceof Error ? e.message : 'Unable to load lab opinions.'); }
  }, [clinicId]);

  const loadReferrals = useCallback(async () => {
    setReferralError(null);
    try { setReferrals(await apexReferrals(clinicId, 500)); }
    catch (e) { setReferralError(e instanceof Error ? e.message : 'Unable to load incoming clinic referrals.'); }
  }, [clinicId]);

  useEffect(() => { if (clinicResolved) void load(); }, [clinicResolved, load]);
  useEffect(() => { if (clinicResolved) void loadOpinions(); }, [clinicResolved, loadOpinions]);
  useEffect(() => { if (clinicResolved) void loadReferrals(); }, [clinicResolved, loadReferrals]);

  function openReferral(item: ApexCareReferral) {
    setSelectedReferral(item);
    setFollowUpChannel('PHONE');
    setFollowUpOutcome('CONTACTED');
    setFollowUpNotes('');
    setReferralFollowUpMessage(null);
    setReferralError(null);
  }

  async function saveReferralFollowUp() {
    if (!selectedReferral || !followUpNotes.trim()) {
      setReferralError('Add a short note before saving the follow-up.');
      return;
    }
    setSavingReferralFollowUp(true);
    setReferralError(null);
    try {
      const saved = await recordApexCareReferralFollowUp(selectedReferral._id, {
        channel: followUpChannel,
        outcome: followUpOutcome,
        notes: followUpNotes.trim(),
      });
      setReferrals((current) => current?.map((item) => item._id === selectedReferral._id
        ? { ...item, followUpHistory: [...(item.followUpHistory || []), saved] }
        : item) || []);
      setSelectedReferral((current) => current && current._id === selectedReferral._id
        ? { ...current, followUpHistory: [...(current.followUpHistory || []), saved] }
        : current);
      setFollowUpNotes('');
      setReferralFollowUpMessage('Follow-up saved to the referral audit history.');
    } catch (e) {
      setReferralError(e instanceof Error ? e.message : 'Unable to save the referral follow-up.');
    } finally {
      setSavingReferralFollowUp(false);
    }
  }

  async function contact(id: string, status: 'NO_ANSWER') {
    setBusy(id);
    setError(null);
    try {
      const updated = await updateCoordinatorCall(id, status);
      // Do not remove CONTACTED patients: their general-history task is independent.
      setItems((current) => current?.map((item) => item._id === id ? { ...item, ...updated } : item) || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update contact status.');
    } finally {
      setBusy(null);
    }
  }

  async function openReport(caseId: string) {
    setOpinionBusy(`file:${caseId}`); setOpinionError(null);
    try { const blob = await fetchApexCareExpertOpinionFile(caseId); const url = URL.createObjectURL(blob); window.open(url, '_blank', 'noopener,noreferrer'); window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
    catch (e) { setOpinionError(e instanceof Error ? e.message : 'Unable to open report.'); }
    finally { setOpinionBusy(null); }
  }

  async function returnVerdict(item: ApexCareExpertOpinion) {
    const verdict = verdicts[item._id]?.trim();
    if (!verdict) { setOpinionError('Record the team verdict before returning the case.'); return; }
    setOpinionBusy(item._id); setOpinionError(null);
    try {
      const updated = await submitApexCareExpertOpinion(item._id, { verdict, recommendations: (recommendations[item._id] || '').split('\n').map((line) => line.trim()).filter(Boolean) });
      setExpertOpinions((current) => current?.filter((row) => row._id !== item._id) || []);
      setVerdicts((current) => ({ ...current, [item._id]: '' }));
      setRecommendations((current) => ({ ...current, [item._id]: '' }));
    } catch (e) { setOpinionError(e instanceof Error ? e.message : 'Unable to return the opinion.'); }
    finally { setOpinionBusy(null); }
  }

  const returnedItems = (items || []).filter((item) => item.returnedCarePlanDraft);
  const historyPending = (items || []).filter((item) => !item.returnedCarePlanDraft && ['NOT_STARTED', 'IN_PROGRESS'].includes(item.generalHistoryStatus || 'NOT_STARTED')).length;

  return (
    <ApexShell title={clinicId ? 'Clinic work queue' : 'Enrollment & requests'} subtitle={clinicId ? 'Work items from this partner clinic. Return to Clinics to switch clinic or view all clinics.' : 'Global enrollment, returned care-plan and clinician lab-opinion workflows across all partner clinics.'}>
      {clinicId && <div className="apex-nutrition-context"><Link href="/apex/clinics">← All clinics</Link><span>Clinic-filtered worklist</span></div>}
      <section id="incoming-referrals" className="card glass page-enter apex-history-queue-panel">
        <div className="section-head apex-history-queue-head"><div><div className="eyebrow">Clinic intake pipeline</div><h2>New-patient referral monitor</h2><span className="muted">Clinic clinician diagnosis creates this referral. Clinic staff complete enrollment; this panel provides central visibility and escalation status.</span></div><button type="button" className="secondary icon-button" onClick={() => void loadReferrals()} aria-label="Refresh clinic referrals"><RefreshCw size={15}/></button></div>
        {referralError&&<div className="alert alert-error" role="alert">{referralError}</div>}
        {referrals===null&&!referralError&&<div className="empty-state compact"><span className="loading-orb"/><b>Loading clinic referrals…</b></div>}
        {referrals?.map((item)=><article className="apex-history-queue-row" key={item._id}>
          <div className="apex-history-queue-main"><div className="apex-history-queue-icon"><ClipboardList size={17}/></div><div className="apex-history-queue-copy">
            <b>{item.patient ? `${item.patient.name.first} ${item.patient.name.last||''}`.trim() : `Patient · ${item.patientId.slice(-6).toUpperCase()}`}</b>
            <span>{item.clinic?.name||'Partner clinic'} · {item.patient?.medicalRecordNumber||'MRN not recorded'} · {item.condition||'Chronic-care referral'}</span>
            <small>Referred {item.referredAt?new Date(item.referredAt).toLocaleString():'date not recorded'} · {item.patient?.phone||'Patient phone not recorded'}</small>
            {!!item.followUpHistory?.length && <small>{item.followUpHistory.length} coordinator follow-up{item.followUpHistory.length===1?'':'s'} recorded · latest {new Date(item.followUpHistory[item.followUpHistory.length-1].createdAt || '').toLocaleString()}</small>}
          </div></div>
          <div className="apex-history-queue-actions"><span className={`badge ${item.staffEscalatedAt?'danger':'blue'}`}>{item.staffEscalatedAt?'ESCALATED':item.status||'PENDING_STAFF'}</span>
            <small>Staff deadline: {item.staffEscalationDueAt?new Date(item.staffEscalationDueAt).toLocaleString():'Not recorded'}</small>
            <button type="button" className="primary compact-action" onClick={()=>openReferral(item)}>{item.staffEscalatedAt ? 'Contact clinic' : 'View referral'} <ArrowUpRight size={13}/></button>
          </div>
        </article>)}
        {referrals?.length===0&&<div className="empty-state compact"><CheckCircle2 size={20}/><b>No new clinic referrals</b><span>New diagnosis referrals awaiting clinic enrollment will appear here.</span></div>}
      </section>

      {selectedReferral && <div className="apex-referral-dialog-backdrop" role="presentation">
        <section className="card glass apex-referral-dialog" role="dialog" aria-modal="true" aria-labelledby="apex-referral-dialog-title">
          <header className="apex-referral-dialog-header">
            <div><div className="eyebrow">Clinic referral details</div><h2 id="apex-referral-dialog-title">{selectedReferral.patient ? `${selectedReferral.patient.name.first} ${selectedReferral.patient.name.last || ''}`.trim() : 'Patient referral'}</h2><span className="muted">{selectedReferral.clinic?.name || 'Partner clinic'} · {selectedReferral.condition || 'Chronic-care referral'}</span></div>
            <button type="button" className="secondary icon-button" onClick={()=>setSelectedReferral(null)} aria-label="Close referral details"><X size={17}/></button>
          </header>
          <div className="apex-referral-summary-grid">
            <div><small>Referral status</small><b>{selectedReferral.staffEscalatedAt ? 'Escalated' : selectedReferral.status || 'Pending staff'}</b></div>
            <div><small>Referred on</small><b>{selectedReferral.referredAt ? new Date(selectedReferral.referredAt).toLocaleString() : 'Not recorded'}</b></div>
            <div><small>Staff deadline</small><b>{selectedReferral.staffEscalationDueAt ? new Date(selectedReferral.staffEscalationDueAt).toLocaleString() : 'Not recorded'}</b></div>
            <div><small>Escalated on</small><b>{selectedReferral.staffEscalatedAt ? new Date(selectedReferral.staffEscalatedAt).toLocaleString() : 'Not escalated'}</b></div>
            <div><small>Patient MRN</small><b>{selectedReferral.patient?.medicalRecordNumber || 'Not recorded'}</b></div>
            <div><small>Patient phone</small><b>{selectedReferral.patient?.phone || 'Not recorded'}</b></div>
          </div>
          <section className="apex-referral-contact-block">
            <div><h3>Clinic contact</h3><p className="muted">Contact details come from the referring clinician or clinic admin account.</p></div>
            {selectedReferral.clinicContacts?.referringClinician && <div className="apex-referral-contact-line"><span><b>{selectedReferral.clinicContacts.referringClinician.name}</b><small>Referring clinician</small></span><a href={`mailto:${selectedReferral.clinicContacts.referringClinician.email}?subject=${encodeURIComponent(`ApexCare referral follow-up · ${selectedReferral.patient?.name.first || 'Patient'}`)}`}><Mail size={14}/> Email clinician</a></div>}
            {selectedReferral.clinicContacts?.clinicAdmin && <div className="apex-referral-contact-line"><span><b>{selectedReferral.clinicContacts.clinicAdmin.name}</b><small>Clinic administrator</small></span><a href={`mailto:${selectedReferral.clinicContacts.clinicAdmin.email}?subject=${encodeURIComponent(`ApexCare referral follow-up · ${selectedReferral.patient?.name.first || 'Patient'}`)}`}><Mail size={14}/> Email admin</a></div>}
            {!selectedReferral.clinicContacts?.referringClinician && !selectedReferral.clinicContacts?.clinicAdmin && <p className="apex-referral-no-contact">No active clinic email contact is linked to this referral. You can still record a phone or WhatsApp follow-up completed outside the system.</p>}
          </section>
          <section className="apex-referral-followup-form">
            <div><h3>Record clinic follow-up</h3><p className="muted">Save the actual contact attempt. This creates an audit entry; it does not change the clinic’s enrollment status.</p></div>
            {referralError && <div className="alert alert-error" role="alert">{referralError}</div>}
            {referralFollowUpMessage && <div className="apex-history-success" role="status"><CheckCircle2 size={16}/>{referralFollowUpMessage}</div>}
            <div className="apex-referral-fields">
              <label><span>Contact method</span><select value={followUpChannel} onChange={(event)=>setFollowUpChannel(event.target.value as ApexCareReferralFollowUp['channel'])} disabled={savingReferralFollowUp}><option value="PHONE">Phone call</option><option value="EMAIL">Email</option><option value="WHATSAPP">WhatsApp</option><option value="OTHER">Other</option></select></label>
              <label><span>Outcome</span><select value={followUpOutcome} onChange={(event)=>setFollowUpOutcome(event.target.value as ApexCareReferralFollowUp['outcome'])} disabled={savingReferralFollowUp}><option value="CONTACTED">Reached clinic contact</option><option value="NO_RESPONSE">No response</option><option value="LEFT_MESSAGE">Left a message</option><option value="OTHER">Other outcome</option></select></label>
            </div>
            <label className="apex-referral-notes-field"><span>Follow-up note <em>Required</em></span><textarea rows={3} maxLength={1500} value={followUpNotes} onChange={(event)=>setFollowUpNotes(event.target.value)} placeholder="Who did you contact? What did they confirm, or what action is pending?" disabled={savingReferralFollowUp}/></label>
            <div className="apex-referral-form-actions"><span>{followUpNotes.length}/1500 characters</span><button type="button" className="primary" onClick={()=>void saveReferralFollowUp()} disabled={savingReferralFollowUp || !followUpNotes.trim()}>{savingReferralFollowUp ? 'Saving…' : 'Save follow-up'}</button></div>
          </section>
          <section className="apex-referral-history">
            <div className="apex-referral-history-title"><History size={16}/><h3>Follow-up history</h3><span>{selectedReferral.followUpHistory?.length || 0}</span></div>
            {selectedReferral.followUpHistory?.length ? [...selectedReferral.followUpHistory].sort((a,b)=>new Date(b.createdAt || 0).getTime()-new Date(a.createdAt || 0).getTime()).map((event)=><article className="apex-referral-history-event" key={event._id}><div><b>{event.outcome.replaceAll('_',' ')}</b><span>{event.channel} · {event.createdByName}</span><small>{event.createdAt ? new Date(event.createdAt).toLocaleString() : 'Time not recorded'}</small></div><p>{event.notes}</p></article>) : <div className="empty-state compact"><MessageSquare size={18}/><b>No follow-up recorded</b><span>Contact attempts and updates will appear here.</span></div>}
          </section>
        </section>
      </div>}

      <section id="expert-opinions" className="card glass page-enter apex-history-queue-panel apex-expert-opinions">
        <div className="section-head apex-history-queue-head"><div><div className="eyebrow">Clinical team handoff</div><h2>Lab expert opinions</h2><span className="muted">Review only reports explicitly referred by the assigned clinic clinician. Your verdict returns to that clinician for approval.</span></div><button type="button" className="secondary icon-button" onClick={() => void loadOpinions()} aria-label="Refresh expert opinions"><RefreshCw size={15} /></button></div>
        {opinionError && <div className="alert alert-error" role="alert">{opinionError}</div>}
        {expertOpinions === null && <div className="empty-state"><span className="loading-orb" /><b>Loading lab opinions…</b></div>}
        {expertOpinions?.map((item) => <article className="apex-expert-opinion-card" key={item._id}>
          <header><div><b>{item.patient ? `${item.patient.name.first || ''} ${item.patient.name.last || ''}`.trim() : 'Patient'}</b><span>{item.patient?.medicalRecordNumber || 'No MRN'} · {item.clinic?.name || 'Partner clinic'} · {item.document?.fileName || 'Lab report'}</span><small>Requested {new Date(item.requestedAt).toLocaleString()}</small></div><button type="button" className="secondary compact-action" disabled={opinionBusy === `file:${item._id}`} onClick={() => void openReport(item._id)}><FileText size={14} /> {opinionBusy === `file:${item._id}` ? 'Opening…' : 'View lab report'}</button></header>
          {!!item.results?.length && <div className="apex-expert-opinion-results">{item.results.map((result) => <div key={result._id}><span>{result.testName}</span><b className={result.abnormalFlag === 'HIGH' || result.abnormalFlag === 'LOW' ? 'abnormal' : ''}>{result.valueText} {result.unit || ''}</b><small>{result.abnormalFlag === 'HIGH' ? 'High' : result.abnormalFlag === 'LOW' ? 'Low' : result.abnormalFlag === 'NORMAL' ? 'In range' : 'Unverified'}{result.referenceRangeText ? ` · Range ${result.referenceRangeText}` : ''}</small></div>)}</div>}
          {item.interpretation && <p className="apex-expert-opinion-summary">Clinician-approved lab summary: {item.interpretation.clinicianApprovedSummary || item.interpretation.clinicianSummary}</p>}
          <label>Team verdict<textarea rows={3} maxLength={3000} value={verdicts[item._id] || ''} onChange={(event) => setVerdicts((current) => ({ ...current, [item._id]: event.target.value }))} placeholder="Summarize the review and relevant context." /></label>
          <label>Recommendations, one per line<textarea rows={3} maxLength={3000} value={recommendations[item._id] || ''} onChange={(event) => setRecommendations((current) => ({ ...current, [item._id]: event.target.value }))} placeholder="Add only recommendations for the clinic clinician to consider." /></label>
          <div className="toolbar"><button className="primary" type="button" disabled={opinionBusy === item._id || !verdicts[item._id]?.trim()} onClick={() => void returnVerdict(item)}>{opinionBusy === item._id ? 'Returning…' : 'Return to clinic clinician'}</button></div>
        </article>)}
        {expertOpinions?.length === 0 && <div className="empty-state"><CheckCircle2 size={20} /><b>No lab opinions waiting</b><span>Clinic referrals will appear here with the specific report and extracted findings.</span></div>}
      </section>
      <section className="grid g3 section apex-history-queue-stats" aria-label="Coordinator workload">
        <div className="card glass stat"><PhoneCall size={18} /><small>Patients in queue</small><strong>{items?.length ?? '…'}</strong></div>
        <div className="card glass stat"><ClipboardList size={18} /><small>History to complete</small><strong>{items ? historyPending : '…'}</strong></div>
        <div className="card glass stat"><Clock3 size={18} /><small>Rejected plans to revise</small><strong>{items ? returnedItems.length : '…'}</strong></div>
      </section>

      <section className="card glass page-enter apex-history-queue-panel">
        <div className="section-head apex-history-queue-head"><div><div className="eyebrow">Returned by clinician</div><h2>Care plans needing coordinator revision</h2><span className="muted">Review the rejected draft and feedback, edit the plan, then send it for AI regeneration and clinician review.</span></div></div>
        {returnedItems.map((item) => {
          const draft = item.returnedCarePlanDraft!;
          return <article className="apex-history-queue-row" key={`returned-${item._id}`}>
            <div className="apex-history-queue-main"><div className="apex-history-queue-icon"><ClipboardList size={17} /></div><div className="apex-history-queue-copy">
              <b>{item.patient ? `${item.patient.name.first} ${item.patient.name.last || ''}`.trim() : 'Patient'}</b>
              <span>{item.clinic?.name || 'Partner clinic'} · Rejected plan · {draft.plan?.summary || 'Plan summary unavailable'}</span>
              <span><b>Clinician reason:</b> {draft.rejectionReason || 'No reason recorded.'}</span>
            </div></div>
            {['QUEUED', 'PROCESSING'].includes(item.carePlanGenerationStatus || '')
              ? <span className="badge blue">AI regeneration in progress</span>
              : <Link className="primary compact-action" href={`/apex/queue/${item._id}/care-plan/${draft._id}`}>Revise rejected plan <ArrowUpRight size={13} /></Link>}
          </article>;
        })}
        {items && returnedItems.length === 0 && <div className="empty-state"><CheckCircle2 size={22} /><b>No rejected care plans</b><span>Plans returned by clinicians will appear here with the draft and feedback.</span></div>}
      </section>

      <section className="card glass page-enter apex-history-queue-panel">
        <div className="section-head apex-history-queue-head">
          <div><div className="eyebrow">Today’s work</div><h2>{items?.length ?? '…'} active patient handoffs</h2><span className="muted">Recording the general history automatically marks the coordinator contact complete.</span></div>
          <button type="button" className="secondary icon-button" onClick={() => void load(true)} disabled={refreshing} aria-label="Refresh coordinator queue"><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} /></button>
        </div>

        {error && <div className="alert alert-error" role="alert">{error}<button type="button" className="secondary" onClick={() => void load(true)}>Retry</button></div>}
        {items === null && !error && <div className="empty-state"><span className="loading-orb" /><b>Loading patient handoffs…</b></div>}

        {items?.filter((item) => !item.returnedCarePlanDraft).map((item) => {
          const historyStatus = item.generalHistoryStatus || 'NOT_STARTED';
          const historyLocked = historyStatus === 'RECORDED';
          return (
            <article className="apex-history-queue-row" key={item._id}>
              <div className="apex-history-queue-main">
                <div className="apex-history-queue-icon"><PhoneCall size={17} /></div>
                <div className="apex-history-queue-copy">
                  <b>{item.patient ? `${item.patient.name.first} ${item.patient.name.last || ''}`.trim() : 'Patient'}</b>
                  <span>MRN: {item.patient?.medicalRecordNumber || 'Not recorded'} · {item.patient?.phone || 'Phone not recorded'} · {item.clinic?.name || 'Partner clinic'} · {patientCommunicationPreferenceSummary(item.patient?.communicationPreferences)}</span>
                  <span>Call: {String(item.coordinatorCallStatus || 'PENDING').replaceAll('_', ' ')}</span>
                  <span>Medical history collection: {historyLabel(historyStatus)}</span>
                  {historyLocked && item.carePlanGenerationStatus && item.carePlanGenerationStatus !== 'NOT_STARTED' && <span>Care-plan draft: {item.carePlanGenerationStatus.replaceAll('_', ' ')}</span>}
                  {item.carePlanGenerationStatus === 'FAILED' && item.carePlanGenerationError && <small className="muted">Draft generation failed: {item.carePlanGenerationError}</small>}
                  <small>Due: {item.coordinatorCallDueAt ? new Date(item.coordinatorCallDueAt).toLocaleString() : 'Today'}</small>
                </div>
              </div>
              <div className="apex-history-queue-actions">
                <div className="apex-history-contact-actions">
                  <button type="button" className="secondary compact-action" disabled={busy === item._id || historyLocked} onClick={() => void contact(item._id, 'NO_ANSWER')}>No answer</button>
                </div>
                {historyLocked ? (
                  <span className="badge success">{historyAction(historyStatus)}</span>
                ) : (
                  <Link className="primary compact-action" href={`/apex/queue/${item._id}/history`}>
                    {historyAction(historyStatus)} <ArrowUpRight size={13} />
                  </Link>
                )}
              </div>
            </article>
          );
        })}

        {items?.filter((item) => !item.returnedCarePlanDraft).length === 0 && <div className="empty-state"><CheckCircle2 size={24} /><b>Coordinator queue is clear</b><span>Patients will return to this queue when a new handoff or incomplete history needs action.</span></div>}
      </section>
    </ApexShell>
  );
}
