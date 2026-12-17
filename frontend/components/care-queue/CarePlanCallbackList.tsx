'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ShieldAlert,
} from 'lucide-react';
import type { CarePlanCallback } from '@/lib/api';
import { fmt, label } from './types';

type CarePlanCallbackListProps = {
  callbacks: CarePlanCallback[];
  totalAvailable: number;
  reviewAction: string | null;
  onRecordCallback: (form: HTMLFormElement, callback: CarePlanCallback) => Promise<void>;
};

export function CarePlanCallbackList({
  callbacks,
  totalAvailable,
  reviewAction,
  onRecordCallback,
}: CarePlanCallbackListProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  function toggleRow(id: string) {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  }

  return (
    <section className="card glass section page-enter coordinator-queue-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">Clinician approval SLA</div>
          <h2>Care-plan callbacks</h2>
          <span className="muted">
            Call the clinic clinician, record the outcome, and leave a clear next action. Recording a callback never approves a care plan.
          </span>
        </div>
        <span className="badge warn">{callbacks.length}</span>
      </div>

      {callbacks.length === 0 ? (
        <div className="empty-state compact">
          <CheckCircle2 size={18} />
          <b>
            {totalAvailable === 0
              ? 'No open approval callbacks'
              : 'No matching care-plan callbacks'}
          </b>
          <span>
            {totalAvailable === 0
              ? 'Care plans awaiting clinician approval past the 24-hour SLA will appear here.'
              : 'Try clearing your search or switching scope.'}
          </span>
        </div>
      ) : (
        <div className="worklist-rows">
          {callbacks.map((item) => {
            const isExpanded = Boolean(expanded[item._id]);
            const fullName = `${item.patient.name.first} ${item.patient.name.last || ''}`.trim();
            const attempts = item.reviewCallbackAttempts || [];
            const latestAttempt =
              attempts.length > 0 ? attempts[attempts.length - 1] : undefined;

            return (
              <article
                className={`worklist-row-card ${isExpanded ? 'is-expanded' : ''}`}
                key={item._id}
              >
                <div className="worklist-row-main">
                  <div className="coordinator-priority-dot high" aria-hidden="true" />
                  <div className="worklist-row-summary">
                    <div className="worklist-row-title">
                      <Link href={`/patients/${item.patient._id}`} className="worklist-patient-link">
                        <b>{fullName}</b>
                        <ArrowUpRight size={13} />
                      </Link>
                      <span className="worklist-mrn">
                        {item.patient.medicalRecordNumber || 'No MRN'}
                      </span>
                      <span className="worklist-meta-pill">
                        {attempts.length} attempt{attempts.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="worklist-row-subline">
                      <span>Review due: {fmt(item.clinicianReviewDueAt)}</span>
                      <span>·</span>
                      <span>
                        Latest outcome:{' '}
                        {latestAttempt ? label(latestAttempt.outcome) : 'No attempts yet'}
                      </span>
                    </div>
                  </div>

                  <div className="worklist-row-right">
                    <span className="badge danger">{label(item.reviewCallbackStatus)}</span>
                    <button
                      type="button"
                      className="primary compact-action worklist-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={() => toggleRow(item._id)}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {isExpanded ? 'Hide' : 'Record / History'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="worklist-row-expanded worklist-callback-expanded">
                    <div className="worklist-governance-note">
                      <ShieldAlert size={14} />
                      <span>
                        24-hour review SLA expired · Owner: Clinic coordinator · Recording a
                        callback does not approve a care plan.
                      </span>
                    </div>

                    {attempts.length > 0 && (
                      <div className="worklist-callback-history-list">
                        <div className="worklist-expanded-subheading">
                          Callback attempt history ({attempts.length})
                        </div>
                        {attempts.map((attempt, index) => (
                          <div
                            className="care-plan-callback-history"
                            key={`${item._id}-${index}`}
                          >
                            <b>
                              Call {index + 1} · {label(attempt.outcome)}
                            </b>
                            <span>
                              {fmt(attempt.attemptedAt)}
                              {attempt.nextActionDueAt
                                ? ` · Next action due ${fmt(attempt.nextActionDueAt)}`
                                : ''}
                            </span>
                            <p>{attempt.nextAction}</p>
                            {attempt.notes && <small>{attempt.notes}</small>}
                          </div>
                        ))}
                      </div>
                    )}

                    <form
                      className="care-plan-callback-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void onRecordCallback(event.currentTarget, item);
                      }}
                    >
                      <label>
                        <span>Call outcome</span>
                        <select name="outcome" defaultValue="NO_ANSWER">
                          <option value="REACHED">Reached</option>
                          <option value="NO_ANSWER">No answer</option>
                          <option value="LEFT_MESSAGE">Left message</option>
                          <option value="RETRY_SCHEDULED">Retry scheduled</option>
                          <option value="ESCALATED">Escalated</option>
                        </select>
                      </label>
                      <label>
                        <span>Next action</span>
                        <input
                          name="nextAction"
                          required
                          maxLength={500}
                          placeholder="What happens next?"
                        />
                      </label>
                      <label>
                        <span>Next action due</span>
                        <input name="nextActionDueAt" type="date" />
                      </label>
                      <label>
                        <span>
                          Call notes <small>(optional)</small>
                        </span>
                        <input
                          name="notes"
                          maxLength={1000}
                          placeholder="Brief call notes"
                        />
                      </label>
                      <button
                        className="primary compact-action"
                        type="submit"
                        disabled={reviewAction === item._id}
                      >
                        {reviewAction === item._id ? 'Saving…' : 'Save call outcome'}
                      </button>
                    </form>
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
