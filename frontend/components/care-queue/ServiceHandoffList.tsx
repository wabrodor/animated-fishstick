'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Stethoscope,
  Utensils,
} from 'lucide-react';
import type { ServiceCase } from '@/types/api';
import { fmt, label } from './types';

type ServiceFilter = 'ALL' | 'UNASSIGNED' | 'ASSIGNED' | 'SCHEDULED' | 'COMPLETED';

type ServiceHandoffListProps = {
  cases: ServiceCase[];
  totalAvailable: number;
};

export function ServiceHandoffList({
  cases,
  totalAvailable,
}: ServiceHandoffListProps) {
  const [subFilter, setSubFilter] = useState<ServiceFilter>('ALL');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const counts = useMemo(() => {
    return {
      all: cases.length,
      unassigned: cases.filter((item) => !item.assignedApexcareUserId).length,
      assigned: cases.filter((item) => Boolean(item.assignedApexcareUserId)).length,
      scheduled: cases.filter((item) => item.status === 'SCHEDULED').length,
      completed: cases.filter((item) => item.status === 'COMPLETED').length,
    };
  }, [cases]);

  const filtered = useMemo(() => {
    return cases.filter((item) => {
      if (subFilter === 'UNASSIGNED') return !item.assignedApexcareUserId;
      if (subFilter === 'ASSIGNED') return Boolean(item.assignedApexcareUserId);
      if (subFilter === 'SCHEDULED') return item.status === 'SCHEDULED';
      if (subFilter === 'COMPLETED') return item.status === 'COMPLETED';
      return true;
    });
  }, [cases, subFilter]);

  function toggleRow(id: string) {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  }

  return (
    <section className="card glass section page-enter coordinator-queue-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">ApexCare handoff</div>
          <h2>Service requests</h2>
          <span className="muted">
            Track request type, status and ApexCare assignment. Assignment and status changes use the ApexCare service workflow.
          </span>
        </div>
        <span className="badge blue">{cases.length}</span>
      </div>

      <div className="worklist-subfilter-row" role="group" aria-label="Filter service requests">
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'ALL' ? 'active' : ''}`}
          onClick={() => setSubFilter('ALL')}
        >
          All <span>{counts.all}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'UNASSIGNED' ? 'active' : ''}`}
          onClick={() => setSubFilter('UNASSIGNED')}
        >
          Unassigned <span>{counts.unassigned}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'ASSIGNED' ? 'active' : ''}`}
          onClick={() => setSubFilter('ASSIGNED')}
        >
          Assigned <span>{counts.assigned}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'SCHEDULED' ? 'active' : ''}`}
          onClick={() => setSubFilter('SCHEDULED')}
        >
          Scheduled <span>{counts.scheduled}</span>
        </button>
        <button
          type="button"
          className={`worklist-subfilter ${subFilter === 'COMPLETED' ? 'active' : ''}`}
          onClick={() => setSubFilter('COMPLETED')}
        >
          Completed <span>{counts.completed}</span>
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state compact">
          <CheckCircle2 size={18} />
          <b>
            {totalAvailable === 0
              ? 'No service requests open.'
              : 'No matching service requests'}
          </b>
          <span>
            {totalAvailable === 0
              ? 'Dietitian and specialist handoffs will appear here when requested.'
              : 'Try another filter or clear your search.'}
          </span>
        </div>
      ) : (
        <div className="worklist-rows">
          {filtered.map((item) => {
            const isExpanded = Boolean(expanded[item._id]);
            const isAssigned = Boolean(item.assignedApexcareUserId);
            const statusTone =
              item.status === 'SCHEDULED' || item.status === 'COMPLETED'
                ? 'success'
                : item.status === 'CANCELLED'
                  ? 'danger'
                  : 'warn';

            return (
              <article
                className={`worklist-row-card ${isExpanded ? 'is-expanded' : ''}`}
                key={item._id}
              >
                <div className="worklist-row-main">
                  <div
                    className={`coordinator-priority-dot ${
                      item.status === 'COMPLETED' ? 'low' : 'medium'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="worklist-row-summary">
                    <div className="worklist-row-title">
                      <span className="worklist-service-type">
                        {item.service === 'DIETITIAN' ? (
                          <>
                            <Utensils size={14} /> Dietitian service
                          </>
                        ) : (
                          <>
                            <Stethoscope size={14} /> Specialist service
                          </>
                        )}
                      </span>
                      <span className="worklist-mrn">
                        Patient {item.patientId.slice(-6)}
                      </span>
                      <span className="worklist-meta-text">
                        Requested {fmt(item.createdAt)}
                      </span>
                    </div>
                    <div className="worklist-row-subline">
                      <span>{isAssigned ? 'Assigned to ApexCare' : 'Unassigned'}</span>
                      <span>·</span>
                      <span>Status: {label(item.status)}</span>
                    </div>
                  </div>

                  <div className="worklist-row-right">
                    <span className={`badge ${statusTone}`}>{label(item.status)}</span>
                    <button
                      type="button"
                      className="secondary compact-action worklist-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={() => toggleRow(item._id)}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {isExpanded ? 'Hide' : 'Details'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="worklist-row-expanded">
                    <div className="worklist-detail-grid">
                      <div className="worklist-detail-wide">
                        <small>Request reason</small>
                        <span>{item.reason || 'No service reason recorded.'}</span>
                      </div>
                      <div>
                        <small>Requesting user</small>
                        <span>{item.requestedByUserId.slice(-6)}</span>
                      </div>
                      <div>
                        <small>Assigned ApexCare user</small>
                        <span>
                          {item.assignedApexcareUserId
                            ? item.assignedApexcareUserId.slice(-6)
                            : 'Not assigned'}
                        </span>
                      </div>
                      <div>
                        <small>Created</small>
                        <span>{fmt(item.createdAt)}</span>
                      </div>
                    </div>
                    <div className="worklist-expanded-actions">
                      <Link
                        className="secondary compact-action"
                        href={`/patients/${item.patientId}`}
                      >
                        View patient <ArrowUpRight size={13} />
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
