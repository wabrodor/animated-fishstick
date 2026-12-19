import React from 'react';
import { ActivityIndicator, Pressable, Text, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '../theme/colors';
import { styles } from '../theme/styles';

export function SectionTitle({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return <View style={styles.spread}><Text style={styles.sectionTitle}>{title}</Text>{action && onAction ? <Pressable onPress={onAction}><Text style={styles.sectionLink}>{action}</Text></Pressable> : null}</View>;
}
export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}
export function ErrorBox({ message }: { message: string }) {
  if (!message) return null;
  return <View style={styles.errorBox}><Text style={styles.errorText}>{message}</Text></View>;
}
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <View style={{ paddingVertical: 32, alignItems: 'center', gap: 10 }}><ActivityIndicator color={colors.primary} /><Text style={styles.muted}>{label}</Text></View>;
}
export function EmptyState({ title, detail, icon = 'checkmark-circle-outline' }: { title: string; detail: string; icon?: React.ComponentProps<typeof Ionicons>['name'] }) {
  return <View style={styles.empty}><Ionicons name={icon} size={27} color={colors.muted} /><Text style={styles.emptyTitle}>{title}</Text><Text style={styles.emptyText}>{detail}</Text></View>;
}
export function PrimaryButton({ label, onPress, loading = false, disabled = false, icon = 'arrow-forward' }: { label: string; onPress: () => void; loading?: boolean; disabled?: boolean; icon?: React.ComponentProps<typeof Ionicons>['name'] }) {
  return <Pressable accessibilityRole="button" disabled={disabled || loading} onPress={onPress} style={[styles.primaryButton, (disabled || loading) && styles.disabled]}><Text style={styles.primaryButtonText}>{loading ? 'Please wait…' : label}</Text>{loading ? <ActivityIndicator size="small" color={colors.white} /> : <Ionicons name={icon} size={17} color={colors.white} />}</Pressable>;
}
export function StatusPill({ label, tone = 'blue' }: { label: string; tone?: 'blue' | 'green' | 'amber' | 'red' }) {
  const palette = tone === 'green' ? [colors.primarySoft, colors.primaryDark] : tone === 'amber' ? [colors.amberSoft, colors.amber] : tone === 'red' ? [colors.redSoft, colors.red] : [colors.blueSoft, colors.blue];
  return <View style={[styles.pill, { backgroundColor: palette[0] }]}><Text style={[styles.pillText, { color: palette[1] }]}>{label}</Text></View>;
}
export function formatDate(value?: string, options?: Intl.DateTimeFormatOptions) {
  if (!value) return 'Date not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date not set';
  return date.toLocaleDateString(undefined, options ?? { day: 'numeric', month: 'short', year: 'numeric' });
}
export function formatDateTime(value?: string) {
  if (!value) return 'Date not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date not set';
  return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}
export function niceCondition(value?: string) { return value?.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase()) || 'Care plan'; }
