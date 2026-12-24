'use client';
import { patientCommunicationPreferenceSummary } from '@/lib/communication-preferences';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Activity, ArrowLeft, ArrowRight, CalendarClock, CheckCircle2, ClipboardCheck, FileText, History, Phone, Utensils, Users } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCareEnrollmentCoordinationSummary } from '@/lib/api';
import type { ApexCareEnrollmentCoordinationSummary } from '@/types/api';

function personName(value: { first: string; last?: string }) { return [value.first, value.last].filter(Boolean).join(' ') || 'Patient'; }
function label(value?: string | null) { return value ? value.replaceAll('_', ' ') : 'Not recorded'; }
function formatDate(value?: string | null) { if (!value) return 'Not scheduled'; const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? 'Not scheduled' : parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }

export default function ApexPatientCoordinationPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><PatientCoordination /></ApexRoleGate></Gate>;
}

function PatientCoordination() {
  const params = useParams<{ enrollmentId: string }>();
  const enrollmentId = params.enrollmentId;
  const [data, setData] = useState<ApexCareEnrollmentCoordinationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setData(await apexCareEnrollmentCoordinationSummary(enrollmentId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load the patient coordination summary.'); }
    finally { setLoading(false); }
  }, [enrollmentId]);

  useEffect(() => { void load(); }, [load]);

  const returnedDraftId = data?.returnedCarePlan?._id;
  const clinicId = data?.clinic._id;
  const person = data ? personName(data.patient.name) : 'Patient coordination';

  return <ApexShell title={person} subtitle={data ? `${data.clinic.name} · ApexCare enrollment coordination` : 'Patient coordination workspace'}>
    <div className="apex-nutrition-context"><Link href={clinicId ? `/apex/clinics/${clinicId}` : '/apex/patients'}><ArrowLeft size={14} /> {data?.clinic.name || 'Back to patients'}</Link><span>Enrollment workspace</span></div>
    {error && <div className="alert alert-error" role="alert"><b>Patient workspace unavailable</b><p>{error}</p><button type="button" className="secondary" onClick={() => void load()}>Retry</button></div>}
    {loading ? <div className="card glass empty-state"><span className="loading-orb" /><b>Loading patient coordination…</b></div> : !data ? <div className="card glass empty-state"><b>Enrollment not found</b><span>This patient enrollment is not available in the current ApexCare organization.</span><Link className="secondary compact-action" href="/apex/patients">Return to patients</Link></div> : <>
      <section className="apex-patient-coordination-hero glass page-enter"><div className="apex-directory-avatar large">{data.patient.name.first.slice(0, 1).toUpperCase()}</div><div className="apex-patient-coordination-identity"><div className="eyebrow">{data.clinic.name}</div><h2>{person}</h2><p>{data.patient.medicalRecordNumber || 'MRN not recorded'} · {data.patient.conditions?.map((condition) => condition.code.replaceAll('_', ' ')).join(' · ') || 'Condition not recorded'}</p><div className="apex-patient-contact"><span><Phone size={13} /> {data.patient.phone || data.patient.whatsapp || 'Contact not recorded'}</span><span>Routine preferences: {patientCommunicationPreferenceSummary(data.patient.communicationPreferences)}</span><span>Language: {data.patient.preferredLanguage || 'Not recorded'}</span></div></div><span className={`apex-directory-pill ${data.enrollment.status === 'ACTIVE' ? 'success' : 'warn'}`}>{data.enrollment.status}</span></section>

      <section className="apex-patient-coordination-grid">
        <article className="card glass apex-patient-coordination-card"><span className="apex-patient-coordination-icon"><Phone size={17} /></span><small>Coordinator contact</small><b>{label(data.enrollment.coordinatorCallStatus)}</b><span>{data.enrollment.coordinatorCallDueAt ? `Due ${formatDate(data.enrollment.coordinatorCallDueAt)}` : 'No contact deadline recorded'}</span></article>
        <article className="card glass apex-patient-coordination-card"><span className="apex-patient-coordination-icon"><FileText size={17} /></span><small>Two-stage medical history</small><b>{label(data.enrollment.generalHistoryStatus)}</b><Link href={`/apex/queue/${enrollmentId}/history`}>{data.enrollment.generalHistoryStatus === 'RECORDED' ? 'View recorded history' : 'Open Stage 1 & 2 intake'} <ArrowRight size={12} /></Link></article>
        <article className="card glass apex-patient-coordination-card"><span className="apex-patient-coordination-icon"><Activity size={17} /></span><small>Care-plan generation</small><b>{label(data.enrollment.carePlanGenerationStatus)}</b><span>{data.enrollment.carePlanGenerationError || (returnedDraftId ? 'Clinician rejection requires coordinator rework.' : 'Generation status from enrollment.')}</span>{returnedDraftId && <Link href={`/apex/queue/${enrollmentId}/care-plan/${returnedDraftId}`}>Rework returned draft <ArrowRight size={12} /></Link>}</article>
        <article className="card glass apex-patient-coordination-card"><span className="apex-patient-coordination-icon"><Utensils size={17} /></span><small>Nutrition plan</small><b>{data.nutritionPlan ? `Version ${data.nutritionPlan.version} · ${data.nutritionPlan.status}` : data.enrollment.dietitianAssessmentStatus === 'COMPLETED' ? 'Assessment completed' : 'Awaiting dietitian'}</b><span>{data.nutritionPlan ? `${data.nutritionPlan.carePlanAttached ? 'Attached to active care plan' : 'Not attached to active care plan'} · Next review ${formatDate(data.nutritionPlan.nextReviewAt)}` : 'The existing enrollment handoff sends the patient to the dietitian.'}</span><Link href={`/apex/nutrition-reviews${clinicId ? `?clinicId=${encodeURIComponent(clinicId)}` : ''}`}>Review schedule <ArrowRight size={12} /></Link></article>
      </section>

      <section className="apex-patient-coordination-columns">
        <article className="card glass apex-patient-source-panel"><header><div><div className="eyebrow">Clinician requests</div><h2>Lab expert opinions</h2><p>Requests from the clinic clinician that are still open.</p></div><Activity size={18} /></header>{data.clinicianRequests.length ? data.clinicianRequests.map((item) => <div className="apex-patient-source-row" key={item._id}><span><b>{label(item.status)}</b><small>Requested {formatDate(item.requestedAt)}</small></span><span>{item.verdict ? 'Verdict submitted' : 'Awaiting ApexCare review'}</span></div>) : <div className="empty-state compact"><CheckCircle2 size={20} /><b>No open clinician requests</b></div>}</article>
        <article className="card glass apex-patient-source-panel"><header><div><div className="eyebrow">Clinician-requested services</div><h2>Service cases</h2><p>Separate from the automatic dietitian enrollment handoff.</p></div><Users size={18} /></header>{data.serviceCases.length ? data.serviceCases.map((item) => <div className="apex-patient-source-row" key={item._id}><span><b>{label(item.service)} · {label(item.status)}</b><small>{item.reason || 'No reason recorded'}</small></span><span>{item.assignedApexcareUserId ? 'Provider assigned' : 'Awaiting assignment'}</span></div>) : <div className="empty-state compact"><CheckCircle2 size={20} /><b>No open service cases</b></div>}</article>
      </section>

      <section className="apex-patient-workspace-actions"><Link className="secondary compact-action" href={`/apex/queue/${enrollmentId}/history`}><History size={14} /> Open Stage 1 & 2 history</Link><Link className="secondary compact-action" href={clinicId ? `/apex/queue?clinicId=${encodeURIComponent(clinicId)}` : '/apex/queue'}><ClipboardCheck size={14} /> Clinic work queue</Link><Link className="secondary compact-action" href={clinicId ? `/apex/services?clinicId=${encodeURIComponent(clinicId)}` : '/apex/services'}>Services <ArrowRight size={13} /></Link><Link className="secondary compact-action" href="/apex/patients">All patients <Users size={13} /></Link></section>
    </>}
  </ApexShell>;
}
