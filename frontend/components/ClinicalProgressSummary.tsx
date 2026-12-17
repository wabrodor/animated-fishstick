'use client';

import { useMemo, useState, type ReactNode } from 'react';

type BP = { systolic?: number; diastolic?: number; recordedAt?: string };
type ReviewPriority = { category: string; priority: string; title: string; reason: string };
type ClinicalSummary = {
  generatedAt?: string;
  dataWindow?: { from?: string | null; to?: string | null };
  vitals?: {
    bloodPressureReadings?: number;
    latestBloodPressure?: BP | null;
    averageBloodPressure?: BP | null;
    latestWeightKg?: number | null;
    weightChangeKg?: number | null;
  };
  careTasks?: { total?: number; completed?: number; overdue?: number; completionRate?: number };
  tasks?: { total?: number; completed?: number; overdue?: number; completionRate?: number };
  opdVisits?: number;
  opd?: { visitCount?: number; lastVisitAt?: string };
  reviewPriorities?: ReviewPriority[];
  observations?: string[];
  clinicianReviewRequired?: boolean;
  clinicalContext?: {
    laboratory?: {
      totalInterpretations?: number;
      awaitingClinicianReview?: number;
      reviewed?: Array<{ id: string; status: string; summary: string; reviewedAt: string | null }>;
    };
    signals?: { open?: number; actionRequired?: number; items?: Array<{ id: string; kind: string; priority: string; status: string; summary: string; createdAt: string }> };
  };
  ai?: { enabled?: boolean; provider?: string | null; generatedText?: string | null; confidence?: number | null };
};

function Icon({ name }: { name: 'activity' | 'alert' | 'flask' | 'clipboard' | 'chevron' | 'spark' | 'calendar' }) {
  const paths: Record<string, ReactNode> = {
    activity: <><path d="M3 12h4l3-8 4 16 3-8h4" /></>,
    alert: <><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9 2.7 17a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3l-7.6-13.1a2 2 0 0 0-3.4 0Z" /></>,
    flask: <><path d="M9 3h6" /><path d="M10 3v6l-5.5 9.2A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.8L14 9V3" /><path d="M8 15h8" /></>,
    clipboard: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4.5h6M9 10h6M9 14h6" /></>,
    chevron: <path d="m6 9 6 6 6-6" />,
    spark: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function dateLabel(value?: string | null) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
function cleanNarrative(value: string) {
  return value
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
}

function conciseNarrative(value: string, maxSentences = 4) {
  const cleaned = cleanNarrative(value);
  if (!cleaned) return '';
  const sentences = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned];
  return sentences.map(sentence => sentence.trim()).filter(Boolean).slice(0, maxSentences).join(' ');
}
function priorityTone(value?: string) {
  const p = (value || '').toUpperCase();
  return p === 'HIGH' ? 'high' : p === 'MEDIUM' ? 'medium' : 'low';
}

export function ClinicalProgressSummary({ summary, loading = false }: { summary: Record<string, unknown>; loading?: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const data = summary as ClinicalSummary;
  const latest = data.vitals?.latestBloodPressure;
  const average = data.vitals?.averageBloodPressure;
  const tasks = data.careTasks ?? data.tasks;
  const labs = data.clinicalContext?.laboratory;
  const signals = data.clinicalContext?.signals?.items ?? [];
  const priorities = data.reviewPriorities ?? [];
  const narrative = data.ai?.generatedText ? conciseNarrative(data.ai.generatedText, 4) : '';

  // This is a transparent data-availability measure, not a model confidence score.
  const evidence = useMemo(() => {
    const checks = [
      (data.vitals?.bloodPressureReadings ?? 0) > 0,
      Boolean(latest?.recordedAt),
      Boolean(average?.systolic && average?.diastolic),
      (labs?.totalInterpretations ?? 0) > 0,
      (signals.length + priorities.length) > 0,
      Boolean(data.generatedAt),
    ];
    return Math.round((checks.filter(Boolean).length / checks.length) * 100);
  }, [data.generatedAt, data.vitals?.bloodPressureReadings, latest?.recordedAt, average?.systolic, average?.diastolic, labs?.totalInterpretations, signals.length, priorities.length]);

  const hasReviewItems = priorities.length > 0 || signals.length > 0 || (labs?.awaitingClinicianReview ?? 0) > 0;
  const bpValues = [
    { label: 'Systolic', latest: latest?.systolic, average: average?.systolic },
    { label: 'Diastolic', latest: latest?.diastolic, average: average?.diastolic },
  ];

  return (
    <section className={`ci-panel ${expanded ? 'is-open' : 'is-collapsed'}`}>
      <header className="ci-header">
        <div className="ci-heading">
          <span className="ci-brand-icon"><Icon name="spark" /></span>
          <div><div className="ci-eyebrow">APEXCARE · CLINICAL INTELLIGENCE</div><h2>Clinical review</h2><p>Evidence-linked summary for clinician review</p></div>
        </div>
        <div className="ci-header-actions">
          <span className="ci-updated">Updated {dateLabel(data.generatedAt)}</span>
          <button className="ci-collapse-btn" type="button" onClick={() => setExpanded(v => !v)} aria-expanded={expanded} aria-label={expanded ? 'Hide clinical intelligence' : 'Show clinical intelligence'}>
            {expanded ? 'Hide' : 'Show'} <Icon name="chevron" />
          </button>
        </div>
      </header>

      {expanded && loading && <div className="ci-loading-state" role="status" aria-live="polite" aria-busy="true">
        <div className="ci-loading-intro">
          <div className="ci-ai-orb" aria-hidden="true"><span /><i /><b /></div>
          <div className="ci-loading-copy">
            <span className="ci-loading-kicker">APEXCARE INTELLIGENCE</span>
            <strong>Preparing clinical review…</strong>
            <p>Retrieving available clinical records and preparing the clinician summary.</p>
          </div>
        </div>
        <div className="ci-loading-skeleton" aria-hidden="true">
          <div className="ci-skeleton ci-skeleton-title" />
          <div className="ci-skeleton-grid"><div className="ci-skeleton-card"><i /><b /><span /></div><div className="ci-skeleton-card"><i /><b /><span /></div><div className="ci-skeleton-card"><i /><b /><span /></div></div>
          <div className="ci-skeleton-section"><div className="ci-skeleton ci-skeleton-heading" /><div className="ci-skeleton ci-skeleton-chart" /></div>
          <div className="ci-skeleton-section"><div className="ci-skeleton ci-skeleton-heading short" /><div className="ci-skeleton ci-skeleton-row" /><div className="ci-skeleton ci-skeleton-row" /></div>
        </div>
      </div>}

      {expanded && !loading && <div className="ci-content ci-enter">
        <div className="ci-overview-grid">
          <article className="ci-vital-card ci-primary-vital">
            <div className="ci-card-label"><span className="ci-icon-tile"><Icon name="activity" /></span><span>Latest blood pressure</span></div>
            <div className="ci-bp-value">{latest ? <>{latest.systolic ?? '—'}<i>/</i>{latest.diastolic ?? '—'}</> : '—/—'} <small>mmHg</small></div>
            <div className="ci-card-foot">{latest?.recordedAt ? `Recorded ${dateLabel(latest.recordedAt)}` : 'No BP reading available'}</div>
          </article>
          <article className="ci-vital-card">
            <div className="ci-card-label"><span className="ci-icon-tile"><Icon name="clipboard" /></span><span>Recent BP average</span></div>
            <div className="ci-bp-value">{average ? <>{average.systolic ?? '—'}<i>/</i>{average.diastolic ?? '—'}</> : '—/—'} <small>mmHg</small></div>
            <div className="ci-card-foot">Based on the recent available readings · n={data.vitals?.bloodPressureReadings ?? 0} total</div>
          </article>
          <article className="ci-vital-card ci-evidence-card">
            <div className="ci-card-label"><span className="ci-icon-tile"><Icon name="spark" /></span><span>Evidence coverage</span></div>
            <div className="ci-evidence-value">{evidence}<small>%</small></div>
            <div className="ci-meter"><span style={{ width: `${evidence}%` }} /></div>
            <div className="ci-card-foot">Availability of key records, not AI accuracy or diagnostic confidence.</div>
          </article>
        </div>

        <section className="ci-section">
          <div className="ci-section-title"><div><span className="ci-section-icon"><Icon name="activity" /></span><div><h3>Blood pressure comparison</h3><p>Latest reading compared with the recent average</p></div></div><span className="ci-neutral-tag">Measured data</span></div>
          {latest && average ? <div className="ci-chart" role="img" aria-label={`Latest systolic ${latest.systolic}, recent average systolic ${average.systolic}; latest diastolic ${latest.diastolic}, recent average diastolic ${average.diastolic}`}>
            {bpValues.map(item => <div className="ci-chart-row" key={item.label}><div className="ci-chart-label">{item.label}</div><div className="ci-chart-bars"><div className="ci-bar-line"><span className="ci-bar average" style={{ width: `${Math.min(100, Math.max(0, (Number(item.average) / 200) * 100))}%` }} /><b>{item.average}</b><small>Average</small></div><div className="ci-bar-line"><span className="ci-bar latest" style={{ width: `${Math.min(100, Math.max(0, (Number(item.latest) / 200) * 100))}%` }} /><b>{item.latest}</b><small>Latest</small></div></div></div>)}
            <div className="ci-chart-axis"><span>0</span><span>50</span><span>100</span><span>150</span><span>200 mmHg</span></div>
          </div> : <div className="ci-empty-inline">A comparison chart will appear when both a latest reading and recent average are available.</div>}
        </section>

        {hasReviewItems && <section className="ci-section">
          <div className="ci-section-title"><div><span className="ci-section-icon amber"><Icon name="alert" /></span><div><h3>Needs clinician attention</h3><p>Workflow findings only; review priority is not a diagnosis.</p></div></div><span className="ci-count-tag">{priorities.length + signals.length + (labs?.awaitingClinicianReview ?? 0)}</span></div>
          <div className="ci-findings">
            {priorities.slice(0, 3).map((item, index) => <article className="ci-finding" key={`${item.category}-${index}`}><span className={`ci-priority-dot ${priorityTone(item.priority)}`} /><div className="ci-finding-body"><div className="ci-finding-meta"><span>{item.category.replaceAll('_', ' ')}</span><b className={priorityTone(item.priority)}>{item.priority}</b></div><strong>{item.title}</strong><p>{item.reason}</p></div></article>)}
            {signals.slice(0, 3).map(signal => <article className="ci-finding" key={signal.id}><span className={`ci-priority-dot ${priorityTone(signal.priority)}`} /><div className="ci-finding-body"><div className="ci-finding-meta"><span>{signal.kind.replaceAll('_', ' ')}</span><b className={priorityTone(signal.priority)}>{signal.priority}</b></div><strong>{signal.status.replaceAll('_', ' ')}</strong><p>{signal.summary}</p><small>Created {dateLabel(signal.createdAt)}</small></div></article>)}
            {(labs?.awaitingClinicianReview ?? 0) > 0 && <article className="ci-finding"><span className="ci-priority-dot medium" /><div className="ci-finding-body"><div className="ci-finding-meta"><span>Laboratory workflow</span><b className="medium">PENDING</b></div><strong>{labs?.awaitingClinicianReview} interpretation(s) awaiting clinician review</strong><p>Review the original result and interpretation before relying on it for clinical decisions.</p></div></article>}
          </div>
        </section>}

        {labs?.reviewed?.length ? <section className="ci-section">
          <div className="ci-section-title"><div><span className="ci-section-icon"><Icon name="flask" /></span><div><h3>Reviewed laboratory context</h3><p>Only interpretations marked as reviewed are shown here.</p></div></div><span className="ci-neutral-tag">{labs.reviewed.length} reviewed</span></div>
          <div className="ci-lab-list">{labs.reviewed.slice(0, 3).map(lab => <article className="ci-lab-item" key={lab.id}><div><b>{lab.status.replaceAll('_', ' ')}</b><small>{dateLabel(lab.reviewedAt)}</small></div><p>{lab.summary}</p></article>)}</div>
        </section> : null}

        {narrative && <section className="ci-section ci-ai-note">
          <div className="ci-section-title"><div><span className="ci-section-icon violet"><Icon name="spark" /></span><div><h3>AI Clinical Summary</h3><p>A concise synthesis of the patient's available clinical records</p></div></div><span className="ci-neutral-tag">Decision support</span></div>
          <div className="ci-summary-block">
            <div className="ci-summary-block-heading"><Icon name="clipboard" /><strong>Current clinical picture</strong></div>
            <p className="ci-narrative">{narrative}</p>
          </div>
          <div className="ci-summary-guidance">
            <div className="ci-summary-block-heading"><Icon name="alert" /><strong>Suggested clinician review</strong></div>
            {priorities.length ? <ul>{priorities.slice(0, 3).map((item, index) => <li key={`${item.category}-summary-${index}`}>{item.title}</li>)}</ul> : <p>No additional review suggestions were generated. Review the source records and active clinical signals.</p>}
          </div>
          <p className="ci-summary-disclaimer">AI-generated from available records. Verify the underlying measurements, dates and clinical context before making decisions.</p>
        </section>}

        <div className="ci-footer"><span>AI confidence score: <b>Not clinically calibrated</b></span><span>Evidence completeness is not a substitute for clinician judgement.</span></div>
      </div>}
    </section>
  );
}
