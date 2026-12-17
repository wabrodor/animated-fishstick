import type {
  ApexCareReferral,
  CareQueueTask,
  CoordinatorEscalation,
  CoordinatorReview,
  NewDiagnosisQueueItem,
  ServiceCase,
} from '@/types/api';
import type { CarePlanCallback } from '@/lib/api';

export type WorkCategory =
  | 'CARE_TASKS'
  | 'REVIEWS'
  | 'ENROLLMENT'
  | 'CALLBACKS'
  | 'ESCALATIONS'
  | 'SERVICES';

export type QuickScope = 'ALL' | 'ACT_NOW' | 'DUE_TODAY' | 'MY_WORK';

export type PriorityLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export type CareCoordinationSummary = {
  generatedAt?: string;
  counts: {
    overdueTasks: number;
    skippedTasks: number;
    dueSoonTasks: number;
    unclaimedFollowUps: number;
    openEscalations: number;
  };
  ai: {
    narrative?: string | null;
  };
  recommendations: string[];
  attentionItems: Array<{
    source: string;
    sourceId: string;
    operationalPriority: 'HIGH' | 'MEDIUM' | 'LOW';
    title: string;
    reason: string;
    suggestedNextStep: string;
  }>;
};

export type CoordinationNarrativeRow = {
  dueDate: string;
  daysOverdue: string;
  nextStep: string;
};

export type PatientTaskGroup = {
  patientId: string;
  patient: CareQueueTask['patient'];
  tasks: CareQueueTask[];
  outstandingTasks: CareQueueTask[];
  overdueTasks: CareQueueTask[];
  highestPriority: PriorityLevel;
  mostUrgentTask: CareQueueTask;
  nextDueAt: string;
  hasOverdue: boolean;
  hasDueToday: boolean;
  hasClaimedByMe: boolean;
  hasUnclaimedFollowUp: boolean;
};

export const PRIORITY_RANK: Record<PriorityLevel, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
};

export function label(value: unknown): string {
  return String(value || '—').replaceAll('_', ' ');
}

export function fmt(value?: string | null): string {
  return value && !Number.isNaN(new Date(value).getTime())
    ? new Date(value).toLocaleString()
    : 'Not recorded';
}

export function fmtShortDate(value?: string | null): string {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not recorded';
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function patientName(task: CareQueueTask): string {
  return `${task.patient.name.first} ${task.patient.name.last || ''}`.trim();
}

export function priorityClass(priority: PriorityLevel): string {
  return priority.toLowerCase();
}

export function priorityTitle(priority: PriorityLevel): string {
  return priority === 'HIGH'
    ? 'Act now'
    : priority === 'MEDIUM'
      ? 'Due soon'
      : 'Planned';
}

export function isSameLocalDay(value?: string | null, now = new Date()): boolean {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export function isBeforeToday(value?: string | null, now = new Date()): boolean {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return date.getTime() < startOfToday;
}

export function isPastTimestamp(value?: string | null, nowMs = Date.now()): boolean {
  if (!value) return false;
  const time = new Date(value).getTime();
  return !Number.isNaN(time) && time < nowMs;
}

export function isFutureAfterToday(value?: string | null, now = new Date()): boolean {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();
  return date.getTime() > endOfToday;
}

export function isTaskOverdue(task: CareQueueTask, nowMs = Date.now()): boolean {
  if (task.status === 'COMPLETED') return false;
  if (task.status === 'OVERDUE') return true;
  return isPastTimestamp(task.dueAt, nowMs);
}

export function matchesSearch(
  query: string,
  values: Array<string | undefined | null>,
): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return values.some((value) =>
    String(value ?? '').toLowerCase().includes(normalized),
  );
}

export function isUrgentEnrollmentItem(
  item: NewDiagnosisQueueItem,
  referralByPatient: Map<string, ApexCareReferral>,
  nowMs = Date.now(),
): boolean {
  const referral = referralByPatient.get(item.patientId);
  const dueAt = referral?.staffEscalationDueAt || item.staffEscalationDueAt;
  return (
    Boolean(dueAt && new Date(dueAt).getTime() < nowMs) ||
    Boolean(referral?.staffEscalatedAt || item.staffEscalatedAt)
  );
}

export type ReviewStage =
  | 'CONTACT_PENDING'
  | 'APPOINTMENT_PENDING'
  | 'INTAKE_PENDING'
  | 'CLINICIAN_HANDOFF';

export function getReviewStageInfo(review: CoordinatorReview): {
  stage: ReviewStage;
  stageLabel: string;
  nextActionLabel: string;
} {
  const contactDone =
    review.contactStatus === 'CONTACTED' || Boolean(review.whatsappReplyReceivedAt);
  const appointmentDone = Boolean(review.appointmentId);
  const intakeDone = Boolean(review.coordinatorIntakeAt);

  if (intakeDone) {
    const isFinalHandoff =
      (review.reviewType === 'LAB_ONLY' && Boolean(review.labDocumentId)) ||
      (Boolean(review.opdVisitId) &&
        ['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(review.opdVisitStatus || ''));
    return {
      stage: 'CLINICIAN_HANDOFF',
      stageLabel: 'Clinician handoff',
      nextActionLabel: isFinalHandoff ? 'Review final handoff' : 'Continue patient review',
    };
  }

  if (appointmentDone) {
    return {
      stage: 'INTAKE_PENDING',
      stageLabel: 'Intake pending',
      nextActionLabel: 'Complete coordinator intake',
    };
  }

  if (contactDone) {
    return {
      stage: 'APPOINTMENT_PENDING',
      stageLabel: 'Appointment pending',
      nextActionLabel: 'Book appointment',
    };
  }

  return {
    stage: 'CONTACT_PENDING',
    stageLabel: 'Contact pending',
    nextActionLabel:
      review.contactStatus === 'MESSAGE_QUEUED' && !review.whatsappCallRequired
        ? 'Await WhatsApp reply'
        : 'Contact patient',
  };
}

export function parseCoordinationNarrative(value: string) {
  const source = value.replace(/\r\n?/g, '\n').trim();
  const rows: CoordinationNarrativeRow[] = [];
  const rowPattern =
    /\|\s*(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)\s*\|\s*(\d+)\s*\|\s*([^|]+?)\s*\|/g;
  for (const match of source.matchAll(rowPattern)) {
    rows.push({
      dueDate: match[1],
      daysOverdue: match[2],
      nextStep: match[3].trim(),
    });
  }
  const recommendationMatch = source.match(/\*\*Action recommendation\*\*\s*([\s\S]*)$/i);
  const recommendation = (recommendationMatch?.[1] || '')
    .replace(/\*\*/g, '')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const summary = source
    .replace(/\*\*Task Summary\*\*[\s\S]*?(?=\*\*Overdue items|\*\*Action recommendation|$)/i, '')
    .replace(/\*\*Overdue items[\s\S]*?(?=\*\*Action recommendation|$)/i, '')
    .replace(/\*\*Action recommendation\*\*[\s\S]*$/i, '')
    .replace(/\*\*/g, '')
    .replace(/[_`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { summary, rows, recommendation };
}

export function formatInsightDate(value: string): string {
  const normalized = value.trim().replace(' ', 'T');
  const date = new Date(
    /[zZ]|[+-]\d\d:\d\d$/.test(normalized) ? normalized : `${normalized}Z`,
  );
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
}

export type WorklistDataset = {
  tasks: CareQueueTask[];
  reviews: CoordinatorReview[];
  diagnoses: NewDiagnosisQueueItem[];
  callbacks: CarePlanCallback[];
  escalations: CoordinatorEscalation[];
  cases: ServiceCase[];
};
