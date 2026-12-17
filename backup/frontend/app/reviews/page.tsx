'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowRight, CalendarDays, Check, CheckCircle2, ChevronLeft, ClipboardCheck, FlaskConical, HeartPulse, LoaderCircle, MessageSquareText, Phone, RefreshCw, ShieldCheck, Stethoscope, UserRoundX } from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import { bookPatientAppointment, completeCoordinatorReview, coordinatorReviews, coordinatorReviewWhatsAppMessages, recordCoordinatorReviewWhatsappReply, recordPatientWhatsAppConsent, saveCoordinatorReviewIntake, updateCoordinatorReviewContact, uploadLabDocument, visitAssist } from '@/lib/api';
import type { CoordinatorReview, VisitAssist } from '@/types/api';
import { AppointmentDateTimePicker, isValidFutureAppointment } from '@/components/AppointmentDateTimePicker';

function formatDate(value: string) { return new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }
function toLocalDateTime(value?: string) { if (!value) return ''; const date = new Date(new Date(value).getTime() - new Date().getTimezoneOffset() * 60_000); return date.toISOString().slice(0, 16); }
function formatDay(review: CoordinatorReview) { return `Day ${review.milestone.day} review`; }
function priorityLabel(priority: CoordinatorReview['priority']) { return priority === 'HIGH' ? 'Act now' : priority === 'MEDIUM' ? 'Due soon' : 'Planned'; }
function standardReviewQuestions(patientId: string): VisitAssist {
  return { patientId, generatedAt: new Date().toISOString(), missingInformation: [], questions: [
    { id: 'medication-taking', topic: 'MEDICATION_ADHERENCE', question: 'Have you missed any prescribed medicines since your last visit?', answerType: 'CHOICE', choices: ['No', '1–2 doses', 'Several doses', 'Not sure'], reason: 'Standard coordinator question.' },
    { id: 'home-bp', topic: 'HOME_BP', question: 'How often have you checked your blood pressure at home?', answerType: 'CHOICE', choices: ['Daily', '2–3 times a week', 'Occasionally', 'Not checking'], reason: 'Standard coordinator question.' },
    { id: 'symptoms', topic: 'SYMPTOMS', question: 'Have you had any new symptoms or concerns since your last visit?', answerType: 'YES_NO', choices: ['Yes', 'No'], reason: 'Standard coordinator question.' },
  ] };
}

function ReviewsPage() {
  const searchParams = useSearchParams();
  const requestedReviewId = searchParams.get('reviewId');
  const autoOpenedReviewId = useRef<string | null>(null);
  const [reviews, setReviews] = useState<CoordinatorReview[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [contactNotes, setContactNotes] = useState('');
  const [visitBrief, setVisitBrief] = useState<VisitAssist | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [reviewType, setReviewType] = useState<'CLINIC_REVIEW' | 'LAB_ONLY'>('CLINIC_REVIEW');
  const [systolic, setSystolic] = useState(''); const [diastolic, setDiastolic] = useState(''); const [pulse, setPulse] = useState(''); const [weight, setWeight] = useState('');
  const [appointmentStartsAt, setAppointmentStartsAt] = useState(''); const [whatsappReplyStartsAt, setWhatsappReplyStartsAt] = useState('');
  const [savingIntake, setSavingIntake] = useState(false);
  const [bookingAppointment, setBookingAppointment] = useState(false); const [uploadingLab, setUploadingLab] = useState(false);
  const [savingReview, setSavingReview] = useState(false); const [contacting, setContacting] = useState(false); const [refreshing, setRefreshing] = useState(false);
  const [whatsappConsentConfirmed, setWhatsappConsentConfirmed] = useState(false); const [savingWhatsAppConsent, setSavingWhatsAppConsent] = useState(false);
  const [whatsappConsentSource, setWhatsappConsentSource] = useState<'VERBAL' | 'WRITTEN' | 'DIGITAL'>('VERBAL');
  const [error, setError] = useState<string | null>(null); const [success, setSuccess] = useState(false); const [message, setMessage] = useState<string | null>(null);
  const [reviewClock, setReviewClock] = useState(Date.now());
  const [whatsappState, setWhatsappState] = useState<{ messages: Array<{ text?: string; receivedAt: string; matchStatus: string; isOptOut: boolean }>; communication: { status: string; templateName?: string; sentAt?: string; deliveredAt?: string; readAt?: string; failureReason?: string } | null }>({ messages: [], communication: null });
  const selected = useMemo(() => reviews?.find((review) => review._id === selectedId) ?? null, [reviews, selectedId]);
  const whatsappCallReady = Boolean(selected?.whatsappCallRequired || selected?.whatsappReplyDeadlineAt && reviewClock >= new Date(selected.whatsappReplyDeadlineAt).getTime());

  const groups = useMemo(() => ({
    HIGH: reviews?.filter((item) => item.priority === 'HIGH') ?? [],
    MEDIUM: reviews?.filter((item) => item.priority === 'MEDIUM') ?? [],
    LOW: reviews?.filter((item) => item.priority === 'LOW') ?? [],
  }), [reviews]);


  async function load(refresh = false) { if (refresh) setRefreshing(true); setError(null); try { setReviews(await coordinatorReviews('OPEN')); } catch (err) { setError(err instanceof Error ? err.message : 'Unable to load reviews.'); } finally { setRefreshing(false); } }
  useEffect(() => { void load(); }, []);
  useEffect(() => { const timer = window.setInterval(() => setReviewClock(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    const refreshMessages = () => { void coordinatorReviewWhatsAppMessages(selectedId).then((state) => { if (active) setWhatsappState(state); }).catch(() => undefined); };
    refreshMessages();
    const timer = window.setInterval(refreshMessages, 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [selectedId]);
  useEffect(() => {
    if (!requestedReviewId || !reviews || autoOpenedReviewId.current === requestedReviewId) return;
    const review = reviews.find((item) => item._id === requestedReviewId);
    if (review) {
      autoOpenedReviewId.current = requestedReviewId;
      openReview(review);
    }
  }, [requestedReviewId, reviews]);
  function openReview(review: CoordinatorReview) { setSelectedId(review._id); setNotes(''); setContactNotes(review.contactNotes || ''); setSuccess(false); setMessage(null); setError(null); setWhatsappConsentConfirmed(false); setReviewType(review.reviewType || 'CLINIC_REVIEW'); setAnswers(Object.fromEntries((review.answers || []).map((item) => [item.questionId, item.answer || '']))); setVisitBrief(null); setAppointmentStartsAt(toLocalDateTime(review.whatsappReplyAppointmentAt || review.appointmentStartsAt)); setWhatsappReplyStartsAt(''); void coordinatorReviewWhatsAppMessages(review._id).then(setWhatsappState).catch(() => setWhatsappState({ messages: [], communication: null })); if (review.appointmentId && !review.coordinatorIntakeAt) void visitAssist(review.patientId).then((result) => setVisitBrief(result.questions.length ? result : standardReviewQuestions(review.patientId))).catch(() => { setVisitBrief(standardReviewQuestions(review.patientId)); setMessage('AI questions are unavailable. Standard coordinator questions are shown.'); }); }

  async function saveWhatsAppConsent() {
    if (!selected || !whatsappConsentConfirmed || savingWhatsAppConsent) return;
    setSavingWhatsAppConsent(true); setError(null); setMessage(null);
    try { await recordPatientWhatsAppConsent(selected.patientId, whatsappConsentSource); setReviews((current) => current?.map((review) => review._id === selected._id ? { ...review, patient: { ...review.patient, whatsappConsentStatus: 'GRANTED' } } : review) ?? []); setMessage('Patient WhatsApp care-reminder opt-in recorded. Future eligible review reminders will send automatically.'); setWhatsappConsentConfirmed(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to record WhatsApp consent.'); }
    finally { setSavingWhatsAppConsent(false); }
  }

  async function bookAppointment() {
    const startsAt = appointmentStartsAt || toLocalDateTime(selected?.whatsappReplyAppointmentAt);
    if (!selected || !isValidFutureAppointment(startsAt)) { setError('Choose a future appointment date and time.'); return; }
    setBookingAppointment(true); setError(null); setMessage(null);
    try {
      const appointment = await bookPatientAppointment(selected.patientId, { startsAt: new Date(startsAt).toISOString(), type: 'FOLLOW_UP', reason: `Patient review · ${selected.milestone.key.replaceAll('_', ' ')}`, patientReviewId: selected._id });
      setReviews((current) => current?.map((item) => item._id === selected._id ? { ...item, appointmentId: appointment._id, appointmentStartsAt: appointment.startsAt, appointmentStatus: appointment.status } : item) ?? []);
      setMessage('Appointment booked from the review workspace. The coordinator intake is now available.');
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to book the appointment.'); }
    finally { setBookingAppointment(false); }
  }

  async function verifyWhatsAppReply() {
    if (!selected || !isValidFutureAppointment(whatsappReplyStartsAt)) { setError('Choose the future date and time confirmed by the patient.'); return; }
    setContacting(true); setError(null); setMessage(null);
    try {
      const updated = await recordCoordinatorReviewWhatsappReply(selected._id, new Date(whatsappReplyStartsAt).toISOString());
      setReviews((current) => current?.map((item) => item._id === selected._id ? { ...item, ...updated } : item) ?? []);
      setMessage('Patient reply and proposed appointment time recorded. Book the confirmed slot to continue.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to verify the WhatsApp reply.'); }
    finally { setContacting(false); }
  }

  async function uploadReviewLab(file?: File) {
    if (!selected || !file) return;
    setUploadingLab(true); setError(null); setMessage(null);
    try {
      await uploadLabDocument(selected.patientId, file, selected._id, selected.labOrderId);
      setMessage('Lab report uploaded and linked to this follow-up. Close the coordinator step after checking the document.');
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to upload the lab report.'); }
    finally { setUploadingLab(false); }
  }

  async function regenerateQuestions() {
    if (!selected) return;
    setVisitBrief(null); setError(null);
    try { const result = await visitAssist(selected.patientId); setVisitBrief(result.questions.length ? result : standardReviewQuestions(selected.patientId)); }
    catch { setVisitBrief(standardReviewQuestions(selected.patientId)); setMessage('AI questions are unavailable. Standard coordinator questions are shown.'); }
  }

  async function saveIntake() {
    if (!selected) return;
    if (!selected.appointmentId) { setError('Book the patient-confirmed appointment before starting the review intake.'); return; }
    if (reviewType === 'CLINIC_REVIEW' && (!systolic || !diastolic)) { setError('Enter the blood pressure measured at the clinic.'); return; }
    const questions = visitBrief?.questions ?? [];
    if (!questions.length) { setError('Generate the review questions before sending intake.'); return; }
    const completedAnswers = questions.map((question) => ({ questionId: question.id, topic: question.topic, question: question.question, answer: (answers[question.id] || '').trim() }));
    if (completedAnswers.some((answer) => !answer.answer)) { setError('Answer each question or choose Unknown/Declined before continuing.'); return; }
    setSavingIntake(true); setError(null); setMessage(null);
    try {
      const updated = await saveCoordinatorReviewIntake(selected._id, { reviewType, answers: completedAnswers, ...(reviewType === 'CLINIC_REVIEW' ? { vitals: { source: 'OPD' as const, recordedAt: new Date().toISOString(), bloodPressure: { systolic: Number(systolic), diastolic: Number(diastolic), ...(pulse ? { pulse: Number(pulse) } : {}), unit: 'MMHG' as const }, ...(weight ? { weightKg: Number(weight) } : {}) } } : {}) });
      setReviews((current) => current?.map((review) => review._id === selected._id ? { ...review, ...updated, _id: selected._id } : review) ?? []);
      setMessage(reviewType === 'LAB_ONLY' ? 'Review intake saved. Upload the lab report to close this lab-only review.' : 'Review intake sent to the clinician. The OPD encounter and coordinator intake remain separate records.');
      void load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to save the review intake.'); }
    finally { setSavingIntake(false); }
  }

  async function updateContact(outcome: 'CONTACTED' | 'UNANSWERED') {
    if (!selected || contacting) return;
    const reviewId = selected._id;
    const trimmedNotes = contactNotes.trim();
    setContacting(true); setError(null); setMessage(null);
    try {
      const updated = await updateCoordinatorReviewContact(reviewId, outcome, trimmedNotes || undefined);
      // Merge against the selected ID (not just the response ID) so the UI remains
      // responsive if a proxy/serializer returns a partial review representation.
      setReviews((current) => current?.map((item) => item._id === reviewId ? {
        ...item,
        ...updated,
        _id: reviewId,
        status: updated.status ?? 'IN_PROGRESS',
        contactStatus: updated.contactStatus ?? outcome,
        contactNotes: trimmedNotes || updated.contactNotes || item.contactNotes,
        lastContactedAt: updated.lastContactedAt ?? new Date().toISOString(),
      } : item) ?? []);
      setMessage(outcome === 'CONTACTED'
        ? 'Call outcome saved. Book the patient-confirmed appointment from this review workspace before starting intake.'
        : 'Unanswered contact outcome saved to ApexCare. The review remains open for another follow-up attempt.');
      // Reconcile with the backend after the success feedback is already visible.
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the contact outcome.');
    } finally {
      setContacting(false);
    }
  }

  async function completeReview() {
    if (!selected) return;
    if (selected.reviewType === 'LAB_ONLY') {
      if (selected.opdVisitId) {
        if (selected.labOrderId && !selected.labDocumentId) { setError('Upload the clinician-ordered lab report before closing this review.'); return; }
        if (selected.medicationChanged && !selected.prescriptionDocumentId) { setError('Upload the signed prescription before closing this review.'); return; }
      } else if (!selected.labDocumentId) { setError('Upload the lab result before closing this lab-only review.'); return; }
    } else if (!selected.opdVisitId || !['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(selected.opdVisitStatus ?? '')) {
      setError('The assigned clinician must finish the patient review before it can be closed.');
      return;
    }
    setSavingReview(true); setError(null); setMessage(null);
    try {
      await completeCoordinatorReview(selected.patientId, selected._id, { notes: notes.trim() || undefined });
      setSuccess(true); setReviews((current) => current?.filter((item) => item._id !== selected._id) ?? []);
      setMessage(selected.opdVisitId ? 'Review completed. The encounter is saved in Patient 360 history; any requested care-plan amendment is queued after required documents finish processing.' : 'Lab-only review closed. The uploaded report is in the clinician lab review workflow.');
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to complete the review.'); } finally { setSavingReview(false); }
  }

  if (selected) return (
    <Shell title="Patient review" subtitle="Contact the patient, record the review intake separately from OPD, then route the clinic or lab-only pathway.">
      <div className="review-toolbar page-enter"><button className="secondary icon-button" onClick={() => setSelectedId(null)}><ChevronLeft size={16} /> Back to reviews</button><span className={`priority ${selected.priority.toLowerCase()}`}>{selected.priority} · {priorityLabel(selected.priority)}</span></div>
      <section className="review-patient-header glass page-enter"><div><div className="eyebrow">{formatDay(selected)} · {selected.reviewType === 'LAB_ONLY' ? 'LAB ONLY' : 'CLINIC REVIEW'}</div><h2>{selected.patient.name}</h2><p>{selected.patient.medicalRecordNumber || 'No MRN'} · {selected.patient.condition || 'Chronic care'} · due {formatDate(selected.dueAt)}{selected.daysOverdue ? ` · ${selected.daysOverdue} day${selected.daysOverdue === 1 ? '' : 's'} overdue` : ''}</p></div><div className="review-header-actions"><span className={`badge ${selected.contactStatus === 'UNANSWERED' ? 'danger' : selected.contactStatus === 'CONTACTED' ? 'success' : selected.contactStatus === 'MESSAGE_QUEUED' ? 'blue' : 'warn'}`}>{selected.contactStatus.replaceAll('_', ' ')}</span><div className="review-safety-note"><ShieldCheck size={17} /><span>Coordinator workflow. Clinical interpretation stays with the assigned clinician.</span></div></div></section>
      {error && <div className="card glass alert-error page-enter"><b>Review needs attention.</b><p>{error}</p></div>}
      {message && <div className="card glass page-enter inline-feedback"><b>{message}</b></div>}
      {success && <div className="card glass success-card page-enter"><CheckCircle2 size={20} /><div><b>Review completed.</b><span>The information is now available for clinician review.</span></div></div>}

      <section className="card glass section page-enter">
        <div className="section-head"><div><div className="eyebrow">Step 1</div><h2>Contact the patient</h2><span className="muted">Contact, message, verify a reply and book the confirmed appointment here. Intake unlocks after booking.</span></div><Phone size={20} /></div>
        <div className="contact-action-grid">
          <a className="primary" href={selected.patient.phone ? `tel:${selected.patient.phone}` : undefined} aria-disabled={!selected.patient.phone}><Phone size={15} /> Call patient</a>
          {selected.patient.whatsapp && <span className="muted"><MessageSquareText size={15}/> WhatsApp reminders send automatically on the review due date when the patient has opted in.</span>}
        </div>
        {selected.patient.whatsapp && selected.patient.whatsappConsentStatus !== 'GRANTED' && <div className="patient-review-next-action"><b>WhatsApp opt-in is not recorded</b><p>Only record consent after the patient explicitly agrees to non-clinical care reminders on WhatsApp.</p><label>Consent capture method<select value={whatsappConsentSource} onChange={(event) => setWhatsappConsentSource(event.target.value as typeof whatsappConsentSource)}><option value="VERBAL">Verbal</option><option value="WRITTEN">Written</option><option value="DIGITAL">Digital</option></select></label><label><input type="checkbox" checked={whatsappConsentConfirmed} onChange={(event) => setWhatsappConsentConfirmed(event.target.checked)} /> I confirm the patient has explicitly agreed to WhatsApp care reminders.</label><button className="secondary" disabled={!whatsappConsentConfirmed || savingWhatsAppConsent} onClick={() => void saveWhatsAppConsent()}>{savingWhatsAppConsent ? 'Recording…' : 'Record WhatsApp opt-in'}</button></div>}
        <div className="patient-review-next-action"><b>WhatsApp status</b><p>{whatsappState.communication ? `${whatsappState.communication.status.replaceAll('_', ' ')}${whatsappState.communication.failureReason ? ` · ${whatsappState.communication.failureReason}` : ''}` : 'No WhatsApp reminder sent for this review.'}</p>{whatsappState.messages.map((item, index) => <p key={`${item.receivedAt}-${index}`}>{new Date(item.receivedAt).toLocaleString()} · {item.isOptOut ? 'Opt-out received' : item.matchStatus === 'MATCHED' ? (item.text || 'Message received') : 'Unmatched incoming message'}</p>)}</div>
        <div className="contact-outcome-row"><input value={contactNotes} onChange={(e) => setContactNotes(e.target.value)} placeholder="Optional contact note — e.g. agreed to visit next week" /><button className="secondary" aria-pressed={selected.contactStatus === 'CONTACTED'} disabled={contacting || selected.contactStatus === 'MESSAGE_QUEUED' && !whatsappCallReady} onClick={() => void updateContact('CONTACTED')}>{contacting ? <LoaderCircle size={15} className="button-spinner" /> : <Check size={15} />}{contacting ? 'Saving…' : selected.contactStatus === 'CONTACTED' ? 'Contact recorded' : selected.contactStatus === 'MESSAGE_QUEUED' && !whatsappCallReady ? 'Wait before calling' : 'Record call answered'}</button><button className="secondary danger-action" aria-pressed={selected.contactStatus === 'UNANSWERED'} disabled={contacting || selected.contactStatus === 'MESSAGE_QUEUED' && !whatsappCallReady} onClick={() => void updateContact('UNANSWERED')}>{contacting ? <LoaderCircle size={15} className="button-spinner" /> : <UserRoundX size={15} />}{contacting ? 'Saving…' : selected.contactStatus === 'UNANSWERED' ? 'Unanswered recorded' : 'Record unanswered call'}</button></div>
        {!selected.patient.phone && !selected.patient.whatsapp && <span className="muted">No phone/WhatsApp contact is recorded for this patient. Open the patient record to review available details.</span>}
        {selected.contactStatus === 'MESSAGE_QUEUED' && !selected.whatsappReplyAppointmentAt && <div className="patient-review-next-action"><p>{selected.whatsappReplyReceivedAt ? 'A WhatsApp reply arrived. Review the message and record the patient-confirmed date and time.' : whatsappCallReady ? 'The patient has not replied. A coordinator has been notified; call the patient and record the outcome.' : `Waiting for the patient to reply. A coordinator call alert is due after ${selected.whatsappReplyDeadlineAt ? new Date(selected.whatsappReplyDeadlineAt).toLocaleString() : '24 hours'}.`}</p>{whatsappState.messages.some((item) => item.isOptOut) ? <p>The patient opted out of WhatsApp messages. Use an approved alternate contact method.</p> : <><AppointmentDateTimePicker id="whatsapp-proposed-appointment" label="Date and time confirmed by the patient" hint="Enter the future date and time the patient explicitly confirmed." value={whatsappReplyStartsAt} onChange={setWhatsappReplyStartsAt} /><button className="secondary" disabled={contacting || !isValidFutureAppointment(whatsappReplyStartsAt)} onClick={() => void verifyWhatsAppReply()}>{contacting ? 'Saving…' : 'Record confirmed reply time'}</button></>}</div>}
      </section>

      <section className="card glass section page-enter review-intake-panel">
        <div className="section-head"><div><div className="eyebrow">Step 2 · Coordinator review intake</div><h2>Ask the patient-specific questions</h2><span className="muted">Questions are generated from a minimal, de-identified signal set. Patient name, contact details, record IDs, free-text notes and exact readings are not sent to the external question AI.</span></div><ClipboardCheck size={20} /></div>
        {!selected.appointmentId && <div className="patient-review-next-action"><p>{selected.whatsappReplyReceivedAt ? 'Book the date and time the patient confirmed by WhatsApp.' : selected.contactStatus === 'CONTACTED' ? 'Book the date and time agreed by phone.' : 'Record patient confirmation before booking. The intake will unlock after the appointment is saved.'}</p>{(selected.contactStatus === 'CONTACTED' || Boolean(selected.whatsappReplyReceivedAt)) && <><AppointmentDateTimePicker id="review-book-appointment" label="Confirmed appointment date and time" value={appointmentStartsAt || toLocalDateTime(selected.whatsappReplyAppointmentAt)} onChange={setAppointmentStartsAt} hint="Use the date and time agreed with the patient." /><button className="primary" onClick={() => void bookAppointment()} disabled={bookingAppointment || !isValidFutureAppointment(appointmentStartsAt || toLocalDateTime(selected.whatsappReplyAppointmentAt))}>{bookingAppointment ? 'Booking…' : <><CalendarDays size={15}/> Book confirmed appointment</>}</button></>}</div>}
        {selected.appointmentId && selected.coordinatorIntakeAt && <div className="review-intake-saved"><CheckCircle2 size={18} /><div><b>Coordinator intake saved</b><span>{selected.reviewType === 'LAB_ONLY' ? 'Lab-only pathway · waiting for report upload' : 'Clinical review intake is separate from OPD and has been sent to the assigned clinician.'}</span><ul>{(selected.answers || []).map((answer) => <li key={answer.questionId}><b>{answer.question}</b><span>{answer.answer || 'Not answered'}</span></li>)}</ul></div></div>}
        {selected.appointmentId && !selected.coordinatorIntakeAt && <>
          <div className="review-path-picker" role="group" aria-label="Review path">
            <label><input type="radio" name="reviewType" checked={reviewType === 'CLINIC_REVIEW'} onChange={() => setReviewType('CLINIC_REVIEW')} /><Stethoscope size={16} /><span><b>Clinic review</b><small>Send intake to the clinician appointment worklist</small></span></label>
            <label><input type="radio" name="reviewType" checked={reviewType === 'LAB_ONLY'} onChange={() => setReviewType('LAB_ONLY')} /><FlaskConical size={16} /><span><b>Lab only</b><small>Skip clinician consult; upload the result next</small></span></label>
          </div>
          <div className="review-question-tools">{visitBrief?.missingInformation?.length ? <div className="coordinator-detail-chips">{visitBrief.missingInformation.map((item) => <span key={item.key}>{item.label}</span>)}</div> : null}<button className="secondary compact-action" onClick={() => void regenerateQuestions()} disabled={!visitBrief}>Regenerate questions</button></div>
          {!visitBrief && <div className="empty-state compact"><LoaderCircle size={16} className="button-spinner" /><span>Preparing review questions…</span></div>}
          <div className="review-question-grid">{visitBrief?.questions.map((question, index) => <label className="review-question" key={question.id}><span><b>{index + 1}. {question.question}</b><small className="muted">{question.reason}</small></span>{question.answerType === 'TEXT' ? <textarea rows={2} value={answers[question.id] || ''} onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))} placeholder="Record the patient's response" /> : <select value={answers[question.id] || ''} onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))}><option value="">Select response</option>{[...(question.choices || []), 'Unknown', 'Declined'].filter((item, itemIndex, all) => all.indexOf(item) === itemIndex).map((choice) => <option key={choice} value={choice}>{choice}</option>)}</select>}</label>)}</div>
          {visitBrief?.questions.length && reviewType === 'CLINIC_REVIEW' ? <div className="review-vitals-entry"><div className="review-vitals-title"><HeartPulse size={17} /><b>Clinic measurements</b><span>Recorded once and reused in OPD</span></div><label><span>Blood pressure (mmHg)</span><div className="review-bp-fields"><input inputMode="numeric" type="number" min="40" max="300" value={systolic} onChange={(event) => setSystolic(event.target.value)} placeholder="Systolic" /><span>/</span><input inputMode="numeric" type="number" min="20" max="200" value={diastolic} onChange={(event) => setDiastolic(event.target.value)} placeholder="Diastolic" /></div></label><label><span>Pulse <small>optional</small></span><input inputMode="numeric" type="number" min="20" max="250" value={pulse} onChange={(event) => setPulse(event.target.value)} placeholder="bpm" /></label><label><span>Weight <small>optional</small></span><input inputMode="decimal" type="number" min="1" max="500" step="0.1" value={weight} onChange={(event) => setWeight(event.target.value)} placeholder="kg" /></label></div> : null}
          <div className="review-submit-row"><span className="muted">Intake is stored separately from the clinician assessment.</span><button className="primary" disabled={savingIntake || !visitBrief?.questions.length} onClick={() => void saveIntake()}>{savingIntake ? <LoaderCircle size={16} className="button-spinner" /> : reviewType === 'LAB_ONLY' ? <FlaskConical size={16} /> : <Stethoscope size={16} />}{savingIntake ? 'Saving intake…' : reviewType === 'LAB_ONLY' ? 'Save lab-only intake' : 'Send to clinician'}</button></div>
        </>}
        {selected.reviewType === 'LAB_ONLY' && selected.coordinatorIntakeAt && !selected.opdVisitId && <div className="patient-review-next-action"><p>{selected.labDocumentId ? 'Lab result uploaded. Close the coordinator handoff; clinician lab review continues separately.' : 'Upload the lab report to finish this lab-only follow-up. Vitals and clinician assessment are not required.'}</p>{!selected.labDocumentId ? <label className="review-lab-upload">{uploadingLab ? 'Uploading lab report…' : 'Select lab report (PDF)'}<input type="file" accept="application/pdf" disabled={uploadingLab} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadReviewLab(file); event.currentTarget.value = ''; }} /></label> : <button className="primary" onClick={() => void completeReview()} disabled={savingReview}>{savingReview ? 'Closing…' : 'Close lab follow-up'}</button>}</div>}
        {selected.reviewType === 'LAB_ONLY' && selected.coordinatorIntakeAt && selected.opdVisitId && <div className="patient-review-next-action"><p>{selected.orderedInvestigations?.length && !selected.labDocumentId ? 'A clinician ordered lab tests. Upload the results from the coordinator follow-up queue.' : selected.medicationChanged && !selected.prescriptionDocumentId ? 'The clinician changed medication. Upload the signed prescription from the coordinator follow-up queue.' : selected.labOrderId || selected.medicationChanged ? 'Required documents are uploaded. Wait for processing to finish, then close this review.' : 'The clinician requested a care-plan follow-up. Review the handoff before closing.'}</p>{(selected.labOrderId && !selected.labDocumentId || selected.medicationChanged && !selected.prescriptionDocumentId) && <Link className="secondary" href="/lab-followups">Open coordinator follow-up queue <ArrowRight size={15}/></Link>}{selected.planUpdateDraftId && <Link className="secondary" href={`/patients/${selected.patientId}/care-plan-drafts`}>View care-plan amendment <ArrowRight size={15}/></Link>}<button className="primary" onClick={() => void completeReview()} disabled={savingReview || Boolean(selected.labOrderId && !selected.labDocumentId) || Boolean(selected.medicationChanged && !selected.prescriptionDocumentId)}>{savingReview ? 'Closing…' : 'Close patient review'}</button></div>}
        {selected.reviewType !== 'LAB_ONLY' && selected.coordinatorIntakeAt && !selected.opdVisitId && <div className="patient-review-next-action"><p>Review intake sent to the clinician. The appointment is marked active on their dashboard.</p></div>}
      </section>

      <section className="card glass section page-enter patient-review-journey-card">
        <div className="section-head"><div><div className="eyebrow">In-clinic patient review</div><h2>Coordinator → clinician → follow-up</h2><span className="muted">Coordinator answers and vitals are stored as review intake. OPD documentation is a separate clinical encounter.</span></div><ClipboardCheck size={20} /></div>
        <div className="patient-review-steps" aria-label="Patient review progress">
          {[
            { label: 'Contact patient', done: selected.contactStatus === 'CONTACTED' || Boolean(selected.whatsappReplyReceivedAt), current: selected.contactStatus === 'NOT_CONTACTED' || selected.contactStatus === 'UNANSWERED' || selected.contactStatus === 'MESSAGE_QUEUED' && !selected.whatsappReplyReceivedAt, skipped: false },
            { label: 'Appointment', done: Boolean(selected.appointmentId), current: (selected.contactStatus === 'CONTACTED' || Boolean(selected.whatsappReplyReceivedAt)) && !selected.appointmentId, skipped: false },
            { label: 'Review intake', done: Boolean(selected.coordinatorIntakeAt), current: Boolean(selected.appointmentId) && !selected.coordinatorIntakeAt, skipped: false },
            ...(selected.reviewType === 'LAB_ONLY' ? [
              { label: 'Upload lab result', done: Boolean(selected.labDocumentId), current: Boolean(selected.coordinatorIntakeAt) && !selected.labDocumentId, skipped: false },
              { label: 'Review close', done: selected.status === 'COMPLETED', current: Boolean(selected.labDocumentId) && selected.status !== 'COMPLETED', skipped: false },
            ] : [
              { label: 'Clinician assessment', done: ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(selected.opdVisitStatus ?? ''), current: Boolean(selected.opdVisitId) && selected.opdVisitStatus === 'OPEN', skipped: false },
              { label: 'Prescription linked', done: Boolean(selected.prescriptionDocumentId), current: Boolean(selected.medicationChanged) && ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(selected.opdVisitStatus ?? '') && !selected.prescriptionDocumentId, skipped: !selected.medicationChanged },
              { label: 'Care-plan draft', done: Boolean(selected.planUpdateDraftId), current: selected.opdVisitOutcome === 'PLAN_UPDATE_REQUIRED' && !selected.planUpdateDraftId, skipped: selected.opdVisitOutcome === 'NO_PLAN_CHANGE' },
              { label: 'Review close', done: selected.status === 'COMPLETED', current: Boolean(selected.opdVisitId) && ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(selected.opdVisitStatus ?? '') && selected.status !== 'COMPLETED', skipped: false },
            ]),
          ].map((step, index, steps) => <div className={`patient-review-step ${step.done ? 'done' : step.current ? 'current' : step.skipped ? 'skipped' : ''}`} key={step.label}><span>{step.done ? <Check size={14} /> : step.skipped ? '–' : index + 1}</span><b>{step.label}{step.skipped ? ' · N/A' : ''}</b>{index < steps.length - 1 && <i aria-hidden="true" />}</div>)}
        </div>
        {selected.appointmentId && !selected.coordinatorIntakeAt && <div className="patient-review-next-action"><p>{selected.appointmentStartsAt ? `Appointment booked for ${new Date(selected.appointmentStartsAt).toLocaleString()}. Complete intake above to hand off.` : 'Appointment booked. Complete intake above to hand off.'}</p></div>}
      </section>
    </Shell>
  );

  return <Shell title="Patient review queue" subtitle="Contact the patient, book the confirmed appointment, record the individual review intake, then route to clinician OPD or the lab-only result path.">
    <div className="section-head page-enter"><div><div className="eyebrow">Coordinator workflow</div><span className="muted">The backend is the source of truth for review status. Priority is calculated from due time; clinical interpretation stays with the clinician.</span></div><button className="secondary icon-button" onClick={() => void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} /><span className="desktop-only">Refresh</span></button></div>
    {error && <div className="card glass alert-error page-enter"><b>Reviews unavailable.</b><p>{error}</p><button className="secondary" onClick={() => void load(true)}>Try again</button></div>}
    {message && <div className="card glass page-enter inline-feedback"><b>{message}</b></div>}
    {!reviews && !error && <div className="grid g2 section">{[1,2].map((i) => <div className="card glass skeleton-stat" key={i} />)}</div>}
    {reviews && <div className="grid g3 section"><div className="card glass stat"><small>Pending reviews</small><strong>{reviews.length}</strong><span className="muted">Open or in progress</span></div><div className="card glass stat"><small>High priority</small><strong>{groups.HIGH.length}</strong><span className="muted">Overdue or due within 24h</span></div><div className="card glass stat"><small>Unanswered</small><strong>{reviews.filter((item) => item.contactStatus === 'UNANSWERED').length}</strong><span className="muted">Needs another contact attempt</span></div></div>}
    {reviews && !reviews.length && <div className="card glass empty-state page-enter"><CheckCircle2 size={22} /><b>No reviews waiting</b><span>When a care-plan milestone requires coordinator follow-up, it will appear here.</span></div>}
    {reviews && reviews.length > 0 && <section className="review-list section">{(['HIGH', 'MEDIUM', 'LOW'] as const).map((priority) => <div className="task-priority-group" key={priority}><div className="task-priority-heading"><span className={`priority ${priority.toLowerCase()}`}>{priority}</span><span>{priorityLabel(priority)}</span><b>{groups[priority].length}</b></div>{groups[priority].map((review, index) => <button className="review-card glass page-enter" key={review._id} style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }} onClick={() => openReview(review)}><div className="review-card-main"><div className="review-day">{formatDay(review)} · {review.reviewType === 'LAB_ONLY' ? 'LAB ONLY' : 'CLINIC'} · {review.contactStatus.replaceAll('_', ' ')}</div><h2>{review.patient.name}</h2><p>{review.patient.medicalRecordNumber || 'No MRN'} · {review.patient.condition || 'Care review'} · {review.daysOverdue ? `${review.daysOverdue} day${review.daysOverdue === 1 ? '' : 's'} overdue` : `Due ${formatDate(review.dueAt)}`}</p></div><div className="review-card-meta"><span className={`badge ${review.contactStatus === 'UNANSWERED' ? 'danger' : review.contactStatus === 'CONTACTED' ? 'success' : 'warn'}`}>{review.contactStatus.replaceAll('_', ' ')}</span><ArrowRight size={18} /></div></button>)}</div>)}</section>}
  </Shell>;
}

export default function CoordinatorReviews() { return <Gate><RoleGate allowed={['CLINIC_COORDINATOR']}><Suspense fallback={null}><ReviewsPage /></Suspense></RoleGate></Gate>; }
