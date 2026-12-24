"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ClipboardCheck, RefreshCw, ShieldCheck } from "lucide-react";
import { fetchMedicationSafetyReview, runMedicationSafetyAssessment, recordMedicationClinicalDecision } from "@/lib/api";

type Finding = { id: string; type?: string; status?: string; severity?: string; message?: string; description?: string; ingredient?: string; evidence?: string; evidenceExcerpt?: string; evidenceSource?: string; evidenceSection?: string; sourceSetId?: string | null; sourceUrl?: string; interpretationBoundary?: string; [key: string]: unknown };
type FindingInterpretation = { findingId: string; assessment: string; reasoningSummary: string; supportingEvidenceIds: string[]; missingInformation: string[]; requiresClinicianReview: true };
type Decision = { findingId: string; clinicalAction: string; findingAssessment: string; rationale: string; decidedAt: string; followUpStatus?: string; monitoringPlan?: string; reviewDueAt?: string; requestedInformation?: string; specialistType?: string; referralReason?: string };
type Review = {
  _id: string; createdAt?: string; findings?: Finding[]; incompleteChecks?: Array<{ code?: string; message?: string }>;
  screeningStatus?: string; evidenceCoverage?: string; confirmedMedicationCount?: number; excludedUnconfirmedMedicationCount?: number;
  confirmedIngredientCount?: number; pairwiseIngredientComparisons?: number;
  fdaEvidenceSummary?: Array<{ ingredient: string; status: string; retrievedAt?: string | null; recordCount?: number; limitations?: string[] }>;
  clinicalVerdict?: { decisions?: Decision[] };
  summary?: {
    medicationOverview?: { activeMedicationCount?: number; clinicianConfirmedIdentities?: number; unresolvedIdentities?: number; confirmedIngredientCount?: number };
    importantChanges?: Array<{ type?: string; status?: string; message?: string }>;
    potentialConcerns?: Array<{ id: string; type?: string; status?: string; severity?: string; explanation?: string; evidenceSource?: string | null; sourceUrl?: string | null }>;
    duplicateTherapyConcerns?: Array<{ id?: string; ingredient?: string; status?: string; [key: string]: unknown }>;
    potentialContraindicationWarnings?: Array<{ id?: string; ingredient?: string; conditionCode?: string; status?: string; evidenceSection?: string; evidenceExcerpt?: string; sourceUrl?: string; [key: string]: unknown }>;
    suggestedClinicianReviewActions?: Array<{ findingId: string; severity?: string; status: string; assessment?: string; explanation?: string; supportingEvidenceIds?: string[]; missingInformation?: string[]; requiresClinicianReview?: boolean }>;
    missingInformation?: Array<{ code?: string; explanation?: string }>;
    screeningCoverage?: { status?: string; evidenceCoverage?: string; limitations?: string[]; confirmedMedicationCount?: number; excludedUnconfirmedMedicationCount?: number; confirmedIngredientCount?: number; pairwiseIngredientComparisons?: number };
    structuredInterpretationLimitations?: string[];
  };
  aiAssessment?: { narrative?: string | null; status?: string; clinicianReviewStatus?: string; structuredInterpretation?: { interpretations?: FindingInterpretation[]; overallLimitations?: string[] } | null };
};

const actions = [
  ["CONTINUE_WITH_MONITORING", "Continue with monitoring"],
  ["MODIFY_MEDICATION", "Plan a medication change"],
  ["REQUEST_CLINICAL_INFORMATION", "Request clinical information"],
  ["REFER_TO_SPECIALIST", "Refer to specialist"],
  ["URGENT_CLINICIAN_REVIEW", "Escalate for urgent clinician review"],
  ["NO_INTERVENTION_REQUIRED", "No intervention required"],
] as const;
const assessments = [
  ["CLINICALLY_RELEVANT", "Clinically relevant"],
  ["UNCERTAIN_NEEDS_INFORMATION", "Uncertain – needs more information"],
  ["NOT_CLINICALLY_RELEVANT", "Not clinically relevant"],
] as const;

export default function MedicationSafetyReviewPanel({ patientId }: { patientId: string }) {
  const [review, setReview] = useState<Review | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [drafts, setDrafts] = useState<Record<string, { action: string; assessment: string; rationale: string; monitoringPlan: string; reviewDueAt: string; requestedInformation: string; specialistType: string; referralReason: string; intendedMedicationChange: string }>>({});

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const data = await fetchMedicationSafetyReview(patientId);
      setReview((data as any).latestAssessment ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load medication safety review."); }
    finally { setLoading(false); }
  }, [patientId]);
  useEffect(() => { void load(); }, [load]);

  async function analyze() {
    setBusy(true); setError(""); setFeedback("");
    try {
      const result = await runMedicationSafetyAssessment(patientId);
      if ((result as any)?.status === "PROCESSING") { setFeedback("Assessment is processing. Refresh this panel shortly."); }
      else { setReview({ ...(result as Review), _id: String((result as any).auditId ?? (result as any)._id ?? "") }); setFeedback("Medication safety assessment completed."); }
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to run assessment."); }
    finally { setBusy(false); }
  }

  function draftFor(id: string) { return drafts[id] ?? { action: "CONTINUE_WITH_MONITORING", assessment: "CLINICALLY_RELEVANT", rationale: "", monitoringPlan: "", reviewDueAt: "", requestedInformation: "", specialistType: "", referralReason: "", intendedMedicationChange: "" }; }
  function update(id: string, key: string, value: string) { setDrafts((old) => ({ ...old, [id]: { ...draftFor(id), [key]: value } })); }

  async function save(finding: Finding) {
    if (!review?._id) return;
    const d = draftFor(finding.id);
    setBusy(true); setError(""); setFeedback("");
    try {
      await recordMedicationClinicalDecision(patientId, review._id, finding.id, {
        clinicalAction: d.action, findingAssessment: d.assessment, rationale: d.rationale,
        ...(d.action === "CONTINUE_WITH_MONITORING" ? { monitoringPlan: d.monitoringPlan, reviewDueAt: d.reviewDueAt } : {}),
        ...(d.action === "MODIFY_MEDICATION" ? { intendedMedicationChange: d.intendedMedicationChange } : {}),
        ...(d.action === "REQUEST_CLINICAL_INFORMATION" ? { requestedInformation: d.requestedInformation } : {}),
        ...(d.action === "REFER_TO_SPECIALIST" ? { specialistType: d.specialistType, referralReason: d.referralReason } : {}),
      });
      setFeedback("Clinical decision recorded in the assessment audit history.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to record clinical decision."); }
    finally { setBusy(false); }
  }

  const decisions = review?.clinicalVerdict?.decisions ?? [];
  return <section className="med-safety-panel">
    <div className="med-safety-head"><div><div className="eyebrow">Clinician decision workflow</div><h3>Medication safety review</h3><p className="muted">AI findings support review; they do not make prescribing decisions.</p></div><button type="button" className="secondary" onClick={() => void analyze()} disabled={busy || loading}>{busy ? <RefreshCw size={15} className="spin"/> : <ShieldCheck size={15}/>} Run assessment</button></div>
    {loading && <p className="muted">Loading latest assessment…</p>}
    {error && <div className="med-safety-error" role="alert">{error}</div>}
    {feedback && <div className="med-safety-feedback" role="status">{feedback}</div>}
    {!loading && !review && <div className="med-safety-empty"><AlertTriangle size={18}/><span>No completed medication safety assessment is available. Run an assessment to review potential findings.</span></div>}
    {review && <>
      <div className="med-safety-meta"><span>Assessment: {review.createdAt ? new Date(review.createdAt).toLocaleString() : "Completed"}</span><span>{review.findings?.length ?? 0} finding(s)</span><span>{decisions.length} decision(s) recorded</span></div>
      <div className="med-safety-coverage" aria-label="Screening coverage summary">
        <div><b>Coverage: {String(review.evidenceCoverage ?? review.summary?.screeningCoverage?.evidenceCoverage ?? "NOT_REPORTED").replaceAll("_", " ")}</b><small>{review.confirmedMedicationCount ?? review.summary?.medicationOverview?.clinicianConfirmedIdentities ?? 0} clinician-confirmed · {review.excludedUnconfirmedMedicationCount ?? review.summary?.medicationOverview?.unresolvedIdentities ?? 0} unresolved / excluded</small></div>
        <span className={review.screeningStatus === "PARTIAL" ? "is-incomplete" : ""}>{String(review.screeningStatus ?? "STATUS NOT REPORTED").replaceAll("_", " ")}</span>
      </div>
      {review.fdaEvidenceSummary && <details className="med-safety-incomplete"><summary>FDA label evidence freshness ({review.fdaEvidenceSummary.length} ingredient(s))</summary>{review.fdaEvidenceSummary.map((item) => <p key={item.ingredient}><b>{item.ingredient}:</b> {item.status.replaceAll("_", " ")} · Retrieved {item.retrievedAt ? new Date(item.retrievedAt).toLocaleString() : "time unavailable"} · {item.recordCount ?? 0} label(s){item.limitations?.length ? ` · ${item.limitations.join(" ")}` : ""}</p>)}</details>}
      {review.summary && <section className="med-safety-summary" aria-label="Structured medication summary">
        <div className="med-safety-summary-heading"><div><b>Medication intelligence summary</b><small>Structured findings for clinician review; not an automated prescribing recommendation.</small></div><span>AI review pending</span></div>
        <div className="med-safety-summary-stats">
          <div><b>{review.summary.medicationOverview?.activeMedicationCount ?? 0}</b><small>Active records</small></div>
          <div><b>{review.summary.medicationOverview?.clinicianConfirmedIdentities ?? 0}</b><small>Clinician-confirmed</small></div>
          <div><b>{review.summary.medicationOverview?.unresolvedIdentities ?? 0}</b><small>Unresolved identities</small></div>
          <div><b>{review.summary.medicationOverview?.confirmedIngredientCount ?? 0}</b><small>Confirmed ingredients</small></div>
        </div>
        <div className="med-safety-summary-grid">
          {(review.summary.importantChanges?.length ?? 0) > 0 && <details><summary>Important changes ({review.summary.importantChanges!.length})</summary>{review.summary.importantChanges!.map((item, index) => <p key={`change-${index}`}><b>{String(item.type ?? "Change").replaceAll("_", " ")}</b> · {item.message}</p>)}</details>}
          {(review.summary.potentialConcerns?.length ?? 0) > 0 && <details><summary>Potential concerns ({review.summary.potentialConcerns!.length})</summary>{review.summary.potentialConcerns!.map((item) => <p key={item.id}><b>{String(item.type ?? "Finding").replaceAll("_", " ")}</b> · {item.explanation} <small>Severity not assessed by this screening engine.</small></p>)}</details>}
          {(review.summary.duplicateTherapyConcerns?.length ?? 0) > 0 && <details><summary>Possible duplicate therapy ({review.summary.duplicateTherapyConcerns!.length})</summary>{review.summary.duplicateTherapyConcerns!.map((item, index) => <p key={item.id ?? `duplicate-${index}`}>Potential repeated active ingredient · {String(item.status ?? "Requires clinician review").replaceAll("_", " ")}</p>)}</details>}
          {(review.summary.potentialContraindicationWarnings?.length ?? 0) > 0 && <details><summary>Label warnings / condition mentions ({review.summary.potentialContraindicationWarnings!.length})</summary>{review.summary.potentialContraindicationWarnings!.map((item, index) => <p key={item.id ?? `label-${index}`}>{item.ingredient ?? "Ingredient"} · {item.conditionCode ?? "Patient condition"} · {item.evidenceSection ?? "FDA label section"}. <small>A label text mention is not an automated contraindication determination.</small></p>)}</details>}
          {(review.summary.suggestedClinicianReviewActions?.length ?? 0) > 0 && <details><summary>Suggested clinician review actions ({review.summary.suggestedClinicianReviewActions!.length})</summary>{review.summary.suggestedClinicianReviewActions!.map((item) => <p key={item.findingId}><b>{item.findingId}</b> · {String(item.assessment ?? "INSUFFICIENT_EVIDENCE").replaceAll("_", " ")}<small>Severity not assessed · AI-generated · pending clinician review.</small><br/>{item.explanation}{item.supportingEvidenceIds?.length ? <small>Evidence: {item.supportingEvidenceIds.join(", ")}</small> : null}{item.missingInformation?.length ? <small>Missing: {item.missingInformation.join("; ")}</small> : null}</p>)}</details>}
          {(review.summary.missingInformation?.length ?? 0) > 0 && <details><summary>Missing information ({review.summary.missingInformation!.length})</summary>{review.summary.missingInformation!.map((item, index) => <p key={`${item.code}-${index}`}><b>{item.code ?? "Missing information"}</b> · {item.explanation}</p>)}</details>}
        </div>
      </section>}
      {review.aiAssessment?.narrative && <details className="med-safety-narrative"><summary>AI assessment narrative</summary><p>{review.aiAssessment.narrative}</p></details>}
      {(review.findings ?? []).length === 0 && <div className="med-safety-empty"><ClipboardCheck size={18}/><span>No medication safety findings were generated for this assessment. Review the incomplete checks before concluding that screening is comprehensive.</span></div>}
      {(review.findings ?? []).map((finding) => {
        const prior = decisions.filter((d) => d.findingId === finding.id).sort((a,b) => new Date(b.decidedAt).getTime() - new Date(a.decidedAt).getTime())[0];
        const d = draftFor(finding.id);
        return <article className="med-safety-finding" key={finding.id}>
          <div className="med-safety-finding-title"><div><strong>{String(finding.type ?? "Medication safety finding").replaceAll("_", " ")}</strong><small>{finding.status ? String(finding.status).replaceAll("_", " ") : "Requires clinician assessment"}{finding.ingredient ? ` · ${finding.ingredient}` : ""}</small></div><span className="med-safety-id">{finding.id}</span></div>
          <p>{String(finding.message ?? finding.description ?? finding.interpretationBoundary ?? "Review the source evidence and clinical context for this finding.")}</p>
          {finding.interpretationBoundary && <small className="muted">Interpretation boundary: {finding.interpretationBoundary}</small>}
          {review.aiAssessment?.structuredInterpretation?.interpretations?.filter((item) => item.findingId === finding.id).map((item) => <div className="med-safety-ai-interpretation" key={item.findingId}><b>AI interpretation · {item.assessment.replaceAll("_", " ")}</b><p>{item.reasoningSummary}</p>{item.supportingEvidenceIds.length > 0 && <small>Supporting evidence IDs: {item.supportingEvidenceIds.join(", ")}</small>}{item.missingInformation.length > 0 && <ul>{item.missingInformation.map((missing, index) => <li key={`${item.findingId}-${index}`}>{missing}</li>)}</ul>}<small>AI-generated · clinician review required</small></div>)}
          {(finding.evidenceExcerpt || finding.sourceUrl) && <details className="med-safety-source-evidence"><summary>View source evidence{finding.evidenceSection ? ` · ${String(finding.evidenceSection).replaceAll("_", " ")}` : ""}</summary>{finding.sourceSetId && <small>FDA label ID: {finding.sourceSetId}</small>}{finding.evidenceExcerpt && <blockquote>{String(finding.evidenceExcerpt)}</blockquote>}{finding.sourceUrl && <a href={finding.sourceUrl} target="_blank" rel="noreferrer">Open retrieved source label</a>}</details>}
          {prior && <div className="med-safety-prior"><b>Latest recorded decision:</b> {prior.clinicalAction.replaceAll("_", " ")} · {prior.findingAssessment.replaceAll("_", " ")}<small>{prior.rationale} · {new Date(prior.decidedAt).toLocaleString()}</small></div>}
          <div className="med-safety-form">
            <label>Clinical assessment<select value={d.assessment} onChange={(e) => update(finding.id,"assessment",e.target.value)}>{assessments.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label>Clinical action<select value={d.action} onChange={(e) => update(finding.id,"action",e.target.value)}>{actions.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            {d.action === "CONTINUE_WITH_MONITORING" && <><label>Monitoring plan<textarea value={d.monitoringPlan} onChange={(e) => update(finding.id,"monitoringPlan",e.target.value)} placeholder="What should be monitored, and what should trigger review?"/></label><label>Review due date<input type="date" value={d.reviewDueAt} onChange={(e) => update(finding.id,"reviewDueAt",e.target.value)}/></label></>}
            {d.action === "MODIFY_MEDICATION" && <><label>Intended medication change<textarea value={d.intendedMedicationChange} onChange={(e) => update(finding.id,"intendedMedicationChange",e.target.value)} placeholder="Document the proposed change for the prescription workflow."/></label><p className="med-safety-hint">This records the clinical plan only. It does not update the active prescription. Complete the authorized prescription/OPD workflow separately.</p></>}
            {d.action === "REQUEST_CLINICAL_INFORMATION" && <label>Information required<textarea value={d.requestedInformation} onChange={(e) => update(finding.id,"requestedInformation",e.target.value)} placeholder="Specify history, lab result or prescription clarification needed."/></label>}
            {d.action === "REFER_TO_SPECIALIST" && <><label>Specialist type<input value={d.specialistType} onChange={(e) => update(finding.id,"specialistType",e.target.value)} placeholder="e.g. cardiologist"/></label><label>Referral reason<textarea value={d.referralReason} onChange={(e) => update(finding.id,"referralReason",e.target.value)}/></label></>}
            {d.action === "NO_INTERVENTION_REQUIRED" && <p className="med-safety-hint">Use only when the finding is assessed as not clinically relevant. A rationale is still required.</p>}
            <label className="med-safety-rationale">Clinical rationale<textarea value={d.rationale} onChange={(e) => update(finding.id,"rationale",e.target.value)} placeholder="Document the clinical reasoning for this decision."/></label>
            <button type="button" className="primary" disabled={busy || d.rationale.trim().length < 5 || (d.action === "CONTINUE_WITH_MONITORING" && (!d.monitoringPlan.trim() || !d.reviewDueAt)) || (d.action === "MODIFY_MEDICATION" && !d.intendedMedicationChange.trim()) || (d.action === "REQUEST_CLINICAL_INFORMATION" && !d.requestedInformation.trim()) || (d.action === "REFER_TO_SPECIALIST" && (!d.specialistType.trim() || !d.referralReason.trim())) || (d.action === "NO_INTERVENTION_REQUIRED" && d.assessment !== "NOT_CLINICALLY_RELEVANT")} onClick={() => void save(finding)}>Record clinical decision</button>
          </div>
        </article>;
      })}
      {(review.aiAssessment?.structuredInterpretation?.overallLimitations ?? review.summary?.structuredInterpretationLimitations ?? []).length > 0 && <details className="med-safety-incomplete"><summary>AI interpretation limitations</summary>{(review.aiAssessment?.structuredInterpretation?.overallLimitations ?? review.summary?.structuredInterpretationLimitations ?? []).map((item, index) => <p key={`ai-limit-${index}`}>{item}</p>)}</details>}
      {(review.incompleteChecks ?? []).length > 0 && <details className="med-safety-incomplete"><summary>Screening limitations ({review.incompleteChecks?.length})</summary>{review.incompleteChecks?.map((item,i) => <p key={`${item.code}-${i}`}>{item.message ?? item.code}</p>)}</details>}
    </>}
    <p className="med-safety-safety-note">Recording a decision does not change an active prescription. Any medication change must be separately authorized and recorded through the prescription/OPD workflow.</p>
  </section>;
}
