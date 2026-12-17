'use client';

import {
  AlertTriangle,
  CalendarClock,
  UserPlus,
  Users,
} from 'lucide-react';

type WorkloadOverviewProps = {
  actNowCount: number;
  dueTodayCount: number;
  activePatientsCount: number;
  pendingHandoffsCount: number;
  onSelectScope: (scope: 'ACT_NOW' | 'DUE_TODAY' | 'ALL') => void;
  onSelectHandoffs: () => void;
};

export function WorkloadOverview({
  actNowCount,
  dueTodayCount,
  activePatientsCount,
  pendingHandoffsCount,
  onSelectScope,
  onSelectHandoffs,
}: WorkloadOverviewProps) {
  return (
    <section
      className="worklist-overview-grid section page-enter"
      aria-label="Coordinator workload overview"
    >
      <button
        type="button"
        className={`card glass worklist-overview-card ${actNowCount > 0 ? 'tone-danger' : 'tone-neutral'}`}
        onClick={() => onSelectScope('ACT_NOW')}
      >
        <div className="worklist-overview-head">
          <span className="worklist-overview-icon danger">
            <AlertTriangle size={16} />
          </span>
          <small>Act now</small>
        </div>
        <strong>{actNowCount}</strong>
        <span className="muted">Urgent tasks, escalations &amp; overdue SLAs</span>
      </button>

      <button
        type="button"
        className={`card glass worklist-overview-card ${dueTodayCount > 0 ? 'tone-amber' : 'tone-neutral'}`}
        onClick={() => onSelectScope('DUE_TODAY')}
      >
        <div className="worklist-overview-head">
          <span className="worklist-overview-icon amber">
            <CalendarClock size={16} />
          </span>
          <small>Due today</small>
        </div>
        <strong>{dueTodayCount}</strong>
        <span className="muted">Tasks, reviews &amp; callbacks scheduled today</span>
      </button>

      <button
        type="button"
        className="card glass worklist-overview-card tone-teal"
        onClick={() => onSelectScope('ALL')}
      >
        <div className="worklist-overview-head">
          <span className="worklist-overview-icon teal">
            <Users size={16} />
          </span>
          <small>Active patients</small>
        </div>
        <strong>{activePatientsCount}</strong>
        <span className="muted">Unique patients with open coordinator work</span>
      </button>

      <button
        type="button"
        className={`card glass worklist-overview-card ${pendingHandoffsCount > 0 ? 'tone-teal' : 'tone-neutral'}`}
        onClick={onSelectHandoffs}
      >
        <div className="worklist-overview-head">
          <span className="worklist-overview-icon teal">
            <UserPlus size={16} />
          </span>
          <small>Pending handoffs</small>
        </div>
        <strong>{pendingHandoffsCount}</strong>
        <span className="muted">Enrollment handoffs &amp; service requests</span>
      </button>
    </section>
  );
}
