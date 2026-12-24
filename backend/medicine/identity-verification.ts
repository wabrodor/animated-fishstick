export type CatalogueIdentityIngredient = {
  ingredientName?: string;
  normalizedIngredient?: string;
  strengthText?: string;
  strengthValue?: number;
  strengthUnit?: string;
};

export type CatalogueIdentityWarningInput = {
  prescriptionName?: string | null;
  catalogueBrandName?: string | null;
  prescriptionStrength?: string | null;
  ingredients: CatalogueIdentityIngredient[];
  dosageFormAvailable: boolean;
};

function canonicalStrengthParts(value: string): string[] {
  const aliases: Record<string, string> = { ug: 'mcg', 'µg': 'mcg', mcg: 'mcg', mg: 'mg', g: 'g', ml: 'ml', iu: 'iu', '%': '%' };
  const parts: string[] = [];
  const pattern = /(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|g|ml|iu|%)/gi;
  for (const match of value.matchAll(pattern)) {
    const unit = aliases[String(match[2]).toLowerCase()] ?? String(match[2]).toLowerCase();
    parts.push(`${Number(match[1])}${unit}`);
  }
  return parts.sort();
}


function normalizeIdentityName(value: string): string {
  return value.toLowerCase().normalize('NFKC')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mcg|µg|ug|mg|g|ml|iu|%)(?:\s*\/\s*\d+(?:\.\d+)?\s*(?:mcg|µg|ug|mg|g|ml|iu|%))?\b/gi, ' ')
    .replace(/\b(tablet|tablets|tab|tabs|capsule|capsules|cap|caps|syrup|suspension|solution|injection|cream|ointment|gel|drops|inhaler|powder)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function identityNameSimilarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftTokens = new Set(left.split(' ').filter(Boolean));
  const rightTokens = new Set(right.split(' ').filter(Boolean));
  const overlap = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const tokenScore = overlap / Math.max(1, new Set([...leftTokens, ...rightTokens]).size);
  if (left.length > 120 || right.length > 120) return tokenScore;
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const previous = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
      diagonal = previous;
    }
  }
  const editScore = Math.max(0, 1 - row[right.length] / Math.max(left.length, right.length));
  return Math.max(tokenScore, editScore);
}

/**
 * Produce review warnings for a clinician-confirmed catalogue identity.
 * These warnings are not a clinical safety assessment or a medicine-equivalence
 * determination. The source prescription remains the authority for the prescribed
 * product and directions.
 */
export function catalogueIdentityWarnings(input: CatalogueIdentityWarningInput): string[] {
  const warnings: string[] = [];
  const prescriptionName = normalizeIdentityName(String(input.prescriptionName ?? ''));
  const brandName = normalizeIdentityName(String(input.catalogueBrandName ?? ''));
  const ingredientNames = (Array.isArray(input.ingredients) ? input.ingredients : [])
    .map((item) => normalizeIdentityName(String(item.ingredientName ?? item.normalizedIngredient ?? '')))
    .filter(Boolean);
  if (prescriptionName && brandName && ingredientNames.length) {
    const brandSimilarity = identityNameSimilarity(prescriptionName, brandName);
    const ingredientsMentioned = ingredientNames.filter((name) => identityNameSimilarity(prescriptionName, name) >= 0.8).length;
    const appearsToMatchIngredients = ingredientsMentioned === ingredientNames.length;
    if (brandSimilarity < 0.8 && !appearsToMatchIngredients) warnings.push('PRESCRIPTION_NAME_DOES_NOT_MATCH_CATALOGUE');
  }
  const ingredients = Array.isArray(input.ingredients) ? input.ingredients : [];
  if (!ingredients.length) warnings.push('CATALOGUE_INGREDIENTS_MISSING');
  if (ingredients.some((item) => !item.strengthText && (item.strengthValue === undefined || !item.strengthUnit))) {
    warnings.push('CATALOGUE_INGREDIENT_STRENGTH_INCOMPLETE');
  }
  const prescriptionStrength = String(input.prescriptionStrength ?? '').trim();
  if (!prescriptionStrength) {
    warnings.push('PRESCRIPTION_STRENGTH_NOT_RECORDED');
  } else {
    const recordedParts = canonicalStrengthParts(prescriptionStrength);
    const catalogueParts = ingredients.flatMap((item) => canonicalStrengthParts(
      item.strengthText || (item.strengthValue !== undefined && item.strengthUnit ? `${item.strengthValue}${item.strengthUnit}` : ''),
    )).sort();
    if (!recordedParts.length || !catalogueParts.length) warnings.push('STRENGTH_COMPARISON_UNAVAILABLE');
    else if (recordedParts.join('|') !== catalogueParts.join('|')) warnings.push('STRENGTH_MISMATCH');
  }
  // Prescription OCR currently stores the medicine name and strength, not a
  // separately verified ingredient list. Always direct the clinician to compare
  // the original source before confirming the catalogue's ingredient identity.
  warnings.push('PRESCRIPTION_INGREDIENTS_REQUIRE_SOURCE_REVIEW');
  if (!input.dosageFormAvailable) warnings.push('DOSAGE_FORM_NOT_AVAILABLE_IN_CATALOGUE');
  return [...new Set(warnings)];
}
