/**
 * Normalize an AI-extracted laboratory value without inventing information.
 * The OCR/source text is the authority for both the value and its formatting.
 */


/**
 * Canonical form used only to compare OCR evidence. It tolerates layout noise
 * (whitespace, table separators, punctuation spacing and Unicode dash variants)
 * while preserving digits, decimal points, signs, comparison operators and units.
 */
export function canonicalizeLabEvidence(value: string): string {
  return Array.from(value.normalize('NFKC').toLocaleLowerCase())
    .map((character) => /[\u2010-\u2015\u2212]/u.test(character) ? '-' : character)
    // Ignore OCR/table punctuation, but preserve decimal points, signs,
    // comparison operators, slashes, percent signs and all digits.
    .filter((character) => !/[\s,\u00a0:;|()[\]{}]/u.test(character))
    .join('');
}

function compactTestName(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Common laboratory-name variants. These aliases help locate the original
// row when an AI expands or abbreviates a test name, without relaxing value checks.
const LAB_TEST_NAME_GROUPS = [
  ['hba1c', 'a1c', 'glycatedhemoglobin', 'glycosylatedhemoglobin'],
  ['fastingglucose', 'fastingbloodglucose', 'fastingbloodsugar', 'fbs'],
  ['glucose', 'bloodglucose', 'bloodsugar'],
  ['creatinine', 'serumcreatinine'],
  ['urea', 'bloodurea'],
  ['hemoglobin', 'haemoglobin', 'hb'],
  ['wbc', 'totalleucocytecount', 'totalwhitebloodcellcount', 'whitebloodcellcount', 'tlc'],
  ['plateletcount', 'platelets', 'platelet', 'plt'],
  ['totalcholesterol', 'cholesteroltotal', 'tc'],
  ['ldl', 'ldlcholesterol', 'ldlc'],
  ['hdl', 'hdlcholesterol', 'hdlc'],
  ['triglyceride', 'triglycerides', 'tg'],
  ['tsh', 'thyroidstimulatinghormone'],
  ['alt', 'sgpt', 'alanineaminotransferase'],
  ['ast', 'sgot', 'aspartateaminotransferase'],
  ['crp', 'creactiveprotein'],
];

/** Check a test-name anchor against a source row, including common lab aliases. */
export function labTestNameAppearsInSource(sourceText: string, testName: string): boolean {
  const sourceKey = compactTestName(sourceText);
  const testKey = compactTestName(testName);
  if (!sourceKey || !testKey) return false;
  if (testKey.length >= 3 && sourceKey.includes(testKey)) return true;
  if (testKey.length < 3 && new RegExp(`(?:^|[^a-z0-9])${testKey}(?:$|[^a-z0-9])`, 'i').test(sourceText)) return true;

  const aliasGroup = LAB_TEST_NAME_GROUPS.find((group) => group.some((alias) => testKey === alias || (alias.length >= 4 && testKey.includes(alias))));
  if (aliasGroup?.some((alias) => alias.length >= 3
    ? sourceKey.includes(alias)
    : new RegExp(`(?:^|[^a-z0-9])${alias}(?:$|[^a-z0-9])`, 'i').test(sourceText))) return true;

  // For less common tests, require at least one meaningful name token to match.
  // Generic descriptors alone are not accepted as a test-name anchor.
  const ignored = new Set(['serum', 'plasma', 'blood', 'whole', 'level', 'test', 'result', 'total', 'direct', 'indirect', 'urine']);
  const tokens = testName.normalize('NFKC').toLocaleLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 3 && !ignored.has(token));
  return tokens.length > 0 && tokens.some((token) => sourceKey.includes(token));
}

type CanonicalEvidenceMap = { value: string; starts: number[]; ends: number[] };

function canonicalEvidenceMap(value: string): CanonicalEvidenceMap {
  let canonical = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const character = String.fromCodePoint(codePoint);
    const width = character.length;
    const normalized = character.normalize('NFKC').toLocaleLowerCase();
    const replacement = /[\u2010-\u2015\u2212]/u.test(character) ? '-' : normalized;
    for (const outputCharacter of Array.from(replacement)) {
      if (/[\s,\u00a0:;|()[\]{}]/u.test(outputCharacter)) continue;
      canonical += outputCharacter;
      starts.push(index);
      ends.push(index + width);
    }
    index += width;
  }
  return { value: canonical, starts, ends };
}

/**
 * Finds a model-quoted evidence fragment within one sanitized OCR buffer line.
 * Returns the exact source slice and its buffer offset for audit traceability.
 */
export function findLabSourceEvidence(
  sourceBuffer: string,
  reportedSourceText: string,
  anchors?: { testName?: string; valueText?: unknown },
): { sourceText: string; sourceOffset: number } | undefined {
  const needle = canonicalizeLabEvidence(reportedSourceText);
  let lineOffset = 0;
  const lines = sourceBuffer.split(/\r?\n/);

  // First prefer a direct normalized match of the provider-quoted source row.
  if (needle.length >= 5) {
    for (const line of lines) {
      const mapped = canonicalEvidenceMap(line);
      const matchIndex = mapped.value.indexOf(needle);
      if (matchIndex >= 0) {
        const start = mapped.starts[matchIndex];
        const finalIndex = matchIndex + needle.length - 1;
        const end = mapped.ends[finalIndex];
        if (start !== undefined && end !== undefined && end > start) {
          // A direct quote is accepted only when this same OCR row also proves
          // the candidate test name and value. This avoids matching a quoted
          // fragment from a different result elsewhere in the report.
          if (anchors?.testName && anchors.valueText !== undefined && anchors.valueText !== null) {
            if (!labTestNameAppearsInSource(line, anchors.testName)) {
              lineOffset += line.length + 1;
              continue;
            }
            try {
              normalizeLabValueText(anchors.valueText, line);
            } catch {
              lineOffset += line.length + 1;
              continue;
            }
          }
          return { sourceText: line, sourceOffset: lineOffset };
        }
      }
      lineOffset += line.length + 1;
    }
  }

  // OCR providers and LLMs sometimes reflow table cells or round a displayed
  // decimal in their quoted sourceText. In that case, anchor to a single actual
  // sanitized OCR row using BOTH the test name and a value proven in that row.
  // The returned evidence is still the exact OCR-buffer line, never model text.
  const testAnchor = anchors?.testName ?? '';
  const valueAnchor = anchors?.valueText;
  if (typeof testAnchor !== 'string' || testAnchor.trim().length < 2 || valueAnchor === undefined || valueAnchor === null) return undefined;

  lineOffset = 0;
  for (const line of lines) {
    if (labTestNameAppearsInSource(line, testAnchor)) {
      try {
        // The test name AND reported value must both be evidenced on this exact row.
        normalizeLabValueText(valueAnchor, line);
        return { sourceText: line, sourceOffset: lineOffset };
      } catch {
        // Continue looking. The same test may occur more than once in a report.
      }
    }
    lineOffset += line.length + 1;
  }
  return undefined;
}

const NUMERIC_TOKEN = /(?<![A-Za-z0-9.])[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![A-Za-z0-9.])/g;
const COMPARISON_TOKEN = /([<>]=?)\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/g;

function numericValue(value: string): number {
  return Number(value.replace(/,/g, ''));
}

function evidenceForm(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[\s,\u00a0]/g, '');
}

function findSourceNumericToken(sourceText: string, expected: number): string | undefined {
  const comparisonSpans: Array<[number, number]> = [];
  for (const match of sourceText.matchAll(COMPARISON_TOKEN)) {
    // Exclude only the threshold token itself; the same number may also be
    // present as a separate measured result elsewhere in this source row.
    const start = match.index ?? 0;
    comparisonSpans.push([start, start + match[0].length]);
  }

  for (const match of sourceText.matchAll(NUMERIC_TOKEN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const end = start + raw.length;
    if (comparisonSpans.some(([spanStart, spanEnd]) => start >= spanStart && end <= spanEnd)) continue;
    if (numericValue(raw) === expected) return raw;
  }
  return undefined;
}

function findSourceComparison(sourceText: string, operator: string, expected: number): string | undefined {
  for (const match of sourceText.matchAll(COMPARISON_TOKEN)) {
    if (match[1] === operator && numericValue(match[2]) === expected) return match[0].trim();
  }
  return undefined;
}

/** Returns a numeric value only for a plain, unqualified number. */
export function parseUnambiguousLabNumber(valueText: string): number | undefined {
  const match = valueText.trim().match(/^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/);
  if (!match) return undefined;
  const value = numericValue(match[0]);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Accepts provider strings or finite JSON numbers. For numeric values, recover
 * the original token from sourceText so decimal precision and grouping survive.
 */
export function normalizeLabValueText(value: unknown, sourceText: string, maxLength = 80): string {
  if (typeof sourceText !== 'string' || !sourceText.trim()) {
    throw new Error('LAB_EXTRACTION_INVALID_SOURCE_TEXT');
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
    const sourceToken = findSourceNumericToken(sourceText, value);
    if (!sourceToken) throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
    if (sourceToken.length > maxLength) throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
    return sourceToken;
  }

  if (typeof value !== 'string') throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');

  const comparison = normalized.match(/^([<>]=?)\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/);
  if (comparison) {
    const sourceComparison = findSourceComparison(sourceText, comparison[1], numericValue(comparison[2]));
    if (!sourceComparison) throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
    if (sourceComparison.length > maxLength) throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
    return sourceComparison;
  }

  const plainNumber = parseUnambiguousLabNumber(normalized);
  if (plainNumber !== undefined) {
    const sourceToken = findSourceNumericToken(sourceText, plainNumber);
    if (!sourceToken) throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
    if (sourceToken.length > maxLength) throw new Error('LAB_EXTRACTION_INVALID_VALUE_TEXT');
    return sourceToken;
  }

  if (!evidenceForm(sourceText).includes(evidenceForm(normalized))) {
    throw new Error('LAB_EXTRACTION_SOURCE_EVIDENCE_MISMATCH');
  }

  return normalized;
}
