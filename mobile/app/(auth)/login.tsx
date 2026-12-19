import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  Redirect,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from 'expo-router';

import { useAuth } from '../../src/auth/AuthProvider';
import { requestActivationOtp, requestLoginOtp, requestPinResetOtp, verifyActivationOtp, verifyLoginOtp, verifyPinResetOtp } from '../../src/api/patient-auth';
import type { PatientOtpChallenge } from '../../src/api/patient-auth';
import { colors } from '../../src/theme/colors';
import { styles } from '../../src/theme/styles';
import { ErrorBox, PrimaryButton } from '../../src/components/Ui';

type Flow = 'login' | 'activate' | 'reset';
type Step = 'details' | 'otp';

const ACTIVATION_SCREEN_IDLE_SECONDS = 30;

export default function LoginScreen() {
  const { token, acceptSession } = useAuth();
  const router = useRouter();
  const isFocused = useIsFocused();
  const routeParams = useLocalSearchParams<{ flow?: string; activationId?: string; activationCode?: string }>();
  const [flow, setFlow] = useState<Flow>('login');
  const [step, setStep] = useState<Step>('details');
  const [activationId, setActivationId] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [otp, setOtp] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [activationCountdown, setActivationCountdown] = useState<number | null>(null);
  const [allowLegacyIdKeyboard, setAllowLegacyIdKeyboard] = useState(false);
  const [allowLegacyCodeKeyboard, setAllowLegacyCodeKeyboard] = useState(false);

  // QR scanner returns credentials as route parameters. Do not persist them.
  useEffect(() => {
    const incomingId = typeof routeParams.activationId === 'string' ? routeParams.activationId : '';
    const incomingCode = typeof routeParams.activationCode === 'string' ? routeParams.activationCode : '';
    if (routeParams.flow !== 'activate' || !incomingId || !incomingCode) return;
    const legacyId = !/^\d{8}$/.test(incomingId);
    const legacyCode = !/^\d{10}$/.test(incomingCode) && !/^\d{8}$/.test(incomingCode);
    setFlow('activate');
    setStep('details');
    setActivationId(incomingId);
    setActivationCode(incomingCode);
    setAllowLegacyIdKeyboard(legacyId);
    setAllowLegacyCodeKeyboard(legacyCode);
    setError('');
    setMessage('QR scanned. Check the details, then request your phone OTP.');
    setActivationCountdown(ACTIVATION_SCREEN_IDLE_SECONDS);
  }, [routeParams.flow, routeParams.activationId, routeParams.activationCode]);

  // The activation form expires after 30 seconds without input. This is a UI-only
  // timeout: it never invalidates the backend activation code or OTP challenge.
  useEffect(() => {
    if (!isFocused || flow !== 'activate' || step !== 'details' || busy || activationCountdown === null) return;

    if (activationCountdown <= 0) {
      setActivationId('');
      setActivationCode('');
      setOtp('');
      setChallengeId('');
      setMaskedPhone('');
      setActivationCountdown(null);
      setFlow('login');
      setError('');
      setMessage('The activation screen timed out after 30 seconds of inactivity. Select Activate to try again. Your activation code is still valid.');
      return;
    }

    const timer = setTimeout(() => {
      setActivationCountdown((remaining) => remaining === null ? null : remaining - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [isFocused, flow, step, busy, activationCountdown]);

  function resetActivationCountdown() {
    if (flow === 'activate' && step === 'details') {
      setActivationCountdown(ACTIVATION_SCREEN_IDLE_SECONDS);
    }
  }

  if (token) return <Redirect href="/(tabs)" />;

  function selectFlow(next: Flow) {
    setFlow(next); setStep('details'); setActivationCode(''); setPin(''); setConfirmPin(''); setOtp(''); setChallengeId(''); setMaskedPhone(''); setError(''); setMessage('');
    setAllowLegacyIdKeyboard(false); setAllowLegacyCodeKeyboard(false);
    setActivationCountdown(next === 'activate' ? ACTIVATION_SCREEN_IDLE_SECONDS : null);
  }

  async function requestCode() {
    const cleanActivationId = activationId.replace(/\s+/g, '').trim().toUpperCase();
    const cleanActivationCode = activationCode.replace(/\s+/g, '').trim().toUpperCase();
    if (!cleanActivationId) { setError('Enter your patient Activation ID.'); return; }
    if (flow === 'activate' && !cleanActivationCode) { setError('Enter the one-time activation code from your clinic.'); return; }
    if (!/^\d{8}$/.test(cleanActivationId) && !/^APX-P-[A-F0-9]{24}$/i.test(cleanActivationId) && !/^APX-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{2}$/i.test(cleanActivationId)) { setError('Enter the eight-digit Activation ID from your clinic.'); return; }
    if (flow === 'activate' && !/^\d{10}$/.test(cleanActivationCode) && !/^\d{8}$/.test(cleanActivationCode) && !/^[A-HJ-NP-Z2-9]{8}$/i.test(cleanActivationCode) && !/^[A-Z0-9_-]{12}$/i.test(cleanActivationCode)) { setError('Enter the ten-digit activation code from your clinic.'); return; }
    if (flow === 'login' && !/^\d{6}$/.test(pin)) { setError('Enter your six-digit PIN.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      let result: PatientOtpChallenge;
      if (flow === 'activate') result = await requestActivationOtp(cleanActivationId, cleanActivationCode);
      else if (flow === 'login') result = await requestLoginOtp(cleanActivationId, pin);
      else {
        result = await requestPinResetOtp(cleanActivationId);
        setMessage('If this account exists, a verification code was sent to its registered phone. If you do not receive it, check the Activation ID with your clinic.');
      }
      if (!result.challengeId) throw new Error('Unable to start phone verification. Please try again.');
      setChallengeId(result.challengeId); setMaskedPhone(result.maskedPhone || 'your registered phone'); setActivationCountdown(null); setStep('otp');
      if (flow !== 'reset') setMessage(`A verification code was sent to ${result.maskedPhone || 'your registered phone'}. It expires in ${Math.ceil((result.expiresInSeconds || 300) / 60)} minutes.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to send the verification code.'); }
    finally { setBusy(false); }
  }

  async function verifyCode() {
    if (!/^\d{6}$/.test(otp)) { setError('Enter the six-digit OTP.'); return; }
    if (flow !== 'login' && (!/^\d{6}$/.test(pin) || pin !== confirmPin)) { setError('Enter and confirm the same six-digit PIN.'); return; }
    setBusy(true); setError('');
    try {
      if (flow === 'activate') {
        const session = await verifyActivationOtp({ challengeId, otp, pin, confirmPin });
        await acceptSession(session); router.replace('/(tabs)'); return;
      }
      if (flow === 'login') {
        const session = await verifyLoginOtp(challengeId, otp);
        await acceptSession(session); router.replace('/(tabs)'); return;
      }
      const result = await verifyPinResetOtp({ challengeId, otp, newPin: pin, confirmPin });
      selectFlow('login'); setMessage(result.message || 'PIN reset. Sign in using your new PIN.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Verification failed.'); }
    finally { setBusy(false); }
  }

  return <KeyboardAvoidingView style={styles.loginPage} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }} keyboardShouldPersistTaps="handled">
      <View style={styles.loginCard}>
        <View style={[styles.brandRow, { marginBottom: 9 }]}>
          <View style={styles.brandMark}><Ionicons name="heart" size={21} color={colors.white} /></View>
          <View><Text style={styles.brandName}>ApexCare</Text><Text style={styles.brandCaption}>Patient companion</Text></View>
        </View>
        <View style={{ gap: 5 }}>
          <Text style={styles.label}>SECURE PATIENT ACCESS</Text>
          <Text style={styles.heading}>{flow === 'activate' ? 'Activate your account.' : flow === 'reset' ? 'Reset your PIN.' : 'Your care, simply.'}</Text>
          <Text style={styles.loginSubtitle}>Each patient has a separate Activation ID and PIN, even when family members share a phone.</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {(['login', 'activate', 'reset'] as Flow[]).map((item) => <Pressable key={item} onPress={() => selectFlow(item)} style={{ flex: 1, borderRadius: 12, backgroundColor: flow === item ? colors.primarySoft : colors.surfaceSoft, paddingVertical: 10, alignItems: 'center' }}><Text style={{ color: flow === item ? colors.primaryDark : colors.textSecondary, fontWeight: '700', fontSize: 11 }}>{item === 'login' ? 'Sign in' : item === 'activate' ? 'Activate' : 'Reset PIN'}</Text></Pressable>)}
        </View>
        {step === 'details' ? <>
          <View style={styles.field}>
            <Text style={styles.inputLabel}>Patient Activation ID (8 digits)</Text>
            <TextInput value={activationId} onChangeText={(value) => { const next = allowLegacyIdKeyboard ? value.toUpperCase() : value.replace(/\D/g, '').slice(0, 8); setActivationId(next); resetActivationCountdown(); }} placeholder="4827 3164" placeholderTextColor={colors.muted} keyboardType={allowLegacyIdKeyboard ? 'default' : 'number-pad'} autoCapitalize="characters" autoCorrect={false} style={styles.input} editable={!busy} maxLength={allowLegacyIdKeyboard ? 40 : 8} />
            <Pressable onPress={() => setAllowLegacyIdKeyboard((value) => !value)}><Text style={styles.sectionLink}>{allowLegacyIdKeyboard ? 'Use numeric Activation ID' : 'Have an older Activation ID with letters?'}</Text></Pressable>
          </View>
          {flow === 'activate' && <View style={styles.field}><Text style={styles.inputLabel}>One-time activation code (10 digits)</Text><TextInput value={activationCode} onChangeText={(value) => { setActivationCode(allowLegacyCodeKeyboard ? value.toUpperCase() : value.replace(/\D/g, '').slice(0, 10)); resetActivationCountdown(); }} placeholder="7159 2846 31" placeholderTextColor={colors.muted} keyboardType={allowLegacyCodeKeyboard ? 'default' : 'number-pad'} autoCapitalize="characters" autoCorrect={false} style={styles.input} editable={!busy} maxLength={allowLegacyCodeKeyboard ? 32 : 10} />
            <Pressable onPress={() => setAllowLegacyCodeKeyboard((value) => !value)}><Text style={styles.sectionLink}>{allowLegacyCodeKeyboard ? 'Use numeric activation code' : 'Have an older activation code with letters?'}</Text></Pressable>
          </View>}
          {flow === 'activate' && <Pressable onPress={() => router.push('/(auth)/scan-activation' as never)} style={{ alignItems: 'center', paddingVertical: 9, flexDirection: 'row', justifyContent: 'center', gap: 7 }}><Ionicons name="qr-code-outline" size={18} color={colors.primary} /><Text style={styles.sectionLink}>Scan activation QR code</Text></Pressable>}
          {flow === 'activate' && activationCountdown !== null && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: colors.amberSoft, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 9 }}><Ionicons name="timer-outline" size={16} color={colors.amber} /><Text style={{ color: colors.amber, fontWeight: '700', fontSize: 13 }}>{`Screen closes in 00:${String(activationCountdown).padStart(2, '0')} if inactive`}</Text></View>}
          {flow === 'login' && <View style={styles.field}><Text style={styles.inputLabel}>Personal six-digit PIN</Text><TextInput value={pin} onChangeText={(value) => setPin(value.replace(/\D/g, '').slice(0, 6))} placeholder="Enter your PIN" placeholderTextColor={colors.muted} secureTextEntry keyboardType="number-pad" maxLength={6} style={styles.input} editable={!busy} /></View>}
          {message ? <Text style={styles.muted}>{message}</Text> : null}
          <ErrorBox message={error} />
          <PrimaryButton label={busy ? 'Please wait…' : flow === 'activate' ? 'Verify activation details' : flow === 'reset' ? 'Send reset OTP' : 'Continue'} onPress={() => void requestCode()} loading={busy} />
        </> : <>
          <Text style={styles.muted}>{message || `Enter the OTP sent to ${maskedPhone}.`}</Text>
          <View style={styles.field}><Text style={styles.inputLabel}>Six-digit OTP</Text><TextInput value={otp} onChangeText={(value) => setOtp(value.replace(/\D/g, '').slice(0, 6))} placeholder="Enter OTP" placeholderTextColor={colors.muted} keyboardType="number-pad" maxLength={6} style={styles.input} editable={!busy} /></View>
          {flow !== 'login' && <>
            <View style={styles.field}><Text style={styles.inputLabel}>{flow === 'activate' ? 'Create your six-digit PIN' : 'New six-digit PIN'}</Text><TextInput value={pin} onChangeText={(value) => setPin(value.replace(/\D/g, '').slice(0, 6))} placeholder="Create a private PIN" placeholderTextColor={colors.muted} secureTextEntry keyboardType="number-pad" maxLength={6} style={styles.input} editable={!busy} /></View>
            <View style={styles.field}><Text style={styles.inputLabel}>Confirm PIN</Text><TextInput value={confirmPin} onChangeText={(value) => setConfirmPin(value.replace(/\D/g, '').slice(0, 6))} placeholder="Re-enter PIN" placeholderTextColor={colors.muted} secureTextEntry keyboardType="number-pad" maxLength={6} style={styles.input} editable={!busy} /></View>
          </>}
          <ErrorBox message={error} />
          <PrimaryButton label={flow === 'activate' ? 'Activate ApexCare' : flow === 'reset' ? 'Save new PIN' : 'Verify and sign in'} onPress={() => void verifyCode()} loading={busy} />
          <Pressable onPress={() => { setStep('details'); setOtp(''); setError(''); setActivationCountdown(flow === 'activate' ? ACTIVATION_SCREEN_IDLE_SECONDS : null); }} style={{ alignItems: 'center', paddingVertical: 10 }}><Text style={styles.sectionLink}>Back</Text></Pressable>
        </>}
        <View style={[styles.row, { gap: 7, justifyContent: 'center', marginTop: 2 }]}><Ionicons name="shield-checkmark-outline" size={15} color={colors.textSecondary} /><Text style={styles.muted}>Your personal health information is private.</Text></View>
      </View>
    </ScrollView>
  </KeyboardAvoidingView>;
}
