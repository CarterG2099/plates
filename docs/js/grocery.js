/**
 * grocery.js — Sunday meal prep: one or two recipes cooked in a batch big
 * enough for the week, the shopping list they make, the link that puts that
 * list in a Walmart cart, and the recipes saved as Meals to log from search.
 *
 * One plan for the household. The three tables are read and written the way the
 * logs are read — by the owner and whoever they share with — so either of you
 * can tick things off the same list.
 *
 * The week is counted in portions, not days: dinners (and sometimes lunches)
 * times the people eating. The plan-week function suggests the recipes as an
 * unsaved draft; only taking it to the shopping list writes anything. After that the
 * list and the usuals are local-first like everything else.
 *
 * Walmart has no cart API. Its add-to-cart link takes item numbers, so each
 * ingredient is mapped once to a product you paste a link for (a "usual"), and
 * the button builds the link from those.
 */

import { supabase } from './supabase.js';
import * as local from './local.js';
import * as sync from './sync.js';
import { toDateOnly, saveCombo } from './food.js';

/** A week of Sunday prep: five dinners each, no lunches, until changed. */
export const DEFAULT_PREP = { dinners: 5, lunches: 0 };

/** Batches cooked on a Sunday: one or two recipes. */
export const MAX_BATCHES = 2;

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
  const name = (title || text).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return { itemId: walmartItemId(link), name };
}

const words = (text) => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  .split(/[^a-z0-9]+/).filter(Boolean)
  // "beans" is "bean": ingredient keys are singular, product names often aren't.
  .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

/**
 * The ingredients a shared product could be for, best guess first: this week's
 * list, then anything mapped before. An ingredient fits when every word of it
 * is in the product's name, and more words is a closer fit ("black bean" over
 * "bean"). An unmapped line on this week's list wins a tie, since that's the
 * gap the share is most likely filling.
 */
export function ingredientChoices(name, items, usuals) {
  const choices = new Map();
  for (const item of items) {
    if (!choices.has(item.ingredient_key)) {
      choices.set(item.ingredient_key, { key: item.ingredient_key, label: item.label, onList: true });
    }
  }
  for (const u of usuals) {
    if (!u.deleted_at && !choices.has(u.ingredient_key)) {
      choices.set(u.ingredient_key, { key: u.ingredient_key, label: u.ingredient_key, onList: false });
    }
  }

  const have = new Set(words(name));
  return [...choices.values()]
    .map((c) => {
      const need = words(c.label);
      const score = need.length && need.every((w) => have.has(w)) ? need.length : 0;
      return { ...c, mapped: Boolean(usualFor(c.key, usuals)), score };
    })
    .sort((a, b) => b.score - a.score
      || Number(b.onList && !b.mapped) - Number(a.onList && !a.mapped)
      || a.label.localeCompare(b.label));
}

// ---- amounts ------------------------------------------------------------------

/** Grams and millilitres per unit. Units outside these only add to themselves. */
const MASS = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };
const VOLUME = { ml: 1, l: 1000, tsp: 4.92892, tbsp: 14.7868, cup: 236.588, 'fl oz': 29.5735 };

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

/**
 * The add-to-cart link for what's still to buy.
 *
 * Only items mapped to a numeric Walmart id go in; the rest come back in
 * `skipped` so the button can name them. A product two ingredients share is
 * one entry with their quantities added. A quantity of 1 is the bare id.
 */
export function cartLink(items, usuals) {
  const quantities = new Map();
  const skipped = [];

  for (const item of items) {
    if (item.have || item.deleted_at) continue;
    const usual = usualFor(item.ingredient_key, usuals);
    const id = usual?.walmart_item_id;
    if (!id || !/^\d+$/.test(id)) { skipped.push(item.label); continue; }
    const qty = Math.max(1, Math.ceil(Number(usual.default_qty) || 1));
    quantities.set(id, (quantities.get(id) ?? 0) + qty);
  }

  const parts = [...quantities].map(([id, qty]) => (qty === 1 ? id : `${id}|${qty}`));
  return {
    url: parts.length ? `${WALMART_CART_URL}?items=${parts.join(',')}` : null,
    count: parts.length,
    skipped,
  };
}

// ---- the plan -----------------------------------------------------------------

/** Portions to cook: every dinner and lunch, for everyone eating. */
export function portionCount({ dinners, lunches, people }) {
  return Math.max(0, (Number(dinners) || 0) + (Number(lunches) || 0)) * Math.max(1, Number(people) || 1);
}

/** Portions shared as evenly as they go, the odd ones to the first batches. */
export function splitPortions(total, batches) {
  if (batches < 1) return [];
  const base = Math.floor(total / batches);
  return Array.from({ length: batches }, (_, i) => base + (i < total - base * batches ? 1 : 0));
}

const RECIPE_MACROS = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg'];

/**
 * The batches for these picks: each recipe, its share of the portions, and
 * its per-serving macros as they stand now — a portion is one of the recipe's
 * servings, and the plan keeps its own copy so an edited recipe can't change
 * what a portion logged on Thursday weighed in at.
 */
export function batchesFor(picks, total, recipesById) {
  const shares = splitPortions(total, picks.length);
  return picks.map((pick, i) => {
    const recipe = recipesById.get(pick.recipe_id) ?? {};
    const batch = {
      recipe_id: pick.recipe_id,
      title: recipe.title ?? pick.title ?? 'Recipe',
      portions: shares[i],
      makes: recipeYield(recipe),
      reason: pick.reason ?? '',
    };
    for (const m of RECIPE_MACROS) {
      const v = recipe[m];
      batch[m] = v == null || v === '' ? null : Number(v);
    }
    return batch;
  });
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
  if (!navigator.onLine) throw new Error('Suggesting recipes needs a connection.');
  const { data, error } = await supabase.functions.invoke('plan-week', { body });
  // The function answers a readable failure as 200 with `error`, as read-food-photo does.
  if (error) throw new Error(error.message ?? String(error));
  if (data?.error) throw new Error(data.error);
  return data;
}

/** Recipes to batch-cook: [{recipe_id, reason}]. Nothing is saved. */
export async function suggestRecipes({ batches, portions, exclude = [] }) {
  const data = await ask({ mode: 'plan', batches, portions, exclude });
  return data.picks ?? [];
}

/** Each recipe's ingredients as shopping entries, by recipe id. */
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

/**
 * The prep's recipes as Meals, one portion each, so a portion is logged from
 * search like any other meal rather than from the Plan tab.
 *
 * Each of you gets your own copy: the plan is shared, but a meal belongs to
 * whoever logs it, and only the owner may write it. So this runs on each
 * phone for its own person, whichever phone made the plan.
 *
 * A Meal never changes once made. Prepping the same recipe again reuses the
 * one you have when the macros still match, and adds a new one, named by the
 * prep date, when they don't, so last month's version stays as it was.
 *
 * The id comes from the plan, the recipe and the person, so running this twice,
 * or on two phones at once, writes the same row, and a Meal you deleted stays
 * deleted rather than coming back on the next sync. So `combos` must include
 * the deleted ones.
 */
export async function prepMeals(plan, combos, email, locale) {
  if (!plan || !email) return [];
  const made = [];
  for (const batch of plan.meals ?? []) {
    // A meal with no calories logs nothing; the batch card already says why.
    if (batch.calories == null) continue;
    const id = await prepMealId(plan.id, batch.recipe_id, email);
    if (combos.some((c) => c.id === id)) continue;
    if (combos.some((c) => c.owner_email === email && !c.deleted_at && sameMeal(c, batch))) continue;

    const day = new Date(plan.accepted_at).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    const item = { food_id: null, name: batch.title, recipe_id: batch.recipe_id, quantity: 1, unit: 'serving' };
    for (const m of RECIPE_MACROS) item[m] = batch[m] ?? null;
    made.push(await saveCombo({ id, name: `${batch.title} · ${day}`, items: [item] }, email));
  }
  return made;
}

/** A Meal that is exactly one portion of this recipe at these macros. */
function sameMeal(combo, batch) {
  const items = combo.items ?? [];
  if (items.length !== 1) return false;
  const [item] = items;
  return item.recipe_id === batch.recipe_id && Number(item.quantity) === 1
    && RECIPE_MACROS.every((m) => (item[m] ?? null) === (batch[m] ?? null));
}

/** A uuid that is always the same for this plan, recipe and person. */
async function prepMealId(planId, recipeId, email) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(`prep-meal:${planId}:${recipeId}:${email.toLowerCase()}`))).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;   // version 5, name-based
  bytes[8] = (bytes[8] & 0x3f) | 0x80;   // RFC 4122 variant
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Tick or untick. The row keeps its owner when the other of you does it. */
export async function setHave(item, have) {
  const row = await local.save('shopping_items', { ...item, have }, item.owner_email);
  sync.nudge();
  return row;
}

/** Map an ingredient to a Walmart product, or change the mapping. */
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
