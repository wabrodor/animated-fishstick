'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, ArrowRight, Building2, ClipboardList, Utensils, Users } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCoordinatorClinicOverview, apexCoordinatorPatients } from '@/lib/api';
import type { ApexCareClinicOverviewItem, ApexCareCoordinatorPatientPage } from '@/types/api';

function personName(value: { first: string; last?: string }) { return [value.first, value.last].filter(Boolean).join(' ') || 'Patient'; }
function workload(clinic: ApexCareClinicOverviewItem) {
  return clinic.contactPending + clinic.historyIncomplete + clinic.carePlanFailed + clinic.returnedCarePlans + clinic.serviceBacklog + clinic.clinicianRequests + clinic.nutritionReviewsDue;
}

export default function ApexClinicWorkspacePage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><ClinicWorkspace /></ApexRoleGate></Gate>;
}

function ClinicWorkspace() {
  const params = useParams<{ clinicId: string }>();
  const clinicId = params.clinicId;
  const [clinic, setClinic] = useState<ApexCareClinicOverviewItem | null>(null);
  const [patients, setPatients] = useState<ApexCareCoordinatorPatientPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [overview, patientPage] = await Promise.all([
        apexCoordinatorClinicOverview(),
        apexCoordinatorPatients({ clinicId, page: 1, limit: 10 }),
      ]);
      setClinic(overview.clinics.find((item) => item._id === clinicId) || null);
      setPatients(patientPage);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load this clinic workspace.');
    } finally { setLoading(false); }
  }, [clinicId]);

  useEffect(() => { void load(); }, [load]);

  return <ApexShell title={clinic?.name || 'Clinic workspace'} subtitle="A clinic-specific view within the central ApexCare operations workspace.">
    <div className="apex-nutrition-context"><Link href="/apex/clinics"><ArrowLeft size={14} /> All clinics</Link><span>Clinic workspace</span></div>
    {error && <div className="alert alert-error" role="alert"><b>Clinic workspace unavailable</b><p>{error}</p><button type="button" className="secondary" onClick={() => void load()}>Retry</button></div>}
    {loading ? <div className="card glass empty-state"><span className="loading-orb" /><b>Loading clinic workspace…</b></div> : !clinic ? <div className="card glass empty-state"><Building2 size={24} /><b>Clinic not found in this ApexCare workspace</b><span>This clinic has no linked records under the current ApexCare organization, or it is not accessible.</span><Link className="secondary compact-action" href="/apex/clinics">Return to clinics</Link></div> : <>
      <section className="apex-clinic-workspace-hero glass page-enter"><span className="apex-clinic-workspace-icon"><Building2 size={23} /></span><div><div className="eyebrow">Partner clinic</div><h2>{clinic.name}</h2><p>{[clinic.addressLine1, clinic.addressLine2, clinic.city, clinic.district, clinic.state, clinic.postalCode].filter(Boolean).join(', ') || (clinic.status === 'ACTIVE' ? 'Active partner relationship' : `Clinic status: ${clinic.status}`)}{clinic.phone ? ` · ${clinic.phone}` : ''}</p></div><span className={`apex-portfolio-clinic-status ${workload(clinic) ? 'attention' : 'clear'}`}>{workload(clinic)} open work items</span></section>
      <section className="apex-clinic-workspace-metrics">
        <article className="card glass"><small>Active enrollments</small><strong>{clinic.activeEnrollments}</strong></article>
        <article className="card glass"><small>New-patient referrals</small><strong>{clinic.pendingReferrals}</strong></article>
        <article className="card glass"><small>Contact pending</small><strong>{clinic.contactPending}</strong></article>
        <article className="card glass"><small>History incomplete</small><strong>{clinic.historyIncomplete}</strong></article>
        <article className="card glass"><small>Care-plan rework / failures</small><strong>{clinic.returnedCarePlans + clinic.carePlanFailed}</strong></article>
        <article className="card glass"><small>Lab expert opinions</small><strong>{clinic.clinicianRequests}</strong></article>
        <article className="card glass"><small>Service backlog</small><strong>{clinic.serviceBacklog}</strong></article>
        <article className="card glass"><small>Nutrition reviews due</small><strong>{clinic.nutritionReviewsDue}</strong></article>
      </section>
      <section className="apex-clinic-workspace-shortcuts">
        <Link className="card glass" href={`/apex/queue?clinicId=${encodeURIComponent(clinicId)}`}><ClipboardList size={18} /><span><b>Clinic work queue</b><small>Enrollment and clinician requests</small></span><ArrowRight size={15} /></Link>
        <Link className="card glass" href={`/apex/services?clinicId=${encodeURIComponent(clinicId)}`}><Users size={18} /><span><b>Services</b><small>Clinician-requested service cases</small></span><ArrowRight size={15} /></Link>
        <Link className="card glass" href={`/apex/nutrition-reviews?clinicId=${encodeURIComponent(clinicId)}`}><Utensils size={18} /><span><b>Nutrition reviews</b><small>Dietitian review schedule</small></span><ArrowRight size={15} /></Link>
      </section>
      <section className="card glass apex-clinic-patients-panel page-enter">
        <header><div><div className="eyebrow">Patient registry</div><h2>Patients linked to this clinic</h2><p>Each row opens the coordination workspace for that enrollment.</p></div><Link className="secondary compact-action" href={`/apex/patients?clinicId=${encodeURIComponent(clinicId)}`}>View all patients <ArrowRight size={13} /></Link></header>
        {patients?.items.length ? <div className="apex-clinic-patient-list">{patients.items.map((item) => <Link className="apex-clinic-patient-row" key={item.enrollmentId} href={`/apex/patients/${item.enrollmentId}`}><span className="apex-directory-avatar">{item.patient.name.first.slice(0, 1).toUpperCase()}</span><span><b>{personName(item.patient.name)}</b><small>{item.patient.medicalRecordNumber || 'MRN not recorded'} · {item.patient.conditions?.map((condition) => condition.code.replaceAll('_', ' ')).join(' · ') || 'Condition not recorded'}</small></span><span className={`apex-directory-pill ${item.enrollment.status === 'ACTIVE' ? 'success' : 'warn'}`}>{item.enrollment.status}</span><ArrowRight size={15} /></Link>)}</div> : <div className="empty-state compact"><Users size={22} /><b>No enrolled patients found</b><span>Patients will appear here when an ApexCare enrollment is linked to this clinic.</span></div>}
      </section>
    </>}
  </ApexShell>;
}
