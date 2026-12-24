"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, RefreshCw } from "lucide-react";
import { fetchMedicationReconciliation, recordMedicationReconciliationDecision } from "@/lib/api";

type MedicationSnapshot = {
  name?: string; strength?: string; dose?: string; route?: string;
  frequency?: string; duration?: string; instructions?: string;
};
type Decision = "CONFIRMED_DISCREPANCY" | "NOT_A_DISCREPANCY" | "PATIENT_CLARIFICATION_REQUIRED" | "CLINIC_ACTION_RECORDED";
type Discrepancy = {
  type: string; severity: "INFO" | "REVIEW" | "CLINICIAN_REVIEW"; status: string; message: string;
  prescribedMedication?: MedicationSnapshot; reportedMedication?: MedicationSnapshot;
  reportedMedications?: MedicationSnapshot[]; clinicianDecision?: Decision; clinicianNote?: string;
  decidedAt?: string;
};
type Reconciliation = {
  _id: string; version: number; status: string; summary: string; generatedAt: string;
  reviewedAt?: string; allergySnapshot?: { status?: string; entries?: Array<{ substance?: string; reaction?: string; severity?: string }>; interpretation?: string };
  discrepancies: Discrepancy[];
};

function medicineLine(item?: MedicationSnapshot) {
  if (!item) return "Not recorded";
  return [item.name, item.strength, item.dose, item.route, item.frequency, item.duration]
    .filter(Boolean).join(" · ") || "Medicine details unavailable";
}
function statusLabel(value?: string) {
  return (value || "UNKNOWN").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function MedicationReconciliationPanel({ patientId, onAllergyEvidenceChange }: { patientId: string; onAllergyEvidenceChange?: (available: boolean) => void }) {
  const [record, setRecord] = useState<Reconciliation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyIndex, setBusyIndex] = useState<number | null>(null);
  const [decisions, setDecisions] = useState<Record<number, Decision>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const next = await fetchMedicationReconciliation(patientId) as Reconciliation | null;
      setRecord(next);
      onAllergyEvidenceChange?.(Boolean(next?.allergySnapshot));
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load medication reconciliation."); }
    finally { setLoading(false); }
  }, [patientId, onAllergyEvidenceChange]);
  useEffect(() => { void load(); }, [load]);

  const saveDecision = async (index: number) => {
    if (!record || !decisions[index] || (notes[index] || "").trim().length < 3) return;
    setBusyIndex(index); setError("");
    try {
      const updated = await recordMedicationReconciliationDecision(patientId, record._id, {
        discrepancyIndex: index, decision: decisions[index], note: notes[index].trim(),
      });
      setRecord(updated as Reconciliation);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to save clinician decision."); }
    finally { setBusyIndex(null); }
  };

  return <section className="med-reconciliation-panel">
    <header className="med-reconciliation-header">
      <div><div className="eyebrow">Clinical medication review</div><h3><ClipboardList size={18}/> Medication reconciliation</h3><p className="muted">Compares the latest verified clinic prescription with the patient's recorded medication history. It does not change prescriptions automatically.</p></div>
      <button type="button" className="secondary compact-action" onClick={() => void load()} disabled={loading}><RefreshCw size={14}/>{loading ? "Refreshing…" : "Refresh"}</button>
    </header>
    {loading && <p className="muted">Loading reconciliation…</p>}
    {!loading && error && <div className="med-reconciliation-error" role="alert">{error}</div>}
    {!loading && !error && !record && <div className="med-reconciliation-empty">No reconciliation is available yet. It is generated after a recorded medication history and a finalized verified prescription are both available.</div>}
    {!loading && record && <>
      <div className="med-reconciliation-summary">
        <div><span className="muted">Reconciliation v{record.version}</span><strong>{statusLabel(record.status)}</strong><p>{record.summary}</p></div>
        <span className={`med-reconciliation-status ${record.status === "NO_DISCREPANCY_DETECTED" || record.status === "REVIEWED" ? "is-ok" : "is-review"}`}>{statusLabel(record.status)}</span>
      </div>
      {record.status === "OUTDATED" && <div className="med-reconciliation-warning"><AlertTriangle size={16}/> Source medication data changed. This version is read-only and must be regenerated before decisions can be made.</div>}
      {record.allergySnapshot && <div className="med-reconciliation-allergy"><b>Recorded allergy status: {statusLabel(record.allergySnapshot.status)}</b><p>{record.allergySnapshot.interpretation}</p>{record.allergySnapshot.entries?.length ? <ul>{record.allergySnapshot.entries.map((entry, i) => <li key={`${entry.substance || "allergy"}-${i}`}>{[entry.substance, entry.reaction, entry.severity].filter(Boolean).join(" · ")}</li>)}</ul> : null}</div>}
      <div className="med-reconciliation-list">
        {record.discrepancies.map((item, index) => <article className={`med-reconciliation-item severity-${item.severity.toLowerCase()}`} key={`${item.type}-${index}`}>
          <div className="med-reconciliation-item-head"><div><b>{statusLabel(item.type)}</b><span className="muted">{statusLabel(item.status)}</span></div><span className={`med-reconciliation-severity severity-${item.severity.toLowerCase()}`}>{statusLabel(item.severity)}</span></div>
          <p>{item.message}</p>
          {item.prescribedMedication && <div className="med-reconciliation-source"><small>Verified clinic prescription</small><span>{medicineLine(item.prescribedMedication)}</span></div>}
          {item.reportedMedication && <div className="med-reconciliation-source"><small>Patient-reported medicine</small><span>{medicineLine(item.reportedMedication)}</span></div>}
          {item.reportedMedications?.map((medicine, i) => <div className="med-reconciliation-source" key={i}><small>Patient-reported medicine {i + 1}</small><span>{medicineLine(medicine)}</span></div>)}
          {item.status === "OPEN" && record.status !== "OUTDATED" ? <div className="med-reconciliation-decision">
            <label>Clinician decision<select value={decisions[index] || ""} onChange={(event) => setDecisions((current) => ({ ...current, [index]: event.target.value as Decision }))}><option value="">Select decision</option><option value="CONFIRMED_DISCREPANCY">Confirm discrepancy</option><option value="NOT_A_DISCREPANCY">Not a discrepancy</option><option value="PATIENT_CLARIFICATION_REQUIRED">Request patient clarification</option><option value="CLINIC_ACTION_RECORDED">Clinic action recorded</option></select></label>
            <label>Clinical note<textarea rows={2} maxLength={1000} value={notes[index] || ""} onChange={(event) => setNotes((current) => ({ ...current, [index]: event.target.value }))} placeholder="Document the reason and any action taken. (Required)" /></label>
            <button type="button" className="primary compact-action" disabled={!decisions[index] || (notes[index] || "").trim().length < 3 || busyIndex === index} onClick={() => void saveDecision(index)}>{busyIndex === index ? "Saving…" : "Save clinician decision"}</button>
          </div> : item.clinicianDecision ? <div className="med-reconciliation-recorded"><CheckCircle2 size={15}/><span><b>{statusLabel(item.clinicianDecision)}</b>{item.clinicianNote ? ` — ${item.clinicianNote}` : ""}</span></div> : null}
        </article>)}
      </div>
      <small className="muted">Generated {record.generatedAt ? new Date(record.generatedAt).toLocaleString() : "date unavailable"}. Reconciliation findings are decision support, not an automatic prescription change.</small>
    </>}
  </section>;
}
