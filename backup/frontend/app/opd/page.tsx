'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Activity, ArrowLeft, ArrowRight, CheckCircle2, ClipboardList, FlaskConical, HeartPulse, RefreshCw, ShieldAlert, Stethoscope } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { acknowledgeOpdTriage, completeOpdVisit, clinicianPatientReviewIntakes, createOpdVisit, opd, opdEncounterQueue, opdTriageStatus, patientById, patients } from '@/lib/api';
import type { OpdVisit, Patient } from '@/types/api';

const TESTS = [['LIPID_PROFILE', 'Lipid profile'], ['HBA1C', 'HbA1c'], ['CBC', 'CBC'], ['CRP', 'CRP'], ['RFT', 'RFT'], ['LFT', 'LFT'], ['OTHER', 'Other test']] as const;
const EMERGENCY = { focalNeurologicalDeficit: 'Focal neurological deficit', alteredConsciousness: 'Altered consciousness', seizure: 'Seizure', suddenSevereHeadache: 'Sudden severe headache', acuteVisualLoss: 'Acute visual loss', chestPain: 'Chest pain', severeBreathlessness: 'Severe breathlessness', aorticSyndromeConcern: 'Concern for aortic syndrome', syncopeOrInstability: 'Syncope or instability' };
const OTHER_SYMPTOMS = { isolatedHeadache: 'Isolated headache', nosebleed: 'Nosebleed', anxietyPanic: 'Anxiety or panic', dizziness: 'Dizziness', palpitations: 'Palpitations', mildBreathlessness: 'Mild breathlessness' };
type ScreenAnswer = 'YES' | 'NO' | 'UNKNOWN';
type IntakeRows = Awaited<ReturnType<typeof clinicianPatientReviewIntakes>>;

function OpdWorkspaceContent() {
  const params = useSearchParams();
  const patientId = params.get('patientId') || '';
  const visitId = params.get('visitId') || '';
  const handoffId = params.get('reviewHandoffId') || '';
  const appointmentId = params.get('appointmentId') || '';
  const [patient, setPatient] = useState<Patient | null>(null);
  const [visits, setVisits] = useState<OpdVisit[]>([]);
  const [queue, setQueue] = useState<Awaited<ReturnType<typeof opdEncounterQueue>>>([]);
  const [patientsList, setPatientsList] = useState<Patient[]>([]);
  const [intakes, setIntakes] = useState<IntakeRows>([]);
  const [triageEnabled, setTriageEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState('');
  const [onset, setOnset] = useState('');
  const [symptoms, setSymptoms] = useState('');
  const [screeningSbp, setScreeningSbp] = useState('');
  const [screeningDbp, setScreeningDbp] = useState('');
  const [repeatRows, setRepeatRows] = useState([{ systolic: '', diastolic: '' }, { systolic: '', diastolic: '' }, { systolic: '', diastolic: '' }]);
  const [emergency, setEmergency] = useState<Record<string, ScreenAnswer>>(Object.fromEntries(Object.keys(EMERGENCY).map((key) => [key, 'UNKNOWN'])));
  const [otherSymptoms, setOtherSymptoms] = useState<Record<string, ScreenAnswer>>(Object.fromEntries(Object.keys(OTHER_SYMPTOMS).map((key) => [key, 'UNKNOWN'])));
  const [pregnancy, setPregnancy] = useState<'NO' | 'YES' | 'POSSIBLE' | 'UNKNOWN'>('UNKNOWN');
  const [postpartum, setPostpartum] = useState<'NO' | 'YES' | 'UNKNOWN'>('UNKNOWN');
  const [medicationContext, setMedicationContext] = useState({ currentListConfirmed: 'UNKNOWN' as ScreenAnswer, missedDoses: 'UNKNOWN' as ScreenAnswer, recentTreatmentChange: 'UNKNOWN' as ScreenAnswer, suspectedAdverseEffect: 'UNKNOWN' as ScreenAnswer });
  const [assessment, setAssessment] = useState<Record<string, string>>({});
  const [planAdjustment, setPlanAdjustment] = useState<Record<string, string>>({});
  const [medicationChanged, setMedicationChanged] = useState<Record<string, boolean>>({});
  const [orderedTests, setOrderedTests] = useState<Record<string, string[]>>({});
  const [otherTest, setOtherTest] = useState<Record<string, string>>({});

  const handoff = intakes.find((item) => item._id === handoffId && item.patientId === patientId) ?? null;
  const activeVisit = visits.find((visit) => visit._id === visitId) ?? visits.find((visit) => visit.status === 'OPEN') ?? null;
  const hypertension = Boolean(patient?.conditions?.some((condition) => condition.code === 'HYPERTENSION' && ['CONFIRMED', 'CONTROLLED'].includes(condition.status || '')));
  const triageRequired = triageEnabled && hypertension;
  const filteredPatients = useMemo(() => patientsList.filter((item) => `${item.name.first} ${item.name.last || ''} ${item.medicalRecordNumber || ''}`.toLowerCase().includes(search.toLowerCase())), [patientsList, search]);

  async function load() {
    setLoading(true); setError(null);
    try {
      if (!patientId) {
        const [queueRows, patientRows] = await Promise.all([opdEncounterQueue(), patients()]);
        setQueue(queueRows); setPatientsList(patientRows);
      } else {
        const [person, visitRows, triage, reviewIntakes] = await Promise.all([patientById(patientId), opd(patientId), opdTriageStatus(), clinicianPatientReviewIntakes()]);
        setPatient(person); setVisits(visitRows); setTriageEnabled(triage.enabled); setIntakes(reviewIntakes);
        if (!visitId && !reason) setReason(handoffId ? 'Scheduled care-plan review' : 'OPD consultation');
        const intake = reviewIntakes.find((item) => item._id === handoffId);
        if (intake?.vitals?.bloodPressure) { setScreeningSbp(String(intake.vitals.bloodPressure.systolic)); setScreeningDbp(String(intake.vitals.bloodPressure.diastolic)); }
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load the OPD workspace.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [patientId, visitId, handoffId]);

  async function openEncounter(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!patient) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      let triageIntake: Record<string, unknown> | undefined;
      if (triageRequired) {
        if (!handoff?.vitals?.bloodPressure && (!screeningSbp || !screeningDbp)) throw new Error('Record the screening blood pressure before starting this hypertension encounter.');
        if (Object.values(emergency).some((value) => value === 'UNKNOWN')) throw new Error('Answer every emergency symptom screen with Yes or No.');
        if (repeatRows.some((row) => !row.systolic || !row.diastolic)) throw new Error('Enter all three standardized repeat readings.');
        triageIntake = {
          pregnancyStatus: pregnancy, postpartumWithinSixWeeks: postpartum, emergencyScreen: emergency, nonRedSymptoms: otherSymptoms,
          screeningReadings: handoff?.vitals?.bloodPressure ? [] : [{ systolic: Number(screeningSbp), diastolic: Number(screeningDbp), recordedAt: new Date().toISOString(), quality: 'VALID' }],
          repeatReadings: repeatRows.map((row) => ({ systolic: Number(row.systolic), diastolic: Number(row.diastolic), recordedAt: new Date().toISOString(), arm: 'NOT_RECORDED', position: 'SEATED', quality: 'VALID' })),
          medicationContext, relevantHistory: {},
        };
      }
      const created = await createOpdVisit(patient._id, { reason: reason.trim(), ...(appointmentId ? { appointmentId } : {}), ...(handoffId ? { reviewHandoffId: handoffId } : {}), ...(onset.trim() ? { onset: onset.trim() } : {}), symptoms: symptoms.split(',').map((item) => item.trim()).filter(Boolean), ...(triageIntake ? { triageIntake } : screeningSbp && screeningDbp ? { vitals: { source: 'OPD', recordedAt: new Date().toISOString(), bloodPressure: { systolic: Number(screeningSbp), diastolic: Number(screeningDbp), unit: 'MMHG' as const } } } : {}) });
      setNotice('Standalone OPD encounter opened. It is now in the clinician OPD worklist.');
      window.history.replaceState(null, '', `/opd?patientId=${encodeURIComponent(patient._id)}&visitId=${encodeURIComponent(created._id)}`);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to open the OPD encounter.'); }
    finally { setSaving(false); }
  }

  async function finishVisit(visit: OpdVisit, outcome: 'NO_PLAN_CHANGE' | 'PLAN_UPDATE_REQUIRED') {
    const plan = planAdjustment[visit._id]?.trim();
    const tests = orderedTests[visit._id] || [];
    if (!assessment[visit._id]?.trim()) { setError('Enter the clinical assessment before completing OPD.'); return; }
    if (outcome === 'PLAN_UPDATE_REQUIRED' && !plan) { setError('Describe the plan amendment before creating its draft.'); return; }
    if (tests.includes('OTHER') && !otherTest[visit._id]?.trim()) { setError('Enter the name of the other laboratory test.'); return; }
    setSaving(true); setError(null); setNotice(null);
    try {
      await completeOpdVisit(patientId, visit._id, { assessment: assessment[visit._id].trim(), outcome, ...(plan ? { planAdjustment: plan } : {}), medicationChanged: Boolean(medicationChanged[visit._id]), orderedInvestigations: tests as Array<'LIPID_PROFILE' | 'HBA1C' | 'CBC' | 'CRP' | 'RFT' | 'LFT' | 'OTHER'>, ...(otherTest[visit._id]?.trim() ? { otherInvestigation: otherTest[visit._id].trim() } : {}) });
      setNotice(tests.length ? 'OPD completed. A lab follow-up order is now waiting in the coordinator queue.' : 'OPD completed. The coordinator can finish the patient review handoff.');
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to complete OPD.'); }
    finally { setSaving(false); }
  }

  async function acknowledge(visitIdValue: string) {
    if (!patient) return;
    setSaving(true); setError(null);
    try { await acknowledgeOpdTriage(patient._id, visitIdValue); setNotice('Urgent triage acknowledged.'); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to acknowledge triage.'); }
    finally { setSaving(false); }
  }

  return <Gate><RoleGate allowed={['CLINICIAN']}><Shell title="OPD workspace" subtitle="Standalone clinician encounters, investigation orders, and visit history.">
    <div className="opd-workspace-toolbar"><Link className="secondary" href="/clinical-inbox"><ArrowLeft size={15}/> Clinical inbox</Link><button className="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Refresh</button></div>
    {error && <div className="card glass alert-error" role="alert"><b>OPD action needs attention.</b><p>{error}</p></div>}{notice && <div className="card glass inline-feedback" role="status"><CheckCircle2 size={17}/>{notice}</div>}
    {!patientId ? <>
      <section className="card glass section"><div className="section-head"><div><div className="eyebrow">Standalone OPD queue</div><h2>Open encounters</h2><span className="muted">OPD encounters have their own lifecycle and remain separate from coordinator review records.</span></div><Stethoscope size={20}/></div>
      {queue.map((visit) => <Link className="opd-queue-card" href={`/opd?patientId=${encodeURIComponent(visit.patient._id)}&visitId=${encodeURIComponent(visit._id)}`} key={visit._id}><span className="opd-queue-icon"><Stethoscope size={18}/></span><span><b>{visit.patient.name}</b><small>{visit.patient.medicalRecordNumber || 'No MRN'} · {visit.reason || 'OPD encounter'} · {new Date(visit.visitAt).toLocaleString()}</small></span><span className="badge warn">Open</span><ArrowRight size={16}/></Link>)}
        {!queue.length && !loading && <div className="empty-state compact"><CheckCircle2 size={18}/>No open encounters.</div>}
      </section>
      <section className="card glass section"><div className="section-head"><div><div className="eyebrow">Start independently</div><h2>Find a patient</h2><span className="muted">Create an OPD encounter without opening Patient 360.</span></div></div><input className="opd-patient-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search patient name or medical record number"/><div className="opd-patient-list">{filteredPatients.slice(0,30).map((item) => <Link className="opd-patient-row" href={`/opd?patientId=${encodeURIComponent(item._id)}`} key={item._id}><span><b>{item.name.first} {item.name.last || ''}</b><small>{item.medicalRecordNumber || 'No MRN'} · {item.conditions?.find((condition) => condition.status !== 'INACTIVE')?.code || 'Patient'}</small></span><ArrowRight size={16}/></Link>)}</div></section>
    </> : loading ? <div className="card glass empty-state"><span className="loading-orb"/><b>Loading patient encounter history…</b></div> : !patient ? <div className="card glass empty-state"><b>Patient not found</b></div> : <>
      <section className="opd-patient-hero card glass"><div className="opd-patient-hero-icon"><Stethoscope size={20}/></div><div><div className="eyebrow">Standalone OPD · {patient.conditions?.find((condition) => condition.status !== 'INACTIVE')?.code || 'Patient'}</div><h2>{patient.name.first} {patient.name.last || ''}</h2><p>{patient.medicalRecordNumber || 'No MRN'} · assigned clinician encounter</p></div><Link className="secondary" href={`/patients/${encodeURIComponent(patient._id)}?section=opd`}>OPD history in Patient 360 <ArrowRight size={14}/></Link></section>
      {handoff && <section className="opd-review-context card glass"><div className="opd-review-context-title"><ClipboardList size={18}/><div><div className="eyebrow">Separate coordinator intake</div><b>Review answers and vitals</b></div><Link href={`/clinical-inbox/patient-review/${encodeURIComponent(handoff._id)}/snapshot`}>Open snapshot <ArrowRight size={13}/></Link></div><ul>{handoff.answers.map((answer) => <li key={answer.questionId}><b>{answer.question}</b><span>{answer.answer || 'Not recorded'}</span></li>)}</ul>{handoff.vitals?.bloodPressure && <p className="opd-reused-vitals"><HeartPulse size={16}/> BP {handoff.vitals.bloodPressure.systolic}/{handoff.vitals.bloodPressure.diastolic} mmHg · reused from coordinator intake</p>}</section>}
      {!activeVisit && <form className="card glass opd-standalone-form" onSubmit={(event) => void openEncounter(event)}><div className="section-head"><div><div className="eyebrow">New OPD encounter</div><h2>Consultation details</h2><span className="muted">This encounter is its own record. Review context, if present, is shown separately above.</span></div><Activity size={19}/></div>
        {appointmentId && <div className="opd-appointment-context">Appointment linked · {appointmentId.slice(-6)}</div>}
        <div className="opd-form-grid"><label>Reason for visit<input required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Main complaint or follow-up reason"/></label><label>Onset or duration<input value={onset} onChange={(event) => setOnset(event.target.value)} placeholder="e.g. 3 days"/></label><label className="wide">Symptoms<textarea rows={2} value={symptoms} onChange={(event) => setSymptoms(event.target.value)} placeholder="Separate symptoms with commas"/></label>
          {triageRequired && !handoff?.vitals?.bloodPressure && <><label>Screening SBP<input type="number" min="40" max="300" value={screeningSbp} onChange={(event) => setScreeningSbp(event.target.value)}/></label><label>Screening DBP<input type="number" min="20" max="200" value={screeningDbp} onChange={(event) => setScreeningDbp(event.target.value)}/></label></>}
        </div>
        {triageRequired && <details className="opd-safety-intake" open><summary><ShieldAlert size={17}/> Hypertension safety screen</summary><p>Complete the approved clinic protocol. The saved review BP is reused as screening when this encounter came from a review.</p><div className="opd-form-grid"><label>Pregnancy status<select value={pregnancy} onChange={(event) => setPregnancy(event.target.value as typeof pregnancy)}><option value="UNKNOWN">Unknown</option><option value="NO">No</option><option value="YES">Yes</option><option value="POSSIBLE">Possible</option></select></label><label>Postpartum within six weeks?<select value={postpartum} onChange={(event) => setPostpartum(event.target.value as typeof postpartum)}><option value="UNKNOWN">Unknown</option><option value="NO">No</option><option value="YES">Yes</option></select></label></div><div className="opd-screen-grid">{Object.entries(EMERGENCY).map(([key, label]) => <label key={key}>{label}<select value={emergency[key]} onChange={(event) => setEmergency((current) => ({ ...current, [key]: event.target.value as ScreenAnswer }))}><option value="UNKNOWN">Select</option><option value="NO">No</option><option value="YES">Yes</option></select></label>)}</div><div className="opd-screen-grid">{Object.entries(OTHER_SYMPTOMS).map(([key, label]) => <label key={key}>{label}<select value={otherSymptoms[key]} onChange={(event) => setOtherSymptoms((current) => ({ ...current, [key]: event.target.value as ScreenAnswer }))}><option value="UNKNOWN">Unknown</option><option value="NO">No</option><option value="YES">Yes</option></select></label>)}</div><div className="opd-screen-grid">{repeatRows.map((row, index) => <div className="opd-repeat-reading" key={index}><b>Repeat {index + 1}</b><label>SBP<input type="number" min="40" max="300" value={row.systolic} onChange={(event) => setRepeatRows((current) => current.map((item, i) => i === index ? { ...item, systolic: event.target.value } : item))}/></label><label>DBP<input type="number" min="20" max="200" value={row.diastolic} onChange={(event) => setRepeatRows((current) => current.map((item, i) => i === index ? { ...item, diastolic: event.target.value } : item))}/></label></div>)}</div><div className="opd-screen-grid">{[['currentListConfirmed','Medication list confirmed?'],['missedDoses','Missed medication doses?'],['recentTreatmentChange','Recent treatment change?'],['suspectedAdverseEffect','Suspected adverse effect?']].map(([key,label]) => <label key={key}>{label}<select value={medicationContext[key as keyof typeof medicationContext]} onChange={(event) => setMedicationContext((current) => ({ ...current, [key]: event.target.value as ScreenAnswer }))}><option value="UNKNOWN">Unknown</option><option value="NO">No</option><option value="YES">Yes</option></select></label>)}</div></details>}
        <button className="primary" disabled={saving || !reason.trim()}>{saving ? 'Opening encounter…' : 'Open standalone OPD encounter'}</button>
      </form>}
      {activeVisit && <section className="card glass opd-encounter-active"><div className="opd-encounter-head"><div className="opd-encounter-icon"><Stethoscope size={18}/></div><div><div className="eyebrow">{(activeVisit.status || 'OPEN').replaceAll('_',' ')}</div><h2>{activeVisit.reason || 'OPD encounter'}</h2><span>{new Date(activeVisit.visitAt).toLocaleString()}</span></div></div>{activeVisit.triageEvaluations?.at(-1)?.requiresImmediateAcknowledgement && !activeVisit.triageAcknowledgedAt && <div className="opd-urgent-banner"><ShieldAlert size={18}/><span><b>Urgent triage acknowledgement required</b><small>Review the triage decision before completing this encounter.</small></span><button className="primary" disabled={saving} onClick={() => void acknowledge(activeVisit._id)}>{saving ? 'Saving…' : 'Acknowledge'}</button></div>}
        {activeVisit.status === 'OPEN' && <div className="opd-clinician-completion"><label>Clinician assessment<textarea rows={4} maxLength={5000} value={assessment[activeVisit._id] || ''} onChange={(event) => setAssessment((current) => ({ ...current, [activeVisit._id]: event.target.value }))} placeholder="Clinical assessment and reasoning"/></label><label>Plan amendment, if needed<textarea rows={3} maxLength={5000} value={planAdjustment[activeVisit._id] || ''} onChange={(event) => setPlanAdjustment((current) => ({ ...current, [activeVisit._id]: event.target.value }))} placeholder="Describe the specific care-plan change"/></label><label className="opd-medication-change"><input type="checkbox" checked={Boolean(medicationChanged[activeVisit._id])} onChange={(event) => setMedicationChanged((current) => ({ ...current, [activeVisit._id]: event.target.checked }))}/><span><b>Medication changed</b><small>Attach the latest signed prescription before coordinator closure.</small></span></label>
          <fieldset className="opd-investigation-picker"><legend><FlaskConical size={17}/> Laboratory investigations</legend><p>Select any tests needed. If tests are selected, a coordinator lab follow-up is created after OPD completion.</p><div className="opd-lab-option-grid">{TESTS.map(([code,label]) => <label className={`opd-lab-option ${(orderedTests[activeVisit._id] || []).includes(code) ? 'selected' : ''}`} key={code}><input type="checkbox" checked={(orderedTests[activeVisit._id] || []).includes(code)} onChange={(event) => setOrderedTests((current) => ({ ...current, [activeVisit._id]: event.target.checked ? [...(current[activeVisit._id] || []), code] : (current[activeVisit._id] || []).filter((item) => item !== code) }))}/><span className="opd-lab-option-icon"><FlaskConical size={16}/></span><span className="opd-lab-option-copy"><b>{label}</b><small>{code === 'OTHER' ? 'Name a different test' : 'Add to this encounter order'}</small></span><span className="opd-lab-option-check">{(orderedTests[activeVisit._id] || []).includes(code) ? <CheckCircle2 size={14}/> : null}</span></label>)}</div>{(orderedTests[activeVisit._id] || []).includes('OTHER') && <label className="opd-lab-other">Other laboratory test<input maxLength={300} value={otherTest[activeVisit._id] || ''} onChange={(event) => setOtherTest((current) => ({ ...current, [activeVisit._id]: event.target.value }))} placeholder="Enter test name"/></label>}</fieldset>
          <div className="opd-completion-actions"><button className="secondary" disabled={saving} onClick={() => void finishVisit(activeVisit, 'NO_PLAN_CHANGE')}>{saving ? 'Saving…' : 'Complete OPD'}</button><button className="primary" disabled={saving || !planAdjustment[activeVisit._id]?.trim()} onClick={() => void finishVisit(activeVisit, 'PLAN_UPDATE_REQUIRED')}>{saving ? 'Saving…' : 'Complete and request plan amendment'}</button></div></div>}
        {activeVisit.status !== 'OPEN' && <div className="opd-completed-summary"><CheckCircle2 size={17}/><span>Encounter completed · investigations: {activeVisit.orderedInvestigations?.length ? activeVisit.orderedInvestigations.join(', ') : 'none'}</span></div>}
      </section>}
      <section className="card glass section opd-history-panel"><div className="section-head"><div><div className="eyebrow">Patient history</div><h2>Previous OPD encounters</h2></div><Activity size={19}/></div>{visits.map((visit) => <Link className="opd-queue-card" href={`/opd?patientId=${encodeURIComponent(patient._id)}&visitId=${encodeURIComponent(visit._id)}`} key={visit._id}><span><b>{visit.reason || 'OPD encounter'}</b><small>{new Date(visit.visitAt).toLocaleString()} · {(visit.status || 'UNKNOWN').replaceAll('_',' ')}</small></span><ArrowRight size={16}/></Link>)}</section>
    </>}
  </Shell></RoleGate></Gate>;
}

export default function OpdWorkspace() {
  return <Suspense fallback={null}><OpdWorkspaceContent /></Suspense>;
}
