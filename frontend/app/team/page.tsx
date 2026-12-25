'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, Check, HeartPulse, LoaderCircle, Plus, RefreshCw, ShieldCheck, Stethoscope, Users, UserX } from 'lucide-react';
import { Shell, Gate, RoleGate } from '@/components/Shell';
import { clinicTeam, createClinicTeamMember, updateClinicTeamMemberStatus } from '@/lib/api';
import type { ClinicTeamMember } from '@/types/api';

type TeamRole = 'CLINICIAN' | 'CLINIC_COORDINATOR';

export default function Team() {
  const [members, setMembers] = useState<ClinicTeamMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<TeamRole>('CLINICIAN');
  const [autoGeneratePassword, setAutoGeneratePassword] = useState(true);
  const [temporaryPassword, setTemporaryPassword] = useState('');

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    try { setMembers(await clinicTeam()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load clinic team.'); }
    finally { setRefreshing(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function addMember(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true); setError(null); setNotice(null);
    try {
      const created = await createClinicTeamMember({
        name: name.trim(),
        email: email.trim(),
        role,
        autoGeneratePassword,
        ...(autoGeneratePassword ? {} : { temporaryPassword }),
      });
      setMembers((current) => [...(current || []), created].sort((a, b) => a.name.localeCompare(b.name)));
      setName(''); setEmail(''); setTemporaryPassword('');
      setNotice(created.emailNotificationSent
        ? `${created.name} was added. Their sign-in email was sent, and they must change the temporary password at first sign-in.`
        : `${created.name} was added, but the sign-in email was not sent. Check SMTP settings and contact platform support before they sign in.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to add team member.'); }
    finally { setCreating(false); }
  }

  async function changeStatus(member: ClinicTeamMember) {
    const status = member.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setBusyId(member._id); setError(null); setNotice(null);
    try {
      const updated = await updateClinicTeamMemberStatus(member._id, status);
      setMembers((current) => current?.map((item) => item._id === member._id ? { ...item, ...updated } : item) || []);
      setNotice(`${member.name} is now ${status.toLowerCase()}.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to update team member.'); }
    finally { setBusyId(null); }
  }

  return (
    <Gate>
      <RoleGate allowed={['CLINIC_ADMIN']}>
        <Shell title="Care team" subtitle="Manage clinic accounts and their backend-enforced roles.">
          <section className="grid g3 section team-role-overview" aria-label="Clinic role responsibilities">
            <div className="card glass"><Users color="#1677ff" /><h2>Clinicians</h2><p className="muted">Diagnose, review medication cases, approve care plans and document OPD encounters.</p></div>
            <div className="card glass"><HeartPulse color="#1677ff" /><h2>Coordinators</h2><p className="muted">Run clinic operations, enrollment and follow-up without clinical approval permissions.</p></div>
            <div className="card glass"><Stethoscope color="#1677ff" /><h2>ApexCare services</h2><p className="muted">Dietitian and specialist access is managed by the ApexCare organization.</p></div>
          </section>

          <section className="grid g2 section team-management-grid">
            <div className="card glass team-members-panel">
              <div className="section-head"><div><div className="eyebrow">Clinic access</div><h2>Team members</h2><span className="muted">Status and roles are read from the clinic API.</span></div><button type="button" className="secondary icon-button" aria-label="Refresh team" onClick={() => void load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing ? 'button-spinner' : ''} /></button></div>
              {error && <div className="alert alert-error" role="alert">{error}<button type="button" className="secondary" onClick={() => void load(true)}>Retry</button></div>}
              {notice && <div className="alert" role="status" aria-live="polite">{notice}</div>}
              {members === null && !error ? <div className="empty-state compact"><LoaderCircle size={20} className="button-spinner" /><b>Loading team…</b></div> : members?.length ? <div className="team-member-list">{members.map((member) => {
                const isActive = member.status === 'ACTIVE';
                return <article className="team-member-row" key={member._id}>
                  <div className="team-member-icon">{member.roles.includes('CLINICIAN') ? <Activity size={17} /> : <Users size={17} />}</div>
                  <div className="team-member-copy"><b>{member.name}</b><span>{member.email}</span><small>{member.roles.includes('CLINICIAN') ? 'Clinician' : 'Care coordinator'} · {member.mustChangePassword ? 'Password change required' : isActive ? 'Account active' : 'Account suspended'}</small></div>
                  <span className={`badge ${isActive ? 'success' : 'danger'}`}>{member.status}</span>
                  <button type="button" className={isActive ? 'secondary danger-action' : 'secondary'} disabled={busyId === member._id} onClick={() => void changeStatus(member)} aria-label={`${isActive ? 'Suspend' : 'Reactivate'} ${member.name}`}>
                    {busyId === member._id ? <LoaderCircle size={14} className="button-spinner" /> : isActive ? <UserX size={14} /> : <Check size={14} />}{isActive ? 'Suspend' : 'Reactivate'}
                  </button>
                </article>;
              })}</div> : <div className="empty-state compact"><Users size={22} /><b>No clinic team members found</b><span>Add a clinician or coordinator to begin.</span></div>}
            </div>

            <form className="card glass team-create-form" onSubmit={(event) => void addMember(event)}>
              <div className="section-head"><div><div className="eyebrow">New account</div><h2>Add a team member</h2><span className="muted">The backend enforces role and first-sign-in password change.</span></div><Plus size={20} color="#1677ff" /></div>
              <label className="field"><span>Full name</span><input required minLength={2} maxLength={120} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></label>
              <label className="field"><span>Work email</span><input required type="email" maxLength={254} autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
              <label className="field"><span>Role</span><select value={role} onChange={(event) => setRole(event.target.value as TeamRole)}><option value="CLINICIAN">Clinician</option><option value="CLINIC_COORDINATOR">Care coordinator</option></select></label>
              <label className="team-checkbox-field">
                <input type="checkbox" checked={autoGeneratePassword} onChange={(event) => setAutoGeneratePassword(event.target.checked)} />
                <span>Auto-generate temporary password and email sign-in link</span>
              </label>
              {autoGeneratePassword ? (
                <small id="team-password-hint" className="muted">A secure temporary password and one-click sign-in link will be generated and emailed automatically. The new user must change it at first sign-in.</small>
              ) : (
                <>
                  <label className="field"><span>Temporary password</span><input required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={temporaryPassword} onChange={(event) => setTemporaryPassword(event.target.value)} aria-describedby="team-password-hint" /></label>
                  <small id="team-password-hint" className="muted">At least 12 characters. The new user is required to change it at first sign-in.</small>
                </>
              )}
              <button type="submit" className="primary" disabled={creating}>{creating ? <><LoaderCircle size={15} className="button-spinner" /> Creating…</> : <><Plus size={15} /> Add team member</>}</button>
              <div className="team-security-note"><ShieldCheck size={16} /><span>Only clinic admins can manage staff. A role-specific sign-in email is sent when SMTP is configured; new team members must change their temporary password at first sign-in.</span></div>
            </form>
          </section>
        </Shell>
      </RoleGate>
    </Gate>
  );
}
