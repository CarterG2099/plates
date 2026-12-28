/**
 * week.js — where the week's cooking is at, for the Plan screen.
 *
 * Where the week is comes from what is already kept: the plan, the cook
 * records and the batches they became. Nothing here is stored except that a
 * batch has none left.
 *
 * The fridge: every batch made, until someone says none is left. Portions
 * aren't counted down from the log, as not every portion gets logged and the
 * count was more often wrong than right. None left is kept on the cook
 * record's `weigh` as `left: {portions: 0, at}`.
 */
import { openRunFor, pastBatches, saveRun } from './cook.js';
import * as local from './local.js';
import * as sync from './sync.js';

/** A batch made since this plan was accepted: the recipe on it is made. */
function madeSince(recipeId, runs, since) {
  return (runs ?? [])
    .filter((r) => !r.deleted_at && r.food_id && Number(r.recipe_id) === Number(recipeId)
      && String(r.started_at ?? '') >= String(since ?? ''))
    .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0] ?? null;
}

/**
 * The week on the plan: its stage and each recipe's status.
 *
 * Stage is 'list' with no plan, 'done' once every recipe on it is made, else
 * 'cook'. Each recipe is {recipe_id,
 * title, portions, status, run}: status 'made' (run is the batch, or null when
 * it was made without weighing: marked so, or logged from the recipe itself
 * since), 'cooking' (run is the cook) or 'ready'.
 */
export function weekOf({ plan, runs, log = [], foods = [], now = Date.now() }) {
  if (!plan) return { stage: 'list', recipes: [], made: 0 };
  const eaten = eatenFromRecipe(log ?? [], foods ?? [], plan.accepted_at);
  const recipes = (plan.meals ?? []).map((meal) => {
    const base = { recipe_id: meal.recipe_id, title: meal.title, portions: meal.portions, run: null };
    const made = madeSince(meal.recipe_id, runs, plan.accepted_at);
    if (made) return { ...base, status: 'made', run: made };
    if (meal.made_at || eaten.has(Number(meal.recipe_id))) return { ...base, status: 'made' };
    const open = openRunFor(meal.recipe_id, runs, now);
    if (open) return { ...base, status: 'cooking', run: open };
    return { ...base, status: 'ready' };
  });
  const madeCount = recipes.filter((r) => r.status === 'made').length;
  let stage = 'cook';
  if (recipes.length && madeCount === recipes.length) stage = 'done';
  return { stage, recipes, made: madeCount };
}

/**
 * Recipes someone ate from the recipe itself since `since`: logged as the
 * recipe's food, not a weighed batch's, so it was made without weighing it.
 */
function eatenFromRecipe(log, foods, since) {
  const recipeOf = new Map(foods.filter((f) => f.source === 'recipe')
    .map((f) => [f.id, Number(f.recipe_id)]));
  const ids = new Set();
  for (const e of log) {
    if (e.deleted_at || e.is_planned || Date.parse(e.logged_at) < Date.parse(since)) continue;
    if (recipeOf.has(e.food_id)) ids.add(recipeOf.get(e.food_id));
  }
  return ids;
}

/**
 * Made without weighing it in Plates: kept on the plan's own entry for the
 * recipe, so the week can finish. There's no batch, so nothing goes in the fridge.
 */
export async function markMade(plan, recipeId, now = new Date()) {
  const meals = (plan.meals ?? []).map((m) => (Number(m.recipe_id) === Number(recipeId)
    ? { ...m, made_at: now.toISOString() } : m));
  const row = await local.save('meal_plans', { ...plan, meals }, plan.owner_email);
  sync.nudge();
  return row;
}

/**
 * The batches still in the fridge, newest first: each {run, food, made}, made
 * being the portions it was split into, or null when it never was. A batch
 * stays until someone says none is left.
 */
export function inFridge(runs, foods) {
  return pastBatches(runs, foods, 50).flatMap(({ run, food }) => {
    const left = run.weigh?.left;
    if (left && Number(left.portions) <= 0) return [];
    const made = Number(run.weigh?.portions);
    return [{ run, food, made: made > 0 ? made : null }];
  });
}

/** None left: the batch leaves the fridge. Kept on its record, with when. */
export function clearBatch(run, email, now = new Date()) {
  return saveRun({ ...run, weigh: { ...(run.weigh ?? {}), left: { portions: 0, at: now.toISOString() } } }, email);
}
