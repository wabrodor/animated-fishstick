import React, { useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../../src/auth/AuthProvider';
import { getPatientMe, requestAppointment } from '../../../src/api/patient';
import { DetailHeader } from '../../../src/components/DetailHeader';
import { ErrorBox, PrimaryButton } from '../../../src/components/Ui';
import { colors } from '../../../src/theme/colors';
import { styles } from '../../../src/theme/styles';

function localDateKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function formatDateLabel(key: string) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
function formatTimeLabel(value: string) {
  const [hour, minute] = value.split(':').map(Number);
  return new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export default function BookAppointmentScreen() {
  const { token } = useAuth();
  const router = useRouter();
  const dateOptions = useMemo(() => Array.from({ length: 30 }, (_, index) => {
    const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() + index); return localDateKey(date);
  }), []);
  const timeOptions = useMemo(() => Array.from({ length: 17 }, (_, index) => {
    const total = index * 30; return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }), []);
  const [date, setDate] = useState(dateOptions[0]);
  const [time, setTime] = useState(() => {
    const now = new Date();
    const rounded = Math.ceil((now.getHours() * 60 + now.getMinutes()) / 30) * 30;
    const minutes = Math.max(9 * 60, rounded);
    return minutes < 24 * 60 ? `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}` : '';
  });
  const [reason, setReason] = useState('Routine follow-up');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const availableTimes = timeOptions.filter((slot) => {
    if (date !== localDateKey(new Date())) return true;
    const [hour, minute] = slot.split(':').map(Number);
    return new Date().getTime() < new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), hour, minute).getTime();
  });

  async function submit() {
    setError('');
    const [year, month, day] = date.split('-').map(Number);
    const [hour, minute] = time.split(':').map(Number);
    const startsAtDate = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (!Number.isFinite(startsAtDate.getTime()) || startsAtDate.getTime() <= Date.now() || startsAtDate.getTime() % (30 * 60 * 1000) !== 0) {
      setError('Choose a future time in a 30-minute slot.'); return;
    }
    if (!token) return;
    setBusy(true);
    try {
      const me = await getPatientMe(token);
      if (!me.patient?._id) throw new Error('Your patient record could not be found. Contact your clinic.');
      await requestAppointment(me.patient._id, token, { startsAt: startsAtDate.toISOString(), type: 'FOLLOW_UP', reason: reason.trim() || 'Patient-requested follow-up' });
      Alert.alert('Request sent to clinic', 'Your preferred date and time have been sent. The appointment will be confirmed only after your clinic accepts the request.', [{ text: 'Done', onPress: () => router.replace('/(tabs)/appointments') }]);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to submit your appointment request.'); }
    finally { setBusy(false); }
  }

  return <View style={styles.page}>
    <DetailHeader title="Request appointment" />
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: 48 }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={{ gap: 5 }}><Text style={styles.label}>APPOINTMENTS</Text><Text style={styles.heading}>Choose a preferred time</Text><Text style={styles.subheading}>Your clinic will review availability and confirm your appointment.</Text></View>
        <View style={styles.field}>
          <Text style={styles.inputLabel}>Preferred date</Text>
          <Text style={{ color: colors.text, fontWeight: '700', fontSize: 15 }}>{formatDateLabel(date)} {new Date(`${date}T00:00:00`).getFullYear()}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 8 }}>
            {dateOptions.map((item) => {
              const selected = item === date;
              return <Pressable key={item} onPress={() => {
                setDate(item);
                const nextTimes = timeOptions.filter((slot) => {
                  if (item !== localDateKey(new Date())) return true;
                  const [hour, minute] = slot.split(':').map(Number);
                  return new Date().getTime() < new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), hour, minute).getTime();
                });
                if (!nextTimes.includes(time)) setTime(nextTimes[0] || '');
              }} style={{ minWidth: 66, paddingVertical: 10, paddingHorizontal: 9, borderRadius: 12, borderWidth: 1, borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.primary : colors.surface, alignItems: 'center' }}>
                <Text style={{ color: selected ? '#fff' : colors.muted, fontSize: 11 }}>{formatDateLabel(item).split(',')[0]}</Text>
                <Text style={{ color: selected ? '#fff' : colors.text, fontWeight: '700', fontSize: 16 }}>{Number(item.slice(-2))}</Text>
                <Text style={{ color: selected ? '#fff' : colors.muted, fontSize: 10 }}>{new Date(`${item}T00:00:00`).toLocaleDateString(undefined, { month: 'short' })}</Text>
              </Pressable>;
            })}
          </ScrollView>
        </View>
        <View style={styles.field}>
          <Text style={styles.inputLabel}>Preferred time</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 6 }}>
            {availableTimes.map((slot) => {
              const selected = slot === time;
              return <Pressable key={slot} onPress={() => setTime(slot)} style={{ paddingVertical: 10, paddingHorizontal: 13, borderRadius: 10, borderWidth: 1, borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.primary : colors.surface }}>
                <Text style={{ color: selected ? '#fff' : colors.text, fontWeight: '600', fontSize: 13 }}>{formatTimeLabel(slot)}</Text>
              </Pressable>;
            })}
          </ScrollView>
          {!availableTimes.length ? <Text style={styles.muted}>No remaining time slots today. Choose another date.</Text> : null}
        </View>
        <View style={styles.field}><Text style={styles.inputLabel}>Reason for visit</Text><TextInput value={reason} onChangeText={setReason} placeholder="Routine follow-up" placeholderTextColor={colors.muted} style={[styles.input, { minHeight: 92, textAlignVertical: 'top', paddingTop: 13 }]} multiline maxLength={250} blurOnSubmit returnKeyType="done" /></View>
        <View style={styles.noticeBox}><Text style={styles.noticeText}>This is a request, not a confirmed booking. Your clinic will confirm or decline the preferred slot. You can track its status under Appointments.</Text></View>
        <ErrorBox message={error} />
        <PrimaryButton label="Send appointment request" onPress={submit} loading={busy} icon="send-outline" />
      </ScrollView>
    </KeyboardAvoidingView>
  </View>;
}
