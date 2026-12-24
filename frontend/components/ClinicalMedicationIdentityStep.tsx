'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, CircleHelp, Loader2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import {
  completeClinicalIdentityReview,
  confirmClinicalReviewMedicine,
  finalizeMedicationDraft,
  matchClinicalReviewMedicine,
  requestClinicalCatalogueResearch,
  updateClinicalReviewMedicine,
  returnClinicalReviewToCoordinator,
  type MedicineCatalogueCandidate,
} from '@/lib/api';
import type { MedicationDraft } from '@/types/api';

type MedicationDraftItem = NonNullable<MedicationDraft['medications']>[number];
type MatchState = { candidates: MedicineCatalogueCandidate[]; suggestions: Array<{ suggestedName: string; reason: string; confidence: number }>; notice?: string; loading?: boolean; error?: string };

type Props = {
  caseId: string;
  patientId: string;
  documentId: string;
  draftId: string;
  medications: MedicationDraftItem[];
  onCompleted: () => void;
  onReturned: () => void;
};

function errorDetails(error: unknown) {
  const value = error as Error & { warnings?: string[]; code?: string };
  return { message: value?.message || 'The request could not be completed.', warnings: value?.warnings ?? [], code: value?.code };
}

export default function ClinicalMedicationIdentityStep({ caseId, patientId, documentId, draftId, medications: initial, onCompleted, onReturned }: Props) {
  const [items, setItems] = useState<MedicationDraftItem[]>(initial);
  const [matches, setMatches] = useState<Record<string, MatchState>>({});
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [warningItem, setWarningItem] = useState<string | null>(null);
  const [warningCandidateId, setWarningCandidateId] = useState<string | null>(null);
  const [warningNote, setWarningNote] = useState('');
  const [researchItem, setResearchItem] = useState<string | null>(null);
  const [researchReason, setResearchReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [returnOpen, setReturnOpen] = useState(false);

  const completedCount = useMemo(() => items.filter((item) => ['CONFIRMED', 'RESEARCH_REQUESTED'].includes(item.catalogueIdentity?.status ?? '')).length, [items]);
  const ready = items.length > 0 && items.every((item) => Boolean(item.dose?.trim()) && ['CONFIRMED', 'RESEARCH_REQUESTED'].includes(item.catalogueIdentity?.status ?? ''));

  async function runMatch(item: MedicationDraftItem) {
    const medicationId = item._id;
    if (!medicationId) return;
    setMatches((current) => ({ ...current, [medicationId]: { ...(current[medicationId] ?? { candidates: [], suggestions: [] }), loading: true, error: undefined } }));
    try {
      const result = await matchClinicalReviewMedicine(caseId, medicationId);
      setMatches((current) => ({ ...current, [medicationId]: { candidates: result.candidates, suggestions: result.suggestions, notice: result.notice, loading: false } }));
    } catch (cause) {
      setMatches((current) => ({ ...current, [medicationId]: { candidates: [], suggestions: [], loading: false, error: errorDetails(cause).message } }));
    }
  }

  useEffect(() => {
    let active = true;
    (async () => {
      const results = await Promise.all(initial.map(async (item) => {
        if (!item._id) return null;
        try {
          const result = await matchClinicalReviewMedicine(caseId, item._id);
          return { id: item._id, state: { candidates: result.candidates, suggestions: result.suggestions, notice: result.notice } as MatchState };
        } catch (cause) {
          return { id: item._id, state: { candidates: [], suggestions: [], error: errorDetails(cause).message } as MatchState };
        }
      }));
      if (active) setMatches(Object.fromEntries(results.filter(Boolean).map((item) => [item!.id, item!.state])));
    })();
    return () => { active = false; };
  }, [caseId]);

  function edit(id: string, field: keyof MedicationDraftItem, value: string) {
    setItems((current) => current.map((item) => item._id === id ? { ...item, [field]: value, catalogueIdentity: { status: 'PENDING_CONFIRMATION' } } : item));
    setMatches((current) => ({ ...current, [id]: { candidates: [], suggestions: [], notice: 'Save the edited text and rerun matching before confirming a candidate.' } }));
    if (warningItem === id) { setWarningItem(null); setWarningCandidateId(null); setWarningNote(''); }
  }

  async function saveAndMatch(item: MedicationDraftItem) {
    if (!item._id) return;
    setBusyItem(item._id); setError(null); setNotice(null); setWarningItem(null);
    try {
      const { _id, name, strength, dose, route, frequency, duration, instructions } = item;
      await updateClinicalReviewMedicine(caseId, _id, { name, strength, dose, route, frequency, duration, instructions });
      setItems((current) => current.map((entry) => entry._id === _id ? { ...entry, catalogueIdentity: { status: 'PENDING_CONFIRMATION' } } : entry));
      await runMatch(item);
      setNotice(`Catalogue matching rerun for ${name}. No identity was automatically confirmed.`);
    } catch (cause) { setError(errorDetails(cause).message); }
    finally { setBusyItem(null); }
  }

  async function confirm(item: MedicationDraftItem, candidate: MedicineCatalogueCandidate, acknowledgeWarnings = false) {
    if (!item._id) return;
    setBusyItem(item._id); setError(null);
    try {
      await confirmClinicalReviewMedicine(caseId, item._id, { catalogueId: candidate.catalogueId, acknowledgeWarnings, note: warningNote.trim() || undefined });
      setItems((current) => current.map((entry) => entry._id === item._id ? { ...entry, catalogueIdentity: { status: 'CONFIRMED', medicineCatalogueId: candidate.catalogueId, brandName: candidate.brandName } } : entry));
      setWarningItem(null); setWarningCandidateId(null); setWarningNote(''); setNotice(`${candidate.brandName} confirmed for ${item.name}.`);
    } catch (cause) {
      const details = errorDetails(cause);
      if (details.warnings.length && !['MEDICINE_IDENTITY_HARD_MISMATCH', 'DISCONTINUED_MEDICINE_CANNOT_CONFIRM'].includes(details.code ?? '')) {
        setWarningItem(item._id); setWarningCandidateId(candidate.catalogueId); setNotice(`Review the identity warnings for ${candidate.brandName}.`);
        setMatches((current) => ({ ...current, [item._id!]: { ...(current[item._id!] ?? { candidates: [], suggestions: [] }), error: details.warnings.join(', ') } }));
      } else setError(details.warnings.length ? `${details.message} ${details.warnings.join(', ')}` : details.message);
    } finally { setBusyItem(null); }
  }

  async function requestResearch(item: MedicationDraftItem) {
    if (!item._id || researchReason.trim().length < 10) return;
    setBusyItem(item._id); setError(null);
    try {
      const { name, strength, dose, route, frequency, duration, instructions } = item;
      await updateClinicalReviewMedicine(caseId, item._id, { name, strength, dose, route, frequency, duration, instructions });
      await requestClinicalCatalogueResearch(caseId, item._id, researchReason.trim());
      setItems((current) => current.map((entry) => entry._id === item._id ? { ...entry, catalogueIdentity: { status: 'RESEARCH_REQUESTED' } } : entry));
      setResearchItem(null); setResearchReason(''); setNotice(`Catalogue research requested for ${item.name}. The medicine will remain visible as unresolved until a clinician confirms a published candidate.`);
    } catch (cause) { setError(errorDetails(cause).message); }
    finally { setBusyItem(null); }
  }

  async function returnForReupload() {
    if (returnReason.trim().length < 10) { setError('Explain what is unreadable or which prescribed detail cannot be established (at least 10 characters).'); return; }
    setFinishing(true); setError(null);
    try {
      await returnClinicalReviewToCoordinator(caseId, returnReason.trim());
      onReturned();
    } catch (cause) { setError(errorDetails(cause).message); }
    finally { setFinishing(false); }
  }

  async function finish() {
    setFinishing(true); setError(null); setNotice(null);
    try {
      await completeClinicalIdentityReview(caseId);
      onCompleted();
      try {
        await finalizeMedicationDraft(patientId, documentId, draftId);
        setCompleted(true);
        setNotice('Prescription verified and medication records created. Unmatched medicines remain visible for follow-up.');
      } catch (cause) {
        setCompleted(true);
        setError(`Prescription review is complete, but medication records could not be finalized automatically: ${errorDetails(cause).message} Open the patient record and retry finalization.`);
      }
    } catch (cause) { setError(errorDetails(cause).message); }
    finally { setFinishing(false); }
  }

  return <section className="clinical-identity-step">
    <div className="clinical-identity-heading">
      <div><div className="eyebrow">Step 2 of 2</div><h3>Identify each medicine</h3><p>Match the verified prescription entries to the local catalogue. AI spelling suggestions help retrieve candidates; only you can confirm a medicine identity.</p></div>
      <div className="clinical-identity-progress"><b>{completedCount}/{items.length}</b><span>items resolved</span></div>
    </div>
    {error && <div className="alert alert-error" role="alert"><b>Action needs attention</b><p>{error}</p></div>}
    {notice && <div className="alert" role="status">{notice}</div>}
    <div className="clinical-identity-return"><div><b>Prescription source is unclear?</b><small>If the source cannot establish the prescribed medicine or dose, do not guess or continue. Return it to the clinic coordinator for a clearer upload.</small></div><button type="button" className="secondary" disabled={finishing || completed} onClick={() => setReturnOpen((value) => !value)}>Return for re-upload</button></div>
    {returnOpen && <div className="clinical-identity-warning-panel"><b>Return prescription to clinic coordinator</b><label className="field"><span>Unreadable or missing information</span><textarea rows={3} value={returnReason} onChange={(event) => setReturnReason(event.target.value)} maxLength={1000} placeholder="Example: Dose is obscured by a fold; please upload a clearer prescription image."/></label><div className="review-actions"><button type="button" className="secondary" onClick={() => { setReturnOpen(false); setReturnReason(''); }}>Cancel</button><button type="button" className="primary" disabled={finishing || returnReason.trim().length < 10} onClick={() => void returnForReupload()}>{finishing ? 'Returning…' : 'Confirm return for re-upload'}</button></div></div>}
    {items.map((item, index) => {
      const id = item._id || String(index);
      const match = matches[id];
      const status = item.catalogueIdentity?.status ?? 'PENDING_CONFIRMATION';
      const isBusy = busyItem === id;
      return <article className="clinical-identity-card" key={id}>
        <header><div><span className="clinical-identity-index">{index + 1}</span><div><b>{item.name || 'Unnamed medicine'}</b><small>{item.strength || 'Strength not recorded'} · Dose: {item.dose || 'Not established'}</small></div></div><span className={`clinical-identity-status ${status.toLowerCase()}`}>{status === 'CONFIRMED' ? 'Identity confirmed' : status === 'RESEARCH_REQUESTED' ? 'Research requested' : 'Needs identification'}</span></header>
        <div className="clinical-identity-edit-grid">
          {(['name','strength','dose','route','frequency','duration'] as const).map((field) => <label className="field" key={field}><span>{{ name: 'Medicine as prescribed', strength: 'Strength', dose: 'Prescribed dose', route: 'Route', frequency: 'Frequency', duration: 'Duration' }[field]}</span><input value={item[field] ?? ''} onChange={(event) => edit(id, field, event.target.value)} maxLength={field === 'name' ? 160 : 80}/></label>)}
        </div>
        <div className="clinical-identity-toolbar"><button className="secondary" type="button" onClick={() => void saveAndMatch(item)} disabled={isBusy || !item.name.trim()}><RefreshCw size={14}/>{isBusy ? 'Searching…' : 'Save changes & rerun matching'}</button><span className="muted">Original OCR: {item.sourceText || 'Not available'}</span></div>
        {match?.loading && <div className="clinical-identity-loading"><Loader2 size={16} className="spin"/> Searching the local medicine catalogue…</div>}
        {match?.error && <div className="alert alert-error" role="alert">{match.error}</div>}
        {match?.suggestions?.length ? <div className="clinical-identity-suggestions"><div><b><CircleHelp size={15}/> AI spelling suggestion</b><p>Use only after checking the source prescription. This suggestion changes text, not medicine identity.</p></div>{match.suggestions.map((suggestion, suggestionIndex) => <button key={`${suggestion.suggestedName}-${suggestionIndex}`} type="button" className="clinical-identity-suggestion" onClick={() => { edit(id, 'name', suggestion.suggestedName); setNotice('Suggested spelling applied locally. Save changes and rerun matching to retrieve new catalogue candidates.'); }}><span><b>{suggestion.suggestedName}</b><small>{suggestion.reason} · {Math.round(suggestion.confidence * 100)}% confidence</small></span><span>Apply</span></button>)}</div> : null}
        {match?.candidates?.length ? <div className="clinical-identity-candidates"><b>Catalogue candidates</b>{match.candidates.map((candidate) => <div className="clinical-identity-candidate" key={candidate.catalogueId}><div><b>{candidate.brandName}</b><small>{candidate.dosageForm || 'Dosage form not recorded'}{candidate.releaseType ? ` · ${candidate.releaseType}` : candidate.dosageForm ? '' : ' · Verify formulation against source'}{candidate.manufacturerName ? ` · ${candidate.manufacturerName}` : ''}</small>{!candidate.dosageForm && candidate.productType ? <small>Catalogue product category: {candidate.productType} (not a dosage form)</small> : null}<small>{candidate.ingredients.map((ingredient) => `${ingredient.ingredientName} ${ingredient.strengthText || ''}`.trim()).join(' + ') || 'Ingredient information unavailable'}</small><small>Match: {candidate.matchLevel} · {Math.round(candidate.score)} · {candidate.matchReasons.join(' · ')}</small>{candidate.discontinued && <span className="clinical-identity-warning"><AlertTriangle size={13}/> Discontinued — cannot be confirmed</span>}</div><button type="button" className="primary compact-action" onClick={() => void confirm(item, candidate)} disabled={isBusy || candidate.discontinued || status !== 'PENDING_CONFIRMATION'}>Confirm identity</button></div>)}</div> : !match?.loading && <div className="clinical-identity-no-match"><Search size={16}/><span>No reliable catalogue candidate is available yet. You can request research by ApexCare.</span></div>}
        {warningItem === id && <div className="clinical-identity-warning-panel"><b><AlertTriangle size={15}/> Review warnings before confirmation</b><p>{match?.error}</p><label className="field"><span>Clinical rationale (required)</span><textarea rows={2} value={warningNote} onChange={(event) => setWarningNote(event.target.value)} maxLength={500}/></label><button type="button" className="primary" disabled={isBusy || warningNote.trim().length < 10 || !warningCandidateId || !match?.candidates?.length} onClick={() => { const candidate = match?.candidates.find((entry) => entry.catalogueId === warningCandidateId); if (candidate) void confirm(item, candidate, true); }}>Acknowledge and confirm selected candidate</button><button type="button" className="secondary" onClick={() => { setWarningItem(null); setWarningCandidateId(null); setWarningNote(''); }}>Cancel</button></div>}
        {status === 'RESEARCH_REQUESTED' ? <div className="clinical-identity-resolved"><CheckCircle2 size={16}/> Research request submitted. Identity remains unresolved pending catalogue publication and clinician confirmation.</div> : status === 'CONFIRMED' ? <div className="clinical-identity-resolved"><ShieldCheck size={16}/> Confirmed catalogue identity: {item.catalogueIdentity?.brandName || 'Selected product'}.</div> : <div className="clinical-identity-research"><button className="secondary" type="button" onClick={() => { setResearchItem(researchItem === id ? null : id); setResearchReason('No reliable catalogue product could be identified from the available candidates.'); }} disabled={isBusy}>Request new medicine catalogue research</button>{researchItem === id && <div className="clinical-identity-research-form"><label className="field"><span>Why is catalogue research needed?</span><textarea rows={3} value={researchReason} onChange={(event) => setResearchReason(event.target.value)} maxLength={1000}/></label><button className="primary" type="button" disabled={isBusy || researchReason.trim().length < 10} onClick={() => void requestResearch(item)}>{isBusy ? 'Submitting…' : 'Submit research request'}</button></div>}</div>}
      </article>;
    })}
    <div className="clinical-identity-footer"><div><b>{completedCount} of {items.length} medicines resolved</b><small>Every medicine needs a confirmed identity or catalogue research request. Every prescribed dose must be established.</small></div><button className="primary" type="button" disabled={!ready || finishing || completed} onClick={() => void finish()}>{finishing ? 'Finalizing…' : completed ? 'Review completed' : 'Complete verification & add medicines'}</button></div>
    {completed && <div className="alert" role="status"><CheckCircle2 size={16}/> Medication verification workflow completed. <Link href={`/patients/${patientId}`}>Open Patient 360</Link>.</div>}
  </section>;
}
