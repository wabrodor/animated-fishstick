"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardList,
  FileText,
  History,
  Pill,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
} from "lucide-react";
import type { Medication, MedicationHistoryRecord, PrescriptionDocument } from "@/types/api";
import { fetchClinicPrescriptionImage } from "@/lib/api";
import MedicationReconciliationPanel from "@/components/MedicationReconciliationPanel";
import MedicationSafetyReviewPanel from "@/components/MedicationSafetyReviewPanel";
import MedicationIdentityReviewPanel from "@/components/MedicationIdentityReviewPanel";

type Layer = "overview" | "medications" | "identity" | "reconciliation" | "safety" | "audit";

function formatDate(value?: string) {
  if (!value) return "Date not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date not recorded" : date.toLocaleDateString();
}

function clinicianConfirmed(item: Medication) {
  return item.catalogueMatch?.status === "CONFIRMED" && item.catalogueMatch?.confirmationSource === "CLINICIAN";
}

function identityLabel(item: Medication) {
  if (clinicianConfirmed(item)) return "Clinician confirmed";
  if (item.catalogueMatch?.status === "PENDING_CONFIRMATION" || (item.catalogueMatch?.status === "CONFIRMED" && item.catalogueMatch?.confirmationSource === "SYSTEM_AUTO_MATCH")) return "Pending confirmation";
  if (item.catalogueMatch?.status === "REJECTED") return "Rejected match";
  return "Unmatched";
}

function identityClass(item: Medication) {
  if (clinicianConfirmed(item)) return "is-confirmed";
  if (identityLabel(item) === "Pending confirmation") return "is-pending";
  return "is-unmatched";
}

function medicationDirections(item: Medication) {
  return [item.dose, item.route, item.frequency, item.duration].filter(Boolean).join(" · ") || "Directions not fully recorded";
}

export default function MedicationSafetyWorkspace({
  patientId,
  medications,
  medicationHistory,
  prescriptions,
  onRefresh,
}: {
  patientId: string;
  medications: Medication[];
  medicationHistory: MedicationHistoryRecord[];
  prescriptions: PrescriptionDocument[];
  onRefresh: () => Promise<void>;
}) {
  const [layer, setLayer] = useState<Layer>("overview");
  const [openingDocument, setOpeningDocument] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState("");
  const active = useMemo(() => medications.filter((item) => item.status === "ACTIVE"), [medications]);
  const discontinued = useMemo(() => medications.filter((item) => item.status === "DISCONTINUED"), [medications]);
  const confirmedCount = active.filter(clinicianConfirmed).length;
  const pendingCount = active.filter((item) => identityLabel(item) === "Pending confirmation").length;
  const unmatchedCount = active.filter((item) => identityLabel(item) === "Unmatched" || identityLabel(item) === "Rejected match").length;
  const unresolvedCount = active.length - confirmedCount;
  const identityComplete = active.length > 0 && unresolvedCount === 0;
  const prescriptionStatus = (document: PrescriptionDocument) => String(document.status || document.analysisStatus || "UNKNOWN").toUpperCase();
  const stepOnePendingCount = prescriptions.filter((document) => ["CAPTURED", "UPLOADED_AWAITING_CLINICIAN_VERIFICATION", "ANALYZING", "VERIFICATION_REQUIRED", "NEEDS_CLINICAL_REVIEW"].includes(prescriptionStatus(document))).length;
  const stepTwoPendingCount = prescriptions.filter((document) => prescriptionStatus(document) === "IDENTITY_REVIEW_REQUIRED").length;
  const reuploadRequiredCount = prescriptions.filter((document) => prescriptionStatus(document) === "REUPLOAD_REQUIRED").length;
  const verifiedPrescriptionCount = prescriptions.filter((document) => prescriptionStatus(document) === "VERIFIED").length;

  async function openPrescription(document: PrescriptionDocument) {
    setOpeningDocument(document._id);
    setEvidenceError("");
    try {
      const blob = await fetchClinicPrescriptionImage(patientId, document._id);
      const url = URL.createObjectURL(blob);
      const opened = window.open(url, "_blank", "noopener,noreferrer");
      if (!opened) setEvidenceError("Your browser blocked the prescription preview. Allow pop-ups and try again.");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      setEvidenceError(error instanceof Error ? error.message : "Unable to open the original prescription.");
    } finally {
      setOpeningDocument(null);
    }
  }

  function selectLayer(next: Layer) {
    setLayer(next);
  }

  return <section className="med-safety-workspace med-patient360-workspace" aria-label="Patient 360 medication workspace">
    <header className="med-workspace-hero med-patient360-hero">
      <div>
        <div className="eyebrow">Patient 360 · Clinical workspace</div>
        <h2>Medication management</h2>
        <p>Current treatment, source prescriptions, medicine identity, reconciliation and clinical safety review.</p>
      </div>
      <span className={`med-workspace-review-state ${identityComplete ? "is-complete" : active.length === 0 ? "is-neutral" : "is-review"}`}>
        {identityComplete ? <CheckCircle2 size={15} /> : active.length === 0 ? <Pill size={15} /> : <AlertTriangle size={15} />}
        {identityComplete ? "Identities reviewed" : active.length === 0 ? "No active medicines" : `${unresolvedCount} identity item${unresolvedCount === 1 ? "" : "s"} to review`}
      </span>
    </header>

    <div className="med-patient360-stats" aria-label="Medication summary">
      <button type="button" className="med-patient360-stat" onClick={() => selectLayer("medications")}>
        <span>Total recorded</span><strong>{medications.length}</strong><small>{active.length} active · {discontinued.length} discontinued</small>
      </button>
      <button type="button" className="med-patient360-stat is-confirmed" onClick={() => selectLayer("medications")}>
        <span>Confirmed identities</span><strong>{confirmedCount}</strong><small>Clinician-confirmed catalogue products</small>
      </button>
      <button type="button" className="med-patient360-stat is-pending" onClick={() => selectLayer("identity")}>
        <span>Pending confirmation</span><strong>{pendingCount}</strong><small>Including legacy system matches</small>
      </button>
      <button type="button" className="med-patient360-stat is-unmatched" onClick={() => selectLayer("identity")}>
        <span>Unmatched</span><strong>{unmatchedCount}</strong><small>Remain visible until resolved</small>
      </button>
    </div>

    {unresolvedCount > 0 && <div className="med-identity-attention" role="status">
      <AlertTriangle size={16} />
      <span><b>{unresolvedCount} active medicine identity item(s) are not clinician-confirmed.</b> Unresolved medicines are excluded from ingredient-level screening; this is incomplete coverage, not a safety clearance.</span>
      <button type="button" onClick={() => selectLayer("identity")}>Review identities</button>
    </div>}

    <nav className="med-patient360-nav" aria-label="Medication workspace sections">
      <button type="button" className={layer === "overview" ? "is-active" : ""} aria-pressed={layer === "overview"} onClick={() => selectLayer("overview")}><Stethoscope size={15}/> Overview</button>
      <button type="button" className={layer === "medications" ? "is-active" : ""} aria-pressed={layer === "medications"} onClick={() => selectLayer("medications")}><Pill size={15}/> Medication list</button>
      <button type="button" className={layer === "identity" ? "is-active" : ""} aria-pressed={layer === "identity"} onClick={() => selectLayer("identity")}><ShieldCheck size={15}/> Identity verification{unresolvedCount > 0 ? ` (${unresolvedCount})` : ""}</button>
      <button type="button" className={layer === "reconciliation" ? "is-active" : ""} aria-pressed={layer === "reconciliation"} onClick={() => selectLayer("reconciliation")}><ClipboardList size={15}/> Reconciliation</button>
      <button type="button" className={layer === "safety" ? "is-active" : ""} aria-pressed={layer === "safety"} onClick={() => selectLayer("safety")}><ShieldCheck size={15}/> AI &amp; safety</button>
      <button type="button" className={layer === "audit" ? "is-active" : ""} aria-pressed={layer === "audit"} onClick={() => selectLayer("audit")}><History size={15}/> Audit history{medicationHistory.length ? ` (${medicationHistory.length})` : ""}</button>
    </nav>

    {layer === "overview" && <div className="med-patient360-overview">
      <div className="med-patient360-overview-grid">
        <section className="med-patient360-panel">
          <header><div><div className="eyebrow">Current treatment</div><h3>Active medicines</h3></div><button type="button" className="med-text-action" onClick={() => selectLayer("medications")}>View list</button></header>
          {active.length ? active.slice(0, 5).map((item) => <article className="med-patient360-list-row" key={item._id}>
            <span className="med-patient360-pill-icon"><Pill size={16}/></span>
            <div className="med-patient360-list-main"><b>{item.name} {item.strength || ""}</b><small>{medicationDirections(item)}</small>{item.catalogueMatch?.brandName && <small>Catalogue: {item.catalogueMatch.brandName}</small>}</div>
            <span className={`med-patient360-identity ${identityClass(item)}`}>{identityLabel(item)}</span>
          </article>) : <div className="med-patient360-empty"><Pill size={18}/><b>No active medicines recorded</b><span>Verified prescription medicines will appear here after the clinician completes Step 2.</span></div>}
          {active.length > 5 && <button type="button" className="med-text-action med-patient360-more" onClick={() => selectLayer("medications")}>View all {active.length} active medicines</button>}
        </section>

        <section className="med-patient360-panel">
          <header><div><div className="eyebrow">Source records</div><h3>Prescription coverage</h3></div><FileText size={18}/></header>
          <div className="med-patient360-source-stat"><strong>{prescriptions.length}</strong><span>Prescription document{prescriptions.length === 1 ? "" : "s"} on record</span></div>
          <div className="med-patient360-source-row"><span>Stage 1 · Prescription review</span><b>{stepOnePendingCount}</b></div>
          <div className="med-patient360-source-row"><span>Stage 2 · Medicine identity</span><b>{stepTwoPendingCount}</b></div>
          <div className="med-patient360-source-row"><span>Verified prescriptions</span><b>{verifiedPrescriptionCount}</b></div>
          <div className="med-patient360-source-row"><span>Re-upload required</span><b>{reuploadRequiredCount}</b></div>
          <div className="med-patient360-source-row"><span>Medication history events</span><b>{medicationHistory.length}</b></div>
          <div className="med-patient360-source-row"><span>Discontinued records</span><b>{discontinued.length}</b></div>
          <p className="med-patient360-disclaimer">Prescription review and identity counts reflect document statuses returned by the API. A verified prescription does not mean the medicine identity was clinician-confirmed unless the identity decision is recorded.</p>
          {(stepOnePendingCount > 0 || stepTwoPendingCount > 0) && <Link className="med-patient360-inbox-link" href="/clinical-inbox"><ShieldCheck size={14}/> Open clinical inbox <span>{stepOnePendingCount + stepTwoPendingCount} awaiting review</span></Link>}
          {reuploadRequiredCount > 0 && <div className="med-patient360-reupload-note"><AlertTriangle size={14}/><span>{reuploadRequiredCount} prescription document{reuploadRequiredCount === 1 ? "" : "s"} need a clearer replacement upload by the clinic coordinator.</span></div>}
        </section>
      </div>
      <div className="med-patient360-quick-links">
        <button type="button" onClick={() => selectLayer("identity")}><ShieldCheck size={15}/><span><b>Identity verification</b><small>Review product matches and unresolved identities</small></span></button>
        <button type="button" onClick={() => selectLayer("reconciliation")}><ClipboardList size={15}/><span><b>Medication reconciliation</b><small>Compare prescribed and patient-reported medicines</small></span></button>
        <button type="button" onClick={() => selectLayer("safety")}><RefreshCw size={15}/><span><b>AI assessment &amp; safety</b><small>Review evidence, limitations and clinician actions</small></span></button>
      </div>
    </div>}

    {layer === "medications" && <div className="med-workspace-layer med-patient360-medication-list">
      <header className="med-workspace-layer-heading"><div><h3>Medication list</h3><p>Active and discontinued records are shown separately. A catalogue identity is confirmed only after clinician review.</p></div></header>
      {active.length ? <div className="med-patient360-record-list">{active.map((item) => <article className="med-patient360-record" key={item._id}>
        <div className="med-patient360-record-icon"><Pill size={18}/></div>
        <div className="med-patient360-record-main"><div className="med-patient360-record-heading"><h4>{item.name} {item.strength || ""}</h4><span className={`med-patient360-identity ${identityClass(item)}`}>{identityLabel(item)}</span></div>
          <div className="med-patient360-directions"><span><small>Dose</small><b>{item.dose || "Not recorded"}</b></span><span><small>Route</small><b>{item.route || "Not recorded"}</b></span><span><small>Frequency</small><b>{item.frequency || "Not recorded"}</b></span><span><small>Duration</small><b>{item.duration || "Not recorded"}</b></span></div>
          {item.instructions && <p>{item.instructions}</p>}
          {item.catalogueMatch?.brandName && <small className="med-patient360-catalogue">Catalogue product: {item.catalogueMatch.brandName}{item.catalogueMatch.confirmationSource === "SYSTEM_AUTO_MATCH" ? " · Legacy system match; clinician confirmation still required" : ""}</small>}
        </div>
      </article>)}</div> : <div className="med-patient360-empty"><Pill size={18}/><b>No active medicines</b><span>When a prescription passes clinician verification and identity review, its medication records will appear here.</span></div>}
      {discontinued.length > 0 && <details className="med-patient360-discontinued"><summary><Archive size={15}/> Discontinued medicines ({discontinued.length})</summary>{discontinued.map((item) => <article key={item._id}><div><b>{item.name} {item.strength || ""}</b><small>{medicationDirections(item)}</small></div><span>Discontinued {formatDate(item.discontinuedAt)}</span></article>)}</details>}
    </div>}

    {layer === "identity" && <div className="med-workspace-layer">
      <MedicationIdentityReviewPanel patientId={patientId} medications={medications} onUpdated={onRefresh}/>
      <p className="med-workspace-footnote">This panel is for legacy active medication records that still need identity review. New prescriptions should complete identity verification in Step 2 of the clinical inbox before medication records are created.</p>
    </div>}

    {layer === "reconciliation" && <div className="med-workspace-layer">
      <MedicationReconciliationPanel patientId={patientId}/>
    </div>}

    {layer === "safety" && <div className="med-workspace-layer">
      <div className="med-workspace-layer-heading"><div><h3>AI clinical summary &amp; safety assessment</h3><p>Review structured findings, evidence sources, screening limitations and clinician decisions. This is decision support, not a prescribing action.</p></div></div>
      <MedicationSafetyReviewPanel patientId={patientId}/>
    </div>}

    {layer === "audit" && <div className="med-workspace-layer">
      <header className="med-workspace-layer-heading"><div><h3>Medication audit history</h3><p>Recorded medication changes and catalogue identity decisions, with actor and timestamp.</p></div></header>
      {medicationHistory.length ? <div className="med-patient360-audit-list">{medicationHistory.map((event) => <article className="med-patient360-audit-item" key={event._id}>
        <span className="med-patient360-audit-icon"><History size={15}/></span>
        <div><b>{event.action.replaceAll("_", " ")} · {event.snapshot.name} {event.snapshot.strength || ""}</b><small>{[event.snapshot.dose, event.snapshot.route, event.snapshot.frequency, event.snapshot.duration].filter(Boolean).join(" · ") || "Directions not recorded"}</small>{event.reason && <p>{event.reason}</p>}<small>{formatDate(event.changedAt)} · User ID: {event.changedByUserId}</small></div>
      </article>)}</div> : <div className="med-patient360-empty"><History size={18}/><b>No medication changes recorded yet</b><span>Medication updates and identity decisions will appear here.</span></div>}
    </div>}

    {evidenceError && <p className="med-workspace-error" role="alert">{evidenceError}</p>}
    {layer === "overview" && prescriptions.length > 0 && <details className="med-patient360-prescriptions">
      <summary><FileText size={15}/> Prescription source documents ({prescriptions.length})</summary>
      {prescriptions.map((document) => <article key={document._id}><div><b>{document.fileName || "Prescription document"}</b><small>{document.status || document.analysisStatus || "Status unavailable"} · {formatDate(document.capturedAt || document.createdAt)}</small></div><button type="button" className="secondary compact-action" disabled={openingDocument === document._id} onClick={() => void openPrescription(document)}>{openingDocument === document._id ? "Opening…" : "Open original"}</button></article>)}
    </details>}
  </section>;
}
