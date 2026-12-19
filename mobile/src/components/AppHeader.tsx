import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useContactClinic } from '../context/ContactClinicContext';
import { colors } from '../theme/colors';
import { styles } from '../theme/styles';

export function AppHeader() {
  const { openContact } = useContactClinic();
  return (
    <View style={styles.header}>
      <View style={styles.brandRow}>
        <View style={styles.brandMark}><Ionicons name="heart" size={20} color={colors.white} /></View>
        <View><Text style={styles.brandName}>ApexCare</Text><Text style={styles.brandCaption}>Your health, made simple</Text></View>
      </View>
      <Pressable accessibilityRole="button" onPress={openContact} style={styles.contactButton}>
        <Ionicons name="call-outline" size={15} color={colors.primary} />
        <Text style={styles.contactButtonText}>Contact clinic</Text>
      </Pressable>
    </View>
  );
}
