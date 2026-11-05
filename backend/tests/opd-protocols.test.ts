import { describe, expect, it } from 'vitest';
import { getOpdProtocol, registerOpdProtocol } from '../opd-protocols.js';

describe('condition-keyed OPD protocol registry', () => {
  it('keeps the supplied hypertension protocol inactive until medical-director approval', () => {
    expect(getOpdProtocol('hypertension')).toMatchObject({
      protocolId: 'APEX_HTN_OPD_ADULT',
      version: '1.0.0',
      status: 'DISABLED_PENDING_CLINICAL_APPROVAL',
    });
  });

  it('provides separate protocol slots for future conditions', () => {
    registerOpdProtocol({ conditionCode: 'ASTHMA', protocolId: 'APEX_ASTHMA_OPD', version: '0.1.0', status: 'DISABLED_PENDING_CLINICAL_APPROVAL' });
    expect(getOpdProtocol('ASTHMA')?.protocolId).toBe('APEX_ASTHMA_OPD');
    expect(getOpdProtocol('HYPERTENSION')?.protocolId).toBe('APEX_HTN_OPD_ADULT');
  });

  it('requires a clinical approval reference before a protocol can be active', () => {
    expect(() => registerOpdProtocol({ conditionCode: 'COPD', protocolId: 'APEX_COPD_OPD', version: '1.0.0', status: 'ACTIVE' })).toThrow(/approval reference/);
  });
});
