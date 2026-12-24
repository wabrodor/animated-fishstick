export type CatalogueIngredient = {
  sourceText: string;
  ingredientName: string;
  normalizedIngredient: string;
  strengthValue?: number;
  strengthUnit?: string;
  strengthText?: string;
};

const UNIT_ALIASES: Record<string, string> = {
  mcg: "mcg", µg: "mcg", ug: "mcg", mg: "mg", g: "g",
  ml: "mL", "iu": "IU", "%": "%", mmol: "mmol",
};

export function normalizeMedicineText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[®™©]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}.%+\s-]/gu, " ")
    .replace(/[\s-]+/g, " ")
    .trim();
}

/**
 * Build compact character trigrams for typo-tolerant catalogue retrieval.
 * These are retrieval features only; they must never be used as identity proof.
 */
export function buildMedicineSearchTrigrams(value: unknown): string[] {
  const normalized = normalizeMedicineText(value).replace(/\s+/g, ' ');
  if (normalized.length < 3) return [];
  const padded = `  ${normalized}  `;
  const grams = new Set<string>();
  for (let index = 0; index <= padded.length - 3; index += 1) {
    const gram = padded.slice(index, index + 3);
    if (gram.trim().length >= 2) grams.add(gram);
  }
  return [...grams];
}

function parseStrength(value: string): { name: string; strengthValue?: number; strengthUnit?: string; strengthText?: string } {
  const match = value.match(/^(.*?)\s*\(\s*(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|g|ml|iu|%)(?:\s*\/\s*(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|g|ml|iu|%))?\s*\)\s*$/i);
  if (!match) return { name: value.trim() };
  const unitKey = match[3].toLowerCase();
  const numeratorUnit = UNIT_ALIASES[unitKey] ?? match[3];
  const denominator = match[4] && match[5]
    ? `/${match[4]}${UNIT_ALIASES[match[5].toLowerCase()] ?? match[5]}`
    : "";
  return {
    name: match[1].trim(),
    strengthValue: Number(match[2]),
    strengthUnit: `${numeratorUnit}${denominator}`,
    strengthText: `${match[2]}${numeratorUnit}${denominator}`,
  };
}

export function parseComposition(value: unknown): CatalogueIngredient[] {
  const sourceText = String(value ?? "").trim();
  if (!sourceText || /^n\/?a$/i.test(sourceText) || sourceText === "-") return [];
  const parsed = parseStrength(sourceText);
  const ingredientName = parsed.name.replace(/\s+/g, " ").trim();
  if (!ingredientName) return [];
  return [{
    sourceText,
    ingredientName,
    normalizedIngredient: normalizeMedicineText(ingredientName),
    ...(parsed.strengthValue !== undefined ? { strengthValue: parsed.strengthValue } : {}),
    ...(parsed.strengthUnit ? { strengthUnit: parsed.strengthUnit } : {}),
    ...(parsed.strengthText ? { strengthText: parsed.strengthText } : {}),
  }];
}

export function parseDiscontinued(value: unknown): boolean {
  const normalized = String(value ?? "").trim().toLowerCase();
  return ["true", "1", "yes", "y", "discontinued"].includes(normalized);
}

export function buildCatalogueMatchText(input: {
  brandName: string;
  manufacturerName?: string;
  ingredients: CatalogueIngredient[];
  packSizeLabel?: string;
}): string {
  return [
    input.brandName,
    input.manufacturerName,
    input.packSizeLabel,
    ...input.ingredients.flatMap((item) => [item.ingredientName, item.normalizedIngredient, item.strengthValue, item.strengthUnit]),
  ].filter(Boolean).join(" ").slice(0, 1200);
}
