'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ClipboardList, RefreshCw } from 'lucide-react';
import { ApexRoleGate, ApexShell } from '@/components/ApexShell';
import { Gate } from '@/components/Shell';
import { apexServiceCases, updateApexServiceCase } from '@/lib/api';
import type { DietitianServiceCase } from '@/types/api';

export default function ApexServices() { return <Gate fallbackPath="/apex/login"><ApexRoleGate allowed={['APEXCARE_COORDINATOR','APEXCARE_DIETITIAN','APEXCARE_SPECIALIST']}><ServicesContent /></ApexRoleGate></Gate>; }

function ServicesContent() {
  const [items,setItems]=useState<DietitianServiceCase[]|null>(null);
  const [clinicId,setClinicId]=useState<string|undefined>();
  const [clinicResolved,setClinicResolved]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState<string|null>(null);
  const [refreshing,setRefreshing]=useState(false);
  useEffect(()=>{const value=new URLSearchParams(window.location.search).get('clinicId');setClinicId(value||undefined);setClinicResolved(true);},[]);
  const load=useCallback(async(refresh=false)=>{if(refresh)setRefreshing(true);setError(null);try{setItems(await apexServiceCases(clinicId, 500));}catch(e){setError(e instanceof Error?e.message:'Unable to load service cases.');}finally{setRefreshing(false);}},[clinicId]);
  useEffect(()=>{if(clinicResolved)void load();},[clinicResolved,load]);
  async function complete(id:string){setBusy(id);setError(null);try{await updateApexServiceCase(id,'COMPLETED');setItems(x=>x?.map(i=>i._id===id?{...i,status:'COMPLETED'}:i)||[]);}catch(e){setError(e instanceof Error?e.message:'Unable to update case.');}finally{setBusy(null);}}
  return <ApexShell title="Service cases" subtitle={clinicId?'Service requests from the selected partner clinic.':'Clinician-requested dietitian and specialist service cases across partner clinics.'}>
    {clinicId&&<div className="apex-nutrition-context"><Link href="/apex/clinics">← All clinics</Link><span>Clinic-filtered view</span></div>}
    <section className="card glass page-enter apex-history-queue-panel"><div className="section-head"><div><div className="eyebrow">ApexCare services</div><h2>Service requests</h2><span className="muted">Separate from the automatic dietitian handoff during new-patient enrollment.</span></div><button type="button" className="secondary icon-button" onClick={()=>void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing?'button-spinner':''}/>{refreshing?'Refreshing':'Refresh'}</button></div>
      {error&&<div className="alert alert-error" role="alert">{error}</div>}
      {items===null&&!error&&<div className="empty-state"><span className="loading-orb"/><b>Loading service cases…</b></div>}
      {items?.map(item=><div className="signal-list-row" key={item._id}><div><b>{item.service}</b><span>{item.clinic?.name||'Partner clinic'} · {item.patient?`${item.patient.name.first} ${item.patient.name.last||''}`.trim():`Patient ${item.patientId.slice(-6)}`} · {item.patient?.medicalRecordNumber||'MRN not recorded'} · {item.reason||'Service requested'} · {item.status}</span></div>{item.status!=='COMPLETED'&&item.status!=='CANCELLED'&&<button className="secondary" disabled={busy===item._id} onClick={()=>void complete(item._id)}>{busy===item._id?'Saving…':'Mark complete'}</button>}</div>)}
      {items?.length===0&&<div className="empty-state"><CheckCircle2 size={24}/><b>No service cases</b><span>Clinician-requested service cases will appear here.</span></div>}
    </section></ApexShell>;
}
