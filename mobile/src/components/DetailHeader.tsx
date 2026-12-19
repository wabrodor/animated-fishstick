import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useContactClinic } from '../context/ContactClinicContext';
import { colors } from '../theme/colors';
import { styles } from '../theme/styles';

export function DetailHeader({ title }: { title: string }) {
  const router = useRouter();
  const { openContact } = useContactClinic();
  return (
    <View style={styles.detailHeader}>
      <Pressable onPress={() => router.back()} style={styles.backButton} accessibilityRole="button" accessibilityLabel="Go back">
        <Ionicons name="arrow-back" size={20} color={colors.text} />
      </Pressable>
      <Text style={{ color: colors.text, fontSize: 15, fontWeight: '800' }}>{title}</Text>
      <Pressable onPress={openContact} style={styles.backButton} accessibilityRole="button" accessibilityLabel="Contact clinic">
        <Ionicons name="call-outline" size={19} color={colors.primary} />
      </Pressable>
    </View>
  );
}
