import { MedicineCatalogue } from '../models.js';
import { buildMedicineSearchTrigrams, normalizeMedicineText } from './normalization.js';
import { medicationPipelineDebug } from './diagnostics.js';

export type MedicineMatchInput = {
  medicineName?: string;
  ingredientNames?: string[];
  strength?: string;
  dosageForm?: string;
  releaseType?: string;
  manufacturerName?: string;
  limit?: number;
};

export type MedicineMatchCandidate = {
  catalogueId: string;
  sourceId: string;
  brandName: string;
  manufacturerName?: string;
  productType?: string;
  dosageForm?: string;
  releaseType?: string;
  packSizeLabel?: string;
  discontinued: boolean;
  ingredients: Array<{
    ingredientName: string;
    normalizedIngredient: string;
    strengthText?: string;
    strengthValue?: number;
    strengthUnit?: string;
  }>;
  score: number;
  matchLevel: 'EXACT' | 'HIGH' | 'POSSIBLE' | 'LOW';
  matchReasons: string[];
  requiresHumanVerification: boolean;
  autoConfirmEligible: boolean;
};

function tokens(value: string): string[] {
  return normalizeMedicineText(value).split(/\s+/).filter((token) => token.length > 1);
}

function levenshteinSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length > 160 || b.length > 160) return 0;
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const old = previous[j];
      previous[j] = Math.min(
        previous[j] + 1,
        previous[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diagonal = old;
    }
  }
  return Math.max(0, 1 - previous[b.length] / Math.max(a.length, b.length));
}

function tokenSimilarity(a: string, b: string): number {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (!left.size || !right.size) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  return intersection / new Set([...left, ...right]).size;
}

function normalizeStrength(value?: string): string {
  return normalizeMedicineText(value ?? '')
    .replace(/\bmilligrams?\b/g, 'mg')
    .replace(/\bmicrograms?\b/g, 'mcg')
    .replace(/\bgrams?\b/g, 'g')
    .replace(/\bmillilit(?:er|re)s?\b/g, 'ml')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, '');
}

function candidateStrengths(ingredients: MedicineMatchCandidate['ingredients']): string[] {
  return ingredients.map((item) => normalizeStrength(item.strengthText || (
    item.strengthValue !== undefined && item.strengthUnit
      ? `${item.strengthValue}${item.strengthUnit}`
      : ''
  ))).filter(Boolean);
}

export async function matchMedicineCatalogue(input: MedicineMatchInput) {
  const queryName = normalizeMedicineText(input.medicineName ?? '');
  const queryIngredients = (input.ingredientNames ?? [])
    .map(normalizeMedicineText).filter(Boolean);
  const queryStrength = normalizeStrength(input.strength);
  const limit = Math.max(1, Math.min(20, input.limit ?? 8));

  if (!queryName && !queryIngredients.length) {
    throw new Error('Provide a medicine name or at least one ingredient.');
  }

  // Use indexed exact/ingredient queries first. Text search is only a fallback
  // for brand-like input; fuzzy scoring is performed on this bounded candidate set.
  const clauses: Record<string, unknown>[] = [];
  if (queryName) {
    clauses.push({ normalizedBrandName: queryName });
    clauses.push({ 'ingredients.normalizedIngredient': queryName });
    clauses.push({ brandName: { $regex: escapeRegex(queryName), $options: 'i' } });
  }
  if (queryIngredients.length) {
    clauses.push({ 'ingredients.normalizedIngredient': { $in: queryIngredients } });
  }

  medicationPipelineDebug('catalogue.query.start', { hasName: Boolean(queryName), ingredientCount: queryIngredients.length, hasStrength: Boolean(queryStrength) });
  let rows = await MedicineCatalogue.find({ $or: clauses })
    .select('_id sourceId brandName normalizedBrandName manufacturerName productType dosageForm releaseType packSizeLabel discontinued ingredients')
    .limit(250)
    .lean();

  // Indexed trigram retrieval makes OCR spelling errors discoverable in brand and
  // ingredient queries. It expands the candidate pool only; ranking and clinician
  // confirmation remain separate.
  {
    const trigrams = [...new Set([queryName, ...queryIngredients].flatMap(buildMedicineSearchTrigrams))];
    if (trigrams.length) {
      try {
        const fuzzyRows = await MedicineCatalogue.aggregate([
          { $match: { nameSearchTrigrams: { $in: trigrams } } },
          { $addFields: { _trigramOverlap: { $size: { $setIntersection: ['$nameSearchTrigrams', trigrams] } } } },
          { $sort: { _trigramOverlap: -1, normalizedBrandName: 1 } },
          { $limit: 250 },
          { $project: { _id: 1, sourceId: 1, brandName: 1, normalizedBrandName: 1, manufacturerName: 1, productType: 1, dosageForm: 1, releaseType: 1, packSizeLabel: 1, discontinued: 1, ingredients: 1 } },
        ]);
        const seen = new Set(rows.map((row: any) => String(row._id)));
        rows = [...rows, ...fuzzyRows.filter((row: any) => !seen.has(String(row._id)))];
      } catch {
        // Existing installations can still use exact and ingredient matching.
        // The catalogue importer explicitly creates this index before backfilling trigrams.
      }
    }
  }

  if (rows.length < 20 && queryName) {
    try {
      const textRows = await MedicineCatalogue.find(
        { $text: { $search: queryName } },
        { score: { $meta: 'textScore' } },
      )
        .select('_id sourceId brandName normalizedBrandName manufacturerName productType dosageForm releaseType packSizeLabel discontinued ingredients')
        .sort({ score: { $meta: 'textScore' } })
        .limit(150)
        .lean();
      const seen = new Set(rows.map((row: any) => String(row._id)));
      rows = [...rows, ...textRows.filter((row: any) => !seen.has(String(row._id)))];
    } catch {
      // Text index may not have been built yet; exact indexed matching still works.
    }
  }

  medicationPipelineDebug('catalogue.query.complete', { candidateDocuments: rows.length });
  const candidates: MedicineMatchCandidate[] = rows.map((row: any) => {
    const brand = String(row.normalizedBrandName || normalizeMedicineText(row.brandName));
    const brandExact = Boolean(queryName && brand === queryName);
    const brandSimilarity = queryName
      ? Math.max(levenshteinSimilarity(queryName, brand), tokenSimilarity(queryName, brand))
      : 0;
    const catalogueIngredients = (row.ingredients ?? []) as MedicineMatchCandidate['ingredients'];
    const normalizedIngredients = catalogueIngredients.map((item) => item.normalizedIngredient);
    const matchedIngredients = queryIngredients.filter((item) => normalizedIngredients.includes(item));
    const exactNameIngredient = Boolean(queryName && normalizedIngredients.includes(queryName));
    const nameIngredientSimilarity = queryName
      ? Math.max(0, ...normalizedIngredients.map((item) => Math.max(levenshteinSimilarity(queryName, item), tokenSimilarity(queryName, item))))
      : 0;
    const ingredientRatio = queryIngredients.length
      ? matchedIngredients.length / queryIngredients.length
      : 0;
    const fuzzyIngredientRatio = queryIngredients.length && normalizedIngredients.length
      ? queryIngredients.reduce((sum, queryIngredient) => {
        const similarity = Math.max(0, ...normalizedIngredients.map((candidateIngredient) =>
          Math.max(levenshteinSimilarity(queryIngredient, candidateIngredient), tokenSimilarity(queryIngredient, candidateIngredient)),
        ));
        return sum + similarity;
      }, 0) / queryIngredients.length
      : 0;
    const ingredientSearchRatio = Math.max(ingredientRatio, fuzzyIngredientRatio * 0.9);
    const ingredientExact = queryIngredients.length > 0
      && ingredientRatio === 1
      && normalizedIngredients.length === queryIngredients.length;
    const strengths = candidateStrengths(catalogueIngredients);
    const strengthExact = Boolean(queryStrength && strengths.includes(queryStrength));
    const manufacturerSimilarity = input.manufacturerName
      ? tokenSimilarity(input.manufacturerName, String(row.manufacturerName ?? ''))
      : 0;
    const dosageFormMatch = Boolean(input.dosageForm && normalizeMedicineText(input.dosageForm) === normalizeMedicineText(row.dosageForm ?? row.productType ?? ''));
    const releaseTypeMatch = Boolean(input.releaseType && normalizeMedicineText(input.releaseType) === normalizeMedicineText(row.releaseType ?? ''));

    const reasons: string[] = [];
    if (brandExact) reasons.push('EXACT_BRAND');
    else if (brandSimilarity >= 0.8) reasons.push('SIMILAR_BRAND');
    if (matchedIngredients.length || exactNameIngredient) reasons.push('INGREDIENT_MATCH');
    if (exactNameIngredient) reasons.push('MEDICINE_NAME_MATCHES_INGREDIENT');
    else if (nameIngredientSimilarity >= 0.8 || fuzzyIngredientRatio >= 0.8) reasons.push('SIMILAR_INGREDIENT_NAME');
    if (ingredientExact) reasons.push('ALL_INGREDIENTS_MATCH');
    if (strengthExact) reasons.push('STRENGTH_MATCH');
    if (manufacturerSimilarity >= 0.8) reasons.push('MANUFACTURER_MATCH');
    if (input.dosageForm && dosageFormMatch) reasons.push('DOSAGE_FORM_MATCH');
    if (input.releaseType && releaseTypeMatch) reasons.push('RELEASE_TYPE_MATCH');
    if (row.discontinued) reasons.push('CATALOGUE_MARKED_DISCONTINUED');

    // Ingredient identity and strength carry more weight than brand spelling.
    let score = 0;
    if (brandExact) score += 42;
    else score += brandSimilarity * 30;
    score += ingredientSearchRatio * 38;
    if (exactNameIngredient) score += 42;
    else score += nameIngredientSimilarity * 34;
    if (ingredientExact) score += 8;
    if (queryStrength) {
      score += strengthExact ? 12 : 0;
      if (!strengthExact && strengths.length) reasons.push('STRENGTH_MISMATCH');
    }
    if (input.manufacturerName) score += manufacturerSimilarity * 5;
    if (input.dosageForm) score += dosageFormMatch ? 3 : 0;
    if (input.releaseType) score += releaseTypeMatch ? 3 : 0;
    score = Math.min(100, Math.round(score));

    const matchLevel: MedicineMatchCandidate['matchLevel'] =
      score >= 95 && (brandExact || ingredientExact) && (!queryStrength || strengthExact)
        ? 'EXACT'
        : score >= 80 ? 'HIGH'
        : score >= 55 ? 'POSSIBLE'
        : 'LOW';

    return {
      catalogueId: String(row._id),
      sourceId: String(row.sourceId),
      brandName: String(row.brandName),
      ...(row.manufacturerName ? { manufacturerName: String(row.manufacturerName) } : {}),
      ...(row.productType ? { productType: String(row.productType) } : {}),
      ...(row.dosageForm ? { dosageForm: String(row.dosageForm) } : {}),
      ...(row.releaseType ? { releaseType: String(row.releaseType) } : {}),
      ...(row.packSizeLabel ? { packSizeLabel: String(row.packSizeLabel) } : {}),
      discontinued: Boolean(row.discontinued),
      ingredients: catalogueIngredients,
      score,
      matchLevel,
      matchReasons: reasons,
      // Candidate ranking is a retrieval aid only; every match requires a clinician.
      requiresHumanVerification: true,
      // Identity confirmation is always an explicit clinician action.
      autoConfirmEligible: false,
    };
  });

  medicationPipelineDebug('catalogue.match.complete', { returnedCandidates: candidates.length, autoConfirmEligible: 0 });
  return candidates
    .sort((a, b) => b.score - a.score || a.brandName.localeCompare(b.brandName))
    .slice(0, limit);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
