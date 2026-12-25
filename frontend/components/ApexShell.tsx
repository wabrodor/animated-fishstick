'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Activity, Building2, CalendarClock, ClipboardList, ListTodo, HeartPulse, LogOut, Users, Utensils, ShieldCheck, Search } from 'lucide-react';
import { me } from '@/lib/api';
import { logoutSession } from '@/lib/auth-session';
import type { Me, Role } from '@/types/api';

const links: Array<readonly [string, string, React.ComponentType<{ size?: number }>, Role[]]> = [
  ['/apex/clinics', 'Clinics', Building2, ['APEXCARE_COORDINATOR']],
  ['/apex', 'Overview', HeartPulse, ['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST']],
  ['/apex/tasks', 'All tasks', ListTodo, ['APEXCARE_COORDINATOR']],
  ['/apex/queue', 'Enrollment & requests', ClipboardList, ['APEXCARE_COORDINATOR']],
  ['/apex/patients', 'Patients', Users, ['APEXCARE_COORDINATOR']],
  ['/apex/nutrition-reviews', 'Nutrition reviews', CalendarClock, ['APEXCARE_COORDINATOR']],
  ['/apex/medicine-research', 'Medicine research', Search, ['APEXCARE_COORDINATOR', 'APEXCARE_SPECIALIST']],
  ['/apex/services', 'Services', Users, ['APEXCARE_COORDINATOR']],
  ['/apex/services', 'Service cases', Users, ['APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST']],
  ['/apex/dietitian', 'Dietitian', Utensils, ['APEXCARE_DIETITIAN']],
];

const roleLabels: Record<string, string> = {
  APEXCARE_COORDINATOR: 'ApexCare coordinator',
  APEXCARE_DIETITIAN: 'ApexCare dietitian',
  APEXCARE_SPECIALIST: 'ApexCare specialist',
};

export function ApexShell({ children, title, subtitle }: { children: React.ReactNode; title: string; subtitle?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = React.useState<Me | null>(null);
  React.useEffect(() => {
    const cached = localStorage.getItem('apexcare_user');
    if (cached) { try { setUser(JSON.parse(cached) as Me); } catch {} }
  }, []);
  const role = roleLabels[user?.roles?.includes('APEXCARE_COORDINATOR') ? 'APEXCARE_COORDINATOR' : user?.roles?.[0] || ''] || 'ApexCare workspace';
  const visible = links.filter(([, , , allowed]) => user?.roles.some((r) => allowed.includes(r)));
  async function logout() { await logoutSession(); router.replace('/apex/login'); }
  return <>
    <aside className="sidebar glass">
      <div className="brand"><div className="mark"><Activity size={20} /></div><div><b>ApexCare</b><small>Care operations</small></div></div>
      <div className="workspace-role glass-subtle"><div className="workspace-icon"><ShieldCheck size={15} /></div><div><b>{role}</b><small>{user?.roles?.includes('APEXCARE_COORDINATOR') ? 'Multi-clinic operations' : 'Patient handoff workspace'}</small></div></div>
      <nav>{visible.map(([href, label, Icon]) => {
        const active = href === '/apex' ? pathname === '/apex' : pathname === href || pathname.startsWith(`${href}/`);
        return <Link className={active ? 'nav active' : 'nav'} href={href} key={`${href}-${label}`}><Icon size={17} />{label}</Link>;
      })}</nav>
      <div className="sidebar-profile"><b>{role}</b><small>{user?.roles?.includes('APEXCARE_COORDINATOR') ? 'Central operations · all clinics' : 'ApexCare team'}</small></div>
      <button className="nav logout" onClick={logout}><LogOut size={17} />Sign out</button>
    </aside>
    <nav className="mobile glass">{visible.map(([href, label, Icon]) => { const active = href === '/apex' ? pathname === '/apex' : pathname === href || pathname.startsWith(`${href}/`); return <Link href={href} key={`${href}-${label}`} className={active ? 'active' : ''} aria-label={label} title={label}><Icon size={19} /></Link>; })}</nav>
    <main className="main"><header className="top"><div><div className="eyebrow">ApexCare Team</div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div></header>{children}</main>
  </>;
}

export function ApexRoleGate({ children, allowed }: { children: React.ReactNode; allowed: Role[] }) {
  const router = useRouter();
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    me().then((user) => {
      if (!active) return;
      if (user.mustChangePassword) { router.replace('/account/password'); return; }
      if (!user.roles.some((role) => allowed.includes(role))) { router.replace('/apex'); return; }
      localStorage.setItem('apexcare_user', JSON.stringify(user));
      window.dispatchEvent(new Event('apexcare:auth-ready'));
      setReady(true);
    }).catch(() => { localStorage.removeItem('apexcare_user'); router.replace('/apex/login'); });
    const expired = () => router.replace('/apex/login');
    window.addEventListener('apexcare:auth-expired', expired);
    return () => { active = false; window.removeEventListener('apexcare:auth-expired', expired); };
  }, [allowed.join('|'), router]);
  if (!ready) return <main className="session-loading"><div className="card glass session-loading-card page-enter"><div className="loading-orb" /><b>Securing your ApexCare workspace</b><span className="muted">Checking your team access…</span></div></main>;
  return <>{children}</>;
}
