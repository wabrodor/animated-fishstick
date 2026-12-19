import React, { createContext, useContext, useMemo, useState } from 'react';
import { Modal, Linking, Pressable, Text, View, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '../theme/colors';
import { styles } from '../theme/styles';

type ContactValue = {
  phone?: string;
  whatsapp?: string;
  clinicName?: string;
};
const ContactContext = createContext<{ openContact: () => void; setContact: (value: ContactValue) => void } | null>(null);

export function ContactClinicProvider({ children }: { children: React.ReactNode }) {
  const [visible, setVisible] = useState(false);
  const [contact, setContact] = useState<ContactValue>({
    phone: process.env.EXPO_PUBLIC_CLINIC_PHONE || undefined,
    whatsapp: process.env.EXPO_PUBLIC_CLINIC_WHATSAPP || undefined,
  });
  const openContact = () => setVisible(true);
  const normalizedPhone = (contact.phone || '').replace(/[^\d+]/g, '');
  const normalizedWhatsApp = (contact.whatsapp || '').replace(/\D/g, '');

  async function openUrl(url: string) {
    try { await Linking.openURL(url); } catch { Alert.alert('Unable to open phone app', 'Please use the phone number provided by your clinic.'); }
  }

  const contextValue = useMemo(() => ({ openContact, setContact }), []);
  return (
    <ContactContext.Provider value={contextValue}>
      {children}
      <Modal visible={visible} transparent animationType="slide" onRequestClose={() => setVisible(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setVisible(false)}>
          <Pressable style={styles.contactSheet} onPress={() => undefined}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetTitleRow}>
              <View style={styles.sheetIcon}><Ionicons name="call-outline" size={21} color={colors.primary} /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle}>Contact your clinic</Text>
                <Text style={styles.sheetSubtitle}>{contact.clinicName || 'Your ApexCare care team'}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setVisible(false)} hitSlop={12}>
                <Ionicons name="close" size={23} color={colors.textSecondary} />
              </Pressable>
            </View>
            {normalizedPhone ? (
              <Pressable style={styles.contactAction} onPress={() => openUrl(`tel:${normalizedPhone}`)}>
                <Ionicons name="call" size={20} color={colors.primary} />
                <View style={{ flex: 1 }}><Text style={styles.contactActionTitle}>Call clinic</Text><Text style={styles.contactActionSub}>{contact.phone}</Text></View>
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </Pressable>
            ) : (
              <View style={styles.noticeBox}>
                <Text style={styles.noticeText}>Clinic phone details are not configured for this account yet.</Text>
              </View>
            )}
            {normalizedWhatsApp ? (
              <Pressable style={styles.contactAction} onPress={() => openUrl(`https://wa.me/${normalizedWhatsApp}`)}>
                <Ionicons name="logo-whatsapp" size={20} color={colors.primary} />
                <View style={{ flex: 1 }}><Text style={styles.contactActionTitle}>Message on WhatsApp</Text><Text style={styles.contactActionSub}>Contact your clinic</Text></View>
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </Pressable>
            ) : null}
            <Pressable style={[styles.contactAction, styles.emergencyAction]} onPress={() => openUrl('tel:112')}>
              <Ionicons name="alert-circle" size={21} color={colors.red} />
              <View style={{ flex: 1 }}><Text style={[styles.contactActionTitle, { color: colors.red }]}>Emergency services · 112</Text><Text style={styles.contactActionSub}>For life-threatening emergencies in India</Text></View>
              <Ionicons name="chevron-forward" size={18} color={colors.muted} />
            </Pressable>
            <Text style={styles.safetyNote}>Clinic contact is not an emergency response service. Do not wait for a clinic callback in a life-threatening emergency.</Text>
          </Pressable>
        </Pressable>
      </Modal>
    </ContactContext.Provider>
  );
}

export function useContactClinic() {
  const value = useContext(ContactContext);
  if (!value) throw new Error('useContactClinic must be used inside ContactClinicProvider.');
  return value;
}
