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
 * The record is plates.cook_runs, saved as you go, so leaving the app mid-cook
 * loses nothing, and another app (the recipes app, cooking from its own page)
 * can fill in the same record for the batch sheet to pick up.
 */
import * as local from './local.js';
import * as sync from './sync.js';
import { supabase } from './supabase.js';
import { itemsOf } from './grocery.js';
import { gramsOf } from './measures.js';
import { MACROS } from './food.js';

const round = (n, dp = 0) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Units offered for what you used: the line's own first, then the common ones. */
export const UNITS = ['g', 'oz', 'lb', 'cup', 'tbsp', 'tsp', 'each'];

export function unitsFor(unit) {
  return unit && !UNITS.includes(unit) ? [unit, ...UNITS] : UNITS;
}

/**
 * The ingredient whose nutrition a line takes. A can is the canned food: "2 cans
 * great northern beans" are canned beans, about a third of dried beans'
 * calories by weight, and USDA's plain "great northern bean" is the dried one.
 */
export function nutritionKey(name, unit) {
  const key = String(name ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
  return unit === 'can' && !/\bcanned\b/.test(key) ? `canned ${key}` : key;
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
export function linesOf(recipe, times, run) {
  const raw = Array.isArray(recipe?.ingredient_items) ? recipe.ingredient_items : [];
  const places = raw.map((x, j) => j).filter((j) => raw[j] && String(raw[j].name ?? '').trim());
  const items = itemsOf(recipe) ?? [];
  const saved = new Map((run?.lines ?? []).map((l) => [l.i, l]));
  return items.map((item, n) => {
    const i = places[n];
    const s = saved.get(i) ?? {};
    const qty = item.qty == null ? null : item.qty * Number(times);
    return {
      i,
      key: item.key,
      nutritionKey: nutritionKey(item.name, raw[i]?.unit),
      name: item.name,
      qty,
      unit: item.unit,
      text: amountText(qty, item.unit, item.name),
      done: Boolean(s.done),
      status: s.status ?? 'as written',
      used: s.status === 'changed' ? { qty: s.qty, unit: s.unit } : null,
      match: s.match ?? null,
    };
  });
}

/** The nutrition remembered for an ingredient, or null. */
export function nutritionOf(key, rows) {
  const k = String(key ?? '').toLowerCase().trim();
  return (rows ?? []).filter((r) => !r.deleted_at && r.ingredient_key === k)
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0] ?? null;
}

/**
 * What the changes add up to.
 *
 * Returns {adjust, changes, needWeights, needNutrition}: `adjust` is each
 * figure's total difference from the recipe as written; `changes` one entry per
 * changed, skipped or added line with its grams and calories either way;
 * `needWeights` the [{key, name, unit}] nobody knows the weight of yet, and
 * `needNutrition` the ingredient keys with no nutrition remembered. A change
 * waiting on either adds nothing until it is known, and says so.
 */
export function changesOf(lines, extras, nutrition, learned = []) {
  const adjust = Object.fromEntries(MACROS.map((m) => [m, 0]));
  const changes = [];
  const needWeights = [];
  const needNutrition = [];

  const grams = (qty, unit, key, name) => {
    const g = gramsOf(qty, unit, key, learned);
    if (g.need) needWeights.push({ key, name, unit: g.need });
    return g.grams ?? null;
  };

  const add = (entry, key, deltaGrams) => {
    const record = nutritionOf(key, nutrition);
    if (deltaGrams == null) { changes.push({ ...entry, grams: null, waiting: 'weight' }); return; }
    if (!record) {
      needNutrition.push(key);
      changes.push({ ...entry, grams: round(deltaGrams), waiting: 'nutrition' });
      return;
    }
    for (const m of MACROS) {
      const per = record.per100?.[m];
      if (per != null) adjust[m] += (deltaGrams / 100) * Number(per);
    }
    changes.push({
      ...entry,
      grams: round(deltaGrams),
      calories: round((deltaGrams / 100) * Number(record.per100?.calories ?? 0)),
      match: record.usda_name,
      waiting: null,
    });
  };

  for (const line of lines) {
    if (line.status === 'as written') continue;
    const planned = grams(line.qty, line.unit, line.key, line.name);
    const used = line.status === 'skipped' ? 0 : grams(line.used?.qty, line.used?.unit, line.key, line.name);
    const delta = planned == null || used == null ? null : used - planned;
    add({ kind: line.status, i: line.i, name: line.name }, line.nutritionKey ?? line.key, delta);
  }
  for (const extra of extras ?? []) {
    const key = String(extra.name ?? '').toLowerCase().trim();
    if (!key) continue;
    add({ kind: 'added', id: extra.id, name: extra.name }, key, grams(extra.qty, extra.unit, key, extra.name));
  }

  for (const m of MACROS) adjust[m] = round(adjust[m], 1);
  return {
    adjust,
    changes,
    needWeights: needWeights.filter((n, i) => needWeights.findIndex((o) => o.key === n.key && o.unit === n.unit) === i),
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
    ingredient_key: String(key).toLowerCase().trim(),
    fdc_id: result.fdc_id ?? null,
    usda_name: result.name,
    per100: result.per100,
  }, existing?.owner_email ?? email);
  sync.nudge();
  return row;
}

/**
 * Look up and remember each ingredient no one has yet, taking USDA's best
 * match. Returns the keys it found nothing for.
 */
export async function learnNutrition(keys, email, rows) {
  const missed = [];
  for (const key of keys) {
    const [best] = await lookUp(key);
    if (best) await rememberNutrition(key, best, email, rows);
    else missed.push(key);
  }
  return missed;
}
