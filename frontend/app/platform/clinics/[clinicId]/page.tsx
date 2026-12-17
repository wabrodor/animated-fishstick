'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Activity, ArrowLeft, Building2, CalendarClock, Check, Mail, MapPin, Phone, Plus, RefreshCw, Shield, Users, AlertTriangle } from 'lucide-react';
import { me, request } from '@/lib/api';
import { logoutSession } from '@/lib/auth-session';
import type { Me } from '@/types/api';
import '@/styles/platform-admin.css';
import '@/styles/platform-theme.css';

type Row = Record<string, any>;
const label = (value?: string) => value?.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) || '—';
const get = <T,>(url: string) => request<T>(`/platform${url}`);
const mutate = <T,>(url: string, method: string, body: unknown) => request<T>(`/platform${url}`, { method, body: JSON.stringify(body) });

export default function PlatformClinicDetailsPage() {
  const params = useParams<{ clinicId: string }>();
  const router = useRouter();
  const [user, setUser] = useState<Me | null>(null);
  const [data, setData] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '' });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await get<Row>(`/clinics/${params.clinicId}`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load clinic details.');
    } finally {
      setLoading(false);
    }
  }, [params.clinicId]);

  useEffect(() => {
    let active = true;
    me().then((current) => {
      if (!active) return;
      if (!current.roles.includes('PLATFORM_ADMIN')) { router.replace('/platform/login'); return; }
      if (current.mustChangePassword) { router.replace('/account/password'); return; }
      setUser(current);
      localStorage.setItem('apexcare_user', JSON.stringify(current));
      window.dispatchEvent(new Event('apexcare:auth-ready'));
    }).catch(() => router.replace('/platform/login'));
    return () => { active = false; };
  }, [router]);

  useEffect(() => { if (user?.roles.includes('PLATFORM_ADMIN')) void load(); }, [user, load]);

  async function addAdministrator(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await mutate<Row>(`/clinics/${params.clinicId}/admins`, 'POST', form);
      setShowAdd(false); setForm({ name: '', email: '', phone: '' });
      if (result.emailNotificationSent) setNotice(result.message || 'Administrator invitation sent.');
      else setError(result.message || 'Administrator created, but the invitation email could not be delivered.');
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to create clinic administrator.');
    } finally { setBusy(false); }
  }

  async function resendInvitation(userId: string) {
    if (!window.confirm('Generate a new temporary password and email it to this administrator?')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await mutate<Row>(`/users/${userId}/resend-invitation`, 'POST', {});
      if (result.emailNotificationSent) setNotice(result.message || 'Invitation sent.');
      else setError(result.message || 'Invitation could not be delivered. Existing credentials were preserved.');
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to resend invitation.');
    } finally { setBusy(false); }
  }

  async function logout() { await logoutSession(); router.replace('/platform/login'); }

  const clinic = data?.clinic || {};
  const address = [clinic.addressLine1, clinic.addressLine2, clinic.city, clinic.district, clinic.state, clinic.postalCode].filter(Boolean).join(', ');
  const admins: Row[] = data?.admins || [];

  if (!user?.roles.includes('PLATFORM_ADMIN')) return <main className="platform-loading"><Activity /> Preparing secure platform workspace…</main>;

  return <div className="platform-frame"><aside className="platform-side"><div className="platform-brand"><span><Activity size={19} /></span><div><b>ApexCare</b><small>PLATFORM CONSOLE</small></div></div><div className="platform-identity"><span className="platform-avatar">{user.name.slice(0, 1).toUpperCase()}</span><div><b>{user.name}</b><small>Super Admin</small></div></div><nav><button onClick={() => router.push('/platform')}><ArrowLeft size={17} />Platform overview</button><button className="selected"><Building2 size={17} />Clinic details</button></nav><div className="platform-side-foot"><div className="platform-live"><i />Platform services</div><button onClick={logout}>Sign out</button></div></aside>
    <main className="platform-main"><header className="platform-header"><div><span className="platform-kicker">PLATFORM / CLINICS</span><h1>{clinic.name || 'Clinic details'}</h1><p>Manage this clinic profile, administrators and platform-level usage.</p></div><button className="platform-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={15} />Refresh</button></header>
      {error && <div className="platform-error"><AlertTriangle size={17} />{error}</div>}{notice && <div className="platform-notice"><Check size={16} />{notice}</div>}
      {loading ? <section className="platform-panel platform-clinic-route-loading">Loading clinic details…</section> : !data ? <section className="platform-panel platform-empty">Clinic details could not be loaded.</section> : <>
        <section className="platform-panel platform-clinic-route-profile"><div className="platform-panel-top"><div><h2><Building2 size={18} /> Clinic profile</h2><p>{address || 'No clinic address has been recorded yet.'}</p></div><span className={`platform-status ${clinic.status === 'ACTIVE' ? 'good' : 'bad'}`}><i />{label(clinic.status)}</span></div><div className="platform-clinic-route-contact"><span><MapPin size={15} />{address || 'Address not recorded'}</span><span><Phone size={15} />{clinic.phone || 'Clinic phone not recorded'}</span><span><CalendarClock size={15} />Created {clinic.createdAt ? new Date(clinic.createdAt).toLocaleDateString() : '—'}</span></div></section>
        <section className="platform-clinic-route-metrics"><article><small>Enrolled patients</small><strong>{data.usage?.enrolledPatients ?? 0}</strong></article><article><small>Active care plans</small><strong>{data.usage?.activeCarePlans ?? 0}</strong></article><article><small>Upcoming appointments</small><strong>{data.usage?.upcomingAppointments ?? 0}</strong></article><article><small>Active clinic staff</small><strong>{data.usage?.staff ?? 0}</strong></article><article><small>Subscription</small><strong>{clinic.subscriptionId?.planCode || '—'}</strong><small>{label(clinic.subscriptionId?.status)}</small></article><article><small>Patient allocation</small><strong>{clinic.subscriptionId?.activePatientCount ?? 0} / {clinic.subscriptionId?.activePatientLimit ?? '—'}</strong></article></section>
        <section className="platform-panel platform-clinic-route-admins"><div className="platform-panel-top"><div><h2><Users size={18} /> Clinic administrators</h2><p>Each administrator is automatically linked to this clinic. Invitations use the existing account activation workflow.</p></div><button className="platform-primary" onClick={() => setShowAdd(true)}><Plus size={16} />Add user</button></div><div className="platform-admin-list">{admins.map((admin) => <article key={admin._id}><div className="platform-admin-identity"><span className="platform-avatar">{String(admin.name || '?').slice(0, 1).toUpperCase()}</span><div><b>{admin.name}</b><small><Mail size={12} />{admin.email}</small><small><Phone size={12} />{admin.phone || 'Phone not recorded'}</small></div></div><div className="platform-admin-row-actions"><span className={`platform-status ${admin.status === 'ACTIVE' ? 'good' : 'bad'}`}><i />{label(admin.status)}</span><button className="platform-action" disabled={busy} onClick={() => void resendInvitation(String(admin._id))}>Reset &amp; resend invite</button></div></article>)}{!admins.length && <div className="platform-empty">No clinic administrators found.</div>}</div></section>
        <section className="platform-panel"><div className="platform-panel-top"><div><h2><Shield size={18} /> Recent clinic administration activity</h2><p>Recent platform-level changes recorded for this clinic.</p></div></div>{data.audit?.length ? <div className="platform-audit-list">{data.audit.map((event: Row) => <article key={event._id}><b>{label(event.action)}</b><span>{event.summary}</span><small>{new Date(event.createdAt).toLocaleString()}</small></article>)}</div> : <div className="platform-empty">No administrative activity recorded yet.</div>}</section>
      </>}
    </main>
    {showAdd && <div className="platform-overlay"><form className="platform-dialog" onSubmit={addAdministrator}><button type="button" className="platform-close" onClick={() => setShowAdd(false)}>×</button><span className="platform-kicker">NEW CLINIC ADMINISTRATOR</span><h2>Add user</h2><p>This account will automatically belong to {clinic.name || 'this clinic'} and receive an invitation email.</p><label className="platform-field">Full name<input required minLength={2} maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label><label className="platform-field">Email address<input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label><label className="platform-field">Phone number<input required type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label><div className="platform-dialog-actions"><button type="button" onClick={() => setShowAdd(false)}>Cancel</button><button className="platform-primary" disabled={busy}><Plus size={15} />Create and invite</button></div></form></div>}
  </div>;
}
