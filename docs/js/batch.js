/**
 * batch.js — a pot of something cooked, weighed, and saved as a food you can
 * log by the portion or by the gram.
 *
 * A recipe knows its calories per serving and how many servings it makes; it
 * does not know what the cooked food weighs, which is what changes as water
 * cooks off. Weighing the pot full and taking off what it weighs empty gives
 * the cooked weight, and the recipe's total over that weight is right for any
 * spoonful: an uneven split, a different number of portions, or a bowl put on
 * the scale.
 *
 * Containers are the household's pots and dishes with their empty weights,
 * shared between the two of you like the Walmart catalog.
 */
import * as local from './local.js';
import * as sync from './sync.js';
import { recipeYield } from './grocery.js';
import { MACROS } from './food.js';

const round = (n, dp = 0) => Math.round(n * 10 ** dp) / 10 ** dp;

/** The household's containers, by name. */
export function containersOf(rows) {
  return (rows ?? []).filter((c) => !c.deleted_at)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Save a new container or a change to one. The name and empty weight are required. */
export async function saveContainer({ id, name, grams }, email) {
  const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
  const g = Number(grams);
  if (!clean) throw new Error('Give it a name.');
  if (!(g > 0)) throw new Error('Weigh it empty and type the grams.');
  const row = await local.save('containers', { ...(id ? { id } : {}), name: clean.slice(0, 60), grams: round(g, 1) }, email);
  sync.nudge();
  return row;
}

export async function removeContainer(id) {
  const row = await local.remove('containers', id);
  sync.nudge();
  return row;
}

/**
 * What a batch works out to, or null with `missing` naming what it still needs.
 *
 * `servings` is how many servings the recipe makes and `times` how many times
 * it was made (1.5 for one and a half), so the pot holds servings × times of
 * the recipe's per-serving figures. `full` is the pot weighed full, and the
 * container's empty weight comes off it; with no container, `full` is the food
 * alone (weighed with the scale zeroed on the pot). `adjust` is each figure's
 * difference from the recipe as written, from what changed while cooking.
 */
export function workOut({ recipe, servings, times, full, container, portions, adjust = {} }) {
  const made = Number(servings) * Number(times);
  const cooked = Number(full) - (container ? Number(container.grams) : 0);
  const count = Math.round(Number(portions));
  const missing = [
    !(recipe?.calories != null && recipe.calories !== '') && 'the recipe\'s calories',
    !(made > 0) && 'how many servings it makes',
    !(Number(full) > 0) && 'the weight',
    Number(full) > 0 && !(cooked > 0) && 'a weight heavier than the empty pot',
    !(count >= 1) && 'how many portions',
  ].filter(Boolean);
  if (missing.length) return { missing };

  // Each figure for the whole pot, with what was changed while cooking (see
  // cook.js), then a portion's share of it. A figure the recipe never had
  // stays unknown rather than becoming zero, whatever the changes add.
  const total = (m) => Math.max(0, Number(recipe[m]) * made + (Number(adjust[m]) || 0));
  const perPortion = {};
  for (const m of MACROS) {
    const v = recipe[m];
    perPortion[m] = v == null || v === '' ? null : round(total(m) / count, 1);
  }
  return {
    missing: [],
    servingsMade: round(made, 2),
    totalCalories: round(total('calories')),
    cooked: round(cooked),
    portions: count,
    portionGrams: round(cooked / count),
    perPortion,
  };
}

/** "Batch · Dec 3": tells two batches of the same chili apart in search. */
export function batchLabel(date) {
  return `Batch · ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

/**
 * Save the batch as a food. One serving is one portion, and the portion's
 * grams are its size, so the logger offers servings, grams and ounces alike.
 */
export async function saveBatch({ recipe, result, email, date = new Date(), changed = false }) {
  const food = await local.save('foods', {
    name: String(recipe.title ?? '').trim() || 'Batch',
    brand: batchLabel(date),
    barcode: null,
    source: 'manual',
    serving_qty: 1,
    serving_unit: 'serving',
    serving_size: result.portionGrams,
    serving_size_unit: 'g',
    serving_text: `1 of ${result.portions} portions, ${result.portionGrams} g${changed ? ', as cooked' : ''}`,
    ...result.perPortion,
  }, email);
  sync.nudge();
  return food;
}
