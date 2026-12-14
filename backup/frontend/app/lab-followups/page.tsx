'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, FileUp, FlaskConical, Phone, RefreshCw, Stethoscope } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { coordinatorLabOrders, uploadLabDocument, uploadPrescription } from '@/lib/api';

type Orders = Awaited<ReturnType<typeof coordinatorLabOrders>>;

export default function LabFollowupsPage() {
  const [orders, setOrders] = useState<Orders>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setLoading(true); setError(null);
    try { setOrders(await coordinatorLabOrders()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load lab follow-ups.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  async function upload(order: Orders[number], file?: File) {
    if (!file) return;
    setBusyId(order._id); setError(null); setNotice(null);
    try {
      if (order.followupKind === 'PRESCRIPTION') {
        if (!order.opdVisitId) throw new Error('The clinician visit link is missing.');
        await uploadPrescription(order.patientId, file, order.opdVisitId);
      } else {
        await uploadLabDocument(order.patientId, file, order.patientReviewId, order._id);
      }
      setOrders((current) => current.filter((item) => item._id !== order._id));
      setNotice(order.followupKind === 'PRESCRIPTION' ? `${file.name} was uploaded and prescription processing has started.` : `${file.name} was linked to the lab order. The report is processing for clinician review.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to upload the lab report.'); }
    finally { setBusyId(null); }
  }

  return <Gate><RoleGate allowed={['CLINIC_COORDINATOR']}><Shell title="Lab follow-ups" subtitle="Coordinate clinician-ordered tests and link the result to its lab order.">
    <div className="lab-followup-toolbar"><Link className="secondary" href="/reviews"><ArrowRight size={15}/> Patient review queue</Link><button className="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Refresh</button></div>
    {error && <div className="card glass alert-error" role="alert"><b>Lab follow-up needs attention</b><p>{error}</p></div>}
    {notice && <div className="card glass inline-feedback" role="status"><CheckCircle2 size={17}/>{notice}</div>}
    {loading && <div className="card glass empty-state"><span className="loading-orb"/><b>Loading lab orders…</b></div>}
    {!loading && !orders.length && <div className="card glass empty-state"><CheckCircle2 size={25}/><b>No lab results are waiting for upload</b><span>New clinician lab orders will appear here.</span></div>}
    <section className="lab-followup-list">{orders.map((order) => <article className="card glass lab-followup-card" key={order._id}>
      <div className="lab-followup-patient"><div className="lab-followup-avatar"><FlaskConical size={20}/></div><div><div className="eyebrow">{order.followupKind === 'PRESCRIPTION' ? 'Prescription handoff' : 'Clinician lab order'} · {order.status.replaceAll('_', ' ')}</div><h2>{order.patient.name}</h2><p>{order.patient.medicalRecordNumber || 'No MRN'} · {order.patient.condition || 'Patient follow-up'} · received {new Date(order.orderedAt).toLocaleString()}</p></div></div>
      {order.tests.length > 0 && <div className="lab-followup-tests" aria-label="Ordered investigations">{order.tests.map((test) => <span key={test}>{test === 'OTHER' ? order.otherTest || 'Other test' : test.replaceAll('_', ' ')}</span>)}</div>}
      {order.encounter && <div className="lab-followup-source"><Stethoscope size={15}/><span>{order.encounter.reason || 'OPD encounter'}{order.encounter.assessment ? ` · ${order.encounter.assessment}` : ''}</span><Link href={`/opd?patientId=${encodeURIComponent(order.patientId)}&visitId=${encodeURIComponent(order.encounter._id)}`}>View OPD <ArrowRight size={14}/></Link></div>}
      <div className="lab-followup-actions">{order.patient.phone && <a className="secondary" href={`tel:${order.patient.phone}`}><Phone size={15}/> Call patient</a>}<label className="primary lab-followup-upload"><FileUp size={16}/>{busyId === order._id ? 'Uploading…' : order.followupKind === 'PRESCRIPTION' ? 'Upload signed prescription' : 'Upload lab result'}<input type="file" accept={order.followupKind === 'PRESCRIPTION' ? 'image/jpeg,image/png,image/webp' : 'application/pdf'} disabled={busyId === order._id} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(order, file); event.currentTarget.value = ''; }}/></label></div>
      <small className="lab-followup-footnote">{order.followupKind === 'PRESCRIPTION' ? 'The prescription will be analyzed and linked to the clinician encounter.' : 'The result will be linked to this order and enter the clinician lab-review workflow.'}{order.patientReviewId ? <> <Link href={`/reviews?reviewId=${encodeURIComponent(order.patientReviewId)}`}>Open originating review <ArrowRight size={12}/></Link></> : null}</small>
    </article>)}</section>
  </Shell></RoleGate></Gate>;
}
