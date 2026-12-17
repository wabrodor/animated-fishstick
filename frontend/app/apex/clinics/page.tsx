'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, AlertCircle, ArrowUpRight, Building2, CalendarClock, CheckCircle2, RefreshCw, Search, Users } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexCoordinatorClinicOverview } from '@/lib/api';
import type { ApexCareClinicOverview, ApexCareClinicOverviewItem } from '@/types/api';

type ClinicFilter = 'ALL' | 'ATTENTION' | 'CLEAR';

function attentionItems(clinic: ApexCareClinicOverviewItem) {
  return clinic.pendingReferrals + clinic.contactPending + clinic.historyIncomplete + clinic.carePlanFailed
    + clinic.returnedCarePlans + clinic.serviceBacklog + clinic.clinicianRequests + clinic.nutritionReviewsDue;
}

function count(value: number) { return new Intl.NumberFormat('en-IN').format(value); }

export default function ApexClinicsPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><ClinicPortfolio /></ApexRoleGate></Gate>;
}

function ClinicPortfolio() {
  const [overview, setOverview] = useState<ApexCareClinicOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ClinicFilter>('ALL');

  const load = useCallback(async (refresh = false) => {
    setError(null);
    if (refresh) setRefreshing(true); else setLoading(true);
    try { setOverview(await apexCoordinatorClinicOverview()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load partner clinics.'); }
    finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const clinics = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (overview?.clinics || [])
      .filter((clinic) => !needle || clinic.name.toLowerCase().includes(needle))
      .filter((clinic) => filter === 'ALL' || (filter === 'ATTENTION' ? attentionItems(clinic) > 0 : attentionItems(clinic) === 0))
      .sort((a, b) => attentionItems(b) - attentionItems(a) || a.name.localeCompare(b.name));
  }, [overview, search, filter]);

  const totals = overview?.totals;
  const openItems = totals ? totals.contactPending + totals.historyIncomplete + totals.carePlanFailed + totals.returnedCarePlans + totals.serviceBacklog + totals.clinicianRequests + totals.nutritionReviewsDue : 0;

  return (
    <ApexShell title="Partner clinics" subtitle="One central operations workspace across every clinic connected to ApexCare.">
      <section className="apex-portfolio-hero glass page-enter">
        <div className="apex-portfolio-hero-copy">
          <div className="eyebrow">Multi-clinic operations</div>
          <h2>All clinics. One coordinated view.</h2>
          <p>Search the clinic portfolio, identify where work is waiting, and open a clinic-filtered queue without losing the global view.</p>
        </div>
        <div className="apex-portfolio-hero-meta"><span className="apex-portfolio-live"><i /> Live portfolio</span><b>{totals ? count(totals.clinics) : '—'} <small>partner clinics</small></b></div>
      </section>

      {error && <div className="alert alert-error apex-portfolio-error" role="alert"><div><b>Clinic portfolio could not be loaded</b><p>{error}</p></div><button className="secondary" onClick={() => void load(true)} disabled={refreshing}>Retry</button></div>}

      <section className="apex-portfolio-summary" aria-label="All clinic summary">
        <article className="card glass apex-portfolio-summary-card"><span className="apex-portfolio-summary-icon"><Building2 size={17} /></span><small>Partner clinics</small><strong>{totals ? count(totals.clinics) : '—'}</strong><span className="muted">Linked to this ApexCare organization</span></article>
        <article className="card glass apex-portfolio-summary-card"><span className="apex-portfolio-summary-icon"><Users size={17} /></span><small>Active enrollments</small><strong>{totals ? count(totals.activeEnrollments) : '—'}</strong><span className="muted">ApexCare-enrolled patients</span></article>
        <article className="card glass apex-portfolio-summary-card"><span className="apex-portfolio-summary-icon warning"><AlertCircle size={17} /></span><small>New clinic referrals</small><strong>{totals ? count(totals.pendingReferrals) : '—'}</strong><span className="muted">Awaiting clinic enrollment</span></article>
        <article className="card glass apex-portfolio-summary-card"><span className="apex-portfolio-summary-icon"><Activity size={17} /></span><small>Open coordinator work</small><strong>{totals ? count(openItems) : '—'}</strong><span className="muted">Counts can overlap for one patient</span></article>
      </section>

      <section className="card glass apex-portfolio-list-panel page-enter">
        <div className="apex-portfolio-list-head">
          <div><div className="eyebrow">Clinic directory</div><h2>Partner clinic portfolio</h2><p>Clinics are sorted by open workload. Select one to filter its queues.</p></div>
          <button className="secondary icon-button" type="button" onClick={() => void load(true)} disabled={refreshing} aria-label="Refresh clinic portfolio"><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />{refreshing ? 'Refreshing' : 'Refresh'}</button>
        </div>

        <div className="apex-portfolio-tools">
          <label className="apex-portfolio-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search clinic name" aria-label="Search clinics" />{search && <button type="button" onClick={() => setSearch('')} aria-label="Clear clinic search">×</button>}</label>
          <div className="apex-portfolio-filter" role="group" aria-label="Filter clinics">
            {([['ALL', 'All clinics'], ['ATTENTION', 'Needs attention'], ['CLEAR', 'No open work']] as const).map(([value, label]) => <button key={value} type="button" className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}<span>{value === 'ALL' ? overview?.clinics.length ?? '—' : value === 'ATTENTION' ? overview?.clinics.filter((clinic) => attentionItems(clinic) > 0).length ?? '—' : overview?.clinics.filter((clinic) => attentionItems(clinic) === 0).length ?? '—'}</span></button>)}
          </div>
        </div>

        {loading ? <div className="apex-portfolio-loading"><span className="loading-orb" /><b>Loading clinics and workload…</b></div> : clinics.length ? (
          <div className="apex-portfolio-grid">
            {clinics.map((clinic) => {
              const attention = attentionItems(clinic);
              const clinicQuery = `clinicId=${encodeURIComponent(clinic._id)}`;
              return (
                <article className="apex-portfolio-clinic" key={clinic._id}>
                  <header className="apex-portfolio-clinic-head">
                    <span className="apex-portfolio-clinic-icon"><Building2 size={18} /></span>
                    <div><b>{clinic.name}</b><small>{[clinic.addressLine1, clinic.addressLine2, clinic.city, clinic.district, clinic.state, clinic.postalCode].filter(Boolean).join(', ') || (clinic.status === 'ACTIVE' ? 'Partner clinic' : `Clinic ${clinic.status.toLowerCase()}`)}</small>{clinic.phone && <small>{clinic.phone}</small>}</div>
                    <span className={`apex-portfolio-clinic-status ${attention ? 'attention' : 'clear'}`}>{attention ? `${count(attention)} open items` : 'Clear'}</span>
                  </header>
                  <div className="apex-portfolio-clinic-primary"><strong>{count(clinic.activeEnrollments)}</strong><span>Active ApexCare enrollments</span></div>
                  <div className="apex-portfolio-clinic-metrics">
                    <div><b>{clinic.pendingReferrals}</b><span>New referrals</span></div>
                    <div><b>{clinic.contactPending}</b><span>Contact pending</span></div>
                    <div><b>{clinic.historyIncomplete}</b><span>History incomplete</span></div>
                    <div><b>{clinic.returnedCarePlans + clinic.carePlanFailed}</b><span>Care-plan attention</span></div>
                    <div><b>{clinic.clinicianRequests}</b><span>Lab opinions</span></div>
                    <div><b>{clinic.serviceBacklog}</b><span>Service backlog</span></div>
                    <div><b>{clinic.nutritionReviewsDue}</b><span>Nutrition reviews due</span></div>
                  </div>
                  <footer className="apex-portfolio-clinic-actions">
                    <Link className="primary compact-action" href={`/apex/clinics/${clinic._id}`}>Clinic workspace <ArrowUpRight size={13} /></Link>
                    <Link className="apex-portfolio-text-link" href={`/apex/queue?${clinicQuery}`}>Work queue</Link>
                    <Link className="apex-portfolio-text-link" href={`/apex/services?${clinicQuery}`}>Services</Link>
                    <Link className="apex-portfolio-text-link" href={`/apex/nutrition-reviews?${clinicQuery}`}>Nutrition</Link>
                  </footer>
                </article>
              );
            })}
          </div>
        ) : <div className="empty-state"><CheckCircle2 size={24} /><b>{search || filter !== 'ALL' ? 'No clinics match this filter' : 'No linked partner clinics yet'}</b><span>{search || filter !== 'ALL' ? 'Try another search or choose All clinics.' : 'Clinics appear when an ApexCare enrollment, referral or service record links them to this organization.'}</span></div>}

        {overview && <div className="apex-portfolio-footnote"><CalendarClock size={13} /> Updated {new Date(overview.generatedAt).toLocaleString()} · Work counts are workflow items, not unique patients.</div>}
      </section>
    </ApexShell>
  );
}
