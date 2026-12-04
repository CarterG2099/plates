/**
 * lookup.js — Open Food Facts barcode lookup.
 *
 * This is the cold path: it runs only for a food you have never eaten before.
 * Once saved, the food lives in IndexedDB and never needs the network again,
 * which is why the logging path can stay offline.
 *
 * OFF is ODbL — results may be stored and snapshotted. FatSecret was rejected
 * for not allowing that until Premier Free, which does; it is now the last
 * fallback for a barcode OFF doesn't know (lookupByBarcode in app.js).
 *
 * A result is returned as an unsaved draft for review, never written directly.
 * OFF is crowd-sourced and frequently incomplete, so a human confirms before it
 * becomes one of your foods — the same convention as the import-photo function.
 */

/**
 * Only the fields we actually map.
 *
 * This matters more than it looks. A full OFF product response is hundreds of
 * kilobytes — every ingredient list in twelve languages, every uploaded image,
 * ecoscore breakdowns, and thousands of popularity tags. Requesting five fields
 * turns a multi-hundred-KB download into a couple of KB, which is the difference
 * between usable and not on a phone in a supermarket.
 */
export const FIELDS = 'code,product_name,generic_name,brands,nutriments'
  + ',serving_size,serving_quantity,serving_quantity_unit';

const ENDPOINTS = [
  (code) => `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`,
  (code) => `https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`,
];

const TIMEOUT_MS = 6000;

/** Macros we need to consider a lookup usable without hand-editing. */
const REQUIRED = ['calories', 'protein_g', 'carbs_g', 'fat_g'];

/**
 * @returns {Promise<{status: 'found'|'not_found'|'offline'|'error',
 *                    draft?: object, missing?: string[], message?: string}>}
 */
export async function lookupBarcode(code) {
  if (!navigator.onLine) return { status: 'offline' };

  let lastError = null;

  for (const build of ENDPOINTS) {
    try {
      const data = await fetchJson(build(code));

      // OFF answers 200 with status 0 for an unknown barcode.
      if (!data?.product || data.status === 0) return { status: 'not_found' };

      const draft = toDraft(data.product, code);
      const missing = REQUIRED.filter((k) => draft[k] == null);
      return { status: 'found', draft, missing };
    } catch (error) {
      lastError = error;
    }
  }

  return { status: 'error', message: lastError?.message ?? 'Lookup failed.' };
}

/**
 * Map raw Open Food Facts products into review-ready drafts.
 *
 * The products arrive via the Edge Function, not from here: the search endpoint
 * sends no Access-Control-Allow-Origin header and 503s a browser's User-Agent,
 * so it cannot be called from the page at all. The barcode endpoint can, which
 * is why that path still runs client-side.
 *
 * The mapping stays here regardless, so serving basis and sodium conversion have
 * one implementation rather than one per caller.
 */
export function draftsFromProducts(products) {
  return (Array.isArray(products) ? products : [])
    // No name is unusable, and OFF has plenty of half-entered products.
    .filter((p) => (p.product_name || p.generic_name || '').trim())
    .map((product) => {
      const draft = toDraft(product, product.code ?? null);
      return {
        draft,
        missing: REQUIRED.filter((k) => draft[k] == null),
        source: 'Open Food Facts',
      };
    })
    // Nothing with no calories at all — those are stubs someone photographed.
    .filter((r) => r.draft.calories != null);
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Map an OFF product onto the shape `plates.foods` expects.
 *
 * Serving basis is preferred over per-100g. You scan a tub of yoghurt to log
 * the serving on its label, not to do arithmetic — forcing everything to 100g
 * rewrites the label into numbers that appear nowhere on the packaging.
 *
 * Per-100g remains the fallback because it is the one basis OFF always
 * populates; plenty of products carry no serving size at all.
 */
function toDraft(product, code) {
  const n = product.nutriments ?? {};
  const size = parseServing(product);
  const basis = servingBasis(n, size);
  const name = (product.product_name || product.generic_name || '').trim() || `Barcode ${code}`;

  return dropContradictions({
    barcode: code,
    name,
    brand: firstBrand(product.brands, name),
    serving_qty: basis.qty,
    serving_unit: basis.unit,
    // What that serving actually measures. Kept because `serving_unit` is the
    // word 'serving' for almost everything scanned, which is unitless — this is
    // what lets the amount sheet offer grams as a lens over servings.
    serving_size: size?.qty ?? null,
    serving_size_unit: size?.unit ?? null,
    // The phrase off the box, when the phrase says more than the number does.
    serving_text: descriptiveServing(product.serving_size),
    // Nothing to override: one serving is already the amount you want.
    default_qty: null,
    calories: basis.read('energy-kcal') ?? kjToKcal(basis.raw('energy')),
    protein_g: basis.read('proteins'),
    carbs_g: basis.read('carbohydrates'),
    fat_g: basis.read('fat'),
    fiber_g: basis.read('fiber'),
    sodium_mg: sodiumMg(basis),

    // The rest of the label. Blank far more often than not — OFF has whatever
    // the manufacturer published, and most publish the top six and stop.
    saturated_fat_g: basis.read('saturated-fat'),
    trans_fat_g: basis.read('trans-fat'),
    sugars_g: basis.read('sugars'),
    added_sugars_g: basis.read('added-sugars'),

    // Grams on the wire, smaller units on the label. Converted before rounding,
    // for the reason sodiumMg spells out.
    cholesterol_mg: converted(basis, 'cholesterol', 1000),
    calcium_mg: converted(basis, 'calcium', 1000),
    iron_mg: converted(basis, 'iron', 1000, 1),
    potassium_mg: converted(basis, 'potassium', 1000),
    vitamin_d_mcg: converted(basis, 'vitamin-d', 1e6, 1),
    // OFF holds vitamin A as grams of retinol activity, the RAE a label prints.
    vitamin_a_mcg: converted(basis, 'vitamin-a', 1e6),
    vitamin_c_mg: converted(basis, 'vitamin-c', 1000, 1),
    vitamin_b12_mcg: converted(basis, 'vitamin-b12', 1e6, 2),
    magnesium_mg: converted(basis, 'magnesium', 1000),
    zinc_mg: converted(basis, 'zinc', 1000, 1),
    basis: basis.label,
    // Exactly what OFF sent for the serving fields. Shown in the review form
    // because three attempts at this have been made against assumed response
    // shapes rather than an observed one.
    servingRaw: `serving_size: ${JSON.stringify(product.serving_size ?? null)}`
      + ` · serving_quantity: ${JSON.stringify(product.serving_quantity ?? null)}`
      + ` · unit: ${JSON.stringify(product.serving_quantity_unit ?? null)}`
      + ` · kcal_serving: ${JSON.stringify(n['energy-kcal_serving'] ?? null)}`,
    source: 'off',
  });
}

/**
 * Drop label lines that contradict their parent line.
 *
 * A label's sub-lines are subsets: saturated and trans fat are part of total
 * fat, fiber and sugars part of total carbohydrate, added sugars part of total
 * sugars. OFF is crowd-entered and ships contradictions — a Chobani shake
 * arrived claiming 78 g added sugars on 11 g total sugars, in a 170 kcal
 * bottle. The parent figure is the one the calorie count corroborates, so the
 * child is the figure dropped. One gram of headroom, because both lines were
 * independently rounded.
 */
const SUBSET_LINES = [
  ['saturated_fat_g', 'fat_g'],
  ['trans_fat_g', 'fat_g'],
  ['fiber_g', 'carbs_g'],
  ['sugars_g', 'carbs_g'],
  ['added_sugars_g', 'sugars_g'],
];

function dropContradictions(draft) {
  // Parents as published: a parent that gets dropped for its own contradiction
  // still vets its children on the figures it arrived with.
  const original = { ...draft };
  for (const [child, parent] of SUBSET_LINES) {
    const c = draft[child];
    const p = original[parent];
    if (c != null && p != null && Number(c) > Number(p) + 1) draft[child] = null;
  }
  return draft;
}

/**
 * One serving is the unit. You scan a can of Fresca to log a can of Fresca —
 * how many grams that is doesn't come into it.
 *
 * So a scanned food is stored as `1 serving`, and the macros are the macros of
 * one serving. Grams appear only in the human-readable basis label, and only
 * because it is worth being able to see what the serving actually was.
 *
 *  1. OFF published per-serving nutriments — use them directly.
 *  2. Only per-100g, but the serving is a known mass or volume — one serving is
 *     that much of it, so the numbers are scaled onto it. Exact arithmetic on a
 *     figure OFF gave us, not an estimate.
 *  3. Nothing about servings at all — per 100 g, because there is no serving to
 *     express it in. Rare, and the review form can fix it.
 */
/**
 * Whether OFF's per-serving figures are the per-100g ones pasted into the wrong
 * field, which is the most common way this data is wrong.
 *
 * Golden Oreo arrives claiming 484 kcal for a 22 g serving. 484 is its per-100g
 * figure; three cookies are about 160. Trusting it would log four and a half
 * times what was eaten, which is worse than any rounding error this check could
 * cause — so where the two figures agree while the serving is plainly not 100 g,
 * the typed number loses to the derived one.
 *
 * Deliberately narrow. It fires only on that exact signature: a known serving
 * meaningfully different from 100, and per-serving calories within a whisker of
 * per-100g. A genuine 100 g serving is left alone, because for it the two really
 * are the same number.
 */
function perServingIsReally100g(n, size) {
  if (!size || (size.unit !== 'g' && size.unit !== 'ml')) return false;
  if (!(size.qty > 0) || Math.abs(size.qty - 100) / 100 <= 0.1) return false;

  const perServing = num(n['energy-kcal_serving']) ?? kjToKcal(n.energy_serving);
  const per100 = num(n['energy-kcal_100g']) ?? kjToKcal(n.energy_100g);
  if (perServing == null || per100 == null || per100 <= 0) return false;

  return Math.abs(perServing - per100) / per100 < 0.05;
}

function servingBasis(n, size) {
  const perServing = perServingIsReally100g(n, size)
    ? null
    : num(n['energy-kcal_serving']) ?? kjToKcal(n.energy_serving);

  if (perServing != null) {
    return {
      qty: 1,
      unit: 'serving',
      label: size?.label || 'one serving',
      raw: (key) => n[`${key}_serving`],
      read: (key) => num(n[`${key}_serving`]),
    };
  }

  if (size && (size.unit === 'g' || size.unit === 'ml')) {
    const factor = size.qty / 100;
    return {
      qty: 1,
      unit: 'serving',
      label: size.label,
      raw: (key) => scale(n[`${key}_100g`], factor),
      read: (key) => num(scale(n[`${key}_100g`], factor)),
    };
  }

  return {
    qty: 100,
    unit: 'g',
    label: 'per 100 g',
    raw: (key) => n[`${key}_100g`],
    read: (key) => num(n[`${key}_100g`]),
  };
}

function scale(value, factor) {
  const v = finite(value);
  return v === null ? null : v * factor;
}

/**
 * A number, or null for anything that isn't one. Number(null) is 0, so a figure
 * OFF never published, scaled onto a serving, used to come out as zero: a
 * product with no calcium listed printed 0 mg calcium instead of a blank.
 */
function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * `serving_quantity` is OFF's own numeric parse of the free-text `serving_size`
 * ("3/4 cup (170 g)" → 170) and is what the per-serving nutriments are keyed to,
 * so it is trusted ahead of anything scraped out of the string.
 */
function parseServing(product) {
  const text = String(product.serving_size ?? '').trim();
  const qty = num(product.serving_quantity);

  if (qty != null && qty > 0) {
    const unit = String(product.serving_quantity_unit ?? '').trim().toLowerCase()
      || (/\bml\b/i.test(text) ? 'ml' : 'g');
    return { qty, unit, label: text || `${qty} ${unit}` };
  }

  // No numeric parse from OFF; take the first number-and-unit in the string.
  const match = text.match(/([\d.]+)\s*(g|ml|oz)\b/i);
  if (!match) return null;

  return {
    qty: Number(match[1]),
    unit: match[2].toLowerCase(),
    label: text,
  };
}

/**
 * The serving as words, but only when the words earn their place.
 *
 * OFF's serving_size is free text and is usually just the measure again — "114
 * g", "1 portion (30g)". Storing that would print "114 g" twice on the label.
 * What is worth keeping is the phrasing that names the thing: "2 skewers", "3
 * cookies", "1 slice". So the text is kept only if it contains a word that is
 * not the unit and not a stop word — anything the number alone cannot tell you.
 *
 * Read straight off the product rather than from parseServing's result, because
 * parseServing gives up when there is no gram or millilitre figure to extract —
 * and "1 slice", with no weight at all, is exactly the case where the words are
 * the only thing there is.
 */
const SERVING_STOP_WORDS = new Set([
  'g', 'kg', 'mg', 'ml', 'l', 'cl', 'dl', 'oz', 'floz', 'fl', 'about', 'approx',
  'approximately', 'serving', 'servings', 'portion', 'portions', 'per',
]);

function descriptiveServing(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  // OFF is crowd-entered and this field collects debris: markup, image
  // placeholders, whole sentences. "1 [image of a flowpack] (22 g)" is a real
  // one. A serving is a short phrase — anything bracketed, tagged, or long
  // enough to be prose is not a serving description and is dropped whole.
  if (/[[\]<>{}|]/.test(text)) return null;
  if (text.length > 40) return null;

  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (words.length > 5) return null;

  const describes = words.some((w) => !SERVING_STOP_WORDS.has(w));
  return describes ? text : null;
}

function num(value) {
  const n = finite(value);
  return n === null ? null : Math.round(n * 10) / 10;
}

/** Some entries carry only kilojoules. */
function kjToKcal(kj) {
  const n = num(kj);
  return n == null ? null : Math.round(n / 4.184);
}

/**
 * A nutrient OFF publishes in grams, stored in a smaller unit.
 *
 * basis.raw, not basis.read, for the reason sodiumMg gives directly below: read
 * rounds to one decimal while the number is still in grams, and every one of
 * these is a fraction of a gram. Iron at 0.0018 g would round to 0.0 and report
 * nothing rather than 1.8 mg. Convert first, round after.
 */
function converted(basis, key, factor, dp = 0) {
  const v = finite(basis.raw(key));
  if (v === null) return null;

  const f = 10 ** dp;
  return Math.round(v * factor * f) / f;
}

/**
 * OFF reports sodium and salt in grams; we store milligrams. Nutella's 0.0428 g
 * is 43 mg — displaying the raw gram figure rounds it to zero, which is why this
 * conversion happens at the mapping layer rather than in the view.
 */
function sodiumMg(basis) {
  // basis.raw, not basis.read: read()'s 1-decimal rounding happens in grams,
  // where it is catastrophic. Nutella's 0.0428 g would round to 0.0 and report
  // 0 mg. Rounding belongs after the conversion, not before it.
  const grams = (key) => finite(basis.raw(key));

  const sodium = grams('sodium');
  if (sodium != null) return Math.round(sodium * 1000);

  const salt = grams('salt');
  return salt == null ? null : Math.round((salt / 2.5) * 1000);
}

/**
 * The first brand, from either shape OFF uses.
 *
 * The barcode endpoint returns a comma-separated string ("Chobani, Chobani
 * LLC"); the search service returns an array (["MyProtein"]). Handling only the
 * string turned an array into "MyProtein" via String() by luck for one element,
 * and into "A,B" garbage for two.
 */
function firstBrand(brands, name) {
  if (!brands) return null;

  const first = String((Array.isArray(brands) ? brands[0] : String(brands).split(',')[0]) ?? '').trim();
  const tag = first.match(/^[a-z]{2,3}:(.+)$/);
  if (!tag) return first || null;

  // Some products carry OFF's tag for the brand in place of the brand:
  // "xx:little-goodie", where xx is "no language". Shown as it came, it read
  // "Oreo · xx:oreo" in the log. Its words are the brand, and when the name
  // already says them ("Low-fat milk 1 percent", "xx:low-fat") it adds nothing.
  const words = tag[1].split('-').filter(Boolean);
  const folded = ` ${name.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  if (folded.includes(` ${words.join(' ').toLowerCase()} `)) return null;
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || null;
}
