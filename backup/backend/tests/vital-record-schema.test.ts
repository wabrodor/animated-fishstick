import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { VitalRecord } from '../models.js';

function recordWithBloodSugar(value: number, unit: 'MG_DL' | 'PERCENT') {
  return new VitalRecord({
    organizationId: new mongoose.Types.ObjectId(),
    patientId: new mongoose.Types.ObjectId(),
    recordedAt: new Date('2026-11-03T00:00:00.000Z'),
    recordedByUserId: new mongoose.Types.ObjectId(),
    source: 'OPD',
    bloodSugar: { value, type: unit === 'PERCENT' ? 'HBA1C' : 'FASTING', unit },
  });
}

describe('VitalRecord blood sugar units', () => {
  it('accepts HbA1c values expressed as percent', () => {
    expect(recordWithBloodSugar(7.8, 'PERCENT').validateSync()).toBeUndefined();
  });

  it('keeps glucose readings within mg/dL bounds', () => {
    expect(recordWithBloodSugar(95, 'MG_DL').validateSync()).toBeUndefined();
    expect(recordWithBloodSugar(9, 'MG_DL').validateSync()?.errors['bloodSugar.value']).toBeDefined();
  });

  it('rejects percentages above 100', () => {
    expect(recordWithBloodSugar(101, 'PERCENT').validateSync()?.errors['bloodSugar.value']).toBeDefined();
  });
});
