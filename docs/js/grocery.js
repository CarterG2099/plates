/**
 * grocery.js — meal prep: the recipes you're cooking and how many portions of
 * each, the shopping list they make, and the link that puts that list in a
 * Walmart cart.
 *
 * One plan for the household. Its tables are read and written the way the logs
 * are read — by the owner and whoever they share with — so either of you can
 * tick things off the same list, and the products and measures either of you
 * adds serve you both.
 *
 * Walmart has no cart API. Its add-to-cart link takes item numbers, so the
 * products you buy are kept in a catalog (walmart_products), added by sharing a
 * product page to Plates or pasting its link. Each line of a list is matched to
 * a product by name, and how many to buy is worked out from the recipe's amount
 * and the product's size (measures.js). Picking a different product for a line
 * is remembered for that ingredient (walmart_items) and wins from then on.
 */

import { supabase } from './supabase.js';
import * as local from './local.js';
import * as sync from './sync.js';
import { toDateOnly } from './food.js';
import { MASS, VOLUME, packagesFor, REFERENCE } from './measures.js';

/**
 * Walmart's add-to-cart link. Not documented by Walmart — it came from a
 * third-party project and was checked by hand on 2026-11-05, in Safari and the
 * iOS app: `items=<id>|<qty>,<id>`, and an item it can't find is dropped while
 * the rest still land. One constant so a change on their side is one line here.
 */
export const WALMART_CART_URL = 'https://www.walmart.com/sc/cart/addToCart';

/**
 * The item number from a Walmart product link — the digits after the slug in
 * walmart.com/ip/<slug>/<id>, ignoring the query string — or a bare number.
 * null for anything else, so a pasted search page can't become a cart entry.
 */
export function walmartItemId(text) {
  const s = String(text ?? '').trim();
  if (/^\d{4,}$/.test(s)) return s;
  const m = s.match(/walmart\.com\/ip\/(?:[^/?#\s]+\/)?(\d{4,})(?=[/?#\s]|$)/i);
  return m ? m[1] : null;
}

// ---- shared from Walmart --------------------------------------------------------

/**
 * A product shared to Plates from the Walmart app or site, on Android, where
 * the manifest's share_target opens the app with share_title, share_text and
 * share_url. Which field carries the link varies by app, so all three are read.
 *
 * null when nothing was shared; `itemId` null when something was, but it wasn't
 * a Walmart product page.
 */
export function sharedProduct(params) {
  const title = params.get('share_title') ?? '';
  const text = params.get('share_text') ?? '';
  const url = params.get('share_url') ?? '';
  if (!title && !text && !url) return null;

  const link = [url, text, title].map((s) => s.match(/https?:\/\/\S+/)?.[0] ?? '').find(walmartItemId) ?? '';
  const said = [title, text]
    .map((s) => s.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim())
    .find((s) => s && !STOCK_PHRASE.test(s)) ?? '';
  return { itemId: walmartItemId(link), name: (said || nameInLink(link)).slice(0, 200) };
}

/**
 * What the Walmart app says when it shares, in place of the product's name:
 * "Take a look at this item from Walmart". Never a name.
 */
const STOCK_PHRASE = /^(take a look at|check out|look at|see|shop) (this|the|my) (item|product)\b|\bfrom walmart\b/i;

/** The name in a product link's slug: walmart.com/ip/Great-Value-Black-Beans-15-oz/10315396. */
function nameInLink(link) {
  const slug = link.match(/walmart\.com\/ip\/([^/?#\s]+)\/\d{4,}/i)?.[1] ?? '';
  let text = slug;
  try { text = decodeURIComponent(slug); } catch { /* a malformed escape: the slug as it is */ }
  return text.replace(/[-_]+/g, ' ').trim();
}

/**
 * Walmart's own brands, which its product names start with. A share sends only
 * a title, so these are the brands that can be told apart from the food; any
 * other brand is left in the name for the person to move.
 */
export const STORE_BRANDS = [
  'Great Value', 'Marketside', 'Freshness Guaranteed', "Sam's Choice", 'bettergoods',
  'Equate', "Parent's Choice", 'Prima Della', 'Mainstays',
];

/** The size at the end of a Walmart name: ", 15 oz Can", ", 2.5 oz", ", Each". */
const SIZE = /,\s*((?:\d[\d./]*\s*(?:fl\.? oz|oz|lbs?|g|kg|ml|l|ct|count|pack|pk|gal|qt|pt)\b[^,]*)|each)\s*$/i;

/**
 * A product's title split for the boxes that ask for it: {brand, name, size}.
 * The brand only when it's a store brand at the front; the size only when it
 * ends the title after a comma. What isn't recognised stays in the name.
 */
export function splitName(title) {
  let rest = String(title ?? '').replace(/\s+/g, ' ').trim();
  const brand = STORE_BRANDS.find((b) => rest.toLowerCase().startsWith(`${b.toLowerCase()} `)) ?? '';
  if (brand) rest = rest.slice(brand.length).trim();
  const size = rest.match(SIZE)?.[1].trim() ?? '';
  if (size) rest = rest.replace(SIZE, '').trim();
  return { brand, name: rest, size };
}

/** The name the list matches on and reads the size from: "Black Beans, 15 oz Can". */
export function joinName(name, size) {
  const n = String(name ?? '').trim();
  const s = String(size ?? '').trim();
  return n && s ? `${n}, ${s}` : n;
}

/** How a product reads on screen, the way the food log writes a branded food. */
export function productLabel(product) {
  const name = product?.name || `Walmart item ${product?.walmart_item_id}`;
  return product?.brand ? `${name} · ${product.brand}` : name;
}

/** One word, singular: ingredient keys are singular, product names often aren't. */
function singular(w) {
  // A word that only looks plural (molasses, swiss) is cut the same way in the key and the name, so still matches.
  if (w.length <= 3 || !w.endsWith('s')) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;                     // berries
  if (/(oes|ches|shes|xes)$/.test(w)) return w.slice(0, -2);              // tomatoes, peaches, radishes, boxes
  return w.slice(0, -1);                                                  // beans, chiles
}

const words = (text) => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  .split(/[^a-z0-9]+/).filter(Boolean).map(singular);

// ---- amounts ------------------------------------------------------------------

/** Weights add to weights and volumes to volumes (measures.js); any other unit only to itself. */
function family(unit) {
  if (unit in MASS) return 'mass';
  if (unit in VOLUME) return 'volume';
  return unit || 'each';
}

const perBase = (unit) => MASS[unit] ?? VOLUME[unit] ?? 1;

/** How many servings a recipe makes: servings_count, else the first number in its servings text. */
export function recipeYield(recipe) {
  const count = Number(recipe?.servings_count);
  if (count > 0) return count;
  const m = String(recipe?.servings ?? '').match(/\d+(\.\d+)?/);
  return m && Number(m[0]) > 0 ? Number(m[0]) : null;
}

/**
 * How much of a recipe to cook for this many servings. A recipe that doesn't
 * say what it makes is cooked whole: there's nothing to scale against.
 */
export function scaleFor(servings, recipe) {
  const makes = recipeYield(recipe);
  return makes ? servings / makes : 1;
}

/** Round up, never down: a list that is short by a quarter cup is short. */
export function roundUp(qty) {
  if (qty == null) return null;
  return qty >= 10 ? Math.ceil(qty) : Math.ceil(qty * 4 - 1e-9) / 4;
}

const FRACTIONS = { 0.25: '¼', 0.5: '½', 0.75: '¾' };

/** "1½ cup", "3", "200 g" — or '' for an amount nobody wrote down. */
export function amountLabel(qty, unit) {
  if (qty == null) return '';
  const whole = Math.floor(qty);
  const part = FRACTIONS[Math.round((qty - whole) * 100) / 100] ?? '';
  const number = part ? `${whole || ''}${part}` : String(Math.round(qty * 100) / 100);
  return unit && unit !== 'each' ? `${number} ${unit}` : number;
}

/**
 * One shopping list from the week's meals.
 *
 * Each meal's ingredients are scaled by its servings over what the recipe
 * makes, then added up per ingredient. Amounts only add within one kind of
 * measure — cups to tablespoons, ounces to pounds — and are shown in the unit
 * that ingredient first appeared in. A cup of chicken and a pound of it stay
 * two lines, because nothing here knows what a cup of chicken weighs.
 *
 * `ingredients` is the plan-week function's answer: recipe id → [{key, name,
 * qty, unit, staple}].
 */
export function combine(meals, ingredients, recipesById) {
  const lines = new Map();

  for (const meal of meals) {
    const recipe = recipesById.get(meal.recipe_id);
    const scale = scaleFor(meal.servings, recipe);
    for (const ing of ingredients[meal.recipe_id] ?? []) {
      const kind = family(ing.unit);
      const id = `${ing.key}|${kind}`;
      if (!lines.has(id)) {
        lines.set(id, {
          key: ing.key, label: ing.name, unit: ing.unit ?? null, base: null,
          staple: Boolean(ing.staple), recipes: [],
        });
      }
      const line = lines.get(id);
      if (ing.qty != null) line.base = (line.base ?? 0) + ing.qty * scale * perBase(ing.unit);
      line.staple = line.staple && Boolean(ing.staple);
      const title = recipe?.title ?? '';
      if (title && !line.recipes.includes(title)) line.recipes.push(title);
    }
  }

  return [...lines.values()]
    .map(({ base, ...line }) => ({
      ...line,
      qty: base == null ? null : roundUp(base / perBase(line.unit)),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// ---- the cart -----------------------------------------------------------------

/** The household's mapping for an ingredient: the newest, if two of you made one. */
export function usualFor(key, usuals) {
  let best = null;
  for (const u of usuals) {
    if (u.deleted_at || u.ingredient_key !== key) continue;
    if (!best || u.updated_at > best.updated_at) best = u;
  }
  return best;
}

/** Longer ingredients the reference knows ("peanut butter", "coconut milk"). */
const COMPOUNDS = Object.keys(REFERENCE).map(words).filter((w) => w.length > 1);

/**
 * How a thing was cut or kept, not what it is: "diced green chile" is the
 * "Chopped Green Chiles" on the shelf, so these words help a match but aren't
 * needed for one.
 */
const PREPARATION = new Set([
  'diced', 'chopped', 'minced', 'sliced', 'shredded', 'grated', 'crushed', 'cubed', 'halved',
  'fresh', 'dried', 'frozen', 'canned', 'cooked', 'raw', 'fire', 'roasted', 'toasted',
  'boneless', 'skinless', 'large', 'medium', 'small', 'whole',
]);

/**
 * How well a product's name fits an ingredient: 0 unless every word of the
 * ingredient that says what it is is in the name; more of them is better, and
 * a matching preparation word a little better still. A name that is really a
 * longer ingredient ("Jif Peanut Butter" for butter, "Coconut Milk" for milk)
 * fits less well than one that isn't.
 *
 * Recipes name some things with a brand or a describing word in front
 * ("herdez salsa verde", "no-salt-added black bean", "plain nonfat greek
 * yogurt"), so when every word doesn't fit, the leading ones may go, one at a
 * time, down to the last two: "black bean" still finds the store's black
 * beans, and the fuller fit always scores higher. Never down to one word, or
 * "peanut butter" would find plain butter.
 */
export function fit(key, productName) {
  const all = words(key);
  const what = all.filter((w) => !PREPARATION.has(w));
  const want = what.length ? what : all;
  const have = words(productName);
  for (let drop = 0; drop === 0 || want.length - drop >= 2; drop++) {
    const need = want.slice(drop);
    if (!need.length || !need.every((w) => have.includes(w))) continue;
    const extra = all.filter((w) => !need.includes(w) && have.includes(w)).length;
    const longer = COMPOUNDS.some((c) => c.length > all.length && all.every((w) => c.includes(w))
      && c.every((w) => have.includes(w)) && c.join(' ') !== all.join(' '));
    return need.length * 10 + extra * 2 - (longer ? 5 : 0);
  }
  return 0;
}

/** The catalog's best product for an ingredient, the newest on a tie, or null. */
export function bestProduct(key, products) {
  let best = null;
  let bestFit = 0;
  for (const p of products) {
    if (p.deleted_at) continue;
    const f = fit(key, p.name);
    if (f > bestFit || (f === bestFit && f > 0 && p.updated_at > best.updated_at)) { best = p; bestFit = f; }
  }
  return best;
}

/**
 * A list line with its product and how many to buy.
 *
 * The product is the one picked for this ingredient before, if any, or else
 * the catalog's best fit. The count is the one typed on this line, if any, or
 * else worked out (measures.js). `need` is the weights that would let the count
 * be worked out better, for learnMeasures.
 */
export function lineFor(item, { products, usuals, measures }) {
  const usual = usualFor(item.ingredient_key, usuals);
  const product = usual
    ? (products.find((p) => !p.deleted_at && p.walmart_item_id === usual.walmart_item_id)
      ?? { walmart_item_id: usual.walmart_item_id, name: usual.label || `Walmart item ${usual.walmart_item_id}` })
    : bestProduct(item.ingredient_key, products);
  if (!product) return { item, product: null, count: null, chosen: false, need: [] };

  const worked = packagesFor({ key: item.ingredient_key, qty: item.qty, unit: item.unit }, product.name, measures);
  const typed = typedCount(item);
  return { item, product, count: typed ?? worked.count, chosen: Boolean(usual), need: typed ? [] : worked.need };
}

const typedCount = (item) => (Number(item.buy_qty) > 0 ? Number(item.buy_qty) : null);

/** How many of this product the line buys: typed on the line, or worked out. */
export function countFor(item, productName, measures) {
  return typedCount(item)
    ?? packagesFor({ key: item.ingredient_key, qty: item.qty, unit: item.unit }, productName, measures).count;
}

/**
 * The add-to-cart link for what's still to buy, from lineFor's lines.
 *
 * Lines with no product come back in `skipped` so the button can name them. A
 * product two lines share is one entry with their counts added. A count of 1 is
 * the bare id.
 */
export function cartLink(lines) {
  const quantities = new Map();
  const skipped = [];

  for (const { item, product, count } of lines) {
    if (item.have || item.deleted_at) continue;
    const id = product?.walmart_item_id;
    if (!id || !/^\d+$/.test(id)) { skipped.push(item.label); continue; }
    quantities.set(id, (quantities.get(id) ?? 0) + Math.max(1, Math.ceil(Number(count) || 1)));
  }

  const parts = [...quantities].map(([id, qty]) => (qty === 1 ? id : `${id}|${qty}`));
  return {
    url: parts.length ? `${WALMART_CART_URL}?items=${parts.join(',')}` : null,
    count: parts.length,
    skipped,
  };
}

// ---- the plan -----------------------------------------------------------------

/** A recipe on the plan: its portions, and what it makes so the list can scale it. */
export function batchFor(recipe, portions) {
  return {
    recipe_id: recipe.id,
    title: recipe.title ?? 'Recipe',
    portions,
    makes: recipeYield(recipe),
  };
}

/** "Makes 4 → cook ×1¼", or what to do when the recipe doesn't say what it makes. */
export function scaleLine(batch) {
  if (!batch.makes) return `Servings not listed · cook enough for ${batch.portions}`;
  const scale = batch.portions / batch.makes;
  const quarter = Math.round(scale * 4) / 4;
  const shown = Math.abs(quarter - scale) < 0.01 && quarter > 0
    ? amountLabel(quarter, null)
    : String(Math.round(scale * 100) / 100);
  return `Makes ${batch.makes} → cook ×${shown}`;
}

/** The plan on screen: the most recently accepted one either of you can see. */
export function currentPlan(plans) {
  let best = null;
  for (const p of plans) {
    if (p.deleted_at) continue;
    if (!best || p.accepted_at > best.accepted_at) best = p;
  }
  return best;
}

/** The Monday of the week a date falls in, as a date-only string. */
export function weekOf(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return toDateOnly(d);
}

async function ask(body) {
  if (!navigator.onLine) throw new Error('Making a list needs a connection.');
  const { data, error } = await supabase.functions.invoke('plan-week', { body });
  // The function answers a readable failure as 200 with `error`, as read-food-photo does.
  if (error) throw new Error(error.message ?? String(error));
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * A recipe's ingredients as shopping entries, from the lines the recipes app
 * already read ({qty, unit, size, name, staple} each), or null when it hasn't.
 * A container with its size given ("2 can (15 oz)") becomes that much of the
 * size's unit (30 oz), which is what a product's size is compared with.
 * Headings and unreadable lines are null there, and skipped here.
 */
export function itemsOf(recipe) {
  const items = recipe?.ingredient_items;
  if (!Array.isArray(items)) return null;
  return items.filter((i) => i && String(i.name ?? '').trim()).map((i) => {
    const name = String(i.name).trim();
    const sized = i.qty != null && i.size?.qty > 0 && i.size?.unit;
    return {
      key: name.toLowerCase().replace(/\s+/g, ' '),
      name,
      qty: sized ? i.qty * i.size.qty : (i.qty ?? null),
      unit: sized ? i.size.unit : (i.unit ?? null),
      staple: i.staple === true,
    };
  });
}

/**
 * Every recipe's shopping entries, by recipe id: read from the recipe where
 * the recipes app has read its lines, which is instant, and from Gemini only
 * for the ones it hasn't.
 */
export async function ingredientsFor(recipeIds, recipesById) {
  const out = {};
  const unread = [];
  for (const id of recipeIds) {
    const items = itemsOf(recipesById.get(id));
    if (items) out[id] = items;
    else unread.push(id);
  }
  if (unread.length) Object.assign(out, await readIngredients(unread));
  return out;
}

/** Each recipe's ingredients as shopping entries, by recipe id, read by Gemini. */
export async function readIngredients(recipeIds) {
  const data = await ask({ mode: 'ingredients', recipe_ids: recipeIds });
  return data.recipes ?? {};
}

/**
 * Save the week's batches and their list. Pantry staples start ticked as
 * already had — salt and oil on every week's list would bury what actually
 * needs buying.
 */
export async function acceptPlan({ batches, lines, email, now = new Date() }) {
  const plan = await local.save('meal_plans', {
    week_of: weekOf(now),
    meals: batches,
    accepted_at: now.toISOString(),
  }, email);

  for (const line of lines) {
    await local.save('shopping_items', {
      plan_id: plan.id,
      ingredient_key: line.key,
      label: line.label,
      qty: line.qty,
      unit: line.unit,
      recipes: line.recipes,
      have: line.staple,
    }, email);
  }
  sync.nudge();
  return plan;
}

/** Tick or untick. The row keeps its owner when the other of you does it. */
export async function setHave(item, have) {
  const row = await local.save('shopping_items', { ...item, have }, item.owner_email);
  sync.nudge();
  return row;
}

/** A line's count, typed over the worked-out one; null goes back to working it out. */
export async function setBuyQty(item, qty) {
  const n = qty == null ? null : Math.round(Number(qty));
  if (n != null && !(n >= 1 && n <= 99)) throw new Error('Quantity must be 1 to 99.');
  const row = await local.save('shopping_items', { ...item, buy_qty: n }, item.owner_email);
  sync.nudge();
  return row;
}

/**
 * Add a product to the catalog, or rename the one already there with the same
 * item number. Shared to Plates or pasted, it is the same product either way.
 */
export async function addProduct({ itemId, name, brand }, email, products) {
  const existing = products.find((p) => !p.deleted_at && p.walmart_item_id === itemId);
  const row = await local.save('walmart_products', {
    ...(existing ?? {}),
    walmart_item_id: itemId,
    // No name rather than a made-up one: the list matches on it, and the app asks for it.
    name: String(name ?? '').trim() || existing?.name || '',
    // Undefined keeps the brand already there; '' is someone clearing it.
    brand: brand === undefined ? (existing?.brand ?? '') : String(brand).trim(),
  }, existing?.owner_email ?? email);
  sync.nudge();
  return row;
}

/**
 * Ask once what one `unit` of each ingredient weighs, and keep the answers, so
 * the same question never goes to Gemini again. `needs` is [{key, name, unit}].
 * Returns the rows saved.
 */
export async function learnMeasures(needs, email, measures) {
  if (!needs.length) return [];
  const data = await ask({ mode: 'measures', items: needs });
  const saved = [];
  for (const m of data.measures ?? []) {
    const existing = measures.find((r) => !r.deleted_at && r.ingredient_key === m.key && r.unit === m.unit);
    saved.push(await local.save('ingredient_measures', {
      ...(existing ?? {}),
      ingredient_key: m.key,
      unit: m.unit,
      grams: m.grams,
    }, existing?.owner_email ?? email));
  }
  sync.nudge();
  return saved;
}

/** Remember this product for an ingredient, or change what was remembered. */
export async function saveUsual({ id, key, link, label, qty }, email, existing = null) {
  const itemId = walmartItemId(link);
  if (!itemId) throw new Error('That isn\'t a Walmart product link. It should look like walmart.com/ip/…/12345678.');
  const count = Math.round(Number(qty));
  if (!(count >= 1 && count <= 99)) throw new Error('Quantity must be 1 to 99.');

  const row = await local.save('walmart_items', {
    ...(existing ?? {}),
    ...(id ? { id } : {}),
    ingredient_key: key,
    walmart_item_id: itemId,
    label: String(label ?? '').trim(),
    default_qty: count,
  }, email);
  sync.nudge();
  return row;
}

export async function removeUsual(id) {
  const row = await local.remove('walmart_items', id);
  sync.nudge();
  return row;
}
