'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import type { CoordinatorEscalation } from '@/types/api';
import { fmt, label } from './types';

type EscalationInboxProps = {
  escalations: CoordinatorEscalation[];
  totalAvailable: number;
  resolving: string | null;
  onResolveEscalation: (item: CoordinatorEscalation) => Promise<void>;
};

export function EscalationInbox({
  escalations,
  totalAvailable,
  resolving,
  onResolveEscalation,
}: EscalationInboxProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const sortedEscalations = useMemo(() => {
    return [...escalations].sort((a, b) => {
      const aResolved = a.status === 'RESOLVED' ? 1 : 0;
      const bResolved = b.status === 'RESOLVED' ? 1 : 0;
      if (aResolved !== bResolved) return aResolved - bResolved;

      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : Number.MAX_SAFE_INTEGER;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    });
  }, [escalations]);

  function toggleRow(id: string) {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  }

  return (
    <section className="card glass section page-enter coordinator-queue-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">Exception handling</div>
          <h2>Open escalations</h2>
          <span className="muted">
            Sorted by unresolved status and age. Resolve only after coordinator follow-up has actually occurred.
          </span>
        </div>
        <span className="badge danger">{escalations.length}</span>
      </div>

      {sortedEscalations.length === 0 ? (
        <div className="empty-state compact">
          <CheckCircle2 size={18} />
          <b>
            {totalAvailable === 0
              ? 'No open escalations'
              : 'No matching escalations'}
          </b>
          <span>
            {totalAvailable === 0
              ? 'System-generated escalations requiring coordinator follow-up will appear here.'
              : 'Try clearing your search or switching scope.'}
          </span>
        </div>
      ) : (
        <div className="worklist-rows">
          {sortedEscalations.map((item) => {
            const isExpanded = Boolean(expanded[item._id]);
            const patientTag = item.patientId ? `Patient ${item.patientId.slice(-6)}` : 'Not linked';
            const reasonSummary = item.reason || 'System-generated follow-up required.';

            return (
              <article
                className={`worklist-row-card ${isExpanded ? 'is-expanded' : ''}`}
                key={item._id}
              >
                <div className="worklist-row-main">
                  <div className="coordinator-priority-dot high" aria-hidden="true" />
                  <div className="worklist-row-summary">
                    <div className="worklist-row-title">
                      <b>{label(item.escalationType || 'Patient follow-up')}</b>
                      <span className="worklist-mrn">{patientTag}</span>
                      <span className="worklist-meta-text">Created {fmt(item.createdAt)}</span>
                    </div>
                    <div className="worklist-row-subline worklist-truncate">
                      <span>{reasonSummary}</span>
                    </div>
                  </div>

                  <div className="worklist-row-right">
                    <span className="badge danger">{label(item.status || 'OPEN')}</span>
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
                        <small>Escalation reason</small>
                        <span>{reasonSummary}</span>
                      </div>
                      <div>
                        <small>Created</small>
                        <span>{fmt(item.createdAt)}</span>
                      </div>
                      <div>
                        <small>Previous outcome</small>
                        <span>{label(item.outcome || 'Not recorded')}</span>
                      </div>
                    </div>
                    <div className="worklist-expanded-actions">
                      {item.patientId && (
                        <Link
                          className="secondary compact-action"
                          href={`/patients/${item.patientId}`}
                        >
                          View patient <ArrowUpRight size={13} />
                        </Link>
                      )}
                      <button
                        type="button"
                        className="primary compact-action"
                        disabled={resolving === item._id}
                        onClick={() => void onResolveEscalation(item)}
                      >
                        {resolving === item._id ? 'Saving…' : 'Resolve follow-up'}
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
