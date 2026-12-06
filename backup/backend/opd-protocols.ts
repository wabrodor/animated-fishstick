/**
 * Condition-keyed registry for OPD routing protocols.
 *
 * A protocol is not considered usable for routing until clinical governance has
 * approved it. The hypertension entry is intentionally disabled pending the
 * medical-director decisions listed in the supplied clinic protocol.
 */
export type OpdProtocolRegistration = {
  conditionCode: string;
  protocolId: string;
  version: string;
  status: 'DISABLED_PENDING_CLINICAL_APPROVAL' | 'ACTIVE';
  sourceDocument?: string;
  approvalReference?: string;
};

const registrations = new Map<string, OpdProtocolRegistration>();

export function registerOpdProtocol(registration: OpdProtocolRegistration): void {
  const conditionCode = registration.conditionCode.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,79}$/.test(conditionCode)) {
    throw new Error('OPD protocol conditionCode must be a stable uppercase code.');
  }
  if (!registration.protocolId.trim() || !registration.version.trim()) {
    throw new Error('OPD protocol id and version are required.');
  }
  if (registration.status === 'ACTIVE' && !registration.approvalReference?.trim()) {
    throw new Error('An active OPD protocol requires a clinical approval reference.');
  }
  if (registrations.has(conditionCode)) {
    throw new Error(`An OPD protocol is already registered for ${conditionCode}.`);
  }
  registrations.set(conditionCode, Object.freeze({ ...registration, conditionCode }));
}

export function getOpdProtocol(conditionCode: string): OpdProtocolRegistration | undefined {
  return registrations.get(conditionCode.trim().toUpperCase());
}

export function isOpdProtocolApproved(conditionCode: string, approvalReference?: string): boolean {
  const protocol = getOpdProtocol(conditionCode);
  const reference = approvalReference?.trim();
  return Boolean(protocol && protocol.status === 'ACTIVE' && reference && protocol.approvalReference === reference);
}

const approvalReference = env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE;
registerOpdProtocol({
  conditionCode: 'HYPERTENSION',
  protocolId: 'APEX_HTN_OPD_ADULT',
  version: '1.1',
  status: approvalReference ? 'ACTIVE' : 'DISABLED_PENDING_CLINICAL_APPROVAL',
  sourceDocument: 'ApexCare_Hypertension_OPD_Protocol_CLEANED.md',
  ...(approvalReference ? { approvalReference } : {}),
});
import { env } from './config.js';

