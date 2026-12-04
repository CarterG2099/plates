/**
 * recipe-nutrition.js — a recipe's nutrition added up from its ingredients.
 *
 * The recipes app's numbers were mostly a Gemini estimate of the whole dish, or
 * nothing at all. Here each ingredient line is weighed (measures.js, the same
 * weights the shopping list uses), priced with USDA's figures per 100 g for
 * that ingredient (remembered for the household in ingredient_nutrition, the
 * same records a cook's changes use), added up and divided by the servings.
 * So a recipe and the changes made while cooking it come from one source.
 *
 * A recipe is only written back once every line with an amount is worked out;
 * until then it keeps its old numbers and says what's missing. A line with no
 * amount ("salt to taste") counts as nothing, as any nutrition label would.
 * Numbers typed in by hand are never replaced without asking.
 *
 * The result goes onto the recipe itself (plates.set_recipe_nutrition), so the
 * recipes app shows the same numbers Plates logs.
 */
import * as local from './local.js';
import { supabase } from './supabase.js';
import { gramsOf } from './measures.js';
import { nutritionOf, nutritionKey } from './cook.js';

export { nutritionKey };

/** The recipe's own columns, per serving. */
export const FIGURES = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg'];
const PLACES = { calories: 0, sodium_mg: 0, protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 1 };
const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Where the recipe's numbers came from, as the recipes app stores it. */
export const SOURCE = 'ingredients';

/**
 * Each ingredient line as it's weighed and priced: its place in
 * ingredient_items (headings included, as cook records count), name, amount in
 * the line's own unit (a sized container already in its size's unit), the key
 * its weight is known by, the key its nutrition is known by.
 */
export function linesOf(recipe) {
  const raw = Array.isArray(recipe?.ingredient_items) ? recipe.ingredient_items : [];
  const out = [];
  raw.forEach((item, i) => {
    const name = String(item?.name ?? '').trim();
    if (!name) return;
    const sized = item.qty != null && item.size?.qty > 0 && item.size?.unit;
    out.push({
      i,
      name,
      key: name.toLowerCase().replace(/\s+/g, ' '),
      nutritionKey: nutritionKey(name, item.unit),
      qty: sized ? item.qty * item.size.qty : (item.qty ?? null),
      unit: sized ? item.size.unit : (item.unit ?? null),
    });
  });
  return out;
}

/**
 * Add the recipe up.
 *
 * Returns {complete, perServing, lines, needWeights, needNutrition, missing}:
 * `lines` one per ingredient with its grams, calories and USDA match (or what
 * it's waiting for); `perServing` the figures per serving, only when complete;
 * `needWeights` [{key, name, unit}] and `needNutrition` [key] to look up; and
 * `missing` what stops it in words.
 */
export function workOut(recipe, nutrition, learned = []) {
  const servings = Number(recipe?.servings_count);
  const totals = Object.fromEntries(FIGURES.map((f) => [f, null]));
  const lines = [];
  const needWeights = [];
  const needNutrition = [];

  for (const line of linesOf(recipe)) {
    if (line.qty == null) { lines.push({ ...line, grams: null, calories: null, waiting: null, counted: false }); continue; }
    const g = gramsOf(line.qty, line.unit, line.key, learned);
    if (g.need) {
      needWeights.push({ key: line.key, name: line.name, unit: g.need });
      lines.push({ ...line, grams: null, calories: null, waiting: 'weight', counted: true });
      continue;
    }
    const record = nutritionOf(line.nutritionKey, nutrition);
    if (!record) {
      needNutrition.push(line.nutritionKey);
      lines.push({ ...line, grams: round(g.grams, 0), calories: null, waiting: 'nutrition', counted: true });
      continue;
    }
    for (const f of FIGURES) {
      const per = record.per100?.[f];
      if (per != null) totals[f] = (totals[f] ?? 0) + (g.grams / 100) * Number(per);
    }
    lines.push({
      ...line,
      grams: round(g.grams, 0),
      calories: round((g.grams / 100) * Number(record.per100?.calories ?? 0), 0),
      match: record.usda_name,
      waiting: null,
      counted: true,
    });
  }

  const missing = [];
  if (!lines.length) missing.push('its ingredients read into amounts');
  if (!(servings > 0)) missing.push('how many servings it makes');
  const waiting = lines.filter((l) => l.waiting);
  if (waiting.length) missing.push(`${waiting.length === 1 ? 'one ingredient' : `${waiting.length} ingredients`} still to look up`);

  const complete = missing.length === 0;
  const perServing = complete
    ? Object.fromEntries(FIGURES.map((f) => [f, totals[f] == null ? null : round(totals[f] / servings, PLACES[f])]))
    : null;

  return {
    complete,
    perServing,
    lines,
    needWeights: needWeights.filter((n, k) => needWeights.findIndex((o) => o.key === n.key && o.unit === n.unit) === k),
    needNutrition: [...new Set(needNutrition)],
    missing,
  };
}

/** Whether the recipe's stored numbers already say this. */
export function matches(recipe, perServing) {
  if (recipe?.nutrition_source !== SOURCE) return false;
  return FIGURES.every((f) => {
    const a = recipe[f] == null || recipe[f] === '' ? null : Number(recipe[f]);
    const b = perServing[f];
    return a == null || b == null ? a === b : Math.abs(a - b) < 10 ** -PLACES[f] / 2;
  });
}

/**
 * Whether to write the worked-out numbers onto the recipe: complete, different
 * from what's there, and not over numbers someone typed in.
 */
export function shouldWrite(recipe, result) {
  return result.complete && recipe?.nutrition_source !== 'manual' && !matches(recipe, result.perServing);
}

/** Write the numbers onto the recipe. `replaceManual` only when someone chose to. */
export async function writeBack(recipe, perServing, { replaceManual = false } = {}) {
  const { error } = await supabase.schema('plates').rpc('set_recipe_nutrition', {
    p_recipe: recipe.id,
    p_figures: perServing,
    p_replace_manual: replaceManual,
  });
  if (error) throw error;
  Object.assign(recipe, perServing, { nutrition_source: SOURCE });
}

/** Keep the household's recipes worked out; only one pass at a time. */
let running = null;

/**
 * Work out every recipe, looking up the weights and ingredients nobody has
 * yet, and write back the ones that are complete and changed.
 *
 * `learn` does the lookups (weights by Gemini, nutrition by USDA) and returns
 * fresh {nutrition, learned}; it's passed in so this stays testable and the
 * app decides how. Returns {written, incomplete}.
 */
export function keepUp(recipes, { nutrition, learned, learn }) {
  if (running) return running;
  running = (async () => {
    let state = { nutrition, learned };
    const first = recipes.map((r) => workOut(r, state.nutrition, state.learned));
    const needWeights = first.flatMap((w) => w.needWeights)
      .filter((n, k, all) => all.findIndex((o) => o.key === n.key && o.unit === n.unit) === k);
    const needNutrition = [...new Set(first.flatMap((w) => w.needNutrition))];
    if ((needWeights.length || needNutrition.length) && navigator.onLine) {
      state = await learn({ needWeights, needNutrition });
    }
    let written = 0;
    const incomplete = [];
    for (const recipe of recipes) {
      const result = workOut(recipe, state.nutrition, state.learned);
      if (!result.complete) { incomplete.push(recipe.id); continue; }
      if (!shouldWrite(recipe, result) || !navigator.onLine) continue;
      await writeBack(recipe, result.perServing);
      written++;
    }
    return { written, incomplete };
  })().finally(() => { running = null; });
  return running;
}

/**
 * Work out one recipe now, because someone asked: after any pass already
 * going, so the two don't look the same things up at once.
 */
export async function workOutNow(recipe, options) {
  while (running) await running.catch(() => {});
  return keepUp([recipe], options);
}

/** Keys looked up and found nothing for, so they aren't asked again every pass. */
export async function missedKeys() {
  return new Set(await local.getMeta('nutrition-missed', []));
}

export async function rememberMissed(keys) {
  const all = await missedKeys();
  for (const k of keys) all.add(k);
  await local.setMeta('nutrition-missed', [...all]);
}
