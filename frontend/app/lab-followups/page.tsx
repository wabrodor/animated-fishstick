'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, CircleAlert, CircleCheck, FileUp, FlaskConical, LoaderCircle, Phone, RefreshCw, Sparkles, Stethoscope } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { coordinatorLabOrders, labDocuments, uploadLabDocument, uploadPrescription } from '@/lib/api';
import type { LabDocument } from '@/types/api';

type Orders = Awaited<ReturnType<typeof coordinatorLabOrders>>;
type TrackedUpload = {
  key: string;
  patientId: string;
  patientName: string;
  fileName: string;
  documentId: string;
  document?: LabDocument;
  state: 'PROCESSING' | 'COMPLETED' | 'FAILED';
};

function uploadProgress(document?: LabDocument) {
  if (!document) return { state: 'PROCESSING' as const, percent: 12, label: 'Uploading report', detail: 'Sending the PDF securely. Please wait.' };
  if (document.extractionStatus === 'FAILED' || document.structuringStatus === 'FAILED') {
    return { state: 'FAILED' as const, percent: 100, label: 'We could not finish processing this report', detail: 'The report is uploaded, but the test results could not be prepared. Open Patient 360 to review or retry it.' };
  }
  if (document.interpretationStatus === 'FAILED') {
    return { state: 'FAILED' as const, percent: 100, label: 'Lab results are ready, but the AI summary needs attention', detail: 'The extracted test results are saved. A clinician can still review them in Patient 360.' };
  }
  if (document.structuringStatus === 'COMPLETED') {
    if (document.interpretationStatus === 'PROCESSING') {
      return { state: 'PROCESSING' as const, percent: 88, label: 'Preparing the clinician summary', detail: 'The test results are ready. The clinical summary is being prepared.' };
    }
    return { state: 'COMPLETED' as const, percent: 100, label: 'Report ready for clinician review', detail: document.interpretationStatus === 'NOT_STARTED' ? 'The test values have been extracted and are ready for clinician review.' : 'The report has been processed successfully.' };
  }
  if (document.extractionStatus === 'COMPLETED') {
    return { state: 'PROCESSING' as const, percent: document.structuringStatus === 'PROCESSING' ? 68 : 52, label: 'Organising the test results', detail: 'The report has been read. We are preparing the results for review.' };
  }
  return { state: 'PROCESSING' as const, percent: document.extractionStatus === 'PROCESSING' ? 34 : 18, label: 'Reading the uploaded report', detail: 'Your report is being checked. This may take a short time.' };
}

export default function LabFollowupsPage() {
  const [orders, setOrders] = useState<Orders>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [trackedUploads, setTrackedUploads] = useState<TrackedUpload[]>([]);

  async function load() {
    setLoading(true); setError(null);
    try { setOrders(await coordinatorLabOrders()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load lab follow-ups.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  // Check the saved report status every few seconds while a recent upload is processing.
  useEffect(() => {
    if (!trackedUploads.some((item) => item.state === 'PROCESSING')) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const patientIds = [...new Set(trackedUploads.filter((item) => item.state === 'PROCESSING').map((item) => item.patientId))];
      const results = await Promise.all(patientIds.map(async (patientId) => {
        try { return [patientId, await labDocuments(patientId)] as const; }
        catch { return [patientId, [] as LabDocument[]] as const; }
      }));
      if (cancelled) return;
      const documentsByPatient = new Map(results);
      setTrackedUploads((current) => current.map((item) => {
        if (item.state !== 'PROCESSING') return item;
        const document = documentsByPatient.get(item.patientId)?.find((candidate) => candidate._id === item.documentId);
        if (!document) return item;
        const progress = uploadProgress(document);
        return { ...item, document, state: progress.state };
      }));
    }, 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [trackedUploads]);

  async function upload(order: Orders[number], file?: File) {
    if (!file) return;
    setBusyId(order._id); setError(null); setNotice(null);
    try {
      if (order.followupKind === 'PRESCRIPTION') {
        if (!order.opdVisitId) throw new Error('The clinician visit link is missing.');
        await uploadPrescription(order.patientId, file, order.opdVisitId);
        setNotice(`${file.name} was uploaded. Prescription review has started.`);
      } else {
        const uploaded = await uploadLabDocument(order.patientId, file, order.patientReviewId, order._id);
        setTrackedUploads((current) => [{
          key: `${order._id}-${uploaded.document._id}`,
          patientId: order.patientId,
          patientName: order.patient.name,
          fileName: file.name,
          documentId: uploaded.document._id,
          document: uploaded.document,
          state: 'PROCESSING' as const,
        }, ...current].slice(0, 6));
        setNotice('Report uploaded. You can follow its progress below.');
      }
      setOrders((current) => current.filter((item) => item._id !== order._id));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to upload the lab report.'); }
    finally { setBusyId(null); }
  }

  return <Gate><RoleGate allowed={['CLINIC_COORDINATOR']}><Shell title="Lab follow-ups" subtitle="Coordinate clinician-ordered tests and link the result to its lab order.">
    <div className="lab-followup-toolbar"><Link className="secondary" href="/reviews"><ArrowRight size={15}/> Patient review queue</Link><button className="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Refresh</button></div>
    {error && <div className="card glass alert-error" role="alert"><b>Lab follow-up needs attention</b><p>{error}</p></div>}
    {notice && <div className="card glass inline-feedback" role="status"><CheckCircle2 size={17}/>{notice}</div>}
    {busyId && <div className="card glass lab-upload-progress is-processing" role="status" aria-live="polite">
      <div className="lab-upload-progress-heading"><span className="lab-upload-progress-icon"><LoaderCircle size={18} className="spin" /></span><div><b>Uploading report</b><small>Please wait while the PDF is uploaded.</small></div><span className="lab-upload-progress-percent">Uploading</span></div>
      <div className="lab-upload-progress-track is-indeterminate"><span /></div>
    </div>}
    {!!trackedUploads.length && <section className="lab-upload-tracker" aria-label="Recent report uploads">
      <div className="lab-upload-tracker-heading"><div><div className="eyebrow">Recent uploads</div><h2>Report processing</h2></div><span>{trackedUploads.length} {trackedUploads.length === 1 ? 'report' : 'reports'}</span></div>
      {trackedUploads.map((item) => {
        const progress = uploadProgress(item.document);
        return <article className={`card glass lab-upload-progress ${progress.state.toLowerCase()}`} key={item.key} role={progress.state === 'FAILED' ? 'alert' : 'status'} aria-live="polite">
          <div className="lab-upload-progress-heading">
            <span className="lab-upload-progress-icon">
              {progress.state === 'COMPLETED' ? <CircleCheck size={19} /> : progress.state === 'FAILED' ? <CircleAlert size={19} /> : <Sparkles size={18} />}
            </span>
            <div><b>{item.fileName}</b><small>{item.patientName} · {progress.label}</small></div>
            <span className="lab-upload-progress-percent">{progress.state === 'COMPLETED' ? 'Done' : progress.state === 'FAILED' ? 'Needs attention' : 'Processing'}</span>
          </div>
          <div className={`lab-upload-progress-track ${progress.state === 'PROCESSING' ? 'is-active' : ''}`}><span style={{ width: `${progress.percent}%` }} /></div>
          <p className="lab-upload-progress-detail">{progress.detail}</p>
        </article>;
      })}
    </section>}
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
