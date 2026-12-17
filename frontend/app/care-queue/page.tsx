'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import { Shell, Gate, RoleGate } from '@/components/Shell';
import {
  apexcareReferrals,
  careCoordinationSummary,
  carePlanCallbacks,
  claimCoordinatorFollowUpTask,
  completeCoordinatorTask,
  coordinatorEscalations,
  coordinatorReviews,
  newDiagnosisQueue,
  queue,
  recordCarePlanCallback,
  recordCoordinatorFollowUpOutcome,
  releaseCoordinatorFollowUpTask,
  resolveCoordinatorEscalation,
  sendCoordinatorTaskMessage,
  serviceCases,
  updateCoordinatorReviewContact,
  updateCoordinatorTaskContact,
  type CarePlanCallback,
} from '@/lib/api';
import type {
  ApexCareReferral,
  CareQueue,
  CareQueueTask,
  CoordinatorEscalation,
  CoordinatorReview,
  NewDiagnosisQueueItem,
  ServiceCase,
} from '@/types/api';
import { WorkloadOverview } from '@/components/care-queue/WorkloadOverview';
import { WorkCategoryNavigation } from '@/components/care-queue/WorkCategoryNavigation';
import { EnrollmentWorklist } from '@/components/care-queue/EnrollmentWorklist';
import { PatientReviewWorklist } from '@/components/care-queue/PatientReviewWorklist';
import { PatientGroupedCareTasks } from '@/components/care-queue/PatientGroupedCareTasks';
import { CarePlanCallbackList } from '@/components/care-queue/CarePlanCallbackList';
import { EscalationInbox } from '@/components/care-queue/EscalationInbox';
import { ServiceHandoffList } from '@/components/care-queue/ServiceHandoffList';
import {
  getReviewStageInfo,
  isSameLocalDay,
  isTaskOverdue,
  isUrgentEnrollmentItem,
  matchesSearch,
  patientName,
  type CareCoordinationSummary,
  type QuickScope,
  type WorkCategory,
} from '@/components/care-queue/types';

const VALID_CATEGORIES: WorkCategory[] = [
  'ENROLLMENT',
  'REVIEWS',
  'CARE_TASKS',
  'CALLBACKS',
  'ESCALATIONS',
  'SERVICES',
];

export default function CareQueuePage() {
  const [q, setQ] = useState<CareQueue | null>(null);
  const [diagnoses, setDiagnoses] = useState<NewDiagnosisQueueItem[] | null>(null);
  const [referrals, setReferrals] = useState<ApexCareReferral[]>([]);
  const [reviews, setReviews] = useState<CoordinatorReview[] | null>(null);
  const [cases, setCases] = useState<ServiceCase[]>([]);
  const [escalations, setEscalations] = useState<CoordinatorEscalation[]>([]);
  const [callbacks, setCallbacks] = useState<CarePlanCallback[]>([]);

  const [activeCategory, setActiveCategory] = useState<WorkCategory>('CARE_TASKS');
  const [scope, setScope] = useState<QuickScope>('ALL');
  const [search, setSearch] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [completing, setCompleting] = useState<string | null>(null);
  const [contacting, setContacting] = useState<string | null>(null);
  const [messaging, setMessaging] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [reviewAction, setReviewAction] = useState<string | null>(null);
  const [followUpClaimAction, setFollowUpClaimAction] = useState<string | null>(null);
  const [followUpOutcomeAction, setFollowUpOutcomeAction] = useState<string | null>(null);
  const [coordinationSummaries, setCoordinationSummaries] = useState<
    Record<string, CareCoordinationSummary>
  >({});
  const [coordinationLoading, setCoordinationLoading] = useState<Record<string, boolean>>({});
  const [coordinationErrors, setCoordinationErrors] = useState<Record<string, string>>({});
  const [expandedCoordination, setExpandedCoordination] = useState<Record<string, boolean>>({});

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    try {
      const [
        careQueue,
        diagnosisItems,
        serviceItems,
        reviewItems,
        escalationItems,
        referralItems,
        callbackItems,
      ] = await Promise.all([
        queue(),
        newDiagnosisQueue(),
        serviceCases(),
        coordinatorReviews(),
        coordinatorEscalations(),
        apexcareReferrals(),
        carePlanCallbacks(),
      ]);
      setQ(careQueue);
      setDiagnoses(diagnosisItems);
      setCases(serviceItems);
      setReviews(reviewItems);
      setEscalations(escalationItems);
      setReferrals(referralItems);
      setCallbacks(callbackItems);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load coordinator worklist.');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('filter');
    if (!requested) return;
    if (requested === 'URGENT') {
      setScope('ACT_NOW');
      return;
    }
    if (requested === 'ALL') {
      setScope('ALL');
      return;
    }
    if (VALID_CATEGORIES.includes(requested as WorkCategory)) {
      setActiveCategory(requested as WorkCategory);
    }
  }, []);

  const referralByPatient = useMemo(
    () => new Map<string, ApexCareReferral>(referrals.map((item) => [item.patientId, item] as const)),
    [referrals],
  );

  const myWorkTasksCount = useMemo(
    () => (q?.tasks ?? []).filter((task) => Boolean(task.isClaimedByCurrentUser)).length,
    [q],
  );
  const showMyWork = myWorkTasksCount > 0;

  useEffect(() => {
    if (scope === 'MY_WORK' && !showMyWork) {
      setScope('ALL');
    }
  }, [scope, showMyWork]);

  const searchFiltered = useMemo(() => {
    const tasks = (q?.tasks ?? []).filter((task) =>
      matchesSearch(search, [
        patientName(task),
        task.patient.medicalRecordNumber,
        task.title,
        task.patient.condition,
        task.type,
        task.status,
        task.contactStatus,
      ]),
    );

    const reviewList = (reviews ?? []).filter((review) =>
      matchesSearch(search, [
        review.patient.name,
        review.patient.medicalRecordNumber,
        review.patient.condition,
        review.status,
        review.contactStatus,
        review.milestone.key,
        getReviewStageInfo(review).stageLabel,
      ]),
    );

    const enrollmentList = (diagnoses ?? []).filter((item) => {
      const referral = referralByPatient.get(item.patientId);
      return matchesSearch(search, [
        item.patientName,
        item.medicalRecordNumber,
        item.condition,
        item.assignedClinicianName,
        item.enrollmentStatus,
        referral?.status,
      ]);
    });

    const callbackList = callbacks.filter((item) =>
      matchesSearch(search, [
        item.patient.name.first,
        item.patient.name.last,
        item.patient.medicalRecordNumber,
        item.reviewCallbackStatus,
        item.status,
      ]),
    );

    const escalationList = escalations.filter((item) =>
      matchesSearch(search, [
        item.escalationType,
        item.reason,
        item.patientId,
        item.status,
        item.outcome,
      ]),
    );

    const serviceList = cases.filter((item) =>
      matchesSearch(search, [
        item.service,
        item.status,
        item.reason,
        item.patientId,
        item.requestedByUserId,
        item.assignedApexcareUserId,
      ]),
    );

    return {
      tasks,
      reviews: reviewList,
      diagnoses: enrollmentList,
      callbacks: callbackList,
      escalations: escalationList,
      cases: serviceList,
    };
  }, [q, reviews, diagnoses, callbacks, escalations, cases, referralByPatient, search]);

  const scopedData = useMemo(() => {
    const now = new Date();
    const nowMs = now.getTime();

    const filterByScope = (targetScope: QuickScope) => {
      const tasks = searchFiltered.tasks.filter((task) => {
        if (targetScope === 'ACT_NOW') {
          return task.priority === 'HIGH' || isTaskOverdue(task, nowMs);
        }
        if (targetScope === 'DUE_TODAY') {
          return task.status !== 'COMPLETED' && isSameLocalDay(task.dueAt, now);
        }
        if (targetScope === 'MY_WORK') {
          return Boolean(task.isClaimedByCurrentUser);
        }
        return true;
      });

      const reviewList = searchFiltered.reviews.filter((review) => {
        if (targetScope === 'ACT_NOW') {
          return review.priority === 'HIGH' || review.daysOverdue > 0;
        }
        if (targetScope === 'DUE_TODAY') {
          return isSameLocalDay(review.dueAt, now);
        }
        if (targetScope === 'MY_WORK') {
          return false;
        }
        return true;
      });

      const enrollmentList = searchFiltered.diagnoses.filter((item) => {
        const referral = referralByPatient.get(item.patientId);
        const dueAt = referral?.staffEscalationDueAt || item.staffEscalationDueAt;
        if (targetScope === 'ACT_NOW') {
          return isUrgentEnrollmentItem(item, referralByPatient, nowMs);
        }
        if (targetScope === 'DUE_TODAY') {
          return isSameLocalDay(dueAt, now);
        }
        if (targetScope === 'MY_WORK') {
          return false;
        }
        return true;
      });

      const callbackList = searchFiltered.callbacks.filter((item) => {
        if (targetScope === 'ACT_NOW') return true;
        if (targetScope === 'DUE_TODAY') return isSameLocalDay(item.clinicianReviewDueAt, now);
        if (targetScope === 'MY_WORK') return false;
        return true;
      });

      const escalationList = searchFiltered.escalations.filter((item) => {
        if (targetScope === 'ACT_NOW') return item.status !== 'RESOLVED';
        if (targetScope === 'DUE_TODAY') return isSameLocalDay(item.createdAt, now);
        if (targetScope === 'MY_WORK') return false;
        return true;
      });

      const serviceList = searchFiltered.cases.filter((item) => {
        if (targetScope === 'ACT_NOW') {
          return item.status === 'REQUESTED' && !item.assignedApexcareUserId;
        }
        if (targetScope === 'DUE_TODAY') return isSameLocalDay(item.createdAt, now);
        if (targetScope === 'MY_WORK') return false;
        return true;
      });

      return {
        tasks,
        reviews: reviewList,
        diagnoses: enrollmentList,
        callbacks: callbackList,
        escalations: escalationList,
        cases: serviceList,
      };
    };

    return filterByScope(scope);
  }, [searchFiltered, scope, referralByPatient]);

  const overviewMetrics = useMemo(() => {
    const now = new Date();
    const nowMs = now.getTime();
    const allTasks = q?.tasks ?? [];
    const allReviews = reviews ?? [];
    const allDiagnoses = diagnoses ?? [];

    const actNowTasks = allTasks.filter(
      (task) => task.priority === 'HIGH' || isTaskOverdue(task, nowMs),
    ).length;
    const actNowReviews = allReviews.filter(
      (review) => review.priority === 'HIGH' || review.daysOverdue > 0,
    ).length;
    const actNowEnrollment = allDiagnoses.filter((item) =>
      isUrgentEnrollmentItem(item, referralByPatient, nowMs),
    ).length;
    const actNowEscalations = escalations.filter((item) => item.status !== 'RESOLVED').length;
    const actNowCount =
      actNowTasks + actNowReviews + actNowEnrollment + actNowEscalations + callbacks.length;

    const dueTodayTasks = allTasks.filter(
      (task) => task.status !== 'COMPLETED' && isSameLocalDay(task.dueAt, now),
    ).length;
    const dueTodayReviews = allReviews.filter((review) =>
      isSameLocalDay(review.dueAt, now),
    ).length;
    const dueTodayCallbacks = callbacks.filter((item) =>
      isSameLocalDay(item.clinicianReviewDueAt, now),
    ).length;
    const dueTodayEnrollment = allDiagnoses.filter((item) => {
      const referral = referralByPatient.get(item.patientId);
      return isSameLocalDay(referral?.staffEscalationDueAt || item.staffEscalationDueAt, now);
    }).length;
    const dueTodayCount =
      dueTodayTasks + dueTodayReviews + dueTodayCallbacks + dueTodayEnrollment;

    const patientIds = new Set<string>();
    for (const t of allTasks) patientIds.add(t.patient._id);
    for (const r of allReviews) patientIds.add(r.patient._id);
    for (const d of allDiagnoses) patientIds.add(d.patientId);
    for (const c of callbacks) patientIds.add(c.patient._id);
    for (const e of escalations) {
      if (e.patientId) patientIds.add(e.patientId);
    }
    for (const s of cases) patientIds.add(s.patientId);

    const pendingHandoffsCount = allDiagnoses.length + cases.length;

    return {
      actNowCount,
      dueTodayCount,
      activePatientsCount: patientIds.size,
      pendingHandoffsCount,
    };
  }, [q, reviews, diagnoses, callbacks, escalations, cases, referralByPatient]);

  const scopeCounts = useMemo(() => {
    const now = new Date();
    const nowMs = now.getTime();
    const allCount =
      searchFiltered.tasks.length +
      searchFiltered.reviews.length +
      searchFiltered.diagnoses.length +
      searchFiltered.callbacks.length +
      searchFiltered.escalations.length +
      searchFiltered.cases.length;

    const actNowCount =
      searchFiltered.tasks.filter((t) => t.priority === 'HIGH' || isTaskOverdue(t, nowMs)).length +
      searchFiltered.reviews.filter((r) => r.priority === 'HIGH' || r.daysOverdue > 0).length +
      searchFiltered.diagnoses.filter((d) =>
        isUrgentEnrollmentItem(d, referralByPatient, nowMs),
      ).length +
      searchFiltered.callbacks.length +
      searchFiltered.escalations.filter((e) => e.status !== 'RESOLVED').length +
      searchFiltered.cases.filter((s) => s.status === 'REQUESTED' && !s.assignedApexcareUserId)
        .length;

    const dueTodayCount =
      searchFiltered.tasks.filter((t) => t.status !== 'COMPLETED' && isSameLocalDay(t.dueAt, now))
        .length +
      searchFiltered.reviews.filter((r) => isSameLocalDay(r.dueAt, now)).length +
      searchFiltered.diagnoses.filter((d) => {
        const ref = referralByPatient.get(d.patientId);
        return isSameLocalDay(ref?.staffEscalationDueAt || d.staffEscalationDueAt, now);
      }).length +
      searchFiltered.callbacks.filter((c) => isSameLocalDay(c.clinicianReviewDueAt, now)).length +
      searchFiltered.escalations.filter((e) => isSameLocalDay(e.createdAt, now)).length +
      searchFiltered.cases.filter((s) => isSameLocalDay(s.createdAt, now)).length;

    return {
      ALL: allCount,
      ACT_NOW: actNowCount,
      DUE_TODAY: dueTodayCount,
      MY_WORK: searchFiltered.tasks.filter((t) => Boolean(t.isClaimedByCurrentUser)).length,
    };
  }, [searchFiltered, referralByPatient]);

  const categories = useMemo(
    () => [
      { id: 'ENROLLMENT' as WorkCategory, label: 'Enrollment Handoffs', count: scopedData.diagnoses.length },
      { id: 'REVIEWS' as WorkCategory, label: 'Patient Reviews', count: scopedData.reviews.length },
      { id: 'CARE_TASKS' as WorkCategory, label: 'Care Tasks', count: scopedData.tasks.length },
      { id: 'CALLBACKS' as WorkCategory, label: 'Care-plan Callbacks', count: scopedData.callbacks.length },
      { id: 'ESCALATIONS' as WorkCategory, label: 'Open Escalations', count: scopedData.escalations.length },
      { id: 'SERVICES' as WorkCategory, label: 'Service Requests', count: scopedData.cases.length },
    ],
    [scopedData],
  );

  async function loadCoordinationInsights(patientId: string) {
    setCoordinationLoading((current) => ({ ...current, [patientId]: true }));
    setCoordinationErrors((current) => ({ ...current, [patientId]: '' }));
    try {
      const summary = await careCoordinationSummary(patientId);
      setCoordinationSummaries((current) => ({ ...current, [patientId]: summary }));
    } catch (cause) {
      setCoordinationErrors((current) => ({
        ...current,
        [patientId]:
          cause instanceof Error
            ? cause.message
            : 'Unable to load care coordination insights.',
      }));
    } finally {
      setCoordinationLoading((current) => ({ ...current, [patientId]: false }));
    }
  }

  async function toggleCoordinationInsights(patientId: string) {
    const willOpen = !expandedCoordination[patientId];
    setExpandedCoordination((current) => ({ ...current, [patientId]: willOpen }));
    if (willOpen && !coordinationSummaries[patientId] && !coordinationLoading[patientId]) {
      await loadCoordinationInsights(patientId);
    }
  }

  async function retryCoordinationInsights(patientId: string) {
    setCoordinationSummaries((current) => {
      const next = { ...current };
      delete next[patientId];
      return next;
    });
    await loadCoordinationInsights(patientId);
  }

  async function contactTask(taskId: string, outcome: 'CONTACTED' | 'UNANSWERED') {
    setContacting(taskId);
    setError(null);
    try {
      await updateCoordinatorTaskContact(taskId, outcome);
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record contact outcome.');
    } finally {
      setContacting(null);
    }
  }

  async function messageTask(taskId: string) {
    setMessaging(taskId);
    setError(null);
    try {
      await sendCoordinatorTaskMessage(taskId);
      await load(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to queue the reminder. The message may require consent and a configured contact channel.',
      );
    } finally {
      setMessaging(null);
    }
  }

  async function contactReview(reviewId: string, outcome: 'CONTACTED' | 'UNANSWERED') {
    setReviewAction(reviewId);
    setError(null);
    try {
      await updateCoordinatorReviewContact(reviewId, outcome);
      await load(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to record review contact outcome.',
      );
    } finally {
      setReviewAction(null);
    }
  }

  async function finishTask(task: CareQueueTask) {
    setCompleting(task._id);
    setError(null);
    try {
      await completeCoordinatorTask(task._id);
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete task.');
    } finally {
      setCompleting(null);
    }
  }

  async function claimFollowUpTask(task: CareQueueTask) {
    setFollowUpClaimAction(task._id);
    setError(null);
    try {
      await claimCoordinatorFollowUpTask(task._id);
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to claim this follow-up.');
    } finally {
      setFollowUpClaimAction(null);
    }
  }

  async function releaseFollowUpTask(task: CareQueueTask) {
    setFollowUpClaimAction(task._id);
    setError(null);
    try {
      await releaseCoordinatorFollowUpTask(task._id);
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to release this follow-up.');
    } finally {
      setFollowUpClaimAction(null);
    }
  }

  async function saveFollowUpOutcome(form: HTMLFormElement, task: CareQueueTask) {
    const fields = new FormData(form);
    const outcome = String(fields.get('outcome')) as NonNullable<
      CareQueueTask['coordinatorOutcome']
    >;
    const notes = String(fields.get('notes') || '').trim();
    setFollowUpOutcomeAction(task._id);
    setError(null);
    try {
      await recordCoordinatorFollowUpOutcome(task._id, {
        outcome,
        notes: notes || undefined,
      });
      await load(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save the coordinator outcome.',
      );
    } finally {
      setFollowUpOutcomeAction(null);
    }
  }

  async function resolveEscalation(item: CoordinatorEscalation) {
    setResolving(item._id);
    setError(null);
    try {
      await resolveCoordinatorEscalation(item._id, 'CONTACTED_AND_FOLLOWED_UP');
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resolve escalation.');
    } finally {
      setResolving(null);
    }
  }

  async function recordCallback(form: HTMLFormElement, callback: CarePlanCallback) {
    const fields = new FormData(form);
    const nextActionDueAt = String(fields.get('nextActionDueAt') || '');
    setReviewAction(callback._id);
    setError(null);
    try {
      await recordCarePlanCallback(callback._id, {
        outcome: String(fields.get('outcome')) as
          | 'REACHED'
          | 'NO_ANSWER'
          | 'LEFT_MESSAGE'
          | 'RETRY_SCHEDULED'
          | 'ESCALATED',
        nextAction: String(fields.get('nextAction') || ''),
        notes: String(fields.get('notes') || '') || undefined,
        nextActionDueAt: nextActionDueAt
          ? new Date(`${nextActionDueAt}T12:00:00`).toISOString()
          : undefined,
      });
      form.reset();
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save callback attempt.');
    } finally {
      setReviewAction(null);
    }
  }

  return (
    <Gate>
      <RoleGate allowed={['CLINIC_ADMIN', 'CLINIC_COORDINATOR']}>
        <Shell
          title="Coordinator worklist"
          subtitle="Patient-centric worklist for enrollment, reviews, care tasks, callbacks, escalations and service handoffs."
        >
          <section className="hero glass page-enter coordinator-todo-hero">
            <div>
              <div className="eyebrow">Operational work · Today</div>
              <h2>Start with the most time-sensitive patient work.</h2>
              <p>
                Focus on one workflow category at a time. Expand a patient row to view tasks,
                record outcomes, and complete only authorized coordinator actions.
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => void load(true)}
              disabled={refreshing}
            >
              <RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} />{' '}
              {refreshing ? 'Refreshing…' : 'Refresh worklist'}
            </button>
          </section>

          {error && (
            <div className="card glass alert-error section page-enter">
              <b>Some work could not be completed.</b>
              <p>{error}</p>
              <button
                type="button"
                className="secondary"
                onClick={() => void load(true)}
              >
                Retry loading
              </button>
            </div>
          )}

          {!q || !diagnoses || !reviews ? (
            <div className="grid g4 section">
              {[1, 2, 3, 4].map((i) => (
                <div className="card glass skeleton-stat" key={i} />
              ))}
            </div>
          ) : (
            <>
              <WorkloadOverview
                actNowCount={overviewMetrics.actNowCount}
                dueTodayCount={overviewMetrics.dueTodayCount}
                activePatientsCount={overviewMetrics.activePatientsCount}
                pendingHandoffsCount={overviewMetrics.pendingHandoffsCount}
                onSelectScope={(nextScope) => setScope(nextScope)}
                onSelectHandoffs={() => {
                  setScope('ALL');
                  setActiveCategory(diagnoses.length > 0 ? 'ENROLLMENT' : 'SERVICES');
                }}
              />

              <WorkCategoryNavigation
                search={search}
                onSearchChange={setSearch}
                scope={scope}
                onScopeChange={setScope}
                showMyWork={showMyWork}
                myWorkCount={myWorkTasksCount}
                activeCategory={activeCategory}
                onCategoryChange={setActiveCategory}
                categories={categories}
                scopeCounts={scopeCounts}
              />

              {activeCategory === 'ENROLLMENT' && (
                <EnrollmentWorklist
                  items={scopedData.diagnoses}
                  referralByPatient={referralByPatient}
                  totalAvailable={diagnoses.length}
                />
              )}

              {activeCategory === 'REVIEWS' && (
                <PatientReviewWorklist
                  reviews={scopedData.reviews}
                  totalAvailable={reviews.length}
                  reviewAction={reviewAction}
                  onContactReview={contactReview}
                />
              )}

              {activeCategory === 'CARE_TASKS' && (
                <PatientGroupedCareTasks
                  tasks={scopedData.tasks}
                  totalAvailable={q.tasks.length}
                  canClaimCoordinatorFollowUps={q.canClaimCoordinatorFollowUps}
                  completing={completing}
                  contacting={contacting}
                  messaging={messaging}
                  followUpClaimAction={followUpClaimAction}
                  followUpOutcomeAction={followUpOutcomeAction}
                  coordinationSummaries={coordinationSummaries}
                  coordinationLoading={coordinationLoading}
                  coordinationErrors={coordinationErrors}
                  expandedCoordination={expandedCoordination}
                  onFinishTask={finishTask}
                  onContactTask={contactTask}
                  onMessageTask={messageTask}
                  onClaimFollowUp={claimFollowUpTask}
                  onReleaseFollowUp={releaseFollowUpTask}
                  onSaveFollowUpOutcome={saveFollowUpOutcome}
                  onToggleCoordinationInsights={toggleCoordinationInsights}
                  onRetryCoordinationInsights={retryCoordinationInsights}
                />
              )}

              {activeCategory === 'CALLBACKS' && (
                <CarePlanCallbackList
                  callbacks={scopedData.callbacks}
                  totalAvailable={callbacks.length}
                  reviewAction={reviewAction}
                  onRecordCallback={recordCallback}
                />
              )}

              {activeCategory === 'ESCALATIONS' && (
                <EscalationInbox
                  escalations={scopedData.escalations}
                  totalAvailable={escalations.length}
                  resolving={resolving}
                  onResolveEscalation={resolveEscalation}
                />
              )}

              {activeCategory === 'SERVICES' && (
                <ServiceHandoffList
                  cases={scopedData.cases}
                  totalAvailable={cases.length}
                />
              )}

              <section className="coordinator-safety-note">
                <ShieldAlert size={16} />
                <span>
                  Coordinator boundary: contact patients, record outcomes, collect operational
                  information and complete eligible FOLLOW_UP / VITALS tasks. Do not interpret
                  labs, change treatment, or mark clinical/lab work complete from this screen.
                  Automated reminders are queued by ApexCare; this does not confirm external
                  delivery.
                </span>
              </section>
            </>
          )}
        </Shell>
      </RoleGate>
    </Gate>
  );
}
