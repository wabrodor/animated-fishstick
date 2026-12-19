import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../../src/auth/AuthProvider';
import { getLabInterpretation, getLabResults, getPatientMe } from '../../../src/api/patient';
import type { LabInterpretation, LabResult } from '../../../src/api/types';
import { DetailHeader } from '../../../src/components/DetailHeader';
import { Card, EmptyState, ErrorBox, Loading, StatusPill, formatDate } from '../../../src/components/Ui';
import { colors } from '../../../src/theme/colors';
import { styles } from '../../../src/theme/styles';

export default function ReportDetailScreen() {
  const { documentId } = useLocalSearchParams<{ documentId: string }>();
  const { token } = useAuth();
  const [results, setResults] = useState<LabResult[]>([]);
  const [interpretation, setInterpretation] = useState<LabInterpretation | null>(null);
  const [reportDate, setReportDate] = useState<string | undefined>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!token || !documentId) return;
    setBusy(true); setError('');
    try {
      const me = await getPatientMe(token);
      const patientId = me.patient?._id;
      if (!patientId) throw new Error('Your patient record could not be found.');
      const [resultOutcome, interpretationOutcome] = await Promise.allSettled([
        getLabResults(patientId, documentId, token), getLabInterpretation(patientId, documentId, token),
      ]);
      if (resultOutcome.status === 'fulfilled') {
        setResults(resultOutcome.value.results ?? []);
        setReportDate(resultOutcome.value.document?.createdAt);
      } else setError(resultOutcome.reason instanceof Error ? resultOutcome.reason.message : 'Unable to load report values.');
      if (interpretationOutcome.status === 'fulfilled') setInterpretation(interpretationOutcome.value);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to open this report.'); }
    finally { setBusy(false); }
  }, [token, documentId]);

  useEffect(() => { void load(); }, [load]);
  const visibleResults = results.filter((result) => result.reviewStatus === 'VERIFIED');
  const approvedSummary = interpretation && ['APPROVED', 'MODIFIED'].includes(interpretation.clinicianReviewStatus ?? '')
    ? interpretation.patientApprovedSummary
    : undefined;

  return <View style={styles.page}>
    <DetailHeader title="Report details" />
    <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
      <View style={{ gap: 5 }}><Text style={styles.label}>LABORATORY REPORT</Text><Text style={styles.heading}>Your results</Text><Text style={styles.subheading}>{reportDate ? `Report date · ${formatDate(reportDate)}` : 'Results shared by your clinic.'}</Text></View>
      <ErrorBox message={error} />
      {busy ? <Loading label="Loading verified results…" /> : <>
        {approvedSummary ? <Card style={{ backgroundColor: colors.primarySoft, borderColor: '#D7EAE1', gap: 8 }}>
          <View style={styles.row}><Ionicons name="checkmark-circle" size={18} color={colors.primary} /><Text style={{ color: colors.primaryDark, fontSize: 12, fontWeight: '800', marginLeft: 7 }}>Reviewed by your clinical team</Text></View>
          <Text style={{ color: colors.text, fontSize: 13, lineHeight: 20 }}>{approvedSummary}</Text>
        </Card> : <Card><EmptyState title="Clinical explanation not available yet" detail="Your clinic will share a patient-friendly explanation after the clinician reviews the report." icon="time-outline" /></Card>}
        <View style={{ gap: 10 }}><View style={styles.spread}><Text style={styles.sectionTitle}>Verified results</Text><StatusPill label={`${visibleResults.length} verified`} tone={visibleResults.length ? 'green' : 'amber'} /></View>
          {visibleResults.length ? visibleResults.map((result) => <Card key={result._id} style={{ gap: 8 }}>
            <View style={styles.spread}><Text style={styles.taskTitle}>{result.testName}</Text><StatusPill label={result.abnormalFlag || 'REVIEWED'} tone={result.abnormalFlag === 'HIGH' || result.abnormalFlag === 'LOW' ? 'amber' : result.abnormalFlag === 'NORMAL' ? 'green' : 'blue'} /></View>
            <View style={styles.row}><Text style={{ color: colors.text, fontSize: 22, fontWeight: '800' }}>{result.valueText}</Text><Text style={{ color: colors.textSecondary, fontSize: 12, marginLeft: 7 }}>{result.unit || ''}</Text></View>
            {result.referenceRangeText ? <Text style={styles.muted}>Reference range: {result.referenceRangeText}</Text> : null}
          </Card>) : <Card><EmptyState title="No verified values available" detail="Results will appear here after the clinic verifies them. Unverified AI extractions are not shown." icon="document-text-outline" /></Card>}
        </View>
      </>}
    </ScrollView>
  </View>;
}
