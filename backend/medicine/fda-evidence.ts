import { normalizeMedicineText } from './normalization.js';
import { medicationPipelineDebug } from './diagnostics.js';

const FDA_LABEL_ENDPOINT = 'https://api.fda.gov/drug/label.json';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const cache = new Map<string, { expiresAt: number; value: FdaEvidenceResult }>();
const inFlight = new Map<string, Promise<FdaEvidenceResult>>();

export type FdaEvidenceResult = {
  status: 'EVIDENCE_FOUND' | 'NO_LABEL_MATCH' | 'UNAVAILABLE';
  queriedIngredients: string[];
  records: Array<{
    source: 'openFDA_DRUG_LABEL';
    setId?: string;
    effectiveTime?: string;
    brandNames: string[];
    genericNames: string[];
    manufacturerNames: string[];
    sections: {
      boxedWarning: string[];
      contraindications: string[];
      drugInteractions: string[];
      warnings: string[];
      adverseReactions: string[];
      useInSpecificPopulations: string[];
    };
    sourceUrl: string;
  }>;
  limitations: string[];
  retrievedAt: string;
};

type OpenFdaLabel = {
  id?: string;
  effective_time?: string;
  openfda?: {
    brand_name?: string[];
    generic_name?: string[];
    manufacturer_name?: string[];
    substance_name?: string[];
    product_type?: string[];
  };
  boxed_warning?: string[];
  contraindications?: string[];
  drug_interactions?: string[];
  warnings?: string[];
  warnings_and_cautions?: string[];
  adverse_reactions?: string[];
  use_in_specific_populations?: string[];
};

function cleanSections(values?: string[]): string[] {
  return (values ?? [])
    .map((value) => String(value).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 5)
    .map((value) => value.slice(0, 5000));
}

function escapeOpenFdaTerm(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
}

function cacheSet(key: string, value: FdaEvidenceResult, ttlMs = CACHE_TTL_MS) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { expiresAt: Date.now() + ttlMs, value });
}

async function fetchFdaLabelEvidence(ingredientNames: string[], bypassCache = false): Promise<FdaEvidenceResult> {
  const ingredients = [...new Set(ingredientNames.map(normalizeMedicineText).filter(Boolean))].slice(0, 8);
  if (!ingredients.length) {
    return {
      status: 'UNAVAILABLE',
      queriedIngredients: [],
      records: [],
      limitations: ['No normalized active ingredients were supplied.'],
      retrievedAt: new Date().toISOString(),
    };
  }

  const cacheKey = ingredients.slice().sort().join('|');
  const cached = cache.get(cacheKey);
  if (!bypassCache && cached && cached.expiresAt > Date.now()) { medicationPipelineDebug('fda.cache.hit', { ingredientCount: ingredients.length, status: cached.value.status }); return cached.value; }
  medicationPipelineDebug('fda.request.start', { ingredientCount: ingredients.length, hasApiKey: Boolean(process.env.OPENFDA_API_KEY) });

  const apiKey = process.env.OPENFDA_API_KEY;
  const searchTerms = ingredients.map((name) => `openfda.generic_name:"${escapeOpenFdaTerm(name)}"`);
  const query = searchTerms.join('+OR+');
  const url = new URL(FDA_LABEL_ENDPOINT);
  url.searchParams.set('search', query);
  url.searchParams.set('limit', '10');
  // openFDA supports search/sort/count/limit/skip query parameters; it does not
  // support a `fields` projection parameter. Request the normal label payload
  // and select only the fields needed below when mapping the response.
  if (apiKey) url.searchParams.set('api_key', apiKey);

  const requestStartedAt = Date.now();
  let httpStatus: number | undefined;

  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'ApexCare-Medication-Evidence/1.0' },
      signal: AbortSignal.timeout(12000),
    });
    httpStatus = response.status;

    if (response.status === 404) {
      const result: FdaEvidenceResult = {
        status: 'NO_LABEL_MATCH',
        queriedIngredients: ingredients,
        records: [],
        limitations: [
          'No matching FDA label was returned. This does not mean no interaction, contraindication or safety concern exists.',
          'FDA labels primarily describe US-market products and may not represent Indian brands or all available evidence.',
        ],
        retrievedAt: new Date().toISOString(),
      };
      cacheSet(cacheKey, result);
      medicationPipelineDebug('fda.request.complete', { status: result.status, recordCount: result.records.length });
      return result;
    }
    if (!response.ok) throw new Error(`openFDA returned HTTP ${response.status}`);

    const payload = await response.json() as { results?: OpenFdaLabel[] };
    const records = (payload.results ?? []).map((label) => ({
      source: 'openFDA_DRUG_LABEL' as const,
      ...(label.id ? { setId: label.id } : {}),
      ...(label.effective_time ? { effectiveTime: label.effective_time } : {}),
      brandNames: label.openfda?.brand_name ?? [],
      genericNames: label.openfda?.generic_name ?? [],
      manufacturerNames: label.openfda?.manufacturer_name ?? [],
      sections: {
        boxedWarning: cleanSections(label.boxed_warning),
        contraindications: cleanSections(label.contraindications),
        drugInteractions: cleanSections(label.drug_interactions),
        warnings: cleanSections([...(label.warnings ?? []), ...(label.warnings_and_cautions ?? [])]),
        adverseReactions: cleanSections(label.adverse_reactions),
        useInSpecificPopulations: cleanSections(label.use_in_specific_populations),
      },
      sourceUrl: label.id
        ? `https://api.fda.gov/drug/label.json?search=${encodeURIComponent(`id:"${label.id}"`)}`
        : 'https://open.fda.gov/apis/drug/label/',
    }));

    const result: FdaEvidenceResult = {
      status: records.length ? 'EVIDENCE_FOUND' : 'NO_LABEL_MATCH',
      queriedIngredients: ingredients,
      records,
      limitations: [
        'This is retrieved US FDA label evidence, not a complete drug-interaction database.',
        'An FDA label match is not proof that the Indian catalogue product is identical to the US-labelled product.',
        'A missing label or missing warning section must never be interpreted as absence of risk.',
        'Evidence requires clinician interpretation in the context of the patient and verified product.',
      ],
      retrievedAt: new Date().toISOString(),
    };
    cacheSet(cacheKey, result);
    medicationPipelineDebug('fda.request.complete', { status: result.status, recordCount: result.records.length });
    return result;
  } catch (error: unknown) {
    const unavailable: FdaEvidenceResult = {
      status: 'UNAVAILABLE',
      queriedIngredients: ingredients,
      records: [],
      limitations: [
        'FDA evidence service could not be reached. Do not infer that the medicine has no safety concerns.',
      ],
      retrievedAt: new Date().toISOString(),
    };
    // Short negative cache prevents repeated requests during an FDA outage.
    cacheSet(cacheKey, unavailable, 60_000);
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    const cause = error && typeof error === 'object' && 'cause' in error
      ? (error as { cause?: unknown }).cause
      : undefined;
    const errorCode = cause && typeof cause === 'object' && 'code' in cause
      && typeof (cause as { code?: unknown }).code === 'string'
      ? (cause as { code: string }).code.slice(0, 64)
      : undefined;
    medicationPipelineDebug('fda.request.failed', {
      status: unavailable.status,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      errorName,
      ...(errorCode ? { errorCode } : {}),
      durationMs: Date.now() - requestStartedAt,
    });
    return unavailable;
  }
}

/**
 * Retrieve supplementary FDA label evidence. A force refresh bypasses the
 * process cache but still coalesces concurrent requests for the same ingredient
 * set. This is an evidence refresh, not a safety clearance.
 */
export async function getFdaLabelEvidence(
  ingredientNames: string[],
  options: { forceRefresh?: boolean } = {},
): Promise<FdaEvidenceResult> {
  const ingredients = [...new Set(ingredientNames.map(normalizeMedicineText).filter(Boolean))].slice(0, 8);
  const key = ingredients.slice().sort().join('|');
  if (!key) return fetchFdaLabelEvidence(ingredientNames);
  const pending = inFlight.get(key);
  if (pending) return pending;
  if (!options.forceRefresh) {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
  }
  const request = fetchFdaLabelEvidence(ingredients, Boolean(options.forceRefresh)).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
