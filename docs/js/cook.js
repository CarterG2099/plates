/**
 * cook.js — what actually went into a batch, line by line.
 *
 * A recipe's calories are for the recipe as written. Cooking it, a line gets
 * skipped (no poblanos at Walmart), measured differently (7 oz of green chiles,
 * not 6), or something goes in that the recipe never had. The cook record
 * holds those, and the batch's totals are the recipe's own plus what each
 * change adds or takes away. Lines cooked as written cost nothing to look up,
 * so only a change needs an ingredient's nutrition, and a small change can only
 * move the total a little.
 *
 * Each change is worked out in grams: the recipe's amount and yours through the
 * same weights the shopping list uses (measures.js), then USDA's figures per
 * 100 g for that ingredient, remembered for the household so each ingredient
 * is looked up once.
 *
 * A line can also say which product it was: one of your foods (Great Value
 * nonfat Greek yogurt) in place of the generic match, for that batch's
 * figures. The pick is remembered for the household (ingredient_products) and
 * taken again next time; the recipes app never reads it, so its figures, and
 * anyone cooking from it, keep the generic matches.
 *
 * The record is plates.cook_runs, saved as you go, so leaving the app mid-cook
 * loses nothing, and another app (the recipes app, cooking from its own page)
 * can fill in the same record for the batch sheet to pick up.
 */
import * as local from './local.js';
import * as sync from './sync.js';
import { supabase } from './supabase.js';
import { gramsOf, ingredientKey, nutritionLines, nutritionOf, uniqueNeeds } from './measures.js';
import { MACROS } from './food.js';

const round = (n, dp = 0) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Units offered for what you used: the line's own first, then the common ones. */
export const UNITS = ['g', 'oz', 'lb', 'cup', 'tbsp', 'tsp', 'each'];

export function unitsFor(unit) {
  return unit && !UNITS.includes(unit) ? [unit, ...UNITS] : UNITS;
}

/** A cook record is picked up again for two days after it was last touched. */
const RESUME_MS = 2 * 86_400_000;

/** "4.5 lb chicken breast", "12 oz diced green chile", "3 poblano pepper". */
export function amountText(qty, unit, name) {
  if (qty == null) return name;
  const n = round(Number(qty), 2);
  return [n, unit, name].filter((x) => x != null && x !== '').join(' ');
}

/**
 * The recipe's lines scaled to how many times it was made, each with what
 * happened to it in this cook: `status` is 'as written', 'changed' (with
 * `used` {qty, unit}) or 'skipped', and `done` is ticked off.
 *
 * `i` is the line's place in the recipe's own ingredient_items, headings
 * included, so the recipes app and Plates mean the same line by it.
 */
export function linesOf(recipe, times, run, products = []) {
  const saved = new Map((run?.lines ?? []).map((l) => [l.i, l]));
  return nutritionLines(recipe).map((item) => {
    const { i } = item;
    const s = saved.get(i) ?? {};
    // Set on the line, even to none, it's this cook's; else the household's last pick.
    const product = 'product' in s ? s.product : productSnapshot(nutritionOf(item.nutritionKey ?? item.key, products));
    const qty = item.qty == null ? null : item.qty * Number(times);
    return {
      i,
      key: item.key,
      nutritionKey: item.nutritionKey,
      name: item.name,
      qty,
      unit: item.unit,
      text: amountText(qty, item.unit, item.name),
      done: Boolean(s.done),
      status: s.status ?? 'as written',
      used: s.status === 'changed' ? { qty: s.qty, unit: s.unit } : null,
      match: s.match ?? null,
      product: product ?? null,
    };
  });
}

/**
 * What the changes add up to.
 *
 * Returns {adjust, changes, needWeights, needNutrition}: `adjust` is each
 * figure's total difference from the recipe as written; `changes` one entry per
 * changed, skipped or added line, or one made with a product you picked
 * (kind 'product'), with its grams and calories either way;
 * `needWeights` the [{key, name, unit}] nobody knows the weight of yet, and
 * `needNutrition` the ingredient keys with no nutrition remembered. A change
 * waiting on either adds nothing until it is known, and says so.
 */
export function changesOf(lines, extras, nutrition, learned = [], products = []) {
  const adjust = Object.fromEntries(MACROS.map((m) => [m, 0]));
  const changes = [];
  const needWeights = [];
  const needNutrition = [];

  const grams = (qty, unit, key, name) => {
    const g = gramsOf(qty, unit, key, learned);
    if (g.need) needWeights.push({ key, name, unit: g.need });
    return g.grams ?? null;
  };

  // `out` grams of the generic match come out of the recipe's total and `put`
  // grams go in: of the product when one was picked, else the same match.
  const add = (entry, key, out, put, product = null) => {
    if (out == null || put == null) { changes.push({ ...entry, grams: null, waiting: 'weight' }); return; }
    const record = product && out === 0 ? null : nutritionOf(key, nutrition);
    if (!record && !(product && out === 0)) {
      needNutrition.push(key);
      changes.push({ ...entry, grams: round(put - out), waiting: 'nutrition' });
      return;
    }
    const into = product ? product.per100 : record.per100;
    const figure = (m) => {
      const inPer = into?.[m];
      const outPer = record?.per100?.[m];
      return (inPer == null ? 0 : (put / 100) * Number(inPer)) - (outPer == null ? 0 : (out / 100) * Number(outPer));
    };
    for (const m of MACROS) adjust[m] += figure(m);
    changes.push({
      ...entry,
      grams: round(put - out),
      calories: round(figure('calories')),
      match: product ? product.name : record.usda_name,
      source: product ? 'food' : record.source ?? 'usda',
      waiting: null,
    });
  };

  for (const line of lines) {
    if (line.status === 'as written' && !line.product) continue;
    const key = line.nutritionKey ?? line.key;
    const entry = { i: line.i, name: line.name };
    const planned = grams(line.qty, line.unit, line.key, line.name);
    if (line.status === 'skipped') { add({ kind: 'skipped', ...entry }, key, planned, 0); continue; }
    const used = line.status === 'changed' ? grams(line.used?.qty, line.used?.unit, line.key, line.name) : planned;
    add({ kind: line.status === 'changed' ? 'changed' : 'product', ...entry }, key, planned, used, line.product);
  }
  for (const extra of extras ?? []) {
    const key = ingredientKey(extra.name);
    if (!key) continue;
    add({ kind: 'added', id: extra.id, name: extra.name }, key, 0, grams(extra.qty, extra.unit, key, extra.name),
      productSnapshot(nutritionOf(key, products)));
  }

  for (const m of MACROS) adjust[m] = round(adjust[m], 1);
  return {
    adjust,
    changes,
    needWeights: uniqueNeeds(needWeights),
    needNutrition: [...new Set(needNutrition)],
  };
}

// ---- the record -------------------------------------------------------------------

/** The household's latest unfinished cook of this recipe from the last two days, or null. */
export function openRunFor(recipeId, runs, now = Date.now()) {
  return (runs ?? [])
    .filter((r) => !r.deleted_at && !r.food_id && Number(r.recipe_id) === Number(recipeId)
      && now - Date.parse(r.updated_at) < RESUME_MS)
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0] ?? null;
}

export async function saveRun(run, email) {
  const row = await local.save('cook_runs', {
    ...run,
    times: Number(run.times) || 1,
    lines: run.lines ?? [],
    extras: run.extras ?? [],
  }, run.owner_email ?? email);
  sync.nudge();
  return row;
}

/** One line's part of the record, merged into it. */
export function withLine(run, i, fields) {
  const lines = (run.lines ?? []).filter((l) => l.i !== i);
  const before = (run.lines ?? []).find((l) => l.i === i) ?? { i };
  return { ...run, lines: [...lines, { ...before, ...fields }].sort((a, b) => a.i - b.i) };
}

// ---- nutrition ----------------------------------------------------------------------

/** USDA's reference foods for an ingredient, per 100 g, best match first. */
export async function lookUp(query) {
  const { data, error } = await supabase.functions.invoke('lookup-usda', { body: { mode: 'ingredient', query } });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data?.results ?? [];
}

/** Remember an ingredient's nutrition for the household, replacing what was there. */
export async function rememberNutrition(key, result, email, rows) {
  const existing = nutritionOf(key, rows);
  const row = await local.save('ingredient_nutrition', {
    ...(existing ? { id: existing.id } : {}),
    ingredient_key: ingredientKey(key),
    fdc_id: result.fdc_id ?? null,
    usda_name: result.name,
    source: result.source === 'fatsecret' ? 'fatsecret' : 'usda',
    per100: result.per100,
  }, existing?.owner_email ?? email);
  sync.nudge();
  return row;
}

// ---- the product you used ---------------------------------------------------------

const GRAMS_IN = { g: 1, oz: 28.349523125 };

/**
 * One of your foods per 100 g, the way an ingredient is added up: its figures
 * are for serving_qty of its serving_unit, which is grams or ounces itself or a
 * serving whose weight it records. null when nothing says what it weighs.
 */
export function per100OfFood(food) {
  const unit = (food?.serving_unit ?? '').trim().toLowerCase();
  const sizeUnit = (food?.serving_size_unit ?? '').trim().toLowerCase();
  const qty = Number(food?.serving_qty) || 1;
  const grams = GRAMS_IN[unit] ? qty * GRAMS_IN[unit]
    : unit === 'serving' && Number(food?.serving_size) > 0 && GRAMS_IN[sizeUnit]
      ? qty * Number(food.serving_size) * GRAMS_IN[sizeUnit]
      : null;
  if (!grams || food?.calories == null) return null;
  return Object.fromEntries(MACROS.map((m) => [m, food[m] == null ? null : round((Number(food[m]) * 100) / grams, 2)]));
}

/** "Great Value Greek Plain Nonfat Yogurt": the food as the line shows it. */
export function productName(food) {
  const brand = (food?.brand ?? '').trim();
  const name = (food?.name ?? '').trim();
  return brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name;
}

/** What a line keeps of the product, so changing the food later doesn't change the batch. */
function productSnapshot(row) {
  return row ? { food_id: row.food_id ?? null, name: row.name, per100: row.per100 } : null;
}

/** The foods a batch can use, those that say what they weigh, matching every word searched. */
export function productChoices(foods, term) {
  const words = String(term ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
  return (foods ?? [])
    .filter((f) => !f.deleted_at && per100OfFood(f))
    .filter((f) => {
      const hay = productName(f).toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => productName(a).localeCompare(productName(b)));
}

/** A line made with this food, kept for the household as that ingredient's product. */
export async function rememberProduct(key, food, email, rows) {
  const k = ingredientKey(key);
  const existing = nutritionOf(k, rows);
  const row = await local.save('ingredient_products', {
    ...(existing ? { id: existing.id } : {}),
    ingredient_key: k,
    food_id: food.id,
    name: productName(food),
    per100: per100OfFood(food),
  }, existing?.owner_email ?? email);
  sync.nudge();
  return productSnapshot(row);
}

/** Back to the generic match: the household's pick for it is forgotten. */
export async function forgetProduct(key, rows) {
  const existing = nutritionOf(key, rows);
  if (!existing) return;
  await local.remove('ingredient_products', existing.id);
  sync.nudge();
}

/**
 * Look up and remember each ingredient no one has yet, taking USDA's best
 * match. Returns the keys it found nothing for.
 */
export async function learnNutrition(keys, email, rows) {
  const missed = [];
  for (const key of keys) {
    // Asked for before the household's matches had synced, a key may have one
    // by now: looking it up again would replace someone's pick.
    if (nutritionOf(key, rows)) continue;
    const [best] = await lookUp(key);
    if (best) await rememberNutrition(key, best, email, rows);
    else missed.push(key);
  }
  return missed;
}
