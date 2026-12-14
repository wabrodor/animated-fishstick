/**
 * Small helpers for checking an AI lab result against the OCR text.
 * The OCR text is always the source of truth. The AI is never allowed to
 * introduce a value that is not present in the uploaded report.
 */

/**
 * Make text easier to compare without changing any clinically important
 * characters such as digits, decimal points, minus signs, /, % or < and >.
 */
export function canonicalizeLabEvidence(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\s,\u00a0:;|()[\]{}]/g, '');
}

function compactName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Common names used by laboratories for the same test.
const TEST_NAME_GROUPS: string[][] = [
  ['hba1c', 'a1c', 'glycatedhemoglobin', 'glycatedhaemoglobin', 'glycosylatedhemoglobin'],
  ['fastingplasmaglucose', 'fastingglucose', 'fastingbloodglucose', 'fastingbloodsugar', 'fbs'],
  ['estimatedaverageglucose', 'averageglucose', 'eag'],
  ['glucose', 'bloodglucose', 'bloodsugar'],
  ['creatinine', 'serumcreatinine'],
  ['urea', 'bloodurea'],
  ['hemoglobin', 'haemoglobin', 'hb'],
  ['wbc', 'totalleucocytecount', 'totalwhitebloodcellcount', 'whitebloodcellcount', 'tlc'],
  ['plateletcount', 'platelets', 'platelet', 'plt'],
  ['totalcholesterol', 'cholesteroltotal', 'tc'],
  ['ldl', 'ldlcholesterol', 'ldlcholesteroldirect', 'ldlc'],
  ['hdl', 'hdlcholesterol', 'hdlc'],
  ['triglyceride', 'triglycerides', 'tg'],
  ['egfr', 'estimatedgfr', 'estimatedglomerularfiltrationrate'],
  ['tsh', 'thyroidstimulatinghormone'],
  ['alt', 'sgpt', 'alanineaminotransferase'],
  ['ast', 'sgot', 'aspartateaminotransferase'],
  ['crp', 'creactiveprotein'],
];

/** Check whether a source row contains the test name supplied by the AI. */
export function labTestNameAppearsInSource(sourceText: string, testName: string): boolean {
  const source = compactName(sourceText);
  const test = compactName(testName);
  if (!source || !test) return false;

  // Exact names and names that include the same words are accepted first.
  if (source.includes(test)) return true;

  // Then check common laboratory aliases, for example HbA1c and glycated Hb.
  const group = TEST_NAME_GROUPS.find((names) => names.includes(test) || names.some((name) => test.includes(name)));
  if (group && group.some((name) => source.includes(name))) return true;

  // For an uncommon test, require at least one meaningful word to match.
  const ignoredWords = new Set(['serum', 'plasma', 'blood', 'whole', 'level', 'test', 'result', 'total', 'direct', 'indirect', 'urine', 'estimated']);
  const words = testName.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !ignoredWords.has(word));
  return words.some((word) => source.includes(compactName(word)));
}

const NUMBER_TOKEN = /(?<![a-z0-9.])[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![a-z0-9.])/gi;
const COMPARISON_TOKEN = /([<>]=?)\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/g;

function toNumber(value: string): number {
  return Number(value.replace(/,/g, ''));
}

/** Convert a plain value such as "7.2" to a number. */
export function parseUnambiguousLabNumber(valueText: string): number | undefined {
  const value = valueText.trim();
  if (!/^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value)) return undefined;
  const parsed = toNumber(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function findNumberInSource(sourceText: string, expected: number): string | undefined {
  // Do not mistake a reference threshold such as "< 5" for the measured value.
  const comparisonRanges: Array<[number, number]> = [];
  for (const match of sourceText.matchAll(COMPARISON_TOKEN)) {
    const start = match.index ?? 0;
    comparisonRanges.push([start, start + match[0].length]);
  }

  for (const match of sourceText.matchAll(NUMBER_TOKEN)) {
    const rawValue = match[0];
    const start = match.index ?? 0;
    const end = start + rawValue.length;
    const isComparisonValue = comparisonRanges.some(([a, b]) => start >= a && end <= b);
    if (!isComparisonValue && toNumber(rawValue) === expected) return rawValue;
  }
  return undefined;
}

/**
 * Check that the measured value exists in the OCR row and return the exact
 * spelling used by the report (for example, preserve "7.20" rather than "7.2").
 */
export function normalizeLabValueText(value: unknown, sourceText: string, maxLength = 80): string {
  if (!sourceText.trim()) throw new Error('LAB_EXTRACTION_INVALID_SOURCE_TEXT');

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
    const found = findNumberInSource(sourceText, value);
    if (!found) throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
    return found;
  }

  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
  }

  const cleanValue = value.trim();
  const comparison = cleanValue.match(/^([<>]=?)\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/);
  if (comparison) {
    const expected = toNumber(comparison[2]);
    const found = [...sourceText.matchAll(COMPARISON_TOKEN)]
      .find((match) => match[1] === comparison[1] && toNumber(match[2]) === expected);
    if (!found) throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
    return found[0].trim();
  }

  const numericValue = parseUnambiguousLabNumber(cleanValue);
  if (numericValue !== undefined) {
    const found = findNumberInSource(sourceText, numericValue);
    if (!found) throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
    return found;
  }

  if (!canonicalizeLabEvidence(sourceText).includes(canonicalizeLabEvidence(cleanValue))) {
    throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
  }
  return cleanValue;
}

/**
 * Find the real OCR row for a candidate.
 * The AI's sourceText is only a hint. The accepted source row is always taken
 * directly from providerText, never copied from the AI reply.
 */
export function findLabSourceEvidence(
  sourceBuffer: string,
  reportedSourceText: string,
  anchors?: { testName?: string; valueText?: unknown; unit?: unknown; referenceRangeText?: unknown },
): { sourceText: string; sourceOffset: number } | undefined {
  const rows = sourceBuffer.split(/\r?\n/);
  let offset = 0;

  for (const row of rows) {
    // Most reports are now sent to the AI as one complete table row per line.
    if (anchors?.testName && anchors.valueText !== undefined && anchors.valueText !== null) {
      const hasTestName = labTestNameAppearsInSource(row, anchors.testName);
      if (hasTestName) {
        try {
          normalizeLabValueText(anchors.valueText, row);
          const rowEvidence = canonicalizeLabEvidence(row);
          if (typeof anchors.unit === 'string' && anchors.unit.trim()
            && !rowEvidence.includes(canonicalizeLabEvidence(anchors.unit))) continue;
          if (typeof anchors.referenceRangeText === 'string' && anchors.referenceRangeText.trim()
            && !rowEvidence.includes(canonicalizeLabEvidence(anchors.referenceRangeText))) continue;
          return { sourceText: row.trim(), sourceOffset: offset };
        } catch {
          // Keep checking. The same test can appear more than once in a report.
        }
      }
    } else if (reportedSourceText) {
      // Backward-compatible exact quote check for callers without anchors.
      if (canonicalizeLabEvidence(row).includes(canonicalizeLabEvidence(reportedSourceText))) {
        return { sourceText: row.trim(), sourceOffset: offset };
      }
    }
    offset += row.length + 1;
  }

  // Last fallback: the OCR service may have returned one table cell per line.
  // Join only a small window and never cross into another recognized lab test.
  if (!anchors?.testName || anchors.valueText === undefined || anchors.valueText === null) return undefined;

  const expectedTestKey = compactName(anchors.testName);
  const expectedGroup = TEST_NAME_GROUPS.find((group) =>
    group.some((name) => expectedTestKey === name || expectedTestKey.includes(name) || name.includes(expectedTestKey)),
  );

  function isAnotherKnownTest(line: string): boolean {
    const lineKey = compactName(line);
    if (!lineKey) return false;
    return TEST_NAME_GROUPS.some((group) => {
      if (group === expectedGroup) return false;
      return group.some((name) => name.length >= 3 && lineKey.includes(name));
    });
  }

  offset = 0;
  for (let start = 0; start < rows.length; start += 1) {
    for (let size = 2; size <= 6 && start + size <= rows.length; size += 1) {
      const windowRows = rows.slice(start, start + size);

      // Do not accidentally join this result to the next laboratory test.
      if (windowRows.slice(1).some(isAnotherKnownTest)) break;

      const joined = windowRows.join(' | ');
      if (!labTestNameAppearsInSource(joined, anchors.testName)) continue;
      try {
        normalizeLabValueText(anchors.valueText, joined);
        const rowEvidence = canonicalizeLabEvidence(joined);
        if (typeof anchors.unit === 'string' && anchors.unit.trim()
          && !rowEvidence.includes(canonicalizeLabEvidence(anchors.unit))) continue;
        if (typeof anchors.referenceRangeText === 'string' && anchors.referenceRangeText.trim()
          && !rowEvidence.includes(canonicalizeLabEvidence(anchors.referenceRangeText))) continue;
        return { sourceText: joined, sourceOffset: offset };
      } catch {
        // Try a slightly larger window.
      }
    }
    offset += rows[start].length + 1;
  }

  return undefined;
}
