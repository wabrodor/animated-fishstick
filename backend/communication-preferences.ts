export type PatientCommunicationPreferences = {
  phoneCalls: boolean;
  whatsappMessages: boolean;
  appNotifications: boolean;
  updatedSource?: 'PATIENT' | 'STAFF' | 'SYSTEM';
};

type PreferenceSource = {
  communicationPreferences?: {
    phoneCalls?: boolean | null;
    whatsappMessages?: boolean | null;
    appNotifications?: boolean | null;
    updatedSource?: 'PATIENT' | 'STAFF' | 'SYSTEM' | null;
  } | null;
  whatsappConsent?: { status?: string | null } | null;
};

/**
 * Only preferences explicitly saved by the patient are treated as selected.
 * A phone number or coordinator enrolment must not imply routine-call consent.
 * Existing records without updatedSource are treated as not yet selected; no
 * database rewrite is needed.
 */
export function resolvePatientCommunicationPreferences(
  patient: PreferenceSource,
  options: { appAccountActive?: boolean; whatsappGloballyOptedOut?: boolean } = {},
): PatientCommunicationPreferences {
  const saved = patient.communicationPreferences ?? {};
  const patientSelected = saved.updatedSource === 'PATIENT';
  const consentBasedWhatsApp = patient.whatsappConsent?.status === 'GRANTED';
  return {
    phoneCalls: patientSelected && saved.phoneCalls === true,
    // A coordinator-recorded, explicit WhatsApp opt-in enables WhatsApp for
    // patients who have not yet activated the app. A later patient choice can
    // disable it without requiring a database migration.
    whatsappMessages: !options.whatsappGloballyOptedOut && (patientSelected ? saved.whatsappMessages === true : consentBasedWhatsApp),
    appNotifications: patientSelected && saved.appNotifications === true && options.appAccountActive === true,
    updatedSource: patientSelected ? 'PATIENT' : (saved.updatedSource ?? 'SYSTEM'),
  };
}

export type PatientCommunicationChannel = 'WHATSAPP' | 'APP';

/**
 * Select only the channels the patient enabled and the system can safely use.
 * Phone calls remain a staff workflow, not an automated message channel.
 */
export function selectPatientCommunicationChannels(input: {
  preferences: PatientCommunicationPreferences;
  whatsappProviderEnabled: boolean;
  whatsappNumberValid: boolean;
  whatsappConsentGranted: boolean;
  whatsappGloballyOptedOut: boolean;
  appAccountActive: boolean;
}): PatientCommunicationChannel[] {
  const channels: PatientCommunicationChannel[] = [];
  if (input.whatsappProviderEnabled
    && input.preferences.whatsappMessages
    && input.whatsappNumberValid
    && input.whatsappConsentGranted
    && !input.whatsappGloballyOptedOut) {
    channels.push('WHATSAPP');
  }
  if (input.preferences.appNotifications && input.appAccountActive) channels.push('APP');
  return channels;
}
