'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, CheckCircle2, ClipboardCheck, FlaskConical, HeartPulse, Lightbulb, RefreshCw, ShieldCheck, Stethoscope, Users } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { completeClinicianPatientReview, clinicianPatientReviewIntakes, medications, patientReviewSnapshot } from '@/lib/api';
import type { Medication } from '@/types/api';

const LABS = [['LIPID_PROFILE', 'Lipid profile'], ['HBA1C', 'HbA1c'], ['CBC', 'CBC'], ['CRP', 'CRP'], ['RFT', 'RFT'], ['LFT', 'LFT'], ['OTHER', 'Other test']] as const;
type DecisionPath = 'AI_MEDICATION_SUGGESTION' | 'APEXCARE_ESCALATION' | 'MY_ASSESSMENT';
type Intake = Awaited<ReturnType<typeof clinicianPatientReviewIntakes>>[number];
type Snapshot = Awaited<ReturnType<typeof patientReviewSnapshot>>;

export default function ClinicianReviewAssessmentPage() {
  const params = useParams<{ reviewId: string }>();
  const router = useRouter();
  const reviewId = decodeURIComponent(params.reviewId);
  const [intake, setIntake] = useState<Intake | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(null);
  const [activeMedications, setActiveMedications] = useState<Medication[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decisionPath, setDecisionPath] = useState<DecisionPath | null>(null);
  const [assessment, setAssessment] = useState('');
  const [planAdjustment, setPlanAdjustment] = useState('');
  const [medicationChanged, setMedicationChanged] = useState(false);
  const [medicationChangeNotes, setMedicationChangeNotes] = useState('');
  const [orderedTests, setOrderedTests] = useState<string[]>([]);
  const [otherTest, setOtherTest] = useState('');
  const [apexcareService, setApexcareService] = useState<'DIETITIAN' | 'ENDOCRINOLOGY'>('ENDOCRINOLOGY');
  const [apexcareReason, setApexcareReason] = useState('');
  const [completeResult, setCompleteResult] = useState<Awaited<ReturnType<typeof completeClinicianPatientReview>> | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [items, summary] = await Promise.all([clinicianPatientReviewIntakes(), patientReviewSnapshot(reviewId)]);
      setIntake(items.find((item) => item._id === reviewId) ?? null);
      setSnapshot(summary);
      const handoff = items.find((item) => item._id === reviewId);
      if (handoff) setActiveMedications((await medications(handoff.patientId)).filter((item) => item.status === 'ACTIVE').slice(0, 8));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load the clinician review.'); }
    finally { setLoading(false); }
  }, [reviewId]);

  useEffect(() => { void load(); }, [load]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!decisionPath || !intake) return;
    setSaving(true); setError(null);
    try {
      const result = await completeClinicianPatientReview(reviewId, {
        decisionPath,
        assessment: assessment.trim(),
        ...(planAdjustment.trim() ? { planAdjustment: planAdjustment.trim() } : {}),
        medicationChanged,
        orderedInvestigations: orderedTests as Array<'LIPID_PROFILE' | 'HBA1C' | 'CBC' | 'CRP' | 'RFT' | 'LFT' | 'OTHER'>,
        ...(otherTest.trim() ? { otherInvestigation: otherTest.trim() } : {}),
        ...(medicationChangeNotes.trim() ? { medicationChangeNotes: medicationChangeNotes.trim() } : {}),
        ...(decisionPath === 'APEXCARE_ESCALATION' ? { apexcareService, apexcareReason: apexcareReason.trim() } : {}),
      });
      setCompleteResult(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to finish the clinician review.'); }
    finally { setSaving(false); }
  }

  const needsCoordinator = Boolean(orderedTests.length || medicationChanged || planAdjustment.trim());
  const aiSuggestions = (snapshot?.suggestedActions || []).slice(0, 5);

  return <Gate><RoleGate allowed={['CLINICIAN']}><Shell title="Patient review" subtitle="Step 2 · Record your assessment and decide the next action.">
    <div className="review-assessment-toolbar"><Link className="secondary" href={`/clinical-inbox/patient-review/${encodeURIComponent(reviewId)}/snapshot`}><ArrowLeft size={15}/> Back to patient snapshot</Link><Link className="secondary" href={intake ? `/patients/${intake.patientId}` : '/dashboard'}>Patient 360</Link></div>
    {error && <div className="card glass alert-error" role="alert"><b>Review could not be saved</b><p>{error}</p></div>}
    {loading ? <div className="card glass empty-state"><span className="loading-orb"/><b>Loading clinician review…</b></div> : completeResult ? <section className="card glass review-assessment-complete"><div className="review-assessment-complete-icon"><CheckCircle2 size={25}/></div><div className="eyebrow">Review saved</div><h2>{completeResult.coordinatorFollowupRequired ? 'Sent to coordinator' : 'Review cycle completed'}</h2><p>{completeResult.coordinatorFollowupRequired ? 'The OPD encounter is saved to Patient 360 history. The coordinator will upload any required lab result or prescription.' : 'The appointment and review are complete. The clinician assessment is saved in Patient 360 OPD history.'}</p>{completeResult.carePlanDraftId && <p className="review-assessment-note">A care-plan amendment draft has been prepared for clinician review.</p>}<div className="review-assessment-complete-actions"><Link className="secondary" href={`/patients/${intake?.patientId}?section=opd`}>View OPD history</Link><button className="primary" onClick={() => router.push('/dashboard')}>Back to appointments <ArrowRight size={15}/></button></div></section> : !intake ? <section className="card glass empty-state"><ClipboardCheck size={25}/><b>Review intake is no longer waiting</b><span>It may already be complete or have moved to coordinator follow-up.</span><button className="secondary" onClick={() => void load()}><RefreshCw size={14}/> Refresh</button></section> : <>
      <section className="review-assessment-patient card glass"><div className="review-assessment-avatar"><HeartPulse size={20}/></div><div><div className="eyebrow">Clinician follow-up · {intake.patient.condition || 'Care review'}</div><h2>{intake.patient.name}</h2><p>{intake.patient.medicalRecordNumber || 'No MRN'} · coordinator intake received {new Date(intake.handedOffAt).toLocaleString()}</p></div><span className="badge success">ACTIVE</span></section>
      <div className="review-assessment-progress"><span className="done"><CheckCircle2 size={15}/> Snapshot</span><i/><span className="current">02 · Clinical decision</span></div>
      <section className="card glass review-decision-section"><div className="review-step-heading"><span>02</span><div><div className="eyebrow">Choose your review path</div><h2>How would you like to proceed?</h2><p>Select one option. Your clinical assessment and final plan are recorded below.</p></div></div>
        <div className="review-decision-cards">
          <button type="button" className={`review-decision-card ai ${decisionPath === 'AI_MEDICATION_SUGGESTION' ? 'selected' : ''}`} onClick={() => setDecisionPath('AI_MEDICATION_SUGGESTION')}><span><Lightbulb size={19}/></span><b>Review AI medication suggestions</b><small>Use the AI summary as a prompt. Confirm all treatment decisions yourself.</small><i>{decisionPath === 'AI_MEDICATION_SUGGESTION' ? 'Selected' : 'Choose this path'}</i></button>
          <button type="button" className={`review-decision-card apex ${decisionPath === 'APEXCARE_ESCALATION' ? 'selected' : ''}`} onClick={() => setDecisionPath('APEXCARE_ESCALATION')}><span><Users size={19}/></span><b>Escalate to ApexCare</b><small>Request support from the dietitian or endocrinology team.</small><i>{decisionPath === 'APEXCARE_ESCALATION' ? 'Selected' : 'Choose this path'}</i></button>
          <button type="button" className={`review-decision-card clinician ${decisionPath === 'MY_ASSESSMENT' ? 'selected' : ''}`} onClick={() => setDecisionPath('MY_ASSESSMENT')}><span><Stethoscope size={19}/></span><b>My clinical assessment</b><small>Record your assessment and decide whether the plan should change.</small><i>{decisionPath === 'MY_ASSESSMENT' ? 'Selected' : 'Choose this path'}</i></button>
        </div>
        {decisionPath === 'AI_MEDICATION_SUGGESTION' && <div className="review-ai-suggestion"><div><Lightbulb size={17}/><b>AI medication review prompts</b></div>{activeMedications.length ? <ul className="review-ai-medication-list">{activeMedications.map((item) => <li key={item._id}><b>{item.name}{item.strength ? ` · ${item.strength}` : ''}</b><span>{[item.dose, item.route, item.frequency].filter(Boolean).join(' · ') || 'No directions recorded'}</span></li>)}</ul> : <p>No active medication records were found.</p>}{aiSuggestions.length ? <ul>{aiSuggestions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul> : <p>AI-generated follow-up suggestions are not available. Continue with your own assessment; no medication action will be taken automatically.</p>}<small>These are review prompts, not prescriptions. Verify the chart and make the final treatment decision yourself.</small></div>}
      </section>
      {decisionPath && <form className="card glass review-final-assessment" onSubmit={(event) => void submit(event)}>
        <div className="review-step-heading"><span>03</span><div><div className="eyebrow">Final assessment</div><h2>Document the visit and handoff</h2><p>The visit will be saved to OPD history. The coordinator only receives tasks you select below.</p></div></div>
        {decisionPath === 'APEXCARE_ESCALATION' && <div className="review-assessment-grid"><label>ApexCare team<select value={apexcareService} onChange={(event) => setApexcareService(event.target.value as typeof apexcareService)}><option value="ENDOCRINOLOGY">Endocrinology</option><option value="DIETITIAN">Dietitian</option></select></label><label className="wide">Reason for escalation<textarea required rows={2} maxLength={1000} value={apexcareReason} onChange={(event) => setApexcareReason(event.target.value)} placeholder="What support or clinical input is needed?"/></label></div>}
        <label className="review-assessment-full-field">Clinical assessment<textarea required rows={4} minLength={3} maxLength={5000} value={assessment} onChange={(event) => setAssessment(event.target.value)} placeholder="Summarize your assessment, reasoning and discussion with the patient."/></label>
        <label className="review-assessment-full-field">Care plan change, if needed<textarea rows={3} maxLength={2000} value={planAdjustment} onChange={(event) => setPlanAdjustment(event.target.value)} placeholder="Describe the requested care-plan change. Leave blank to continue the current plan."/></label>
        <fieldset className="review-lab-orders"><legend><FlaskConical size={17}/> Laboratory tests</legend><p>Select any tests for the coordinator to arrange and upload.</p><div className="review-lab-options">{LABS.map(([code, title]) => <label className={(orderedTests.includes(code) ? 'selected' : '')} key={code}><input type="checkbox" checked={orderedTests.includes(code)} onChange={(event) => setOrderedTests((current) => event.target.checked ? [...current, code] : current.filter((item) => item !== code))}/><span><FlaskConical size={15}/><b>{title}</b></span></label>)}</div>{orderedTests.includes('OTHER') && <label className="review-assessment-full-field">Other test name<input required maxLength={300} value={otherTest} onChange={(event) => setOtherTest(event.target.value)} placeholder="Enter the requested test"/></label>}</fieldset>
        <label className="review-medication-change"><input type="checkbox" checked={medicationChanged} onChange={(event) => setMedicationChanged(event.target.checked)}/><span><b>Medication changed or prescription updated</b><small>The coordinator will upload the latest signed prescription for processing.</small></span></label>
        {medicationChanged && <label className="review-assessment-full-field">Medication change summary<textarea required rows={2} maxLength={2000} value={medicationChangeNotes} onChange={(event) => setMedicationChangeNotes(event.target.value)} placeholder="Record what changed. The coordinator cannot edit the prescription."/></label>}
        <div className="review-assessment-submit"><div><ShieldCheck size={16}/><span>{needsCoordinator ? 'Required follow-up will be sent to the coordinator.' : 'No new labs or prescription are needed; this closes the review.'}</span></div><button className="primary" disabled={saving || orderedTests.includes('OTHER') && !otherTest.trim()}>{saving ? 'Saving assessment…' : needsCoordinator ? 'Regenerate care plan & send to coordinator' : 'Continue same care plan & complete review'} <ArrowRight size={15}/></button></div>
      </form>}
    </>}
  </Shell></RoleGate></Gate>;
}
