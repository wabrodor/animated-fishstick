'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CalendarClock, CheckCircle2, ClipboardCheck, RefreshCw, Utensils } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCoordinatorNutritionReviews } from '@/lib/api';
import type { ApexCareCoordinatorNutritionReviewPage } from '@/types/api';

type ReviewScope = 'ALL' | 'DUE' | 'UPCOMING';

function formatDate(value?: string | null) {
  if (!value) return 'Not scheduled';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not scheduled' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function patientName(value: { first: string; last?: string }) {
  return [value.first, value.last].filter(Boolean).join(' ') || 'Patient';
}

export default function ApexNutritionReviewsPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><NutritionReviewTracker /></ApexRoleGate></Gate>;
}

function NutritionReviewTracker() {
  const [clinicId, setClinicId] = useState<string | undefined>();
  const [clinicResolved, setClinicResolved] = useState(false);
  const [scope, setScope] = useState<ReviewScope>('ALL');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ApexCareCoordinatorNutritionReviewPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get('clinicId');
    setClinicId(value || undefined);
    setClinicResolved(true);
  }, []);

  const load = useCallback(async (refresh = false) => {
    setError(null);
    if (refresh) setRefreshing(true); else setLoading(true);
    try {
      setData(await apexCoordinatorNutritionReviews({ clinicId, scope, page, limit: 25, windowDays: 30 }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load nutrition review tracking.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [clinicId, scope, page]);

  useEffect(() => { if (clinicResolved) void load(); }, [clinicResolved, load]);
  const selectedCount = scope === 'DUE' ? data?.summary.due : scope === 'UPCOMING' ? data?.summary.upcoming : data?.pagination.total;

  function changeScope(next: ReviewScope) {
    setScope(next);
    setPage(1);
  }

  return (
    <ApexShell title="Nutrition reviews" subtitle="Read-only visibility into dietitian review dates and nutrition-plan attachment across partner clinics.">
      {clinicId && <div className="apex-nutrition-context"><Link href="/apex/clinics"><ArrowLeft size={14} /> All clinics</Link><span>Clinic-filtered view</span></div>}
      <section className="apex-nutrition-hero glass page-enter">
        <span className="apex-nutrition-hero-icon"><Utensils size={21} /></span>
        <div><div className="eyebrow">Dietitian workflow monitoring</div><h2>Track scheduled nutrition reviews</h2><p>The dietitian continues to manage assessments and nutrition-plan updates. The coordinator monitors due dates and whether the plan is attached to the active care plan.</p></div>
        <button className="secondary icon-button" type="button" onClick={() => void load(true)} disabled={refreshing} aria-label="Refresh nutrition reviews"><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />{refreshing ? 'Refreshing' : 'Refresh'}</button>
      </section>

      <section className="apex-nutrition-summary">
        <article className="card glass"><span><CalendarClock size={17} /></span><small>Reviews due / overdue</small><strong>{data ? data.summary.due : '—'}</strong></article>
        <article className="card glass"><span><ClipboardCheck size={17} /></span><small>Upcoming in 30 days</small><strong>{data ? data.summary.upcoming : '—'}</strong></article>
        <article className="card glass"><span><CheckCircle2 size={17} /></span><small>Plans in this view</small><strong>{data ? data.pagination.total : '—'}</strong></article>
      </section>

      <section className="card glass apex-nutrition-list-panel page-enter">
        <div className="apex-nutrition-list-head"><div><div className="eyebrow">Review schedule</div><h2>Due and upcoming reviews</h2><p>Only active nutrition plans due now or within the next 30 days are shown.</p></div><span className="apex-nutrition-readonly">Coordinator monitoring only</span></div>
        <div className="apex-nutrition-tabs" role="group" aria-label="Nutrition review date filter">
          {([['ALL', 'Due + upcoming'], ['DUE', 'Due / overdue'], ['UPCOMING', 'Upcoming']] as const).map(([value, label]) => <button key={value} type="button" className={scope === value ? 'active' : ''} onClick={() => changeScope(value)}>{label}{value === 'DUE' ? <b>{data?.summary.due ?? '—'}</b> : value === 'UPCOMING' ? <b>{data?.summary.upcoming ?? '—'}</b> : null}</button>)}
        </div>
        {error && <div className="alert alert-error" role="alert"><b>Unable to load review schedule</b><p>{error}</p><button className="secondary" type="button" onClick={() => void load(true)}>Retry</button></div>}
        {loading ? <div className="empty-state"><span className="loading-orb" /><b>Loading nutrition reviews…</b></div> : data?.items.length ? <div className="apex-nutrition-review-list">
          {data.items.map((item) => <article className="apex-nutrition-review-row" key={item._id}>
            <div className="apex-nutrition-review-icon"><Utensils size={17} /></div>
            <div className="apex-nutrition-review-main">
              <b>{patientName(item.patient.name)}</b>
              <span>{item.clinic.name} · {item.patient.medicalRecordNumber || 'MRN not recorded'}</span>
              <small>{item.dietitianName ? `Dietitian: ${item.dietitianName} · ` : ''}Plan v{item.version} · {item.reviewReason === 'CLINICIAN_REFERRAL' ? 'Clinician referral' : 'Routine review'}</small>
            </div>
            <div className="apex-nutrition-review-date"><small>{item.reviewStatus === 'DUE' ? item.daysOverdue > 0 ? `${item.daysOverdue} days overdue` : 'Review due' : 'Upcoming review'}</small><b>{formatDate(item.nextReviewAt)}</b><span className={item.carePlanAttached ? 'attached' : 'not-attached'}>{item.carePlanAttached ? 'Attached to care plan' : 'Not attached to care plan'}</span></div>
            <span className={`apex-nutrition-review-state ${item.reviewStatus.toLowerCase()}`}>{item.reviewStatus === 'DUE' ? 'Due' : 'Upcoming'}</span>
          </article>)}
          <div className="apex-nutrition-pagination"><span>Page {data.pagination.page} of {Math.max(1, data.pagination.pages)} · {selectedCount ?? 0} reviews</span><div><button type="button" className="secondary compact-action" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><button type="button" className="secondary compact-action" disabled={page >= data.pagination.pages} onClick={() => setPage((value) => value + 1)}>Next</button></div></div>
        </div> : <div className="empty-state"><CheckCircle2 size={23} /><b>No reviews in this date range</b><span>Reviews due or scheduled in the next 30 days will appear here. The dietitian's own queue remains the place to complete review work.</span></div>}
      </section>
    </ApexShell>
  );
}
