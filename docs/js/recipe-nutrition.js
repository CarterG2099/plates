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
import { FIGURES, PLACES, nutritionKey, nutritionLines, workOut } from './measures.js';

// The add-up itself is in measures.js, which has no imports, so the recipes
// app's Calculate runs this same code on the same rows.
export { FIGURES, nutritionKey, workOut };


/** Where the recipe's numbers came from, as the recipes app stores it. */
export const SOURCE = 'ingredients';

/** Each ingredient line as it's weighed and priced (see measures.js). */
export const linesOf = nutritionLines;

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
