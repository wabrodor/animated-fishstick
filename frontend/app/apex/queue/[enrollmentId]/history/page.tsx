'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, ArrowRight, CheckCircle2, FileText, RefreshCw, Save, Send, Plus, Trash2, Eye, FileImage } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexGeneralMedicalHistory, saveApexGeneralMedicalHistory, apexCareMedicationDocuments, reviewApexCareMedicationDocument, fetchApexCareMedicationDocumentImage, requestApexCareMedicationDocuments } from '@/lib/api';
import { APEX_GENERAL_HISTORY_QUESTIONS, APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_SECTIONS } from '@/lib/apex-general-history';
import type { ApexCareGeneralHistory, ApexCareGeneralHistoryAnswer, ApexCareGeneralHistoryAnswerValue, CoordinatorMedicationHistoryEntry, CoordinatorAllergyHistoryEntry, PatientMedicationDocument } from '@/types/api';

type AnswerState = Record<string, ApexCareGeneralHistoryAnswerValue | ''>;
type DetailState = Record<string, string>;


function parseMedicationSchedule(value?: string): [string, string, string] | null {
  const match = String(value ?? '').trim().match(/^(\d+)\s*[-–]\s*(\d+)\s*[-–]\s*(\d+)$/);
  return match ? [match[1], match[2], match[3]] : null;
}

function writeMedicationSchedule(values: [string, string, string]): string {
  return values.map((value) => value === '' ? '0' : String(Math.max(0, Math.min(9, Number(value) || 0)))).join('-');
}

const ANSWER_OPTIONS: Array<{ value: ApexCareGeneralHistoryAnswerValue; label: string }> = [
  { value: 'YES', label: 'Yes' },
  { value: 'NO', label: 'No' },
  { value: 'UNKNOWN', label: 'Unknown' },
  { value: 'DECLINED', label: 'Patient declined' },
];

export default function GeneralHistoryPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><GeneralHistoryContent /></ApexRoleGate></Gate>;
}

function GeneralHistoryContent() {
  const params = useParams<{ enrollmentId: string }>();
  const enrollmentId = params.enrollmentId;
  const [history, setHistory] = useState<ApexCareGeneralHistory | null>(null);
  const [answerState, setAnswerState] = useState<AnswerState>({});
  const [detailState, setDetailState] = useState<DetailState>({});
  const [notes, setNotes] = useState('');
  const [activeTab, setActiveTab] = useState<'QUESTIONNAIRE' | 'MEDICATIONS'>('QUESTIONNAIRE');
  const [medications, setMedications] = useState<CoordinatorMedicationHistoryEntry[]>([]);
  const [medicationCompleteness, setMedicationCompleteness] = useState<NonNullable<ApexCareGeneralHistory['medicationHistoryCompleteness']>>('NOT_ASSESSED');
  const [allergyStatus, setAllergyStatus] = useState<NonNullable<ApexCareGeneralHistory['allergyStatus']>>('NOT_ASSESSED');
  const [allergies, setAllergies] = useState<CoordinatorAllergyHistoryEntry[]>([]);
  const [documents, setDocuments] = useState<PatientMedicationDocument[]>([]);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const [documentBusy, setDocumentBusy] = useState<string | null>(null);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestMessage, setRequestMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    setError(null);
    try {
      const saved = await apexGeneralMedicalHistory(enrollmentId);
      setHistory(saved);
      setNotes(saved?.notes || '');
      setMedications(saved?.medicationEntries || []);
      setMedicationCompleteness(saved?.medicationHistoryCompleteness || 'NOT_ASSESSED');
      setAllergyStatus(saved?.allergyStatus || 'NOT_ASSESSED');
      setAllergies(saved?.allergyEntries || []);
      const nextAnswers: AnswerState = {};
      const nextDetails: DetailState = {};
      for (const answer of saved?.answers || []) {
        nextAnswers[answer.questionId] = answer.answer;
        if (answer.details) nextDetails[answer.questionId] = answer.details;
      }
      setAnswerState(nextAnswers);
      setDetailState(nextDetails);
    } catch (e) {
      setLoadFailed(true);
      setError(e instanceof Error ? e.message : 'Unable to load general medical history.');
    } finally {
      setLoading(false);
    }
  }, [enrollmentId]);

  useEffect(() => { void load(); }, [load]);

  const loadDocuments = useCallback(async () => {
    try {
      setDocumentError(null);
      setDocuments(await apexCareMedicationDocuments(enrollmentId));
    } catch (e) {
      setDocumentError(e instanceof Error ? e.message : 'Unable to load patient documents.');
    }
  }, [enrollmentId]);
  useEffect(() => { void loadDocuments(); }, [loadDocuments]);

  const readOnly = history?.status === 'RECORDED';
  const answeredCount = useMemo(() => APEX_GENERAL_HISTORY_QUESTIONS.filter((question) => Boolean(answerState[question.questionId])).length, [answerState]);
  const progress = Math.round((answeredCount / APEX_GENERAL_HISTORY_QUESTIONS.length) * 100);
  const medicationEntryCount = medications.filter((item) => item.name.trim()).length;
  const medicationStageLabel = medicationCompleteness === 'NOT_ASSESSED'
    ? 'Not assessed'
    : medicationCompleteness === 'COMPLETE_AS_REPORTED'
      ? 'Complete as reported'
      : medicationCompleteness === 'PARTIAL'
        ? 'Partially known'
        : medicationCompleteness === 'PATIENT_UNABLE_TO_RECALL'
          ? 'Patient unable to recall'
          : 'Documents requested';

  function buildAnswers(): ApexCareGeneralHistoryAnswer[] {
    return APEX_GENERAL_HISTORY_QUESTIONS.flatMap((question) => {
      const answer = answerState[question.questionId];
      if (!answer) return [];
      return [{
        questionId: question.questionId,
        section: question.section,
        question: question.question,
        answer,
        details: detailState[question.questionId]?.trim() || undefined,
      }];
    });
  }

  async function save(record: boolean): Promise<boolean> {
    setError(null);
    setSuccess(null);
    const errors: string[] = [];
    if (record) {
      for (const question of APEX_GENERAL_HISTORY_QUESTIONS) {
        const answer = answerState[question.questionId];
        if (!answer) errors.push(`Stage 1 — answer required: ${question.question}`);
        if (answer === 'YES' && question.detailsRequiredOnYes && !detailState[question.questionId]?.trim()) {
          errors.push(`Stage 1 — follow-up details required: ${question.question}`);
        }
      }
      if (allergyStatus === 'NOT_ASSESSED') {
        errors.push('Stage 1 — record the allergy status as known, unknown or not reported after asking the patient.');
      }
      allergies.forEach((item, index) => {
        if (!item.substance.trim()) errors.push(`Stage 1 — enter a substance for reported reaction ${index + 1} or remove the empty row.`);
      });
      if (medicationCompleteness === 'NOT_ASSESSED') {
        errors.push('Stage 2 — record whether the medication history is complete, partial, unknown or awaiting documents.');
      }
      medications.forEach((item, index) => {
        if (!item.name.trim()) errors.push(`Stage 2 — enter a medicine name or remove Medicine ${index + 1}.`);
      });
    }
    setValidationErrors(errors);
    if (errors.length) {
      setActiveTab(errors.some((item) => item.startsWith('Stage 1')) ? 'QUESTIONNAIRE' : 'MEDICATIONS');
      setError(`Complete ${errors.length} outstanding item${errors.length === 1 ? '' : 's'} before recording.`);
      return false;
    }

    setSaving(true);
    try {
      const saved = await saveApexGeneralMedicalHistory(enrollmentId, {
        questionnaireVersion: APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION,
        answers: buildAnswers(),
        medicationEntries: medications.map((item) => ({
          ...item,
          name: item.name.trim(),
          strength: item.strength?.trim() || undefined,
          dose: item.dose?.trim() || undefined,
          route: item.route?.trim() || undefined,
          frequency: item.frequency?.trim() || undefined,
          duration: item.duration?.trim() || undefined,
          notes: item.notes?.trim() || undefined,
        })).filter((item) => item.name),
        medicationHistoryCompleteness: medicationCompleteness,
        allergyStatus,
        allergyEntries: allergies.map((item) => ({ ...item, substance: item.substance.trim(), reaction: item.reaction?.trim() || undefined })).filter((item) => item.substance),
        notes: notes.trim() || undefined,
        record,
      });
      setHistory(saved);
      setSuccess(record ? 'History recorded and saved to the patient record.' : 'Draft saved. You can return and continue later.');
      setValidationErrors([]);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save general medical history.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function continueToMedicationStage() {
    const saved = await save(false);
    if (saved) setActiveTab('MEDICATIONS');
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeTab === 'QUESTIONNAIRE') {
      void continueToMedicationStage();
      return;
    }
    void save(true);
  }

  function addMedication() {
    setMedications((current) => [...current, { name: '', route: 'ORAL', status: 'CURRENT', source: 'CLINICIAN_INTERVIEW', verificationStatus: 'REPORTED_BY_CLINICIAN' }]);
  }
  function updateMedication(index: number, patch: Partial<CoordinatorMedicationHistoryEntry>) {
    setMedications((current) => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  }
  function addAllergy() {
    setAllergies((current) => [...current, { substance: '', reactionType: 'ALLERGY', severity: 'UNKNOWN', source: 'CLINICIAN_INTERVIEW', verificationStatus: 'REPORTED_BY_CLINICIAN' }]);
    setAllergyStatus('KNOWN_ALLERGY');
  }
  async function openDocument(documentId: string) {
    setDocumentBusy(documentId);
    try {
      const blob = await fetchApexCareMedicationDocumentImage(enrollmentId, documentId);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setDocumentError(e instanceof Error ? e.message : 'Unable to open document.');
    } finally { setDocumentBusy(null); }
  }
  async function updateDocument(documentId: string, status: 'REVIEWED' | 'NEEDS_CLARIFICATION') {
    setDocumentBusy(documentId);
    try {
      await reviewApexCareMedicationDocument(enrollmentId, documentId, status);
      await loadDocuments();
    } catch (e) {
      setDocumentError(e instanceof Error ? e.message : 'Unable to update document status.');
    } finally { setDocumentBusy(null); }
  }

  async function requestDocuments() {
    setRequestBusy(true);
    setRequestMessage(null);
    setDocumentError(null);
    try {
      const result = await requestApexCareMedicationDocuments(enrollmentId, ['PREVIOUS_PRESCRIPTION', 'MEDICINE_PACKAGING']);
      const messages = {
        APP: 'Request sent through the ApexCare app. The patient will see it in the Medicine section.',
        WHATSAPP: 'The patient does not have an activated ApexCare app account. A WhatsApp document request has been queued.',
        MANUAL: result.channelReason === 'WHATSAPP_OPTED_OUT'
          ? 'WhatsApp is opted out for this number. No message was sent. Please call the patient and ask them to upload the documents in the app only if they have active app access.'
          : result.channelReason === 'WHATSAPP_CONSENT_NOT_GRANTED'
            ? 'The patient has not consented to WhatsApp messages. No message was sent. Please contact the patient manually.'
            : result.channelReason === 'WHATSAPP_TEMPLATE_NOT_CONFIGURED'
              ? 'WhatsApp document-request template is not configured. No message was sent. Please contact the patient manually.'
              : 'No eligible digital channel is available. No message was sent. Please contact the patient manually.',
      };
      setRequestMessage(messages[result.channel]);
    } catch (e) {
      setDocumentError(e instanceof Error ? e.message : 'Unable to request medication documents.');
    } finally { setRequestBusy(false); }
  }

  const statusLabel = history?.status === 'RECORDED' ? 'RECORDED' : history?.status?.replaceAll('_', ' ') || 'NOT STARTED';

  return (
    <ApexShell title="Patient history intake" subtitle="Two-stage coordinator workflow · general health history followed by medication entry">
      <div className="apex-history-form-topbar">
        <Link className="secondary compact-action" href="/apex/queue"><ArrowLeft size={14} /> Back to queue</Link>
        <span className={`badge ${history?.status === 'RECORDED' ? 'success' : 'blue'}`}>{statusLabel}</span>
      </div>

      <section className="card glass apex-history-form-summary">
        <div className="apex-history-form-summary-title"><div className="apex-history-form-icon"><FileText size={19} /></div><div><div className="eyebrow">Patient handoff</div><h2>Patient · {enrollmentId.slice(-6).toUpperCase()}</h2><p className="muted">Collect answers as reported by the patient. Do not infer missing details.</p></div></div>
        <div className="apex-history-stage-summary-grid">
          <div className="apex-history-progress"><div><span>Stage 1 · General history</span><b>{answeredCount} / {APEX_GENERAL_HISTORY_QUESTIONS.length}</b></div><div className="apex-history-progress-track"><span style={{ width: `${progress}%` }} /></div></div>
          <div className="apex-history-stage-summary-item"><span>Stage 2 · Medication entry</span><b>{medicationEntryCount} medicine{medicationEntryCount === 1 ? '' : 's'} entered</b><small>{medicationStageLabel}</small></div>
        </div>
        <p className="apex-history-privacy-note">Stage 1 captures the patient's general health and allergy history. Stage 2 records current or previous medicines and supporting documents. Use <b>Unknown</b> when the patient cannot confirm an answer and <b>Patient declined</b> when they choose not to answer. Never infer missing medicine details.</p>
      </section>

      {error && <div className="card glass alert-error section" role="alert">{error}<button type="button" className="secondary" onClick={() => void load()} disabled={loading}>Reload</button></div>}
      {success && <div className="card glass apex-history-success" role="status"><CheckCircle2 size={17} />{success}</div>}
      {history?.status === 'RECORDED' && <div className="card glass apex-history-success"><CheckCircle2 size={17} /><span>This coordinator-collected history has been recorded in the patient record. It is read-only; no clinician approval is required.</span></div>}

      {loading ? (
        <div className="card glass empty-state section"><span className="loading-orb" /><b>Loading saved answers…</b></div>
      ) : loadFailed ? (
        <div className="card glass empty-state section"><b>History not loaded</b><span>For safety, the form is locked until the saved history can be retrieved.</span><button type="button" className="secondary" onClick={() => void load()}>Retry loading</button></div>
      ) : (
        <form className="apex-history-form" onSubmit={handleSubmit}>
          <nav className="apex-history-stage-nav" aria-label="Patient history stages">
            <button type="button" className={activeTab === 'QUESTIONNAIRE' ? 'active' : progress === 100 ? 'complete' : ''} aria-current={activeTab === 'QUESTIONNAIRE' ? 'step' : undefined} aria-pressed={activeTab === 'QUESTIONNAIRE'} onClick={() => setActiveTab('QUESTIONNAIRE')} disabled={saving}>
              <span className="apex-history-stage-kicker">STAGE 1</span>
              <strong>General medical history</strong>
              <small>Health questionnaire, symptoms and allergies</small>
              <span className="apex-history-stage-meta">{answeredCount} / {APEX_GENERAL_HISTORY_QUESTIONS.length} answered</span>
            </button>
            <button type="button" className={activeTab === 'MEDICATIONS' ? 'active' : ''} aria-current={activeTab === 'MEDICATIONS' ? 'step' : undefined} aria-pressed={activeTab === 'MEDICATIONS'} onClick={() => activeTab === 'MEDICATIONS' ? undefined : void continueToMedicationStage()} disabled={saving}>
              <span className="apex-history-stage-kicker">STAGE 2</span>
              <strong>Medication entry</strong>
              <small>Current and previous medicines, schedules and documents</small>
              <span className="apex-history-stage-meta">{medicationEntryCount} medicine{medicationEntryCount === 1 ? '' : 's'} · {medicationStageLabel}</span>
            </button>
          </nav>
          {activeTab === 'QUESTIONNAIRE' && <>
          {APEX_GENERAL_HISTORY_SECTIONS.map((section, sectionIndex) => {
            const questions = APEX_GENERAL_HISTORY_QUESTIONS.filter((question) => question.section === section.id);
            return (
              <section className="card glass apex-history-section" key={section.id}>
                <div className="apex-history-section-heading"><span>{String(sectionIndex + 1).padStart(2, '0')}</span><div><h2>{section.title}</h2><p>{section.description}</p></div></div>
                {section.id === 'REPRODUCTIVE' && <p className="apex-history-section-caution">Ask only when clinically relevant and appropriate. If the patient does not wish to answer, record “Patient declined”.</p>}
                {questions.map((question, index) => {
                  const answer = answerState[question.questionId] || '';
                  const needsDetails = answer === 'YES' && question.detailsRequiredOnYes;
                  return (
                    <fieldset className="apex-history-question" key={question.questionId} disabled={Boolean(readOnly)}>
                      <legend><span className="apex-history-question-number">{index + 1}.</span>{question.question}</legend>
                      <div className="apex-history-answer-grid">
                        {ANSWER_OPTIONS.map((option) => (
                          <label className={`apex-history-answer-option ${answer === option.value ? 'selected' : ''}`} key={option.value}>
                            <input
                              type="radio"
                              name={question.questionId}
                              value={option.value}
                              checked={answer === option.value}
                              onChange={() => {
                                setAnswerState((current) => ({ ...current, [question.questionId]: option.value }));
                                if (option.value !== 'YES') {
                                  setDetailState((current) => {
                                    const next = { ...current };
                                    delete next[question.questionId];
                                    return next;
                                  });
                                }
                              }}
                            />
                            <span>{option.label}</span>
                          </label>
                        ))}
                      </div>
                      {needsDetails && <label className="apex-history-detail-field"><span>{question.detailPrompt}</span><textarea value={detailState[question.questionId] || ''} maxLength={2000} rows={2} onChange={(event) => setDetailState((current) => ({ ...current, [question.questionId]: event.target.value }))} placeholder="Record the details shared by the patient…" /></label>}
                    </fieldset>
                  );
                })}
              </section>
            );
          })}
          </>}

          {activeTab === 'MEDICATIONS' && <section className="card glass apex-history-section">
            <div className="apex-history-section-heading"><span>07</span><div><h2>Medication history</h2><p>Record what the patient reports. This does not create or activate a prescription.</p></div></div>
            <div className="apex-history-privacy-note">A medicine name alone is enough to save a preliminary entry. Leave unknown strength or dose blank; never guess. Entries recorded during this doctor-led interview are marked reported by clinician; use Clinician verified only when the clinician has independently established the details. This history does not create or activate a prescription.</div>
            <label className="apex-history-detail-field"><span>How complete is the history?</span>
              <select value={medicationCompleteness} disabled={Boolean(readOnly)} onChange={(e) => setMedicationCompleteness(e.target.value as typeof medicationCompleteness)}>
                <option value="NOT_ASSESSED">Not assessed</option><option value="COMPLETE_AS_REPORTED">Complete as reported (including no current medicines)</option><option value="PARTIAL">Partially known</option><option value="PATIENT_UNABLE_TO_RECALL">Patient unable to recall</option><option value="DOCUMENT_REQUESTED">Supporting document requested</option>
              </select>
            </label>
            {medications.map((item, index) => <div className="card glass-subtle section" key={index}>
              <div className="section-head"><b>Medicine {index + 1}</b>{!readOnly && <button type="button" className="secondary compact-action" onClick={() => setMedications((current) => current.filter((_, i) => i !== index))}><Trash2 size={14}/> Remove</button>}</div>
              <div className="grid g2">
                <label className="apex-history-detail-field"><span>Medicine name *</span><input value={item.name} disabled={Boolean(readOnly)} maxLength={160} onChange={(e) => updateMedication(index, { name: e.target.value })} placeholder="e.g. Amlodipine" /></label>
                <label className="apex-history-detail-field"><span>Strength (if known)</span><input value={item.strength || ''} disabled={Boolean(readOnly)} maxLength={80} onChange={(e) => updateMedication(index, { strength: e.target.value })} placeholder="e.g. 5 mg" /></label>
                <label className="apex-history-detail-field"><span>Dose (if known)</span><input value={item.dose || ''} disabled={Boolean(readOnly)} maxLength={80} onChange={(e) => updateMedication(index, { dose: e.target.value })} placeholder="e.g. 1 tablet" /></label>
                <fieldset className="apex-history-detail-field" disabled={Boolean(readOnly)}>
                  <legend>Daily schedule (morning–afternoon–evening)</legend>
                  {(() => {
                    const parsed = parseMedicationSchedule(item.frequency);
                    const values: [string, string, string] = parsed ?? ['', '', ''];
                    const labels = ['Morning', 'Afternoon', 'Evening'];
                    return <>
                      <div className="grid g3">
                        {labels.map((label, slot) => <label key={label}><span>{label}</span><input type="number" min={0} max={9} step={1} inputMode="numeric" value={values[slot]} onChange={(event) => {
                          const next: [string, string, string] = [values[0], values[1], values[2]];
                          next[slot] = event.target.value;
                          updateMedication(index, { frequency: writeMedicationSchedule(next) });
                        }} aria-label={`${label} doses`} /></label>)}
                      </div>
                      {item.frequency && !parsed && <small>Previous entry: “{item.frequency}”. Time-of-day was not recorded. Enter a schedule only when the patient can confirm it.</small>}
                      <small>Example: 1-0-0 = morning; 0-0-1 = evening. Leave blank if unknown.</small>
                    </>;
                  })()}
                </fieldset>
                <label className="apex-history-detail-field"><span>Route</span><select value={item.route || ''} disabled={Boolean(readOnly)} onChange={(e) => updateMedication(index, { route: e.target.value })}><option value="">Unknown / not recorded</option><option value="ORAL">Oral</option><option value="TOPICAL">Topical</option><option value="INJECTION">Injection</option><option value="INHALATION">Inhalation</option><option value="INTRAVENOUS">Intravenous</option><option value="INTRAMUSCULAR">Intramuscular</option><option value="SUBCUTANEOUS">Subcutaneous</option><option value="OTHER">Other</option></select></label>
                <label className="apex-history-detail-field"><span>Medication status</span><select value={item.status} disabled={Boolean(readOnly)} onChange={(e) => updateMedication(index, { status: e.target.value as CoordinatorMedicationHistoryEntry['status'] })}><option value="CURRENT">Currently taking</option><option value="PREVIOUS">Previously taken</option><option value="UNSURE">Not sure</option></select></label>
                <label className="apex-history-detail-field"><span>Information source</span><select value={item.source} disabled={Boolean(readOnly)} onChange={(e) => updateMedication(index, { source: e.target.value as CoordinatorMedicationHistoryEntry['source'] })}><option value="CLINICIAN_INTERVIEW">Doctor-led patient interview</option><option value="PATIENT_REPORTED">Patient-submitted information</option><option value="PACKAGING_REPORTED">Medicine packaging shown</option><option value="DOCUMENT_SUPPORTED">Prescription/document reviewed</option></select></label>
                <label className="apex-history-detail-field"><span>Additional details</span><input value={item.notes || ''} disabled={Boolean(readOnly)} maxLength={500} onChange={(e) => updateMedication(index, { notes: e.target.value })} placeholder="Optional notes" /></label>
              </div>
              <label className="apex-history-detail-field"><span>Clinical verification</span><select value={item.verificationStatus} disabled={Boolean(readOnly)} onChange={(e) => updateMedication(index, { verificationStatus: e.target.value as CoordinatorMedicationHistoryEntry['verificationStatus'] })}><option value="REPORTED_BY_CLINICIAN">Recorded by coordinator doctor</option><option value="DOCUMENT_REVIEWED">Supporting document reviewed</option><option value="CLINICIAN_VERIFIED">Clinician verified</option><option value="NEEDS_CLARIFICATION">Needs clarification</option></select></label>
            </div>)}
            {!readOnly && <button type="button" className="secondary" onClick={addMedication}><Plus size={15}/> Add medicine</button>}
          </section>}

          {activeTab === 'MEDICATIONS' && <>
          <section className="card glass apex-history-section">
            <div className="apex-history-section-heading"><span>09</span><div><h2>Patient-submitted medication documents</h2><p>Photos uploaded from the patient app. These are supporting documents only; they do not create medication records automatically.</p></div></div>
            {documentError && <div className="alert-error">{documentError}</div>}
            {requestMessage && <div role="status" aria-live="polite" className={`signal-list-row ${requestMessage.includes('No message was sent') ? 'alert-error' : ''}`}>{requestMessage}</div>}
            <button type="button" className="secondary" disabled={requestBusy} onClick={() => void requestDocuments()}><Send size={14}/>{requestBusy ? 'Sending request…' : 'Request documents from patient'}</button>
            {documents.map((doc) => <div className="signal-list-row" key={doc._id}>
              <div><b>{doc.fileName}</b><span>{doc.documentType.replaceAll('_',' ')} · {doc.status.replaceAll('_',' ')} · {doc.createdAt ? new Date(doc.createdAt).toLocaleString() : ''}</span>{doc.patientNote && <small>{doc.patientNote}</small>}</div>
              <div className="row-actions"><button type="button" className="secondary compact-action" disabled={documentBusy===doc._id} onClick={() => void openDocument(doc._id)}><Eye size={14}/> View</button>{doc.status !== 'REVIEWED' && <><button type="button" className="secondary compact-action" disabled={documentBusy===doc._id} onClick={() => void updateDocument(doc._id,'REVIEWED')}>Reviewed</button><button type="button" className="secondary compact-action" disabled={documentBusy===doc._id} onClick={() => void updateDocument(doc._id,'NEEDS_CLARIFICATION')}>Clarify</button></>}</div>
            </div>)}
            {!documents.length && <div className="empty-state compact"><FileImage size={18}/><b>No patient documents uploaded</b><span>Patients can submit current or previous prescription images from the mobile app.</span></div>}
            <button type="button" className="secondary" onClick={() => void loadDocuments()}><RefreshCw size={14}/> Refresh documents</button>
          </section>
          </>}

          {activeTab === 'QUESTIONNAIRE' && <>
          <section className="card glass apex-history-section">
            <div className="apex-history-section-heading"><span>08</span><div><h2>Allergy and adverse-reaction history</h2><p>Keep allergies separate from side effects and intolerances.</p></div></div>
            <label className="apex-history-detail-field"><span>Allergy status</span><select value={allergyStatus} disabled={Boolean(readOnly)} onChange={(e) => setAllergyStatus(e.target.value as typeof allergyStatus)}><option value="NOT_ASSESSED">Not assessed</option><option value="UNKNOWN">Unknown</option><option value="NO_KNOWN_ALLERGIES_REPORTED">No known allergies reported</option><option value="KNOWN_ALLERGY">Known allergy / reaction reported</option></select></label>
            {allergies.map((item, index) => <div className="card glass-subtle section" key={index}>
              <div className="section-head"><b>Reported reaction {index + 1}</b>{!readOnly && <button type="button" className="secondary compact-action" onClick={() => setAllergies((current) => current.filter((_, i) => i !== index))}><Trash2 size={14}/> Remove</button>}</div>
              <div className="grid g2">
                <label className="apex-history-detail-field"><span>Medicine / substance *</span><input value={item.substance} disabled={Boolean(readOnly)} onChange={(e) => setAllergies((current) => current.map((v,i)=>i===index?{...v,substance:e.target.value}:v))} /></label>
                <label className="apex-history-detail-field"><span>Type</span><select value={item.reactionType} disabled={Boolean(readOnly)} onChange={(e) => setAllergies((current) => current.map((v,i)=>i===index?{...v,reactionType:e.target.value as CoordinatorAllergyHistoryEntry['reactionType']}:v))}><option value="ALLERGY">Allergy</option><option value="SIDE_EFFECT">Side effect / intolerance</option><option value="UNKNOWN">Not sure</option></select></label>
                <label className="apex-history-detail-field"><span>Reaction described</span><input value={item.reaction || ''} disabled={Boolean(readOnly)} onChange={(e) => setAllergies((current) => current.map((v,i)=>i===index?{...v,reaction:e.target.value}:v))} placeholder="What happened?" /></label>
                <label className="apex-history-detail-field"><span>Severity reported</span><select value={item.severity} disabled={Boolean(readOnly)} onChange={(e) => setAllergies((current) => current.map((v,i)=>i===index?{...v,severity:e.target.value as CoordinatorAllergyHistoryEntry['severity']}:v))}><option value="UNKNOWN">Unknown</option><option value="MILD">Mild</option><option value="MODERATE">Moderate</option><option value="SEVERE">Severe</option></select></label>
                <label className="apex-history-detail-field"><span>Information source</span><select value={item.source} disabled={Boolean(readOnly)} onChange={(e) => setAllergies((current) => current.map((v,i)=>i===index?{...v,source:e.target.value as CoordinatorAllergyHistoryEntry['source']}:v))}><option value="CLINICIAN_INTERVIEW">Doctor-led patient interview</option><option value="PATIENT_REPORTED">Patient-submitted information</option><option value="DOCUMENT_SUPPORTED">Document reviewed</option></select></label>
                <label className="apex-history-detail-field"><span>Clinical verification</span><select value={item.verificationStatus || 'REPORTED_BY_CLINICIAN'} disabled={Boolean(readOnly)} onChange={(e) => setAllergies((current) => current.map((v,i)=>i===index?{...v,verificationStatus:e.target.value as CoordinatorAllergyHistoryEntry['verificationStatus']}:v))}><option value="REPORTED_BY_CLINICIAN">Recorded by coordinator doctor</option><option value="DOCUMENT_REVIEWED">Supporting document reviewed</option><option value="CLINICIAN_VERIFIED">Clinician verified</option><option value="NEEDS_CLARIFICATION">Needs clarification</option></select></label>
              </div>
            </div>)}
            {!readOnly && <button type="button" className="secondary" onClick={addAllergy}><Plus size={15}/> Add allergy or reaction</button>}
            <p className="apex-history-privacy-note">Do not select “No known allergies reported” unless the patient explicitly confirms this. “Unknown” and “Not assessed” remain distinct.</p>
          </section>


          <section className="card glass apex-history-section">
            <div className="apex-history-section-heading"><span>10</span><div><h2>Additional notes</h2><p>Record context that does not fit the structured questions. Avoid duplicating medication history.</p></div></div>
            <label className="apex-history-detail-field"><span>Coordinator notes</span><textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={4} maxLength={3000} disabled={Boolean(readOnly)} placeholder="Optional relevant context, source of information or items to clarify…" /></label>
          </section>
          </>}

          {validationErrors.length > 0 && <div className="card glass apex-history-validation"><b>Items to complete</b><ul>{validationErrors.slice(0, 8).map((item) => <li key={item}>{item}</li>)}</ul>{validationErrors.length > 8 && <small>And {validationErrors.length - 8} more…</small>}</div>}

          <div className="apex-history-form-actions">
            {readOnly ? (
              <Link className="primary" href="/apex/queue">Return to coordinator queue <ArrowLeft size={14} /></Link>
            ) : (
              <>
                {activeTab === 'MEDICATIONS' && <button type="button" className="secondary" disabled={saving} onClick={() => { setValidationErrors([]); setActiveTab('QUESTIONNAIRE'); }}><ArrowLeft size={15} /> Back to Stage 1</button>}
                <button type="button" className="secondary" disabled={saving} onClick={() => void save(false)}><Save size={15} />{saving ? 'Saving…' : 'Save draft'}</button>
                {activeTab === 'MEDICATIONS' ? (
                  <button type="submit" className="primary" disabled={saving}><Send size={15} />{saving ? 'Recording…' : 'Record both stages'}</button>
                ) : (
                  <button type="button" className="primary" disabled={saving} onClick={() => void continueToMedicationStage()}><ArrowRight size={15} />Continue to Stage 2</button>
                )}
              </>
            )}
          </div>
        </form>
      )}
    </ApexShell>
  );
}
