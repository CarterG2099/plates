// FatSecret, the third source in the name search, beside USDA and Open Food
// Facts. Its strength is the one the other two lack: restaurant and chain
// foods, and generic foods in the servings people eat ("1 medium banana").
//
// Premier Free, so attribution is required wherever its results show; the app
// shows "Powered by fatsecret" under any list that has one. FatSecret blocks a
// key from any address not on its list, and Edge Functions have no fixed one,
// so the account's list holds 0.0.0.0/0 — a range only Premier allows.
//
// Kept apart from index.ts so the tests can import it: fetch is passed in.
import { REQUIRED, tidyName } from "./ranking.ts";

export const TOKEN_URL = "https://oauth.fatsecret.com/connect/token";
export const SEARCH_URL = "https://platform.fatsecret.com/rest/foods/search/v3";
export const PAGE_SIZE = 20;
const TIMEOUT_MS = 6000;
/** A token is renewed this long before FatSecret says it expires. */
const RENEW_EARLY_MS = 60_000;

/** FatSecret's field → ours. B12, magnesium and zinc it doesn't give. */
const NUTRIENTS: Record<string, string> = {
  calories: "calories",
  protein: "protein_g",
  carbohydrate: "carbs_g",
  fat: "fat_g",
  fiber: "fiber_g",
  sodium: "sodium_mg",
  saturated_fat: "saturated_fat_g",
  trans_fat: "trans_fat_g",
  cholesterol: "cholesterol_mg",
  sugar: "sugars_g",
  added_sugars: "added_sugars_g",
  vitamin_d: "vitamin_d_mcg",
  calcium: "calcium_mg",
  iron: "iron_mg",
  potassium: "potassium_mg",
  vitamin_a: "vitamin_a_mcg",
  vitamin_c: "vitamin_c_mg",
};
const NOT_GIVEN = ["vitamin_b12_mcg", "magnesium_mg", "zinc_mg"];

type Serving = Record<string, string | undefined>;
export type FatSecretFood = {
  food_id?: string;
  food_name?: string;
  food_type?: string;
  brand_name?: string;
  servings?: { serving?: Serving | Serving[] };
};

/** FatSecret sends one item as an object and several as a list. */
const list = <T>(x: T | T[] | undefined | null): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);

const number = (v: string | undefined): number | null => {
  if (v == null || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
};

/** The foods in a search response, or [] for none. */
export function foodsIn(payload: unknown): FatSecretFood[] {
  const p = payload as { foods_search?: { results?: { food?: FatSecretFood | FatSecretFood[] } } };
  return list(p?.foods_search?.results?.food);
}

/** The serving FatSecret marks as the default, or else its first. */
export function servingOf(food: FatSecretFood): Serving | null {
  const all = list(food.servings?.serving);
  return all.find((s) => s.is_default === "1") ?? all[0] ?? null;
}

/** "1 cup (244 g)": the serving as written, with its weight when that adds anything. */
export function servingLabel(s: Serving): string {
  const text = (s.serving_description ?? "").trim();
  const amount = number(s.metric_serving_amount);
  const unit = (s.metric_serving_unit ?? "").trim();
  const metric = amount && unit ? `${Math.round(amount * 10) / 10} ${unit}` : "";
  if (!text) return metric || "1 serving";
  if (!metric) return text;
  // "100 g" or "1 serving (28 g)" already says its weight.
  const saysWeight = new RegExp(`\\d\\s*${unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text);
  return saysWeight ? text : `${text} (${metric})`;
}

/** A search result as the same draft USDA's toDraft makes: per one serving. */
export function toDraft(food: FatSecretFood) {
  const serving = servingOf(food) ?? {};
  const brand = (food.brand_name ?? "").trim();
  const draft: Record<string, unknown> = {
    external_id: food.food_id ? String(food.food_id) : null,
    barcode: null,
    name: tidyName((food.food_name ?? "").trim()) || "Unnamed food",
    brand: brand ? tidyName(brand) : null,
    serving_qty: 1,
    serving_unit: "serving",
    basis: servingLabel(serving),
    ...Object.fromEntries(Object.entries(NUTRIENTS).map(([theirs, ours]) => [ours, number(serving[theirs])])),
    ...Object.fromEntries(NOT_GIVEN.map((k) => [k, null])),
    source: "fatsecret",
  };
  return {
    draft,
    dataType: food.food_type === "Brand" ? "FatSecret brand" : "FatSecret",
    missing: REQUIRED.filter((k) => draft[k] == null),
  };
}

type Fetch = typeof fetch;
let token: { value: string; until: number } | null = null;

/** For the tests: forget the cached token. */
export function resetToken() { token = null; }

async function accessToken(fetchFn: Fetch, id: string, secret: string, now: number): Promise<string> {
  if (token && token.until > now) return token.value;
  const res = await fetchFn(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${id}:${secret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials&scope=premier",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.access_token) throw new Error(`token ${res.status} ${body?.error ?? ""}`.trim());
  token = { value: body.access_token, until: now + Number(body.expires_in ?? 0) * 1000 - RENEW_EARLY_MS };
  return token.value;
}

/**
 * Search FatSecret, as drafts. Never throws: a FatSecret outage, or keys not
 * set, is an error string beside the other sources' results, not a failed search.
 */
export async function searchFatSecret(
  query: string,
  { fetchFn = fetch, id, secret, now = Date.now() }: { fetchFn?: Fetch; id?: string; secret?: string; now?: number },
): Promise<{ results: ReturnType<typeof toDraft>[]; error: string }> {
  if (!id || !secret) return { results: [], error: "not configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const bearer = await accessToken(fetchFn, id, secret, now);
    const url = `${SEARCH_URL}?search_expression=${encodeURIComponent(query)}`
      + `&format=json&max_results=${PAGE_SIZE}&flag_default_serving=true`;
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${bearer}` }, signal: controller.signal });
    if (!res.ok) return { results: [], error: `${res.status}` };
    const payload = await res.json();
    // FatSecret reports its own errors with a 200 and an error object.
    if (payload?.error) {
      // An expired or refused token is asked for again on the next search.
      if ([13, 14].includes(Number(payload.error.code))) token = null;
      return { results: [], error: `${payload.error.code ?? ""} ${payload.error.message ?? "error"}`.trim() };
    }
    const results = foodsIn(payload).map(toDraft).filter((r) => r.draft.calories != null);
    return { results, error: "" };
  } catch (e) {
    const err = e as Error;
    return { results: [], error: err.name === "AbortError" ? "timed out" : (err.message ?? "failed") };
  } finally {
    clearTimeout(timer);
  }
}
