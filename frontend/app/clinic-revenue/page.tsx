'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, RefreshCw, RotateCcw, WalletCards } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { patients } from '@/lib/api';
import type { Patient } from '@/types/api';

type Rates = { opVisit: number; labPanel: number; monthlyMedicines: number };
const DEFAULT_RATES: Rates = { opVisit: 100, labPanel: 100, monthlyMedicines: 100 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STORAGE_PREFIX = 'apexcare_clinic_revenue_rates_v1';
const money = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`;
const isInFollowUp = (patient: Patient) => Boolean(patient.programmeConsent?.acceptedAt) &&
  ['ENROLLED', 'CARE_PLAN_REVIEW', 'ACTIVE_CARE'].includes(patient.enrollmentStatus || '');

function RevenueProjection() {
  const [patientList, setPatientList] = useState<Patient[] | null>(null);
  const [rates, setRates] = useState<Rates>(DEFAULT_RATES);
  const [clinicId, setClinicId] = useState('clinic');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    try { setPatientList(await patients()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load clinic patients.'); }
    finally { setRefreshing(false); }
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('apexcare_user');
      const user = raw ? JSON.parse(raw) : null;
      const id = typeof user?.organizationId === 'string' ? user.organizationId : 'clinic';
      setClinicId(id);
      const saved = localStorage.getItem(`${STORAGE_PREFIX}_${id}`);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<Rates>;
        setRates({
          opVisit: Number.isFinite(parsed.opVisit) ? Math.max(0, Number(parsed.opVisit)) : DEFAULT_RATES.opVisit,
          labPanel: Number.isFinite(parsed.labPanel) ? Math.max(0, Number(parsed.labPanel)) : DEFAULT_RATES.labPanel,
          monthlyMedicines: Number.isFinite(parsed.monthlyMedicines) ? Math.max(0, Number(parsed.monthlyMedicines)) : DEFAULT_RATES.monthlyMedicines,
        });
      }
    } catch { /* Keep default clinic assumptions if browser storage is unavailable. */ }
    void load();
  }, [load]);

  function saveRates(next: Rates) {
    setRates(next);
    try { localStorage.setItem(`${STORAGE_PREFIX}_${clinicId}`, JSON.stringify(next)); }
    catch { setError('Rates changed for this session but could not be saved in this browser.'); }
  }

  const followUpPatients = useMemo(
    () => (patientList || []).filter(isInFollowUp),
    [patientList],
  );
  const perPatientAnnual = rates.opVisit * 12 + rates.labPanel * 4 + rates.monthlyMedicines * 12;
  const monthlyProjection = MONTHS.map((_, index) =>
    followUpPatients.length * (rates.opVisit + rates.monthlyMedicines + (index % 3 === 0 ? rates.labPanel : 0)),
  );
  const totalAnnual = perPatientAnnual * followUpPatients.length;
  const chartMax = Math.max(1, ...monthlyProjection);
  const points = monthlyProjection.map((value, index) => {
    const x = 46 + index * (684 / 11);
    const y = 160 - (value / chartMax) * 120;
    return `${x},${y}`;
  }).join(' ');

  return (
    <>
      <section className="hero glass page-enter workspace-hero">
        <div><div className="eyebrow">Clinic business planning</div><h2>Follow-up revenue projection</h2><p>Estimate gross billings if enrolled patients continue their follow-up schedule. This is a planning model, not collected revenue or profit.</p></div>
        <div className="hero-actions"><Link className="secondary" href="/patients">Patient list <ArrowUpRight size={14} /></Link><button className="secondary icon-button" type="button" aria-label="Refresh patients" onClick={() => void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />Refresh</button></div>
      </section>

      <section className="grid g3 section" aria-label="Projection summary">
        <div className="card glass stat"><WalletCards size={19} /><small>Patients continuing follow-up</small><strong>{patientList ? followUpPatients.length : '—'}</strong></div>
        <div className="card glass stat"><small>Estimated per patient / year</small><strong>{money(perPatientAnnual)}</strong><span className="muted">At current clinic assumptions</span></div>
        <div className="card glass stat"><small>Estimated clinic gross / 12 months</small><strong>{patientList ? money(totalAnnual) : '—'}</strong><span className="muted">Before operating costs and missed payments</span></div>
      </section>

      <section className="grid g2 section revenue-layout">
        <div className="card glass page-enter">
          <div className="section-head"><div><div className="eyebrow">12-month estimate</div><h2>Projected gross billings</h2><span className="muted">Assumes one OP visit and medicine month per patient each month, plus one lab panel every quarter.</span></div><WalletCards size={20} /></div>
          {patientList === null && !error ? <div className="skeleton-stat" /> : error ? <div className="alert alert-error" role="alert"><b>Projection unavailable.</b><p>{error}</p><button type="button" className="secondary" onClick={() => void load(true)}>Try again</button></div> : (
            <div className="revenue-chart-wrap">
              <svg className="revenue-chart" viewBox="0 0 760 205" role="img" aria-label="Estimated gross billings by month for the next 12 months">
                {[0, 1, 2, 3].map((line) => { const y = 160 - line * 40; return <g key={line}><line x1="42" y1={y} x2="742" y2={y} className="revenue-gridline" /><text x="36" y={y - 5} textAnchor="end" className="revenue-axis-label">{money(chartMax * line / 3)}</text></g>; })}
                <polyline points={points} className="revenue-line" />
                {monthlyProjection.map((value, index) => { const x = 46 + index * (684 / 11); const y = 160 - (value / chartMax) * 120; return <g key={MONTHS[index]}><circle cx={x} cy={y} r="4" className="revenue-point" /><text x={x} y="188" textAnchor="middle" className="revenue-axis-label">{MONTHS[index]}</text></g>; })}
              </svg>
              <div className="revenue-chart-total"><span>12-month gross estimate</span><strong>{money(totalAnnual)}</strong></div>
            </div>
          )}
        </div>

        <div className="card glass page-enter">
          <div className="section-head"><div><div className="eyebrow">Clinic-specific assumptions</div><h2>Set your charge estimates</h2><span className="muted">Saved in this browser for this clinic account.</span></div><button type="button" className="secondary icon-button" aria-label="Reset charges to default" onClick={() => saveRates(DEFAULT_RATES)}><RotateCcw size={14} /><span className="desktop-only">Reset</span></button></div>
          <div className="revenue-rate-fields">
            {([
              ['opVisit', 'OP visit charge'],
              ['labPanel', 'Lab panel charge'],
              ['monthlyMedicines', 'Monthly medicines charge'],
            ] as const).map(([key, label]) => <label key={key}><span>{label}</span><div><b>₹</b><input type="number" min="0" step="50" inputMode="decimal" value={rates[key]} onChange={(event) => saveRates({ ...rates, [key]: Math.max(0, Number(event.target.value) || 0) })} aria-label={label} /></div></label>)}
          </div>
          <div className="revenue-assumption-note"><b>Projection schedule</b><span>12 OP visits, 4 lab panels and 12 monthly medicine charges per continuing patient per year. Update the charge inputs to match your clinic.</span></div>
        </div>
      </section>

      <section className="card glass section page-enter">
        <div className="section-head"><div><div className="eyebrow">Per-patient estimate</div><h2>Patients continuing follow-up</h2><span className="muted">Annual gross estimate based on the same editable clinic rates.</span></div><span className="badge blue">{followUpPatients.length}</span></div>
        {patientList === null ? <div className="skeleton-list"><div className="skeleton-row" /><div className="skeleton-row" /></div> : followUpPatients.length ? <div className="revenue-patient-list">{followUpPatients.map((patient) => <div className="revenue-patient-row" key={patient._id}><div><b>{patient.name.first} {patient.name.last}</b><span>{patient.medicalRecordNumber || 'No MRN'} · {patient.enrollmentStatus?.replaceAll('_', ' ') || 'Enrolled'}</span></div><div><small>In program since {new Date(patient.programmeConsent!.acceptedAt!).toLocaleDateString('en-IN')}</small><strong>{money(perPatientAnnual)} / year</strong></div><Link href={`/patients/${patient._id}`} aria-label={`Open ${patient.name.first} ${patient.name.last ?? ''}`}><ArrowUpRight size={16} /></Link></div>)}</div> : <div className="empty-state compact"><WalletCards size={18} /><b>No enrolled patients to project yet</b><span>Patients with recorded program consent will appear here.</span></div>}
      </section>
    </>
  );
}

export default function ClinicRevenuePage() {
  return <Gate><RoleGate allowed={['CLINIC_ADMIN']}><Shell title="Revenue projection" subtitle="Editable planning estimates based on your clinic's follow-up charges."><RevenueProjection /></Shell></RoleGate></Gate>;
}
