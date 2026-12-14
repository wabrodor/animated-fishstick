'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Plus, Send, Trash2 } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCoordinatorQueue, reviseReturnedCarePlan } from '@/lib/api';
import type { ApexCareEnrollment, ApexCareReturnedPlan } from '@/types/api';

type Plan = ApexCareReturnedPlan['plan'];

export default function ReturnedCarePlanPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><RevisionContent /></ApexRoleGate></Gate>;
}

function RevisionContent() {
  const params = useParams<{ enrollmentId: string; draftId: string }>();
  const [enrollment, setEnrollment] = useState<ApexCareEnrollment | null>(null);
  const [draft, setDraft] = useState<ApexCareReturnedPlan | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [coordinatorNotes, setCoordinatorNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const items = await apexCoordinatorQueue();
      const item = items.find((value) => value._id === params.enrollmentId) || null;
      const returned = item?.returnedCarePlanDraft?._id === params.draftId ? item.returnedCarePlanDraft : null;
      setEnrollment(item); setDraft(returned); setPlan(returned ? structuredClone(returned.plan) : null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load the returned care plan.'); }
    finally { setLoading(false); }
  }, [params.draftId, params.enrollmentId]);

  useEffect(() => { void load(); }, [load]);

  function updateGoal(index: number, field: 'title' | 'target', value: string) {
    setPlan((current) => current ? { ...current, goals: current.goals.map((goal, i) => i === index ? { ...goal, [field]: value } : goal) } : current);
  }
  function updateTask(index: number, field: 'title' | 'dueDay', value: string) {
    setPlan((current) => current ? { ...current, tasks: current.tasks.map((task, i) => i === index ? { ...task, [field]: field === 'dueDay' ? Number(value) : value } : task) } : current);
  }
  function updateSafetyNotes(value: string) {
    setPlan((current) => current ? { ...current, safetyNotes: value.split('\n').map((line) => line.trim()).filter(Boolean) } : current);
  }

  async function submit() {
    if (!plan) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      await reviseReturnedCarePlan(params.enrollmentId, params.draftId, { ...plan, coordinatorNotes: coordinatorNotes.trim() });
      setMessage('Revision submitted. AI regeneration is queued; the new draft will return to the clinician review queue.');
      setDraft(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to submit the revision.'); }
    finally { setBusy(false); }
  }

  return <ApexShell title="Revise returned care plan" subtitle="Review the rejected plan and clinician feedback, then revise it for AI regeneration.">
    <Link href="/apex/queue" className="secondary compact-action"><ArrowLeft size={14} /> Coordinator queue</Link>
    {error && <div className="alert alert-error section" role="alert">{error}<button type="button" className="secondary" onClick={() => void load()}>Reload</button></div>}
    {message && <div className="apex-success-message section" role="status">{message}<Link href="/apex/queue">Return to coordinator queue</Link></div>}
    {loading ? <section className="card glass empty-state section"><span className="loading-orb" /><b>Loading rejected draft…</b></section> : message ? null : !draft || !plan ? <section className="card glass empty-state section"><b>Returned plan unavailable</b><span>It may already have been sent for regeneration or removed from the coordinator queue.</span></section> : <>
      <section className="card glass section">
        <div className="eyebrow">Patient · {enrollment?.patient ? `${enrollment.patient.name.first} ${enrollment.patient.name.last || ''}`.trim() : 'ApexCare enrollee'}</div>
        <h2>Clinician’s reason for rejection</h2>
        <p>{draft.rejectionReason || 'No reason was recorded.'}</p>
        {draft.rejectedAt && <small>Returned {new Date(draft.rejectedAt).toLocaleString()}</small>}
      </section>

      <section className="card glass section">
        <div className="section-head"><div><div className="eyebrow">Rejected draft · editable before regeneration</div><h2>Care-plan summary</h2></div></div>
        <label className="field"><span>Plan summary</span><textarea rows={4} maxLength={2000} value={plan.summary} onChange={(event) => setPlan({ ...plan, summary: event.target.value })} /></label>
        <div className="section-head"><h3>Care goals</h3><button type="button" className="secondary compact-action" onClick={() => setPlan({ ...plan, goals: [...plan.goals, { title: '', target: '' }] })}><Plus size={14} /> Add goal</button></div>
        {plan.goals.map((goal, index) => <div className="form-grid section" key={`goal-${index}`}>
          <label className="field"><span>Goal</span><input value={goal.title} onChange={(event) => updateGoal(index, 'title', event.target.value)} /></label>
          <label className="field"><span>Target</span><input value={goal.target || ''} onChange={(event) => updateGoal(index, 'target', event.target.value)} /></label>
          <button type="button" className="secondary compact-action" aria-label="Remove goal" onClick={() => setPlan({ ...plan, goals: plan.goals.filter((_, i) => i !== index) })}><Trash2 size={14} /> Remove</button>
        </div>)}
        <div className="section-head"><h3>90-day tasks</h3><button type="button" className="secondary compact-action" onClick={() => setPlan({ ...plan, tasks: [...plan.tasks, { type: 'FOLLOW_UP', title: '', dueDay: 30 }] })}><Plus size={14} /> Add task</button></div>
        {plan.tasks.map((task, index) => <div className="form-grid section" key={`task-${index}`}>
          <label className="field"><span>Task</span><input value={task.title} onChange={(event) => updateTask(index, 'title', event.target.value)} /></label>
          <label className="field"><span>Due day</span><input type="number" min={0} max={90} value={task.dueDay} onChange={(event) => updateTask(index, 'dueDay', event.target.value)} /></label>
          <button type="button" className="secondary compact-action" aria-label="Remove task" onClick={() => setPlan({ ...plan, tasks: plan.tasks.filter((_, i) => i !== index) })}><Trash2 size={14} /> Remove</button>
        </div>)}
        <label className="field section"><span>Safety notes · one per line</span><textarea rows={4} value={plan.safetyNotes.join('\n')} onChange={(event) => updateSafetyNotes(event.target.value)} /></label>
        <label className="field section"><span>Coordinator notes for AI regeneration <b aria-hidden="true">*</b></span><textarea rows={4} maxLength={2000} value={coordinatorNotes} onChange={(event) => setCoordinatorNotes(event.target.value)} placeholder="Explain how your revisions address the clinician’s feedback and what the AI should reconsider." /></label>
        <div className="apex-assessment-actions"><button type="button" className="primary" onClick={() => void submit()} disabled={busy || !coordinatorNotes.trim() || !plan.summary.trim() || plan.goals.some((goal) => !goal.title.trim()) || plan.tasks.some((task) => !task.title.trim())}><Send size={15} /> {busy ? 'Submitting…' : 'Send for AI regeneration'}</button></div>
      </section>
    </>}
  </ApexShell>;
}
