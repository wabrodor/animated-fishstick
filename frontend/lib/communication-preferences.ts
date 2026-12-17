import type { Patient, PatientCommunicationPreferences } from '@/types/api';

export function patientCommunicationPreferenceSummary(
  preferences?: PatientCommunicationPreferences | null,
): string {
  if (preferences?.updatedSource !== 'PATIENT') return 'Not selected by patient';
  const selected = [
    preferences.phoneCalls ? 'Clinic phone calls' : '',
    preferences.whatsappMessages ? 'WhatsApp messages' : '',
    preferences.appNotifications ? 'ApexCare app notifications' : '',
  ].filter(Boolean);
  return selected.length ? selected.join(' · ') : 'No routine channels selected';
}

export function sexAtBirthLabel(value?: Patient['sexAtBirth']): string {
  switch (value) {
    case 'FEMALE': return 'Female';
    case 'MALE': return 'Male';
    case 'INTERSEX': return 'Intersex';
    default: return 'Not recorded';
  }
}
