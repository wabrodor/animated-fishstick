'use client';

import React from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Bell,
  CalendarClock,
  CheckCheck,
  Circle,
  ClipboardCheck,
  FileText,
  FlaskConical,
  Inbox,
  ShieldAlert,
} from 'lucide-react';
import { io, type Socket } from 'socket.io-client';
import { markAllNotificationsRead, markNotificationRead, notifications, SOCKET_URL } from '@/lib/api';
import { getAccessToken, refreshAccessToken } from '@/lib/auth-session';
import type { AppNotification } from '@/types/api';

type NotificationFilter = 'ALL' | 'UNREAD';

function priorityClass(priority: AppNotification['priority']) {
  return priority === 'HIGH' ? 'notification-high' : priority === 'LOW' ? 'notification-low' : 'notification-medium';
}

function notificationIcon(notification: AppNotification) {
  const event = `${notification.eventType} ${notification.title}`.toLowerCase();
  if (event.includes('prescription') || event.includes('medication')) return <FileText size={17} aria-hidden="true" />;
  if (event.includes('care_plan') || event.includes('care-plan') || event.includes('review')) return <ClipboardCheck size={17} aria-hidden="true" />;
  if (event.includes('appointment') || event.includes('visit')) return <CalendarClock size={17} aria-hidden="true" />;
  if (event.includes('lab') || event.includes('report')) return <FlaskConical size={17} aria-hidden="true" />;
  if (notification.priority === 'HIGH') return <ShieldAlert size={17} aria-hidden="true" />;
  return <Bell size={17} aria-hidden="true" />;
}

function patientNameFor(notification: AppNotification): string | null {
  const payload = notification.payload || {};
  const payloadName = payload.patientName ?? payload.patientDisplayName ?? payload.patient_name;
  if (typeof payloadName === 'string' && payloadName.trim()) return payloadName.trim();

  // Existing notification templates commonly begin with "Patient Name's ...".
  // Highlight only that leading possessive name; leave other body text untouched.
  const possessive = notification.body.match(/^(.{2,80}?)(?:'s|’s)\s+/u);
  return possessive?.[1]?.trim() || null;
}

function notificationBody(notification: AppNotification) {
  const body = notification.body || '';
  const patientName = patientNameFor(notification);
  if (!patientName) return body;
  const start = body.toLocaleLowerCase().indexOf(patientName.toLocaleLowerCase());
  if (start < 0) return body;
  const end = start + patientName.length;
  return (
    <>
      {body.slice(0, start)}
      <strong className="notification-patient-name">{body.slice(start, end)}</strong>
      {body.slice(end)}
    </>
  );
}

function notificationGroupLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysAgo = Math.round((startOfToday - startOfDate) / 86_400_000);
  if (daysAgo <= 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo < 7) return 'This week';
  return 'Earlier';
}

function notificationTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { label: 'Date unavailable', absolute: '' };
  const now = new Date();
  const today = date.toDateString() === now.toDateString();
  const yesterday = date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  const dateLabel = today
    ? 'Today'
    : yesterday
      ? 'Yesterday'
      : new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }).format(date);
  const timeLabel = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(date);
  return {
    label: `${dateLabel} · ${timeLabel}`,
    absolute: new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(date),
  };
}

export function NotificationCenter() {
  const [items, setItems] = React.useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const [filter, setFilter] = React.useState<NotificationFilter>('ALL');
  const [markingAllRead, setMarkingAllRead] = React.useState(false);
  const [freshIds, setFreshIds] = React.useState<Set<string>>(new Set());
  const [bellPulsing, setBellPulsing] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState('');
  const socketRef = React.useRef<Socket | null>(null);
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const bellRef = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  const seenNotificationIds = React.useRef<Set<string>>(new Set());
  const unreadNotificationIds = React.useRef<Set<string>>(new Set());
  const freshTimersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const bellPulseTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = React.useCallback(async () => {
    try {
      const result = await notifications(false, 30);
      setItems(result.items);
      seenNotificationIds.current = new Set(result.items.map((item) => item._id));
      unreadNotificationIds.current = new Set(result.items.filter((item) => !item.readAt).map((item) => item._id));
      setUnreadCount(result.unreadCount);
    } catch {
      // Notification UI must not block the clinical workspace when the API is unavailable.
    }
  }, []);

  const announceArrival = React.useCallback((notification: AppNotification) => {
    setFreshIds((current) => new Set(current).add(notification._id));
    const existingTimer = freshTimersRef.current.get(notification._id);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      setFreshIds((current) => {
        const next = new Set(current);
        next.delete(notification._id);
        return next;
      });
      freshTimersRef.current.delete(notification._id);
    }, 2_000);
    freshTimersRef.current.set(notification._id, timer);

    setBellPulsing(true);
    if (bellPulseTimerRef.current) clearTimeout(bellPulseTimerRef.current);
    bellPulseTimerRef.current = setTimeout(() => setBellPulsing(false), 1_250);
    setAnnouncement(`${notification.title}. ${notification.body}`);
  }, []);

  React.useEffect(() => {
    refresh();
    const token = getAccessToken();
    if (!token || token === 'demo-token') return;

    const socket = io(SOCKET_URL, { auth: { token }, transports: ['websocket', 'polling'], reconnection: true });
    socketRef.current = socket;
    let refreshing = false;
    let disposed = false;
    const onAuthError = async (error: Error) => {
      if (!['AUTH_REQUIRED', 'AUTH_INVALID'].includes(error.message)) return;
      if (refreshing || disposed) return;
      refreshing = true;
      try {
        const renewed = await refreshAccessToken();
        if (disposed) return;
        socket.auth = { token: renewed };
        socket.connect();
      } catch {
        socket.disconnect();
      } finally { refreshing = false; }
    };
    const onTokenRefreshed = (event: Event) => {
      const renewed = (event as CustomEvent<{ token: string }>).detail?.token;
      if (!renewed || disposed) return;
      socket.auth = { token: renewed };
      if (!socket.connected) socket.connect();
    };
    socket.on('connect_error', onAuthError);
    window.addEventListener('apexcare:token-refreshed', onTokenRefreshed);
    socket.on('notification:new', (notification: AppNotification) => {
      const alreadySeen = seenNotificationIds.current.has(notification._id);
      seenNotificationIds.current.add(notification._id);
      setItems((current) => [notification, ...current.filter((item) => item._id !== notification._id)].slice(0, 30));
      if (!alreadySeen) announceArrival(notification);
      if (!alreadySeen && !notification.readAt) {
        unreadNotificationIds.current.add(notification._id);
        setUnreadCount((count) => count + 1);
      }
    });
    socket.on('notification:read', ({ notificationId }: { notificationId: string }) => {
      if (unreadNotificationIds.current.delete(notificationId)) setUnreadCount((count) => Math.max(0, count - 1));
      setItems((current) => current.map((item) => item._id === notificationId ? { ...item, readAt: item.readAt ?? new Date().toISOString() } : item));
    });
    socket.on('notification:all-read', () => {
      setItems((current) => current.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })));
      unreadNotificationIds.current.clear();
      setUnreadCount(0);
    });
    return () => { disposed = true; window.removeEventListener('apexcare:token-refreshed', onTokenRefreshed); socket.disconnect(); socketRef.current = null; };
  }, [announceArrival, refresh]);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        bellRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  React.useEffect(() => () => {
    freshTimersRef.current.forEach((timer) => clearTimeout(timer));
    freshTimersRef.current.clear();
    if (bellPulseTimerRef.current) clearTimeout(bellPulseTimerRef.current);
  }, []);

  async function read(notification: AppNotification) {
    if (!notification.readAt) {
      try { await markNotificationRead(notification._id); } catch { return; }
      if (unreadNotificationIds.current.delete(notification._id)) setUnreadCount((count) => Math.max(0, count - 1));
      setItems((current) => current.map((item) => item._id === notification._id ? { ...item, readAt: new Date().toISOString() } : item));
    }
    setOpen(false);
  }

  async function readAll() {
    if (markingAllRead || unreadCount === 0) return;
    setMarkingAllRead(true);
    try {
      await markAllNotificationsRead();
      setItems((current) => current.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })));
      unreadNotificationIds.current.clear();
      setUnreadCount(0);
    } catch {
      // Keep the unread state visible when the API request fails.
    } finally {
      setMarkingAllRead(false);
    }
  }

  const visibleItems = filter === 'UNREAD' ? items.filter((item) => !item.readAt) : items;
  const groupedItems = visibleItems.reduce<Array<{ label: string; items: AppNotification[] }>>((groups, item) => {
    const label = notificationGroupLabel(item.createdAt);
    const existing = groups.find((group) => group.label === label);
    if (existing) existing.items.push(item);
    else groups.push({ label, items: [item] });
    return groups;
  }, []);

  return (
    <div className="notification-center" ref={wrapperRef}>
      <button
        ref={bellRef}
        type="button"
        className={`notification-bell${bellPulsing ? ' has-new' : ''}`}
        onClick={() => setOpen((value) => !value)}
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
        aria-expanded={open}
        aria-controls={panelId}
      >
        <Bell size={19} aria-hidden="true" />
        {unreadCount > 0 && <span className="notification-count">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>
      <span className="notification-live-region" aria-live="polite" aria-atomic="true">{announcement}</span>
      {open && (
        <section className="notification-panel" id={panelId} aria-label="Notifications" aria-describedby={`${panelId}-summary`}>
          <header className="notification-panel-header">
            <div className="notification-panel-heading">
              <span className="notification-kicker">INBOX</span>
              <div className="notification-heading-line">
                <h2>Notifications</h2>
                {unreadCount > 0 && <span className="notification-unread-count">{unreadCount > 99 ? '99+' : unreadCount} unread</span>}
              </div>
              <p id={`${panelId}-summary`}>{items.length ? `${items.length} recent updates` : 'Updates from your ApexCare workspace'}</p>
            </div>
            {unreadCount > 0 && (
              <button className="notification-read-all" type="button" onClick={() => void readAll()} disabled={markingAllRead}>
                <CheckCheck size={15} aria-hidden="true" />
                {markingAllRead ? 'Updating…' : 'Mark all read'}
              </button>
            )}
          </header>

          <div className="notification-toolbar">
            <div className="notification-filters" role="group" aria-label="Filter notifications">
              <button type="button" className={filter === 'ALL' ? 'active' : ''} aria-pressed={filter === 'ALL'} onClick={() => setFilter('ALL')}>All</button>
              <button type="button" className={filter === 'UNREAD' ? 'active' : ''} aria-pressed={filter === 'UNREAD'} onClick={() => setFilter('UNREAD')}>Unread <span>{unreadCount}</span></button>
            </div>
            <span className="notification-sort-label">Newest first</span>
          </div>

          <div className="notification-list" role="region" aria-label="Recent notifications">
            {visibleItems.length === 0 ? (
              <div className="notification-empty">
                <span className="notification-empty-icon"><Inbox size={22} aria-hidden="true" /></span>
                <b>{filter === 'UNREAD' ? 'You’re all caught up' : 'No notifications yet'}</b>
                <span>{filter === 'UNREAD' ? 'New updates will appear here.' : 'Important updates from your workspace will appear here.'}</span>
                {filter === 'UNREAD' && <button type="button" onClick={() => setFilter('ALL')}>View all notifications</button>}
              </div>
            ) : groupedItems.map((group) => (
              <div className="notification-group" key={group.label}>
                <div className="notification-group-heading"><span>{group.label}</span><i /></div>
                {group.items.map((notification) => {
                  const fresh = freshIds.has(notification._id);
                  const content = (
                    <article className={`notification-item ${notification.readAt ? 'read' : 'unread'} ${priorityClass(notification.priority)}${fresh ? ' is-new' : ''}`}>
                      <span className="notification-item-icon">{notificationIcon(notification)}</span>
                      <span className="notification-item-content">
                        <span className="notification-item-top">
                          <strong className="notification-title">{notification.title}</strong>
                          {!notification.readAt && <span className="notification-unread-label"><i />New</span>}
                        </span>
                        <span className="notification-body" title={notification.body}>{notificationBody(notification)}</span>
                        <span className="notification-item-meta">
                          <time dateTime={notification.createdAt} title={notificationTime(notification.createdAt).absolute}>
                            {notificationTime(notification.createdAt).label}
                          </time>
                          {notification.href && <span className="notification-open-hint">Open <ArrowUpRight size={13} aria-hidden="true" /></span>}
                        </span>
                      </span>
                    </article>
                  );
                  return notification.href
                    ? <Link key={notification._id} className="notification-link" href={notification.href} onClick={() => void read(notification)}>{content}</Link>
                    : <button key={notification._id} type="button" className="notification-button" onClick={() => void read(notification)}>{content}</button>;
                })}
              </div>
            ))}
          </div>
          <footer className="notification-panel-footer">
            <span><Circle size={7} fill="currentColor" aria-hidden="true" /> Live updates enabled</span>
            <span>Latest 30 notifications</span>
          </footer>
        </section>
      )}
    </div>
  );
}
