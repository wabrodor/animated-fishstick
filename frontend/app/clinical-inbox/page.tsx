'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ChevronRight, FileText, RefreshCw, ShieldAlert, Stethoscope, UploadCloud } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { clinicalReviewCase, clinicalReviewQueue, decideClinicalReview, fetchClinicPrescriptionImage, patientById, returnClinicalReviewToCoordinator, suggestClinicalReviewMedicationNames } from '@/lib/api';
import ClinicalMedicationIdentityStep from '@/components/ClinicalMedicationIdentityStep';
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
  const [editedMedications, setEditedMedications] = useState<NonNullable<ClinicalReviewDetail['draft']>['medications']>([]);
  const [nameSuggestions, setNameSuggestions] = useState<Array<{ index: number; suggestedName: string; reason: string; confidence: number }>>([]);
  const [suggestionsBusy, setSuggestionsBusy] = useState(false);
  const [returnForCorrection, setReturnForCorrection] = useState(false);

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
      if (detail?.reviewCase._id !== item._id) { setDetail(review); setEditedMedications((review.draft?.medications ?? []).map((medicine) => ({ ...medicine }))); setNameSuggestions([]); }
      const image = await fetchClinicPrescriptionImage(item.patientId, item.prescriptionDocumentId);
      setImageUrl(URL.createObjectURL(image));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load review evidence.'); }
    finally { setDetailsLoading(false); }
  }

  async function decide(id: string, decision: Decision) {
    if (decision !== 'APPROVE' && !reason.trim()) { setError('Add a reason before rejecting or escalating this case.'); return; }
    setBusy(id); setError(null);
    try {
      await decideClinicalReview(id, { decision, reason: decision === 'APPROVE' ? undefined : reason.trim(), ...(decision === 'APPROVE' ? { medications: editedMedications ?? [] } : {}) });
      setPendingDecision(null); setReason('');
      if (decision === 'APPROVE') {
        const refreshed = await clinicalReviewCase(id);
        setDetail(refreshed);
        setEditedMedications((refreshed.draft?.medications ?? []).map((medicine) => ({ ...medicine })));
        setNotice('Prescription transcription verified. Continue to Step 2 to identify each medicine. No medication records have been created yet.');
      } else {
        setRows((current) => current.filter((row) => row.item._id !== id));
        setNotice(decision === 'REJECT' ? 'Medication review rejected with the recorded reason.' : 'Medication review escalated to ApexCare for clinical review.');
        setActiveId(null); setDetail(null); setImageUrl(null);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to update the review.'); }
    finally { setBusy(null); }
  }

  async function returnToCoordinator(id: string) {
    if (reason.trim().length < 10) { setError('Explain what is unreadable or what information must be corrected (at least 10 characters).'); return; }
    setBusy(id); setError(null);
    try {
      await returnClinicalReviewToCoordinator(id, reason.trim());
      setRows((current) => current.filter((row) => row.item._id !== id));
      setNotice('Prescription returned to the clinic coordinator for re-upload. No medication records or catalogue research request were created.');
      setReturnForCorrection(false); setReason(''); setActiveId(null); setDetail(null); setImageUrl(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to return the prescription for correction.'); }
    finally { setBusy(null); }
  }

  async function requestNameSuggestions() {
    if (!activeId) return;
    setSuggestionsBusy(true); setError(null);
    try { const result = await suggestClinicalReviewMedicationNames(activeId); setNameSuggestions(result.suggestions); if (!result.suggestions.length) setNotice('No sufficiently supported spelling suggestions were found. Review the source image and edit manually if needed.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to generate medicine-name suggestions.'); }
    finally { setSuggestionsBusy(false); }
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
          {detail.reviewCase.reviewStage === 'MEDICINE_IDENTITY_REVIEW' && detail.draft?._id ? <ClinicalMedicationIdentityStep
            key={detail.reviewCase._id}
            caseId={detail.reviewCase._id}
            patientId={detail.reviewCase.patientId}
            documentId={detail.reviewCase.prescriptionDocumentId}
            draftId={detail.draft._id}
            medications={detail.draft.medications ?? []}
            onCompleted={() => { setRows((current) => current.filter((row) => row.item._id !== item._id)); }}
            onReturned={() => { setRows((current) => current.filter((row) => row.item._id !== item._id)); setNotice('Prescription returned to the clinic coordinator for re-upload.'); setActiveId(null); setDetail(null); setImageUrl(null); }}
          /> : <>
            <div className="clinical-candidate-list">
              <div className="section-head"><b>Step 1 — Verify prescription transcription</b><button type="button" className="secondary" onClick={() => void requestNameSuggestions()} disabled={suggestionsBusy || !editedMedications?.length}>{suggestionsBusy ? 'Suggesting…' : 'AI spelling suggestions'}</button></div>
              <p className="muted">Compare every extracted field with the original prescription. Correct the transcription here. If the source is unreadable or the prescribed dose cannot be established, return it to the clinic coordinator for a clearer re-upload.</p>
              {editedMedications?.length ? editedMedications.map((medicine, medicineIndex) => { const suggestion = nameSuggestions.find((item) => item.index === medicineIndex); return <div className="clinical-candidate clinical-candidate-edit" key={`${medicineIndex}-${medicine.name}`}>
                <label className="field"><span>Medicine name / brand</span><input value={medicine.name} maxLength={160} onChange={(event) => setEditedMedications((current) => (current ?? []).map((item, index) => index === medicineIndex ? { ...item, name: event.target.value } : item))}/></label>
                {suggestion && <div className="clinical-name-suggestion"><div><b>Suggestion: {suggestion.suggestedName}</b><small>{suggestion.reason} · AI confidence {Math.round(suggestion.confidence * 100)}%</small></div><button type="button" className="secondary compact-action" onClick={() => setEditedMedications((current) => (current ?? []).map((item, index) => index === medicineIndex ? { ...item, name: suggestion.suggestedName } : item))}>Use suggestion</button></div>}
                <div className="clinical-medication-edit-grid">
                  {(['strength','dose','frequency','duration','route','instructions'] as const).map((field) => <label className="field" key={field}><span>{{strength:'Strength',dose:'Dose',frequency:'Schedule / frequency',duration:'Duration',route:'Route (if documented)',instructions:'Instructions'}[field]}</span><input value={medicine[field] ?? ''} maxLength={field === 'instructions' ? 500 : 100} onChange={(event) => setEditedMedications((current) => (current ?? []).map((item, index) => index === medicineIndex ? { ...item, [field]: event.target.value } : item))}/></label>)}
                </div>
                {medicine.sourceText && <small className="muted">Original OCR evidence: {medicine.sourceText}</small>}
              </div>; }) : <p className="muted">No proposed medication candidates are attached.</p>}
            </div>
            {detail.events.length > 0 && <details className="clinical-audit"><summary>Review history</summary><ul>{detail.events.map((event) => <li key={event._id}>{event.eventType.replaceAll('_', ' ')} · {event.actorType.replaceAll('_', ' ')} · {event.createdAt ? new Date(event.createdAt).toLocaleString() : 'time not recorded'}{event.reason ? ` · ${event.reason}` : ''}{event.medicationEdits?.map((change) => <div key={`${event._id}-${change.index}`}><small>Medicine {change.index + 1}: {String(change.before?.name || '—')} → {String(change.after?.name || '—')}{change.before?.strength || change.after?.strength ? ` · ${String(change.before?.strength || '—')} → ${String(change.after?.strength || '—')}` : ''}</small></div>)}</li>)}</ul></details>}
            {returnForCorrection ? <div className="clinical-decision-confirm" role="alertdialog" aria-label="Return prescription to coordinator"><p><b>Return for correction / re-upload</b></p><p>The coordinator will receive the case and must upload a clearer prescription or correct source document. Medication records will not be created.</p><label className="field"><span>What is unreadable or missing?</span><textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></label><div className="review-actions"><button type="button" className="secondary" onClick={() => { setReturnForCorrection(false); setReason(''); }} disabled={busy === item._id}>Cancel</button><button type="button" className="primary" onClick={() => void returnToCoordinator(item._id)} disabled={busy === item._id || reason.trim().length < 10}>{busy === item._id ? 'Returning…' : 'Return to clinic coordinator'}</button></div></div> : pendingDecision?.id === item._id ? <div className="clinical-decision-confirm" role="alertdialog" aria-label="Confirm medication review decision"><p>{pendingDecision.decision === 'APPROVE' ? 'Confirm that you compared the source prescription and proposed medication details. This completes Step 1 only; Step 2 will follow.' : pendingDecision.decision === 'REJECT' ? 'Confirm rejection. The reason will be saved in the audit record.' : 'Confirm escalation to ApexCare. Add the reason that requires specialist review.'}</p>{pendingDecision.decision !== 'APPROVE' && <label className="field"><span>{pendingDecision.decision === 'REJECT' ? 'Rejection reason' : 'Escalation reason'}</span><textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>}<div className="review-actions"><button type="button" className="secondary" onClick={() => { setPendingDecision(null); setReason(''); }} disabled={busy === item._id}>Cancel</button><button type="button" className="primary" onClick={() => void decide(item._id, pendingDecision.decision)} disabled={busy === item._id || pendingDecision.decision !== 'APPROVE' && !reason.trim()}>{busy === item._id ? 'Saving…' : pendingDecision.decision === 'APPROVE' ? 'Verify prescription & continue' : 'Confirm decision'}</button></div></div> : <div className="review-actions"><button type="button" className="secondary" disabled={busy === item._id} onClick={() => setReturnForCorrection(true)}><UploadCloud size={15}/> Return for re-upload</button><button type="button" className="secondary" disabled={busy === item._id} onClick={() => setPendingDecision({ id: item._id, decision: 'REJECT' })}>Reject</button><button type="button" className="secondary" disabled={busy === item._id} onClick={() => setPendingDecision({ id: item._id, decision: 'ESCALATE_TO_APEXCARE' })}>Escalate</button><button type="button" className="primary" disabled={busy === item._id || !(editedMedications ?? []).length || (editedMedications ?? []).some((medicine) => !medicine.dose?.trim())} onClick={() => setPendingDecision({ id: item._id, decision: 'APPROVE' })}>Verify prescription & continue to Step 2</button></div>}
          </>}
        </>}
      </div>}
    </article>)}</div>
  </Shell></RoleGate></Gate>;
}
