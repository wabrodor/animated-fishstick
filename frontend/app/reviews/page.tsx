'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ClipboardCheck,
  FlaskConical,
  HeartPulse,
  LoaderCircle,
  MessageSquareText,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Stethoscope,
  UserRoundX,
  Users,
  XCircle,
} from 'lucide-react';
import { Gate, RoleGate, Shell } from '@/components/Shell';
import {
  bookPatientAppointment,
  completeCoordinatorReview,
  coordinatorReviews,
  coordinatorReviewWhatsAppMessages,
  recordCoordinatorReviewWhatsappReply,
  recordPatientWhatsAppConsent,
  saveCoordinatorReviewIntake,
  updateCoordinatorReviewContact,
  uploadLabDocument,
  visitAssist,
} from '@/lib/api';
import type { CoordinatorReview, VisitAssist } from '@/types/api';
import {
  AppointmentDateTimePicker,
  isValidFutureAppointment,
} from '@/components/AppointmentDateTimePicker';
import {
  getReviewStageInfo,
  label,
  matchesSearch,
  type ReviewStage,
} from '@/components/care-queue/types';

type ReviewStepTab = 'APPOINTMENT' | 'QUESTIONNAIRE';
type QueueStageFilter = 'ALL' | ReviewStage;

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function toLocalDateTime(value?: string) {
  if (!value) return '';
  const date = new Date(new Date(value).getTime() - new Date().getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

function formatDay(review: CoordinatorReview) {
  return `Day ${review.milestone.day} review`;
}

function priorityLabel(priority: CoordinatorReview['priority']) {
  return priority === 'HIGH' ? 'Act now' : priority === 'MEDIUM' ? 'Due soon' : 'Planned';
}

function stageBadgeTone(stage: ReviewStage) {
  switch (stage) {
    case 'CONTACT_PENDING':
      return 'warn';
    case 'APPOINTMENT_PENDING':
      return 'blue';
    case 'INTAKE_PENDING':
      return 'teal';
    case 'CLINICIAN_HANDOFF':
      return 'success';
  }
}

function standardReviewQuestions(patientId: string): VisitAssist {
  return {
    patientId,
    generatedAt: new Date().toISOString(),
    missingInformation: [],
    questions: [
      {
        id: 'medication-taking',
        topic: 'MEDICATION_ADHERENCE',
        question: 'Have you missed any prescribed medicines since your last visit?',
        answerType: 'CHOICE',
        choices: ['No', '1–2 doses', 'Several doses', 'Not sure'],
        reason: 'Standard coordinator question.',
      },
      {
        id: 'home-bp',
        topic: 'HOME_BP',
        question: 'How often have you checked your blood pressure at home?',
        answerType: 'CHOICE',
        choices: ['Daily', '2–3 times a week', 'Occasionally', 'Not checking'],
        reason: 'Standard coordinator question.',
      },
      {
        id: 'symptoms',
        topic: 'SYMPTOMS',
        question: 'Have you had any new symptoms or concerns since your last visit?',
        answerType: 'YES_NO',
        choices: ['Yes', 'No'],
        reason: 'Standard coordinator question.',
      },
    ],
  };
}

function ReviewsPage() {
  const searchParams = useSearchParams();
  const requestedReviewId = searchParams.get('reviewId');
  const autoOpenedReviewId = useRef<string | null>(null);

  const [reviews, setReviews] = useState<CoordinatorReview[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState<ReviewStepTab>('APPOINTMENT');
  const [stageFilter, setStageFilter] = useState<QueueStageFilter>('ALL');
  const [search, setSearch] = useState('');

  const [notes, setNotes] = useState('');
  const [contactNotes, setContactNotes] = useState('');
  const [visitBrief, setVisitBrief] = useState<VisitAssist | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [reviewType, setReviewType] = useState<'CLINIC_REVIEW' | 'LAB_ONLY'>('CLINIC_REVIEW');
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [pulse, setPulse] = useState('');
  const [weight, setWeight] = useState('');
  const [appointmentStartsAt, setAppointmentStartsAt] = useState('');
  const [whatsappReplyStartsAt, setWhatsappReplyStartsAt] = useState('');

  const [savingIntake, setSavingIntake] = useState(false);
  const [bookingAppointment, setBookingAppointment] = useState(false);
  const [uploadingLab, setUploadingLab] = useState(false);
  const [savingReview, setSavingReview] = useState(false);
  const [contacting, setContacting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [whatsappConsentConfirmed, setWhatsappConsentConfirmed] = useState(false);
  const [savingWhatsAppConsent, setSavingWhatsAppConsent] = useState(false);
  const [whatsappConsentSource, setWhatsappConsentSource] = useState<'VERBAL' | 'WRITTEN' | 'DIGITAL'>('VERBAL');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [reviewClock, setReviewClock] = useState(Date.now());
  const [whatsappState, setWhatsappState] = useState<{
    messages: Array<{ text?: string; receivedAt: string; matchStatus: string; isOptOut: boolean }>;
    communication: {
      status: string;
      templateName?: string;
      sentAt?: string;
      deliveredAt?: string;
      readAt?: string;
      failureReason?: string;
    } | null;
  }>({ messages: [], communication: null });

  const selected = useMemo(
    () => reviews?.find((review) => review._id === selectedId) ?? null,
    [reviews, selectedId],
  );
  const whatsappCallReady = Boolean(
    selected?.whatsappCallRequired ||
      (selected?.whatsappReplyDeadlineAt &&
        reviewClock >= new Date(selected.whatsappReplyDeadlineAt).getTime()),
  );

  const stagedReviews = useMemo(() => {
    return (reviews ?? []).map((review) => ({
      review,
      stageInfo: getReviewStageInfo(review),
    }));
  }, [reviews]);

  const queueCounts = useMemo(() => {
    const counts = {
      all: stagedReviews.length,
      high: 0,
      CONTACT_PENDING: 0,
      APPOINTMENT_PENDING: 0,
      INTAKE_PENDING: 0,
      CLINICIAN_HANDOFF: 0,
    };
    for (const item of stagedReviews) {
      if (item.review.priority === 'HIGH') counts.high += 1;
      counts[item.stageInfo.stage] += 1;
    }
    return counts;
  }, [stagedReviews]);

  const filteredReviews = useMemo(() => {
    return stagedReviews.filter(({ review, stageInfo }) => {
      if (stageFilter !== 'ALL' && stageInfo.stage !== stageFilter) return false;
      return matchesSearch(search, [
        review.patient.name,
        review.patient.medicalRecordNumber,
        review.patient.condition,
        review.status,
        review.contactStatus,
        stageInfo.stageLabel,
        stageInfo.nextActionLabel,
        review.milestone.key,
      ]);
    });
  }, [stagedReviews, stageFilter, search]);

  async function load(refresh = false) {
    if (refresh) setRefreshing(true);
    setError(null);
    try {
      setReviews(await coordinatorReviews('OPEN'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load reviews.');
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setReviewClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    const refreshMessages = () => {
      void coordinatorReviewWhatsAppMessages(selectedId)
        .then((state) => {
          if (active) setWhatsappState(state);
        })
        .catch(() => undefined);
    };
    refreshMessages();
    const timer = window.setInterval(refreshMessages, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedId]);

  useEffect(() => {
    if (!requestedReviewId || !reviews || autoOpenedReviewId.current === requestedReviewId) return;
    const review = reviews.find((item) => item._id === requestedReviewId);
    if (review) {
      autoOpenedReviewId.current = requestedReviewId;
      openReview(review);
    }
  }, [requestedReviewId, reviews]);

  useEffect(() => {
    if (
      activeStep === 'QUESTIONNAIRE' &&
      selected?.appointmentId &&
      !selected.coordinatorIntakeAt &&
      !visitBrief
    ) {
      void visitAssist(selected.patientId)
        .then((result) =>
          setVisitBrief(
            result.questions.length ? result : standardReviewQuestions(selected.patientId),
          ),
        )
        .catch(() => {
          setVisitBrief(standardReviewQuestions(selected.patientId));
          setMessage('AI questions are unavailable. Standard coordinator questions are shown.');
        });
    }
  }, [activeStep, selected, visitBrief]);

  function openReview(review: CoordinatorReview) {
    setSelectedId(review._id);
    setActiveStep(review.appointmentId ? 'QUESTIONNAIRE' : 'APPOINTMENT');
    setNotes('');
    setContactNotes(review.contactNotes || '');
    setSuccess(false);
    setMessage(null);
    setError(null);
    setWhatsappConsentConfirmed(false);
    setReviewType(review.reviewType || 'CLINIC_REVIEW');
    setAnswers(
      Object.fromEntries(
        (review.answers || []).map((item) => [item.questionId, item.answer || '']),
      ),
    );
    setVisitBrief(null);
    setAppointmentStartsAt(
      toLocalDateTime(review.whatsappReplyAppointmentAt || review.appointmentStartsAt),
    );
    setWhatsappReplyStartsAt('');
    void coordinatorReviewWhatsAppMessages(review._id)
      .then(setWhatsappState)
      .catch(() => setWhatsappState({ messages: [], communication: null }));
    if (review.appointmentId && !review.coordinatorIntakeAt) {
      void visitAssist(review.patientId)
        .then((result) =>
          setVisitBrief(
            result.questions.length ? result : standardReviewQuestions(review.patientId),
          ),
        )
        .catch(() => {
          setVisitBrief(standardReviewQuestions(review.patientId));
          setMessage('AI questions are unavailable. Standard coordinator questions are shown.');
        });
    }
  }

  async function saveWhatsAppConsent() {
    if (!selected || !whatsappConsentConfirmed || savingWhatsAppConsent) return;
    setSavingWhatsAppConsent(true);
    setError(null);
    setMessage(null);
    try {
      await recordPatientWhatsAppConsent(selected.patientId, whatsappConsentSource);
      setReviews(
        (current) =>
          current?.map((review) =>
            review._id === selected._id
              ? {
                  ...review,
                  patient: { ...review.patient, whatsappConsentStatus: 'GRANTED' },
                }
              : review,
          ) ?? [],
      );
      setMessage(
        'Patient WhatsApp care-reminder opt-in recorded. Future eligible review reminders will send automatically.',
      );
      setWhatsappConsentConfirmed(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to record WhatsApp consent.');
    } finally {
      setSavingWhatsAppConsent(false);
    }
  }

  async function bookAppointment() {
    const startsAt =
      appointmentStartsAt || toLocalDateTime(selected?.whatsappReplyAppointmentAt);
    if (!selected || !isValidFutureAppointment(startsAt)) {
      setError('Choose a future appointment date and time.');
      return;
    }
    setBookingAppointment(true);
    setError(null);
    setMessage(null);
    try {
      const appointment = await bookPatientAppointment(selected.patientId, {
        startsAt: new Date(startsAt).toISOString(),
        type: 'FOLLOW_UP',
        reason: `Patient review · ${selected.milestone.key.replaceAll('_', ' ')}`,
        patientReviewId: selected._id,
      });
      setReviews(
        (current) =>
          current?.map((item) =>
            item._id === selected._id
              ? {
                  ...item,
                  appointmentId: appointment._id,
                  appointmentStartsAt: appointment.startsAt,
                  appointmentStatus: appointment.status,
                }
              : item,
          ) ?? [],
      );
      setActiveStep('QUESTIONNAIRE');
      setMessage(
        'Appointment booked. Continue with the coordinator questionnaire below.',
      );
      void load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to book the appointment.');
    } finally {
      setBookingAppointment(false);
    }
  }

  async function verifyWhatsAppReply() {
    if (!selected || !isValidFutureAppointment(whatsappReplyStartsAt)) {
      setError('Choose the future date and time confirmed by the patient.');
      return;
    }
    setContacting(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await recordCoordinatorReviewWhatsappReply(
        selected._id,
        new Date(whatsappReplyStartsAt).toISOString(),
      );
      setReviews(
        (current) =>
          current?.map((item) =>
            item._id === selected._id ? { ...item, ...updated } : item,
          ) ?? [],
      );
      setAppointmentStartsAt(whatsappReplyStartsAt);
      setMessage(
        'Patient reply and proposed appointment time recorded. Book the confirmed slot to continue.',
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to verify the WhatsApp reply.');
    } finally {
      setContacting(false);
    }
  }

  async function uploadReviewLab(file?: File) {
    if (!selected || !file) return;
    setUploadingLab(true);
    setError(null);
    setMessage(null);
    try {
      await uploadLabDocument(selected.patientId, file, selected._id, selected.labOrderId);
      setMessage(
        'Lab report uploaded and linked to this follow-up. Close the coordinator step after checking the document.',
      );
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to upload the lab report.');
    } finally {
      setUploadingLab(false);
    }
  }

  async function regenerateQuestions() {
    if (!selected) return;
    setVisitBrief(null);
    setError(null);
    try {
      const result = await visitAssist(selected.patientId);
      setVisitBrief(
        result.questions.length ? result : standardReviewQuestions(selected.patientId),
      );
    } catch {
      setVisitBrief(standardReviewQuestions(selected.patientId));
      setMessage('AI questions are unavailable. Standard coordinator questions are shown.');
    }
  }

  async function saveIntake() {
    if (!selected) return;
    if (!selected.appointmentId) {
      setError('Book the patient-confirmed appointment before starting the review intake.');
      return;
    }
    if (reviewType === 'CLINIC_REVIEW' && (!systolic || !diastolic)) {
      setError('Enter the blood pressure measured at the clinic.');
      return;
    }
    const questions = visitBrief?.questions ?? [];
    if (!questions.length) {
      setError('Generate the review questions before sending intake.');
      return;
    }
    const completedAnswers = questions.map((question) => ({
      questionId: question.id,
      topic: question.topic,
      question: question.question,
      answer: (answers[question.id] || '').trim(),
    }));
    if (completedAnswers.some((answer) => !answer.answer)) {
      setError('Answer each question or choose Unknown/Declined before continuing.');
      return;
    }
    setSavingIntake(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await saveCoordinatorReviewIntake(selected._id, {
        reviewType,
        answers: completedAnswers,
        ...(reviewType === 'CLINIC_REVIEW'
          ? {
              vitals: {
                source: 'OPD' as const,
                recordedAt: new Date().toISOString(),
                bloodPressure: {
                  systolic: Number(systolic),
                  diastolic: Number(diastolic),
                  ...(pulse ? { pulse: Number(pulse) } : {}),
                  unit: 'MMHG' as const,
                },
                ...(weight ? { weightKg: Number(weight) } : {}),
              },
            }
          : {}),
      });
      setReviews(
        (current) =>
          current?.map((review) =>
            review._id === selected._id
              ? { ...review, ...updated, _id: selected._id }
              : review,
          ) ?? [],
      );
      setMessage(
        reviewType === 'LAB_ONLY'
          ? 'Review intake saved. Upload the lab report to close this lab-only review.'
          : 'Review intake sent to the clinician. The OPD encounter and coordinator intake remain separate records.',
      );
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the review intake.');
    } finally {
      setSavingIntake(false);
    }
  }

  async function updateContact(outcome: 'CONTACTED' | 'UNANSWERED') {
    if (!selected || contacting) return;
    const reviewId = selected._id;
    const trimmedNotes = contactNotes.trim();
    setContacting(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await updateCoordinatorReviewContact(
        reviewId,
        outcome,
        trimmedNotes || undefined,
      );
      setReviews(
        (current) =>
          current?.map((item) =>
            item._id === reviewId
              ? {
                  ...item,
                  ...updated,
                  _id: reviewId,
                  status: updated.status ?? 'IN_PROGRESS',
                  contactStatus: updated.contactStatus ?? outcome,
                  contactNotes: trimmedNotes || updated.contactNotes || item.contactNotes,
                  lastContactedAt: updated.lastContactedAt ?? new Date().toISOString(),
                }
              : item,
          ) ?? [],
      );
      setMessage(
        outcome === 'CONTACTED'
          ? 'Call outcome saved. Book the patient-confirmed appointment below before continuing to the questionnaire.'
          : 'Unanswered contact outcome saved to ApexCare. The review remains open for another follow-up attempt.',
      );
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
        if (selected.labOrderId && !selected.labDocumentId) {
          setError('Upload the clinician-ordered lab report before closing this review.');
          return;
        }
        if (selected.medicationChanged && !selected.prescriptionDocumentId) {
          setError('Upload the signed prescription before closing this review.');
          return;
        }
      } else if (!selected.labDocumentId) {
        setError('Upload the lab result before closing this lab-only review.');
        return;
      }
    } else if (
      !selected.opdVisitId ||
      !['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(selected.opdVisitStatus ?? '')
    ) {
      setError('The assigned clinician must finish the patient review before it can be closed.');
      return;
    }
    setSavingReview(true);
    setError(null);
    setMessage(null);
    try {
      await completeCoordinatorReview(selected.patientId, selected._id, {
        notes: notes.trim() || undefined,
      });
      setSuccess(true);
      setReviews((current) => current?.filter((item) => item._id !== selected._id) ?? []);
      setMessage(
        selected.opdVisitId
          ? 'Review completed. The encounter is saved in Patient 360 history; any requested care-plan amendment is queued after required documents finish processing.'
          : 'Lab-only review closed. The uploaded report is in the clinician lab review workflow.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete the review.');
    } finally {
      setSavingReview(false);
    }
  }

  if (selected) {
    const stageInfo = getReviewStageInfo(selected);
    const contactConfirmed =
      selected.contactStatus === 'CONTACTED' || Boolean(selected.whatsappReplyReceivedAt);

    return (
      <Shell
        title="Patient review"
        subtitle="Complete contact and appointment booking first, then continue to the coordinator questionnaire and review flow."
      >
        <div className="review-toolbar page-enter">
          <button
            type="button"
            className="secondary icon-button compact-action"
            onClick={() => setSelectedId(null)}
          >
            <ChevronLeft size={16} /> Back to reviews
          </button>
          <div className="review-toolbar-badges">
            <span className={`badge ${stageBadgeTone(stageInfo.stage)}`}>
              {stageInfo.stageLabel}
            </span>
            <span className={`priority ${selected.priority.toLowerCase()}`}>
              {selected.priority} · {priorityLabel(selected.priority)}
            </span>
          </div>
        </div>

        <section className="card glass section page-enter review-workspace-header">
          <div className="review-workspace-patient">
            <div className="eyebrow">
              {formatDay(selected)} ·{' '}
              {selected.reviewType === 'LAB_ONLY' ? 'LAB ONLY' : 'CLINIC REVIEW'}
            </div>
            <h2>{selected.patient.name}</h2>
            <p className="muted">
              {selected.patient.medicalRecordNumber || 'No MRN'} ·{' '}
              {selected.patient.condition || 'Chronic care'} · Due {formatDate(selected.dueAt)}
              {selected.daysOverdue
                ? ` · ${selected.daysOverdue} day${selected.daysOverdue === 1 ? '' : 's'} overdue`
                : ''}
            </p>
          </div>
          <div className="review-workspace-header-actions">
            {selected.patient.phone && (
              <a
                className="secondary compact-action"
                href={`tel:${selected.patient.phone}`}
              >
                <Phone size={14} /> Call patient
              </a>
            )}
            <Link
              className="secondary compact-action"
              href={`/patients/${selected.patientId}`}
            >
              Patient 360 <ArrowRight size={14} />
            </Link>
            <div className="review-safety-note">
              <ShieldCheck size={15} />
              <span>Clinical interpretation stays with the assigned clinician.</span>
            </div>
          </div>
        </section>

        {error && (
          <div className="card glass alert-error section page-enter">
            <b>Review needs attention.</b>
            <p>{error}</p>
          </div>
        )}
        {message && (
          <div className="card glass section page-enter inline-feedback">
            <b>{message}</b>
          </div>
        )}
        {success && (
          <div className="card glass success-card section page-enter">
            <CheckCircle2 size={20} />
            <div>
              <b>Review completed.</b>
              <span>The information is now available for clinician review.</span>
            </div>
          </div>
        )}

        <div
          className="review-step-switcher section page-enter"
          role="tablist"
          aria-label="Patient review workflow pages"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeStep === 'APPOINTMENT'}
            className={`review-step-tab ${activeStep === 'APPOINTMENT' ? 'active' : ''}`}
            onClick={() => setActiveStep('APPOINTMENT')}
          >
            <span className="review-step-num">
              {selected.appointmentId ? <Check size={13} /> : '1'}
            </span>
            <div>
              <b>Contact &amp; Appointment</b>
              <small>
                {selected.appointmentId
                  ? 'Appointment booked'
                  : contactConfirmed
                    ? 'Ready to book slot'
                    : `Contact: ${label(selected.contactStatus)}`}
              </small>
            </div>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeStep === 'QUESTIONNAIRE'}
            className={`review-step-tab ${activeStep === 'QUESTIONNAIRE' ? 'active' : ''}`}
            onClick={() => setActiveStep('QUESTIONNAIRE')}
          >
            <span className="review-step-num">
              {selected.coordinatorIntakeAt ? <Check size={13} /> : '2'}
            </span>
            <div>
              <b>Questionnaire &amp; Review Flow</b>
              <small>
                {selected.coordinatorIntakeAt
                  ? 'Intake saved · continue handoff'
                  : selected.appointmentId
                    ? 'Ready for coordinator intake'
                    : 'Unlocks after appointment'}
              </small>
            </div>
          </button>
        </div>

        {activeStep === 'APPOINTMENT' && (
          <div className="review-step-page section page-enter">
            <section className="card glass review-step-card">
              <div className="section-head">
                <div>
                  <div className="eyebrow">Step 1A · Patient contact</div>
                  <h2>Confirm patient availability</h2>
                  <span className="muted">
                    Record the call outcome or verify the patient&apos;s WhatsApp reply before booking.
                  </span>
                </div>
                <span
                  className={`badge ${
                    selected.contactStatus === 'UNANSWERED'
                      ? 'danger'
                      : selected.contactStatus === 'CONTACTED'
                        ? 'success'
                        : selected.contactStatus === 'MESSAGE_QUEUED'
                          ? 'blue'
                          : 'warn'
                  }`}
                >
                  {label(selected.contactStatus)}
                </span>
              </div>

              <div className="review-contact-compact-bar">
                {selected.patient.phone ? (
                  <a
                    className="secondary compact-action"
                    href={`tel:${selected.patient.phone}`}
                  >
                    <Phone size={14} /> Call {selected.patient.phone}
                  </a>
                ) : (
                  <span className="muted">No phone number recorded.</span>
                )}
                {selected.patient.whatsapp && (
                  <span className="muted review-whatsapp-hint">
                    <MessageSquareText size={14} /> WhatsApp reminders send automatically on the
                    review due date when opted in.
                  </span>
                )}
              </div>

              {selected.patient.whatsapp &&
                selected.patient.whatsappConsentStatus !== 'GRANTED' && (
                  <div className="patient-review-next-action">
                    <b>WhatsApp opt-in is not recorded</b>
                    <p>
                      Only record consent after the patient explicitly agrees to non-clinical care
                      reminders on WhatsApp.
                    </p>
                    <label>
                      Consent capture method
                      <select
                        value={whatsappConsentSource}
                        onChange={(event) =>
                          setWhatsappConsentSource(
                            event.target.value as typeof whatsappConsentSource,
                          )
                        }
                      >
                        <option value="VERBAL">Verbal</option>
                        <option value="WRITTEN">Written</option>
                        <option value="DIGITAL">Digital</option>
                      </select>
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={whatsappConsentConfirmed}
                        onChange={(event) =>
                          setWhatsappConsentConfirmed(event.target.checked)
                        }
                      />{' '}
                      I confirm the patient has explicitly agreed to WhatsApp care reminders.
                    </label>
                    <button
                      type="button"
                      className="secondary compact-action"
                      disabled={!whatsappConsentConfirmed || savingWhatsAppConsent}
                      onClick={() => void saveWhatsAppConsent()}
                    >
                      {savingWhatsAppConsent ? 'Recording…' : 'Record WhatsApp opt-in'}
                    </button>
                  </div>
                )}

              <div className="patient-review-next-action">
                <b>WhatsApp status</b>
                <p>
                  {whatsappState.communication
                    ? `${whatsappState.communication.status.replaceAll('_', ' ')}${
                        whatsappState.communication.failureReason
                          ? ` · ${whatsappState.communication.failureReason}`
                          : ''
                      }`
                    : 'No WhatsApp reminder sent for this review.'}
                </p>
                {whatsappState.messages.map((item, index) => (
                  <p key={`${item.receivedAt}-${index}`}>
                    {new Date(item.receivedAt).toLocaleString()} ·{' '}
                    {item.isOptOut
                      ? 'Opt-out received'
                      : item.matchStatus === 'MATCHED'
                        ? item.text || 'Message received'
                        : 'Unmatched incoming message'}
                  </p>
                ))}
              </div>

              <div className="contact-outcome-row">
                <input
                  value={contactNotes}
                  onChange={(e) => setContactNotes(e.target.value)}
                  placeholder="Optional contact note — e.g. agreed to visit next week"
                />
                <button
                  type="button"
                  className="secondary compact-action"
                  aria-pressed={selected.contactStatus === 'CONTACTED'}
                  disabled={
                    contacting ||
                    (selected.contactStatus === 'MESSAGE_QUEUED' && !whatsappCallReady)
                  }
                  onClick={() => void updateContact('CONTACTED')}
                >
                  {contacting ? (
                    <LoaderCircle size={14} className="button-spinner" />
                  ) : (
                    <Check size={14} />
                  )}
                  {contacting
                    ? 'Saving…'
                    : selected.contactStatus === 'CONTACTED'
                      ? 'Contact recorded'
                      : selected.contactStatus === 'MESSAGE_QUEUED' && !whatsappCallReady
                        ? 'Wait before calling'
                        : 'Record call answered'}
                </button>
                <button
                  type="button"
                  className="secondary compact-action danger-action"
                  aria-pressed={selected.contactStatus === 'UNANSWERED'}
                  disabled={
                    contacting ||
                    (selected.contactStatus === 'MESSAGE_QUEUED' && !whatsappCallReady)
                  }
                  onClick={() => void updateContact('UNANSWERED')}
                >
                  {contacting ? (
                    <LoaderCircle size={14} className="button-spinner" />
                  ) : (
                    <UserRoundX size={14} />
                  )}
                  {contacting
                    ? 'Saving…'
                    : selected.contactStatus === 'UNANSWERED'
                      ? 'Unanswered recorded'
                      : 'Record unanswered call'}
                </button>
              </div>

              {selected.contactStatus === 'MESSAGE_QUEUED' &&
                !selected.whatsappReplyAppointmentAt && (
                  <div className="patient-review-next-action">
                    <p>
                      {selected.whatsappReplyReceivedAt
                        ? 'A WhatsApp reply arrived. Review the message and record the patient-confirmed date and time.'
                        : whatsappCallReady
                          ? 'The patient has not replied. A coordinator has been notified; call the patient and record the outcome.'
                          : `Waiting for the patient to reply. A coordinator call alert is due after ${
                              selected.whatsappReplyDeadlineAt
                                ? new Date(selected.whatsappReplyDeadlineAt).toLocaleString()
                                : '24 hours'
                            }.`}
                    </p>
                    {whatsappState.messages.some((item) => item.isOptOut) ? (
                      <p>
                        The patient opted out of WhatsApp messages. Use an approved alternate
                        contact method.
                      </p>
                    ) : (
                      <div className="review-appointment-box">
                        <AppointmentDateTimePicker
                          id="whatsapp-proposed-appointment"
                          label="Date and time confirmed by the patient"
                          hint="Enter the future date and time the patient explicitly confirmed."
                          value={whatsappReplyStartsAt}
                          onChange={setWhatsappReplyStartsAt}
                        />
                        <button
                          type="button"
                          className="secondary compact-action"
                          disabled={
                            contacting || !isValidFutureAppointment(whatsappReplyStartsAt)
                          }
                          onClick={() => void verifyWhatsAppReply()}
                        >
                          {contacting ? 'Saving…' : 'Record confirmed reply time'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
            </section>

            <section className="card glass review-step-card">
              <div className="section-head">
                <div>
                  <div className="eyebrow">Step 1B · Appointment booking</div>
                  <h2>Book the confirmed slot</h2>
                  <span className="muted">
                    {selected.appointmentId
                      ? 'Appointment is scheduled. Proceed to the questionnaire and review flow.'
                      : selected.whatsappReplyReceivedAt
                        ? 'Book the date and time the patient confirmed by WhatsApp.'
                        : selected.contactStatus === 'CONTACTED'
                          ? 'Book the date and time agreed by phone.'
                          : 'Record patient confirmation above before booking.'}
                  </span>
                </div>
                <CalendarDays size={20} />
              </div>

              {selected.appointmentId ? (
                <div className="review-appointment-confirmed">
                  <CheckCircle2 size={18} />
                  <div>
                    <b>Appointment booked</b>
                    <span>
                      {selected.appointmentStartsAt
                        ? new Date(selected.appointmentStartsAt).toLocaleString()
                        : 'Scheduled for this review'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="primary compact-action"
                    onClick={() => setActiveStep('QUESTIONNAIRE')}
                  >
                    Continue to questionnaire <ArrowRight size={14} />
                  </button>
                </div>
              ) : contactConfirmed ? (
                <div className="review-appointment-box">
                  <AppointmentDateTimePicker
                    id="review-book-appointment"
                    label="Confirmed appointment date and time"
                    value={
                      appointmentStartsAt || toLocalDateTime(selected.whatsappReplyAppointmentAt)
                    }
                    onChange={setAppointmentStartsAt}
                    hint="Use the date and time agreed with the patient."
                  />
                  <div className="review-appointment-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void bookAppointment()}
                      disabled={
                        bookingAppointment ||
                        !isValidFutureAppointment(
                          appointmentStartsAt ||
                            toLocalDateTime(selected.whatsappReplyAppointmentAt),
                        )
                      }
                    >
                      {bookingAppointment ? (
                        'Booking…'
                      ) : (
                        <>
                          <CalendarDays size={15} /> Book confirmed appointment
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="empty-state compact">
                  <CalendarClock size={18} />
                  <b>Waiting for patient confirmation</b>
                  <span>
                    Record an answered call or confirmed WhatsApp reply to unlock appointment
                    booking.
                  </span>
                </div>
              )}
            </section>
          </div>
        )}

        {activeStep === 'QUESTIONNAIRE' && (
          <div className="review-step-page section page-enter">
            <section className="card glass review-step-card review-intake-panel">
              <div className="section-head">
                <div>
                  <div className="eyebrow">Step 2 · Coordinator review intake</div>
                  <h2>Questionnaire &amp; clinical handoff</h2>
                  <span className="muted">
                    Questions are generated from a minimal, de-identified signal set. Patient
                    name, contact details, record IDs, free-text notes and exact readings are not
                    sent to the external question AI.
                  </span>
                </div>
                <ClipboardCheck size={20} />
              </div>

              {!selected.appointmentId && (
                <div className="patient-review-next-action">
                  <p>
                    Book the patient-confirmed appointment first to unlock the coordinator
                    questionnaire.
                  </p>
                  <button
                    type="button"
                    className="primary compact-action"
                    onClick={() => setActiveStep('APPOINTMENT')}
                  >
                    <ChevronLeft size={14} /> Go to Contact &amp; Appointment
                  </button>
                </div>
              )}

              {selected.appointmentId && selected.coordinatorIntakeAt && (
                <div className="review-intake-saved">
                  <CheckCircle2 size={18} />
                  <div>
                    <b>Coordinator intake saved</b>
                    <span>
                      {selected.reviewType === 'LAB_ONLY'
                        ? 'Lab-only pathway · waiting for report upload'
                        : 'Clinical review intake is separate from OPD and has been sent to the assigned clinician.'}
                    </span>
                    <ul>
                      {(selected.answers || []).map((answer) => (
                        <li key={answer.questionId}>
                          <b>{answer.question}</b>
                          <span>{answer.answer || 'Not answered'}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {selected.appointmentId && !selected.coordinatorIntakeAt && (
                <>
                  <div className="review-path-picker" role="group" aria-label="Review path">
                    <label>
                      <input
                        type="radio"
                        name="reviewType"
                        checked={reviewType === 'CLINIC_REVIEW'}
                        onChange={() => setReviewType('CLINIC_REVIEW')}
                      />
                      <Stethoscope size={16} />
                      <span>
                        <b>Clinic review</b>
                        <small>Send intake to the clinician appointment worklist</small>
                      </span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="reviewType"
                        checked={reviewType === 'LAB_ONLY'}
                        onChange={() => setReviewType('LAB_ONLY')}
                      />
                      <FlaskConical size={16} />
                      <span>
                        <b>Lab only</b>
                        <small>Skip clinician consult; upload the result next</small>
                      </span>
                    </label>
                  </div>

                  <div className="review-question-tools">
                    {visitBrief?.missingInformation?.length ? (
                      <div className="coordinator-detail-chips">
                        {visitBrief.missingInformation.map((item) => (
                          <span key={item.key}>{item.label}</span>
                        ))}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="secondary compact-action"
                      onClick={() => void regenerateQuestions()}
                      disabled={!visitBrief}
                    >
                      Regenerate questions
                    </button>
                  </div>

                  {!visitBrief && (
                    <div className="empty-state compact">
                      <LoaderCircle size={16} className="button-spinner" />
                      <span>Preparing review questions…</span>
                    </div>
                  )}

                  <div className="review-question-grid">
                    {visitBrief?.questions.map((question, index) => (
                      <label className="review-question" key={question.id}>
                        <span>
                          <b>
                            {index + 1}. {question.question}
                          </b>
                          <small className="muted">{question.reason}</small>
                        </span>
                        {question.answerType === 'TEXT' ? (
                          <textarea
                            rows={2}
                            value={answers[question.id] || ''}
                            onChange={(event) =>
                              setAnswers((current) => ({
                                ...current,
                                [question.id]: event.target.value,
                              }))
                            }
                            placeholder="Record the patient's response"
                          />
                        ) : (
                          <select
                            value={answers[question.id] || ''}
                            onChange={(event) =>
                              setAnswers((current) => ({
                                ...current,
                                [question.id]: event.target.value,
                              }))
                            }
                          >
                            <option value="">Select response</option>
                            {[...(question.choices || []), 'Unknown', 'Declined']
                              .filter(
                                (item, itemIndex, all) => all.indexOf(item) === itemIndex,
                              )
                              .map((choice) => (
                                <option key={choice} value={choice}>
                                  {choice}
                                </option>
                              ))}
                          </select>
                        )}
                      </label>
                    ))}
                  </div>

                  {visitBrief?.questions.length && reviewType === 'CLINIC_REVIEW' ? (
                    <div className="review-vitals-entry">
                      <div className="review-vitals-title">
                        <HeartPulse size={17} />
                        <b>Clinic measurements</b>
                        <span>Recorded once and reused in OPD</span>
                      </div>
                      <label>
                        <span>Blood pressure (mmHg)</span>
                        <div className="review-bp-fields">
                          <input
                            inputMode="numeric"
                            type="number"
                            min="40"
                            max="300"
                            value={systolic}
                            onChange={(event) => setSystolic(event.target.value)}
                            placeholder="Systolic"
                          />
                          <span>/</span>
                          <input
                            inputMode="numeric"
                            type="number"
                            min="20"
                            max="200"
                            value={diastolic}
                            onChange={(event) => setDiastolic(event.target.value)}
                            placeholder="Diastolic"
                          />
                        </div>
                      </label>
                      <label>
                        <span>
                          Pulse <small>optional</small>
                        </span>
                        <input
                          inputMode="numeric"
                          type="number"
                          min="20"
                          max="250"
                          value={pulse}
                          onChange={(event) => setPulse(event.target.value)}
                          placeholder="bpm"
                        />
                      </label>
                      <label>
                        <span>
                          Weight <small>optional</small>
                        </span>
                        <input
                          inputMode="decimal"
                          type="number"
                          min="1"
                          max="500"
                          step="0.1"
                          value={weight}
                          onChange={(event) => setWeight(event.target.value)}
                          placeholder="kg"
                        />
                      </label>
                    </div>
                  ) : null}

                  <div className="review-submit-row">
                    <span className="muted">
                      Intake is stored separately from the clinician assessment.
                    </span>
                    <button
                      type="button"
                      className="primary"
                      disabled={savingIntake || !visitBrief?.questions.length}
                      onClick={() => void saveIntake()}
                    >
                      {savingIntake ? (
                        <LoaderCircle size={16} className="button-spinner" />
                      ) : reviewType === 'LAB_ONLY' ? (
                        <FlaskConical size={16} />
                      ) : (
                        <Stethoscope size={16} />
                      )}
                      {savingIntake
                        ? 'Saving intake…'
                        : reviewType === 'LAB_ONLY'
                          ? 'Save lab-only intake'
                          : 'Send to clinician'}
                    </button>
                  </div>
                </>
              )}

              {selected.reviewType === 'LAB_ONLY' &&
                selected.coordinatorIntakeAt &&
                !selected.opdVisitId && (
                  <div className="patient-review-next-action">
                    <p>
                      {selected.labDocumentId
                        ? 'Lab result uploaded. Close the coordinator handoff; clinician lab review continues separately.'
                        : 'Upload the lab report to finish this lab-only follow-up. Vitals and clinician assessment are not required.'}
                    </p>
                    {!selected.labDocumentId ? (
                      <label className="review-lab-upload">
                        {uploadingLab ? 'Uploading lab report…' : 'Select lab report (PDF)'}
                        <input
                          type="file"
                          accept="application/pdf"
                          disabled={uploadingLab}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            if (file) void uploadReviewLab(file);
                            event.currentTarget.value = '';
                          }}
                        />
                      </label>
                    ) : (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => void completeReview()}
                        disabled={savingReview}
                      >
                        {savingReview ? 'Closing…' : 'Close lab follow-up'}
                      </button>
                    )}
                  </div>
                )}

              {selected.reviewType === 'LAB_ONLY' &&
                selected.coordinatorIntakeAt &&
                selected.opdVisitId && (
                  <div className="patient-review-next-action">
                    <p>
                      {selected.orderedInvestigations?.length && !selected.labDocumentId
                        ? 'A clinician ordered lab tests. Upload the results from the coordinator follow-up queue.'
                        : selected.medicationChanged && !selected.prescriptionDocumentId
                          ? 'The clinician changed medication. Upload the signed prescription from the coordinator follow-up queue.'
                          : selected.labOrderId || selected.medicationChanged
                            ? 'Required documents are uploaded. Wait for processing to finish, then close this review.'
                            : 'The clinician requested a care-plan follow-up. Review the handoff before closing.'}
                    </p>
                    {((selected.labOrderId && !selected.labDocumentId) ||
                      (selected.medicationChanged && !selected.prescriptionDocumentId)) && (
                      <Link className="secondary" href="/lab-followups">
                        Open coordinator follow-up queue <ArrowRight size={15} />
                      </Link>
                    )}
                    {selected.planUpdateDraftId && (
                      <Link
                        className="secondary"
                        href={`/patients/${selected.patientId}/care-plan-drafts`}
                      >
                        View care-plan amendment <ArrowRight size={15} />
                      </Link>
                    )}
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void completeReview()}
                      disabled={
                        savingReview ||
                        Boolean(selected.labOrderId && !selected.labDocumentId) ||
                        Boolean(selected.medicationChanged && !selected.prescriptionDocumentId)
                      }
                    >
                      {savingReview ? 'Closing…' : 'Close patient review'}
                    </button>
                  </div>
                )}

              {selected.reviewType !== 'LAB_ONLY' &&
                selected.coordinatorIntakeAt &&
                !selected.opdVisitId && (
                  <div className="patient-review-next-action">
                    <p>
                      Review intake sent to the clinician. The appointment is marked active on
                      their dashboard.
                    </p>
                  </div>
                )}
            </section>

            <section className="card glass review-step-card patient-review-journey-card">
              <div className="section-head">
                <div>
                  <div className="eyebrow">Review progress</div>
                  <h2>Coordinator → clinician → follow-up</h2>
                  <span className="muted">
                    Coordinator answers and vitals are stored as review intake. OPD documentation
                    is a separate clinical encounter.
                  </span>
                </div>
                <ClipboardCheck size={20} />
              </div>
              <div className="patient-review-steps" aria-label="Patient review progress">
                {[
                  {
                    label: 'Contact patient',
                    done:
                      selected.contactStatus === 'CONTACTED' ||
                      Boolean(selected.whatsappReplyReceivedAt),
                    current:
                      selected.contactStatus === 'NOT_CONTACTED' ||
                      selected.contactStatus === 'UNANSWERED' ||
                      (selected.contactStatus === 'MESSAGE_QUEUED' &&
                        !selected.whatsappReplyReceivedAt),
                    skipped: false,
                  },
                  {
                    label: 'Appointment',
                    done: Boolean(selected.appointmentId),
                    current:
                      (selected.contactStatus === 'CONTACTED' ||
                        Boolean(selected.whatsappReplyReceivedAt)) &&
                      !selected.appointmentId,
                    skipped: false,
                  },
                  {
                    label: 'Review intake',
                    done: Boolean(selected.coordinatorIntakeAt),
                    current: Boolean(selected.appointmentId) && !selected.coordinatorIntakeAt,
                    skipped: false,
                  },
                  ...(selected.reviewType === 'LAB_ONLY'
                    ? [
                        {
                          label: 'Upload lab result',
                          done: Boolean(selected.labDocumentId),
                          current:
                            Boolean(selected.coordinatorIntakeAt) && !selected.labDocumentId,
                          skipped: false,
                        },
                        {
                          label: 'Review close',
                          done: selected.status === 'COMPLETED',
                          current:
                            Boolean(selected.labDocumentId) && selected.status !== 'COMPLETED',
                          skipped: false,
                        },
                      ]
                    : [
                        {
                          label: 'Clinician assessment',
                          done: ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(
                            selected.opdVisitStatus ?? '',
                          ),
                          current:
                            Boolean(selected.opdVisitId) && selected.opdVisitStatus === 'OPEN',
                          skipped: false,
                        },
                        {
                          label: 'Prescription linked',
                          done: Boolean(selected.prescriptionDocumentId),
                          current:
                            Boolean(selected.medicationChanged) &&
                            ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(
                              selected.opdVisitStatus ?? '',
                            ) &&
                            !selected.prescriptionDocumentId,
                          skipped: !selected.medicationChanged,
                        },
                        {
                          label: 'Care-plan draft',
                          done: Boolean(selected.planUpdateDraftId),
                          current:
                            selected.opdVisitOutcome === 'PLAN_UPDATE_REQUIRED' &&
                            !selected.planUpdateDraftId,
                          skipped: selected.opdVisitOutcome === 'NO_PLAN_CHANGE',
                        },
                        {
                          label: 'Review close',
                          done: selected.status === 'COMPLETED',
                          current:
                            Boolean(selected.opdVisitId) &&
                            ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(
                              selected.opdVisitStatus ?? '',
                            ) &&
                            selected.status !== 'COMPLETED',
                          skipped: false,
                        },
                      ]),
                ].map((step, index, steps) => (
                  <div
                    className={`patient-review-step ${
                      step.done ? 'done' : step.current ? 'current' : step.skipped ? 'skipped' : ''
                    }`}
                    key={step.label}
                  >
                    <span>{step.done ? <Check size={14} /> : step.skipped ? '–' : index + 1}</span>
                    <b>
                      {step.label}
                      {step.skipped ? ' · N/A' : ''}
                    </b>
                    {index < steps.length - 1 && <i aria-hidden="true" />}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </Shell>
    );
  }

  return (
    <Shell
      title="Patient review queue"
      subtitle="Contact the patient, book the confirmed appointment, record the review intake, then route to clinician OPD or lab-only follow-up."
    >
      <section className="hero glass page-enter coordinator-todo-hero">
        <div>
          <div className="eyebrow">Coordinator review pipeline</div>
          <h2>Contact patient → Appointment → Intake → Clinician</h2>
          <p>
            Select a patient review to confirm availability, book an appointment, and complete the
            coordinator intake questionnaire.
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() => void load(true)}
          disabled={refreshing}
        >
          <RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />{' '}
          {refreshing ? 'Refreshing…' : 'Refresh reviews'}
        </button>
      </section>

      {error && (
        <div className="card glass alert-error section page-enter">
          <b>Reviews unavailable.</b>
          <p>{error}</p>
          <button type="button" className="secondary" onClick={() => void load(true)}>
            Try again
          </button>
        </div>
      )}
      {message && (
        <div className="card glass section page-enter inline-feedback">
          <b>{message}</b>
        </div>
      )}

      {!reviews && !error && (
        <div className="grid g4 section">
          {[1, 2, 3, 4].map((i) => (
            <div className="card glass skeleton-stat" key={i} />
          ))}
        </div>
      )}

      {reviews && (
        <>
          <section
            className="worklist-overview-grid section page-enter"
            aria-label="Patient review overview"
          >
            <button
              type="button"
              className="card glass worklist-overview-card tone-teal"
              onClick={() => setStageFilter('ALL')}
            >
              <div className="worklist-overview-head">
                <span className="worklist-overview-icon teal">
                  <Users size={16} />
                </span>
                <small>Pending reviews</small>
              </div>
              <strong>{queueCounts.all}</strong>
              <span className="muted">Open or in progress</span>
            </button>

            <button
              type="button"
              className={`card glass worklist-overview-card ${
                queueCounts.high > 0 ? 'tone-danger' : 'tone-neutral'
              }`}
              onClick={() => setStageFilter('ALL')}
            >
              <div className="worklist-overview-head">
                <span className="worklist-overview-icon danger">
                  <AlertTriangle size={16} />
                </span>
                <small>Act now</small>
              </div>
              <strong>{queueCounts.high}</strong>
              <span className="muted">Overdue or due within 24h</span>
            </button>

            <button
              type="button"
              className={`card glass worklist-overview-card ${
                queueCounts.CONTACT_PENDING > 0 ? 'tone-amber' : 'tone-neutral'
              }`}
              onClick={() => setStageFilter('CONTACT_PENDING')}
            >
              <div className="worklist-overview-head">
                <span className="worklist-overview-icon amber">
                  <Phone size={16} />
                </span>
                <small>Contact pending</small>
              </div>
              <strong>{queueCounts.CONTACT_PENDING}</strong>
              <span className="muted">Awaiting patient confirmation</span>
            </button>

            <button
              type="button"
              className={`card glass worklist-overview-card ${
                queueCounts.INTAKE_PENDING > 0 ? 'tone-teal' : 'tone-neutral'
              }`}
              onClick={() => setStageFilter('INTAKE_PENDING')}
            >
              <div className="worklist-overview-head">
                <span className="worklist-overview-icon teal">
                  <ClipboardCheck size={16} />
                </span>
                <small>Intake pending</small>
              </div>
              <strong>{queueCounts.INTAKE_PENDING}</strong>
              <span className="muted">Appointment booked · ready for intake</span>
            </button>
          </section>

          <section className="card glass section page-enter worklist-nav-card">
            <div className="worklist-toolbar">
              <label className="coordinator-search worklist-search">
                <Search size={16} />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search patient, MRN, condition, milestone or status…"
                  aria-label="Search patient reviews"
                />
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  disabled={!search}
                >
                  <XCircle size={15} />
                </button>
              </label>
            </div>

            <div
              className="worklist-subfilter-row review-queue-stage-tabs"
              role="group"
              aria-label="Filter patient reviews by stage"
            >
              <button
                type="button"
                className={`worklist-subfilter ${stageFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => setStageFilter('ALL')}
              >
                All reviews <span>{queueCounts.all}</span>
              </button>
              <button
                type="button"
                className={`worklist-subfilter ${
                  stageFilter === 'CONTACT_PENDING' ? 'active' : ''
                }`}
                onClick={() => setStageFilter('CONTACT_PENDING')}
              >
                Contact pending <span>{queueCounts.CONTACT_PENDING}</span>
              </button>
              <button
                type="button"
                className={`worklist-subfilter ${
                  stageFilter === 'APPOINTMENT_PENDING' ? 'active' : ''
                }`}
                onClick={() => setStageFilter('APPOINTMENT_PENDING')}
              >
                Appointment pending <span>{queueCounts.APPOINTMENT_PENDING}</span>
              </button>
              <button
                type="button"
                className={`worklist-subfilter ${
                  stageFilter === 'INTAKE_PENDING' ? 'active' : ''
                }`}
                onClick={() => setStageFilter('INTAKE_PENDING')}
              >
                Intake pending <span>{queueCounts.INTAKE_PENDING}</span>
              </button>
              <button
                type="button"
                className={`worklist-subfilter ${
                  stageFilter === 'CLINICIAN_HANDOFF' ? 'active' : ''
                }`}
                onClick={() => setStageFilter('CLINICIAN_HANDOFF')}
              >
                Clinician handoff <span>{queueCounts.CLINICIAN_HANDOFF}</span>
              </button>
            </div>
          </section>

          <section className="card glass section page-enter coordinator-queue-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">Active reviews</div>
                <h2>Patient reviews</h2>
                <span className="muted">
                  Each row shows the current workflow stage and next required action.
                </span>
              </div>
              <span className="badge blue">{filteredReviews.length}</span>
            </div>

            {filteredReviews.length === 0 ? (
              <div className="empty-state compact">
                <CheckCircle2 size={20} />
                <b>{reviews.length === 0 ? 'No reviews waiting' : 'No matching reviews'}</b>
                <span>
                  {reviews.length === 0
                    ? 'When a care-plan milestone requires coordinator follow-up, it will appear here.'
                    : 'Try another stage filter or clear your search.'}
                </span>
              </div>
            ) : (
              <div className="worklist-rows">
                {filteredReviews.map(({ review, stageInfo }) => {
                  const dueText = review.daysOverdue
                    ? `${review.daysOverdue} day${review.daysOverdue === 1 ? '' : 's'} overdue`
                    : `Due ${formatDate(review.dueAt)}`;

                  return (
                    <article className="worklist-row-card" key={review._id}>
                      <div className="worklist-row-main">
                        <div
                          className={`coordinator-priority-dot ${review.priority.toLowerCase()}`}
                          aria-hidden="true"
                        />
                        <div className="worklist-row-summary">
                          <div className="worklist-row-title">
                            <b className="review-row-patient-name">{review.patient.name}</b>
                            <span className="worklist-mrn">
                              {review.patient.medicalRecordNumber || 'No MRN'}
                            </span>
                            <span className="worklist-meta-pill">{formatDay(review)}</span>
                            <span className="worklist-meta-text">
                              {review.reviewType === 'LAB_ONLY' ? 'Lab only' : 'Clinic review'}
                              {review.patient.condition
                                ? ` · ${label(review.patient.condition)}`
                                : ''}
                            </span>
                          </div>
                          <div className="worklist-row-subline">
                            <span className={review.daysOverdue ? 'worklist-text-danger' : ''}>
                              {dueText}
                            </span>
                            <span>·</span>
                            <span>Next: {stageInfo.nextActionLabel}</span>
                            <span>·</span>
                            <span>Contact: {label(review.contactStatus)}</span>
                          </div>
                        </div>

                        <div className="worklist-row-right">
                          <span className={`badge ${stageBadgeTone(stageInfo.stage)}`}>
                            {stageInfo.stageLabel}
                          </span>
                          <button
                            type="button"
                            className="primary compact-action"
                            onClick={() => openReview(review)}
                          >
                            {review.coordinatorIntakeAt
                              ? 'Continue review'
                              : review.appointmentId
                                ? 'Start questionnaire'
                                : 'Open review'}
                            <ArrowRight size={13} />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </Shell>
  );
}

export default function CoordinatorReviews() {
  return (
    <Gate>
      <RoleGate allowed={['CLINIC_COORDINATOR']}>
        <Suspense fallback={null}>
          <ReviewsPage />
        </Suspense>
      </RoleGate>
    </Gate>
  );
}
