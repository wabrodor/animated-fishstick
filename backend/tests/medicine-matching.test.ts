import { describe, expect, it } from 'vitest';
import { normalizeMedicineText } from '../medicine/normalization.js';

describe('medicine matching normalization primitives', () => {
  it('normalizes case, trademark marks and punctuation', () => {
    expect(normalizeMedicineText('  ATORVASTATIN® 10 MG ')).toBe('atorvastatin 10 mg');
  });
});
