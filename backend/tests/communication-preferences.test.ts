import { describe, expect, it } from 'vitest';
import { resolvePatientCommunicationPreferences, selectPatientCommunicationChannels } from './communication-preferences.js';

const safeWhatsApp = {
  whatsappProviderEnabled: true,
  whatsappNumberValid: true,
  whatsappConsentGranted: true,
  whatsappGloballyOptedOut: false,
  appAccountActive: true,
};

describe('communication preference defaults', () => {
  it('leaves all routine channels unselected until the patient chooses', () => {
    expect(resolvePatientCommunicationPreferences({})).toEqual({
      phoneCalls: false, whatsappMessages: false, appNotifications: false, updatedSource: 'SYSTEM',
    });
  });

  it('does not treat historic/system-default phone=true as a patient choice', () => {
    expect(resolvePatientCommunicationPreferences({ communicationPreferences: {
      phoneCalls: true, whatsappMessages: false, appNotifications: false,
    } })).toEqual({
      phoneCalls: false, whatsappMessages: false, appNotifications: false, updatedSource: 'SYSTEM',
    });
  });

  it('respects preferences explicitly saved by the patient', () => {
    expect(resolvePatientCommunicationPreferences({ communicationPreferences: {
      phoneCalls: false, whatsappMessages: true, appNotifications: true, updatedSource: 'PATIENT',
    } }, { appAccountActive: true })).toEqual({
      phoneCalls: false, whatsappMessages: true, appNotifications: true, updatedSource: 'PATIENT',
    });
  });

  it('does not enable app notifications until an app account is active', () => {
    expect(resolvePatientCommunicationPreferences({ communicationPreferences: {
      phoneCalls: false, whatsappMessages: true, appNotifications: true, updatedSource: 'PATIENT',
    } }, { appAccountActive: false })).toEqual({
      phoneCalls: false, whatsappMessages: true, appNotifications: false, updatedSource: 'PATIENT',
    });
  });
});

describe('patient communication channel selection', () => {
  it('does not create automated messages for phone-only preference', () => {
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: true, whatsappMessages: false, appNotifications: false }, ...safeWhatsApp,
    })).toEqual([]);
  });

  it('requires explicit WhatsApp consent and an enabled provider', () => {
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: false, whatsappMessages: true, appNotifications: false }, ...safeWhatsApp, whatsappConsentGranted: false,
    })).toEqual([]);
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: false, whatsappMessages: true, appNotifications: false }, ...safeWhatsApp, whatsappProviderEnabled: false,
    })).toEqual([]);
  });

  it('blocks WhatsApp after a global STOP opt-out', () => {
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: false, whatsappMessages: true, appNotifications: false }, ...safeWhatsApp, whatsappGloballyOptedOut: true,
    })).toEqual([]);
  });

  it('selects in-app delivery only when App is enabled and the account is active', () => {
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: false, whatsappMessages: false, appNotifications: true }, ...safeWhatsApp,
    })).toEqual(['APP']);
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: false, whatsappMessages: false, appNotifications: true }, ...safeWhatsApp, appAccountActive: false,
    })).toEqual([]);
  });

  it('supports both WhatsApp and App when both are enabled and eligible', () => {
    expect(selectPatientCommunicationChannels({
      preferences: { phoneCalls: true, whatsappMessages: true, appNotifications: true }, ...safeWhatsApp,
    })).toEqual(['WHATSAPP', 'APP']);
  });
});
