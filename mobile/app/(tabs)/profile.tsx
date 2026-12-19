import React, { useCallback, useEffect, useState } from 'react';
import { Alert, RefreshControl, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { getPatientMe, updatePatientCommunicationPreferences } from '../../src/api/patient';
import type { PatientCommunicationPreferences, PatientMeResponse } from '../../src/api/types';
import { useContactClinic } from '../../src/context/ContactClinicContext';
import { Screen } from '../../src/components/Screen';
import { Card, EmptyState, ErrorBox, Loading } from '../../src/components/Ui';
import { colors } from '../../src/theme/colors';
import { styles } from '../../src/theme/styles';

function displayName(patient?: PatientMeResponse['patient']) {
  if (!patient?.name) return 'Patient';
  if (typeof patient.name === 'string') return patient.name;
  return [patient.name.first, patient.name.last].filter(Boolean).join(' ') || 'Patient';
}

export default function ProfileScreen() {
  const { token, logout, user } = useAuth();
  const { setContact } = useContactClinic();
  const router = useRouter();
  const [data, setData] = useState<PatientMeResponse | null>(null);
  const [busy, setBusy] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [preferences, setPreferences] = useState<PatientCommunicationPreferences>({ phoneCalls: false, whatsappMessages: false, appNotifications: false });
  const [savingPreference, setSavingPreference] = useState<keyof Pick<PatientCommunicationPreferences, 'phoneCalls' | 'whatsappMessages' | 'appNotifications'> | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (!token) return;
    if (refresh) setRefreshing(true); else setBusy(true);
    setError('');
    try {
      const result = await getPatientMe(token);
      setData(result);
      setPreferences(result.patient.communicationPreferences ?? { phoneCalls: false, whatsappMessages: false, appNotifications: false });
      const clinic = result.clinicContact ?? result.patient?.clinicContact;
      if (clinic) setContact({ phone: clinic.phone, whatsapp: clinic.whatsapp, clinicName: clinic.name });
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load your profile.'); }
    finally { setBusy(false); setRefreshing(false); }
  }, [token, setContact]);

  useEffect(() => { void load(); }, [load]);

  async function updatePreference(key: keyof Pick<PatientCommunicationPreferences, 'phoneCalls' | 'whatsappMessages' | 'appNotifications'>, value: boolean) {
    if (!token || savingPreference) return;
    const previous = preferences;
    const next = { ...preferences, [key]: value };
    setPreferences(next); setSavingPreference(key); setError('');
    try {
      const result = await updatePatientCommunicationPreferences(token, next);
      setPreferences(result.communicationPreferences);
      if (result.whatsappBlockedReason) {
        Alert.alert('WhatsApp unavailable', result.whatsappBlockedReason === 'WHATSAPP_NUMBER_OPTED_OUT'
          ? 'This WhatsApp number has opted out. ApexCare will use manual follow-up unless the patient re-enables WhatsApp through an eligible consent process.'
          : result.whatsappBlockedReason === 'WHATSAPP_NUMBER_REQUIRED'
            ? 'Ask your clinic to add a WhatsApp number before enabling WhatsApp reminders.'
            : 'The WhatsApp number on your record is invalid. Please contact your clinic.');
      }
    } catch (cause) {
      setPreferences(previous);
      setError(cause instanceof Error ? cause.message : 'Could not update communication preferences.');
    } finally { setSavingPreference(null); }
  }

  async function confirmSignOut() {
    Alert.alert('Sign out?', 'You will need to sign in again to view your health information.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: async () => { await logout(); router.replace('/(auth)/login'); } },
    ]);
  }

  const patient = data?.patient;
  if (busy && !data) return <Screen><Loading label="Loading your profile…" /></Screen>;

  return <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />}>
    <View style={{ gap: 5 }}><Text style={styles.label}>YOUR ACCOUNT</Text><Text style={styles.heading}>Profile</Text><Text style={styles.subheading}>Your personal details linked to ApexCare.</Text></View>
    <ErrorBox message={error} />
    {patient ? <>
      <Card style={{ gap: 10 }}>
        <View style={[styles.row, { gap: 12 }]}>
          <View style={{ width: 52, height: 52, borderRadius: 18, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="person" size={24} color={colors.primary} /></View>
          <View style={{ flex: 1, gap: 3 }}><Text style={{ color: colors.text, fontWeight: '800', fontSize: 17 }}>{displayName(patient)}</Text><Text style={styles.muted}>{data?.account?.email || user?.email || 'ApexCare patient'}</Text></View>
        </View>
        <View style={styles.divider} />
        <ProfileRow label="Patient ID" value={patient.medicalRecordNumber} />
        <ProfileRow label="Phone" value={patient.phone} />
        <ProfileRow label="WhatsApp" value={patient.whatsapp} />
        <ProfileRow label="Preferred language" value={patient.preferredLanguage} />
        <ProfileRow label="Date of birth" value={patient.dateOfBirth ? new Date(patient.dateOfBirth).toLocaleDateString() : undefined} />
      </Card>
      <Card style={{ gap: 12 }}>
        <Text style={{ color: colors.text, fontSize: 14, fontWeight: '800' }}>Communication preferences</Text>
        <PreferenceRow label="Clinic phone calls" detail="Your clinic may call you for follow-up." value={preferences.phoneCalls} disabled={savingPreference !== null} onChange={(value) => void updatePreference('phoneCalls', value)} />
        <PreferenceRow label="WhatsApp reminders" detail="Requires your consent and a number that has not opted out." value={preferences.whatsappMessages} disabled={savingPreference !== null} onChange={(value) => void updatePreference('whatsappMessages', value)} />
        <PreferenceRow label="ApexCare app notifications" detail="Care reminders appear inside the patient app." value={preferences.appNotifications} disabled={savingPreference !== null} onChange={(value) => void updatePreference('appNotifications', value)} />
      </Card>
      <Card style={{ gap: 8 }}>
        <View style={styles.row}><Ionicons name="lock-closed-outline" size={17} color={colors.primary} /><Text style={{ color: colors.text, fontSize: 13, fontWeight: '800', marginLeft: 8 }}>Private care space</Text></View>
        <Text style={styles.muted}>Your patient information is shown from your clinic record. Contact your clinic if any detail needs correction.</Text>
      </Card>
      <Text onPress={confirmSignOut} style={{ color: colors.red, fontSize: 13, fontWeight: '800', textAlign: 'center', paddingVertical: 12 }}>Sign out</Text>
    </> : <Card><EmptyState title="Profile unavailable" detail="We couldn't find your patient record. Please contact your clinic." icon="person-circle-outline" /></Card>}
  </Screen>;
}

function PreferenceRow({ label, detail, value, disabled, onChange }: { label: string; detail: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return <View style={[styles.spread, { alignItems: 'center', gap: 10 }]}><View style={{ flex: 1, gap: 3 }}><Text style={{ color: colors.text, fontSize: 12, fontWeight: '700' }}>{label}</Text><Text style={styles.muted}>{detail}</Text></View><Switch value={value} disabled={disabled} onValueChange={onChange} trackColor={{ false: colors.border, true: colors.primarySoft }} thumbColor={value ? colors.primary : colors.muted} /></View>;
}

function ProfileRow({ label, value }: { label: string; value?: string }) {
  return <View style={styles.spread}><Text style={styles.muted}>{label}</Text><Text style={{ color: value ? colors.text : colors.muted, fontSize: 12, fontWeight: '700', maxWidth: '58%', textAlign: 'right' }}>{value || 'Not provided'}</Text></View>;
}
