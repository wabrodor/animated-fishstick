"use client";

import MedicationSafetyWorkspace from "@/components/MedicationSafetyWorkspace";

import { CoordinatorEnrollment } from "@/components/CordinatorEnrollment";
import { PatientAppActivationCard } from "@/components/PatientAppActivationCard";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  Activity,
  AlertTriangle,
  FileText,
  Pill,
  RefreshCw,
  CalendarDays,
  CalendarCheck,
  MessageSquareText,
  MessageCircle,
  MoreHorizontal,
  Check,
  ClipboardList,
  Clock3,
  HeartPulse,
  ShieldCheck,
  Stethoscope,
  Users,
  X,
  Phone,
  ClipboardCheck,
  CheckCircle2,
  Sparkles,
  PencilLine,
  CircleCheck,
  CircleAlert,
} from "lucide-react";

import { Shell, Gate } from "@/components/Shell";

import {
  clinicalSignals,
  diagnoses,
  labDocuments,
  labInterpretation,
  labResults,
  uploadLabDocument,
  patientAppointments,
  bookPatientAppointment,
  updatePatientAppointment,
  updateLabAiConsent,
  retryLabDocument,
  fetchLabDocumentFile,
  medications,
  medicationHistory,
  carePlanExecution,
  carePlanCommunications,
  reviewClinicalSignal,
  reviewLabInterpretation,
  opd,
  opdTriageStatus,
  createOpdVisit,
  acknowledgeOpdTriage,
  overrideOpdTriage,
  completeOpdVisit,
  coordinatorReviews,
  patientById,
  patientCases,
  createPatientServiceCase,
  patientVitals,
  patientApexGeneralHistory,
  patientExpertOpinions,
  requestApexCareExpertOpinion,
  decideApexCareExpertOpinion,
  prescriptionDocuments,
  medicationDrafts,
  transitionMilestone,
  plans,
  patientNutritionPlans,
  progressSummary,
  uploadPrescription,
  reuploadPrescription,
  submitMedicationDraft,
  finalizeMedicationDraft,
} from "@/lib/api";

import type {
  CarePlan,
  Diagnosis,
  OpdVisit,
  Patient,
  ServiceCase,
  VitalRecord,
  ClinicalSignal,
  LabDocument,
  LabInterpretation,
  LabResult,
  Appointment,
  Medication,
  MedicationHistoryRecord,
  CarePlanExecution,
  PrescriptionDocument,
  MedicationDraft,
  ApexCareGeneralHistoryPatientSnapshot,
  ApexCareGeneralHistoryAnswer,
  CoordinatorReview,
  NutritionPlan,
} from "@/types/api";

import { ClinicalProgressSummary } from '@/components/ClinicalProgressSummary';
import { AppointmentDateTimePicker, isValidFutureAppointment } from '@/components/AppointmentDateTimePicker';
import { APEX_GENERAL_HISTORY_SECTIONS } from '@/lib/apex-general-history';
import { patientCommunicationPreferenceSummary, sexAtBirthLabel } from '@/lib/communication-preferences';

function labStructuringMessage(errorCode?: string) {
  if (errorCode?.includes('INVALID_JSON') || errorCode?.includes('EMPTY_RESPONSE')) {
    return 'The AI provider accepted the request, but its reply could not be read as structured results. You can retry extraction or review the original report manually.';
  }
  if (errorCode?.includes('NO_CANDIDATES_RETURNED') || errorCode?.includes('NO_STRUCTURED_RESULTS')) {
    return 'The AI provider did not identify any result rows in the OCR text. Check that the report is readable, then retry or review it manually.';
  }
  if (errorCode?.includes('SOURCE_ROW') || errorCode?.includes('NOT_IN_SOURCE') || errorCode?.includes('AI_CANDIDATES_REQUIRE_MANUAL_REVIEW')) {
    return 'The AI reply contained rows that could not be verified against the uploaded report, so they were not accepted. Retry extraction or review the report manually.';
  }
  return 'The OCR completed, but the result rows could not be processed. Retry extraction or review the original report manually.';
}


type LabUiProgress = {
  state: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  percent: number;
  label: string;
  detail: string;
};

function getLabUiProgress(doc: LabDocument): LabUiProgress {
  if (doc.extractionStatus === 'FAILED' || doc.structuringStatus === 'FAILED') {
    return {
      state: 'FAILED',
      percent: 100,
      label: 'We could not finish processing this report',
      detail: 'The report is uploaded, but the test results could not be prepared. A team member can review it or retry processing.',
    };
  }

  if (doc.interpretationStatus === 'FAILED') {
    return {
      state: 'FAILED',
      percent: 100,
      label: 'Lab results are ready, but the AI summary needs attention',
      detail: 'The extracted test results are saved. A clinician can still review them while the AI summary is checked.',
    };
  }

  if (doc.structuringStatus === 'COMPLETED') {
    if (doc.interpretationStatus === 'PROCESSING') {
      return {
        state: 'PROCESSING',
        percent: 88,
        label: 'Preparing the clinician summary',
        detail: 'Your test results are ready. The clinical summary is being prepared.',
      };
    }

    return {
      state: 'COMPLETED',
      percent: 100,
      label: 'Report ready for clinician review',
      detail: doc.interpretationStatus === 'NOT_STARTED'
        ? 'The test values have been extracted and are ready for clinician review.'
        : 'The report has been processed successfully.',
    };
  }

  if (doc.extractionStatus === 'COMPLETED') {
    return {
      state: 'PROCESSING',
      percent: doc.structuringStatus === 'PROCESSING' ? 68 : 52,
      label: 'Organising the test results',
      detail: 'The report has been read. We are preparing the results for review.',
    };
  }

  return {
    state: 'PROCESSING',
    percent: doc.extractionStatus === 'PROCESSING' ? 34 : 18,
    label: 'Reading the uploaded report',
    detail: 'Please keep this page open or return later. This usually takes a short time.',
  };
}

type Section = "overview" | "care" | "vitals" | "labs" | "signals" | "appointments" | "medications" | "opd" | "services";

function asLocalDateTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function Badge({ s }: { s?: string }) {
  const tone =
    s === "ACTIVE" || s === "COMPLETED" || s === "CONFIRMED"
      ? "success"
      : s === "OVERDUE" || s === "CANCELLED"
        ? "danger"
        : s === "REQUESTED" || s === "PENDING" || s === "SCHEDULED"
          ? "warn"
          : "blue";

  return (
    <span className={`badge ${tone}`}>
      {(s || "UNKNOWN").replaceAll("_", " ")}
    </span>
  );
}

function readRole() {
  try {
    const raw = localStorage.getItem("apexcare_user");

    if (!raw) {
      return {
        clinician: false,
        coordinator: false,
        admin: false,
      };
    }

    const user = JSON.parse(raw) as {
      roles?: string[];
    };

    return {
      clinician: user.roles?.includes("CLINICIAN") === true,
      coordinator: user.roles?.includes("CLINIC_COORDINATOR") === true,
      admin: user.roles?.includes("CLINIC_ADMIN") === true,
    };
  } catch {
    return {
      clinician: false,
      coordinator: false,
      admin: false,
    };
  }
}

function initials(patient: Patient) {
  return `${patient.name.first[0] || ""}${patient.name.last?.[0] || ""}`;
}

export default function PatientPage() {
  const { patientId } = useParams<{
    patientId: string;
  }>();

  const [patient, setPatient] = useState<Patient | null>(null);

  const [diagnosesList, setDiagnosesList] = useState<Diagnosis[]>([]);

  const [carePlans, setCarePlans] = useState<CarePlan[]>([]);
  const [nutritionPlans, setNutritionPlans] = useState<NutritionPlan[]>([]);

  const [vitals, setVitals] = useState<VitalRecord[]>([]);

  const [opdVisits, setOpdVisits] = useState<OpdVisit[]>([]);

  const [services, setServices] = useState<ServiceCase[]>([]);
  const [labDocs, setLabDocs] = useState<LabDocument[]>([]);
  const [labData, setLabData] = useState<Record<string, { results: LabResult[]; interpretation?: LabInterpretation }>>({});
  const [labSummaryDrafts, setLabSummaryDrafts] = useState<Record<string, { clinician: string; patient: string }>>({});
  const [labUploadBusy, setLabUploadBusy] = useState(false);
  const [labUploadFeedback, setLabUploadFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [labReviewId, setLabReviewId] = useState<string | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentStart, setAppointmentStart] = useState('');
  const [appointmentType, setAppointmentType] = useState<Appointment['type']>('FOLLOW_UP');
  const [appointmentReason, setAppointmentReason] = useState('');
  const [appointmentRescheduleNote, setAppointmentRescheduleNote] = useState('');
  const [rescheduleAppointmentId, setRescheduleAppointmentId] = useState<string | null>(null);
  const [rescheduleStartsAt, setRescheduleStartsAt] = useState('');
  const [appointmentBusy, setAppointmentBusy] = useState(false);
  const [appointmentFeedback, setAppointmentFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [reviewClock, setReviewClock] = useState(Date.now());
  const [signals, setSignals] = useState<ClinicalSignal[]>([]);
  const [expertOpinions, setExpertOpinions] = useState<import('@/types/api').ApexCareExpertOpinion[]>([]);
  const [expertDecisionNotes, setExpertDecisionNotes] = useState<Record<string, string>>({});
  const [opdAppointmentId, setOpdAppointmentId] = useState('');
  const [opdLinkedReviewId, setOpdLinkedReviewId] = useState('');
  const [opdPatientReview, setOpdPatientReview] = useState<CoordinatorReview | null>(null);
  const [medicationList, setMedicationList] = useState<Medication[]>([]);
  const [medicationHistoryList, setMedicationHistoryList] = useState<MedicationHistoryRecord[]>([]);
  const [prescriptions, setPrescriptions] = useState<PrescriptionDocument[]>([]);
  const [prescriptionDrafts, setPrescriptionDrafts] = useState<Record<string, MedicationDraft[]>>({});
  const [execution, setExecution] = useState<CarePlanExecution | null>(null);
  const [communications, setCommunications] = useState<Array<Record<string, unknown>>>([]);
  const [clinicalActionBusy, setClinicalActionBusy] = useState<string | null>(null);
  const [prescriptionUploadBusy, setPrescriptionUploadBusy] = useState(false);
  const [prescriptionReuploadBusyId, setPrescriptionReuploadBusyId] = useState<string | null>(null);
  const [prescriptionMessage, setPrescriptionMessage] = useState<string | null>(null);
  const [opdBusy, setOpdBusy] = useState(false);
  const [opdMessage, setOpdMessage] = useState<string | null>(null);
  const [opdTriageEnabled, setOpdTriageEnabled] = useState(false);
  const [opdPregnancyStatus, setOpdPregnancyStatus] = useState<'NO' | 'YES' | 'POSSIBLE' | 'UNKNOWN'>('UNKNOWN');
  const [opdPostpartum, setOpdPostpartum] = useState<'NO' | 'YES' | 'UNKNOWN'>('UNKNOWN');
  const [opdEmergency, setOpdEmergency] = useState<Record<string, 'YES' | 'NO' | 'UNKNOWN'>>({ focalNeurologicalDeficit: 'UNKNOWN', alteredConsciousness: 'UNKNOWN', seizure: 'UNKNOWN', suddenSevereHeadache: 'UNKNOWN', acuteVisualLoss: 'UNKNOWN', chestPain: 'UNKNOWN', severeBreathlessness: 'UNKNOWN', aorticSyndromeConcern: 'UNKNOWN', syncopeOrInstability: 'UNKNOWN' });
  const [opdRepeats, setOpdRepeats] = useState([{ systolic: '', diastolic: '' }, { systolic: '', diastolic: '' }, { systolic: '', diastolic: '' }]);
  const [opdRepeatArm, setOpdRepeatArm] = useState<'LEFT' | 'RIGHT' | 'NOT_RECORDED'>('NOT_RECORDED');
  const [opdCuffSize, setOpdCuffSize] = useState('');
  const [opdDeviceIdentifier, setOpdDeviceIdentifier] = useState('');
  const [opdDeviceType, setOpdDeviceType] = useState('');
  const [opdMedicationIssue, setOpdMedicationIssue] = useState<'YES' | 'NO' | 'UNKNOWN'>('UNKNOWN');
  const [opdRecentTreatmentChange, setOpdRecentTreatmentChange] = useState<'YES' | 'NO' | 'UNKNOWN'>('UNKNOWN');
  const [opdAdverseEffect, setOpdAdverseEffect] = useState<'YES' | 'NO' | 'UNKNOWN'>('UNKNOWN');
  const [opdMedicationListConfirmed, setOpdMedicationListConfirmed] = useState<'YES' | 'NO' | 'UNKNOWN'>('UNKNOWN');
  const [opdNonRed, setOpdNonRed] = useState<Record<string, 'YES' | 'NO' | 'UNKNOWN'>>({ isolatedHeadache: 'UNKNOWN', nosebleed: 'UNKNOWN', anxietyPanic: 'UNKNOWN', dizziness: 'UNKNOWN', palpitations: 'UNKNOWN', mildBreathlessness: 'UNKNOWN' });
  const [opdReason, setOpdReason] = useState('');
  const [opdOnset, setOpdOnset] = useState('');
  const [opdSymptoms, setOpdSymptoms] = useState('');
  const [opdSystolic, setOpdSystolic] = useState('');
  const [opdDiastolic, setOpdDiastolic] = useState('');
  const [opdContext, setOpdContext] = useState('');
  const [opdAssessment, setOpdAssessment] = useState<Record<string, string>>({});
  const [opdPlanAdjustment, setOpdPlanAdjustment] = useState<Record<string, string>>({});
  const [opdOrderedInvestigations, setOpdOrderedInvestigations] = useState<Record<string, string[]>>({});
  const [opdOtherInvestigation, setOpdOtherInvestigation] = useState<Record<string, string>>({});
  const [opdMedicationChanged, setOpdMedicationChanged] = useState<Record<string, boolean>>({});
  const [opdDisposition, setOpdDisposition] = useState<Record<string, 'NO_CHRONIC_PLAN_CHANGE' | 'REQUEST_CARE_PLAN_REVISION' | 'REFER_OR_TRANSFER'>>({});
  const [opdReferralDestination, setOpdReferralDestination] = useState<Record<string, string>>({});
  const [opdOverrideLevel, setOpdOverrideLevel] = useState<Record<string, string>>({});
  const [opdOverrideReason, setOpdOverrideReason] = useState<Record<string, string>>({});
  const [opdDietitianReason, setOpdDietitianReason] = useState<Record<string, string>>({});
  const [generalHistory, setGeneralHistory] = useState<ApexCareGeneralHistoryPatientSnapshot | null>(null);
  const [generalHistoryLoading, setGeneralHistoryLoading] = useState(false);
  const [generalHistoryError, setGeneralHistoryError] = useState<string | null>(null);

  const [clinicalSummary, setClinicalSummary] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [clinicalSummaryLoading, setClinicalSummaryLoading] = useState(true);

  // ==========================================================
  // PAGE STATE
  // ==========================================================

  const [section, setSection] = useState<Section>("overview");

  const [message, setMessage] = useState("");

  const [busy, setBusy] = useState(false);

  const roles = readRole();

  const clinician = roles.clinician;
  const coordinator = roles.coordinator;
  const admin = roles.admin;
  // Coordinators must never receive or render clinical signal data, even if an
  // account happens to carry both CLINICIAN and CLINIC_COORDINATOR roles.
  const canViewClinicalSignals = clinician && !coordinator;

  // ==========================================================
  // NEW: Patient lifecycle state
  //
  // NOT_ENROLLED     -> coordinator must complete consent first
  // CARE_PLAN_REVIEW -> enrolment is complete; AI care-plan
  //                     preparation/review is in progress
  // ACTIVE_CARE      -> normal Patient 360 + Visit Assist
  // ==========================================================
  const isCoordinatorEnrollmentPending =
    coordinator && patient?.enrollmentStatus === 'NOT_ENROLLED';

  const isCarePlanReview =
    coordinator && patient?.enrollmentStatus === 'CARE_PLAN_REVIEW';

  // ==========================================================
  // LOAD PATIENT 360
  //
  // Patient identity is critical.
  // Everything else is secondary and must not break the page.
  // ==========================================================



  async function refresh() {
    const patientRecord = await patientById(patientId);

    setPatient(patientRecord);
    try { const triageStatus = await opdTriageStatus(); setOpdTriageEnabled(triageStatus.enabled); } catch { setOpdTriageEnabled(false); }

    const appointmentsResult = await Promise.allSettled([patientAppointments(patientId)]);
    if (appointmentsResult[0].status === 'fulfilled') setAppointments(appointmentsResult[0].value);

    const [
      diagnosisResult,
      carePlanResult,
      vitalsResult,
      opdResult,
      serviceResult,
      nutritionResult,
    ] = await Promise.allSettled([
      diagnoses(patientId),
      plans(patientId),
      patientVitals(patientId),
      opd(patientId),
      patientCases(patientId),
      patientNutritionPlans(patientId),
    ]);

    if (diagnosisResult.status === "fulfilled") {
      setDiagnosesList(diagnosisResult.value);
    }

    if (carePlanResult.status === "fulfilled") {
      setCarePlans(carePlanResult.value);
    }

    if (vitalsResult.status === "fulfilled") {
      setVitals(vitalsResult.value);
    }

    if (opdResult.status === "fulfilled") {
      setOpdVisits(opdResult.value);
    }

    if (serviceResult.status === "fulfilled") {
      setServices(serviceResult.value);
    }
    if (nutritionResult.status === "fulfilled") setNutritionPlans(nutritionResult.value);

    const [medsResult, prescriptionResult, medicationHistoryResult] = await Promise.allSettled([
      medications(patientId),
      prescriptionDocuments(patientId),
      medicationHistory(patientId),
    ]);

    if (medsResult.status === "fulfilled") setMedicationList(medsResult.value);
    if (medicationHistoryResult.status === "fulfilled") setMedicationHistoryList(medicationHistoryResult.value);
    if (prescriptionResult.status === "fulfilled") {
      setPrescriptions(prescriptionResult.value);
      const draftEntries = await Promise.all(prescriptionResult.value.slice(0, 6).map(async (document) => {
        try { return [document._id, await medicationDrafts(patientId, document._id)] as const; } catch { return [document._id, []] as const; }
      }));
      setPrescriptionDrafts(Object.fromEntries(draftEntries));
    }

    if (coordinator) {
      const communicationResult = await Promise.allSettled([carePlanCommunications(patientId)]);
      if (communicationResult[0].status === "fulfilled") setCommunications(communicationResult[0].value);
    }

    if (clinician || coordinator) {
      setGeneralHistoryLoading(true);
      setGeneralHistoryError(null);
      const [labsResult, signalResult, historyResult, expertOpinionResult] = await Promise.allSettled([
        labDocuments(patientId),
        canViewClinicalSignals ? clinicalSignals(patientId) : Promise.resolve([]),
        clinician ? patientApexGeneralHistory(patientId) : Promise.resolve(null),
        canViewClinicalSignals ? patientExpertOpinions(patientId) : Promise.resolve([]),
      ]);
      if (canViewClinicalSignals && expertOpinionResult.status === 'fulfilled') setExpertOpinions(expertOpinionResult.value);
      if (historyResult.status === 'fulfilled') {
        setGeneralHistory(historyResult.value);
      } else {
        setGeneralHistory(null);
        setGeneralHistoryError(historyResult.reason instanceof Error ? historyResult.reason.message : 'Unable to load coordinator-recorded history.');
      }
      setGeneralHistoryLoading(false);
      if (labsResult.status === "fulfilled") {
        setLabDocs(labsResult.value);
        const entries = clinician ? await Promise.all(labsResult.value.slice(0, 8).map(async (doc) => {
          try {
            const [resultSet, interpretation] = await Promise.allSettled([labResults(patientId, doc._id), labInterpretation(patientId, doc._id)]);
            return [doc._id, { results: resultSet.status === "fulfilled" ? resultSet.value.results : [], interpretation: interpretation.status === "fulfilled" ? interpretation.value : undefined }] as const;
          } catch { return [doc._id, { results: [] }] as const; }
        })) : [];
        setLabData(Object.fromEntries(entries));
      }
      if (canViewClinicalSignals && signalResult.status === "fulfilled") setSignals(signalResult.value);
    }

    // --------------------------------------------------------
    // Clinician-only clinical intelligence
    // --------------------------------------------------------

    if (clinician) {
      setClinicalSummaryLoading(true);
      try {
        const [summaryResult] = await Promise.allSettled([progressSummary(patientId)]);
        if (summaryResult.status === "fulfilled") {
          setClinicalSummary(summaryResult.value);
        } else {
          setClinicalSummary(null);
        }
      } finally {
        setClinicalSummaryLoading(false);
      }
    }

    if (carePlanResult.status === "fulfilled" && carePlanResult.value[0]) {
      const executionResult = await Promise.allSettled([carePlanExecution(patientId, carePlanResult.value[0]._id)]);
      if (executionResult[0].status === "fulfilled") setExecution(executionResult[0].value);
    }
  }


  // Refresh just the lab panel. The OCR and AI jobs run in the background,
  // so a full Patient 360 reload is unnecessary while waiting for a report.
  const refreshLabRecords = useCallback(async () => {
    const documents = await labDocuments(patientId);
    setLabDocs(documents);

    if (!clinician) return;
    const entries = await Promise.all(documents.slice(0, 8).map(async (doc) => {
      const [resultSet, interpretation] = await Promise.allSettled([
        labResults(patientId, doc._id),
        labInterpretation(patientId, doc._id),
      ]);
      return [doc._id, {
        results: resultSet.status === 'fulfilled' ? resultSet.value.results : [],
        interpretation: interpretation.status === 'fulfilled' ? interpretation.value : undefined,
      }] as const;
    }));
    setLabData(Object.fromEntries(entries));
  }, [patientId, clinician]);

  useEffect(() => {
    // While OCR, result structuring or interpretation is running, refresh the
    // lab panel every 5 seconds so the clinician does not have to reload.
    if (section !== 'labs' || (!clinician && !coordinator)) return;
    const stillProcessing = labDocs.some((doc) =>
      ['NOT_STARTED', 'QUEUED', 'PROCESSING'].includes(doc.extractionStatus ?? '') ||
      ['NOT_STARTED', 'PROCESSING'].includes(doc.structuringStatus ?? '') ||
      ['NOT_STARTED', 'PROCESSING'].includes(doc.interpretationStatus ?? '') ||
      (!doc.interpretationStatus && doc.structuringStatus === 'COMPLETED')
    );
    if (!stillProcessing) return;

    const timer = window.setInterval(() => {
      void refreshLabRecords().catch((error) => {
        console.error('[Patient 360] Lab panel refresh failed.', error);
      });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [section, clinician, coordinator, labDocs, refreshLabRecords]);

  useEffect(() => {
    refresh().catch((error) => {
      setMessage(
        error instanceof Error ? error.message : "Unable to load patient.",
      );
    });
  }, [patientId, clinician, coordinator]);

  useEffect(() => {
    if (section !== 'medications' || window.location.hash !== '#prescription-upload') return;
    const target = document.getElementById('prescription-upload');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [section, prescriptions.length]);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    const allowedRequestedSections = ['overview', 'care', 'vitals', 'labs', 'appointments', 'medications', 'opd', 'services'];
    if (requested === 'signals' && canViewClinicalSignals) setSection('signals');
    else if (requested && allowedRequestedSections.includes(requested)) setSection(requested as Section);
    else if (requested === 'signals' && !canViewClinicalSignals) setSection('overview');
    const reviewId = new URLSearchParams(window.location.search).get('reviewId');
    if (reviewId && coordinator) {
      setOpdLinkedReviewId(reviewId);
      void coordinatorReviews('OPEN').then((reviews) => {
        const review = reviews.find((item) => item._id === reviewId && item.patientId === patientId);
        if (!review) { setAppointmentFeedback({ text: 'This patient review is not open for scheduling.', error: true }); return; }
        if (review.opdVisitId) {
          setSection('opd');
          setOpdLinkedReviewId('');
          setOpdAppointmentId(review.appointmentId || '');
          setOpdMessage('This patient review is already linked to its OPD encounter. Continue from the encounter timeline below.');
        } else {
          setOpdPatientReview(review);
          setOpdAppointmentId(review.appointmentId || '');
          setAppointmentStart(asLocalDateTime(review.whatsappReplyAppointmentAt));
          setAppointmentReason(`Care-plan follow-up · ${review.milestone.key.replaceAll('_', ' ')}`);
          setSection(review.coordinatorIntakeAt && requested === 'labs' && review.reviewType === 'LAB_ONLY' ? 'labs' : requested === 'opd' && review.coordinatorIntakeAt ? 'opd' : 'appointments');
        }
      }).catch((error) => setOpdMessage(error instanceof Error ? error.message : 'Unable to load this patient review.'));
    }
  }, []);

  useEffect(() => {
    if (!opdPatientReview?.whatsappReplyDeadlineAt) return;
    const timer = window.setInterval(() => setReviewClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [opdPatientReview?.whatsappReplyDeadlineAt]);

  async function handleMilestone(milestoneId: string, action: 'COMPLETE' | 'SKIP') {
    if (!activePlan) return;
    setClinicalActionBusy(`milestone:${milestoneId}`);
    try {
      const result = await transitionMilestone(patientId, activePlan._id, milestoneId, action);
      if (execution) {
        setExecution({ ...execution, milestones: execution.milestones.map((item) => String(item._id) === milestoneId ? { ...item, ...(result as { milestone?: Record<string, unknown> }).milestone } : item) });
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to update the care milestone.'); } finally { setClinicalActionBusy(null); }
  }

  async function handleLabReview(
    documentId: string,
    decision: 'APPROVED' | 'MODIFIED' | 'REJECTED',
    summaries?: { clinicianApprovedSummary: string; patientApprovedSummary: string },
  ) {
    setClinicalActionBusy(`lab:${documentId}`);
    setMessage("");
    try {
      const updated = await reviewLabInterpretation(patientId, documentId, { decision, ...summaries });
      setLabData((current) => ({ ...current, [documentId]: { ...current[documentId], interpretation: updated } }));
      setLabSummaryDrafts((current) => {
        const next = { ...current };
        delete next[documentId];
        return next;
      });
      setMessage(decision === 'REJECTED' ? 'Lab interpretation rejected.' : 'Lab interpretation approved and the patient-friendly summary has been published.');
      if (canViewClinicalSignals && decision !== 'REJECTED') setSignals(await clinicalSignals(patientId));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to review the lab interpretation.');
    } finally {
      setClinicalActionBusy(null);
    }
  }

  async function handleLabUpload(file?: File) {
    if (!file) return;
    setLabUploadFeedback(null);
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setLabUploadFeedback({ text: 'Choose a PDF lab report.', error: true });
      return;
    }
    setLabUploadBusy(true);
    try {
      const reviewId = new URLSearchParams(window.location.search).get('reviewId') || undefined;
      setLabReviewId(reviewId || null);
      await uploadLabDocument(patientId, file, reviewId);
      setLabUploadFeedback({ text: reviewId ? 'Lab report uploaded and linked to the lab-only review. Return to the review queue to close it.' : 'Lab report uploaded. OCR and extraction are queued.', error: false });
      await refreshLabRecords();
    } catch (error) {
      setLabUploadFeedback({ text: error instanceof Error ? error.message : 'Unable to upload the lab report.', error: true });
    } finally { setLabUploadBusy(false); }
  }

  async function handleLabRetry(documentId: string, stage: 'OCR' | 'AI_EXTRACTION' | 'INTERPRETATION') {
    setClinicalActionBusy(`lab-retry:${documentId}`);
    try {
      await retryLabDocument(patientId, documentId, stage);
      setMessage(`${stage === 'OCR' ? 'OCR' : stage === 'AI_EXTRACTION' ? 'AI extraction' : 'AI interpretation'} retry queued.`);
      await refreshLabRecords();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to retry document processing.'); }
    finally { setClinicalActionBusy(null); }
  }

  async function handleLabAiConsent(status: 'GRANTED' | 'DECLINED') {
    setLabUploadFeedback(null);
    setClinicalActionBusy('lab-consent');
    try {
      const consent = await updateLabAiConsent(patientId, status);
      setPatient((current) => current ? { ...current, labAiProcessingConsent: consent } : current);
      if (status === 'GRANTED') {
        const blockedDocuments = labDocs.filter((doc) => doc.safeLastErrorCode === 'LAB_AI_PATIENT_CONSENT_REQUIRED');
        const retryResults = await Promise.allSettled(blockedDocuments.map((doc) => retryLabDocument(patientId, doc._id, 'INTERPRETATION')));
        const queued = retryResults.filter((result) => result.status === 'fulfilled').length;
        setLabUploadFeedback({ text: `Patient consent recorded. ${queued ? `${queued} waiting interpretation${queued === 1 ? ' was' : 's were'} queued again. ` : ''}Minimized lab data is sent only if clinic AI processing is enabled.`, error: false });
        await refresh();
      } else {
        setLabUploadFeedback({ text: 'Patient declined external lab AI processing. Results remain available for clinician review without an AI interpretation.', error: false });
      }
    } catch (error) {
      setLabUploadFeedback({ text: error instanceof Error ? error.message : 'Unable to record lab AI consent.', error: true });
    } finally { setClinicalActionBusy(null); }
  }

  async function handleOpenLabFile(documentId: string) {
    try {
      const blob = await fetchLabDocumentFile(patientId, documentId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to open the lab report.'); }
  }

  async function handleBookAppointment() {
    if (opdPatientReview) {
      const contactConfirmed = opdPatientReview.contactStatus === 'CONTACTED';
      const whatsappConfirmed = Boolean(opdPatientReview.whatsappReplyReceivedAt && opdPatientReview.whatsappReplyAppointmentAt && new Date(opdPatientReview.whatsappReplyAppointmentAt).getTime() === new Date(appointmentStart).getTime());
      if (!contactConfirmed && !whatsappConfirmed) {
        setAppointmentFeedback({ text: opdPatientReview.contactStatus === 'MESSAGE_QUEUED' ? 'Wait for the patient’s WhatsApp reply, record the date they confirmed, or call them after the reply window.' : 'Contact the patient and confirm a date before booking the appointment.', error: true });
        return;
      }
    }
    if (!isValidFutureAppointment(appointmentStart)) {
      setAppointmentFeedback({ text: 'Choose an appointment date and time in the future.', error: true });
      return;
    }
    setAppointmentBusy(true);
    setAppointmentFeedback(null);
    try {
      const created = await bookPatientAppointment(patientId, {
        startsAt: new Date(appointmentStart).toISOString(),
        type: appointmentType,
        ...(appointmentReason.trim() ? { reason: appointmentReason.trim() } : {}),
        ...(opdPatientReview ? { patientReviewId: opdPatientReview._id } : {}),
      });
      setAppointments((current) => [created, ...current].sort((a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime()));
      setAppointmentFeedback({ text: 'Appointment booked.', error: false });
      if (opdPatientReview) {
        setOpdPatientReview({ ...opdPatientReview, appointmentId: created._id, appointmentStartsAt: created.startsAt, appointmentStatus: created.status });
        setOpdAppointmentId(created._id);
      }
      setAppointmentReason('');
    } catch (error) {
      setAppointmentFeedback({ text: error instanceof Error ? error.message : 'Unable to book the appointment.', error: true });
    } finally { setAppointmentBusy(false); }
  }

  function startReviewIntake() {
    if (!opdPatientReview?.appointmentId) {
      setAppointmentFeedback({ text: 'Book the patient-confirmed appointment before opening the intake step.', error: true });
      return;
    }
    setOpdAppointmentId(opdPatientReview.appointmentId);
    setOpdLinkedReviewId(opdPatientReview._id);
    setOpdReason(`Care-plan follow-up · ${opdPatientReview.milestone.key.replaceAll('_', ' ')}`);
    setSection('opd');
  }

  function openAppointmentInOpd(appointment: Appointment) {
    setOpdAppointmentId(appointment._id);
    setOpdReason(appointment.reason || `${appointment.type.replaceAll('_', ' ').toLowerCase()} visit`);
    if (appointment.patientReviewId) {
      setOpdLinkedReviewId(appointment.patientReviewId);
      if (opdPatientReview?._id !== appointment.patientReviewId) {
        void coordinatorReviews('OPEN').then((reviews) => {
          const review = reviews.find((item) => item._id === appointment.patientReviewId && item.patientId === patientId);
          if (review) {
            setOpdPatientReview(review);
          }
        });
      }
    }
    setOpdMessage('This OPD encounter will be linked to the selected appointment. It is marked complete only when the clinician completes the visit.');
    setSection('opd');
  }

  async function handleAppointmentChange(appointmentId: string, input: { startsAt?: string; status?: 'SCHEDULED' | 'CANCELLED' | 'NO_SHOW'; rescheduleNote?: string }): Promise<boolean> {
    setAppointmentBusy(true);
    setAppointmentFeedback(null);
    try {
      const updated = await updatePatientAppointment(patientId, appointmentId, input);
      setAppointments((current) => current.map((appointment) => appointment._id === appointmentId ? updated : appointment).sort((a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime()));
      setAppointmentFeedback({ text: input.startsAt ? 'Appointment rescheduled.' : 'Appointment updated.', error: false });
      return true;
    } catch (error) {
      setAppointmentFeedback({ text: error instanceof Error ? error.message : 'Unable to update the appointment.', error: true });
      return false;
    } finally { setAppointmentBusy(false); }
  }

  async function handleSignalReview(signalId: string, decision: 'ACTION_REQUIRED' | 'REVIEWED' | 'DISMISSED', notes?: string) {
    if (!canViewClinicalSignals) return;
    setClinicalActionBusy(`signal:${signalId}`);
    setMessage("");
    try {
      const result = await reviewClinicalSignal(signalId, { decision, notes });
      if (decision === 'ACTION_REQUIRED' && result.task) {
        const task = result.task;
        setSignals((current) => current.map((signal) => signal._id === signalId ? {
          ...result.signal,
          coordinatorFollowUp: {
            taskId: task._id,
            carePlanId: task.carePlanId,
            status: task.status,
            dueAt: task.dueAt,
            assignedCoordinatorUserId: task.assignedCoordinatorUserId ?? null,
            assignedCoordinatorName: task.assignedCoordinatorName ?? null,
            claimedAt: task.claimedAt ?? null,
            outcome: task.coordinatorOutcome ?? null,
            outcomeNotes: task.coordinatorOutcomeNotes ?? null,
            outcomeAt: task.coordinatorOutcomeAt ?? null,
            outcomeByUserId: task.coordinatorOutcomeByUserId ?? null,
          },
        } : signal));
      } else {
        setSignals((current) => current.map((signal) => signal._id === signalId ? {
          ...result.signal,
          coordinatorFollowUp: result.signal.coordinatorFollowUp ?? signal.coordinatorFollowUp,
        } : signal));
      }
      setMessage(decision === 'ACTION_REQUIRED' ? 'Follow-up added to the clinic coordinator worklist. The clinical signal will remain open for clinician review.' : decision === 'DISMISSED' ? 'Clinical signal dismissed.' : 'Clinical signal reviewed.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to review the clinical signal.');
    } finally {
      setClinicalActionBusy(null);
    }
  }

  async function handleExpertOpinionRequest(signal: ClinicalSignal) {
    if (!canViewClinicalSignals) return;
    const evidence = signal.evidence && typeof signal.evidence === 'object' ? signal.evidence as Record<string, unknown> : {};
    const documentId = String(evidence.labDocumentId || '');
    if (!documentId) { setMessage('This lab signal is missing its source report link. Open the lab report and confirm the source before requesting review.'); return; }
    setClinicalActionBusy(`expert:${signal._id}`); setMessage('');
    try { await requestApexCareExpertOpinion(patientId, documentId, signal._id); setExpertOpinions(await patientExpertOpinions(patientId)); setMessage('Expert opinion requested. The referred report is now in the ApexCare coordinator queue.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to request an expert opinion.'); }
    finally { setClinicalActionBusy(null); }
  }

  async function handleExpertOpinionDecision(caseId: string, decision: 'ACCEPTED' | 'MODIFIED' | 'DECLINED') {
    const notes = expertDecisionNotes[caseId]?.trim();
    if (decision !== 'DECLINED' && !notes) { setMessage('Record the clinician-confirmed care-plan change before generating an amendment.'); return; }
    setClinicalActionBusy(`expert-decision:${caseId}`); setMessage('');
    try {
      const result = await decideApexCareExpertOpinion(patientId, caseId, { decision, notes });
      setExpertOpinions((current) => current.filter((item) => item._id !== caseId));
      setMessage(result.carePlanDraft ? 'A care-plan amendment draft is ready for your review and approval.' : 'Expert opinion declined and recorded.');
      setExpertDecisionNotes((current) => ({ ...current, [caseId]: '' }));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to record the expert-opinion decision.'); }
    finally { setClinicalActionBusy(null); }
  }

  async function handlePrescriptionCapture(file: File, opdVisitId?: string) {
    if (!file.type.startsWith('image/')) { setPrescriptionMessage('Please choose a prescription image.'); return; }
    setPrescriptionUploadBusy(true);
    setPrescriptionMessage(null);
    try {
      await uploadPrescription(patientId, file, opdVisitId);
      setPrescriptionMessage(opdVisitId ? 'Prescription attached to the OPD encounter. It remains subject to clinician verification.' : 'Prescription captured. Analysis is running in the background.');
      await refresh();
    } catch (error) {
      setPrescriptionMessage(error instanceof Error ? error.message : 'Unable to capture the prescription.');
    } finally { setPrescriptionUploadBusy(false); }
  }

  async function handlePrescriptionReupload(documentId: string, file: File) {
    if (!coordinator) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setPrescriptionMessage('Choose a JPG, PNG or WebP prescription image.');
      return;
    }
    setPrescriptionReuploadBusyId(documentId);
    setPrescriptionMessage(null);
    try {
      const result = await reuploadPrescription(patientId, documentId, file);
      setPrescriptionMessage(`Corrected prescription uploaded (version ${result.uploadVersion}). A fresh analysis is running; the clinician will need to verify the new extraction.`);
      await refresh();
    } catch (error) {
      setPrescriptionMessage(error instanceof Error ? error.message : 'Unable to upload the corrected prescription.');
    } finally {
      setPrescriptionReuploadBusyId(null);
    }
  }

  async function handleOpenOpdEncounter(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOpdBusy(true); setOpdMessage(null);
    try {
      const hasSystolic = opdSystolic.trim() !== '';
      const hasDiastolic = opdDiastolic.trim() !== '';
      if (hasSystolic !== hasDiastolic) throw new Error('Enter both blood pressure values, or leave both blank.');
      const systolic = hasSystolic ? Number(opdSystolic) : undefined;
      const diastolic = hasDiastolic ? Number(opdDiastolic) : undefined;
      if (hasSystolic && (!Number.isFinite(systolic) || !Number.isFinite(diastolic))) throw new Error('Enter valid blood pressure values.');
      const isHypertensionPatient = patient?.conditions?.some((condition) => condition.code === 'HYPERTENSION' && ['CONFIRMED', 'CONTROLLED'].includes(condition.status || ''));
      const triageIntake = isHypertensionPatient && opdTriageEnabled ? {
        pregnancyStatus: opdPregnancyStatus, postpartumWithinSixWeeks: opdPostpartum, emergencyScreen: opdEmergency,
        nonRedSymptoms: opdNonRed,
        screeningReadings: hasSystolic && systolic !== undefined && diastolic !== undefined ? [{ systolic, diastolic, recordedAt: new Date().toISOString(), arm: 'NOT_RECORDED', position: 'UNKNOWN', quality: 'VALID' }] : [],
        repeatReadings: opdRepeats.filter((reading) => reading.systolic.trim() && reading.diastolic.trim()).map((reading) => ({ systolic: Number(reading.systolic), diastolic: Number(reading.diastolic), recordedAt: new Date().toISOString(), arm: opdRepeatArm, position: 'SEATED', cuffSize: opdCuffSize, deviceIdentifier: opdDeviceIdentifier, deviceType: opdDeviceType, quality: 'VALID' })),
        medicationContext: { currentListConfirmed: opdMedicationListConfirmed, missedDoses: opdMedicationIssue, recentTreatmentChange: opdRecentTreatmentChange, suspectedAdverseEffect: opdAdverseEffect },
        relevantHistory: {},
      } : undefined;
      if (triageIntake && Object.values(opdEmergency).some((answer) => answer === 'UNKNOWN')) throw new Error('Answer every emergency symptom screen with Yes or No before submitting.');
      if (triageIntake && triageIntake.repeatReadings.length !== 3) throw new Error('Enter all three standardized repeat blood pressure readings.');
      await createOpdVisit(patientId, {
        reason: opdReason,
        ...(opdAppointmentId ? { appointmentId: opdAppointmentId } : {}),
        ...(opdLinkedReviewId ? { patientReviewId: opdLinkedReviewId } : {}),
        onset: opdOnset || undefined,
        symptoms: opdSymptoms.split(',').map((item) => item.trim()).filter(Boolean),
        ...(triageIntake ? { triageIntake } : {}),
        ...(!triageIntake && hasSystolic && systolic !== undefined && diastolic !== undefined ? { vitals: { source: 'OPD', recordedAt: new Date().toISOString(), bloodPressure: { systolic, diastolic, unit: 'MMHG' as const }, measurementContext: opdContext || undefined } } : {}),
      });
      setOpdReason(''); setOpdOnset(''); setOpdSymptoms(''); setOpdSystolic(''); setOpdDiastolic(''); setOpdContext(''); setOpdAppointmentId('');
      setOpdMessage('OPD encounter opened and routed to the assigned clinician.');
      if (opdLinkedReviewId) { setOpdMessage('OPD encounter opened separately. The clinician receives this encounter alongside the coordinator review intake.'); setOpdLinkedReviewId(''); setOpdPatientReview(null); }
      await refresh();
    } catch (error) { setOpdMessage(error instanceof Error ? error.message : 'Unable to open OPD encounter.'); }
    finally { setOpdBusy(false); }
  }

  async function handleCompleteOpdEncounter(visit: OpdVisit, outcome: 'NO_PLAN_CHANGE' | 'PLAN_UPDATE_REQUIRED') {
    const assessment = opdAssessment[visit._id]?.trim();
    if (!assessment) { setOpdMessage('Enter the clinician assessment before completing the encounter.'); return; }
    const planAdjustment = opdPlanAdjustment[visit._id]?.trim();
    if (outcome === 'PLAN_UPDATE_REQUIRED' && !planAdjustment) { setOpdMessage('Describe the confirmed care-plan change before creating an amendment draft.'); return; }
    const disposition = opdDisposition[visit._id] ?? (outcome === 'PLAN_UPDATE_REQUIRED' ? 'REQUEST_CARE_PLAN_REVISION' : 'NO_CHRONIC_PLAN_CHANGE');
    const destination = opdReferralDestination[visit._id]?.trim();
    if (disposition === 'REFER_OR_TRANSFER' && !destination) { setOpdMessage('Enter the referral or transfer destination.'); return; }
    setOpdBusy(true); setOpdMessage(null);
    try {
      const orderedInvestigations = opdOrderedInvestigations[visit._id] || [];
      if (orderedInvestigations.includes('OTHER') && !opdOtherInvestigation[visit._id]?.trim()) { setOpdMessage('Describe the other laboratory investigation.'); return; }
      await completeOpdVisit(patientId, visit._id, { assessment, outcome, disposition, medicationChanged: Boolean(opdMedicationChanged[visit._id]), orderedInvestigations: orderedInvestigations as Array<'LIPID_PROFILE' | 'HBA1C' | 'CBC' | 'CRP' | 'RFT' | 'LFT' | 'OTHER'>, ...(opdOtherInvestigation[visit._id]?.trim() ? { otherInvestigation: opdOtherInvestigation[visit._id].trim() } : {}), ...(disposition === 'REFER_OR_TRANSFER' ? { referralDestination: destination, handoverAt: new Date().toISOString() } : {}), ...(outcome === 'PLAN_UPDATE_REQUIRED' ? { planAdjustment } : {}) });
      setOpdAssessment((current) => ({ ...current, [visit._id]: '' }));
      setOpdPlanAdjustment((current) => ({ ...current, [visit._id]: '' }));
      setOpdMessage(outcome === 'NO_PLAN_CHANGE' ? 'Encounter completed; the active care plan was left unchanged.' : 'Care-plan amendment draft created for clinician approval.');
      await refresh();
    } catch (error) { setOpdMessage(error instanceof Error ? error.message : 'Unable to complete OPD encounter.'); }
    finally { setOpdBusy(false); }
  }

  async function handleAcknowledgeOpdTriage(visitId: string) {
    setOpdBusy(true); setOpdMessage(null);
    try { await acknowledgeOpdTriage(patientId, visitId); setOpdMessage('OPD triage acknowledged.'); await refresh(); }
    catch (error) { setOpdMessage(error instanceof Error ? error.message : 'Unable to acknowledge OPD triage.'); }
    finally { setOpdBusy(false); }
  }

  async function handleOverrideOpdTriage(visitId: string) {
    const reason = opdOverrideReason[visitId]?.trim();
    const level = opdOverrideLevel[visitId];
    if (!reason || !level) { setOpdMessage('Select a triage level and record the clinical reason for the override.'); return; }
    setOpdBusy(true); setOpdMessage(null);
    try { await overrideOpdTriage(patientId, visitId, level, reason); setOpdMessage('Clinician triage override saved in the audit trail.'); await refresh(); }
    catch (error) { setOpdMessage(error instanceof Error ? error.message : 'Unable to save triage override.'); }
    finally { setOpdBusy(false); }
  }

  async function handleOpdDietitianReferral(visit: OpdVisit) {
    const reason = opdDietitianReason[visit._id]?.trim();
    if (!reason) { setOpdMessage('Record the clinician’s reason for the dietitian referral.'); return; }
    setOpdBusy(true); setOpdMessage(null);
    try {
      await createPatientServiceCase(patientId, { service: 'DIETITIAN', reason: `OPD ${visit._id}: ${reason}`, sourceOpdVisitId: visit._id });
      setOpdDietitianReason((current) => ({ ...current, [visit._id]: '' }));
      setOpdMessage('Dietitian referral added to the existing ApexCare service workflow and linked to this OPD encounter.');
      await refresh();
    } catch (error) { setOpdMessage(error instanceof Error ? error.message : 'Unable to request the dietitian referral.'); }
    finally { setOpdBusy(false); }
  }

  async function handleDraftSubmit(documentId: string, draft: MedicationDraft) {
    setClinicalActionBusy(`draft:${draft._id}`);
    setPrescriptionMessage(null);
    try {
      await submitMedicationDraft(patientId, documentId, draft._id, draft.medications || []);
      setPrescriptionMessage('Medication list submitted for verification.');
      await refresh();
    } catch (error) { setPrescriptionMessage(error instanceof Error ? error.message : 'Unable to submit medication list.'); }
    finally { setClinicalActionBusy(null); }
  }

  async function handleDraftFinalize(documentId: string, draft: MedicationDraft) {
    setClinicalActionBusy(`finalize:${draft._id}`);
    setPrescriptionMessage(null);
    try {
      await finalizeMedicationDraft(patientId, documentId, draft._id, 'Finalized after verification.');
      setPrescriptionMessage('Verified medicines added to the patient record.');
      await refresh();
    } catch (error) { setPrescriptionMessage(error instanceof Error ? error.message : 'Unable to finalize medicines.'); }
    finally { setClinicalActionBusy(null); }
  }

  // The Lab tab has its own lightweight refresh so background processing
  // does not reload unrelated Patient 360 sections.
  async function refreshLabPanel() {
    setClinicalActionBusy('refresh');
    try { await refreshLabRecords(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to refresh lab records.'); } finally { setClinicalActionBusy(null); }
  }

  // Keep the full Patient 360 refresh for non-lab workflows such as the
  // coordinator medical-history retry action.
  async function refreshClinicalData() {
    setClinicalActionBusy('refresh');
    try { await refresh(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to refresh clinical data.'); } finally { setClinicalActionBusy(null); }
  }

  // ==========================================================
  // DERIVED METRICS
  // ==========================================================

  const latestVital = vitals[0];

  const latestBP = latestVital?.bloodPressure;
  const emergencyBloodPressure = Boolean(
    (typeof latestBP?.systolic === 'number' && latestBP.systolic >= 180) ||
    (typeof latestBP?.diastolic === 'number' && latestBP.diastolic >= 100),
  );

  const activePlan =
    carePlans.find((plan) => plan.status === "ACTIVE") || carePlans[0];

  const latestOPD = opdVisits[0];

  const diagnosis = diagnosesList.find(
    (item) => item.condition === "HYPERTENSION",
  );

  const zeroAdherenceSignal = signals.find((signal) => {
    if (signal.status !== 'OPEN') return false;
    if (signal.sourceType !== 'ADHERENCE_REVIEW' || !signal.evidence || typeof signal.evidence !== 'object') return false;
    const evidence = signal.evidence as Record<string, unknown>;
    return Number(evidence.totalDueTasks) > 0 && Number(evidence.completionRate) === 0;
  });
  const abnormalLabSignal = signals.find((signal) => signal.status === 'OPEN' && (signal.kind === 'ABNORMAL_LAB' || signal.kind === 'URGENT_LAB'));
  const hasActionRequiredSignals = signals.some((signal) => signal.status === 'ACTION_REQUIRED');
  useEffect(() => {
    if (!canViewClinicalSignals || !patientId || !hasActionRequiredSignals) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const latest = await clinicalSignals(patientId);
        if (active) setSignals(latest);
      } catch {
        // Keep the current patient view intact when a background refresh is temporarily unavailable.
      }
    }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [patientId, canViewClinicalSignals, hasActionRequiredSignals]);

  const canOfferSignalActions = Boolean(canViewClinicalSignals && zeroAdherenceSignal && abnormalLabSignal);
  const bloodPressureTrend = vitals.filter((item) => Number.isFinite(item.bloodPressure?.systolic) && Number.isFinite(item.bloodPressure?.diastolic)).slice(0, 10).reverse();
  const bpValues = bloodPressureTrend.flatMap((item) => [item.bloodPressure!.systolic!, item.bloodPressure!.diastolic!]);
  const bpMin = bpValues.length ? Math.floor((Math.min(...bpValues) - 8) / 10) * 10 : 50;
  const bpMax = bpValues.length ? Math.ceil((Math.max(...bpValues) + 8) / 10) * 10 : 180;
  const bpX = (index: number) => bloodPressureTrend.length <= 1 ? 300 : 36 + index * (528 / (bloodPressureTrend.length - 1));
  const bpY = (value: number) => 176 - ((value - bpMin) / Math.max(1, bpMax - bpMin)) * 140;

  const carePlanDays = useMemo(() => {
    if (!activePlan?.startDate) {
      return null;
    }

    const start = new Date(activePlan.startDate).getTime();

    const now = Date.now();

    const days = Math.floor((now - start) / (1000 * 60 * 60 * 24)) + 1;

    return Math.max(1, days);
  }, [activePlan]);


async function handleEnrollmentCompleted() {
  await refresh();
}

  // ==========================================================
  // LOADING
  // ==========================================================

  return (
    <Gate>
      <Shell title="Patient 360" subtitle="Longitudinal patient workspace">
        {/* ====================================================
            BACK LINK
            ==================================================== */}

        <Link href="/patients" className="muted back-link">
          <ArrowLeft size={14} />
          Patients
        </Link>

        {!patient ? (
          <div
            className="card glass"
            style={{
              marginTop: 12,
            }}
          >
            Loading patient workspace…
          </div>
        ) : (
          <>
            {/* =================================================
                NEW: COORDINATOR ENROLMENT STATE

                A newly diagnosed patient should not enter the
                normal Patient 360 workspace until ApexCare
                enrolment is completed.
                ================================================= */}
            {isCoordinatorEnrollmentPending ? (
              <>
                <section className="patient360-header glass" style={{ marginTop: 12 }}>
                  <div className="patient360-identity">
                    <div className="patient360-avatar">
                      {initials(patient)}
                    </div>

                    <div>
                      <div className="eyebrow">New diagnosis</div>
                      <h2>
                        {patient.name.first} {patient.name.last}
                      </h2>
                      <p>
                        {patient.medicalRecordNumber || "No MRN"}
                        {" · "}
                        Hypertension · Awaiting enrolment
                        <br />Sex at birth: {sexAtBirthLabel(patient.sexAtBirth)}
                      </p>
                    </div>
                  </div>

                  <div className="patient360-status">
                    <Badge s="NOT_ENROLLED" />
                    {diagnosis && <Badge s={diagnosis.status} />}
                  </div>
                </section>

                <CoordinatorEnrollment
                  patient={patient}
                  onCompleted={handleEnrollmentCompleted}
                />
              </>
            ) : isCarePlanReview ? (
              <>
                {/* =================================================
                    NEW: POST-ENROLMENT / CARE-PLAN REVIEW STATE
                    Coordinator sees progress, not clinical content.
                    ================================================= */}
                <section className="patient360-header glass" style={{ marginTop: 12 }}>
                  <div className="patient360-identity">
                    <div className="patient360-avatar">
                      {initials(patient)}
                    </div>

                    <div>
                      <div className="eyebrow">ApexCare enrolment complete</div>
                      <h2>
                        {patient.name.first} {patient.name.last}
                      </h2>
                      <p>
                        {patient.medicalRecordNumber || "No MRN"}
                        {" · "}
                        Care-plan preparation is in progress
                      </p>
                      <p className="muted">Sex at birth: {sexAtBirthLabel(patient.sexAtBirth)}</p>
                      <p className="muted">Routine contact preferences: {patientCommunicationPreferenceSummary(patient.communicationPreferences)}</p>
                    </div>
                  </div>

                  <div className="patient360-status">
                    <Badge s="CARE_PLAN_REVIEW" />
                  </div>
                </section>

                {(readRole().coordinator || readRole().admin) && <PatientAppActivationCard patientId={patient._id} />}
                <section className="card glass" style={{ marginTop: 14 }}>
                  <div className="handoff-next">
                    <div className="handoff-next-icon">
                      <Clock3 size={20} />
                    </div>

                    <div>
                      <div className="eyebrow">Next step</div>
                      <h2>Awaiting clinician care-plan review</h2>
                      <p>
                        The patient is enrolled successfully. The AI care-plan
                        draft is being prepared for the assigned clinician.
                      </p>
                    </div>
                  </div>
                </section>
              </>
            ) : (
              <>
                {/* =================================================
                    EXISTING ACTIVE-CARE PATIENT 360
                    ================================================= */}

                {/* =================================================
                    PATIENT HEADER
                    ================================================= */}

            <section className="patient360-header glass">
              <div className="patient360-identity">
                <div className="patient360-avatar">{initials(patient)}</div>

                <div>
                  <div className="eyebrow">Hypertension program</div>

                  <h2>
                    {patient.name.first} {patient.name.last}
                  </h2>

                  <p>
                    {patient.medicalRecordNumber || "No MRN"}
                    {" · "}
                    {patient.phone || "No phone"}
                  </p>
                  <p className="muted">Sex at birth: {sexAtBirthLabel(patient.sexAtBirth)}</p>
                  <p className="muted">Routine contact preferences: {patientCommunicationPreferenceSummary(patient.communicationPreferences)}</p>
                </div>
              </div>

              <div className="patient360-status">
                <Badge s={patient.enrollmentStatus} />

                {diagnosis && <Badge s={diagnosis.status} />}

                {clinician && patient.enrollmentStatus === "CARE_PLAN_REVIEW" && (
                  <span className="badge warn">Care plan review pending</span>
                )}
              </div>
            </section>

            {(readRole().coordinator || readRole().admin) && <PatientAppActivationCard patientId={patient._id} />}

            {emergencyBloodPressure && latestBP && (
              <section className="clinic-bp-emergency" role="alert" aria-live="assertive">
                <AlertTriangle size={20} aria-hidden="true" />
                <div>
                  <strong>Emergency alert: high blood pressure</strong>
                  <p>Latest reading is {latestBP.systolic ?? '—'}/{latestBP.diastolic ?? '—'} mmHg. Notify the clinician immediately and follow the clinic emergency protocol.</p>
                </div>
              </section>
            )}

            {/* =================================================
                QUICK METRIC STRIP
                ================================================= */}

            <div className="patient360-metrics">
              <div className="metric-card glass">
                <span>Latest BP</span>

                <strong>
                  {latestBP
                    ? `${latestBP.systolic}/${latestBP.diastolic}`
                    : "—"}
                </strong>

                <small>
                  {latestVital
                    ? new Date(latestVital.recordedAt).toLocaleDateString()
                    : "No reading"}
                </small>
              </div>

              <div className="metric-card glass">
                <span>Last OPD</span>

                <strong>
                  {latestOPD
                    ? new Date(latestOPD.visitAt).toLocaleDateString()
                    : "—"}
                </strong>

                <small>{latestOPD?.reason || "No visit"}</small>
              </div>

              <div className="metric-card glass">
                <span>Care plan</span>

                <strong>{activePlan?.status || "Not active"}</strong>

                <small>
                  {carePlanDays ? `Day ${carePlanDays}` : "Not started"}
                </small>
              </div>

              <div className="metric-card glass">
                <span>ApexCare</span>

                <strong>{services.length}</strong>

                <small>Service requests</small>
              </div>
            </div>

            {/* =================================================
                GLOBAL MESSAGE
                ================================================= */}

            {message && (
              <div
                className="alert"
                style={{
                  marginTop: 14,
                }}
              >
                {message}
              </div>
            )}

            {/* =================================================
                ROLE CONTEXT
                ================================================= */}

            {coordinator && (
              <div className="patient-role-note">
                <Users size={15} />

                <span>
                  Coordinator workspace — focus on patient follow-up, visit
                  completion and care coordination.
                </span>
              </div>
            )}

            {clinician && (
              <div className="patient-role-note clinician-note">
                <Stethoscope size={15} />

                <span>
                  Clinical workspace — review patient progress, care plans and
                  clinician-only AI information.
                </span>
              </div>
            )}

            {coordinator && patient?.enrollmentStatus === "ACTIVE_CARE" && (
              <section className="card glass visit-assist-card" style={{ marginTop: 14 }}>
                <div className="section-head">
                  <div>
                    <div className="eyebrow">Coordinator reviews</div>
                    <h2>Pending patient reviews</h2>
                    <p className="muted">Use the dedicated review queue to call the patient, send an automated reminder, record unanswered contacts and complete the operational review.</p>
                  </div>
                  <Link className="primary" href="/reviews">Open review queue <ArrowUpRight size={14} /></Link>
                </div>
                <div className="privacy-note"><ShieldCheck size={14} /><span>Clinical interpretation and treatment decisions remain with the assigned clinician.</span></div>
              </section>
            )}

            {/* =================================================
                NAVIGATION
                ================================================= */}

            <div className="patient360-nav glass">
              {[
                ["overview", "Overview"],
                ["care", "Care plan"],
                ["vitals", "Vitals"],
                ...((clinician || coordinator || admin) ? [["appointments", "Appointments"]] : []),
                ...((clinician || coordinator) ? [["labs", "Labs"]] : []),
                ...(canViewClinicalSignals ? [["signals", "Clinical signals"]] : []),
                ["medications", "Medicines"],
                ["opd", "OPD"],
                ["services", "ApexCare"],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={
                    section === key ? "patient360-tab active" : "patient360-tab"
                  }
                  onClick={() => setSection(key as Section)}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* =================================================
                OVERVIEW
                ================================================= */}

            {section === "overview" && (
              <div className="patient360-grid">
                {/* MAIN COLUMN */}

                <div className="patient360-main">
                  {clinician && (clinicalSummaryLoading || clinicalSummary) && (
                    <section className="card glass">
                      {/* <div className="section-head">
                        <div>
                          <div className="eyebrow">Clinical view</div>

                          <h2>Progress summary</h2>
                        </div>

                        <Stethoscope size={19} color="#1677ff" />
                      </div> */}

                      <ClinicalProgressSummary
                        summary={clinicalSummary ?? {}}
                        loading={clinicalSummaryLoading}
                      />
                    </section>
                  )}

                  {clinician && (
                    <section className="card glass patient360-general-history">
                      <div className="section-head patient360-general-history-heading">
                        <div>
                          <div className="eyebrow">ApexCare coordinator intake</div>
                          <h2>General medical history</h2>
                          <span className="muted">Patient-reported information · read-only clinical reference</span>
                        </div>
                        <div className="patient360-general-history-badge"><FileText size={17} /><span>{generalHistory ? 'RECORDED' : 'HISTORY'}</span></div>
                      </div>

                      {generalHistoryLoading ? (
                        <div className="empty-state compact"><span className="loading-orb" /><b>Loading recorded history…</b></div>
                      ) : generalHistoryError ? (
                        <div className="alert alert-error" role="alert"><span>{generalHistoryError}</span><button type="button" className="secondary" onClick={() => void refreshClinicalData()}>Retry</button></div>
                      ) : !generalHistory ? (
                        <div className="empty-state compact"><FileText size={20} /><b>No coordinator-recorded history yet</b><span>Once the ApexCare coordinator records the baseline, it will appear here. Drafts are not shown in the clinical snapshot.</span></div>
                      ) : (
                        <>
                          <div className="patient360-general-history-meta">
                            <span><b>Recorded:</b> {generalHistory.recordedAt ? new Date(generalHistory.recordedAt).toLocaleString() : 'Date not available'}</span>
                            <span><b>Collected by:</b> {generalHistory.collectedByName || 'ApexCare coordinator'}</span>
                          </div>
                          <div className="patient360-general-history-sections">
                            {APEX_GENERAL_HISTORY_SECTIONS.map((historySection) => {
                              const answers = generalHistory.answers.filter((answer: ApexCareGeneralHistoryAnswer) => answer.section === historySection.id);
                              if (!answers.length) return null;
                              return (
                                <section className="patient360-general-history-section" key={historySection.id}>
                                  <h3>{historySection.title}</h3>
                                  {answers.map((answer) => (
                                    <article className="patient360-general-history-answer" key={answer.questionId}>
                                      <div><b>{answer.question}</b><span className={`badge ${answer.answer === 'YES' ? 'warn' : answer.answer === 'NO' ? 'success' : 'blue'}`}>{answer.answer.replaceAll('_', ' ')}</span></div>
                                      {answer.details && <p>{answer.details}</p>}
                                    </article>
                                  ))}
                                </section>
                              );
                            })}
                          </div>
                          {generalHistory.notes && <div className="patient360-general-history-notes"><b>Coordinator notes</b><p>{generalHistory.notes}</p></div>}
                          <p className="patient360-general-history-disclaimer">This is a record of information reported to the ApexCare coordinator. It is not a diagnosis, clinical verification or treatment recommendation.</p>
                        </>
                      )}
                    </section>
                  )}

                  <section className="card glass">
                    <div className="section-head">
                      <div>
                        <div className="eyebrow">Longitudinal record</div>

                        <h2>Recent activity</h2>
                      </div>

                      <span className="muted">Latest events</span>
                    </div>

                    <div className="timeline">
                      {latestOPD && (
                        <div className="timeline-item">
                          <div className="timeline-icon">
                            <CalendarDays size={16} />
                          </div>

                          <div>
                            <b>OPD visit</b>

                            <p>{latestOPD.reason}</p>

                            <span>
                              {new Date(latestOPD.visitAt).toLocaleString()}
                            </span>
                          </div>
                        </div>
                      )}

                      {latestVital && (
                        <div className="timeline-item">
                          <div className="timeline-icon">
                            <HeartPulse size={16} />
                          </div>

                          <div>
                            <b>Vital recorded</b>

                            <p>
                              {latestBP
                                ? `${latestBP.systolic}/${latestBP.diastolic} mmHg`
                                : "Vital record"}
                            </p>

                            <span>
                              {new Date(
                                latestVital.recordedAt,
                              ).toLocaleString()}
                            </span>
                          </div>
                        </div>
                      )}

                      {diagnosis && (
                        <div className="timeline-item">
                          <div className="timeline-icon">
                            <Activity size={16} />
                          </div>

                          <div>
                            <b>Hypertension diagnosis</b>

                            <p>{diagnosis.status}</p>

                            <span>
                              {new Date(
                                diagnosis.diagnosedAt,
                              ).toLocaleDateString()}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </section>
                </div>

                {/* SIDE COLUMN */}

                <aside className="patient360-side">
                  <section className="card glass">
                    <div className="section-head">
                      <h2>Care status</h2>
                    </div>

                    <div className="status-line">
                      <span>Enrollment</span>

                      <Badge s={patient.enrollmentStatus} />
                    </div>

                    <div className="status-line">
                      <span>Care plan</span>

                      <Badge s={activePlan?.status} />
                    </div>

                    <div className="status-line">
                      <span>ApexCare cases</span>

                      <strong>{services.length}</strong>
                    </div>
                  </section>

                  {coordinator && <section className="card glass">
                    <div className="section-head"><div><div className="eyebrow">Patient contact</div><h2>Message history</h2></div><MessageSquareText size={18} /></div>
                    {!communications.length && <div className="empty-state compact"><b>No automated messages yet</b><span>Messages queued from coordinator follow-up will appear here.</span></div>}
                    {communications.slice(0, 5).map((item, index) => <div className="mini-item" key={String(item._id || index)}><b>{String(item.purpose || 'Communication').replaceAll('_', ' ')}</b><span>{String(item.status || 'UNKNOWN')} · {item.createdAt ? new Date(String(item.createdAt)).toLocaleString() : 'Recent'}</span></div>)}
                  </section>}

                  <section className="card glass">
                    <div className="section-head">
                      <h2>Latest vitals</h2>

                      <HeartPulse size={18} color="#1677ff" />
                    </div>

                    <div className="big-vital">
                      <strong>
                        {latestBP
                          ? `${latestBP.systolic}/${latestBP.diastolic}`
                          : "—"}
                      </strong>

                      <span>mmHg</span>
                    </div>

                    <p className="muted">
                      {latestVital
                        ? new Date(latestVital.recordedAt).toLocaleString()
                        : "No recent vitals"}
                    </p>
                  </section>
                </aside>
              </div>
            )}

            {/* =================================================
                CARE PLAN
                ================================================= */}

            {section === "care" && (
              <div className="patient360-grid">
                <section className="card glass">
                  <div className="section-head">
                    <div>
                      <div className="eyebrow">90-day program</div>

                      <h2>Active care plan</h2>
                    </div>

                    <Badge s={activePlan?.status} />
                  </div>

                  {activePlan ? (
                    <>
                      <div className="care-plan-strip">
                        <div>
                          <span>Start</span>

                          <strong>
                            {new Date(
                              activePlan.startDate,
                            ).toLocaleDateString()}
                          </strong>
                        </div>

                        <div>
                          <span>Day</span>

                          <strong>
                            {carePlanDays || "—"}
                            /90
                          </strong>
                        </div>

                        <div>
                          <span>Goals</span>

                          <strong>{activePlan.goals.length}</strong>
                        </div>
                      </div>

                      <div className="care-goals">
                        {activePlan.goals.map((goal, index) => (
                          <div className="goal" key={index}>
                            <div className="goal-dot">
                              <Check size={13} />
                            </div>

                            <div>
                              <b>{goal.title}</b>

                              <p>{goal.target}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="empty-state">No active care plan.</div>
                  )}
                </section>

                {execution && (
                  <section className="card glass">
                    <div className="section-head"><div><div className="eyebrow">90-day execution</div><h2>Care milestones</h2></div><Badge s={String(execution.execution.status || 'ACTIVE')} /></div>
                    <div className="milestone-list">
                      {execution.milestones.map((milestone) => (
                        <div className="milestone" key={String(milestone._id)}>
                          <div className={`milestone-dot ${String(milestone.status) === 'COMPLETED' ? 'done' : ''}`}>{String(milestone.status) === 'COMPLETED' ? <Check size={13}/> : <Clock3 size={13}/>}</div>
                          <div style={{ flex: 1 }}><b>{String(milestone.title || milestone.name || milestone.key || 'Milestone')}</b><span>{String(milestone.status || 'PENDING')}</span></div>
                          {String(milestone.status) !== 'COMPLETED' && String(milestone.status) !== 'SKIPPED' && (
                            <button className="secondary" disabled={clinicalActionBusy === `milestone:${String(milestone._id)}`} onClick={() => handleMilestone(String(milestone._id), 'COMPLETE')}>Complete</button>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                <section className="card glass">
                  <div className="section-head"><div><div className="eyebrow">Dietitian care · separate from clinician care plan</div><h2>Nutrition plan</h2></div><Badge s={nutritionPlans[0]?.status} /></div>
                  {nutritionPlans[0] ? <>
                    <p>{nutritionPlans[0].summary}</p>
                    <ul>{[nutritionPlans[0].nutritionGoals, nutritionPlans[0].dietaryPattern, nutritionPlans[0].foodPreferences, nutritionPlans[0].allergiesOrIntolerances, nutritionPlans[0].activityLevel].filter(Boolean).map((item, index) => <li key={index}>{item}</li>)}</ul>
                    <small>Dietitian review due {new Date(nutritionPlans[0].nextReviewAt).toLocaleDateString()} · {nutritionPlans[0].reviewReason === 'CLINICIAN_REFERRAL' ? 'Clinician referral' : 'Routine 90-day review'}</small>
                  </> : <div className="empty-state">No nutrition plan recorded yet.</div>}
                </section>

                {clinician && <section className="card glass care-drafts-entry">
                  <div className="care-drafts-entry-icon"><ClipboardList size={20} /></div>
                  <div className="care-drafts-entry-copy"><div className="eyebrow">Clinician review</div><h2>Care-plan drafts</h2><p>Review generated plans in the dedicated full-page workspace.</p></div>
                  <Link className="primary" href={`/patients/${patientId}/care-plan-drafts`}>Review care plans <ArrowUpRight size={15} /></Link>
                </section>}
              </div>
            )}

            {/* =================================================
                VITALS
                ================================================= */}

            {section === "vitals" && (
              <div className="patient360-grid">
                <section className="card glass">
                  <div className="section-head">
                    <div>
                      <div className="eyebrow">Longitudinal monitoring</div>

                      <h2>Blood pressure</h2>
                    </div>

                    <HeartPulse size={19} color="#1677ff" />
                  </div>

                  {!bloodPressureTrend.length ? <div className="empty-state">No blood-pressure trend available.</div> : <div className="patient-bp-chart-wrap">
                    <div className="patient-bp-chart-legend"><span><i className="systolic" /> Systolic</span><span><i className="diastolic" /> Diastolic</span><small>mmHg · {bloodPressureTrend.length} readings</small></div>
                    <div className="patient-bp-chart-scroll"><svg className="patient-bp-chart" viewBox="0 0 600 220" role="img" aria-label={`Blood pressure trend from ${bloodPressureTrend.length} readings`} preserveAspectRatio="none">
                      {[0, 1, 2, 3].map((line) => { const y = 24 + line * 48; const value = Math.round(bpMax - line * ((bpMax - bpMin) / 3)); return <g key={line}><line x1="30" x2="570" y1={y} y2={y} /><text x="2" y={y + 4}>{value}</text></g>; })}
                      <polyline className="patient-bp-line systolic" points={bloodPressureTrend.map((item, index) => `${bpX(index)},${bpY(item.bloodPressure!.systolic!)}`).join(' ')} />
                      <polyline className="patient-bp-line diastolic" points={bloodPressureTrend.map((item, index) => `${bpX(index)},${bpY(item.bloodPressure!.diastolic!)}`).join(' ')} />
                      {bloodPressureTrend.map((item, index) => <g key={item._id}><circle className="patient-bp-point systolic" cx={bpX(index)} cy={bpY(item.bloodPressure!.systolic!)} r="4" /><circle className="patient-bp-point diastolic" cx={bpX(index)} cy={bpY(item.bloodPressure!.diastolic!)} r="4" /><text className="patient-bp-date" x={bpX(index)} y="210">{new Date(item.recordedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</text></g>)}
                    </svg></div>
                  </div>}
                </section>

                <section className="card glass">
                  <div className="section-head">
                    <h2>Recent readings</h2>

                    <span className="muted">{vitals.length}</span>
                  </div>

                  {vitals.slice(0, 8).map((item) => (
                    <div className="list" key={item._id}>
                      <div className="section-head">
                        <b>
                          {item.bloodPressure
                            ? `${item.bloodPressure.systolic}/${item.bloodPressure.diastolic} mmHg`
                            : "No BP"}
                        </b>

                        <span className="muted">
                          {new Date(item.recordedAt).toLocaleDateString()}
                        </span>
                      </div>

                      <p>
                        {item.source || "Recorded"}

                        {item.weightKg ? ` · ${item.weightKg} kg` : ""}
                      </p>
                    </div>
                  ))}

                  {!vitals.length && (
                    <div className="empty-state">No vitals recorded.</div>
                  )}
                </section>
              </div>
            )}

            {/* =================================================
                LAB REPORTS
                ================================================= */}

            {(clinician || coordinator || admin) && section === "appointments" && (
              <div className="patient360-grid">
                <section className="card glass">
                  {!opdPatientReview && (clinician || coordinator || admin) ? <>
                  <div className="section-head"><div><div className="eyebrow">Clinic schedule</div><h2>Book an appointment</h2><p className="muted">Care-plan follow-ups are scheduled automatically. Clinicians and coordinators can book a visit or adjust a slot.</p></div></div>
                  <div className="patient-appointment-form">
                    <AppointmentDateTimePicker id="patient-book-appointment" value={appointmentStart} onChange={setAppointmentStart} label="Appointment date and time" hint="Choose a future date and clinic time. The clinic will confirm the booking." />
                    <label><span>Visit type</span><select value={appointmentType} onChange={(event) => setAppointmentType(event.target.value as Appointment['type'])}><option value="FOLLOW_UP">Follow-up</option><option value="LAB_REVIEW">Lab review</option><option value="GENERAL">General visit</option></select></label>
                    <label className="patient-appointment-reason"><span>Reason <small>Optional</small></span><input maxLength={300} value={appointmentReason} onChange={(event) => setAppointmentReason(event.target.value)} placeholder="What should the clinician review?" /></label>
                    <button className="primary" type="button" disabled={appointmentBusy || !isValidFutureAppointment(appointmentStart)} onClick={() => void handleBookAppointment()}>{appointmentBusy ? 'Saving…' : 'Book appointment'}</button>
                  </div>
                  </> : !opdPatientReview ? <><div className="eyebrow">Clinic schedule</div><h2>Appointments</h2><p className="muted">Appointments follow the care plan. Ask the clinic coordinator to change a booking.</p></> : null}
                  {!opdPatientReview && appointmentFeedback && <p className={appointmentFeedback.error ? 'alert alert-error' : 'muted'} role={appointmentFeedback.error ? 'alert' : 'status'} aria-live="polite">{appointmentFeedback.text}</p>}
                  {!appointments.length && <div className="empty-state">No appointments are recorded for this patient.</div>}
                  {appointments.map((appointment) => {
                    const clinicianName = typeof appointment.clinicianId === 'object' ? appointment.clinicianId.name : 'Assigned clinician';
                    const hasEnded = new Date(appointment.endsAt).getTime() <= Date.now();
                    return <article className="patient-appointment-card" key={appointment._id}>
                      <div className="section-head"><div><b>{appointment.type?.replaceAll('_', ' ') || 'FOLLOW UP'}</b><span>{new Date(appointment.startsAt).toLocaleString()} · {clinicianName}</span>{appointment.reason && <small>{appointment.reason}</small>}{appointment.source === 'CARE_PLAN' && <small>Scheduled from care plan</small>}</div><Badge s={appointment.status} /></div>
                      {(coordinator || admin) && appointment.status === 'REQUESTED' && <div className="patient-appointment-actions">
                        <button className="primary" type="button" disabled={appointmentBusy} onClick={() => void handleAppointmentChange(appointment._id, { status: 'SCHEDULED' })}>{appointmentBusy ? 'Saving…' : 'Confirm requested slot'}</button>
                        <button className="secondary" type="button" disabled={appointmentBusy} onClick={() => void handleAppointmentChange(appointment._id, { status: 'CANCELLED' })}>Decline request</button>
                      </div>}
                      {(coordinator || clinician) && ['SCHEDULED', 'NEEDS_RESCHEDULE'].includes(appointment.status) && <div className="patient-appointment-actions">
                        <button className="secondary" type="button" onClick={() => openAppointmentInOpd(appointment)}>Record this visit in OPD</button>
                        <button className="secondary" type="button" disabled={appointmentBusy} onClick={() => void handleAppointmentChange(appointment._id, { status: 'CANCELLED' })}>Cancel</button>
                        {rescheduleAppointmentId === appointment._id ? <div className="patient-appointment-reschedule">
                          <AppointmentDateTimePicker id={`reschedule-${appointment._id}`} label="New appointment date and time" value={rescheduleStartsAt} onChange={setRescheduleStartsAt} hint="Choose a new future time for this appointment." />
                          <label className="patient-reschedule-note"><span>Rescheduling note</span><input aria-label="Rescheduling note" maxLength={500} value={appointmentRescheduleNote} onChange={(event) => setAppointmentRescheduleNote(event.target.value)} placeholder="Reason for moving this slot" /></label>
                          <div className="patient-appointment-actions">
                            <button className="primary" type="button" disabled={appointmentBusy || !isValidFutureAppointment(rescheduleStartsAt) || !appointmentRescheduleNote.trim()} onClick={() => { void handleAppointmentChange(appointment._id, { startsAt: new Date(rescheduleStartsAt).toISOString(), rescheduleNote: appointmentRescheduleNote.trim() }).then((saved) => { if (saved) { setRescheduleAppointmentId(null); setRescheduleStartsAt(''); setAppointmentRescheduleNote(''); } }); }}>Confirm new time</button>
                            <button className="secondary" type="button" onClick={() => { setRescheduleAppointmentId(null); setRescheduleStartsAt(''); setAppointmentRescheduleNote(''); }}>Keep current time</button>
                          </div>
                        </div> : <button className="secondary" type="button" disabled={appointmentBusy} onClick={() => { setRescheduleAppointmentId(appointment._id); setRescheduleStartsAt(asLocalDateTime(appointment.startsAt)); setAppointmentRescheduleNote(''); }}>Reschedule</button>}
                        {hasEnded && <button className="secondary" type="button" disabled={appointmentBusy} onClick={() => void handleAppointmentChange(appointment._id, { status: 'NO_SHOW' })}>Mark no-show</button>}
                      </div>}
                    </article>;
                  })}
                </section>
              </div>
            )}

            {(((clinician || coordinator) && section === "labs") || (canViewClinicalSignals && section === "signals")) && (
              <div className="patient360-grid">
                {section === "labs" && <>
                <section className="card glass">
                  <div className="section-head">
                    <div>
                      <div className="eyebrow">Structured laboratory record</div>
                      <h2>Lab reports</h2>
                    </div>
                    <div className="patient-lab-header-actions">
                      {coordinator && <label className="primary patient-lab-upload">
                        {labUploadBusy ? 'Uploading…' : 'Upload lab PDF'}
                        <input type="file" accept="application/pdf,.pdf" hidden disabled={labUploadBusy} onChange={(event) => { void handleLabUpload(event.target.files?.[0]); event.currentTarget.value = ''; }} />
                      </label>}
                      <button className="icon-button" onClick={refreshLabPanel} disabled={clinicalActionBusy === 'refresh'} title="Refresh lab records" aria-label="Refresh lab records">
                        <RefreshCw size={16} className={clinicalActionBusy === 'refresh' ? 'spin' : ''} />
                      </button>
                    </div>
                  </div>

                  <details className={`lab-consent-details ${patient?.labAiProcessingConsent?.status === 'GRANTED' ? 'is-granted' : 'needs-consent'}`} open={patient?.labAiProcessingConsent?.status !== 'GRANTED'}>
                    <summary><ShieldCheck size={15} /> External AI consent <span className="lab-consent-status">{patient?.labAiProcessingConsent?.status === 'GRANTED' ? 'Recorded' : patient?.labAiProcessingConsent?.status === 'DECLINED' ? 'Declined' : 'Required for AI'}</span></summary>
                    <p>{patient?.labAiProcessingConsent?.status === 'GRANTED' ? 'Consent is recorded. Minimized lab data may be sent only when clinic AI processing is enabled.' : 'AI interpretation requires documented patient consent. Without consent, extracted results remain available for clinician review.'}</p>
                    <div className="toolbar">
                      <button className="secondary" type="button" disabled={clinicalActionBusy === 'lab-consent'} onClick={() => void handleLabAiConsent('GRANTED')}>{clinicalActionBusy === 'lab-consent' ? 'Saving…' : 'Record consent'}</button>
                      <button className="secondary" type="button" disabled={clinicalActionBusy === 'lab-consent'} onClick={() => void handleLabAiConsent('DECLINED')}>Record declined</button>
                    </div>
                  </details>

                  {
                    labUploadBusy && (
                      <div className="lab-upload-progress is-processing" role="status" aria-live="polite">
                        <div className="lab-upload-progress-heading">
                          <span className="lab-upload-progress-icon"><FileText size={17} /></span>
                          <div><b>Uploading your lab report</b><small>Please wait while the file is securely uploaded.</small></div>
                        </div>
                        <div className="lab-upload-progress-track is-indeterminate"><span /></div>
                      </div>
                    )
                  }
{labUploadFeedback && <p className={labUploadFeedback.error ? 'alert alert-error' : 'muted'} role={labUploadFeedback.error ? 'alert' : 'status'} aria-live="polite">{labUploadFeedback.text}{labReviewId && !labUploadFeedback.error && <> <Link href={`/reviews?reviewId=${encodeURIComponent(labReviewId)}`}>Close the lab-only review <ArrowUpRight size={13}/></Link></>}</p>}

                  {!labDocs.length && <div className="empty-state">No lab reports available yet.</div>}
                  {labDocs.map((doc) => {
                    const data = labData[doc._id];
                    const interpretation = data?.interpretation;
                    return (
                      <div className="lab-report-card patient-lab-report" key={doc._id}>
                        <div className="section-head">
                          <div className="person">
                            <div className="service-icon"><FileText size={17} /></div>
                            <div><b>{doc.fileName}</b><span>{doc.uploadedAt ? `Added ${new Date(doc.uploadedAt).toLocaleDateString()}` : 'Uploaded report'}</span></div>
                          </div>
                          <Badge s={interpretation?.clinicianReviewStatus || doc.interpretationStatus || doc.structuringStatus} />
                        </div>
                        <div className="patient-lab-toolbar"><button className="secondary" type="button" onClick={() => void handleOpenLabFile(doc._id)}>View original report</button></div>
                        {(() => {
                          const progress = getLabUiProgress(doc);
                          return (
                            <div className={`lab-upload-progress ${progress.state.toLowerCase()}`} role={progress.state === 'FAILED' ? 'alert' : 'status'} aria-live="polite">
                              <div className="lab-upload-progress-heading">
                                <span className="lab-upload-progress-icon">
                                  {progress.state === 'COMPLETED' ? <CircleCheck size={18} /> : progress.state === 'FAILED' ? <CircleAlert size={18} /> : <Sparkles size={18} />}
                                </span>
                                <div><b>{progress.label}</b><small>{progress.detail}</small></div>
                                <span className="lab-upload-progress-percent">{progress.state === 'COMPLETED' ? 'Done' : progress.state === 'FAILED' ? 'Needs attention' : 'Processing'}</span>
                              </div>
                              <div className={`lab-upload-progress-track ${progress.state === 'PROCESSING' ? 'is-active' : ''}`}>
                                <span style={{ width: `${progress.percent}%` }} />
                              </div>
                            </div>
                          );
                        })()}
                        {(doc.extractionStatus === 'FAILED' || (doc.extractionStatus === 'COMPLETED' && (doc.structuringStatus === 'FAILED' || (doc.structuringStatus === 'COMPLETED' && doc.structuredResultCount === 0))) || (doc.structuringStatus === 'COMPLETED' && doc.interpretationStatus === 'FAILED')) && <details className="lab-processing-details"><summary>Processing details <span>{doc.processingStage || doc.extractionStatus || 'Queued'}</span></summary>
                          <p>OCR: {doc.ocrEngine ? `${doc.ocrEngine}${doc.ocrEngineVersion ? ` ${doc.ocrEngineVersion}` : ''}` : 'Not available'}{doc.ocrWarningCode || doc.extractionWarningCode ? ` · ${doc.ocrWarningCode || doc.extractionWarningCode}` : ''} · {doc.processingAttempts ?? 0} attempts</p>
                          {doc.extractionStatus === 'COMPLETED' && doc.structuringStatus === 'COMPLETED' && !doc.structuredResultCount && <p className="lab-processing-notice">OCR completed, but no supported lab result rows were found. Check the source report or retry extraction after confirming AI consent.</p>}
                          {doc.structuringStatus === 'FAILED' && <p className="lab-processing-notice">{labStructuringMessage(doc.structuringError)}{doc.structuringError && <small> Diagnostic: {doc.structuringError}</small>}</p>}
                          {doc.safeLastErrorCode === 'LAB_AI_PATIENT_CONSENT_REQUIRED' && <p className="lab-processing-notice">Interpretation is waiting for patient consent. Record consent above to queue it again.</p>}
                          {doc.interpretationStatus === 'FAILED' && doc.interpretationError && doc.safeLastErrorCode !== 'LAB_AI_PATIENT_CONSENT_REQUIRED' && <p className="lab-processing-notice">AI interpretation failed: {doc.interpretationError}</p>}
                          {doc.extractionStatus === 'FAILED' && <button className="secondary" disabled={clinicalActionBusy === `lab-retry:${doc._id}`} onClick={() => void handleLabRetry(doc._id, 'OCR')}>Retry OCR</button>}
                          {doc.extractionStatus === 'COMPLETED' && (doc.structuringStatus === 'FAILED' || (doc.structuringStatus === 'COMPLETED' && doc.structuredResultCount === 0)) && <button className="secondary" disabled={clinicalActionBusy === `lab-retry:${doc._id}`} onClick={() => void handleLabRetry(doc._id, 'AI_EXTRACTION')}>Retry result extraction</button>}
                          {doc.structuringStatus === 'COMPLETED' && doc.interpretationStatus === 'FAILED' && doc.safeLastErrorCode !== 'LAB_AI_PATIENT_CONSENT_REQUIRED' && <button className="secondary" disabled={clinicalActionBusy === `lab-retry:${doc._id}`} onClick={() => void handleLabRetry(doc._id, 'INTERPRETATION')}>Retry interpretation</button>}
                        </details>}

                        {!interpretation && doc.interpretationStatus === 'PROCESSING' && <p className="lab-processing-notice" role="status">AI interpretation is being prepared. This panel will update automatically.</p>}
                        {!interpretation && doc.interpretationStatus === 'NOT_STARTED' && doc.structuringStatus === 'COMPLETED' && <p className="lab-processing-notice" role="status">Lab values are ready. AI interpretation is waiting to start.</p>}
                        {!interpretation && doc.interpretationStatus === 'COMPLETED' && <p className="lab-processing-notice" role="status">The document is marked interpreted, but the interpretation record could not be loaded. Use Refresh lab records or check the worker logs.</p>}

                        {!!data?.results?.length && (
                          <>
                            <div className="patient-lab-results-heading"><b>Results</b><span>{data.results.filter((result) => result.abnormalFlag === 'HIGH' || result.abnormalFlag === 'LOW').length ? `${data.results.filter((result) => result.abnormalFlag === 'HIGH' || result.abnormalFlag === 'LOW').length} outside range` : 'No flagged results'}</span></div>
                            <div className="lab-result-grid patient-lab-result-grid">
                              {data.results.map((result) => (
                                <div className={`lab-result patient-lab-result ${result.abnormalFlag === 'HIGH' || result.abnormalFlag === 'LOW' ? 'abnormal' : ''} ${result.abnormalFlag === 'UNKNOWN' ? 'unknown' : ''}`} key={result._id}>
                                  <div className="patient-lab-result-main"><span>{result.testName}</span><b>{result.valueText}{result.unit ? ` ${result.unit}` : ''}</b></div>
                                  <div className="patient-lab-result-meta"><span className="patient-lab-flag">{result.abnormalFlag === 'HIGH' ? 'High' : result.abnormalFlag === 'LOW' ? 'Low' : result.abnormalFlag === 'NORMAL' ? 'In range' : 'Check range'}</span>{result.referenceRangeText && <span>Range {result.referenceRangeText}</span>}<span>{result.reviewStatus === 'VERIFIED' ? 'Verified' : result.reviewStatus === 'SUPERSEDED' ? 'Superseded' : 'Unverified'}{result.sourcePage ? ` · p. ${result.sourcePage}` : ''}</span></div>
                                  {result.sourceText && <details className="patient-lab-source"><summary>Source text</summary><small>{result.sourceText}</small></details>}
                                </div>
                              ))}
                            </div>
                          </>
                        )}

                        {interpretation && (
                          <div className={`interpretation ${interpretation.urgentReview ? 'urgent' : ''}`}>
                            <div className="interpretation-heading">
                              <div className="interpretation-icon"><Activity size={19} aria-hidden="true" /></div>
                              <div className="interpretation-heading-copy"><b>AI clinical interpretation</b><span>Review summary</span></div>
                              <div className="interpretation-confidence"><b>{Math.round((interpretation.confidence || 0) * 100)}%</b><span>confidence</span></div>
                            </div>
                            <div className="interpretation-confidence-track" role="img" aria-label={`${Math.round((interpretation.confidence || 0) * 100)} percent AI confidence`}><span style={{ width: `${Math.min(100, Math.max(0, (interpretation.confidence || 0) * 100))}%` }} /></div>
                            <div className="interpretation-findings-heading"><b>Key findings</b><span>Check each item against the original report</span></div>
                            <ul className="interpretation-summary">{(interpretation.clinicianReviewStatus === 'PENDING' ? interpretation.clinicianSummary : (interpretation.clinicianApprovedSummary || interpretation.clinicianSummary)).split(/(?<=[.!?])\s+|;\s*|\n+/).map((item) => item.trim()).filter(Boolean).map((sentence, index) => <li key={`${index}-${sentence}`}><span className="interpretation-bullet" aria-hidden="true" /><span>{sentence}</span></li>)}</ul>
                            {interpretation.suggestedDiscussionPoints?.length ? (
                              <div className="interpretation-discussion interpretation-ai-discussion">
                                <div className="interpretation-ai-section-heading"><Sparkles size={17} aria-hidden="true" /><b>AI discussion points</b></div>
                                <ul className="interpretation-ai-list">
                                  {interpretation.suggestedDiscussionPoints.map((point, index) => (
                                    <li key={`${index}-${point}`}><Sparkles size={15} aria-hidden="true" /><span>{point}</span></li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            <div className="interpretation-note"><ShieldCheck size={14} aria-hidden="true" /><span>AI-generated summary. Confirm findings and reference ranges in the source report.</span></div>
                            {interpretation.patientSummary && (
                              <div className="interpretation-discussion interpretation-patient-explanation">
                                <div className="interpretation-ai-section-heading"><Sparkles size={17} aria-hidden="true" /><b>Patient-friendly explanation</b></div>
                                <p>{interpretation.clinicianReviewStatus === 'PENDING' ? interpretation.patientSummary : (interpretation.patientApprovedSummary || interpretation.patientSummary)}</p>
                                <small>This explanation is shared with the patient only after clinician approval.</small>
                              </div>
                            )}
                            {clinician && interpretation.clinicianReviewStatus === 'PENDING' && (
                              <>
                                <details className="lab-summary-edit">
                                  <summary><PencilLine size={16} aria-hidden="true" /><span><b>Edit summaries</b><small>Review or adjust the wording before publishing it.</small></span><span className="lab-summary-edit-toggle">Edit</span></summary>
                                  <div className="lab-summary-edit-body">
                                    <label>
                                      <span>Clinical summary <small>For the clinician record</small></span>
                                      <textarea rows={5} maxLength={8000} value={labSummaryDrafts[doc._id]?.clinician ?? interpretation.clinicianSummary} onChange={(event) => setLabSummaryDrafts((current) => ({ ...current, [doc._id]: { clinician: event.target.value, patient: current[doc._id]?.patient ?? interpretation.patientSummary } }))} placeholder="Review the clinical findings and relevant context…" />
                                    </label>
                                    <label>
                                      <span>Patient-friendly explanation <small>Use clear, simple language for the patient</small></span>
                                      <textarea rows={5} maxLength={8000} value={labSummaryDrafts[doc._id]?.patient ?? interpretation.patientSummary} onChange={(event) => setLabSummaryDrafts((current) => ({ ...current, [doc._id]: { clinician: current[doc._id]?.clinician ?? interpretation.clinicianSummary, patient: event.target.value } }))} placeholder="Explain what the results mean in everyday language…" />
                                    </label>
                                    <p className="lab-summary-edit-hint"><ShieldCheck size={14} /> Check every statement against the uploaded report before approving.</p>
                                  </div>
                                </details>
                                <div className="toolbar">
                                  <button className="secondary" disabled={clinicalActionBusy === `lab:${doc._id}`} onClick={() => handleLabReview(doc._id, 'REJECTED')}>Reject</button>
                                  <button className="primary" disabled={clinicalActionBusy === `lab:${doc._id}`} onClick={() => {
                                    const clinicianSummary = (labSummaryDrafts[doc._id]?.clinician ?? interpretation.clinicianSummary).trim();
                                    const patientSummary = (labSummaryDrafts[doc._id]?.patient ?? interpretation.patientSummary).trim();
                                    if (!clinicianSummary || !patientSummary) { setMessage('Both summaries are required before approval.'); return; }
                                    const modified = clinicianSummary !== interpretation.clinicianSummary || patientSummary !== interpretation.patientSummary;
                                    void handleLabReview(doc._id, modified ? 'MODIFIED' : 'APPROVED', { clinicianApprovedSummary: clinicianSummary, patientApprovedSummary: patientSummary });
                                  }}><Check size={14}/> Approve & publish to patient</button>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </section>
                </>}

                {canViewClinicalSignals && section === "signals" && <section className="card glass">
                  <div className="section-head"><div><div className="eyebrow">Clinician attention</div><h2>Clinical signals</h2></div><Badge s={signals.length ? 'OPEN' : 'COMPLETED'} /></div>
                  {!signals.length && <div className="empty-state">No clinical signals for this patient.</div>}
                  {signals.map((signal) => {
                    const evidence = signal.evidence && typeof signal.evidence === 'object' ? signal.evidence as Record<string, unknown> : {};
                    const bullets = String(signal.summary || 'No additional details provided.').split(/(?<=[.!?])\s+|;\s*|\n+/).map((item) => item.trim()).filter(Boolean).slice(0, 4);
                    const isAdherence = signal.sourceType === 'ADHERENCE_REVIEW';
                    const labDocumentId = String(evidence.labDocumentId || '');
                    const abnormalResults = labDocumentId ? (labData[labDocumentId]?.results || []).filter((result) => result.abnormalFlag === 'HIGH' || result.abnormalFlag === 'LOW') : [];
                    return <article className="signal-card patient-clinical-signal" key={signal._id}>
                      <div className="patient-signal-heading"><div><div className="eyebrow">{isAdherence ? 'Care-plan adherence' : 'Lab review'}</div><b>{String(signal.kind || 'UNKNOWN').replaceAll('_', ' ')}</b></div><span className={`priority ${String(signal.priority || 'LOW').toLowerCase()}`}>{signal.priority || 'LOW'}</span></div>
                      <ul className="patient-signal-summary">{bullets.map((item, index) => <li key={`${signal._id}-${index}`}>{item}</li>)}</ul>
                      {!isAdherence && abnormalResults.length > 0 && <div className="patient-signal-lab-values"><b>Abnormal results</b><ul>{abnormalResults.slice(0, 6).map((result) => <li key={result._id}><span>{result.testName}</span><strong className="abnormal">{result.valueText}{result.unit ? ` ${result.unit}` : ''} · {result.abnormalFlag === 'HIGH' ? 'High' : 'Low'}</strong>{result.referenceRangeText && <small>Range {result.referenceRangeText}</small>}</li>)}</ul></div>}
                      {isAdherence && <div className="patient-signal-metrics"><span><b>{Math.round(Number(evidence.completionRate || 0) * 100)}%</b> completed</span><span><b>{Number(evidence.overdueTasks || 0)}</b> overdue</span><span><b>{Number(evidence.skippedTasks || 0)}</b> skipped</span></div>}
                      {signal.coordinatorFollowUp && <div className="clinical-signal-follow-up-summary">
                        <div className="clinical-signal-follow-up-summary-head"><b>Coordinator follow-up</b><span className={`clinical-signal-follow-up-state ${signal.coordinatorFollowUp.status === 'COMPLETED' ? 'is-complete' : 'is-pending'}`}>{signal.coordinatorFollowUp.status === 'COMPLETED' ? 'Coordinator completed' : 'Coordinator action pending'}</span></div>
                        <div className="clinical-signal-follow-up-meta"><span>Assigned: {signal.coordinatorFollowUp.assignedCoordinatorName || 'Not yet claimed'}</span>{signal.coordinatorFollowUp.claimedAt && <span>Claimed {new Date(signal.coordinatorFollowUp.claimedAt).toLocaleString()}</span>}{signal.coordinatorFollowUp.outcomeAt && <span>Outcome {new Date(signal.coordinatorFollowUp.outcomeAt).toLocaleString()}</span>}</div>
                        {signal.coordinatorFollowUp.outcome && <div className="clinical-signal-follow-up-outcome"><b>Outcome: {signal.coordinatorFollowUp.outcome.replaceAll('_', ' ')}</b>{signal.coordinatorFollowUp.outcomeByName && <span>Recorded by {signal.coordinatorFollowUp.outcomeByName}</span>}</div>}
                        {signal.coordinatorFollowUp.outcomeNotes && <p className="clinical-signal-follow-up-notes">{signal.coordinatorFollowUp.outcomeNotes}</p>}
                        {signal.status === 'ACTION_REQUIRED' && signal.coordinatorFollowUp.status !== 'COMPLETED' && <p className="clinical-signal-follow-up-waiting">The clinical signal remains open. The coordinator cannot dismiss or resolve it.</p>}
                      </div>}
                      <div className="patient-signal-footer"><Badge s={signal.status} />{canViewClinicalSignals && signal.status === 'OPEN' && <>
                        <button className="secondary compact-action" disabled={clinicalActionBusy === `signal:${signal._id}`} onClick={() => void handleSignalReview(signal._id, 'DISMISSED')}>Dismiss</button>
                        <button className="secondary compact-action" disabled={clinicalActionBusy === `signal:${signal._id}`} onClick={() => void handleSignalReview(signal._id, 'ACTION_REQUIRED', 'Clinic coordinator to contact the patient and arrange follow-up.')}>Send to coordinator</button>
                      </>}
                      {canViewClinicalSignals && signal.status === 'ACTION_REQUIRED' && signal.coordinatorFollowUp?.status === 'COMPLETED' && signal.coordinatorFollowUp.outcome && <>
                        <button className="secondary compact-action" disabled={clinicalActionBusy === `signal:${signal._id}`} onClick={() => void handleSignalReview(signal._id, 'REVIEWED', 'Coordinator follow-up reviewed by clinician.')}>Mark reviewed</button>
                        <button className="secondary compact-action" disabled={clinicalActionBusy === `signal:${signal._id}`} onClick={() => void handleSignalReview(signal._id, 'DISMISSED', 'Coordinator follow-up reviewed and signal dismissed by clinician.')}>Dismiss signal</button>
                      </>}
                      {canViewClinicalSignals && canOfferSignalActions && signal.status === 'OPEN' && <details className="patient-signal-action-menu"><summary><MoreHorizontal size={16} /> Actions</summary><div>
                        <button type="button" onClick={() => { setSection('medications'); setMessage('Review the verified medication and prescription records. Record any clinician-confirmed treatment change in OPD to create an approval-required care-plan amendment.'); }}>Review medicine & care plan</button>
                        <button type="button" disabled={!abnormalLabSignal || clinicalActionBusy === `expert:${abnormalLabSignal?._id}`} onClick={() => abnormalLabSignal && void handleExpertOpinionRequest(abnormalLabSignal)}>{clinicalActionBusy === `expert:${abnormalLabSignal?._id}` ? 'Sending…' : 'Request ApexCare expert opinion'}</button>
                      </div></details>}
                      </div>
                    </article>;
                  })}
                  {expertOpinions.map((opinion) => <article className="patient-expert-opinion" key={opinion._id}>
                    <header><div><div className="eyebrow">ApexCare lab opinion</div><b>{opinion.document?.fileName || 'Referred lab report'}</b></div><Badge s={opinion.status} /></header>
                    {opinion.status === 'APEXCARE_REVIEW' ? <p className="muted">The referred report is with the ApexCare coordinator for review.</p> : <>
                      <div className="patient-expert-verdict"><b>Team verdict</b><p>{opinion.verdict || 'No verdict recorded.'}</p>{opinion.recommendations?.length ? <ul>{opinion.recommendations.map((item, index) => <li key={`${opinion._id}-${index}`}>{item}</li>)}</ul> : null}</div>
                      <label>Your confirmed care-plan change<textarea rows={3} maxLength={3000} value={expertDecisionNotes[opinion._id] || ''} onChange={(event) => setExpertDecisionNotes((current) => ({ ...current, [opinion._id]: event.target.value }))} placeholder="Enter the clinical change you agree with, or document your modified plan. This creates a draft for your approval." /></label>
                      <div className="toolbar"><button className="secondary" disabled={clinicalActionBusy === `expert-decision:${opinion._id}`} onClick={() => void handleExpertOpinionDecision(opinion._id, 'DECLINED')}>Decline opinion</button><button className="secondary" disabled={clinicalActionBusy === `expert-decision:${opinion._id}` || !expertDecisionNotes[opinion._id]?.trim()} onClick={() => void handleExpertOpinionDecision(opinion._id, 'MODIFIED')}>Modify & create draft</button><button className="primary" disabled={clinicalActionBusy === `expert-decision:${opinion._id}` || !expertDecisionNotes[opinion._id]?.trim()} onClick={() => void handleExpertOpinionDecision(opinion._id, 'ACCEPTED')}>Accept & create draft</button></div>
                    </>}
                  </article>)}
                </section>}
              </div>
            )}

            {/* =================================================
                MEDICATIONS
                ================================================= */}

            {section === "medications" && (
              <div className="patient360-medication-page">
                {clinician ? (
                  <MedicationSafetyWorkspace
                    patientId={patientId}
                    medications={medicationList}
                    medicationHistory={medicationHistoryList}
                    prescriptions={prescriptions}
                    onRefresh={refresh}
                  />
                ) : (
                  <section className="card glass patient360-medication-readonly">
                    <header className="patient360-medication-page-heading">
                      <div>
                        <div className="eyebrow">Patient 360 · Medication record</div>
                        <h2>Current medicines</h2>
                        <p>Medication records are shown with their recorded directions and status. Only authorized clinicians can perform identity and safety review.</p>
                      </div>
                      <Pill size={20} />
                    </header>
                    <div className="patient360-medication-readonly-stats">
                      <div><span>Active medicines</span><b>{medicationList.filter((item) => item.status === 'ACTIVE').length}</b></div>
                      <div><span>Discontinued</span><b>{medicationList.filter((item) => item.status === 'DISCONTINUED').length}</b></div>
                      <div><span>Prescription documents</span><b>{prescriptions.length}</b></div>
                    </div>
                    {!medicationList.length ? (
                      <div className="empty-state">No medication records are available for this patient.</div>
                    ) : (
                      <div className="medication-grid">
                        {medicationList.map((medication) => (
                          <article className="medication-card" key={medication._id}>
                            <div className="medication-icon"><Pill size={17}/></div>
                            <div>
                              <b>{medication.name}</b>
                              <span>{[medication.strength, medication.dose].filter(Boolean).join(' · ') || 'Dose not recorded'}</span>
                              <small>{[medication.frequency, medication.route, medication.duration].filter(Boolean).join(' · ') || 'Directions not recorded'}</small>
                              {medication.instructions && <p>{medication.instructions}</p>}
                            </div>
                            <Badge s={medication.status} />
                          </article>
                        ))}
                      </div>
                    )}
                    {medicationHistoryList.length > 0 && (
                      <details className="medication-history-panel">
                        <summary>Medication change history ({medicationHistoryList.length})</summary>
                        <div className="medication-history-list">
                          {medicationHistoryList.map((event) => (
                            <article className="medication-history-row" key={event._id}>
                              <div>
                                <b>{event.action.replaceAll('_', ' ')} · {event.snapshot.name}{event.snapshot.strength ? ` ${event.snapshot.strength}` : ''}</b>
                                <span>{[event.snapshot.dose, event.snapshot.route, event.snapshot.frequency, event.snapshot.duration].filter(Boolean).join(' · ') || 'No dose details recorded'}</span>
                                {event.reason && <small>{event.reason}</small>}
                              </div>
                              <time dateTime={event.changedAt}>{new Date(event.changedAt).toLocaleString()}</time>
                            </article>
                          ))}
                        </div>
                      </details>
                    )}
                  </section>
                )}

                {(coordinator || prescriptions.length > 0) && (
                  <section className="card glass patient360-prescription-intake">
                    <header className="patient360-medication-page-heading">
                      <div>
                        <div className="eyebrow">Source evidence & intake</div>
                        <h2>Prescription documents</h2>
                        <p>Original prescription images and OCR workflow status. OCR output is not an active medication until the clinician completes verification.</p>
                      </div>
                      <FileText size={20} />
                    </header>
                    {coordinator && (
                      <div className="patient360-prescription-upload-block">
                        <div className="patient360-prescription-upload-copy">
                          <b>Capture a new prescription</b>
                          <small>Take a clear, well-lit photo. JPG, PNG or WebP.</small>
                        </div>
                        <label className="camera-capture glass-subtle">
                          <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => { const file = event.target.files?.[0]; if (file) void handlePrescriptionCapture(file); event.currentTarget.value = ''; }} disabled={prescriptionUploadBusy} />
                          <span className="camera-capture-icon">{prescriptionUploadBusy ? <RefreshCw className="spin" size={20}/> : <FileText size={20}/>}</span>
                          <span><b>{prescriptionUploadBusy ? 'Capturing prescription…' : 'Take prescription photo'}</b><small>Prescription analysis starts after upload</small></span>
                        </label>
                      </div>
                    )}
                    {prescriptionMessage && <div className="inline-feedback page-enter" role="status">{prescriptionMessage}</div>}
                    {!prescriptions.length ? (
                      <div className="empty-state compact"><FileText size={18}/><b>No prescription documents captured</b><span>Uploaded source prescriptions will appear here with their verification status.</span></div>
                    ) : (
                      <div className="patient360-prescription-list">
                        {prescriptions.map((document) => (
                          <article className="patient360-prescription-item" key={document._id}>
                            <span className="patient360-prescription-icon"><FileText size={17}/></span>
                            <div className="patient360-prescription-main">
                              <b>{document.fileName || 'Prescription document'}</b>
                              <small>{document.capturedAt ? new Date(document.capturedAt).toLocaleString() : 'Capture date not recorded'}</small>
                              <span>{document.status || document.analysisStatus || 'STATUS UNAVAILABLE'}{document.clinicalReviewReason ? ` · ${document.clinicalReviewReason}` : ''}</span>
                              {prescriptionDrafts[document._id]?.length ? prescriptionDrafts[document._id].slice(0, 2).map((draft) => (
                                <div className="patient360-prescription-draft" key={draft._id}>
                                  <span>{draft.medications?.length || 0} extracted medicine{draft.medications?.length === 1 ? '' : 's'} · {draft.status || 'PENDING'}</span>
                                  {draft.status === 'VERIFICATION_REQUIRED' && coordinator && <button type="button" className="secondary compact-action" disabled={clinicalActionBusy === `draft:${draft._id}`} onClick={() => void handleDraftSubmit(document._id, draft)}>{clinicalActionBusy === `draft:${draft._id}` ? 'Submitting…' : 'Submit for clinician review'}</button>}
                                  {draft.status === 'VERIFIED' && clinician && <button type="button" className="primary compact-action" disabled={clinicalActionBusy === `finalize:${draft._id}`} onClick={() => void handleDraftFinalize(document._id, draft)}>{clinicalActionBusy === `finalize:${draft._id}` ? 'Finalizing…' : 'Finalize verified medicines'}</button>}
                                </div>
                              )) : null}
                            </div>
                            <Badge s={document.status || document.analysisStatus} />
                            {coordinator && document.status === 'REUPLOAD_REQUIRED' && (
                              <label className="camera-capture glass-subtle patient360-reupload-control">
                                <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={prescriptionReuploadBusyId === document._id} onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) void handlePrescriptionReupload(document._id, file); event.currentTarget.value = ''; }} />
                                <span className="camera-capture-icon">{prescriptionReuploadBusyId === document._id ? <RefreshCw className="spin" size={18}/> : <FileText size={18}/>}</span>
                                <span><b>{prescriptionReuploadBusyId === document._id ? 'Uploading…' : 'Upload corrected prescription'}</b><small>Previous source version remains in audit history</small></span>
                              </label>
                            )}
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}

            {/* =================================================
                OPD
                ================================================= */}

            {section === "opd" && (
              <section className="card glass patient360-opd-history">
                <div className="section-head">
                  <div><div className="eyebrow">Read-only clinical history</div><h2>OPD visits</h2><p className="muted">Patient 360 shows visit history. Clinician encounters are managed in the standalone OPD workspace.</p></div>
                  <Link className="primary" href={`/opd?patientId=${encodeURIComponent(patientId)}`}><Stethoscope size={16}/> Open OPD workspace <ArrowUpRight size={14}/></Link>
                </div>
                <div className="timeline">
                  {opdVisits.map((visit) => <div className="timeline-item" key={visit._id}>
                    <div className="timeline-icon"><CalendarDays size={15}/></div><div className="patient360-opd-history-item">
                      <div className="section-head"><b>{visit.reason || "OPD follow-up"}</b><span className="muted">{new Date(visit.visitAt).toLocaleString()}</span></div>
                      <p>{visit.assessment || visit.notes || "No clinician assessment recorded."}</p>
                      {visit.orderedInvestigations?.length ? <div className="patient-opd-investigations"><b>Lab investigations ordered</b><span>{visit.orderedInvestigations.map((test) => test === 'OTHER' ? visit.otherInvestigation || 'Other test' : test.replaceAll('_', ' ')).join(' · ')}</span></div> : null}
                      {visit.onset && <p><b>Onset:</b> {visit.onset}</p>}{visit.symptoms?.length ? <p><b>Symptoms:</b> {visit.symptoms.join(', ')}</p> : null}<Badge s={visit.status}/>{visit.carePlanGenerationStatus && visit.carePlanGenerationStatus !== 'NOT_REQUIRED' && <p className="patient-opd-draft-note">Care-plan amendment: {visit.carePlanGenerationStatus.replaceAll('_', ' ').toLowerCase()}{visit.planUpdateDraftId && <> · <Link href={`/patients/${patientId}/care-plan-drafts`}>Review draft <ArrowUpRight size={13}/></Link></>}</p>}
                    </div>
                  </div>)}
                </div>
                {!opdVisits.length && <div className="empty-state">No OPD visits recorded.</div>}
              </section>
            )}

            {/* =================================================
                APEXCARE SERVICES
                ================================================= */}

            {section === "services" && (
              <section className="card glass">
                <div className="section-head">
                  <div>
                    <div className="eyebrow">Care coordination</div>

                    <h2>ApexCare services</h2>
                  </div>

                  <span className="muted">Clinician initiated</span>
                </div>

                {services.map((item) => (
                  <div className="service-row" key={item._id}>
                    <div className="service-icon">
                      {item.service === "DIETITIAN" ? "D" : "E"}
                    </div>

                    <div>
                      <b>
                        {item.service === "DIETITIAN"
                          ? "Dietitian"
                          : "Endocrinology"}
                      </b>

                      <p>{item.reason}</p>
                    </div>

                    <Badge s={item.status} />
                  </div>
                ))}

                {!services.length && (
                  <div className="empty-state">
                    No ApexCare service requests yet.
                  </div>
                )}
              </section>
            )}

              </>
            )}
          </>
        )}
      </Shell>
    </Gate>
  );
}
