import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { getPatientAppointments, getPatientCare, getPatientMe, getPatientVitals, getPatientNotifications, getPatientEngagementSummary, markPatientNotificationRead } from '../../src/api/patient';
import type { Appointment, PatientCareResponse, PatientMeResponse, VitalRecord, PatientNotification, PatientEngagementSummary } from '../../src/api/types';
import { useContactClinic } from '../../src/context/ContactClinicContext';
import { Screen } from '../../src/components/Screen';
import { Card, EmptyState, ErrorBox, formatDate, formatDateTime, Loading, SectionTitle, StatusPill, niceCondition } from '../../src/components/Ui';
import { colors } from '../../src/theme/colors';
import { styles } from '../../src/theme/styles';

function validPercent(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

export default function HomeScreen() {
  const { token } = useAuth();
  const { setContact } = useContactClinic();
  const router = useRouter();
  const [care, setCare] = useState<PatientCareResponse | null>(null);
  const [me, setMe] = useState<PatientMeResponse | null>(null);
  const [vitals, setVitals] = useState<VitalRecord[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [notifications, setNotifications] = useState<PatientNotification[]>([]);
  const [engagementSummary, setEngagementSummary] = useState<PatientEngagementSummary | null>(null);
  const [busy, setBusy] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (refresh = false) => {
    if (!token) return;
    if (refresh) setRefreshing(true); else setBusy(true);
    setError('');
    try {
      const [meData, careData, notificationData] = await Promise.all([getPatientMe(token), getPatientCare(token), getPatientNotifications(token)]);
      setNotifications(notificationData.items ?? []);
      setMe(meData); setCare(careData);
      try { setEngagementSummary(await getPatientEngagementSummary(token)); } catch { setEngagementSummary(null); }
      const clinic = meData.clinicContact ?? meData.patient?.clinicContact;
      if (clinic) setContact({ phone: clinic.phone, whatsapp: clinic.whatsapp, clinicName: clinic.name });
      const patientId = meData.patient?._id;
      if (patientId) {
        const [vitalData, appointmentData] = await Promise.allSettled([
          getPatientVitals(patientId, token), getPatientAppointments(patientId, token),
        ]);
        if (vitalData.status === 'fulfilled') setVitals(vitalData.value);
        if (appointmentData.status === 'fulfilled') setAppointments(appointmentData.value);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load your health overview.'); }
    finally { setBusy(false); setRefreshing(false); }
  }, [token, setContact]);

  useEffect(() => { void load(); }, [load]);
  const name = useMemo(() => {
    const patientName = me?.patient?.name;
    if (typeof patientName === 'string') return patientName.split(' ')[0];
    return patientName?.first || 'there';
  }, [me]);
  const latestVitals = [...vitals].sort((a, b) => new Date(b.recordedAt ?? 0).getTime() - new Date(a.recordedAt ?? 0).getTime())[0];
  const upcomingAppointments = appointments.filter((a) => !['CANCELLED', 'COMPLETED', 'NO_SHOW'].includes(a.status)).sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  const nextAppointment = upcomingAppointments[0];
  const completed = care?.completedTasks;
  const total = care?.totalTasks;
  const taskCountsAvailable = typeof completed === 'number' && Number.isFinite(completed) && typeof total === 'number' && Number.isFinite(total) && total > 0;
  const carePercent = typeof completed === 'number' && typeof total === 'number' && total > 0
    ? Math.max(0, Math.min(100, Math.round((completed / total) * 100)))
    : null;
  const adherencePercent = validPercent(care?.adherenceSummary?.percentage);

  if (busy && !care) return <Screen><Loading label="Loading your health overview…" /></Screen>;
  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />}>
      <View style={{ gap: 5 }}>
        <Text style={styles.label}>YOUR HEALTH OVERVIEW</Text>
        <Text style={styles.heading}>Hello, {name} 👋</Text>
        <Text style={styles.subheading}>Here is what matters for your care today.</Text>
      </View>
      <ErrorBox message={error} />

      {engagementSummary ? (
        <View style={styles.aiHeroCard}>
          <View style={styles.aiTopline}>
            <View style={styles.aiBrandPill}>
              <Ionicons name="sparkles" size={13} color="#176B59" />
              <Text style={styles.aiBrandText}>APEXCARE INTELLIGENCE</Text>
            </View>
            <Text style={{ color: '#899992', fontSize: 10, fontWeight: '600' }}>
              {engagementSummary.ai.enabled ? 'PERSONAL CARE GUIDE' : 'CARE UPDATE'}
            </Text>
          </View>

          <View style={{ gap: 7 }}>
            <Text style={styles.aiHeadline}>{engagementSummary.headline}</Text>
            <Text style={styles.aiNarrative}>
              {engagementSummary.narrative || 'Here is your latest care activity. Keep following your clinic-approved care plan, and contact your clinic if you need support.'}
            </Text>
          </View>

          <View style={styles.aiMetricStrip}>
            <View style={styles.aiMetric}>
              <Text style={styles.aiMetricValue}>
                {engagementSummary.metrics.completedTasks}/{engagementSummary.metrics.totalTasks}
              </Text>
              <Text style={styles.aiMetricLabel}>Completed</Text>
            </View>
            <View style={styles.aiMetric}>
              <Text style={styles.aiMetricValue}>{engagementSummary.metrics.overdueTasks}</Text>
              <Text style={styles.aiMetricLabel}>Needs attention</Text>
            </View>
            <View style={styles.aiMetric}>
              <Text style={styles.aiMetricValue}>{engagementSummary.metrics.dueSoonTasks}</Text>
              <Text style={styles.aiMetricLabel}>Coming up</Text>
            </View>
          </View>

          {engagementSummary.metrics.upcomingAppointment ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 16, backgroundColor: '#EEF6F2' }}>
              <View style={[styles.aiFocusIcon, { backgroundColor: '#DDEFE7' }]}>
                <Ionicons name="calendar-outline" size={16} color="#176B59" />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.aiFocusTitle}>
                  {engagementSummary.metrics.upcomingAppointment.status === 'REQUESTED' ? 'Appointment request sent' : 'Next appointment confirmed'}
                </Text>
                <Text style={styles.aiFocusDetail}>
                  {formatDateTime(engagementSummary.metrics.upcomingAppointment.startsAt)}
                  {engagementSummary.metrics.upcomingAppointment.status === 'REQUESTED' ? ' · Awaiting clinic confirmation' : ''}
                </Text>
              </View>
            </View>
          ) : null}

          {engagementSummary.focusItems.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text style={{ color: '#7B8D85', fontSize: 10, fontWeight: '800', letterSpacing: 0.65 }}>YOUR NEXT STEPS</Text>
              {engagementSummary.focusItems.slice(0, 2).map((item, index) => (
                <View key={`${item.type}-${index}`} style={styles.aiFocusRow}>
                  <View style={styles.aiFocusIcon}>
                    <Ionicons
                      name={item.type === 'VITALS' ? 'heart-outline' : item.type === 'CARE_PLAN' ? 'document-text-outline' : 'checkmark-circle-outline'}
                      size={16}
                      color="#176B59"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.aiFocusTitle}>{item.title}</Text>
                    <Text style={styles.aiFocusDetail}>{item.detail}</Text>
                  </View>
                </View>
              ))}
            </View>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="checkmark-circle" size={17} color="#27836D" />
              <Text style={{ color: '#52746A', fontSize: 12, fontWeight: '700' }}>You are up to date with your recorded care tasks.</Text>
            </View>
          )}

          <View style={{ borderTopWidth: 1, borderTopColor: '#EDF1EF', paddingTop: 10, gap: 3 }}>
            <Text style={styles.aiFootnote}>Engagement guidance only. It does not replace advice from your clinician or confirm medication use.</Text>
            <Text style={[styles.aiFootnote, { fontSize: 9 }]}>Updated {formatDateTime(engagementSummary.generatedAt)}</Text>
          </View>
        </View>
      ) : null}

      {notifications.length > 0 ? <View style={{ gap: 9 }}><SectionTitle title="Recent notifications" /><Card style={{ paddingVertical: 4 }}>{notifications.slice(0, 4).map((item) => <Text key={item._id} onPress={async () => { if (!item.readAt) { try { await markPatientNotificationRead(item._id, token); setNotifications((current) => current.map((n) => n._id === item._id ? { ...n, readAt: new Date().toISOString() } : n)); } catch {} } }} style={{ paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.border, color: colors.text, fontSize: 12, fontWeight: item.readAt ? '500' : '800' }}>{item.title}{'\n'}<Text style={{ color: colors.textSecondary, fontWeight: '400' }}>{item.body}</Text></Text>)}</Card></View> : null}

      <Card style={{ backgroundColor: colors.primarySoft, borderColor: '#D7EAE1', gap: 13 }}>
        <View style={styles.spread}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[styles.label, { color: colors.primaryDark }]}>YOUR ADHERENCE</Text>
            {adherencePercent !== null ? (
              <Text style={{ color: colors.primaryDark, fontSize: 29, fontWeight: '900', letterSpacing: -1 }}>{Math.round(adherencePercent)}%</Text>
            ) : (
              <Text style={{ color: colors.primaryDark, fontSize: 19, fontWeight: '800' }}>Not available yet</Text>
            )}
            <Text style={{ color: '#54786D', fontSize: 11, lineHeight: 16 }}>
              {adherencePercent !== null
                ? [care?.adherenceSummary?.label, care?.adherenceSummary?.period].filter(Boolean).join(' · ') || 'Based on your clinic-recorded adherence data'
                : 'Adherence data will appear when your care team has enough recorded information.'}
            </Text>
          </View>
          <View style={{ width: 54, height: 54, borderRadius: 27, borderWidth: 5, borderColor: '#C5E2D5', alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="pulse" size={23} color={colors.primary} />
          </View>
        </View>
        <View style={styles.progressTrack}>{adherencePercent !== null ? <View style={[styles.progressFill, { width: `${adherencePercent}%`, backgroundColor: colors.primaryDark }]} /> : null}</View>
      </Card>

      <Card style={{ gap: 12 }}>
        <View style={styles.spread}>
          <View style={{ gap: 3 }}><Text style={styles.label}>CARE-PLAN PROGRESS</Text><Text style={{ color: colors.text, fontSize: 22, fontWeight: '800' }}>{carePercent === null ? '—' : `${carePercent}%`}</Text></View>
          <StatusPill label={care?.plan?.status === 'ACTIVE' ? 'Active plan' : care?.plan ? 'In progress' : 'No active plan'} tone={care?.plan ? 'green' : 'blue'} />
        </View>
        <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${carePercent ?? 0}%` }]} /></View>
        <View style={styles.spread}><Text style={styles.muted}>{taskCountsAvailable ? `${completed} of ${total} care-plan tasks completed` : 'Care-plan progress not available'}</Text><Text style={styles.muted}>{niceCondition(care?.plan?.condition)}</Text></View>
      </Card>

      <View style={{ gap: 10 }}>
        <SectionTitle title="Latest health readings" />
        <View style={styles.statGrid}>
          <View style={styles.statCard}>
            <View style={styles.row}><View style={styles.iconBadge}><Ionicons name="heart-outline" size={18} color={colors.primary} /></View></View>
            <Text style={styles.statLabel}>Blood pressure</Text>
            <Text style={styles.statValue}>{latestVitals?.bloodPressure?.systolic != null && latestVitals?.bloodPressure?.diastolic != null ? `${latestVitals.bloodPressure.systolic}/${latestVitals.bloodPressure.diastolic}` : '—'}</Text>
            <Text style={styles.statLabel}>mmHg · {latestVitals?.recordedAt ? formatDate(latestVitals.recordedAt) : 'No reading'}</Text>
          </View>
          <View style={styles.statCard}>
            <View style={styles.row}><View style={[styles.iconBadge, styles.blueBadge]}><Ionicons name="scale-outline" size={18} color={colors.blue} /></View></View>
            <Text style={styles.statLabel}>Weight</Text>
            <Text style={styles.statValue}>{latestVitals?.weightKg != null ? `${latestVitals.weightKg}` : '—'}</Text>
            <Text style={styles.statLabel}>kg · {latestVitals?.recordedAt ? formatDate(latestVitals.recordedAt) : 'No reading'}</Text>
          </View>
          <View style={styles.statCard}>
            <View style={styles.row}><View style={[styles.iconBadge, styles.amberBadge]}><Ionicons name="pulse-outline" size={18} color={colors.amber} /></View></View>
            <Text style={styles.statLabel}>Heart rate</Text>
            <Text style={styles.statValue}>{latestVitals?.bloodPressure?.pulse ?? latestVitals?.pulse ?? '—'}</Text>
            <Text style={styles.statLabel}>bpm · latest available</Text>
          </View>
          <View style={styles.statCard}>
            <View style={styles.row}><View style={styles.iconBadge}><Ionicons name="checkbox-outline" size={18} color={colors.primary} /></View></View>
            <Text style={styles.statLabel}>Upcoming tasks</Text>
            <Text style={styles.statValue}>{care?.pendingTasks?.length ?? '—'}</Text>
            <Text style={styles.statLabel}>Pending in your care plan</Text>
          </View>
        </View>
      </View>

      <View style={{ gap: 10 }}>
        <SectionTitle title="Upcoming tasks & goals" />
        <Card style={{ paddingVertical: 4 }}>
          {(care?.pendingTasks ?? []).filter((task) => task.status !== 'COMPLETED').slice(0, 4).map((task) => (
            <View key={task._id} style={styles.taskRow}>
              <View style={styles.iconBadge}><Ionicons name="ellipse-outline" size={17} color={colors.primary} /></View>
              <View style={{ flex: 1 }}><Text style={styles.taskTitle}>{task.title}</Text><Text style={styles.taskMeta}>{task.dueAt ? `Due ${formatDate(task.dueAt)}` : 'Upcoming care task'}</Text></View>
              <Ionicons name="chevron-forward" size={17} color={colors.muted} />
            </View>
          ))}
          {!care?.pendingTasks?.length ? <EmptyState title="You're up to date" detail="There are no pending care-plan tasks right now." /> : null}
          {care?.plan?.goals?.length ? <View style={{ paddingTop: 12, gap: 9 }}>
            <Text style={styles.label}>YOUR GOALS</Text>
            {care.plan.goals.slice(0, 3).map((goal, index) => <View key={`${goal.title}-${index}`} style={styles.row}><Ionicons name="flag-outline" size={15} color={colors.primary} /><Text style={{ color: colors.text, fontSize: 12, marginLeft: 8, flex: 1 }}>{goal.title}{goal.target ? ` · ${goal.target}` : ''}</Text></View>)}
          </View> : null}
        </Card>
      </View>

      <View style={{ gap: 10 }}>
        <SectionTitle title="Next appointment" action="View all" onAction={() => router.push('/(tabs)/appointments')} />
        <Card style={{ gap: 10 }}>
          {nextAppointment ? <>
            <View style={styles.spread}><Text style={styles.taskTitle}>{nextAppointment.reason || (nextAppointment.type === 'LAB_REVIEW' ? 'Laboratory review' : 'Clinic follow-up')}</Text><StatusPill label={nextAppointment.status.replaceAll('_', ' ')} tone="green" /></View>
            <View style={styles.row}><Ionicons name="calendar-outline" color={colors.primary} size={17} /><Text style={{ color: colors.text, fontSize: 13, fontWeight: '700', marginLeft: 8 }}>{formatDateTime(nextAppointment.startsAt)}</Text></View>
          </> : <EmptyState title="No upcoming appointment" detail="You can request an appointment with your clinic." icon="calendar-outline" />}
          <PressableBook onPress={() => router.push('/(tabs)/appointments/book')} />
        </Card>
      </View>
    </Screen>
  );
}

function PressableBook({ onPress }: { onPress: () => void }) {
  return <View style={{ marginTop: 2 }}><Text onPress={onPress} style={{ color: colors.primary, fontSize: 12, fontWeight: '800' }}>Request an appointment  →</Text></View>;
}
