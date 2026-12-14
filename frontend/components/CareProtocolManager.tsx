'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Activity, Check, Plus, RefreshCw } from 'lucide-react';
import { request } from '@/lib/api';

type Milestone = { key: string; label: string; offsetDays: number; sequence: number; reviewRequired?: boolean };
type Protocol = { _id: string; protocolKey: string; version: string; condition: string; jurisdiction: string; durationDays: number; status: 'ACTIVE'|'INACTIVE'; sourceDocument?: string; clinicalGuidance: string; milestones: Milestone[] };

const defaultMilestones: Milestone[] = [
  { key: 'DAY_0_BASELINE', label: 'Day 0 baseline', offsetDays: 0, sequence: 1, reviewRequired: true },
  { key: 'DAY_3_LAB_MILESTONE', label: 'Day 3 laboratory milestone', offsetDays: 3, sequence: 1, reviewRequired: true },
  { key: 'DAY_7_EARLY_REVIEW', label: 'Day 7 early execution review', offsetDays: 7, sequence: 1, reviewRequired: true },
  { key: 'DAY_14_RESPONSE_REVIEW', label: 'Day 14 response review', offsetDays: 14, sequence: 1, reviewRequired: true },
  { key: 'DAY_30_MAJOR_CHECKPOINT', label: 'Day 30 major checkpoint', offsetDays: 30, sequence: 1, reviewRequired: true },
  { key: 'DAY_60_OPTIMIZATION', label: 'Day 60 optimization review', offsetDays: 60, sequence: 1, reviewRequired: true },
  { key: 'DAY_90_OUTCOME', label: 'Day 90 outcome', offsetDays: 90, sequence: 1, reviewRequired: true },
];

const initialGuidance = `Adult hypertension care-plan support. Office categories: optimal <120/<80; normal <130/<85; high-normal SBP 130–139 or DBP 85–89; mild hypertension SBP 140–160 or DBP 90–100; moderate SBP 160–180 or DBP 100–110; severe SBP ≥180 or DBP ≥110. When systolic and diastolic categories differ, use the higher category. Do not diagnose from a single reading. Consider cardiovascular risk, CVD, CKD, diabetes, organ damage, age, frailty, orthostatic hypotension, comorbidities and concurrent treatments. Lifestyle support may include DASH-style nutrition, sodium <2.4 g/day (<6 g salt/day), suitable aerobic activity, tobacco cessation, alcohol avoidance/moderation, 7–8 hours sleep and long-term adherence. Routine evaluation may include urinalysis, hemoglobin, fasting glucose, creatinine, potassium, total cholesterol and ECG; consider other tests when indicated. Clinician makes diagnoses, medication decisions and individual targets. Avoid BP targets below 120/70; individualize targets. Exclude BP measurement technique instructions. Use milestones as default timing; tailor goals/tasks to documented patient context and explain deviations for clinician review.`;

export default function CareProtocolManager({ busy, onBusyChange, onMessage }: { busy: boolean; onBusyChange: (busy: boolean) => void; onMessage: (message: string, isError?: boolean) => void }) {
  const [protocols, setProtocols] = useState<Protocol[]>([]);
  const [version, setVersion] = useState('1.1');
  const [source, setSource] = useState('https://japi.org/article/japi-74-5-s1-8');
  const [guidance, setGuidance] = useState(initialGuidance);
  const [milestonesText, setMilestonesText] = useState(JSON.stringify(defaultMilestones, null, 2));
  const [showForm, setShowForm] = useState(false);
  const [showGuidanceId, setShowGuidanceId] = useState('');
  const load = useCallback(async () => {
    const result = await request<Protocol[]>('/platform/care-protocols');
    setProtocols(result);
    const hypertensionVersions = result.filter((item) => item.condition === 'HYPERTENSION' && item.jurisdiction === 'IN');
    const active = hypertensionVersions.find((item) => item.status === 'ACTIVE');
    if (active) {
      setGuidance(active.clinicalGuidance || initialGuidance);
      setSource(active.sourceDocument || '');
    }
    const latest = hypertensionVersions.slice().sort((a, b) => compareVersions(b.version, a.version))[0];
    setVersion(nextVersion(latest?.version ?? '1.0'));
    if (active) setMilestonesText(JSON.stringify(active.milestones, null, 2));
  }, []);
  useEffect(() => { void load().catch((error) => onMessage(error instanceof Error ? error.message : 'Unable to load care protocols.', true)); }, [load, onMessage]);

  async function createVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let milestones: Milestone[];
    try { milestones = JSON.parse(milestonesText); if (!Array.isArray(milestones)) throw new Error(); }
    catch { onMessage('Milestones must be a valid JSON array.', true); return; }
    onBusyChange(true);
    try {
      await request('/platform/care-protocols', { method: 'POST', body: JSON.stringify({ protocolKey: 'HYPERTENSION', version, condition: 'HYPERTENSION', jurisdiction: 'IN', durationDays: 90, sourceDocument: source, clinicalGuidance: guidance, milestones }) });
      onMessage(`Hypertension protocol ${version} created as inactive. Review it below, then activate it when ready.`);
      setShowForm(false);
      await load();
    } catch (error) { onMessage(error instanceof Error ? error.message : 'Unable to create protocol version.', true); }
    finally { onBusyChange(false); }
  }

  async function activate(protocol: Protocol) {
    if (!window.confirm(`Activate hypertension protocol ${protocol.version} for India? New plans will use it. Existing care-plan executions keep their pinned version.`)) return;
    onBusyChange(true);
    try {
      await request(`/platform/care-protocols/${encodeURIComponent(protocol._id)}/activate`, { method: 'POST', body: '{}' });
      onMessage(`Protocol ${protocol.version} is now active for new plans.`);
      await load();
    } catch (error) { onMessage(error instanceof Error ? error.message : 'Unable to activate protocol.', true); }
    finally { onBusyChange(false); }
  }

  return <div className="platform-protocol-manager">
    <div className="platform-panel-top"><div><h2>Hypertension care protocols</h2><p>Create immutable, versioned guidance. New versions start inactive; activation applies to new care-plan executions.</p></div><div className="platform-protocol-actions"><button className="platform-refresh" onClick={() => void load()} disabled={busy}><RefreshCw size={15}/>Refresh</button><button className="platform-primary" onClick={() => setShowForm((value) => !value)}><Plus size={16}/>{showForm ? 'Close form' : 'New version'}</button></div></div>
    {showForm && <form className="platform-protocol-form" onSubmit={(event) => void createVersion(event)}>
      <div className="platform-protocol-fields"><label className="platform-field">Version<input required value={version} onChange={(event) => setVersion(event.target.value)} placeholder="e.g. 1.2"/></label><label className="platform-field">Jurisdiction<input value="IN" readOnly/></label><label className="platform-field">Duration (days)<input value="90" readOnly/></label></div>
      <label className="platform-field">Source document URL or citation<input required value={source} onChange={(event) => setSource(event.target.value)}/></label>
      <label className="platform-field">Clinical guidance for care-plan generation<textarea required rows={7} value={guidance} onChange={(event) => setGuidance(event.target.value)}/></label>
      <label className="platform-field">Milestones (JSON)<textarea required rows={9} spellCheck={false} value={milestonesText} onChange={(event) => setMilestonesText(event.target.value)}/></label>
      <p className="platform-note">Goals and tasks remain patient-specific and are generated from clinical context. Milestones supply the default timing framework. Do not include blood pressure measurement instructions here.</p>
      <div className="platform-dialog-actions"><button type="button" onClick={() => setShowForm(false)}>Cancel</button><button className="platform-primary" disabled={busy}><Plus size={16}/>Create inactive version</button></div>
    </form>}
    <div className="platform-protocol-list">{protocols.map((protocol) => <article key={protocol._id}>
      <div className="platform-protocol-head"><div><b>{protocol.protocolKey} · v{protocol.version}</b><small>{protocol.jurisdiction} · {protocol.durationDays}-day protocol · {protocol.milestones.length} milestones</small></div><span className={`platform-status ${protocol.status === 'ACTIVE' ? 'good' : 'neutral'}`}><i/>{protocol.status}</span></div>
      <div className="platform-protocol-milestones">{protocol.milestones.slice().sort((a,b) => a.offsetDays-b.offsetDays).map((item) => <span key={`${protocol._id}-${item.key}`}>Day {item.offsetDays} · {item.label}</span>)}</div>
      {protocol.sourceDocument && <small className="platform-protocol-source">Source: {protocol.sourceDocument}</small>}
      <button className="platform-text-button" onClick={() => setShowGuidanceId(showGuidanceId === protocol._id ? '' : protocol._id)}>{showGuidanceId === protocol._id ? 'Hide guidance' : 'Review guidance'} <span>→</span></button>
      {showGuidanceId === protocol._id && <pre className="platform-protocol-guidance">{protocol.clinicalGuidance || 'No clinical guidance recorded.'}</pre>}
      {protocol.status !== 'ACTIVE' && <button className="platform-action" disabled={busy} onClick={() => void activate(protocol)}><Check size={14}/>Activate for new plans</button>}
    </article>)}{!protocols.length && <div className="platform-empty"><Activity size={17}/>No protocol versions found. A default protocol will be seeded during care-plan generation.</div>}</div>
  </div>;
}

function nextVersion(version: string) {
  const match = version.match(/^(.*?)(\d+)$/);
  if (!match) return `${version}.1`;
  return `${match[1]}${Number(match[2]) + 1}`;
}

function compareVersions(a: string, b: string) {
  const left = a.split('.').map((part) => Number(part) || 0);
  const right = b.split('.').map((part) => Number(part) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return a.localeCompare(b);
}
