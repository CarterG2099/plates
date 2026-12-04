// The household's ingredient reference data, for the recipes app: the matches
// picked for each ingredient (ingredient_nutrition), the weights learned for
// one of it (ingredient_measures) and the Walmart products shared to Plates
// (walmart_products). Both apps add a recipe up and cost it from these same
// rows, with measures.js.
//
// Plates members read the tables themselves. Recipes editors aren't members,
// and Plates' policies never consult the recipes allowlist, so they get them
// here, after index.ts's editor check, read with the service role. Only what
// the arithmetic needs goes out: no row ids and no owners' emails.

export const REFERENCE_TABLES: Record<string, string> = {
  ingredient_nutrition: "ingredient_key, fdc_id, usda_name, per100, source, updated_at",
  ingredient_measures: "ingredient_key, unit, grams, updated_at",
  walmart_products: "walmart_item_id, name, brand, updated_at",
};

/** Reads one table's live rows, those columns only. */
export type Read = (table: string, columns: string) => Promise<unknown[]>;

export async function householdReference(read: Read) {
  const [nutrition, measures, products] = await Promise.all(
    Object.entries(REFERENCE_TABLES).map(([table, columns]) => read(table, columns)),
  );
  return { nutrition, measures, products };
}
