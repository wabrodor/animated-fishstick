import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useAuth } from '../../../src/auth/AuthProvider';
import { getLabDocuments, getPatientMe } from '../../../src/api/patient';
import type { LabDocument } from '../../../src/api/types';
import { useContactClinic } from '../../../src/context/ContactClinicContext';
import { Screen } from '../../../src/components/Screen';
import { Card, EmptyState, ErrorBox, formatDate, Loading, StatusPill } from '../../../src/components/Ui';
import { colors } from '../../../src/theme/colors';
import { styles } from '../../../src/theme/styles';

function statusLabel(document: LabDocument) {
  if (document.interpretationStatus === 'COMPLETED') return 'Clinician review ready';
  if (document.structuringStatus === 'COMPLETED') return 'Results available';
  if (document.extractionStatus === 'COMPLETED') return 'Processing results';
  return document.status?.replaceAll('_', ' ') || 'Uploaded';
}
function statusTone(document: LabDocument): 'green' | 'blue' | 'amber' {
  if (document.interpretationStatus === 'COMPLETED') return 'green';
  if (document.structuringStatus === 'COMPLETED' || document.extractionStatus === 'COMPLETED') return 'blue';
  return 'amber';
}

export default function ReportsScreen() {
  const { token } = useAuth();
  const { setContact } = useContactClinic();
  const router = useRouter();
  const [documents, setDocuments] = useState<LabDocument[]>([]);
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
      const rows = await getLabDocuments(me.patient._id, token);
      setDocuments(rows.sort((a, b) => new Date(b.uploadedAt ?? b.createdAt ?? 0).getTime() - new Date(a.uploadedAt ?? a.createdAt ?? 0).getTime()));
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load your lab reports.'); }
    finally { setBusy(false); setRefreshing(false); }
  }, [token, setContact]);

  useEffect(() => { void load(); }, [load]);

  return <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />}>
    <View style={{ gap: 5 }}><Text style={styles.label}>YOUR HEALTH RECORDS</Text><Text style={styles.heading}>Lab reports</Text><Text style={styles.subheading}>Reports uploaded by your clinic and results approved for you to view.</Text></View>
    <ErrorBox message={error} />
    {busy ? <Loading label="Loading your reports…" /> : documents.length ? documents.map((document) => (
      <Card key={document._id} style={{ gap: 10 }}>
        <View style={styles.spread}>
          <View style={[styles.iconBadge, styles.blueBadge]}><Ionicons name="document-text-outline" size={19} color={colors.blue} /></View>
          <StatusPill label={statusLabel(document)} tone={statusTone(document)} />
        </View>
        <View style={{ gap: 3 }}><Text style={styles.taskTitle}>{document.fileName || 'Laboratory report'}</Text><Text style={styles.taskMeta}>Uploaded {formatDate(document.uploadedAt ?? document.createdAt)}</Text></View>
        <Text onPress={() => router.push({ pathname: '/(tabs)/reports/[documentId]', params: { documentId: document._id } })} style={{ color: colors.primary, fontWeight: '800', fontSize: 12 }}>View report details  →</Text>
      </Card>
    )) : <Card><EmptyState title="No lab reports yet" detail="When your clinic uploads a laboratory report, it will appear here." icon="document-text-outline" /></Card>}
  </Screen>;
}
