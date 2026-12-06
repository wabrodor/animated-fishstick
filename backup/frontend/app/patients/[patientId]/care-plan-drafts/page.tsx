'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Check, ClipboardList, Pencil, ShieldCheck, X } from 'lucide-react';
import { Gate, Shell } from '@/components/Shell';
import { approveDraft, drafts, patientById, rejectDraft, updateDraftPlan } from '@/lib/api';
import type { Patient } from '@/types/api';

type DraftPlan = {
  summary: string;
  goals: Array<{ title: string; target?: string; rationale?: string }>;
  tasks: Array<{ type: string; title: string; dueDay: number; rationale?: string }>;
  clinicalInterventionNeeded: boolean;
  confidence: number;
  safetyNotes: string[];
};
type CareDraft = Record<string, unknown> & { _id?: string; status?: string; source?: string; version?: number; plan?: DraftPlan; inputSnapshot?: { dataCompleteness?: { score?: number; missing?: string[] } } };

function Badge({ status }: { status?: string }) {
  return <span className="badge blue">{(status || 'UNKNOWN').replaceAll('_', ' ')}</span>;
}

export default function CarePlanDraftsPage() {
  const { patientId } = useParams<{ patientId: string }>();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [careDrafts, setCareDrafts] = useState<CareDraft[]>([]);
  const [draftEdits, setDraftEdits] = useState<Record<string, DraftPlan>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [messageIsError, setMessageIsError] = useState(false);
  const [isClinician, setIsClinician] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [patientRecord, draftRecords] = await Promise.all([patientById(patientId), drafts(patientId)]);
      setPatient(patientRecord);
      setCareDrafts(draftRecords as CareDraft[]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load care-plan drafts.');
      setMessageIsError(true);
    } finally { setLoading(false); }
  }, [patientId]);

  useEffect(() => {
    let clinician = false;
    try {
      const user = JSON.parse(localStorage.getItem('apexcare_user') || '{}') as { roles?: string[] };
      clinician = user.roles?.includes('CLINICIAN') === true;
      setIsClinician(clinician);
    } catch { setIsClinician(false); }
    if (clinician) void refresh();
    else setLoading(false);
  }, [refresh]);

  async function saveEdits(draftId: string) {
    const plan = draftEdits[draftId];
    if (!plan) return;
    setBusy(true); setMessage(''); setMessageIsError(false);
    try {
      const updated = await updateDraftPlan(patientId, draftId, plan as unknown as Record<string, unknown>);
      setCareDrafts((current) => current.map((draft) => String(draft._id) === draftId ? { ...draft, ...updated } : draft));
      setEditingId(null);
      setMessage('Draft edits saved. Review and approve when ready.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to save edits.'); setMessageIsError(true); }
    finally { setBusy(false); }
  }

  async function decide(draftId: string, decision: 'approve' | 'reject', reason?: string) {
    setBusy(true); setMessage(''); setMessageIsError(false);
    try {
      if (decision === 'approve') await approveDraft(patientId, draftId);
      else await rejectDraft(patientId, draftId, reason || '');
      setMessage(decision === 'approve' ? 'Care plan approved and activated.' : 'Draft rejected.');
      setRejectingId(null);
      setRejectionReason('');
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : `Unable to ${decision} draft.`); setMessageIsError(true); }
    finally { setBusy(false); }
  }

  function updatePlan(draftId: string, update: (plan: DraftPlan) => DraftPlan) {
    setDraftEdits((current) => {
      const source = current[draftId] || careDrafts.find((draft) => String(draft._id) === draftId)?.plan;
      return source ? { ...current, [draftId]: update(structuredClone(source)) } : current;
    });
  }

  return <Gate><Shell title="Care-plan draft review" subtitle="Review and edit patient-specific draft plans">
    <Link href={`/patients/${patientId}`} className="muted back-link"><ArrowLeft size={14} /> Patient 360</Link>
    {!isClinician ? <section className="card glass care-drafts-page-empty"><ShieldCheck size={24} /><b>Clinician access required</b><span>Care-plan draft review is available to the assigned clinical team.</span></section> : <>
      <section className="care-drafts-patient glass">
        <div className="care-drafts-patient-icon"><ClipboardList size={21} /></div>
        <div><div className="eyebrow">Patient care planning</div><h2>{patient ? `${patient.name.first} ${patient.name.last || ''}`.trim() : 'Loading patient…'}</h2><p>{patient?.medicalRecordNumber || 'No MRN'} · Review each generated draft before approving.</p></div>
        <Link href={`/patients/${patientId}`} className="secondary">Open Patient 360</Link>
      </section>
      {message && <div className={`inline-feedback page-enter ${messageIsError ? 'alert alert-error' : ''}`} role={messageIsError ? 'alert' : 'status'} aria-live="polite">{message}</div>}
      {loading ? <section className="card glass care-drafts-page-empty"><span className="loading-orb" /><b>Loading drafts…</b></section> : !careDrafts.length ? <section className="card glass care-drafts-page-empty"><div className="empty-icon"><ClipboardList size={20} /></div><b>No care plan available</b><span>A draft will appear here when one is ready for clinician review.</span></section> : <div className="care-drafts-list">{careDrafts.map((draft, index) => {
        const id = String(draft._id || index);
        const status = String(draft.status || 'UNKNOWN');
        const editing = editingId === id;
        const plan = editing ? (draftEdits[id] || draft.plan) : draft.plan;
        const editable = draftEdits[id] || draft.plan;
        return <article className="card glass care-draft-review-card" key={id}>
          <header className="care-draft-review-head"><div><div className="eyebrow">Generated care plan · 90 days</div><h2>Draft {draft.version ? `version ${draft.version}` : `#${index + 1}`}</h2><span>{String(draft.source || 'RULES')} source · clinician review required</span></div><Badge status={status} /></header>
          {draft.inputSnapshot && <div className="care-draft-completeness"><b>Source data completeness</b><span>{draft.inputSnapshot.dataCompleteness?.score ?? '—'}% complete</span><small>Missing data: {draft.inputSnapshot.dataCompleteness?.missing?.join(', ') || 'None recorded'}</small></div>}
          <section className="care-draft-detail"><h3>Plan summary</h3>{editing ? <textarea rows={4} value={plan?.summary || ''} onChange={(event) => updatePlan(id, (value) => ({ ...value, summary: event.target.value }))} /> : <p>{plan?.summary || 'Summary not provided.'}</p>}</section>
          <section className="care-draft-detail"><h3>Care goals</h3>{plan?.goals?.length ? <div className="care-draft-items">{plan.goals.map((goal, goalIndex) => <div className="care-draft-item" key={`${goal.title}-${goalIndex}`}>{editing ? <><input aria-label="Goal title" value={goal.title} onChange={(event) => updatePlan(id, (value) => ({ ...value, goals: value.goals.map((item, i) => i === goalIndex ? { ...item, title: event.target.value } : item) }))} /><input aria-label="Goal target" value={goal.target || ''} placeholder="Target / schedule" onChange={(event) => updatePlan(id, (value) => ({ ...value, goals: value.goals.map((item, i) => i === goalIndex ? { ...item, target: event.target.value } : item) }))} /></> : <><b>{goal.title}</b><span>{goal.target || 'Target to be confirmed'}</span>{goal.rationale && <small>{goal.rationale}</small>}</>}</div>)}</div> : <p className="muted">No goals listed.</p>}</section>
          <section className="care-draft-detail"><h3>90-day tasks</h3>{plan?.tasks?.length ? <div className="care-draft-items">{plan.tasks.map((task, taskIndex) => <div className="care-draft-item" key={`${task.title}-${taskIndex}`}>{editing ? <><input aria-label="Task title" value={task.title} onChange={(event) => updatePlan(id, (value) => ({ ...value, tasks: value.tasks.map((item, i) => i === taskIndex ? { ...item, title: event.target.value } : item) }))} /><label>Due day<input aria-label="Due day" type="number" min={0} max={90} value={task.dueDay} onChange={(event) => updatePlan(id, (value) => ({ ...value, tasks: value.tasks.map((item, i) => i === taskIndex ? { ...item, dueDay: Number(event.target.value) } : item) }))} /></label></> : <><b>Day {task.dueDay} · {task.title}</b><span>{task.type.replaceAll('_', ' ')}</span>{task.rationale && <small>{task.rationale}</small>}</>}</div>)}</div> : <p className="muted">No tasks listed.</p>}</section>
          <section className="care-draft-review-notes"><div><b>Clinical review flag</b><span>{plan?.clinicalInterventionNeeded ? 'Clinician attention requested' : 'No additional flag recorded'}</span></div><div><b>AI confidence</b><span>{Math.round((plan?.confidence || 0) * 100)}% · not a clinical certainty score</span></div><div><b>Safety and verification</b><span>{plan?.safetyNotes?.join(' · ') || 'No safety notes provided.'}</span></div></section>
          {['GENERATED', 'CLINICIAN_REVIEW'].includes(status) && <>
            {rejectingId === id && <div className="care-draft-rejection-form"><label htmlFor={`reject-reason-${id}`}>Reason for returning this draft to the ApexCare coordinator</label><textarea id={`reject-reason-${id}`} rows={3} minLength={3} maxLength={1000} required value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} placeholder="Explain what should be corrected or clarified in the coordinator’s intake." /><div className="care-draft-actions"><button type="button" className="secondary" disabled={busy} onClick={() => { setRejectingId(null); setRejectionReason(''); }}>Cancel</button><button type="button" className="primary" disabled={busy || rejectionReason.trim().length < 3} onClick={() => void decide(id, 'reject', rejectionReason.trim())}>{busy ? 'Sending…' : 'Send back for revision'}</button></div></div>}
            <footer className="care-draft-actions">{editing ? <><button type="button" className="primary" disabled={busy} onClick={() => void saveEdits(id)}><Check size={14} /> {busy ? 'Saving…' : 'Save edits'}</button><button type="button" className="secondary" disabled={busy} onClick={() => setEditingId(null)}><X size={14} /> Cancel</button></> : <button type="button" className="secondary" disabled={busy || !editable || rejectingId === id} onClick={() => { setDraftEdits((current) => ({ ...current, [id]: structuredClone(draft.plan!) })); setEditingId(id); }}><Pencil size={14} /> Edit draft</button>}{rejectingId !== id && <button type="button" className="secondary" disabled={busy || editing} onClick={() => { setRejectingId(id); setRejectionReason(''); }}><X size={14} /> Reject</button>}<button type="button" className="primary" disabled={busy || editing || rejectingId === id} onClick={() => void decide(id, 'approve')}><Check size={14} /> {busy ? 'Working…' : 'Approve & activate'}</button></footer>
          </>}
        </article>;
      })}</div>}
    </>}
  </Shell></Gate>;
}
