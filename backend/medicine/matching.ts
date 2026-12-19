import { MedicineCatalogue } from '../models.js';
import { normalizeMedicineText } from './normalization.js';

export type MedicineMatchInput = {
  medicineName?: string;
  ingredientNames?: string[];
  strength?: string;
  dosageForm?: string;
  manufacturerName?: string;
  limit?: number;
};

export type MedicineMatchCandidate = {
  catalogueId: string;
  sourceId: string;
  brandName: string;
  manufacturerName?: string;
  productType?: string;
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
  requiresHumanVerification: true;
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
    clauses.push({ brandName: { $regex: escapeRegex(queryName), $options: 'i' } });
  }
  if (queryIngredients.length) {
    clauses.push({ 'ingredients.normalizedIngredient': { $in: queryIngredients } });
  }

  let rows = await MedicineCatalogue.find({ $or: clauses })
    .select('_id sourceId brandName normalizedBrandName manufacturerName productType packSizeLabel discontinued ingredients')
    .limit(250)
    .lean();

  if (rows.length < 20 && queryName) {
    try {
      const textRows = await MedicineCatalogue.find(
        { $text: { $search: queryName } },
        { score: { $meta: 'textScore' } },
      )
        .select('_id sourceId brandName normalizedBrandName manufacturerName productType packSizeLabel discontinued ingredients')
        .sort({ score: { $meta: 'textScore' } })
        .limit(150)
        .lean();
      const seen = new Set(rows.map((row: any) => String(row._id)));
      rows = [...rows, ...textRows.filter((row: any) => !seen.has(String(row._id)))];
    } catch {
      // Text index may not have been built yet; exact indexed matching still works.
    }
  }

  const candidates: MedicineMatchCandidate[] = rows.map((row: any) => {
    const brand = String(row.normalizedBrandName || normalizeMedicineText(row.brandName));
    const brandExact = Boolean(queryName && brand === queryName);
    const brandSimilarity = queryName
      ? Math.max(levenshteinSimilarity(queryName, brand), tokenSimilarity(queryName, brand))
      : 0;
    const catalogueIngredients = (row.ingredients ?? []) as MedicineMatchCandidate['ingredients'];
    const normalizedIngredients = catalogueIngredients.map((item) => item.normalizedIngredient);
    const matchedIngredients = queryIngredients.filter((item) => normalizedIngredients.includes(item));
    const ingredientRatio = queryIngredients.length
      ? matchedIngredients.length / queryIngredients.length
      : 0;
    const ingredientExact = queryIngredients.length > 0
      && ingredientRatio === 1
      && normalizedIngredients.length === queryIngredients.length;
    const strengths = candidateStrengths(catalogueIngredients);
    const strengthExact = Boolean(queryStrength && strengths.includes(queryStrength));
    const manufacturerSimilarity = input.manufacturerName
      ? tokenSimilarity(input.manufacturerName, String(row.manufacturerName ?? ''))
      : 0;

    const reasons: string[] = [];
    if (brandExact) reasons.push('EXACT_BRAND');
    else if (brandSimilarity >= 0.8) reasons.push('SIMILAR_BRAND');
    if (matchedIngredients.length) reasons.push('INGREDIENT_MATCH');
    if (ingredientExact) reasons.push('ALL_INGREDIENTS_MATCH');
    if (strengthExact) reasons.push('STRENGTH_MATCH');
    if (manufacturerSimilarity >= 0.8) reasons.push('MANUFACTURER_MATCH');
    if (row.discontinued) reasons.push('CATALOGUE_MARKED_DISCONTINUED');

    // Ingredient identity and strength carry more weight than brand spelling.
    let score = 0;
    if (brandExact) score += 42;
    else score += brandSimilarity * 30;
    score += ingredientRatio * 38;
    if (ingredientExact) score += 8;
    if (queryStrength) score += strengthExact ? 12 : 0;
    if (input.manufacturerName) score += manufacturerSimilarity * 5;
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
      ...(row.packSizeLabel ? { packSizeLabel: String(row.packSizeLabel) } : {}),
      discontinued: Boolean(row.discontinued),
      ingredients: catalogueIngredients,
      score,
      matchLevel,
      matchReasons: reasons,
      requiresHumanVerification: true as const,
    };
  });

  return candidates
    .sort((a, b) => b.score - a.score || a.brandName.localeCompare(b.brandName))
    .slice(0, limit);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
