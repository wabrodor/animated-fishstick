import React from 'react';
import { Stack } from 'expo-router';
import { colors } from '../../../src/theme/colors';

export default function AppointmentStack() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, animation: 'slide_from_right' }} />;
}
