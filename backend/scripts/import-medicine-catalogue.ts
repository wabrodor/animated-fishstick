import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import mongoose from "mongoose";
import "dotenv/config";
import { MedicineCatalogue } from "../models.js";
import { connectDatabase, disconnectDatabase } from "../db.js";
import { buildCatalogueMatchText, buildMedicineSearchTrigrams, normalizeMedicineText, parseComposition, parseDiscontinued } from "../medicine/normalization.js";

const DEFAULT_CSV = path.resolve(process.cwd(), "data/medicine-catalogue/indian_medicine_data.csv");
const csvPath = path.resolve(process.argv[2] || DEFAULT_CSV);
const BATCH_SIZE = 500;
const DATASET_VERSION = process.env.MEDICINE_CATALOGUE_VERSION || "indian-medicine-dataset-2026-12-import2";

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      fields.push(value); value = "";
    } else value += char;
  }
  fields.push(value);
  return fields;
}

function clean(value: string | undefined): string | undefined {
  const result = String(value ?? "").trim();
  return result && !/^n\/?a$/i.test(result) && result !== "-" ? result : undefined;
}

async function main() {
  if (!fs.existsSync(csvPath)) throw new Error(`CSV not found: ${csvPath}`);
  await connectDatabase();
  // Ensure the typo-retrieval multikey index exists even when production disables Mongoose autoIndex.
  await MedicineCatalogue.collection.createIndex({ nameSearchTrigrams: 1 });
  const input = fs.createReadStream(csvPath, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let headers: string[] | undefined;
  let batch: any[] = [];
  let processed = 0;
  let skipped = 0;

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (!headers) {
        headers = parseCsvLine(line).map((item) => item.replace(/^\uFEFF/, "").trim());
        const required = ["id", "name", "manufacturer_name", "type", "pack_size_label", "short_composition1", "short_composition2", "Is_discontinued"];
        const missing = required.filter((field) => !headers!.includes(field));
        if (missing.length) throw new Error(`CSV missing required columns: ${missing.join(", ")}`);
        if (headers.includes("price(₹)")) console.log("Price column detected and intentionally ignored.");
        continue;
      }
      const values = parseCsvLine(line);
      if (values.length !== headers.length) { skipped += 1; continue; }
      const row = Object.fromEntries(headers.map((header, index) => [header, values[index]]));
      const sourceId = clean(row.id);
      const brandName = clean(row.name);
      if (!sourceId || !brandName) { skipped += 1; continue; }
      const ingredients = [
        ...parseComposition(row.short_composition1),
        ...parseComposition(row.short_composition2),
      ];
      const manufacturerName = clean(row.manufacturer_name);
      const productType = clean(row.type);
      const dosageForm = productType && /\b(tablet|capsule|syrup|suspension|solution|injection|cream|ointment|gel|drops|inhaler|powder)\b/i.test(productType) ? productType : undefined;
      const packSizeLabel = clean(row.pack_size_label);
      const normalizedBrandName = normalizeMedicineText(brandName);
      const document = {
        source: "INDIAN_MEDICINE_DATASET",
        sourceDatasetVersion: DATASET_VERSION,
        sourceId,
        brandName,
        normalizedBrandName,
        nameSearchTrigrams: [...new Set([
          ...buildMedicineSearchTrigrams(brandName),
          ...ingredients.flatMap((ingredient) => buildMedicineSearchTrigrams(ingredient.ingredientName)),
        ])],
        ...(manufacturerName ? { manufacturerName } : {}),
        ...(productType ? { productType } : {}),
        ...(dosageForm ? { dosageForm } : {}),
        ...(packSizeLabel ? { packSizeLabel } : {}),
        ...(clean(row.short_composition1) ? { sourceComposition1: clean(row.short_composition1) } : {}),
        ...(clean(row.short_composition2) ? { sourceComposition2: clean(row.short_composition2) } : {}),
        ingredients,
        discontinued: parseDiscontinued(row.Is_discontinued),
        matchText: buildCatalogueMatchText({ brandName, manufacturerName, ingredients, packSizeLabel }),
        importedAt: new Date(),
      };
      batch.push({
        updateOne: {
          filter: { source: document.source, sourceId },
          update: { $set: document },
          upsert: true,
        },
      });
      if (batch.length >= BATCH_SIZE) {
        await MedicineCatalogue.bulkWrite(batch, { ordered: false });
        processed += batch.length;
        batch = [];
        if (processed % 10000 === 0) console.log(`Processed ${processed.toLocaleString()} rows`);
      }
    }
    if (batch.length) {
      await MedicineCatalogue.bulkWrite(batch, { ordered: false });
      processed += batch.length;
    }
    const total = await MedicineCatalogue.countDocuments({ source: "INDIAN_MEDICINE_DATASET" });
    console.log(JSON.stringify({ status: "completed", processed, skipped, catalogueTotal: total, datasetVersion: DATASET_VERSION, priceImported: false }, null, 2));
  } finally {
    lines.close();
    await disconnectDatabase();
  }
}

main().catch(async (error) => {
  console.error("Medicine catalogue import failed:", error);
  await disconnectDatabase().catch(() => undefined);
  process.exitCode = 1;
});
