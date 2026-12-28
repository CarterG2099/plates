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
 * recipes app shows the same numbers Plates logs, with the rest of its label
 * and its grams per serving for the recipes app's Nutrition Facts.
 */
import * as local from './local.js';
import { supabase } from './supabase.js';
// The add-up itself is in measures.js, which has no imports, so the recipes
// app's Calculate runs this same code on the same rows.
import { FIGURES, LABEL_FIGURES, LABEL_PLACES, PLACES, uniqueNeeds, workOut } from './measures.js';

/** Where the recipe's numbers came from, as the recipes app stores it. */
export const SOURCE = 'ingredients';

/** Two figures the same to their places; Postgres hands numbers back as text. */
function same(stored, worked, places) {
  const a = stored == null || stored === '' ? null : Number(stored);
  return a == null || worked == null ? a === worked : Math.abs(a - worked) < 10 ** -places / 2;
}

/**
 * Whether the recipe's stored numbers already say this: the six, the grams per
 * serving and the rest of the label. A recipe worked out before the label was
 * kept is written again, so the recipes app gets its label.
 */
export function matches(recipe, result) {
  if (recipe?.nutrition_source !== SOURCE) return false;
  const label = recipe.label_nutrients ?? {};
  return FIGURES.every((f) => same(recipe[f], result.perServing[f], PLACES[f]))
    && same(recipe.serving_grams, result.gramsPerServing, 0)
    && LABEL_FIGURES.every((f) => same(label[f], result.labelPerServing?.[f] ?? null, LABEL_PLACES[f]));
}

/**
 * Whether to write the worked-out numbers onto the recipe: complete, different
 * from what's there, and not over numbers someone typed in.
 */
export function shouldWrite(recipe, result) {
  return result.complete && recipe?.nutrition_source !== 'manual' && !matches(recipe, result);
}

/**
 * Write a complete workOut result onto the recipe: the six figures, the rest of
 * the label and the grams per serving. `replaceManual` only when someone chose to.
 */
export async function writeBack(recipe, result, { replaceManual = false } = {}) {
  const { error } = await supabase.schema('plates').rpc('set_recipe_nutrition', {
    p_recipe: recipe.id,
    p_figures: { ...result.perServing, label: result.labelPerServing, serving_grams: result.gramsPerServing },
    p_replace_manual: replaceManual,
  });
  if (error) throw error;
  Object.assign(recipe, result.perServing, {
    nutrition_source: SOURCE,
    label_nutrients: result.labelPerServing,
    serving_grams: result.gramsPerServing,
  });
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
    const needWeights = uniqueNeeds(first.flatMap((w) => w.needWeights));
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
      await writeBack(recipe, result);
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
