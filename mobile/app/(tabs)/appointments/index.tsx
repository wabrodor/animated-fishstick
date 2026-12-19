import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useAuth } from '../../../src/auth/AuthProvider';
import { getPatientAppointments, getPatientMe } from '../../../src/api/patient';
import type { Appointment } from '../../../src/api/types';
import { useContactClinic } from '../../../src/context/ContactClinicContext';
import { Screen } from '../../../src/components/Screen';
import { Card, EmptyState, ErrorBox, formatDateTime, Loading, PrimaryButton, StatusPill } from '../../../src/components/Ui';
import { colors } from '../../../src/theme/colors';
import { styles } from '../../../src/theme/styles';

function tone(status: string): 'green' | 'blue' | 'amber' | 'red' {
  if (status === 'SCHEDULED' || status === 'COMPLETED') return 'green';
  if (status === 'NEEDS_RESCHEDULE' || status === 'REQUESTED') return 'amber';
  if (status === 'CANCELLED' || status === 'NO_SHOW') return 'red';
  return 'blue';
}

export default function AppointmentsScreen() {
  const { token } = useAuth();
  const { setContact } = useContactClinic();
  const router = useRouter();
  const [items, setItems] = useState<Appointment[]>([]);
  const [busy, setBusy] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (refresh = false) => {
    if (!token) return;
    if (refresh) setRefreshing(true); else setBusy(true);
    setError('');
    try {
      const me = await getPatientMe(token);
      const clinic = me.clinicContact ?? me.patient?.clinicContact;
      if (clinic) setContact({ phone: clinic.phone, whatsapp: clinic.whatsapp, clinicName: clinic.name });
      if (!me.patient?._id) throw new Error('Your patient record could not be found. Contact your clinic.');
      const data = await getPatientAppointments(me.patient._id, token);
      setItems(data.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()));
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load appointments.'); }
    finally { setBusy(false); setRefreshing(false); }
  }, [token, setContact]);

  useEffect(() => { void load(); }, [load]);
  const now = Date.now();
  const upcoming = items.filter((item) => new Date(item.startsAt).getTime() >= now && !['CANCELLED', 'COMPLETED', 'NO_SHOW'].includes(item.status));
  const past = items.filter((item) => !upcoming.includes(item));

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />}>
      <View style={{ gap: 5 }}><Text style={styles.label}>YOUR CLINIC VISITS</Text><Text style={styles.heading}>Appointments</Text><Text style={styles.subheading}>View your upcoming visits or request a new appointment.</Text></View>
      <PrimaryButton label="Request an appointment" onPress={() => router.push('/(tabs)/appointments/book')} icon="calendar-outline" />
      <ErrorBox message={error} />
      {busy ? <Loading label="Loading your appointments…" /> : <>
        <View style={{ gap: 10 }}>
          <Text style={styles.sectionTitle}>Upcoming</Text>
          {upcoming.length ? upcoming.map((item) => <AppointmentCard key={item._id} item={item} />) : <Card><EmptyState title="No upcoming appointments" detail="When your clinic schedules a visit, it will appear here." icon="calendar-outline" /></Card>}
        </View>
        {past.length ? <View style={{ gap: 10 }}><Text style={styles.sectionTitle}>Previous appointments</Text>{past.slice(0, 8).map((item) => <AppointmentCard key={item._id} item={item} />)}</View> : null}
      </>}
    </Screen>
  );
}

function AppointmentCard({ item }: { item: Appointment }) {
  const label = item.reason || (item.type === 'LAB_REVIEW' ? 'Laboratory review' : item.type === 'GENERAL' ? 'Clinic appointment' : 'Follow-up visit');
  return <Card style={{ gap: 11 }}>
    <View style={styles.spread}><Text style={styles.taskTitle}>{label}</Text><StatusPill label={item.status === 'REQUESTED' ? 'Awaiting clinic confirmation' : item.status.replaceAll('_', ' ')} tone={tone(item.status)} /></View>
    <View style={styles.row}><Ionicons name="calendar-outline" size={17} color={colors.primary} /><Text style={{ color: colors.text, fontSize: 13, fontWeight: '700', marginLeft: 8 }}>{formatDateTime(item.startsAt)}</Text></View>
    {item.endsAt ? <Text style={styles.muted}>Until {new Date(item.endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text> : null}
  </Card>;
}
