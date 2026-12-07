// lookup-usda — food name search. Despite the name it now queries USDA
// FoodData Central, Open Food Facts *and* FatSecret (fatsecret.ts), and returns
// unsaved drafts for the food form to pre-fill. It never writes to the database; the human reviews and
// saves, the same convention as import-photo.
//
// Two reasons this is a function rather than a browser fetch:
//   - USDA passes its key as a query parameter, and this repo is public. A key
//     committed to docs/ would be scraped. It lives in the USDA_API_KEY secret.
//   - OFF's search endpoint sends no CORS header and 503s a browser User-Agent.
//     Its *barcode* endpoint does neither, which is why that one still runs in
//     the page.
//
// Members only: we check plates.is_member() with the caller's JWT. The
// exceptions are mode "ingredient" and mode "reference" (reference.ts), which
// the recipes app's editors may use too.
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  type UsdaFood,
  normaliseUpc,
  ingredientTerms,
  per100g,
  rankFoods,
  rankIngredients,
  toDraft,
  unmatchedTerms,
} from "./ranking.ts";
import { findFatSecretBarcode, searchFatSecret, searchFatSecretIngredient } from "./fatsecret.ts";
import { type Answer, type Store, cachedIngredient } from "./cache.ts";
import { householdReference } from "./reference.ts";

const SEARCH_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";

// Open Food Facts, searched here rather than from the page. The barcode endpoint
// is browser-callable and still is; search is not.
//
// This is their newer Search-a-licious service, not the legacy
// world.openfoodfacts.org/cgi/search.pl. That one answered every request from
// the Edge Function with a 503 — observed live, not guessed — which read exactly
// like "OFF has no MyProtein" when in fact OFF has 2,322 MyProtein products and
// was simply refusing to talk to us.
const OFF_SEARCH_URL = "https://search.openfoodfacts.org/search";
const OFF_FIELDS = "code,product_name,generic_name,brands,nutriments"
  + ",serving_size,serving_quantity,serving_quantity_unit";
// Raised for brands USDA cannot help with at all. MyProtein is UK-only, so
// every result has to come from OFF, and twelve slots fill up with generic
// protein powders before a specific brand appears.
const OFF_PAGE_SIZE = 30;
// OFF asks for a descriptive agent and throttles anything that omits one.
const OFF_AGENT = "Plates/1.0 (https://plates.cartergividen.com)";
const OFF_TIMEOUT_MS = 9000;

// The search service does not return serving fields — it drops serving_size even
// when you ask for it — so every result came back measured in 100 g. The single
// product endpoint does return them ("1 scoop (31 g)"), and it is the only OFF
// endpoint that answers us at all: both search endpoints on world.openfoodfacts
// .org 503. So the servings are fetched one product at a time, for the handful
// likely to be shown.
//
// Nutriments come back on the same request. The search index carries a reduced
// set of them, which is why a searched food printed a thinner label than the
// same food scanned — the barcode path always went to this endpoint and got
// everything. Asking for both here costs nothing extra and makes the two paths
// agree.
const OFF_PRODUCT_URL = "https://world.openfoodfacts.org/api/v2/product";
const OFF_ENRICH_LIMIT = 10;
const OFF_ENRICH_TIMEOUT_MS = 4000;

// Branded first — that is the US store-brand coverage Open Food Facts is weakest
// on, which is the whole reason this fallback exists.
const DATA_TYPES = "Branded,SR Legacy,Foundation";
// USDA's own relevance buries specific products under category noise, so we
// fetch its maximum page and re-rank locally. At 40 the actual Great Value
// peanut butter was not even in the fetched set.
const PAGE_SIZE = 200;
const RETURN_LIMIT = 10;
// What a cooked batch's ingredients are matched against: reference foods, not
// a particular brand off a shelf.
const INGREDIENT_TYPES = "Foundation,SR Legacy";
const INGREDIENT_LIMIT = 8;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

type FetchResult = { foods: UsdaFood[] } | { error: string; status?: number };

async function fetchFoods(
  query: string,
  apiKey: string,
  requireAllWords: boolean,
  dataTypes = DATA_TYPES,
): Promise<FetchResult> {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("query", query);
  url.searchParams.set("dataType", dataTypes);
  url.searchParams.set("pageSize", String(PAGE_SIZE));
  if (requireAllWords) url.searchParams.set("requireAllWords", "true");

  try {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      // Surface the status rather than a generic failure: 403 means a bad or
      // revoked key, 429 means the hourly quota is spent. Those need different
      // responses from a human.
      return { error: `USDA responded ${res.status}.`, status: res.status };
    }
    const payload = await res.json();
    return { foods: Array.isArray(payload.foods) ? payload.foods : [] };
  } catch (e) {
    // Never the error's own text: Deno's names the URL it failed to reach, and
    // this URL carries the API key, which would go back to the phone with it.
    console.error("usda fetch:", (e as Error).name);
    return { error: "Could not reach USDA." };
  }
}

/**
 * Raw OFF products, unmapped.
 *
 * Deliberately not converted to drafts here: the mapping — serving basis,
 * kJ fallback, sodium in grams — already exists in the client's lookup.js and
 * must stay in one place, or the barcode path and the search path will drift.
 */
async function fetchOff(query: string): Promise<{ products: unknown[]; error: string }> {
  const url = `${OFF_SEARCH_URL}?q=${encodeURIComponent(query)}`
    + `&page_size=${OFF_PAGE_SIZE}&fields=${OFF_FIELDS}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": OFF_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) return { products: [], error: `${res.status}` };

    const payload = await res.json();
    // Search-a-licious calls them hits; the legacy endpoint called them products.
    const hits = Array.isArray(payload?.hits) ? payload.hits : [];
    await enrichServings(hits);
    return { products: hits, error: "" };
  } catch (e) {
    const err = e as Error;
    return { products: [], error: err.name === "AbortError" ? "timed out" : (err.message ?? "failed") };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fill in the serving sizes the search service omitted.
 *
 * Best-effort and parallel: a product that fails to enrich keeps its per-100g
 * basis rather than dropping out, which is the same trade the mapping already
 * makes for products that genuinely have no serving recorded.
 */
async function enrichServings(hits: Record<string, unknown>[]): Promise<void> {
  const targets = hits.slice(0, OFF_ENRICH_LIMIT).filter((h) => h?.code);

  await Promise.all(targets.map(async (hit) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OFF_ENRICH_TIMEOUT_MS);
    try {
      const url = `${OFF_PRODUCT_URL}/${encodeURIComponent(String(hit.code))}.json`
        + `?fields=serving_size,serving_quantity,serving_quantity_unit,nutriments`;
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": OFF_AGENT },
        signal: controller.signal,
      });
      if (!res.ok) return;

      const product = (await res.json())?.product;
      if (!product) return;

      for (const key of ["serving_size", "serving_quantity", "serving_quantity_unit"]) {
        if (product[key] != null) hit[key] = product[key];
      }

      // The full set replaces the index's reduced one outright rather than
      // merging: they describe the same product on the same basis, and the
      // product endpoint is the more complete of the two.
      if (product.nutriments && typeof product.nutriments === "object") {
        hit.nutriments = product.nutriments;
      }
    } catch {
      // Keep the un-enriched hit.
    } finally {
      clearTimeout(timer);
    }
  }));
}

/** An ingredient asked of USDA, and of FatSecret when USDA has nothing. */
async function lookUpIngredient(query: string, apiKey: string): Promise<Answer> {
  // Asked in USDA's words ("diced green chile" as green chili), both ways
  // round as the product search is, and ranked as an ingredient.
  const { search } = ingredientTerms(query);
  const passes = await Promise.all([
    fetchFoods(search || query, apiKey, false, INGREDIENT_TYPES),
    ...(search.includes(" ") ? [fetchFoods(search, apiKey, true, INGREDIENT_TYPES)] : []),
  ]);
  const usdaFailed = passes.every((r) => "error" in r);
  const byId = new Map<number | string, UsdaFood>();
  for (const result of passes.slice().reverse()) {
    if ("error" in result) continue;
    for (const food of result.foods) byId.set(food.fdcId ?? food.description ?? "", food);
  }
  const ranked = rankIngredients([...byId.values()], query, INGREDIENT_LIMIT);
  const results = ranked.map(({ food }) => ({ ...per100g(food), source: "usda" }))
    .filter((r) => r.per100.calories != null);
  if (results.length) return { status: 200, body: { query, results } };
  const fs = await searchFatSecretIngredient(query, INGREDIENT_LIMIT, {
    id: Deno.env.get("FATSECRET_CLIENT_ID"),
    secret: Deno.env.get("FATSECRET_CLIENT_SECRET"),
  });
  if (usdaFailed && !fs.results.length) return { status: 502, body: { error: (passes[0] as { error: string }).error } };
  // With USDA down, FatSecret answered only for want of USDA: usdaError says so,
  // and cache.ts doesn't keep that answer, so USDA is asked again next time.
  return {
    status: 200,
    body: {
      query,
      results: fs.results.map((r) => ({ ...r, source: "fatsecret" })),
      fatsecretError: fs.error,
      ...(usdaFailed ? { usdaError: (passes[0] as { error: string }).error } : {}),
    },
  };
}

/**
 * plates.ingredient_lookups with the service role: neither app can read or
 * write it, only this function, and only after the member/editor check.
 */
function lookupStore(): Store {
  const table = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!)
    .schema("plates").from("ingredient_lookups");
  return {
    async get(query) {
      const { data, error } = await table().select("query, ranking, source, results").eq("query", query).maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    },
    async put(row) {
      const { error } = await table().upsert({ ...row, looked_up_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const authHeader = req.headers.get("Authorization") ?? "";
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );

  let query = "";
  let barcode = "";
  let mode = "";
  try {
    const body = await req.json();
    query = String(body?.query ?? "").trim();
    barcode = String(body?.barcode ?? "").trim();
    mode = String(body?.mode ?? "");
  } catch {
    return json({ error: "Expected a JSON body with a query or barcode." }, 400);
  }

  const { data: isMember } = await supabase.schema("plates").rpc("is_member");
  if (!isMember) {
    // The recipes app's Calculate looks its ingredients up here too, so both
    // apps match them the same way. Its editors needn't be Plates members, and
    // get these two modes only: generic per-100 g foods, and the household's
    // ingredient reference data, which Carter chose to share with them.
    const editorMode = mode === "ingredient" || mode === "reference";
    const { data: isEditor } = editorMode ? await supabase.rpc("is_editor") : { data: false };
    if (!isEditor) return json({ error: "Not a Plates member." }, 403);
  }

  // The picked matches, learned weights and Walmart products both apps add a
  // recipe up and cost it from (reference.ts).
  if (mode === "reference") {
    const service = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    try {
      return json(await householdReference(async (table, columns) => {
        const { data, error } = await service.schema("plates").from(table).select(columns).is("deleted_at", null);
        if (error) throw new Error(`${table}: ${error.message}`);
        return data ?? [];
      }));
    } catch (e) {
      console.error("reference:", (e as Error).message);
      return json({ error: "Couldn't read the ingredient reference." }, 502);
    }
  }

  const apiKey = Deno.env.get("USDA_API_KEY");
  if (!apiKey) {
    return json({ error: "USDA lookup isn't configured yet (missing USDA_API_KEY)." }, 503);
  }
  if (!query && !barcode) return json({ error: "Nothing to search for." }, 400);

  // An ingredient that went into a batch: generic reference foods only (no
  // brands, no Open Food Facts), per 100 g, for the client to scale by the
  // grams it worked out. The batch sheet shows the match it took and offers
  // the rest.
  //
  // FatSecret is asked, per 100 g, when USDA has nothing (or is down), for both
  // apps. Each result says which it came from in `source`, for the app to show
  // FatSecret's attribution with it.
  //
  // Answered from the shared lookups (cache.ts) when this search was asked
  // before, by either app.
  if (mode === "ingredient") {
    const answer = await cachedIngredient(query, lookupStore(), () => lookUpIngredient(query, apiKey));
    return json(answer.body, answer.status);
  }

  const term = barcode || query;
  const multiWord = !barcode && term.split(/\s+/).filter(Boolean).length > 1;

  // Two passes, merged.
  //
  // The default OR-match returns anything containing ANY query word, so
  // "2% milk great value" competes with every food carrying "value" or "milk" —
  // and a specific store-brand product can fall outside the 200 rows we get
  // back. No amount of re-ranking recovers an item that was never fetched.
  //
  // requireAllWords forces AND matching, which finds that exact product but
  // returns nothing when a word lives in a field USDA doesn't match on. Running
  // both and merging gets the strictness without the cliff.
  const passes = [fetchFoods(term, apiKey, false)];
  if (multiWord) passes.push(fetchFoods(term, apiKey, true));

  // Open Food Facts runs alongside, not after. It covers the store brands USDA's
  // manufacturer-submitted set misses, and neither source waits on the other.
  const offPromise = barcode
    ? Promise.resolve({ products: [] as unknown[], error: "" })
    : fetchOff(term);

  // FatSecret alongside too: restaurant foods and everyday servings.
  const fatsecretPromise = barcode
    ? Promise.resolve({ results: [], error: "" })
    : searchFatSecret(term, {
      id: Deno.env.get("FATSECRET_CLIENT_ID"),
      secret: Deno.env.get("FATSECRET_CLIENT_SECRET"),
    });

  const [settled, off, fatsecret] = await Promise.all([Promise.all(passes), offPromise, fatsecretPromise]);
  if (fatsecret.error) console.error("fatsecret:", fatsecret.error);

  // A USDA outage must not discard the other sources' results — that is the
  // entire reason for asking several. Only fail outright when nothing came back.
  const usdaDown = settled.every((r) => "error" in r);
  const usdaError = usdaDown ? (settled[0] as { error: string }).error : "";
  // A barcode goes on to FatSecret even with USDA down.
  if (!barcode && usdaDown && !off.products.length && !fatsecret.results.length) {
    return json({ error: usdaError, offError: off.error, fatsecretError: fatsecret.error }, 502);
  }

  // Deduped by fdcId, strict pass first so its hits survive.
  const byId = new Map<number | string, UsdaFood>();
  for (const result of settled.slice().reverse()) {
    if ("error" in result) continue;
    for (const food of result.foods) byId.set(food.fdcId ?? food.description ?? "", food);
  }
  const foods = [...byId.values()];

  // A barcode is an exact identity, not a relevance problem. Filter to the
  // product that actually carries it rather than ranking near-misses — this is
  // the path that works for store brands, where name search does not.
  if (barcode) {
    const wanted = normaliseUpc(barcode);
    const exact = foods.filter((f) => f.gtinUpc && normaliseUpc(f.gtinUpc) === wanted);
    // FatSecret only when USDA has no such product: a scan wants one answer,
    // and USDA's is the manufacturer's own label.
    const fallback = exact.length
      ? { results: [], error: "" }
      : await findFatSecretBarcode(barcode, {
        id: Deno.env.get("FATSECRET_CLIENT_ID"),
        secret: Deno.env.get("FATSECRET_CLIENT_SECRET"),
      });
    if (fallback.error) console.error("fatsecret barcode:", fallback.error);
    const results = [...exact.map((food) => ({ ...toDraft(food), score: null })), ...fallback.results];
    return json({
      barcode,
      count: results.length,
      fetched: foods.length,
      results,
      fatsecretError: fallback.error,
    });
  }

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const ranked = rankFoods(foods, terms, RETURN_LIMIT);

  const unmatched = unmatchedTerms(terms, foods);

  return json({
    query,
    count: ranked.length,
    fetched: foods.length,
    unmatched,
    error: usdaError,
    results: ranked.map(({ food, score }) => ({ ...toDraft(food), score })),
    // Raw, for the client to map with the same code the barcode path uses.
    off: off.products,
    offError: off.error,
    // Already drafts: only this path ever sees a FatSecret food.
    fatsecret: fatsecret.results,
    fatsecretError: fatsecret.error,
  });
});

