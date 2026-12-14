'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CheckCircle2, ClipboardList, Clock3, FileText, PhoneCall, RefreshCw } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCareExpertOpinions, apexCoordinatorQueue, fetchApexCareExpertOpinionFile, submitApexCareExpertOpinion, updateCoordinatorCall } from '@/lib/api';
import type { ApexCareEnrollment, ApexCareExpertOpinion } from '@/types/api';

function historyLabel(status?: ApexCareEnrollment['generalHistoryStatus']) {
  switch (status) {
    case 'IN_PROGRESS': return 'History in progress';
    case 'RECORDED': return 'History recorded';
    case 'NOT_STARTED':
    default: return 'History not started';
  }
}

function historyAction(status?: ApexCareEnrollment['generalHistoryStatus']) {
  if (status === 'RECORDED') return 'View recorded history';
  return status === 'IN_PROGRESS' ? 'Continue history' : 'Start history';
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [expertOpinions, setExpertOpinions] = useState<ApexCareExpertOpinion[] | null>(null);
  const [opinionError, setOpinionError] = useState<string | null>(null);
  const [opinionBusy, setOpinionBusy] = useState<string | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, string>>({});
  const [recommendations, setRecommendations] = useState<Record<string, string>>({});

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    try {
      setItems(await apexCoordinatorQueue());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load coordinator queue.');
    } finally {
      setRefreshing(false);
    }
  }, []);

  const loadOpinions = useCallback(async () => {
    setOpinionError(null);
    try { setExpertOpinions(await apexCareExpertOpinions()); }
    catch (e) { setOpinionError(e instanceof Error ? e.message : 'Unable to load lab opinions.'); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadOpinions(); }, [loadOpinions]);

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
    <ApexShell title="Coordinator queue" subtitle="Contact the patient, then record the structured general history to start a clinician-review draft.">
      <section className="card glass page-enter apex-history-queue-panel apex-expert-opinions">
        <div className="section-head apex-history-queue-head"><div><div className="eyebrow">Clinical team handoff</div><h2>Lab expert opinions</h2><span className="muted">Review only reports explicitly referred by the assigned clinic clinician. Your verdict returns to that clinician for approval.</span></div><button type="button" className="secondary icon-button" onClick={() => void loadOpinions()} aria-label="Refresh expert opinions"><RefreshCw size={15} /></button></div>
        {opinionError && <div className="alert alert-error" role="alert">{opinionError}</div>}
        {expertOpinions === null && <div className="empty-state"><span className="loading-orb" /><b>Loading lab opinions…</b></div>}
        {expertOpinions?.map((item) => <article className="apex-expert-opinion-card" key={item._id}>
          <header><div><b>{item.patient ? `${item.patient.name.first || ''} ${item.patient.name.last || ''}`.trim() : 'Patient'}</b><span>{item.patient?.medicalRecordNumber || 'No MRN'} · {item.document?.fileName || 'Lab report'}</span><small>Requested {new Date(item.requestedAt).toLocaleString()}</small></div><button type="button" className="secondary compact-action" disabled={opinionBusy === `file:${item._id}`} onClick={() => void openReport(item._id)}><FileText size={14} /> {opinionBusy === `file:${item._id}` ? 'Opening…' : 'View lab report'}</button></header>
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
              <span>Rejected plan · {draft.plan?.summary || 'Plan summary unavailable'}</span>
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
                  <span>{item.patient?.phone || 'Phone not recorded'} · {String(item.patient?.preferredContactChannel || 'PHONE').replaceAll('_', ' ')}</span>
                  <span>Call: {String(item.coordinatorCallStatus || 'PENDING').replaceAll('_', ' ')}</span>
                  <span>General history: {historyLabel(historyStatus)}</span>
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
