'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Headset, Send, X, CheckCircle2 } from 'lucide-react';
import { request } from '@/lib/api';

type SupportCategory = 'APPLICATION_BUG' | 'AUTHENTICATION' | 'PATIENT_REGISTRATION' | 'CLINICAL_WORKFLOW' | 'LAB_REPORT' | 'NOTIFICATIONS' | 'FEATURE_REQUEST' | 'OTHER';

const categories: Array<{ value: SupportCategory; label: string }> = [
  { value: 'APPLICATION_BUG', label: 'Application bug' },
  { value: 'AUTHENTICATION', label: 'Login or authentication' },
  { value: 'PATIENT_REGISTRATION', label: 'Patient registration' },
  { value: 'CLINICAL_WORKFLOW', label: 'Clinical workflow' },
  { value: 'LAB_REPORT', label: 'Lab or report upload' },
  { value: 'NOTIFICATIONS', label: 'WhatsApp or notifications' },
  { value: 'FEATURE_REQUEST', label: 'Feature request' },
  { value: 'OTHER', label: 'Other' },
];

export function SupportLauncher() {
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<SupportCategory>('APPLICATION_BUG');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ticketNumber, setTicketNumber] = useState('');

  useEffect(() => {
    const check = () => { try { const cached = JSON.parse(localStorage.getItem('apexcare_user') || 'null'); setVisible(Boolean(cached?.roles?.length && !cached.roles.includes('PATIENT'))); } catch { setVisible(false); } };
    const expired = () => setVisible(false);
    check();
    window.addEventListener('storage', check);
    window.addEventListener('apexcare:auth-ready', check);
    window.addEventListener('apexcare:auth-expired', expired);
    return () => {
      window.removeEventListener('storage', check);
      window.removeEventListener('apexcare:auth-ready', check);
      window.removeEventListener('apexcare:auth-expired', expired);
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await request<{ id: string; ticketNumber: string }>('/support/tickets', {
        method: 'POST',
        body: JSON.stringify({ category, subject, description }),
      });
      setTicketNumber(result.ticketNumber);
      setSubject('');
      setDescription('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to submit your support request.');
    } finally {
      setBusy(false);
    }
  }

  if (!visible) return null;

  return <>
    <button type="button" className="apex-support-launcher" onClick={() => { setOpen(true); setTicketNumber(''); setError(''); }} aria-label="Contact ApexCare support">
      <Headset size={17} /> <span>Contact support</span>
    </button>
    {open && <div className="apex-support-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="apex-support-dialog" role="dialog" aria-modal="true" aria-labelledby="apex-support-title">
        <button type="button" className="apex-support-close" onClick={() => setOpen(false)} aria-label="Close support form"><X size={18} /></button>
        <div className="apex-support-heading"><span><Headset size={20} /></span><div><h2 id="apex-support-title">Contact ApexCare Support</h2><p>Report a problem or request technical assistance.</p></div></div>
        {ticketNumber ? <div className="apex-support-success"><CheckCircle2 size={24} /><b>Support request submitted</b><span>Your ticket number is {ticketNumber}. The ApexCare team can now review it.</span><button type="button" onClick={() => setOpen(false)}>Done</button></div> : <form onSubmit={submit}>
          <label>Issue category<select value={category} onChange={(event) => setCategory(event.target.value as SupportCategory)}>{categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
          <label>Subject<input required minLength={4} maxLength={160} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Briefly describe the problem" /></label>
          <label>Description<textarea required minLength={10} maxLength={5000} rows={5} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What happened? What did you expect to happen?" /></label>
          <p className="apex-support-privacy">Your account and role are attached automatically. Avoid including patient names, medical records, OTPs or passwords.</p>
          {error && <p className="apex-support-error" role="alert">{error}</p>}
          <button className="apex-support-submit" disabled={busy}><Send size={15} />{busy ? 'Submitting…' : 'Submit support request'}</button>
        </form>}
      </section>
    </div>}
  </>;
}
