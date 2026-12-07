// The shared ingredient lookups (plates.ingredient_lookups): what ingredient
// mode answered for a search, kept so USDA and FatSecret are asked once per
// search across both apps. Plain logic with the store passed in, so the tests
// can run it; index.ts gives it the service-role table.

/**
 * The version of the ingredient ranking. Bump it when ranking.ts or
 * searchFatSecretIngredient changes what a search returns, so answers kept from
 * the old ranking are asked again instead of served.
 */
export const RANKING = "8";

export type Kept = { query: string; ranking: string; source: string; results: unknown[] };
export type Store = {
  get(query: string): Promise<Kept | null>;
  put(row: Kept): Promise<void>;
};
export type Answer = { status: number; body: Record<string, unknown> };

/** "  Black  Beans " and "black beans" are the same search. */
export function cacheKey(query: string): string {
  return String(query ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The kept answer for a search when there's a usable one, else `fresh()`'s,
 * kept when it found something. USDA and FatSecret answers alike go to both
 * apps, each saying its source. Nothing found and failures aren't kept, so
 * they're asked again next time, and nor is an answer given while USDA was
 * down (`usdaError`): kept, it would stand in for USDA's for good. The store
 * failing only costs the saving: the answer is still given.
 */
export async function cachedIngredient(
  query: string,
  store: Store,
  fresh: () => Promise<Answer>,
): Promise<Answer> {
  const key = cacheKey(query);
  if (!key) return fresh();

  let kept: Kept | null = null;
  try {
    kept = await store.get(key);
  } catch (e) {
    console.error("ingredient_lookups read:", (e as Error).message);
  }
  if (kept && kept.ranking === RANKING) {
    return { status: 200, body: { query, results: kept.results, cached: true } };
  }

  const answer = await fresh();
  const results = answer.body.results;
  if (answer.status === 200 && Array.isArray(results) && results.length && !answer.body.usdaError) {
    const source = (results[0] as { source?: string }).source === "fatsecret" ? "fatsecret" : "usda";
    try {
      await store.put({ query: key, ranking: RANKING, source, results });
    } catch (e) {
      console.error("ingredient_lookups write:", (e as Error).message);
    }
  }
  return answer;
}
