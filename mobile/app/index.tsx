import React from 'react';
import { Redirect } from 'expo-router';
import { useAuth } from '../src/auth/AuthProvider';
import { Loading } from '../src/components/Ui';

export default function Index() {
  const { token, ready } = useAuth();
  if (!ready) return <Loading label="Starting ApexCare…" />;
  return <Redirect href={token ? '/(tabs)' : '/(auth)/login'} />;
}
