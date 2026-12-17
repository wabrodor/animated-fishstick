'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  MessageSquareText,
  Phone,
  UserRoundX,
} from 'lucide-react';
import type { CoordinatorReview } from '@/types/api';
import { fmt, getReviewStageInfo, label, type ReviewStage } from './types';

type ReviewStageFilter = 'ALL' | ReviewStage;

type PatientReviewWorklistProps = {
  reviews: CoordinatorReview[];
  totalAvailable: number;
  reviewAction: string | null;
  onContactReview: (reviewId: string, outcome: 'CONTACTED' | 'UNANSWERED') => Promise<void>;
};

export function PatientReviewWorklist({
  reviews,
  totalAvailable,
  reviewAction,
  onContactReview,
}: PatientReviewWorklistProps) {
  const [stageFilter, setStageFilter] = useState<ReviewStageFilter>('ALL');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const staged = useMemo(() => {
    return reviews.map((review) => ({
      review,
      stageInfo: getReviewStageInfo(review),
    }));
  }, [reviews]);

  const counts = useMemo(() => {
    const map: Record<ReviewStageFilter, number> = {
      ALL: staged.length,
      CONTACT_PENDING: 0,
      APPOINTMENT_PENDING: 0,
      INTAKE_PENDING: 0,
      CLINICIAN_HANDOFF: 0,
    };
    for (const item of staged) {
      map[item.stageInfo.stage] += 1;
    }
    return map;
  }, [staged]);

  const filtered = useMemo(() => {
    if (stageFilter === 'ALL') return staged;
    return staged.filter((item) => item.stageInfo.stage === stageFilter);
  }, [staged, stageFilter]);

  function toggleRow(id: string) {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  }

  return (
    <section className="card glass section page-enter coordinator-queue-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">Patient review pipeline</div>
          <h2>Patient reviews</h2>
          <span className="muted">
            Contact patient → Appointment → Coordinator intake → Clinician encounter. Completing a contact does not close the review.
          </span>
        </div>
        <span className="badge blue">{reviews.length}</span>
      </div>

      <div className="worklist-subfilter-row" role="group" aria-label="Filter patient reviews by stage">
        <button
          type="button"
          className={`worklist-subfilter ${stageFilter === 'ALL' ? 'active' : ''}`}
          onClick={() => setStageFilter('ALL')}
        >
          All <span>{counts.ALL}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${stageFilter === 'CONTACT_PENDING' ? 'active' : ''}`}
          onClick={() => setStageFilter('CONTACT_PENDING')}
        >
          Contact pending <span>{counts.CONTACT_PENDING}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${stageFilter === 'APPOINTMENT_PENDING' ? 'active' : ''}`}
          onClick={() => setStageFilter('APPOINTMENT_PENDING')}
        >
          Appointment pending <span>{counts.APPOINTMENT_PENDING}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${stageFilter === 'INTAKE_PENDING' ? 'active' : ''}`}
          onClick={() => setStageFilter('INTAKE_PENDING')}
        >
          Intake pending <span>{counts.INTAKE_PENDING}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${stageFilter === 'CLINICIAN_HANDOFF' ? 'active' : ''}`}
          onClick={() => setStageFilter('CLINICIAN_HANDOFF')}
        >
          Clinician handoff <span>{counts.CLINICIAN_HANDOFF}</span>
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state compact">
          <CheckCircle2 size={18} />
          <b>
            {totalAvailable === 0
              ? 'No patient reviews currently pending.'
              : 'No matching patient reviews'}
          </b>
          <span>Review completion remains in the dedicated review workflow.</span>
        </div>
      ) : (
        <div className="worklist-rows">
          {filtered.map(({ review, stageInfo }) => {
            const isExpanded = Boolean(expanded[review._id]);
            const waitWhatsApp =
              review.contactStatus === 'MESSAGE_QUEUED' && !review.whatsappCallRequired;
            const dueText = review.daysOverdue
              ? `${review.daysOverdue} day${review.daysOverdue === 1 ? '' : 's'} overdue`
              : `Due ${fmt(review.dueAt)}`;

            return (
              <article
                className={`worklist-row-card ${isExpanded ? 'is-expanded' : ''}`}
                key={review._id}
              >
                <div className="worklist-row-main">
                  <div
                    className={`coordinator-priority-dot ${review.priority.toLowerCase()}`}
                    aria-hidden="true"
                  />
                  <div className="worklist-row-summary">
                    <div className="worklist-row-title">
                      <Link href={`/patients/${review.patient._id}`} className="worklist-patient-link">
                        <b>{review.patient.name}</b>
                        <ArrowUpRight size={13} />
                      </Link>
                      <span className="worklist-mrn">
                        {review.patient.medicalRecordNumber || 'No MRN'}
                      </span>
                      <span className="worklist-meta-pill">
                        Day {review.milestone.day} review
                      </span>
                      {review.patient.condition && (
                        <span className="worklist-meta-text">{label(review.patient.condition)}</span>
                      )}
                    </div>
                    <div className="worklist-row-subline">
                      <span className={review.daysOverdue ? 'worklist-text-danger' : ''}>
                        {dueText}
                      </span>
                      <span>·</span>
                      <span>Stage: {stageInfo.stageLabel}</span>
                      <span>·</span>
                      <span>Next: {stageInfo.nextActionLabel}</span>
                    </div>
                  </div>

                  <div className="worklist-row-right">
                    <span
                      className={`badge ${
                        review.contactStatus === 'UNANSWERED'
                          ? 'danger'
                          : review.contactStatus === 'CONTACTED'
                            ? 'success'
                            : 'warn'
                      }`}
                    >
                      {label(review.contactStatus)}
                    </span>
                    <Link
                      className="primary compact-action"
                      href={`/reviews?reviewId=${encodeURIComponent(review._id)}`}
                    >
                      {stageInfo.stage === 'CLINICIAN_HANDOFF'
                        ? stageInfo.nextActionLabel
                        : review.coordinatorIntakeAt
                          ? 'Continue patient review'
                          : 'Open review'}
                      <ArrowUpRight size={13} />
                    </Link>
                    <button
                      type="button"
                      className="secondary compact-action worklist-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={() => toggleRow(review._id)}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {isExpanded ? 'Hide' : 'Actions'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="worklist-row-expanded">
                    <div className="worklist-detail-grid">
                      <div>
                        <small>Review status</small>
                        <span>{label(review.status)}</span>
                      </div>
                      <div>
                        <small>Milestone status</small>
                        <span>{label(review.milestone.status)}</span>
                      </div>
                      <div>
                        <small>Contact status</small>
                        <span>{label(review.contactStatus)}</span>
                      </div>
                      <div>
                        <small>Last contacted</small>
                        <span>{fmt(review.lastContactedAt)}</span>
                      </div>
                      {review.appointmentStartsAt && (
                        <div>
                          <small>Appointment</small>
                          <span>{fmt(review.appointmentStartsAt)}</span>
                        </div>
                      )}
                      {review.contactNotes && (
                        <div className="worklist-detail-wide">
                          <small>Contact note</small>
                          <span>{review.contactNotes}</span>
                        </div>
                      )}
                    </div>

                    <div className="worklist-expanded-actions">
                      {review.patient.phone && (
                        <a
                          className="secondary compact-action"
                          href={`tel:${review.patient.phone}`}
                        >
                          <Phone size={13} /> Call patient
                        </a>
                      )}
                      <Link
                        className="secondary compact-action"
                        href={`/patients/${review.patient._id}?section=appointments&reviewId=${encodeURIComponent(review._id)}`}
                      >
                        <MessageSquareText size={13} /> Message &amp; schedule
                      </Link>
                      <button
                        type="button"
                        className="secondary compact-action"
                        disabled={reviewAction === review._id || waitWhatsApp}
                        onClick={() => void onContactReview(review._id, 'CONTACTED')}
                      >
                        <Check size={13} />{' '}
                        {waitWhatsApp ? 'Wait before call' : 'Record call answered'}
                      </button>
                      <button
                        type="button"
                        className="secondary compact-action danger-action"
                        disabled={reviewAction === review._id || waitWhatsApp}
                        onClick={() => void onContactReview(review._id, 'UNANSWERED')}
                      >
                        <UserRoundX size={13} /> Record unanswered call
                      </button>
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
