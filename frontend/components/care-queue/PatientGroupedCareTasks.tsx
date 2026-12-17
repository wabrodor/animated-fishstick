'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BrainCircuit,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock3,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  MessageSquareText,
  MoreHorizontal,
  Phone,
  ShieldAlert,
  Sparkles,
  UserCheck,
  UserRound,
  UserRoundX,
  XCircle,
} from 'lucide-react';
import { patientCommunicationPreferenceSummary } from '@/lib/communication-preferences';
import type { CareQueueTask } from '@/types/api';
import {
  PRIORITY_RANK,
  fmt,
  formatInsightDate,
  isFutureAfterToday,
  isSameLocalDay,
  isTaskOverdue,
  label,
  parseCoordinationNarrative,
  patientName,
  priorityClass,
  priorityTitle,
  type CareCoordinationSummary,
  type PatientTaskGroup,
  type PriorityLevel,
} from './types';

type CareTaskFilter = 'ALL' | 'NEEDS_ATTENTION' | 'DUE_TODAY' | 'UPCOMING';

type PatientGroupedCareTasksProps = {
  tasks: CareQueueTask[];
  totalAvailable: number;
  canClaimCoordinatorFollowUps?: boolean;
  completing: string | null;
  contacting: string | null;
  messaging: string | null;
  followUpClaimAction: string | null;
  followUpOutcomeAction: string | null;
  coordinationSummaries: Record<string, CareCoordinationSummary>;
  coordinationLoading: Record<string, boolean>;
  coordinationErrors: Record<string, string>;
  expandedCoordination: Record<string, boolean>;
  onFinishTask: (task: CareQueueTask) => Promise<void>;
  onContactTask: (taskId: string, outcome: 'CONTACTED' | 'UNANSWERED') => Promise<void>;
  onMessageTask: (taskId: string) => Promise<void>;
  onClaimFollowUp: (task: CareQueueTask) => Promise<void>;
  onReleaseFollowUp: (task: CareQueueTask) => Promise<void>;
  onSaveFollowUpOutcome: (form: HTMLFormElement, task: CareQueueTask) => Promise<void>;
  onToggleCoordinationInsights: (patientId: string) => Promise<void>;
  onRetryCoordinationInsights: (patientId: string) => Promise<void>;
};

export function PatientGroupedCareTasks({
  tasks,
  totalAvailable,
  canClaimCoordinatorFollowUps,
  completing,
  contacting,
  messaging,
  followUpClaimAction,
  followUpOutcomeAction,
  coordinationSummaries,
  coordinationLoading,
  coordinationErrors,
  expandedCoordination,
  onFinishTask,
  onContactTask,
  onMessageTask,
  onClaimFollowUp,
  onReleaseFollowUp,
  onSaveFollowUpOutcome,
  onToggleCoordinationInsights,
  onRetryCoordinationInsights,
}: PatientGroupedCareTasksProps) {
  const [subFilter, setSubFilter] = useState<CareTaskFilter>('ALL');
  const [expandedPatients, setExpandedPatients] = useState<Record<string, boolean>>({});

  const patientGroups = useMemo<PatientTaskGroup[]>(() => {
    const now = new Date();
    const nowMs = now.getTime();
    const byPatient = new Map<string, CareQueueTask[]>();

    for (const task of tasks) {
      const pid = task.patient._id;
      const existing = byPatient.get(pid);
      if (existing) {
        existing.push(task);
      } else {
        byPatient.set(pid, [task]);
      }
    }

    const groups: PatientTaskGroup[] = [];

    for (const [patientId, patientTasks] of byPatient.entries()) {
      const sortedTasks = [...patientTasks].sort((a, b) => {
        const aDone = a.status === 'COMPLETED' ? 1 : 0;
        const bDone = b.status === 'COMPLETED' ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;

        const prioDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        if (prioDiff !== 0) return prioDiff;

        const aOverdue = isTaskOverdue(a, nowMs) ? 0 : 1;
        const bOverdue = isTaskOverdue(b, nowMs) ? 0 : 1;
        if (aOverdue !== bOverdue) return aOverdue - bOverdue;

        return new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
      });

      const outstandingTasks = sortedTasks.filter((t) => t.status !== 'COMPLETED');
      const overdueTasks = outstandingTasks.filter((t) => isTaskOverdue(t, nowMs));
      const pool = outstandingTasks.length > 0 ? outstandingTasks : sortedTasks;

      let highestPriority: PriorityLevel = 'LOW';
      for (const t of pool) {
        if (PRIORITY_RANK[t.priority] < PRIORITY_RANK[highestPriority]) {
          highestPriority = t.priority;
        }
      }

      const mostUrgentTask = pool[0];
      let nextDueAt = pool[0].dueAt;
      let earliestTime = new Date(nextDueAt).getTime();
      for (const t of pool) {
        const time = new Date(t.dueAt).getTime();
        if (!Number.isNaN(time) && (Number.isNaN(earliestTime) || time < earliestTime)) {
          earliestTime = time;
          nextDueAt = t.dueAt;
        }
      }

      groups.push({
        patientId,
        patient: sortedTasks[0].patient,
        tasks: sortedTasks,
        outstandingTasks,
        overdueTasks,
        highestPriority,
        mostUrgentTask,
        nextDueAt,
        hasOverdue: overdueTasks.length > 0,
        hasDueToday: outstandingTasks.some((t) => isSameLocalDay(t.dueAt, now)),
        hasClaimedByMe: outstandingTasks.some((t) => Boolean(t.isClaimedByCurrentUser)),
        hasUnclaimedFollowUp: outstandingTasks.some(
          (t) => Boolean(t.requiresCoordinatorClaim) && !t.assignedCoordinatorUserId,
        ),
      });
    }

    return groups.sort((a, b) => {
      const prioDiff = PRIORITY_RANK[a.highestPriority] - PRIORITY_RANK[b.highestPriority];
      if (prioDiff !== 0) return prioDiff;

      const overdueDiff = (a.hasOverdue ? 0 : 1) - (b.hasOverdue ? 0 : 1);
      if (overdueDiff !== 0) return overdueDiff;

      return new Date(a.nextDueAt).getTime() - new Date(b.nextDueAt).getTime();
    });
  }, [tasks]);

  const counts = useMemo(() => {
    const now = new Date();
    return {
      all: patientGroups.length,
      needsAttention: patientGroups.filter(
        (g) => g.highestPriority === 'HIGH' || g.hasOverdue,
      ).length,
      dueToday: patientGroups.filter((g) => g.hasDueToday).length,
      upcoming: patientGroups.filter(
        (g) => !g.hasOverdue && !g.hasDueToday && isFutureAfterToday(g.nextDueAt, now),
      ).length,
    };
  }, [patientGroups]);

  const filteredGroups = useMemo(() => {
    const now = new Date();
    return patientGroups.filter((g) => {
      if (subFilter === 'NEEDS_ATTENTION') {
        return g.highestPriority === 'HIGH' || g.hasOverdue;
      }
      if (subFilter === 'DUE_TODAY') {
        return g.hasDueToday;
      }
      if (subFilter === 'UPCOMING') {
        return !g.hasOverdue && !g.hasDueToday && isFutureAfterToday(g.nextDueAt, now);
      }
      return true;
    });
  }, [patientGroups, subFilter]);

  function togglePatient(patientId: string) {
    setExpandedPatients((current) => ({ ...current, [patientId]: !current[patientId] }));
  }

  return (
    <section className="card glass section page-enter coordinator-queue-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">Patient-centric care plan tasks</div>
          <h2>Care tasks</h2>
          <span className="muted">
            Tasks are grouped by patient and sorted by highest priority, overdue status, and earliest due date. Lab and medication tasks cannot be closed manually here.
          </span>
        </div>
        <span className="badge blue">
          {patientGroups.length} patient{patientGroups.length === 1 ? '' : 's'} · {tasks.length} task{tasks.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="worklist-subfilter-row" role="group" aria-label="Filter care task patients">
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'ALL' ? 'active' : ''}`}
          onClick={() => setSubFilter('ALL')}
        >
          All patients <span>{counts.all}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'NEEDS_ATTENTION' ? 'active' : ''}`}
          onClick={() => setSubFilter('NEEDS_ATTENTION')}
        >
          Needs attention <span>{counts.needsAttention}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'DUE_TODAY' ? 'active' : ''}`}
          onClick={() => setSubFilter('DUE_TODAY')}
        >
          Due today <span>{counts.dueToday}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'UPCOMING' ? 'active' : ''}`}
          onClick={() => setSubFilter('UPCOMING')}
        >
          Upcoming <span>{counts.upcoming}</span>
        </button>
      </div>

      {filteredGroups.length === 0 ? (
        <div className="empty-state compact">
          <CheckCircle2 size={18} />
          <b>
            {totalAvailable === 0
              ? 'No active care tasks in the queue.'
              : 'No matching care tasks'}
          </b>
          <span>Try another filter or clear your search.</span>
        </div>
      ) : (
        <div className="worklist-rows">
          {filteredGroups.map((group) => {
            const isExpanded = Boolean(expandedPatients[group.patientId]);
            const fullName = `${group.patient.name.first} ${group.patient.name.last || ''}`.trim();
            const urgentTitle = group.mostUrgentTask.requiresCoordinatorClaim
              ? 'Patient follow-up requested'
              : group.mostUrgentTask.title;

            return (
              <article
                className={`worklist-row-card worklist-patient-card ${
                  isExpanded ? 'is-expanded' : ''
                }`}
                key={group.patientId}
              >
                <div className="worklist-row-main">
                  <div
                    className={`coordinator-priority-dot ${priorityClass(group.highestPriority)}`}
                    aria-hidden="true"
                  />
                  <div className="worklist-row-summary">
                    <div className="worklist-row-title">
                      <Link href={`/patients/${group.patientId}`} className="worklist-patient-link">
                        <b>{fullName}</b>
                        <ArrowUpRight size={13} />
                      </Link>
                      <span className="worklist-mrn">
                        {group.patient.medicalRecordNumber || 'No MRN'}
                      </span>
                      {group.patient.condition && (
                        <span className="worklist-meta-pill">
                          {label(group.patient.condition)}
                        </span>
                      )}
                      <span className={`priority ${priorityClass(group.highestPriority)}`}>
                        {group.highestPriority} · {priorityTitle(group.highestPriority)}
                      </span>
                    </div>

                    <div className="worklist-row-subline">
                      <span className="worklist-urgent-task-title">
                        Next: <b>{urgentTitle}</b>
                      </span>
                      <span>·</span>
                      <span>Next due: {fmt(group.nextDueAt)}</span>
                    </div>
                  </div>

                  <div className="worklist-row-right">
                    <span className="badge blue">
                      {group.outstandingTasks.length} outstanding
                    </span>
                    {group.overdueTasks.length > 0 && (
                      <span className="badge danger">
                        {group.overdueTasks.length} overdue
                      </span>
                    )}
                    <button
                      type="button"
                      className="primary compact-action worklist-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={() => togglePatient(group.patientId)}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {isExpanded
                        ? 'Hide tasks'
                        : `View tasks (${group.tasks.length})`}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="worklist-row-expanded worklist-patient-tasks-expanded">
                    <div className="worklist-patient-expanded-bar">
                      <div className="coordinator-detail-chips">
                        <span>Enrollment: {label(group.patient.enrollmentStatus)}</span>
                        {group.patient.communicationPreferences && (
                          <span>
                            Preferences:{' '}
                            {patientCommunicationPreferenceSummary(
                              group.patient.communicationPreferences,
                            )}
                          </span>
                        )}
                      </div>
                      <div className="worklist-expanded-actions">
                        {group.patient.condition === 'HYPERTENSION' && (
                          <button
                            type="button"
                            className="secondary compact-action coordination-insights-toggle"
                            aria-expanded={Boolean(expandedCoordination[group.patientId])}
                            onClick={() => void onToggleCoordinationInsights(group.patientId)}
                          >
                            <BrainCircuit size={15} />{' '}
                            {coordinationLoading[group.patientId]
                              ? 'Preparing insights…'
                              : expandedCoordination[group.patientId]
                                ? 'Hide AI coordination summary'
                                : 'View AI coordination summary'}
                          </button>
                        )}
                        <Link
                          className="secondary compact-action"
                          href={`/patients/${group.patientId}`}
                        >
                          Open patient <ArrowUpRight size={13} />
                        </Link>
                      </div>
                    </div>

                    {group.patient.condition === 'HYPERTENSION' &&
                      expandedCoordination[group.patientId] && (
                        <div className="coordination-insights-panel" aria-live="polite">
                          {coordinationLoading[group.patientId] && (
                            <div className="coordination-insights-loading">
                              <LoaderCircle size={16} className="button-spinner" /> Reviewing
                              current follow-ups and preparing recommendations…
                            </div>
                          )}
                          {coordinationErrors[group.patientId] && (
                            <div className="alert-error">
                              <p>{coordinationErrors[group.patientId]}</p>
                              <button
                                type="button"
                                className="secondary compact-action"
                                onClick={() => void onRetryCoordinationInsights(group.patientId)}
                              >
                                Try again
                              </button>
                            </div>
                          )}
                          {coordinationSummaries[group.patientId] && (
                            <div className="coordination-insights-content">
                              <div className="coordination-insights-header">
                                <div className="coordination-insights-title">
                                  <span className="coordination-insights-brand-icon">
                                    <BrainCircuit size={18} />
                                  </span>
                                  <div>
                                    <b>ApexCare coordination intelligence</b>
                                    <small>
                                      AI-assisted operational summary for the care team
                                    </small>
                                  </div>
                                </div>
                                <span className="coordination-insights-generated">
                                  <Clock3 size={12} /> Updated{' '}
                                  {fmt(coordinationSummaries[group.patientId].generatedAt)}
                                </span>
                              </div>

                              <div className="coordination-insights-section-label">
                                <ListChecks size={14} /> Current follow-up overview
                              </div>
                              <div className="coordination-insights-counts">
                                <span className="insight-metric overdue">
                                  <AlertTriangle size={15} />
                                  <b>{coordinationSummaries[group.patientId].counts.overdueTasks}</b>
                                  <small>Overdue follow-ups</small>
                                </span>
                                <span className="insight-metric skipped">
                                  <XCircle size={15} />
                                  <b>{coordinationSummaries[group.patientId].counts.skippedTasks}</b>
                                  <small>Missed follow-ups</small>
                                </span>
                                <span className="insight-metric due">
                                  <CalendarClock size={15} />
                                  <b>{coordinationSummaries[group.patientId].counts.dueSoonTasks}</b>
                                  <small>Due soon</small>
                                </span>
                                <span className="insight-metric unclaimed">
                                  <UserRound size={15} />
                                  <b>
                                    {
                                      coordinationSummaries[group.patientId].counts
                                        .unclaimedFollowUps
                                    }
                                  </b>
                                  <small>Unassigned follow-ups</small>
                                </span>
                                <span className="insight-metric escalations">
                                  <ShieldAlert size={15} />
                                  <b>
                                    {
                                      coordinationSummaries[group.patientId].counts
                                        .openEscalations
                                    }
                                  </b>
                                  <small>Open escalations</small>
                                </span>
                              </div>

                              {coordinationSummaries[group.patientId].ai.narrative &&
                                (() => {
                                  const narrative = parseCoordinationNarrative(
                                    coordinationSummaries[group.patientId].ai.narrative || '',
                                  );
                                  return (
                                    <div className="coordination-insights-narrative">
                                      <div className="coordination-insights-section-label">
                                        <Sparkles size={14} /> AI summary
                                      </div>
                                      {narrative.summary && (
                                        <p className="coordination-insights-summary-text">
                                          {narrative.summary}
                                        </p>
                                      )}
                                      {narrative.rows.length > 0 && (
                                        <div className="coordination-insights-narrative-table-wrap">
                                          <div className="coordination-insights-subheading">
                                            <CalendarClock size={14} /> Overdue follow-ups
                                          </div>
                                          <div className="coordination-insights-narrative-list">
                                            {narrative.rows.map((row, index) => (
                                              <div
                                                className="coordination-insights-narrative-row"
                                                key={`${group.patientId}-overdue-${index}`}
                                              >
                                                <div>
                                                  <small>Due date</small>
                                                  <b>{formatInsightDate(row.dueDate)}</b>
                                                </div>
                                                <div>
                                                  <small>Overdue</small>
                                                  <b>{row.daysOverdue} days</b>
                                                </div>
                                                <p>{row.nextStep}</p>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                      {narrative.recommendation && (
                                        <div className="coordination-insights-ai-recommendation">
                                          <div>
                                            <Lightbulb size={15} /> Recommended next action
                                          </div>
                                          <p>{narrative.recommendation}</p>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}

                              <div className="coordination-insights-recommendations">
                                <div className="coordination-insights-section-label">
                                  <Lightbulb size={14} /> Suggested next actions
                                </div>
                                {coordinationSummaries[group.patientId].recommendations.length >
                                0 ? (
                                  <ul>
                                    {coordinationSummaries[group.patientId].recommendations.map(
                                      (recommendation, index) => (
                                        <li key={`${group.patientId}-recommendation-${index}`}>
                                          <ArrowRight size={14} />
                                          <span>{recommendation}</span>
                                        </li>
                                      ),
                                    )}
                                  </ul>
                                ) : (
                                  <p className="coordination-insights-empty">
                                    <CheckCircle2 size={15} /> No outstanding coordination actions
                                    based on the current task and escalation records.
                                  </p>
                                )}
                              </div>

                              {coordinationSummaries[group.patientId].attentionItems.length > 0 && (
                                <div className="coordination-insights-attention">
                                  <div className="coordination-insights-section-label">
                                    <AlertTriangle size={14} /> Items requiring coordinator
                                    attention
                                  </div>
                                  {coordinationSummaries[group.patientId].attentionItems
                                    .slice(0, 5)
                                    .map((item) => (
                                      <div
                                        className="coordination-insights-item"
                                        key={`${item.source}-${item.sourceId}`}
                                      >
                                        <span
                                          className={`priority ${item.operationalPriority.toLowerCase()}`}
                                        >
                                          {label(item.operationalPriority)} priority
                                        </span>
                                        <div>
                                          <b>{item.title}</b>
                                          <small>{item.reason}</small>
                                          <small className="coordination-insights-next">
                                            <UserCheck size={12} /> Suggested next step:{' '}
                                            {item.suggestedNextStep}
                                          </small>
                                        </div>
                                      </div>
                                    ))}
                                </div>
                              )}

                              <div className="coordination-insights-disclaimer">
                                <ShieldAlert size={13} />
                                <span>
                                  Operational guidance only. This summary does not assess clinical
                                  urgency. Refer clinical concerns to the assigned clinician.
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                    <div className="worklist-nested-task-list">
                      {group.tasks.map((task) => {
                        const requiresCoordinatorClaim = Boolean(task.requiresCoordinatorClaim);
                        const claimedByMe = Boolean(task.isClaimedByCurrentUser);
                        const claimedByOther = Boolean(
                          task.assignedCoordinatorUserId && !claimedByMe,
                        );
                        const canWorkFollowUp = requiresCoordinatorClaim && claimedByMe;
                        const canCompleteDirectly =
                          !requiresCoordinatorClaim &&
                          (task.type === 'FOLLOW_UP' || task.type === 'VITALS') &&
                          task.status !== 'COMPLETED';

                        return (
                          <div
                            className={`worklist-nested-task ${
                              requiresCoordinatorClaim ? 'coordinator-follow-up-card' : ''
                            }`}
                            key={task._id}
                          >
                            <div className="worklist-nested-task-top">
                              <div className="worklist-nested-task-info">
                                <div className="worklist-row-title">
                                  <span
                                    className={`coordinator-priority-dot ${priorityClass(task.priority)}`}
                                    aria-hidden="true"
                                  />
                                  <b>
                                    {requiresCoordinatorClaim
                                      ? 'Patient follow-up requested'
                                      : task.title}
                                  </b>
                                  <span className={`priority ${priorityClass(task.priority)}`}>
                                    {task.priority}
                                  </span>
                                  {requiresCoordinatorClaim && (
                                    <span className="badge info">Patient follow-up</span>
                                  )}
                                </div>
                                <div className="coordinator-detail-chips">
                                  <span>Type: {label(task.type)}</span>
                                  <span
                                    className={
                                      task.status === 'OVERDUE' ? 'worklist-chip-danger' : ''
                                    }
                                  >
                                    Status: {label(task.status)}
                                  </span>
                                  <span>Contact: {label(task.contactStatus)}</span>
                                  <span>Due: {fmt(task.dueAt)}</span>
                                  {task.lastContactedAt && (
                                    <span>Last contact: {fmt(task.lastContactedAt)}</span>
                                  )}
                                </div>
                                {!requiresCoordinatorClaim && task.contactNotes && (
                                  <small className="muted">
                                    Contact note: {task.contactNotes}
                                  </small>
                                )}
                              </div>

                              {!requiresCoordinatorClaim && (
                                <div className="coordinator-task-actions">
                                  {canCompleteDirectly && (
                                    <button
                                      type="button"
                                      className="primary compact-action"
                                      disabled={completing === task._id}
                                      onClick={() => void onFinishTask(task)}
                                    >
                                      {completing === task._id ? 'Saving…' : 'Complete task'}
                                    </button>
                                  )}
                                  <details className="coordinator-action-menu">
                                    <summary className="coordinator-actions-trigger">
                                      <MoreHorizontal size={15} /> More actions
                                    </summary>
                                    <div className="coordinator-actions-popover">
                                      {task.patient.phone && (
                                        <a
                                          className="secondary compact-action"
                                          href={`tel:${task.patient.phone}`}
                                        >
                                          <Phone size={13} /> Call patient
                                        </a>
                                      )}
                                      <button
                                        type="button"
                                        className="secondary compact-action"
                                        disabled={
                                          messaging === task._id ||
                                          (!task.patient.phone && !task.patient.whatsapp)
                                        }
                                        onClick={() => void onMessageTask(task._id)}
                                      >
                                        {messaging === task._id ? (
                                          <LoaderCircle size={13} className="button-spinner" />
                                        ) : (
                                          <MessageSquareText size={13} />
                                        )}
                                        {messaging === task._id
                                          ? 'Queueing…'
                                          : 'Queue message'}
                                      </button>
                                      {(task.type === 'FOLLOW_UP' || task.type === 'VITALS') && (
                                        <>
                                          <button
                                            type="button"
                                            className="secondary compact-action"
                                            disabled={contacting === task._id}
                                            onClick={() =>
                                              void onContactTask(task._id, 'CONTACTED')
                                            }
                                          >
                                            <Check size={13} /> Mark contacted
                                          </button>
                                          <button
                                            type="button"
                                            className="secondary compact-action danger-action"
                                            disabled={contacting === task._id}
                                            onClick={() =>
                                              void onContactTask(task._id, 'UNANSWERED')
                                            }
                                          >
                                            <UserRoundX size={13} /> Mark unanswered
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </details>
                                </div>
                              )}
                            </div>

                            {requiresCoordinatorClaim && (
                              <div className="coordinator-follow-up-panel">
                                <div className="coordinator-follow-up-panel-head">
                                  <b>Coordinator action guide</b>
                                  <span className="badge info">Operational task</span>
                                </div>
                                <p>
                                  This task is for patient contact and care coordination. Use the
                                  registered contact details, arrange the next operational step,
                                  and report any new or worsening symptoms to the assigned
                                  clinician. Do not interpret medical findings or change treatment.
                                </p>
                                <ol className="coordinator-follow-up-checklist">
                                  <li>
                                    Contact the patient using the available phone or preferred
                                    channel.
                                  </li>
                                  <li>
                                    Confirm whether an appointment or another operational step is
                                    needed.
                                  </li>
                                  <li>
                                    Record the outcome. Refer new or worsening symptoms to the
                                    assigned clinician.
                                  </li>
                                </ol>
                                <div className="worklist-expanded-actions">
                                  <Link
                                    className="coordinator-follow-up-patient-link"
                                    href={`/patients/${task.patient._id}`}
                                  >
                                    Open patient overview <ArrowUpRight size={13} />
                                  </Link>
                                  {claimedByMe && task.patient.phone && (
                                    <a
                                      className="coordinator-follow-up-call-link"
                                      href={`tel:${task.patient.phone}`}
                                    >
                                      <Phone size={14} /> Call {patientName(task)}
                                    </a>
                                  )}
                                </div>
                                <div className="coordinator-follow-up-claim-state">
                                  {!task.assignedCoordinatorUserId && (
                                    <span className="coordinator-follow-up-unclaimed">
                                      Unclaimed · available to the clinic coordinator team
                                    </span>
                                  )}
                                  {claimedByMe && (
                                    <span className="coordinator-follow-up-claimed">
                                      Claimed by you
                                      {task.claimedAt ? ` · ${fmt(task.claimedAt)}` : ''}
                                    </span>
                                  )}
                                  {claimedByOther && (
                                    <span className="coordinator-follow-up-claimed-other">
                                      Claimed by{' '}
                                      {task.assignedCoordinatorName || 'another coordinator'}
                                    </span>
                                  )}
                                </div>
                                {task.coordinatorOutcome && (
                                  <div className="coordinator-follow-up-saved-outcome">
                                    <b>Latest outcome: {label(task.coordinatorOutcome)}</b>
                                    <span>
                                      {task.coordinatorOutcomeAt
                                        ? fmt(task.coordinatorOutcomeAt)
                                        : 'Recorded'}
                                    </span>
                                    {task.coordinatorOutcomeNotes && (
                                      <p>{task.coordinatorOutcomeNotes}</p>
                                    )}
                                  </div>
                                )}
                                {canWorkFollowUp && (
                                  <form
                                    className="coordinator-follow-up-form"
                                    onSubmit={(event) => {
                                      event.preventDefault();
                                      void onSaveFollowUpOutcome(event.currentTarget, task);
                                    }}
                                  >
                                    <label>
                                      <span>Contact outcome</span>
                                      <select
                                        name="outcome"
                                        defaultValue={task.coordinatorOutcome || 'REACHED'}
                                      >
                                        <option value="REACHED">Patient reached</option>
                                        <option value="NO_ANSWER">No answer</option>
                                        <option value="APPOINTMENT_SCHEDULED">
                                          Appointment scheduled
                                        </option>
                                        <option value="PATIENT_DECLINED">
                                          Patient declined follow-up
                                        </option>
                                        <option value="ESCALATED">
                                          Needs clinician follow-up
                                        </option>
                                        <option value="OTHER">Other</option>
                                      </select>
                                    </label>
                                    <label>
                                      <span>
                                        Outcome notes <small>(optional)</small>
                                      </span>
                                      <textarea
                                        name="notes"
                                        rows={2}
                                        maxLength={1000}
                                        defaultValue={task.coordinatorOutcomeNotes || ''}
                                        placeholder="Record the contact result, appointment arrangement or next operational step."
                                      />
                                    </label>
                                    <div className="coordinator-follow-up-form-actions">
                                      <button
                                        className="secondary compact-action"
                                        type="submit"
                                        disabled={followUpOutcomeAction === task._id}
                                      >
                                        {followUpOutcomeAction === task._id
                                          ? 'Saving outcome…'
                                          : task.coordinatorOutcome
                                            ? 'Update outcome'
                                            : 'Save outcome'}
                                      </button>
                                      <button
                                        className="primary compact-action"
                                        type="button"
                                        disabled={
                                          !task.coordinatorOutcome || completing === task._id
                                        }
                                        onClick={() => void onFinishTask(task)}
                                      >
                                        {completing === task._id
                                          ? 'Completing…'
                                          : 'Complete follow-up'}
                                      </button>
                                      <button
                                        className="link-action"
                                        type="button"
                                        disabled={followUpClaimAction === task._id}
                                        onClick={() => void onReleaseFollowUp(task)}
                                      >
                                        Release task
                                      </button>
                                    </div>
                                  </form>
                                )}
                                {canClaimCoordinatorFollowUps &&
                                  !claimedByMe &&
                                  !claimedByOther && (
                                    <button
                                      className="primary compact-action coordinator-follow-up-claim-button"
                                      type="button"
                                      disabled={followUpClaimAction === task._id}
                                      onClick={() => void onClaimFollowUp(task)}
                                    >
                                      {followUpClaimAction === task._id
                                        ? 'Claiming…'
                                        : 'Claim follow-up'}
                                    </button>
                                  )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
