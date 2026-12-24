"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Search, ShieldAlert } from "lucide-react";
import type { Medication } from "@/types/api";
import { confirmMedicationCatalogueMatch, searchMedicineCatalogue, type MedicineCatalogueCandidate } from "@/lib/api";

type ReviewState = {
  candidates?: MedicineCatalogueCandidate[];
  searching?: boolean;
  selectedCandidateId?: string;
  warnings?: string[];
  acknowledged?: boolean;
  note?: string;
  busy?: boolean;
  message?: string;
  error?: string;
};

const warningText: Record<string, string> = {
  PRESCRIPTION_NAME_DOES_NOT_MATCH_CATALOGUE: "The medicine name on the prescription does not clearly match the selected catalogue brand or listed ingredients. Recheck the complete product composition.",
  CATALOGUE_INGREDIENTS_MISSING: "The catalogue entry does not contain parsed active ingredients.",
  CATALOGUE_INGREDIENT_STRENGTH_INCOMPLETE: "At least one catalogue ingredient is missing strength information.",
  PRESCRIPTION_STRENGTH_NOT_RECORDED: "The prescription record does not contain a usable strength.",
  STRENGTH_COMPARISON_UNAVAILABLE: "The prescription and catalogue strengths could not be compared reliably.",
  STRENGTH_MISMATCH: "The recorded prescription strength differs from the catalogue ingredient strength(s).",
  PRESCRIPTION_INGREDIENTS_REQUIRE_SOURCE_REVIEW: "The structured prescription record does not independently establish the active ingredients. Compare the original prescription before confirming.",
  DOSAGE_FORM_NOT_AVAILABLE_IN_CATALOGUE: "The catalogue does not provide a dosage form for this product.",
};

export default function MedicationIdentityReviewPanel({
  patientId,
  medications,
  onUpdated,
}: {
  patientId: string;
  medications: Medication[];
  onUpdated: () => Promise<void>;
}) {
  const active = useMemo(() => medications.filter((item) => item.status === "ACTIVE"), [medications]);
  const pending = useMemo(() => active.filter((item) => item.catalogueMatch?.status !== "CONFIRMED" || item.catalogueMatch?.confirmationSource !== "CLINICIAN"), [active]);
  const [state, setState] = useState<Record<string, ReviewState>>({});

  function update(id: string, patch: Partial<ReviewState>) {
    setState((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }

  async function search(medication: Medication) {
    update(medication._id, { searching: true, error: undefined, message: undefined, warnings: undefined, acknowledged: false, note: "" });
    try {
      const result = await searchMedicineCatalogue({ medicineName: medication.name, strength: medication.strength, limit: 6 });
      update(medication._id, { candidates: result.candidates, searching: false });
    } catch (error) {
      update(medication._id, { searching: false, error: error instanceof Error ? error.message : "Catalogue search failed." });
    }
  }

  async function confirm(medication: Medication, candidate: MedicineCatalogueCandidate, acknowledgeWarnings = false) {
    const current = state[medication._id] ?? {};
    update(medication._id, { busy: true, error: undefined, message: undefined });
    try {
      await confirmMedicationCatalogueMatch(patientId, medication._id, {
        catalogueId: candidate.catalogueId,
        ...(acknowledgeWarnings ? { acknowledgeWarnings: true, note: current.note?.trim() } : {}),
      });
      update(medication._id, { busy: false, message: "Identity confirmed and recorded in medication history.", warnings: undefined, selectedCandidateId: undefined });
      await onUpdated();
    } catch (error) {
      const apiError = error as Error & { code?: string; warnings?: string[] };
      if (apiError.code === "IDENTITY_WARNINGS_ACK_REQUIRED") {
        update(medication._id, {
          busy: false,
          selectedCandidateId: candidate.catalogueId,
          warnings: apiError.warnings ?? [],
          acknowledged: false,
        });
      } else {
        update(medication._id, { busy: false, error: error instanceof Error ? error.message : "Unable to confirm medicine identity." });
      }
    }
  }

  return <section className="med-identity-panel" aria-label="Medicine identity verification">
    <header className="med-identity-header">
      <div><div className="eyebrow">Catalogue identity</div><h3>Medicine identity verification</h3><p>Search local catalogue candidates and confirm identity only after checking the source prescription.</p></div>
      <span className="med-identity-count"><ShieldAlert size={15}/>{pending.length} pending</span>
    </header>
    {pending.length === 0 ? <div className="med-identity-empty"><CheckCircle2 size={18}/>All active medication records have a clinician-confirmed catalogue identity.</div> : pending.map((medication) => {
      const item = state[medication._id] ?? {};
      const selected = item.candidates?.find((candidate) => candidate.catalogueId === item.selectedCandidateId);
      return <article className="med-identity-medication" key={medication._id}>
        <div className="med-identity-medication-top">
          <div><b>{medication.name} {medication.strength || ""}</b><small>{[medication.dose, medication.route, medication.frequency, medication.duration].filter(Boolean).join(" · ") || "Directions incomplete"}</small></div>
          <span className={`med-identity-status ${medication.catalogueMatch?.status === "PENDING_CONFIRMATION" ? "is-pending" : "is-unmatched"}`}>{medication.catalogueMatch?.status === "PENDING_CONFIRMATION" ? "Pending confirmation" : "Unmatched"}</span>
        </div>
        {medication.catalogueMatch?.brandName && <p className="med-identity-existing">Previously linked: <b>{medication.catalogueMatch.brandName}</b> · {medication.catalogueMatch.confirmationSource === "SYSTEM_AUTO_MATCH" ? "Legacy system match — clinician reconfirmation required" : "Not yet clinician-confirmed"}</p>}
        <div className="med-identity-actions"><button type="button" className="secondary compact-action" onClick={() => void search(medication)} disabled={item.searching || item.busy}><Search size={14}/>{item.searching ? "Searching…" : "Search catalogue"}</button></div>
        {item.error && <p className="med-workspace-error" role="alert">{item.error}</p>}
        {item.message && <p className="med-identity-success" role="status"><CheckCircle2 size={15}/>{item.message}</p>}
        {item.candidates && <div className="med-identity-candidates">
          <div className="med-identity-candidates-heading">Candidate results <small>Retrieval score is not a probability or clinical confidence score.</small></div>
          {item.candidates.length === 0 ? <p className="med-evidence-empty">No catalogue candidates were found. Keep this medication visible as unmatched and review the source manually.</p> : item.candidates.map((candidate) => <div className={`med-identity-candidate ${candidate.discontinued ? "is-discontinued" : ""}`} key={candidate.catalogueId}>
            <div className="med-identity-candidate-top"><div><b>{candidate.brandName}</b><small>{[candidate.manufacturerName, candidate.dosageForm || candidate.productType, candidate.releaseType].filter(Boolean).join(" · ") || "Catalogue metadata incomplete"}</small></div><span>{candidate.score}/100 · {candidate.matchLevel}</span></div>
            <p>{candidate.ingredients.map((ingredient) => `${ingredient.ingredientName}${ingredient.strengthText ? ` ${ingredient.strengthText}` : ingredient.strengthValue && ingredient.strengthUnit ? ` ${ingredient.strengthValue}${ingredient.strengthUnit}` : ""}`).join(" + ") || "Active ingredients not parsed"}</p>
            {candidate.matchReasons.length > 0 && <small className="med-identity-reasons">{candidate.matchReasons.map((reason) => reason.replaceAll("_", " ").toLowerCase()).join(" · ")}</small>}
            {candidate.discontinued ? <span className="med-identity-blocked">Discontinued catalogue product — confirmation disabled</span> : <button type="button" className="primary compact-action" onClick={() => void confirm(medication, candidate)} disabled={item.busy}>{item.busy && item.selectedCandidateId === candidate.catalogueId ? "Confirming…" : "Review and confirm identity"}</button>}
            {selected?.catalogueId === candidate.catalogueId && item.warnings && <div className="med-identity-warning-review" role="alert">
              <b><AlertTriangle size={15}/> Review before confirmation</b>
              <ul>{item.warnings.map((warning) => <li key={warning}>{warningText[warning] ?? warning.replaceAll("_", " ").toLowerCase()}</li>)}</ul>
              <label className="med-identity-ack"><input type="checkbox" checked={Boolean(item.acknowledged)} onChange={(event) => update(medication._id, { acknowledged: event.target.checked })}/> I reviewed these warnings against the original prescription.</label>
              <label className="med-identity-note">Clinical rationale<textarea value={item.note ?? ""} onChange={(event) => update(medication._id, { note: event.target.value })} placeholder="Document why this catalogue product is the correct identity." maxLength={500}/></label>
              <button type="button" className="primary compact-action" disabled={!item.acknowledged || (item.note ?? "").trim().length < 10 || item.busy} onClick={() => void confirm(medication, candidate, true)}>Confirm after reviewing warnings</button>
            </div>}
          </div>)}
        </div>}
      </article>;
    })}
    <p className="med-identity-footnote">A catalogue match identifies a product; it does not establish that the prescription is appropriate or safe. FDA label screening is a separate, incomplete evidence source.</p>
  </section>;
}
