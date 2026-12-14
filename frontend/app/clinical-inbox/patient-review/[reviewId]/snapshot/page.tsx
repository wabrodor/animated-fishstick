'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Activity, ArrowLeft, ArrowRight, CheckCircle2, ClipboardList, Droplets, FileText, FlaskConical, HeartPulse, Lightbulb, RefreshCw, ShieldCheck, Stethoscope, Weight } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { carePlanExecution, clinicianPatientReviewIntakes, labDocuments, medications, patientReviewSnapshot, plans, requestPatientReviewSnapshot } from '@/lib/api';
import type { CarePlan, CarePlanExecution, LabDocument, Medication } from '@/types/api';

type Intakes = Awaited<ReturnType<typeof clinicianPatientReviewIntakes>>;
type Snapshot = Awaited<ReturnType<typeof patientReviewSnapshot>>;

function bullets(text?: string) {
  return (text || '').split(/\n+|(?<=[.!?])\s+/).map((line) => line.replace(/^[-•\s]+/, '').trim()).filter(Boolean).slice(0, 8);
}

export default function PatientReviewSnapshotPage() {
  const params = useParams<{ reviewId: string }>();
  const reviewId = decodeURIComponent(params.reviewId);
  const [intake, setIntake] = useState<Intakes[number] | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(null);
  const [priorLabs, setPriorLabs] = useState<LabDocument[]>([]);
  const [currentMedications, setCurrentMedications] = useState<Medication[]>([]);
  const [activeCarePlan, setActiveCarePlan] = useState<CarePlan | null>(null);
  const [carePlanTasks, setCarePlanTasks] = useState<Array<Record<string, any>>>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [items, result] = await Promise.all([clinicianPatientReviewIntakes(), patientReviewSnapshot(reviewId)]);
      const activeIntake = items.find((item) => item._id === reviewId) ?? null;
      setIntake(activeIntake);
      setSnapshot(result);
      if (activeIntake) {
        const [labs, medicines, planList] = await Promise.allSettled([labDocuments(activeIntake.patientId), medications(activeIntake.patientId), plans(activeIntake.patientId)]);
        setPriorLabs(labs.status === 'fulfilled' ? labs.value.slice(0, 5) : []);
        setCurrentMedications(medicines.status === 'fulfilled' ? medicines.value.filter((item) => item.status === 'ACTIVE').slice(0, 8) : []);
        const activePlan = planList.status === 'fulfilled' ? planList.value.find((item) => item.status === 'ACTIVE' && item.condition === 'HYPERTENSION') ?? null : null;
        setActiveCarePlan(activePlan);
        if (activePlan) {
          try { const execution: CarePlanExecution = await carePlanExecution(activeIntake.patientId, activePlan._id); setCarePlanTasks(execution.tasks ?? []); }
          catch { setCarePlanTasks([]); }
        } else setCarePlanTasks([]);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load the patient snapshot.'); }
    finally { setLoading(false); }
  }, [reviewId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (snapshot?.status !== 'GENERATING') return;
    let active = true;
    const poll = async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 1500));
      if (!active) return;
      try {
        const result = await patientReviewSnapshot(reviewId);
        if (!active) return;
        setSnapshot(result);
        if (result?.status === 'GENERATING') void poll();
      } catch { if (active) void poll(); }
    };
    void poll();
    return () => { active = false; };
  }, [snapshot?.status, reviewId]);

  async function generate() {
    setGenerating(true); setError(null);
    try {
      await requestPatientReviewSnapshot(reviewId);
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const result = await patientReviewSnapshot(reviewId);
        setSnapshot(result);
        if (result?.status === 'COMPLETED' || result?.status === 'FAILED') return;
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
      setSnapshot({ status: 'GENERATING' });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to generate the patient snapshot.'); }
    finally { setGenerating(false); }
  }

  const clinicianBullets = bullets(snapshot?.clinicianSummary);
  const patientBullets = bullets(snapshot?.patientSummary);
  const bp = intake?.vitals?.bloodPressure;

  return <Gate><RoleGate allowed={['CLINICIAN']}><Shell title="Patient snapshot" subtitle="Step 1 · Review the intake and the patient’s recent chart information.">
    <div className="snapshot-back-row"><Link className="secondary" href="/dashboard"><ArrowLeft size={16}/> Back to appointments</Link><button className="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Refresh</button></div>
    {error && <div className="card glass alert-error" role="alert"><b>Snapshot needs attention</b><p>{error}</p></div>}
    {loading ? <div className="card glass snapshot-loading"><span className="loading-orb"/><b>Loading review snapshot…</b></div> : !intake ? <div className="card glass empty-state"><ClipboardList size={24}/><b>Review intake not found</b><span>It may have been completed or assigned to another clinician.</span></div> : <>
      <section className="snapshot-hero card glass patient-snapshot-workflow">
        <div className="snapshot-hero-copy"><div className="eyebrow"><HeartPulse size={14}/> Clinician review · {intake.patient.condition || 'Follow-up'}</div><h1>{intake.patient.name}</h1><p>{intake.patient.medicalRecordNumber || 'No medical record number'} <span>·</span> Intake received {new Date(intake.handedOffAt).toLocaleString()}</p><div className={`snapshot-status ${snapshot?.status === 'COMPLETED' ? 'ready' : snapshot?.status === 'FAILED' ? 'failed' : ''}`}>{snapshot?.status === 'COMPLETED' ? <><CheckCircle2 size={15}/> Snapshot ready</> : snapshot?.status === 'FAILED' ? <><Activity size={15}/> AI snapshot unavailable</> : <><ShieldCheck size={15}/> Minimized, de-identified facts</>}</div></div>
        <svg className="snapshot-hero-art" viewBox="0 0 250 150" role="img" aria-label="Decorative clinical waveform illustration"><defs><linearGradient id="snapshotGlow" x1="0" x2="1"><stop stopColor="#80b7ff"/><stop offset="1" stopColor="#8ce3d2"/></linearGradient></defs><circle cx="174" cy="74" r="62" fill="#e8f4ff"/><circle cx="174" cy="74" r="44" fill="#f7fbff"/><path d="M23 83h48l13-23 16 48 18-69 17 44h20l11-17 12 17h48" fill="none" stroke="url(#snapshotGlow)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round"/><circle cx="174" cy="74" r="6" fill="#397de0"/></svg>
      </section>

      <section className="snapshot-vitals-grid" aria-label="Intake measurements">
        <article className="snapshot-vital-card bp"><div className="snapshot-vital-icon"><HeartPulse size={19}/></div><div><span>Blood pressure</span><b>{bp ? `${bp.systolic}/${bp.diastolic}` : 'Not recorded'}{bp && <small> mmHg</small>}</b><small>Coordinator intake</small></div><Activity size={39} className="snapshot-vital-art"/></article>
        <article className="snapshot-vital-card weight"><div className="snapshot-vital-icon"><Weight size={19}/></div><div><span>Weight</span><b>{intake.vitals?.weightKg ? `${intake.vitals.weightKg}` : 'Not recorded'}{intake.vitals?.weightKg && <small> kg</small>}</b><small>Coordinator intake</small></div></article>
        <article className="snapshot-vital-card glucose"><div className="snapshot-vital-icon"><Droplets size={19}/></div><div><span>Blood glucose</span><b>{intake.vitals?.bloodSugar ? `${intake.vitals.bloodSugar.value}` : 'Not recorded'}{intake.vitals?.bloodSugar && <small> {intake.vitals.bloodSugar.unit}</small>}</b><small>Coordinator intake</small></div></article>
      </section>

      {snapshot?.status !== 'COMPLETED' && <section className="card glass snapshot-generation"><div className="snapshot-generation-icon"><Activity size={20}/></div><div><h2>{snapshot?.status === 'FAILED' ? 'Snapshot could not be generated' : snapshot?.status === 'GENERATING' ? 'Preparing the clinical snapshot' : 'Prepare the clinical snapshot'}</h2><p>{snapshot?.lastError || (snapshot?.status === 'GENERATING' ? 'The minimized chart summary is being prepared in the background.' : 'Generate a concise interpretation from the review answers, vitals, active medications and recent lab results.')}</p></div>{snapshot?.status !== 'GENERATING' && <button className="primary" onClick={() => void generate()} disabled={generating}>{generating ? <><RefreshCw size={15} className="spin"/> Preparing…</> : <><Activity size={15}/> {snapshot?.status === 'FAILED' ? 'Retry snapshot' : 'Generate snapshot'}</>}</button>}</section>}

      {snapshot?.status === 'COMPLETED' && <>
        <section className="snapshot-insight-grid">
          <article className="card glass snapshot-insight-card clinician"><div className="snapshot-section-title"><div className="snapshot-section-icon"><Stethoscope size={18}/></div><div><div className="eyebrow">AI-assisted clinical view</div><h2>Key points</h2></div></div>{clinicianBullets.length ? <ul>{clinicianBullets.map((item, index) => <li key={`${index}-${item}`}><span>{index + 1}</span>{item}</li>)}</ul> : <p>No clinician summary was returned.</p>}<small>Confirm each point against the chart. AI does not diagnose or prescribe.</small></article>
          <article className="card glass snapshot-insight-card patient"><div className="snapshot-section-title"><div className="snapshot-section-icon"><HeartPulse size={18}/></div><div><div className="eyebrow">Plain-language view</div><h2>Patient summary</h2></div></div>{patientBullets.length ? <ul>{patientBullets.map((item, index) => <li key={`${index}-${item}`}><CheckCircle2 size={16}/>{item}</li>)}</ul> : <p>No patient summary was returned.</p>}</article>
        </section>
        <section className="card glass snapshot-actions"><div className="snapshot-section-title"><div className="snapshot-section-icon"><Lightbulb size={18}/></div><div><div className="eyebrow">Consider during consultation</div><h2>Suggested follow-up</h2></div></div>{snapshot.suggestedActions?.length ? <ul>{snapshot.suggestedActions.map((item, index) => <li key={`${index}-${item}`}><span>{String(index + 1).padStart(2, '0')}</span>{item}</li>)}</ul> : <p>No follow-up suggestions were generated.</p>}</section>
      </>}

      <section className="snapshot-lower-grid">
        <article className="card glass snapshot-context"><div className="snapshot-section-title"><div className="snapshot-section-icon"><ClipboardList size={18}/></div><div><div className="eyebrow">Coordinator intake</div><h2>Patient responses</h2></div></div><ul>{intake.answers.map((answer) => <li key={answer.questionId}><b>{answer.question}</b><span>{answer.answer || 'Not recorded'}</span></li>)}</ul></article>
        <article className="card glass snapshot-context"><div className="snapshot-section-title"><div className="snapshot-section-icon"><HeartPulse size={18}/></div><div><div className="eyebrow">Current care</div><h2>Active hypertension plan</h2></div></div>{activeCarePlan ? <><p><b>Plan version {activeCarePlan.version}</b>{activeCarePlan.startDate ? ` · Started ${new Date(activeCarePlan.startDate).toLocaleDateString()}` : ''}</p>{activeCarePlan.summary && <p>{activeCarePlan.summary}</p>}<b>Goals</b>{activeCarePlan.goals.length ? <ul>{activeCarePlan.goals.slice(0, 6).map((goal, index) => <li key={`${index}-${goal.title}`}><b>{goal.title}</b><span>{[goal.target, goal.unit].filter(Boolean).join(' ') || 'No target recorded'}</span></li>)}</ul> : <p className="muted">No goals recorded.</p>}<b>Scheduled tasks</b>{carePlanTasks.length ? <ul className="snapshot-record-list">{carePlanTasks.slice(0, 8).map((task, index) => <li key={String(task._id ?? index)}><ClipboardList size={15}/><span><b>{String(task.title ?? task.type ?? 'Care task')}</b><small>{String(task.status ?? 'Planned').replaceAll('_', ' ')}{task.dueAt ? ` · due ${new Date(String(task.dueAt)).toLocaleDateString()}` : ''}</small></span></li>)}</ul> : <p className="muted">No scheduled tasks are available.</p>}<Link className="secondary" href={`/patients/${intake.patientId}?section=care-plans`}>Open care plan in Patient 360 <ArrowRight size={14}/></Link></> : <p className="muted">No active hypertension care plan was found.</p>}</article>
        <article className="card glass snapshot-context"><div className="snapshot-section-title"><div className="snapshot-section-icon"><FlaskConical size={18}/></div><div><div className="eyebrow">Recent clinical record</div><h2>Prior lab reports</h2></div></div>{priorLabs.length ? <ul className="snapshot-record-list">{priorLabs.map((lab) => <li key={lab._id}><FileText size={15}/><span><b>{lab.fileName}</b><small>{lab.processingStage?.replaceAll('_', ' ') || lab.status || 'Uploaded'}{lab.uploadedAt ? ` · ${new Date(lab.uploadedAt).toLocaleDateString()}` : ''}</small></span></li>)}</ul> : <p className="muted">No previous lab reports were found.</p>}<Link className="secondary" href={`/patients/${intake.patientId}?section=labs`}>Open lab reports in Patient 360 <ArrowRight size={14}/></Link></article>
        <article className="card glass snapshot-context"><div className="snapshot-section-title"><div className="snapshot-section-icon"><HeartPulse size={18}/></div><div><div className="eyebrow">Current treatment</div><h2>Active medication</h2></div></div>{currentMedications.length ? <ul className="snapshot-record-list">{currentMedications.map((medicine) => <li key={medicine._id}><span className="snapshot-medication-mark"/><span><b>{medicine.name}{medicine.strength ? ` · ${medicine.strength}` : ''}</b><small>{[medicine.dose, medicine.route, medicine.frequency].filter(Boolean).join(' · ') || 'No directions recorded'}</small></span></li>)}</ul> : <p className="muted">No active medications were found.</p>}<Link className="secondary" href={`/patients/${intake.patientId}?section=medications`}>Open medication history in Patient 360 <ArrowRight size={14}/></Link></article>
      </section>
      <section className="snapshot-continue-row"><div><span className="snapshot-step-marker">01</span><div><b>Snapshot reviewed</b><small>Continue to choose a clinical review path.</small></div></div><Link className="primary" href={`/clinical-inbox/patient-review/${encodeURIComponent(intake._id)}/assessment`}>Continue to assessment <ArrowRight size={16}/></Link></section>
    </>}
  </Shell></RoleGate></Gate>;
}
