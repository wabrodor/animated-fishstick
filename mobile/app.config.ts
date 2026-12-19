import type { ExpoConfig } from 'expo/config';

const isProduction = process.env.APP_ENV === 'production';

const config: ExpoConfig = {
  name: 'ApexCare Patient',
  slug: 'apexcare-patient-mobile',
  scheme: 'apexcarepatient',
  version: '1.0.0',
  orientation: 'portrait',
  android: {
    package: 'in.apexcare.patient',
    // Development may use a local HTTP API. Production must use HTTPS.
    usesCleartextTraffic: !isProduction,
    softwareKeyboardLayoutMode: 'resize',
  },
  userInterfaceStyle: 'light',
  plugins: ['expo-router', 'expo-secure-store', 'expo-camera'],
  ios: { bundleIdentifier: 'in.apexcare.patient' },
  extra: {
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? '',
    clinicPhone: process.env.EXPO_PUBLIC_CLINIC_PHONE ?? '',
    clinicWhatsApp: process.env.EXPO_PUBLIC_CLINIC_WHATSAPP ?? '',
  },
};

export default config;
