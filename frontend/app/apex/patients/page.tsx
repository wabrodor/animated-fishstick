'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { ArrowRight, Building2, ChevronLeft, ChevronRight, Search, Users } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCoordinatorClinicOverview, apexCoordinatorPatients } from '@/lib/api';
import type { ApexCareClinicOverviewItem, ApexCareCoordinatorPatientPage } from '@/types/api';

type EnrollmentFilter = 'ALL' | 'PENDING' | 'ACTIVE' | 'PAUSED' | 'ENDED';

function personName(value: { first: string; last?: string }) {
  return [value.first, value.last].filter(Boolean).join(' ') || 'Patient';
}

function conditionLabel(conditions?: Array<{ code: string }>) {
  return conditions?.length ? conditions.map((condition) => condition.code.replaceAll('_', ' ')).join(' · ') : 'Condition not recorded';
}

function statusTone(status?: string) {
  if (status === 'ACTIVE') return 'success';
  if (status === 'PAUSED' || status === 'PENDING') return 'warn';
  return 'muted';
}

export default function ApexPatientsPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><PatientDirectory /></ApexRoleGate></Gate>;
}

function PatientDirectory() {
  const [clinics, setClinics] = useState<ApexCareClinicOverviewItem[]>([]);
  const [clinicId, setClinicId] = useState('ALL');
  const [status, setStatus] = useState<EnrollmentFilter>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ApexCareCoordinatorPatientPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const initialClinic = new URLSearchParams(window.location.search).get('clinicId');
    if (initialClinic) setClinicId(initialClinic);
    void apexCoordinatorClinicOverview().then((result) => setClinics(result.clinics)).catch(() => setClinics([]));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apexCoordinatorPatients({ clinicId: clinicId === 'ALL' ? undefined : clinicId, q: search || undefined, status, page, limit: 25 }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load the patient directory.');
    } finally {
      setLoading(false);
    }
  }, [clinicId, search, status, page]);

  useEffect(() => { void load(); }, [load]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  }

  function updateClinic(value: string) { setClinicId(value); setPage(1); }
  function updateStatus(value: EnrollmentFilter) { setStatus(value); setPage(1); }

  return <ApexShell title="Patients" subtitle="A central directory of patients linked to ApexCare enrollments across partner clinics.">
    <section className="apex-directory-hero glass page-enter">
      <span className="apex-directory-hero-icon"><Users size={22} /></span>
      <div><div className="eyebrow">Cross-clinic patient directory</div><h2>Find a patient across the network.</h2><p>Each record is shown within its originating clinic and ApexCare enrollment relationship.</p></div>
      <strong>{data?.pagination.total.toLocaleString('en-IN') ?? '—'}<small> records</small></strong>
    </section>

    <section className="card glass apex-directory-panel page-enter">
      <form className="apex-directory-tools" onSubmit={submitSearch}>
        <label className="apex-directory-search"><Search size={16} /><input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Search patient name, MRN or phone" aria-label="Search patients" /></label>
        <label className="apex-directory-select"><span>Clinic</span><select value={clinicId} onChange={(event) => updateClinic(event.target.value)}><option value="ALL">All clinics</option>{clinics.map((clinic) => <option key={clinic._id} value={clinic._id}>{clinic.name}</option>)}</select></label>
        <label className="apex-directory-select"><span>Enrollment</span><select value={status} onChange={(event) => updateStatus(event.target.value as EnrollmentFilter)}><option value="ALL">All statuses</option><option value="PENDING">Pending</option><option value="ACTIVE">Active</option><option value="PAUSED">Paused</option><option value="ENDED">Ended</option></select></label>
        <button className="primary compact-action" type="submit"><Search size={14} /> Search</button>
      </form>

      {error && <div className="alert alert-error" role="alert"><b>Patient directory unavailable</b><p>{error}</p><button type="button" className="secondary" onClick={() => void load()}>Retry</button></div>}
      {loading ? <div className="empty-state"><span className="loading-orb" /><b>Loading linked patients…</b></div> : data?.items.length ? <>
        <div className="apex-directory-list-head"><span>Patient and clinic</span><span>Enrollment</span><span>Care coordination</span><span /></div>
        <div className="apex-directory-list">
          {data.items.map((item) => <article className="apex-directory-row" key={item.enrollmentId}>
            <div className="apex-directory-person"><span className="apex-directory-avatar">{item.patient.name.first.slice(0, 1).toUpperCase()}</span><div><b>{personName(item.patient.name)}</b><span>{item.patient.medicalRecordNumber || 'MRN not recorded'} · {item.patient.phone || 'Phone not recorded'}</span><small><Building2 size={12} />{item.clinic.name}</small><small>{conditionLabel(item.patient.conditions)}</small></div></div>
            <div className="apex-directory-status"><span className={`apex-directory-pill ${statusTone(item.enrollment.status)}`}>{item.enrollment.status}</span><small>{item.enrollment.enrolledAt ? new Date(item.enrollment.enrolledAt).toLocaleDateString() : 'Enrollment date not recorded'}</small></div>
            <div className="apex-directory-coordination"><span>Contact: {item.enrollment.coordinatorCallStatus?.replaceAll('_', ' ') || 'PENDING'}</span><span>History: {item.enrollment.generalHistoryStatus?.replaceAll('_', ' ') || 'NOT STARTED'}</span><span>Nutrition: {item.nutritionPlan ? `v${item.nutritionPlan.version}${item.nutritionPlan.carePlanAttached ? ' · attached' : ' · not attached'}` : item.enrollment.dietitianAssessmentStatus === 'COMPLETED' ? 'Assessment completed' : 'Awaiting dietitian'}</span></div>
            <Link className="apex-directory-open" href={`/apex/patients/${item.enrollmentId}`} aria-label={`Open ${personName(item.patient.name)}`}><span>Open</span><ArrowRight size={15} /></Link>
          </article>)}
        </div>
        <div className="apex-directory-pagination"><span>Showing {((page - 1) * 25) + 1}–{Math.min(page * 25, data.pagination.total)} of {data.pagination.total.toLocaleString('en-IN')}</span><div><button type="button" className="secondary compact-action" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={14} /> Previous</button><button type="button" className="secondary compact-action" disabled={page >= data.pagination.pages} onClick={() => setPage((value) => value + 1)}>Next <ChevronRight size={14} /></button></div></div>
      </> : <div className="empty-state"><Users size={24} /><b>No linked patients found</b><span>Try a different search or clinic filter. This directory only includes patients with an ApexCare enrollment.</span></div>}
    </section>
  </ApexShell>;
}
