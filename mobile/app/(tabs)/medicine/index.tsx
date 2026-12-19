import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useAuth } from '../../../src/auth/AuthProvider';
import { Screen } from '../../../src/components/Screen';
import { Card, ErrorBox, PrimaryButton, StatusPill } from '../../../src/components/Ui';
import { colors } from '../../../src/theme/colors';
import { styles } from '../../../src/theme/styles';
import { getMedicationDocumentRequests, uploadMedicationDocument, type MedicationDocumentRequest } from '../../../src/api/patient';

type DocumentType = 'CURRENT_PRESCRIPTION' | 'PREVIOUS_PRESCRIPTION' | 'MEDICINE_PACKAGING';
const documentOptions: Array<{ value: DocumentType; label: string; detail: string }> = [
  { value: 'CURRENT_PRESCRIPTION', label: 'Current prescription', detail: 'Your latest prescription from a doctor.' },
  { value: 'PREVIOUS_PRESCRIPTION', label: 'Previous prescription', detail: 'An older prescription that may help complete your medication history.' },
  { value: 'MEDICINE_PACKAGING', label: 'Medicine strip or packaging', detail: 'A clear photo showing the medicine name and strength.' },
];

export default function MedicineScreen() {
  const { token } = useAuth();
  const [documentType, setDocumentType] = useState<DocumentType>('PREVIOUS_PRESCRIPTION');
  const [image, setImage] = useState<{ base64: string; uri: string; fileName: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [requests, setRequests] = useState<MedicationDocumentRequest[]>([]);
  const [selectedRequestId, setSelectedRequestId] = useState<string | undefined>();

  const loadRequests = useCallback(async () => {
    if (!token) return;
    try {
      const items = await getMedicationDocumentRequests(token);
      setRequests(items);
      const active = items.find((item) => item.status === 'REQUESTED' || item.status === 'NOTIFIED');
      setSelectedRequestId(active?.id);
      if (active?.requestedTypes?.length) setDocumentType(active.requestedTypes[0]);
    } catch {
      // Upload remains available for voluntary submissions if request retrieval is unavailable.
    }
  }, [token]);

  useEffect(() => { void loadRequests(); }, [loadRequests]);

  async function chooseImage(fromCamera: boolean) {
    setError(''); setSuccess(false);
    const permission = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) { setError(fromCamera ? 'Allow camera access to take a photo.' : 'Allow photo-library access to choose an image.'); return; }
    const result = fromCamera
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], base64: true, quality: 0.7 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.7 });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    if (!asset.base64) { setError('Could not read this image. Please choose another photo.'); return; }
    const mime = asset.mimeType === 'image/png' ? 'image/png' : asset.mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';
    setImage({ base64: asset.base64, uri: asset.uri, fileName: asset.fileName || `medication-document.${mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'}`, mimeType: mime });
  }

  async function submit() {
    if (!token || !image) return;
    setBusy(true); setError(''); setSuccess(false);
    try {
      await uploadMedicationDocument(token, { documentType, fileName: image.fileName, mimeType: image.mimeType, imageBase64: image.base64, patientNote: note.trim() || undefined, requestId: selectedRequestId });
      setSuccess(true); setImage(null); setNote(''); await loadRequests();
      Alert.alert('Document submitted', 'Your document has been sent to your ApexCare care team for review.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to upload this document. Please try again.'); }
    finally { setBusy(false); }
  }

  return <Screen>
    <View style={{ gap: 5 }}>
      <Text style={styles.label}>MEDICATION RECORDS</Text>
      <Text style={styles.heading}>Medication documents</Text>
      <Text style={styles.subheading}>Share prescriptions or medicine photos with your ApexCare care team to help complete your medication history.</Text>
    </View>
    {requests.filter((item) => item.status === 'REQUESTED' || item.status === 'NOTIFIED').map((item) => (
      <Card key={item.id} style={{ gap: 8 }}>
        <Text style={styles.sectionTitle}>Your care team requested documents</Text>
        <Text style={styles.subheading}>Please upload: {item.requestedTypes.map((type) => type.replaceAll('_', ' ').toLowerCase()).join(', ')}.</Text>
        <PrimaryButton label={selectedRequestId === item.id ? 'Selected request' : 'Upload for this request'} icon="cloud-upload-outline" onPress={() => { setSelectedRequestId(item.id); setDocumentType(item.requestedTypes[0]); }} />
      </Card>
    ))}
    <Card style={{ gap: 10 }}>
      <View style={styles.row}><StatusPill label="Optional upload" tone="blue" /></View>
      <Text style={styles.sectionTitle}>What would you like to upload?</Text>
      {documentOptions.map((option) => {
        const selected = documentType === option.value;
        return <Text key={option.value} onPress={() => { setDocumentType(option.value); if (selectedRequestId && !requests.find((item) => item.id === selectedRequestId)?.requestedTypes.includes(option.value)) setSelectedRequestId(undefined); }} style={{ borderWidth: 1, borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.primarySoft : colors.surface, borderRadius: 13, padding: 12, color: colors.text, fontWeight: '700' }}>
          {selected ? '●  ' : '○  '}{option.label}{'\n'}<Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: '400' }}>{option.detail}</Text>
        </Text>;
      })}
      <View style={{ gap: 9 }}>
        <PrimaryButton label="Choose from photos" icon="images-outline" onPress={() => void chooseImage(false)} />
        <PrimaryButton label="Take a photo" icon="camera-outline" onPress={() => void chooseImage(true)} />
      </View>
      {image ? <View style={{ gap: 8 }}><Image source={{ uri: image.uri }} style={{ width: '100%', height: 210, borderRadius: 14, backgroundColor: colors.surfaceSoft }} resizeMode="contain" /><Text style={styles.taskMeta}>{image.fileName}</Text><Text onPress={() => setImage(null)} style={{ color: colors.red, fontWeight: '700', fontSize: 12 }}>Remove photo</Text></View> : null}
      <View style={styles.field}><Text style={styles.inputLabel}>Note for your care team (optional)</Text><TextInput value={note} onChangeText={setNote} placeholder="For example: I stopped taking this medicine last year." placeholderTextColor={colors.muted} multiline maxLength={500} style={[styles.input, { minHeight: 82, paddingTop: 12, textAlignVertical: 'top' }]} /></View>
      <ErrorBox message={error} />
      {success ? <View style={styles.noticeBox}><Text style={styles.noticeText}>Document submitted. Your care team will review it.</Text></View> : null}
      <PrimaryButton label="Submit document" icon="cloud-upload-outline" onPress={() => void submit()} loading={busy} disabled={!image || !token} />
    </Card>
    <Card style={{ gap: 7 }}>
      <Text style={styles.sectionTitle}>Before you upload</Text>
      <Text style={styles.muted}>• Make sure the medicine name and strength are readable.</Text>
      <Text style={styles.muted}>• You do not need to upload your current prescription again if your clinic has already uploaded it.</Text>
      <Text style={styles.muted}>• Uploading a photo does not change your active medication list or prescription. Your clinician will review the information.</Text>
      <Text style={styles.muted}>• Do not stop or change a medicine based only on an uploaded document.</Text>
    </Card>
  </Screen>;
}
