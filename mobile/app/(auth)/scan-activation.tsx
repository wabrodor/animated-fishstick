import React, { useState } from 'react';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../../src/theme/colors';

const QR_PREFIX = 'APEXCARE-ACTIVATE';

export default function ScanActivationScreen() {
  const router = useRouter();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);
  const [error, setError] = useState('');

  function onBarcodeScanned(result: BarcodeScanningResult) {
    if (scanned) return;
    const [prefix, activationId, activationCode, ...extra] = result.data.split('|');
    const validId = /^\d{8}$/.test(activationId || '') || /^APX-P-[A-F0-9]{24}$/i.test(activationId || '') || /^APX-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{2}$/i.test(activationId || '');
    const validCode = /^\d{10}$/.test(activationCode || '') || /^\d{8}$/.test(activationCode || '') || /^[A-HJ-NP-Z2-9]{8}$/i.test(activationCode || '') || /^[A-Z0-9_-]{12}$/i.test(activationCode || '');
    if (prefix !== QR_PREFIX || !validId || !validCode || extra.length) {
      setError('This QR code is not a valid ApexCare patient activation card. Try again.');
      return;
    }
    setScanned(true);
    router.replace({ pathname: '/(auth)/login', params: { flow: 'activate', activationId, activationCode } } as never);
  }

  if (!permission) return <View style={styles.center}><Text style={styles.text}>Checking camera permission…</Text></View>;
  if (!permission.granted) return <View style={styles.center}><Text style={styles.title}>Camera access needed</Text><Text style={styles.text}>Allow camera access to scan your ApexCare activation card.</Text><Pressable style={styles.button} onPress={() => void requestPermission()}><Text style={styles.buttonText}>Allow camera</Text></Pressable><Pressable onPress={() => router.back()}><Text style={styles.link}>Back</Text></Pressable></View>;

  return <View style={styles.page}>
    <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={scanned ? undefined : onBarcodeScanned} />
    <View style={styles.overlay}>
      <Text style={styles.title}>Scan activation card</Text>
      <Text style={styles.text}>Place the QR code inside the camera view.</Text>
      <View style={styles.scanFrame} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable style={styles.button} onPress={() => router.back()}><Text style={styles.buttonText}>Cancel</Text></Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#000' },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'space-between', paddingVertical: 64, paddingHorizontal: 24, backgroundColor: 'rgba(0,0,0,0.28)' },
  center: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 16 },
  title: { color: '#fff', fontSize: 22, fontWeight: '800', textAlign: 'center' },
  text: { color: '#fff', fontSize: 15, textAlign: 'center' },
  scanFrame: { width: 260, height: 260, borderColor: '#fff', borderWidth: 3, borderRadius: 22, backgroundColor: 'transparent' },
  button: { backgroundColor: colors.primary, borderRadius: 12, paddingHorizontal: 28, paddingVertical: 13 },
  buttonText: { color: '#fff', fontWeight: '800' },
  link: { color: colors.primary, fontWeight: '700' },
  error: { color: '#fff', backgroundColor: '#9b1c1c', padding: 10, borderRadius: 8, textAlign: 'center' },
});
