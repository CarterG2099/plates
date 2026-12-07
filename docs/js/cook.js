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
    let into = record?.per100;
    if (product?.basis === 'ml') {
      // Per 100 ml: as much of it as weighs 100 g, by what a cup of the
      // ingredient weighs, which is learned like any other weight.
      const ml100 = grams(100, 'ml', key, entry.name);
      if (ml100 == null) { changes.push({ ...entry, grams: round(put - out), waiting: 'weight' }); return; }
      into = Object.fromEntries(MACROS.map((m) => [m, product.per100?.[m] == null ? null : Number(product.per100[m]) * (100 / ml100)]));
    } else if (product) {
      into = product.per100;
    }
    const figure = (m) => {
      // A product that never gave a figure is not proof the food has none:
      // the generic match's stands in, or picking it took that figure out of
      // the batch and put nothing back.
      const inPer = into?.[m] ?? (product ? record?.per100?.[m] : null);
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
    // A line with no amount ("salt to taste") was never in the recipe's
    // figures, so nothing comes out for it, and skipping it changes nothing.
    // Asking its weight held the batch up with nothing to weigh.
    if (line.qty == null && line.status !== 'changed') continue;
    const planned = line.qty == null ? 0 : grams(line.qty, line.unit, line.key, line.name);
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

/**
 * Every unfinished cook from the last two days, newest first, one per recipe:
 * the Plan screen's "Cooking now". The same rule as openRunFor, so a cook shown
 * here is the one the sheet picks up.
 */
export function cookingNow(runs, now = Date.now()) {
  const seen = new Set();
  return (runs ?? [])
    .filter((r) => !r.deleted_at && !r.food_id && now - Date.parse(r.updated_at) < RESUME_MS)
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .filter((r) => !seen.has(Number(r.recipe_id)) && seen.add(Number(r.recipe_id)));
}

/**
 * Finished cooks and the batch each became, newest cooked first. A batch whose
 * food was removed isn't one any more.
 */
export function pastBatches(runs, foods, limit = 10) {
  const byId = new Map((foods ?? []).filter((f) => !f.deleted_at).map((f) => [f.id, f]));
  return (runs ?? [])
    .filter((r) => !r.deleted_at && r.food_id && byId.has(r.food_id))
    .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))
    .slice(0, limit)
    .map((run) => ({ run, food: byId.get(run.food_id) }));
}

export async function saveRun(run, email) {
  const row = await local.save('cook_runs', {
    ...run,
    // Stamped here, not left to the server's default: past batches sort by
    // it, and a batch saved offline is listed before it has ever synced.
    started_at: run.started_at ?? new Date().toISOString(),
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

/** Each unit a food's serving can be measured in, as grams or millilitres. */
const MEASURED = {
  g: ['g', 1], kg: ['g', 1000], oz: ['g', 28.349523125], lb: ['g', 453.59237],
  ml: ['ml', 1], l: ['ml', 1000], 'fl oz': ['ml', 29.5735295625],
};

/**
 * One of your foods per 100 g, or per 100 ml for one measured by volume, the
 * way an ingredient is added up: its figures are for serving_qty of its
 * serving_unit, which is a weight or volume itself or a serving that records
 * its own. Returns {basis: 'g' | 'ml', per100}, or null when nothing says how
 * much a serving is.
 */
export function per100OfFood(food) {
  const unit = (food?.serving_unit ?? '').trim().toLowerCase();
  const sizeUnit = (food?.serving_size_unit ?? '').trim().toLowerCase();
  const qty = Number(food?.serving_qty) || 1;
  let amount = null;
  if (MEASURED[unit]) amount = [MEASURED[unit][0], qty * MEASURED[unit][1]];
  else if (Number(food?.serving_size) > 0 && MEASURED[sizeUnit]) {
    amount = [MEASURED[sizeUnit][0], qty * Number(food.serving_size) * MEASURED[sizeUnit][1]];
  }
  if (!amount || food?.calories == null) return null;
  const [basis, total] = amount;
  return {
    basis,
    per100: Object.fromEntries(MACROS.map((m) => [m, food[m] == null ? null : round((Number(food[m]) * 100) / total, 2)])),
  };
}

/** "Great Value Greek Plain Nonfat Yogurt": the food as the line shows it. */
export function productName(food) {
  const brand = (food?.brand ?? '').trim();
  const name = (food?.name ?? '').trim();
  return brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name;
}

/** What a line keeps of the product, so changing the food later doesn't change the batch. */
function productSnapshot(row) {
  return row ? { food_id: row.food_id ?? null, name: row.name, basis: row.basis ?? 'g', per100: row.per100 } : null;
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
    ...per100OfFood(food),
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
