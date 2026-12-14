'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowUpRight, CalendarClock, CheckCircle2, ClipboardList, Filter, RefreshCw, Search, Utensils } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import {
  apexCareExpertOpinions,
  apexCoordinatorClinicOverview,
  apexCoordinatorNutritionReviews,
  apexCoordinatorQueue,
  apexServiceCases,
} from '@/lib/api';
import type {
  ApexCareClinicOverviewItem,
  ApexCareCoordinatorNutritionReview,
  ApexCareEnrollment,
  ApexCareExpertOpinion,
  DietitianServiceCase,
} from '@/types/api';

type TaskCategory = 'ENROLLMENT' | 'CARE_PLAN' | 'CLINICIAN' | 'SERVICE' | 'NUTRITION';
type Task = {
  id: string;
  category: TaskCategory;
  title: string;
  description: string;
  patient: string;
  clinicId?: string;
  clinicName: string;
  status: string;
  date?: string;
  href: string;
};
type CategoryFilter = 'ALL' | TaskCategory;

function patientName(value?: { first?: string; last?: string } | null) {
  return value ? [value.first, value.last].filter(Boolean).join(' ') || 'Patient' : 'Patient';
}
function dateLabel(value?: string) {
  if (!value) return 'Date not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date not recorded' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
function idLabel(id: string) { return `Patient · ${id.slice(-6).toUpperCase()}`; }
function tone(category: TaskCategory) {
  return category === 'CARE_PLAN' ? 'care-plan' : category.toLowerCase();
}
function enrollmentTasks(item: ApexCareEnrollment): Task[] {
  const clinicId = item.clinicOrganizationId;
  const clinicName = item.clinic?.name || 'Partner clinic';
  const patient = item.patient ? patientName(item.patient.name) : idLabel(item.patientId);
  const href = `/apex/queue${clinicId ? `?clinicId=${encodeURIComponent(clinicId)}` : ''}`;
  const tasks: Task[] = [];
  if (item.returnedCarePlanDraft) {
    tasks.push({ id: `rework:${item._id}`, category: 'CARE_PLAN', title: 'Rework rejected care plan', description: item.returnedCarePlanDraft.rejectionReason || 'Clinic clinician returned the care plan for revision.', patient, clinicId, clinicName, status: item.carePlanGenerationStatus || 'REJECTED', date: item.returnedCarePlanDraft.rejectedAt, href });
  } else {
    const history = item.generalHistoryStatus || 'NOT_STARTED';
    if (history === 'NOT_STARTED' || history === 'IN_PROGRESS') {
      tasks.push({ id: `history:${item._id}`, category: 'ENROLLMENT', title: history === 'IN_PROGRESS' ? 'Continue general history' : 'Complete general history', description: 'Coordinator-collected intake is not yet recorded.', patient, clinicId, clinicName, status: history, date: item.coordinatorCallDueAt, href });
    }
    const call = item.coordinatorCallStatus || 'PENDING';
    if (['PENDING', 'NO_ANSWER', 'ESCALATED'].includes(call)) {
      tasks.push({ id: `contact:${item._id}`, category: 'ENROLLMENT', title: 'Patient contact', description: `Coordinator call status: ${call.replaceAll('_', ' ').toLowerCase()}.`, patient, clinicId, clinicName, status: call, date: item.coordinatorCallDueAt, href });
    }
  }
  if (item.carePlanGenerationStatus === 'FAILED' && !item.returnedCarePlanDraft) {
    tasks.push({ id: `generation:${item._id}`, category: 'CARE_PLAN', title: 'Care-plan generation failed', description: item.carePlanGenerationError || 'Care-plan generation needs attention.', patient, clinicId, clinicName, status: 'FAILED', date: item.updatedAt, href });
  }
  return tasks;
}

export default function ApexTasksPage() {
  return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR']}><GlobalTasks /></ApexRoleGate></Gate>;
}

function GlobalTasks() {
  const [clinics, setClinics] = useState<ApexCareClinicOverviewItem[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [clinicId, setClinicId] = useState('ALL');
  const [category, setCategory] = useState<CategoryFilter>('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nutritionDueTotal, setNutritionDueTotal] = useState<number | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true); else setLoading(true);
    setError(null);
    const selectedClinic = clinicId === 'ALL' ? undefined : clinicId;
    const results = await Promise.allSettled([
      apexCoordinatorClinicOverview(),
      apexCoordinatorQueue(selectedClinic, 500),
      apexCareExpertOpinions(selectedClinic, 500),
      apexServiceCases(selectedClinic, 500),
      apexCoordinatorNutritionReviews({ clinicId: selectedClinic, scope: 'DUE', page: 1, limit: 50, windowDays: 90 }),
    ]);
    const [clinicResult, queueResult, opinionResult, serviceResult, nutritionResult] = results;
    if (clinicResult.status === 'fulfilled') setClinics(clinicResult.value.clinics);
    const rows: Task[] = [];
    if (queueResult.status === 'fulfilled') queueResult.value.forEach((item) => rows.push(...enrollmentTasks(item)));
    if (opinionResult.status === 'fulfilled') opinionResult.value.forEach((item: ApexCareExpertOpinion) => rows.push({
      id: `expert:${item._id}`, category: 'CLINICIAN', title: 'Lab expert opinion requested', description: item.document?.fileName || 'Review the lab report referred by the clinic clinician.', patient: item.patient ? patientName(item.patient.name) : idLabel(item.patientId), clinicId: item.clinic?._id, clinicName: item.clinic?.name || 'Partner clinic', status: item.status, date: item.requestedAt, href: `/apex/queue${item.clinic?._id ? `?clinicId=${encodeURIComponent(item.clinic._id)}` : ''}#expert-opinions`,
    }));
    if (serviceResult.status === 'fulfilled') serviceResult.value.filter((item: DietitianServiceCase) => !['COMPLETED', 'CANCELLED'].includes(item.status)).forEach((item: DietitianServiceCase) => rows.push({
      id: `service:${item._id}`, category: 'SERVICE', title: `${item.service.replaceAll('_', ' ').toLowerCase()} service case`, description: item.reason || 'Clinician-requested service is still open.', patient: item.patient ? patientName(item.patient.name) : idLabel(item.patientId), clinicId: item.clinic?._id, clinicName: item.clinic?.name || 'Partner clinic', status: item.status, date: item.createdAt, href: `/apex/services${item.clinic?._id ? `?clinicId=${encodeURIComponent(item.clinic._id)}` : ''}`,
    }));
    if (nutritionResult.status === 'fulfilled') {
      setNutritionDueTotal(nutritionResult.value.summary.due);
      nutritionResult.value.items.forEach((item: ApexCareCoordinatorNutritionReview) => rows.push({
      id: `nutrition:${item._id}`, category: 'NUTRITION', title: 'Nutrition review due', description: `Plan v${item.version} · ${item.carePlanAttached ? 'attached to active care plan' : 'not attached to active care plan'}.`, patient: patientName(item.patient.name), clinicId: item.clinic._id, clinicName: item.clinic.name, status: `${item.daysOverdue} days overdue`, date: item.nextReviewAt, href: `/apex/nutrition-reviews${item.clinic?._id ? `?clinicId=${encodeURIComponent(item.clinic._id)}` : ''}`,
      }));
    } else {
      setNutritionDueTotal(null);
    }

    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed === results.length) setError('Unable to load the global worklist. Check your connection and permissions.');
    else if (failed) setError(`${failed} workflow source${failed === 1 ? '' : 's'} could not be loaded. The displayed list may be incomplete; refresh before relying on it.`);
    rows.sort((a, b) => {
      const aDate = a.date ? new Date(a.date).getTime() : Number.POSITIVE_INFINITY;
      const bDate = b.date ? new Date(b.date).getTime() : Number.POSITIVE_INFINITY;
      return aDate - bDate || a.clinicName.localeCompare(b.clinicName);
    });
    setTasks(rows);
    setLoading(false);
    setRefreshing(false);
  }, [clinicId]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return tasks.filter((task) => (category === 'ALL' || task.category === category)
      && (!needle || [task.title, task.description, task.patient, task.clinicName, task.status].join(' ').toLowerCase().includes(needle)));
  }, [tasks, category, search]);

  const counts = useMemo(() => ({
    ALL: tasks.length,
    ENROLLMENT: tasks.filter((item) => item.category === 'ENROLLMENT').length,
    CARE_PLAN: tasks.filter((item) => item.category === 'CARE_PLAN').length,
    CLINICIAN: tasks.filter((item) => item.category === 'CLINICIAN').length,
    SERVICE: tasks.filter((item) => item.category === 'SERVICE').length,
    NUTRITION: tasks.filter((item) => item.category === 'NUTRITION').length,
  }), [tasks]);

  return <ApexShell title="All tasks" subtitle="One cross-clinic worklist built from existing ApexCare coordinator action queues. New-patient referrals remain a clinic enrollment pipeline monitor.">
    <section className="apex-tasks-hero glass page-enter"><div><div className="eyebrow">Central operations · all partner clinics</div><h2>Nothing gets lost between clinics.</h2><p>Filter the same worklist by clinic or workflow. Each item opens its existing workflow; this page does not create duplicate tasks or change workflow ownership.</p></div><div className="apex-tasks-total"><strong>{loading ? '—' : filtered.length}</strong><span>visible work items</span></div></section>
    <section className="apex-tasks-tools card glass"><label className="apex-tasks-search"><Search size={16}/><input value={search} onChange={(event)=>setSearch(event.target.value)} placeholder="Search patient, clinic or task" aria-label="Search global tasks"/></label><label className="apex-tasks-clinic"><Filter size={15}/><select value={clinicId} onChange={(event)=>setClinicId(event.target.value)} aria-label="Filter by clinic"><option value="ALL">All clinics</option>{clinics.map((clinic)=><option value={clinic._id} key={clinic._id}>{clinic.name}</option>)}</select></label></section>
    <div className="apex-tasks-category" role="group" aria-label="Filter tasks by workflow">{([['ALL','All work'],['ENROLLMENT','Enrollment'],['CARE_PLAN','Care plans'],['CLINICIAN','Clinician requests'],['SERVICE','Services'],['NUTRITION','Nutrition reviews']] as const).map(([value,label])=><button key={value} type="button" className={category===value?'active':''} onClick={()=>setCategory(value)}>{label}<b>{counts[value]}</b></button>)}</div>
    {error&&<div className="alert alert-error" role="alert">{error}<button type="button" className="secondary" onClick={()=>void load(true)} disabled={refreshing}>Retry</button></div>}
    {nutritionDueTotal !== null && nutritionDueTotal > 50 && <div className="apex-tasks-truncation-note">The nutrition review source shows the first 50 due reviews in this consolidated list. The Nutrition Reviews page provides the complete paginated schedule ({nutritionDueTotal} due). <Link href={`/apex/nutrition-reviews${clinicId !== 'ALL' ? `?clinicId=${encodeURIComponent(clinicId)}` : ''}`}>Open full schedule <ArrowUpRight size={12}/></Link></div>}
    <section className="card glass apex-tasks-list page-enter"><header className="apex-tasks-list-head"><div><div className="eyebrow">Work across clinics</div><h2>{clinicId==='ALL'?'All partner clinics':clinics.find((item)=>item._id===clinicId)?.name||'Selected clinic'}</h2><p>Sorted by due date where one is available. Work items are not unique-patient counts.</p></div><button className="secondary icon-button" type="button" onClick={()=>void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing?'button-spinner':''}/>{refreshing?'Refreshing':'Refresh'}</button></header>
      {loading?<div className="empty-state"><span className="loading-orb"/><b>Collecting work across clinics…</b></div>:filtered.length?<div className="apex-tasks-rows">{filtered.map((task)=><article className="apex-task-row" key={task.id}><span className={`apex-task-icon ${tone(task.category)}`}>{task.category==='NUTRITION'?<Utensils size={17}/>:task.category==='CLINICIAN'?<Activity size={17}/>:<ClipboardList size={17}/>}</span><div className="apex-task-main"><b>{task.title}</b><span>{task.patient} · {task.clinicName}</span><small>{task.description}</small></div><div className="apex-task-meta"><span className={`apex-task-status ${tone(task.category)}`}>{task.status.replaceAll('_',' ')}</span><small><CalendarClock size={12}/>{dateLabel(task.date)}</small></div><Link className="apex-task-open" href={task.href}>Open <ArrowUpRight size={13}/></Link></article>)}</div>:<div className="empty-state"><CheckCircle2 size={24}/><b>No work items match this view</b><span>Try another clinic, workflow category or search term.</span></div>}
    </section>
  </ApexShell>;
}
