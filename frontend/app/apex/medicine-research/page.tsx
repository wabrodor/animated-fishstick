'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ClipboardList, FlaskConical, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexMedicineCatalogueResearchQueue, claimApexMedicineResearch, me, publishApexMedicineResearch, submitApexMedicineResearch, rejectApexMedicineResearch, type MedicineCatalogueResearchRequest } from '@/lib/api';
import type { Role } from '@/types/api';

type IngredientLine = { ingredientName: string; strengthText: string };

export default function ApexMedicineResearchPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR', 'APEXCARE_SPECIALIST']}><MedicineResearchWorkspace /></ApexRoleGate></Gate>;
}

function MedicineResearchWorkspace() {
  const [items, setItems] = useState<MedicineCatalogueResearchRequest[]>([]);
  const [role, setRole] = useState<Role | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [researchNotes, setResearchNotes] = useState('');
  const [brandName, setBrandName] = useState('');
  const [manufacturerName, setManufacturerName] = useState('');
  const [dosageForm, setDosageForm] = useState('');
  const [releaseType, setReleaseType] = useState('');
  const [ingredientsText, setIngredientsText] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceNotes, setSourceNotes] = useState('');
  const [rejectingItem, setRejectingItem] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setItems(await apexMedicineCatalogueResearchQueue()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load medicine research requests.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); me().then((user) => setRole(user.roles.includes('APEXCARE_SPECIALIST') ? 'APEXCARE_SPECIALIST' : user.roles.includes('APEXCARE_COORDINATOR') ? 'APEXCARE_COORDINATOR' : null)).catch(() => {}); }, [load]);

  async function claim(item: MedicineCatalogueResearchRequest) {
    setBusy(item._id); setError(null);
    try {
      const claimed = await claimApexMedicineResearch(item._id);
      setItems((current) => current.map((entry) => entry._id === item._id ? claimed : entry));
      setExpanded(item._id); setBrandName(item.requestedName); setResearchNotes(item.reason || ''); setNotice('Research request claimed. Verify product composition and source evidence before submitting.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to claim this request.'); }
    finally { setBusy(null); }
  }

  function parseIngredients(): IngredientLine[] {
    return ingredientsText.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
      const [ingredientName, ...strengthParts] = line.split('|');
      return { ingredientName: ingredientName.trim(), strengthText: strengthParts.join('|').trim() };
    });
  }

  async function submitResearch(item: MedicineCatalogueResearchRequest) {
    const ingredients = parseIngredients();
    if (!researchNotes.trim() || !brandName.trim() || !dosageForm.trim() || !ingredients.length || !sourceLabel.trim() || (!sourceUrl.trim() && !sourceNotes.trim())) {
      setError('Complete research notes, product name, dosage form, at least one ingredient and a verifiable evidence source.'); return;
    }
    if (ingredients.some((ingredient) => !ingredient.ingredientName || !ingredient.strengthText)) { setError('Enter each ingredient as “Ingredient name | strength”.'); return; }
    setBusy(item._id); setError(null);
    try {
      const updated = await submitApexMedicineResearch(item._id, {
        researchNotes: researchNotes.trim(),
        proposedProduct: { brandName: brandName.trim(), manufacturerName: manufacturerName.trim() || undefined, dosageForm: dosageForm.trim(), releaseType: releaseType.trim() || undefined, ingredients },
        evidenceSources: [{ label: sourceLabel.trim(), url: sourceUrl.trim() || undefined, notes: sourceNotes.trim() || undefined }],
      });
      setItems((current) => current.map((entry) => entry._id === item._id ? updated : entry));
      setExpanded(null); setNotice('Research submitted for independent catalogue approval. The medicine has not yet been published.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to submit research findings.'); }
    finally { setBusy(null); }
  }

  async function publish(item: MedicineCatalogueResearchRequest) {
    setBusy(item._id); setError(null);
    try {
      await publishApexMedicineResearch(item._id);
      setItems((current) => current.map((entry) => entry._id === item._id ? { ...entry, status: 'PUBLISHED' } : entry));
      setNotice('Catalogue entry published. It is available as a candidate, but the original clinician must still confirm identity for the patient.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to publish catalogue product.'); }
    finally { setBusy(null); }
  }

  async function reject(item: MedicineCatalogueResearchRequest) {
    if (rejectReason.trim().length < 10) { setError('Provide a specific reason for rejecting the proposed catalogue entry.'); return; }
    setBusy(item._id); setError(null);
    try {
      const updated = await rejectApexMedicineResearch(item._id, rejectReason.trim());
      setItems((current) => current.map((entry) => entry._id === item._id ? updated : entry));
      setRejectingItem(null); setRejectReason('');
      setNotice('Catalogue proposal rejected with an audit reason. The requesting clinician has been notified.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to reject catalogue proposal.'); }
    finally { setBusy(null); }
  }

  const openCount = items.filter((item) => item.status === 'OPEN').length;
  const claimedCount = items.filter((item) => item.status === 'CLAIMED').length;
  const approvalCount = items.filter((item) => item.status === 'PENDING_APPROVAL').length;

  return <ApexShell title="Medicine catalogue research" subtitle="Resolve unmatched prescription medicines through evidence-backed research and controlled catalogue publication.">
    <section className="apex-nutrition-hero glass page-enter"><span className="apex-nutrition-hero-icon"><FlaskConical size={21}/></span><div><div className="eyebrow">Catalogue quality workflow</div><h2>Research medicines that the local catalogue cannot identify</h2><p>Clinician requests stay separate from general clinical escalation. Coordinators research products; an authorized specialist approves publication. A newly published product is only a candidate until the treating clinician confirms it.</p></div><button type="button" className="secondary icon-button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/>Refresh</button></section>
    <section className="apex-nutrition-summary"><article className="card glass"><span><ClipboardList size={17}/></span><small>New requests</small><strong>{loading ? '—' : openCount}</strong></article><article className="card glass"><span><Search size={17}/></span><small>Being researched</small><strong>{loading ? '—' : claimedCount}</strong></article><article className="card glass"><span><ShieldCheck size={17}/></span><small>Awaiting approval</small><strong>{loading ? '—' : approvalCount}</strong></article></section>
    {error && <div className="alert alert-error" role="alert"><b>Research action needs attention</b><p>{error}</p></div>}
    {notice && <div className="alert" role="status">{notice}</div>}
    <section className="card glass apex-nutrition-list-panel page-enter"><div className="apex-nutrition-list-head"><div><div className="eyebrow">Research worklist</div><h2>Medicine requests</h2><p>Do not infer ingredients, strength or release formulation. Record source evidence for every proposed product.</p></div><span className="apex-nutrition-readonly">{role === 'APEXCARE_SPECIALIST' ? 'Approval workspace' : 'Coordinator research'}</span></div>
      {loading ? <div className="empty-state"><span className="loading-orb"/><b>Loading medicine requests…</b></div> : items.length ? <div className="apex-nutrition-review-list">{items.map((item) => <article className="apex-nutrition-review-row" key={item._id}>
        <div className="apex-nutrition-review-icon"><FlaskConical size={17}/></div><div className="apex-nutrition-review-main"><b>{item.requestedName} {item.requestedStrength || ''}</b><span>{item.reason}</span><small>{item.requestedDose ? `Dose: ${item.requestedDose} · ` : ''}{item.requestedRoute || 'Route not recorded'}{item.requestedFrequency ? ` · ${item.requestedFrequency}` : ''}</small></div><span className={`apex-nutrition-review-state ${item.status.toLowerCase()}`}>{item.status.replaceAll('_',' ')}</span>
        {role === 'APEXCARE_COORDINATOR' && item.status === 'OPEN' && <button type="button" className="primary compact-action" disabled={busy === item._id} onClick={() => void claim(item)}>{busy === item._id ? 'Claiming…' : 'Claim research'}</button>}
        {role === 'APEXCARE_COORDINATOR' && item.status === 'CLAIMED' && <button type="button" className="secondary compact-action" disabled={busy === item._id} onClick={() => { setExpanded(expanded === item._id ? null : item._id); setBrandName(item.requestedName); setResearchNotes(item.reason); }}> {expanded === item._id ? 'Hide form' : 'Continue research'} </button>}
        {role === 'APEXCARE_SPECIALIST' && item.status === 'PENDING_APPROVAL' && <div className="review-actions"><button type="button" className="secondary compact-action" disabled={busy === item._id} onClick={() => { setRejectingItem(rejectingItem === item._id ? null : item._id); setRejectReason(''); }}>Reject proposal</button><button type="button" className="primary compact-action" disabled={busy === item._id} onClick={() => void publish(item)}>{busy === item._id ? 'Publishing…' : 'Approve & publish'}</button></div>}
        {role === 'APEXCARE_SPECIALIST' && rejectingItem === item._id && item.status === 'PENDING_APPROVAL' && <div className="clinical-identity-warning-panel"><label className="field"><span>Reason for rejection (sent to the requesting clinician)</span><textarea rows={3} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} maxLength={1000}/></label><button type="button" className="primary" disabled={busy === item._id || rejectReason.trim().length < 10} onClick={() => void reject(item)}>Confirm rejection</button></div>}
        {expanded === item._id && item.status === 'CLAIMED' && role === 'APEXCARE_COORDINATOR' && <div className="apex-medicine-research-form">
          <div className="eyebrow">Research evidence and proposed catalogue data</div>
          <div className="clinical-medication-edit-grid"><label className="field"><span>Verified brand / product name</span><input value={brandName} onChange={(e) => setBrandName(e.target.value)} maxLength={240}/></label><label className="field"><span>Manufacturer</span><input value={manufacturerName} onChange={(e) => setManufacturerName(e.target.value)} maxLength={240}/></label><label className="field"><span>Dosage form</span><input value={dosageForm} onChange={(e) => setDosageForm(e.target.value)} placeholder="Tablet, capsule, solution…" maxLength={80}/></label><label className="field"><span>Release type</span><input value={releaseType} onChange={(e) => setReleaseType(e.target.value)} placeholder="Immediate / extended release" maxLength={80}/></label></div>
          <label className="field"><span>Ingredients — one per line: Ingredient name | strength</span><textarea rows={3} value={ingredientsText} onChange={(e) => setIngredientsText(e.target.value)} placeholder={'Metformin | 750 mg'}/></label>
          <label className="field"><span>Research notes</span><textarea rows={3} value={researchNotes} onChange={(e) => setResearchNotes(e.target.value)} maxLength={4000}/></label>
          <div className="clinical-medication-edit-grid"><label className="field"><span>Evidence source label</span><input value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} placeholder="Manufacturer product label" maxLength={200}/></label><label className="field"><span>Source URL (optional if evidence notes supplied)</span><input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" maxLength={1000}/></label></div>
          <label className="field"><span>Evidence notes</span><textarea rows={2} value={sourceNotes} onChange={(e) => setSourceNotes(e.target.value)} maxLength={1000}/></label>
          <div className="review-actions"><button className="secondary" type="button" onClick={() => setExpanded(null)}>Cancel</button><button className="primary" type="button" disabled={busy === item._id} onClick={() => void submitResearch(item)}>{busy === item._id ? 'Submitting…' : 'Submit for catalogue approval'}</button></div>
        </div>}
        {item.status === 'PENDING_APPROVAL' && <div className="apex-medicine-research-evidence"><b>Proposed: {item.proposedProduct?.brandName || 'Product details pending'}</b><span>{item.proposedProduct?.dosageForm || 'Form not recorded'} · {item.proposedProduct?.ingredients?.map((ingredient) => `${ingredient.ingredientName} ${ingredient.strengthText}`).join(' + ')}</span><small>{item.researchNotes}</small>{item.evidenceSources?.map((source, i) => <small key={i}>{source.label}{source.url ? ` · ${source.url}` : ''}{source.notes ? ` · ${source.notes}` : ''}</small>)}{role !== 'APEXCARE_SPECIALIST' && <div className="muted">Awaiting authorized specialist approval before catalogue publication.</div>}</div>}
        {item.status === 'PUBLISHED' && <div className="apex-medicine-research-evidence"><CheckCircle2 size={15}/> Published as a candidate. Patient-specific identity confirmation remains pending.</div>}
      </article>)}</div> : <div className="empty-state"><CheckCircle2 size={23}/><b>No active medicine research requests</b><span>New unmatched medicine requests from clinic clinicians will appear here.</span></div>}
    </section>
  </ApexShell>;
}
