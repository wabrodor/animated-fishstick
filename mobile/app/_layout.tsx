import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';
import { ContactClinicProvider } from '../src/context/ContactClinicContext';
import { colors } from '../src/theme/colors';

function NavigationGuard() {
  const { token, ready } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    const inAuth = segments[0] === '(auth)';
    const atRoot = segments.length === 0;
    if (!token && !inAuth && !atRoot) router.replace('/(auth)/login');
    else if (token && (inAuth || atRoot)) router.replace('/(tabs)');
  }, [token, ready, segments, router]);

  if (!ready) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}><ActivityIndicator color={colors.primary} /></View>;
  }
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, animation: 'fade' }}>
    <Stack.Screen name="index" />
    <Stack.Screen name="(auth)" />
    <Stack.Screen name="(tabs)" />
  </Stack>;
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <ContactClinicProvider>
        <StatusBar style="dark" />
        <NavigationGuard />
      </ContactClinicProvider>
    </AuthProvider>
  );
}
