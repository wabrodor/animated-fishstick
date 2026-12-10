'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ChevronRight, ClipboardList, FileText, RefreshCw, ShieldAlert, Stethoscope, X } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { clinicalReviewCase, clinicalReviewQueue, decideClinicalReview, fetchClinicPrescriptionImage, patientById } from '@/lib/api';
import type { ClinicalReviewCase, ClinicalReviewDetail, Patient } from '@/types/api';

type Row = { item: ClinicalReviewCase; patient?: Patient };
type Decision = 'APPROVE' | 'REJECT' | 'ESCALATE_TO_APEXCARE';

export default function ClinicalInbox() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ClinicalReviewDetail | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<{ id: string; decision: Decision } | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);

  async function load() {
    setLoading(true); setError(null); setNotice(null);
    try {
      const items = await clinicalReviewQueue();
      const hydrated = await Promise.all(items.slice(0, 30).map(async (item) => {
        try { return { item, patient: await patientById(item.patientId) }; } catch { return { item }; }
      }));
      setRows(hydrated);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load clinical inbox.'); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, []);

  async function openDetails(item: ClinicalReviewCase) {
    if (activeId === item._id && detail && imageUrl) { setActiveId(null); return; }
    if (activeId !== item._id) { setDetail(null); setImageUrl(null); }
    setActiveId(item._id); setDetailsLoading(true); setError(null);
    try {
      const review = detail?.reviewCase._id === item._id ? detail : await clinicalReviewCase(item._id);
      if (detail?.reviewCase._id !== item._id) setDetail(review);
      const image = await fetchClinicPrescriptionImage(item.patientId, item.prescriptionDocumentId);
      setImageUrl(URL.createObjectURL(image));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load review evidence.'); }
    finally { setDetailsLoading(false); }
  }

  async function decide(id: string, decision: Decision) {
    if (decision !== 'APPROVE' && !reason.trim()) { setError('Add a reason before rejecting or escalating this case.'); return; }
    setBusy(id); setError(null);
    try {
      await decideClinicalReview(id, { decision, reason: decision === 'APPROVE' ? undefined : reason.trim() });
      setRows((current) => current.filter((row) => row.item._id !== id));
      setNotice(decision === 'APPROVE' ? 'Medication verification approved.' : decision === 'REJECT' ? 'Medication review rejected with the recorded reason.' : 'Medication review escalated to ApexCare.');
      setPendingDecision(null); setReason(''); setActiveId(null); setDetail(null); setImageUrl(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to update the review.'); }
    finally { setBusy(null); }
  }

  return <Gate><RoleGate allowed={['CLINICIAN']}><Shell title="Clinical inbox" subtitle="Review prescription evidence and proposed medication details before recording a clinical decision.">
    <div className="inbox-hero glass page-enter"><div className="inbox-icon"><Stethoscope size={22}/></div><div><div className="eyebrow">Needs clinical judgment</div><h2>{loading ? 'Checking your inbox…' : `${rows.length} review${rows.length === 1 ? '' : 's'} need attention`}</h2><p>Source prescription images, proposed medication details and prior review events are available before approval, rejection or escalation.</p></div><button type="button" className="secondary icon-button" aria-label="Refresh clinical inbox" onClick={() => void load()} disabled={loading}><RefreshCw size={16} className={loading ? 'spin' : ''}/><span className="desktop-only">Refresh</span></button></div>
    {error && <div className="card glass alert-error page-enter" role="alert"><b>Clinical inbox action needs attention.</b><p>{error}</p><button type="button" className="secondary" onClick={() => void load()}>Retry inbox</button></div>}
    {notice && <div className="card glass page-enter" role="status" aria-live="polite">{notice}</div>}
    {!loading && !error && !rows.length && <div className="card glass empty-state page-enter"><CheckCircle2 size={26}/><b>Your clinical inbox is clear</b><span>No medication review cases are waiting for your decision.</span></div>}
    <div className="inbox-list">{rows.map(({ item, patient }, index) => <article className="card glass review-card page-enter" style={{ animationDelay: `${index * 35}ms` }} key={item._id}>
      <div className="review-priority"><ShieldAlert size={18}/><span>Medication review</span></div>
      <div className="review-main"><div><div className="person"><div className="avatar">{patient ? `${patient.name.first[0]}${patient.name.last?.[0] || ''}` : '?'}</div><div><b>{patient ? `${patient.name.first} ${patient.name.last || ''}` : `Patient ${item.patientId.slice(-6)}`}</b><span>{patient?.medicalRecordNumber || 'Clinical review case'}</span></div></div><p>{item.reason || item.reasonCode?.replaceAll('_', ' ') || 'Prescription requires clinician review.'}</p></div><Link className="review-link" href={`/patients/${item.patientId}`}><span>Open patient</span><ChevronRight size={16}/></Link></div>
      <button type="button" className="secondary" onClick={() => void openDetails(item)} disabled={busy === item._id || detailsLoading && activeId === item._id}>{detailsLoading && activeId === item._id ? 'Loading evidence…' : activeId === item._id && detail && imageUrl ? 'Hide review evidence' : activeId === item._id && detail ? 'Retry source prescription' : 'Review prescription and proposed medicines'}</button>
      {activeId === item._id && <div className="clinical-evidence-panel">
        {detailsLoading && <div className="empty-state compact"><span className="loading-orb"/><b>Loading clinical evidence…</b></div>}
        {detail && <>
          <div className="clinical-document-meta"><FileText size={17}/><div><b>{detail.document?.fileName || 'Prescription document'}</b><span>{detail.document?.clinicalReviewReason || detail.reviewCase.reason || 'Compare the source prescription against the proposed medication fields.'}</span></div></div>
          {imageUrl ? <a href={imageUrl} target="_blank" rel="noreferrer" className="clinical-document-preview-link"><img className="clinical-document-preview" src={imageUrl} alt="Source prescription for medication verification" /></a> : detailsLoading ? <div className="empty-state compact"><b>Loading source prescription…</b></div> : <div className="empty-state compact"><b>Source prescription image could not be loaded.</b><button type="button" className="secondary" onClick={() => void openDetails(item)}>Retry image</button></div>}
          <div className="clinical-candidate-list"><b>Proposed medication details</b>{detail.draft?.medications?.length ? detail.draft.medications.map((medicine, medicineIndex) => <div className="clinical-candidate" key={`${medicineIndex}-${medicine.name}`}><b>{medicine.name}{medicine.strength ? ` · ${medicine.strength}` : ''}</b><span>{[medicine.dose, medicine.route, medicine.frequency, medicine.duration].filter(Boolean).join(' · ') || 'Dose details not supplied'}</span>{medicine.instructions && <small>{medicine.instructions}</small>}</div>) : <p className="muted">No proposed medication candidates are attached.</p>}</div>
          {detail.events.length > 0 && <details className="clinical-audit"><summary>Review history</summary><ul>{detail.events.map((event) => <li key={event._id}>{event.eventType.replaceAll('_', ' ')} · {event.actorType.replaceAll('_', ' ')} · {event.createdAt ? new Date(event.createdAt).toLocaleString() : 'time not recorded'}{event.reason ? ` · ${event.reason}` : ''}</li>)}</ul></details>}
          {pendingDecision?.id === item._id ? <div className="clinical-decision-confirm" role="alertdialog" aria-label="Confirm medication review decision"><p>{pendingDecision.decision === 'APPROVE' ? 'Confirm that you compared the source prescription and proposed medication details.' : pendingDecision.decision === 'REJECT' ? 'Confirm rejection. The reason will be saved in the audit record.' : 'Confirm escalation to ApexCare. Add the reason that requires specialist review.'}</p>{pendingDecision.decision !== 'APPROVE' && <label className="field"><span>{pendingDecision.decision === 'REJECT' ? 'Rejection reason' : 'Escalation reason'}</span><textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>}<div className="review-actions"><button type="button" className="secondary" onClick={() => { setPendingDecision(null); setReason(''); }} disabled={busy === item._id}>Cancel</button><button type="button" className="primary" onClick={() => void decide(item._id, pendingDecision.decision)} disabled={busy === item._id || pendingDecision.decision !== 'APPROVE' && !reason.trim()}>{busy === item._id ? 'Saving…' : 'Confirm decision'}</button></div></div> : <div className="review-actions"><button type="button" className="secondary" disabled={busy === item._id} onClick={() => setPendingDecision({ id: item._id, decision: 'REJECT' })}>Reject</button><button type="button" className="secondary" disabled={busy === item._id} onClick={() => setPendingDecision({ id: item._id, decision: 'ESCALATE_TO_APEXCARE' })}>Escalate</button><button type="button" className="primary" disabled={busy === item._id} onClick={() => setPendingDecision({ id: item._id, decision: 'APPROVE' })}>Approve verification</button></div>}
        </>}
      </div>}
    </article>)}</div>
  </Shell></RoleGate></Gate>;
}
