import React from 'react';
import { Stack } from 'expo-router';
import { colors } from '../../src/theme/colors';

/**
 * Gives the (auth) route group its own navigator so the root Stack can
 * register `(auth)` as a real nested layout instead of warning that the
 * group has no route entry.
 */
export default function AuthLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
        animation: 'fade',
      }}
    />
  );
}
