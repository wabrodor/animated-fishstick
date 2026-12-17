'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  UserPlus,
} from 'lucide-react';
import type { ApexCareReferral, NewDiagnosisQueueItem } from '@/types/api';
import { fmt, label } from './types';

type EnrollmentFilter = 'ALL' | 'NEEDS_ATTENTION' | 'AWAITING_STAFF' | 'ESCALATED';

type EnrollmentWorklistProps = {
  items: NewDiagnosisQueueItem[];
  referralByPatient: Map<string, ApexCareReferral>;
  totalAvailable: number;
};

type EnrichedEnrollment = {
  item: NewDiagnosisQueueItem;
  referral?: ApexCareReferral;
  dueAt?: string;
  escalatedAt?: string | null;
  slaOverdue: boolean;
  escalated: boolean;
  needsAttention: boolean;
  referralStatus: string;
};

export function EnrollmentWorklist({
  items,
  referralByPatient,
  totalAvailable,
}: EnrollmentWorklistProps) {
  const [subFilter, setSubFilter] = useState<EnrollmentFilter>('ALL');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const enriched = useMemo<EnrichedEnrollment[]>(() => {
    const nowMs = Date.now();
    return items.map((item) => {
      const referral = referralByPatient.get(item.patientId);
      const dueAt = referral?.staffEscalationDueAt || item.staffEscalationDueAt;
      const escalatedAt = referral?.staffEscalatedAt || item.staffEscalatedAt;
      const slaOverdue = Boolean(dueAt && new Date(dueAt).getTime() < nowMs);
      const escalated = Boolean(escalatedAt);
      return {
        item,
        referral,
        dueAt,
        escalatedAt,
        slaOverdue,
        escalated,
        needsAttention: slaOverdue || escalated,
        referralStatus: referral?.status || 'PENDING_STAFF',
      };
    });
  }, [items, referralByPatient]);

  const counts = useMemo(() => {
    let awaitingStaff = 0;
    let slaOverdue = 0;
    let escalated = 0;
    for (const entry of enriched) {
      if (entry.escalated) escalated += 1;
      if (entry.slaOverdue) slaOverdue += 1;
      if (!entry.escalated && !entry.slaOverdue) awaitingStaff += 1;
    }
    return {
      all: enriched.length,
      needsAttention: enriched.filter((entry) => entry.needsAttention).length,
      awaitingStaff,
      slaOverdue,
      escalated,
    };
  }, [enriched]);

  const filtered = useMemo(() => {
    return enriched.filter((entry) => {
      if (subFilter === 'NEEDS_ATTENTION') return entry.needsAttention;
      if (subFilter === 'AWAITING_STAFF') return !entry.needsAttention;
      if (subFilter === 'ESCALATED') return entry.escalated;
      return true;
    });
  }, [enriched, subFilter]);

  function toggleRow(key: string) {
    setExpanded((current) => ({ ...current, [key]: !current[key] }));
  }

  return (
    <section className="card glass section page-enter coordinator-queue-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">New diagnosis → coordinator enrollment</div>
          <h2>Enrollment handoffs</h2>
          <span className="muted">
            Compact onboarding queue. Referral SLA and escalation timestamps come from the referral endpoint.
          </span>
        </div>
        <div className="worklist-inline-counters" aria-label="Enrollment summary">
          <span className="worklist-counter-pill neutral">
            Awaiting staff <b>{counts.awaitingStaff}</b>
          </span>
          <span className={`worklist-counter-pill ${counts.slaOverdue > 0 ? 'amber' : 'neutral'}`}>
            SLA overdue <b>{counts.slaOverdue}</b>
          </span>
          <span className={`worklist-counter-pill ${counts.escalated > 0 ? 'danger' : 'neutral'}`}>
            Escalated <b>{counts.escalated}</b>
          </span>
        </div>
      </div>

      <div className="worklist-subfilter-row" role="group" aria-label="Filter enrollment handoffs">
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'ALL' ? 'active' : ''}`}
          onClick={() => setSubFilter('ALL')}
        >
          All <span>{counts.all}</span>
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
          className={`worklist-subfilter ${subFilter === 'AWAITING_STAFF' ? 'active' : ''}`}
          onClick={() => setSubFilter('AWAITING_STAFF')}
        >
          Awaiting staff <span>{counts.awaitingStaff}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'ESCALATED' ? 'active' : ''}`}
          onClick={() => setSubFilter('ESCALATED')}
        >
          Escalated <span>{counts.escalated}</span>
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state compact">
          <CheckCircle2 size={18} />
          <b>
            {totalAvailable === 0
              ? 'No patients require enrollment follow-up.'
              : 'No matching enrollment handoffs'}
          </b>
          <span>
            {totalAvailable === 0
              ? 'New diagnosis referrals awaiting coordinator onboarding will appear here.'
              : 'Try another filter or clear your search.'}
          </span>
        </div>
      ) : (
        <div className="worklist-rows">
          {filtered.map((entry) => {
            const { item, referral, dueAt, escalatedAt, slaOverdue, escalated, referralStatus } = entry;
            const rowKey = item.referralId || item.patientId;
            const isExpanded = Boolean(expanded[rowKey]);
            const slaLabel = escalated
              ? 'Escalated'
              : slaOverdue
                ? 'SLA overdue'
                : 'Awaiting staff';

            return (
              <article
                className={`worklist-row-card ${isExpanded ? 'is-expanded' : ''}`}
                key={rowKey}
              >
                <div className="worklist-row-main">
                  <div
                    className={`coordinator-priority-dot ${
                      escalated || slaOverdue ? 'high' : 'medium'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="worklist-row-summary">
                    <div className="worklist-row-title">
                      <Link href={`/patients/${item.patientId}`} className="worklist-patient-link">
                        <b>{item.patientName}</b>
                        <ArrowUpRight size={13} />
                      </Link>
                      <span className="worklist-mrn">{item.medicalRecordNumber || 'No MRN'}</span>
                      {item.condition && (
                        <span className="worklist-meta-pill">{label(item.condition)}</span>
                      )}
                      {item.assignedClinicianName && (
                        <span className="worklist-meta-text">
                          Clinician: {item.assignedClinicianName}
                        </span>
                      )}
                    </div>
                    <div className="worklist-row-subline">
                      <span>Enrollment: {label(item.enrollmentStatus)}</span>
                      <span>·</span>
                      <span>Referral: {label(referralStatus)}</span>
                    </div>
                  </div>

                  <div className="worklist-row-right">
                    <span
                      className={`badge ${
                        escalated || slaOverdue ? 'danger' : 'warn'
                      }`}
                    >
                      {slaLabel}
                    </span>
                    <Link
                      className="primary compact-action"
                      href={`/patients/${item.patientId}`}
                    >
                      <UserPlus size={13} />
                      Open patient
                    </Link>
                    <button
                      type="button"
                      className="secondary compact-action worklist-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={() => toggleRow(rowKey)}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {isExpanded ? 'Hide' : 'Details'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="worklist-row-expanded">
                    <div className="worklist-detail-grid">
                      <div>
                        <small>Diagnosed</small>
                        <span>{fmt(item.diagnosedAt)}</span>
                      </div>
                      <div>
                        <small>Referred</small>
                        <span>{fmt(referral?.referredAt || item.referredAt)}</span>
                      </div>
                      <div>
                        <small>Staff escalation due</small>
                        <span>{fmt(dueAt)}</span>
                      </div>
                      {escalatedAt && (
                        <div>
                          <small>Escalated at</small>
                          <span>{fmt(escalatedAt)}</span>
                        </div>
                      )}
                      <div>
                        <small>Assigned clinician</small>
                        <span>{item.assignedClinicianName || 'Not recorded'}</span>
                      </div>
                      <div>
                        <small>Referral status</small>
                        <span>{label(referralStatus)}</span>
                      </div>
                    </div>
                    <div className="worklist-expanded-actions">
                      <Link className="primary compact-action" href={`/patients/${item.patientId}`}>
                        Open patient workspace <ArrowUpRight size={13} />
                      </Link>
                      <Link className="secondary compact-action" href="/enrollment">
                        Enrollment queue <ArrowUpRight size={13} />
                      </Link>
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
