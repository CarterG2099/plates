/**
 * week.js — where the week's cooking is at, for the Plan screen.
 *
 * The week goes list → shop → cook → weigh. Which of those it is comes from
 * what is already kept: the plan and its shopping list, the cook records and
 * the batches they became. Nothing here is stored except how many portions of
 * a batch are left, when someone says so.
 *
 * Portions left: what the batch made, less every portion logged from it (by
 * anyone whose log is on this phone). Food doesn't always get logged, so
 * someone can say how many are left; that count then stands, less only what
 * is logged after it was said. It is kept on the cook record's `weigh`, beside
 * the portions it made.
 */
import { openRunFor, pastBatches, saveRun } from './cook.js';
import { setHave } from './grocery.js';
import * as local from './local.js';
import * as sync from './sync.js';

const round1 = (n) => Math.round(n * 10) / 10;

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
 * `cooking` is the screen's cooks under way, each {run, done, total}. Stage is
 * 'list' with no plan, 'done' once every recipe on it is made, 'shop' while
 * anything on the list is still to buy, 'weigh' when a cook under way has
 * every line in, else 'cook'. Each recipe is {recipe_id, title, portions,
 * status, toBuy, run}: status 'made' (run is the batch, or null when it was
 * made without weighing: marked so, or logged from the recipe itself since), 'cooking' (run is the cook), 'buy' (toBuy items on
 * the list name it) or 'ready'.
 */
export function weekOf({ plan, items, runs, cooking = [], log = [], foods = [], now = Date.now() }) {
  if (!plan) return { stage: 'list', recipes: [], toBuy: 0, bought: 0, total: 0, made: 0 };
  const list = (items ?? []).filter((i) => !i.deleted_at && i.plan_id === plan.id);
  const toBuy = list.filter((i) => !i.have);
  const eaten = eatenFromRecipe(log ?? [], foods ?? [], plan.accepted_at);
  const recipes = (plan.meals ?? []).map((meal) => {
    const base = { recipe_id: meal.recipe_id, title: meal.title, portions: meal.portions, toBuy: 0, run: null };
    const made = madeSince(meal.recipe_id, runs, plan.accepted_at);
    if (made) return { ...base, status: 'made', run: made };
    if (meal.made_at || eaten.has(Number(meal.recipe_id))) return { ...base, status: 'made' };
    const open = openRunFor(meal.recipe_id, runs, now);
    if (open) return { ...base, status: 'cooking', run: open };
    const need = toBuy.filter((i) => (i.recipes ?? []).includes(meal.title)).length;
    return { ...base, status: need ? 'buy' : 'ready', toBuy: need };
  });
  const madeCount = recipes.filter((r) => r.status === 'made').length;
  let stage = 'cook';
  if (recipes.length && madeCount === recipes.length) stage = 'done';
  else if (toBuy.length) stage = 'shop';
  else if (cooking.some((c) => c.total > 0 && c.done === c.total)) stage = 'weigh';
  return { stage, recipes, toBuy: toBuy.length, bought: list.length - toBuy.length, total: list.length, made: madeCount };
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

/** Shopped without the app: everything on the list still to buy, ticked. */
export async function boughtAll(items) {
  for (const item of items ?? []) if (!item.have) await setHave(item, true);
}

/** How many portions an entry is: a serving each, or its grams over a portion's. */
function portionsOf(entry, food) {
  const qty = Number(entry.quantity) || 0;
  if (entry.unit === 'g' && Number(food?.serving_size) > 0) return qty / Number(food.serving_size);
  return qty;
}

/**
 * What's left of a batch: {made, eaten, left, said}, or null when it was never
 * portioned. `said` is the count someone gave, if any; `eaten` is what was
 * logged since (or since it was made).
 */
export function portionsLeft(run, food, log) {
  const made = Number(run?.weigh?.portions);
  if (!(made > 0)) return null;
  const said = run.weigh.left ?? null;
  const since = said?.at ?? '';
  const eaten = (log ?? [])
    .filter((e) => !e.deleted_at && !e.is_planned && e.food_id === run.food_id && String(e.logged_at) > since)
    .reduce((sum, e) => sum + portionsOf(e, food), 0);
  const from = said ? Number(said.portions) : made;
  return { made, eaten: round1(eaten), left: Math.max(0, round1(from - eaten)), said };
}

/**
 * The batches still in the fridge, newest first: each {run, food, made, left,
 * low}, `low` at a quarter of the batch or less. A batch with none left isn't
 * in the fridge.
 */
export function inFridge(runs, foods, log) {
  return pastBatches(runs, foods, 50).flatMap(({ run, food }) => {
    const p = portionsLeft(run, food, log);
    if (!p || p.left <= 0) return [];
    return [{ run, food, made: p.made, left: p.left, low: p.left <= p.made / 4 }];
  });
}

/** Someone says how many are left: kept on the batch's record, with when. */
export function setLeft(run, portions, email, now = new Date()) {
  const n = Math.max(0, Math.round(Number(portions) || 0));
  return saveRun({ ...run, weigh: { ...(run.weigh ?? {}), left: { portions: n, at: now.toISOString() } } }, email);
}
