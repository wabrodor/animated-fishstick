import React from 'react';
import { ScrollView, View, type ScrollViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppHeader } from './AppHeader';
import { styles } from '../theme/styles';

export function Screen({ children, refreshControl, scroll = true }: {
  children: React.ReactNode;
  refreshControl?: ScrollViewProps['refreshControl'];
  scroll?: boolean;
}) {
  return (
    <SafeAreaView style={styles.page} edges={['top']}>
      <AppHeader />
      {scroll ? <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} refreshControl={refreshControl}>{children}</ScrollView> : <View style={{ flex: 1 }}>{children}</View>}
    </SafeAreaView>
  );
}
