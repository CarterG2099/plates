/**
 * The Plan screen's week and fridge: the stage the week is at and each recipe's
 * status (week.js), what's left of each batch, saying how many are left, and
 * the screen that shows them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const week = await import('../docs/js/week.js');
const grocery = await import('../docs/js/grocery.js');
const local = await import('../docs/js/local.js');

const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const ME = 'me@example.com';
const PARTNER = 'partner@example.com';
const HOUR = 3_600_000;

const PLAN = { id: 'plan', accepted_at: '2026-12-14T10:00:00.000Z', meals: [
  { recipe_id: 38, title: 'White Chili', portions: 6 },
  { recipe_id: 39, title: 'Burrito Bowls', portions: 6 },
  { recipe_id: 40, title: 'Lemon Chicken', portions: 4 },
] };
const item = (label, recipes, have, extra = {}) => ({ id: label, plan_id: 'plan', label, recipes, have, ...extra });
const NOW = Date.parse('2026-12-14T18:00:00.000Z');

// ---- the week ------------------------------------------------------------------------

test('no plan yet: the week starts at picking its recipes', () => {
  assert.deepEqual(week.weekOf({ plan: null, runs: [] }), { stage: 'list', recipes: [], made: 0 });
});

test('there is no shopping step: a plan with an old unbought list goes straight to cooking', () => {
  const items = [item('chicken', ['White Chili'], false), item('beans', ['White Chili'], false)];
  const w = week.weekOf({ plan: PLAN, items, runs: [], now: NOW });
  assert.equal(w.stage, 'cook');
  assert.deepEqual(w.recipes.map((r) => r.status), ['ready', 'ready', 'ready']);
  assert.deepEqual(w.recipes[0], { recipe_id: 38, title: 'White Chili', portions: 6, run: null, status: 'ready' });
  assert.deepEqual(Object.keys(w).sort(), ['made', 'recipes', 'stage']);
});

test('made, cooking and ready: a batch since the list was made, a cook under way, or neither', () => {
  const runs = [
    { id: 'made', recipe_id: 38, food_id: 'f', started_at: '2026-12-14T12:00:00.000Z', updated_at: '2026-12-14T13:00:00.000Z' },
    { id: 'old', recipe_id: 40, food_id: 'g', started_at: '2026-12-01T12:00:00.000Z', updated_at: '2026-12-01T13:00:00.000Z' },
    { id: 'cook', recipe_id: '39', food_id: null, started_at: '2026-12-14T17:00:00.000Z', updated_at: '2026-12-14T17:30:00.000Z' },
    { id: 'gone', recipe_id: 40, food_id: 'h', started_at: '2026-12-14T12:00:00.000Z', deleted_at: '2026-12-14T12:30:00Z' },
  ];
  const w = week.weekOf({ plan: PLAN, runs, now: NOW });
  assert.deepEqual(w.recipes.map((r) => [r.title, r.status, r.run?.id ?? null]),
    [['White Chili', 'made', 'made'], ['Burrito Bowls', 'cooking', 'cook'], ['Lemon Chicken', 'ready', null]],
    'a batch from before the list, or one removed, is not this week\'s');
  assert.equal(w.made, 1);
  assert.equal(w.stage, 'cook');
});

test('the newest batch since the list is the one a made recipe points at', () => {
  const runs = [
    { id: 'first', recipe_id: 38, food_id: 'f', started_at: '2026-12-14T11:00:00.000Z' },
    { id: 'second', recipe_id: 38, food_id: 'g', started_at: '2026-12-14T15:00:00.000Z' },
  ];
  assert.equal(week.weekOf({ plan: PLAN, runs, now: NOW }).recipes[0].run.id, 'second');
});

test('weigh once a cook under way has every line in; done once every recipe is made', () => {
  const base = { plan: PLAN, runs: [], now: NOW };
  assert.equal(week.weekOf({ ...base, cooking: [{ done: 3, total: 4 }] }).stage, 'cook');
  assert.equal(week.weekOf({ ...base, cooking: [{ done: 4, total: 4 }] }).stage, 'weigh');
  assert.equal(week.weekOf({ ...base, cooking: [{ done: 0, total: 0 }] }).stage, 'cook', 'nothing to tick is not ready to weigh');
  const runs = PLAN.meals.map((m, i) => ({ id: `r${i}`, recipe_id: m.recipe_id, food_id: `f${i}`, started_at: '2026-12-14T12:00:00.000Z' }));
  assert.equal(week.weekOf({ ...base, runs }).stage, 'done');
  assert.equal(week.weekOf({ ...base, plan: { ...PLAN, meals: [] } }).stage, 'cook', 'an empty plan is not done');
});

// ---- what's left of a batch ------------------------------------------------------------

const RUN = { id: 'run', food_id: 'pasta', weigh: { portions: 18, full: '6620' } };
const PASTA = { id: 'pasta', serving_size: 334 };
const entry = (quantity, unit, logged_at, extra = {}) => ({ food_id: 'pasta', quantity, unit, logged_at, owner_email: ME, ...extra });

test('portions left: what it made, less every portion logged from it, by either of you', () => {
  const log = [
    entry(1, 'serving', '2026-12-07T19:00:00Z'),
    entry(2, 'serving', '2026-12-08T19:00:00Z', { owner_email: PARTNER }),
    entry(501, 'g', '2026-12-09T19:00:00Z'),                                  // a portion and a half, by weight
    entry(1, 'serving', '2026-12-10T19:00:00Z', { is_planned: true }),         // planned, not eaten
    entry(1, 'serving', '2026-12-10T19:00:00Z', { deleted_at: '2026-12-10T20:00:00Z' }),
    entry(3, 'serving', '2026-12-10T19:00:00Z', { food_id: 'chili' }),
  ];
  assert.deepEqual(week.portionsLeft(RUN, PASTA, log), { made: 18, eaten: 4.5, left: 13.5, said: null });
});

test('a count someone gives stands, less only what is logged after it', () => {
  const said = { portions: 5, at: '2026-12-09T12:00:00.000Z' };
  const run = { ...RUN, weigh: { ...RUN.weigh, left: said } };
  const log = [entry(4, 'serving', '2026-12-08T19:00:00Z'), entry(1, 'serving', '2026-12-10T19:00:00Z')];
  assert.deepEqual(week.portionsLeft(run, PASTA, log), { made: 18, eaten: 1, left: 4, said });
  const none = { ...RUN, weigh: { ...RUN.weigh, left: { portions: 0, at: '2026-12-09T12:00:00.000Z' } } };
  assert.equal(week.portionsLeft(none, PASTA, log).left, 0, 'none left is none, not all 18');
});

test('never fewer than none; grams with no portion size count as servings; unportioned batches have no count', () => {
  assert.equal(week.portionsLeft(RUN, PASTA, [entry(30, 'serving', '2026-12-08T19:00:00Z')]).left, 0);
  assert.equal(week.portionsLeft(RUN, { id: 'pasta' }, [entry(2, 'g', '2026-12-08T19:00:00Z')]).eaten, 2);
  assert.equal(week.portionsLeft(RUN, PASTA, [entry('', 'serving', '2026-12-08T19:00:00Z')]).eaten, 0);
  assert.equal(week.portionsLeft({ ...RUN, weigh: {} }, PASTA, []), null);
  assert.equal(week.portionsLeft({ ...RUN, weigh: null }, PASTA, []), null);
  assert.equal(week.portionsLeft({ ...RUN, weigh: { portions: 0 } }, PASTA, []), null);
  assert.equal(week.portionsLeft(RUN, PASTA, [entry(1, 'g', '2026-12-08T19:00:00Z')]).left, 18, 'to a tenth: 1 g of 334 rounds away');
});

test('the fridge: batches with some left, newest first, low at a quarter or less', () => {
  const runs = [
    { id: 'a', food_id: 'a', started_at: '2026-12-01T12:00:00Z', weigh: { portions: 8 } },
    { id: 'b', food_id: 'b', started_at: '2026-12-06T12:00:00Z', weigh: { portions: 8 } },
    { id: 'c', food_id: 'c', started_at: '2026-12-10T12:00:00Z', weigh: { portions: 8 } },
    { id: 'd', food_id: 'd', started_at: '2026-12-12T12:00:00Z', weigh: {} },
  ];
  const foods = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const log = [
    { food_id: 'a', quantity: 8, unit: 'serving', logged_at: '2026-12-02T12:00:00Z' },
    { food_id: 'b', quantity: 6, unit: 'serving', logged_at: '2026-12-07T12:00:00Z' },
    { food_id: 'c', quantity: 5, unit: 'serving', logged_at: '2026-12-11T12:00:00Z' },
  ];
  assert.deepEqual(week.inFridge(runs, foods, log).map((b) => [b.run.id, b.left, b.made, b.low]),
    [['c', 3, 8, false], ['b', 2, 8, true]], 'all eaten and never portioned are not in it');
});

test('saying how many are left keeps it on the batch, whole and not below none', async () => {
  const run = await local.save('cook_runs', { recipe_id: 38, food_id: 'f-left', times: 1, lines: [], extras: [],
    started_at: '2026-12-06T12:00:00Z', weigh: { portions: 18, full: '6620' } }, ME);
  const at = new Date('2026-12-14T20:00:00.000Z');
  let saved = await week.setLeft(run, 4.6, ME, at);
  assert.deepEqual(saved.weigh, { portions: 18, full: '6620', left: { portions: 5, at: '2026-12-14T20:00:00.000Z' } });
  assert.equal(saved.id, run.id, 'the same record');
  saved = await week.setLeft(saved, -2, ME, at);
  assert.equal(saved.weigh.left.portions, 0);
  saved = await week.setLeft({ ...saved, weigh: null }, 'x', ME, at);
  assert.deepEqual(saved.weigh, { left: { portions: 0, at: '2026-12-14T20:00:00.000Z' } });
  assert.equal((await local.all('cook_runs')).find((r) => r.id === run.id).weigh.left.portions, 0, 'written to the phone');
});

// ---- the screen ------------------------------------------------------------------------

const CHILI = { id: 138, title: 'Week Chili', servings_count: 6, calories: 450,
  ingredient_items: [{ qty: 2, unit: 'lb', name: 'chicken breast', key: 'chicken breast' }, { qty: 1, unit: 'each', name: 'onion', key: 'onion' }] };
// Nothing to look up: weighing it needs only the recipe's own numbers.
const STEW = { id: 140, title: 'Week Stew', servings_count: 6, calories: 450, protein_g: 40, carbs_g: 30, fat_g: 10 };
const BOWLS = { id: 139, title: 'Week Bowls', servings_count: 4, calories: 500,
  ingredient_items: [{ qty: 1, unit: 'cup', name: 'rice', key: 'rice' }] };

function planPage() {
  Alpine.store('auth').session = { user: { email: ME } };
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [CHILI, BOWLS, STEW];
  page.priceList = [{ id: 1, name: 'Chicken breast', ingredient_key: 'chicken breast', price: 12, size: '4 lb', store: 'Walmart', seen_on: '2026-12-05' }];
  return page;
}

let clock = Date.parse('2026-12-14T09:00:00.000Z');
async function newPlan() {
  clock += HOUR;
  const now = new Date(clock);
  const batches = [grocery.batchFor(CHILI, 9), grocery.batchFor(BOWLS, 4)];
  const plan = await grocery.acceptPlan({ batches, email: ME, now });
  await Alpine.store('data').refreshCore();
  return plan;
}

test('the week on screen: steps, summary, the button, each recipe\'s chip and line', async () => {
  const page = planPage();
  await newPlan();
  assert.equal(page.week.stage, 'cook', 'straight to cooking once the recipes are picked');
  assert.deepEqual(page.weekSteps.map((s) => [s.label, s.state]),
    [['Recipes ✓', 'done'], ['Cook', 'now'], ['Weigh', 'todo']]);
  assert.equal(page.weekSummary, '2 recipes · 13 portions');
  assert.deepEqual(page.weekAction, { label: 'Start cooking', detail: 'Week Chili' });
  assert.deepEqual(page.week.recipes.map((r) => page.weekChip(r)), ['Start ›', 'Start ›']);
  assert.equal(page.weekLine(page.week.recipes[0]), '9 portions · $1.00 each',
    'the chili at 9 portions is 1.5 times: 3 lb of chicken at $12 for 4 lb, over 9');
  assert.equal(page.weekLine(page.week.recipes[1]), '4 portions', 'nothing in the bowls is priced');
});

test('starting a cook from the week, carrying it on, and weighing it moves the week along', async () => {
  const page = planPage();
  await newPlan();

  await page.doWeekAction();
  assert.equal(page.weighing.recipeId, 138, 'Start cooking opens the sheet on the first recipe not made');
  for (const line of page.cookLines) await page.toggleCookLine(line);
  page.closeWeigh();

  assert.equal(page.weekAction, null, 'the cook under way has its own button');
  assert.equal(page.week.stage, 'weigh');
  const c = page.cooking.find((x) => x.recipe.id === 138);
  assert.equal(page.cookingAction(c), 'Weigh it');
  assert.equal(page.cookingDetail(c), '2 of 2 in · $6.00 so far', '2 lb of chicken at $3 a lb; the onion has no price');
  assert.equal(page.weekChip(page.week.recipes[0]), 'Cooking');
  assert.equal(page.weekLine(page.week.recipes[0]), '9 portions', 'no estimate while it cooks');

  page.weekTap(page.week.recipes[0]);
  assert.equal(page.weighing.runId, c.run.id, 'tapping a cooking recipe carries it on');
  page.closeWeigh();
  page.weekTap(page.week.recipes[1]);
  assert.equal(page.weighing.recipeId, 139, 'tapping one not started starts it');
  page.closeWeigh();
});

test('a times-and-a-half cook says so, and a made recipe shows its batch', async () => {
  const page = planPage();
  await newPlan();
  await local.save('foods', { id: 'f-week', name: 'Week Chili', serving_size: 400, calories: 486.4, protein_g: 58 }, ME);
  await local.save('cook_runs', { id: 'r-week', recipe_id: 138, food_id: 'f-week', times: 1.5, lines: [], extras: [],
    started_at: new Date(clock + 60_000).toISOString(), weigh: { portions: 10 } }, ME);
  await Alpine.store('data').refreshCore();
  const r = page.week.recipes[0];
  assert.equal(r.status, 'made');
  assert.equal(page.weekChip(r), 'Made');
  assert.equal(page.weekLine(r), '10 portions · $0.90 each · 486 kcal', 'the portions it made, not the plan\'s 9: 3 lb of chicken at $3 over 10');
  assert.equal(page.weekSummary, '1 of 2 made');
  page.weekTap(r);
  assert.equal(page.weighing.foodId, 'f-week', 'opens the batch to change it');
  page.closeWeigh();

  const c = { run: { times: 1.5, lines: [], extras: [] }, recipe: BOWLS, done: 0, total: 1 };
  assert.equal(page.cookingDetail(c), '0 of 1 in · ×1.5');
  assert.equal(page.weekLine({ status: 'made', run: { id: 'nowhere', weigh: {} }, portions: 3 }), '3 portions');
  assert.equal(page.weekTap({ status: 'made', run: { id: 'nowhere' } }), undefined);
  assert.equal(page.weekTap({ status: 'cooking', recipe_id: 999 }), undefined);
  assert.equal(page.startRecipe({ recipe_id: 999 }), undefined);
});

test('no plan, and every recipe made: the button picks recipes', async () => {
  const page = planPage();
  Object.defineProperty(page, 'plan', { value: null });
  assert.equal(page.week.stage, 'list');
  assert.equal(page.weekSummary, '');
  assert.deepEqual(page.weekAction, { label: 'Pick this week\'s recipes', detail: '' });
  page.doWeekAction();
  assert.equal(page.mode, 'prep');
  page.cancelPlanning();

  const done = planPage();
  Object.defineProperty(done, 'week', { value: { stage: 'done', recipes: [{ status: 'made' }], made: 1 } });
  assert.deepEqual(done.weekAction, { label: 'Pick the next recipes', detail: '' });
  assert.deepEqual(done.weekSteps.map((s) => s.state), ['done', 'done', 'done']);
  done.doWeekAction();
  assert.equal(done.mode, 'prep');
  done.cancelPlanning();

  const nothing = planPage();
  Object.defineProperty(nothing, 'week', { value: { stage: 'cook', recipes: [{ status: 'made' }, { status: 'cooking' }], made: 1 } });
  Object.defineProperty(nothing, 'cooking', { value: [] });
  assert.equal(nothing.weekAction, null, 'nothing left to start');
  assert.equal(await nothing.doWeekAction(), undefined);
});

test('the fridge on screen: portions left, cost each, running low, and None left on the batch', async () => {
  const page = planPage();
  const started = '2026-12-06T12:00:00.000Z';
  await local.save('foods', { id: 'f-fridge', name: 'Fridge Chili', serving_size: 400, calories: 486.4, protein_g: 58.2 }, ME);
  const run = await local.save('cook_runs', { id: 'r-fridge', recipe_id: 138, food_id: 'f-fridge', times: 1, lines: [], extras: [],
    started_at: started, weigh: { portions: 8, full: '5000', servings: 6 } }, ME);
  await local.save('food_log', { food_id: 'f-fridge', quantity: 2, unit: 'serving', logged_at: '2026-12-07T19:00:00Z' }, ME);
  await local.save('food_log', { food_id: 'f-fridge', quantity: 800, unit: 'g', logged_at: '2026-12-08T19:00:00Z' }, PARTNER);
  await Alpine.store('data').refreshCore();

  let b = page.fridge.find((x) => x.run.id === 'r-fridge');
  assert.deepEqual([b.left, b.made, b.low, b.recipe.id], [4, 8, false, 138], 'two of yours and two of theirs, by weight');
  assert.equal(page.fridgeLine(b), '4 of 8 left · 400 g a portion');
  assert.equal(page.fridgeShare(b), '50%');
  assert.equal(page.costEach(b), '$0.75', '2 lb of chicken at $3, over 8');
  assert.equal(page.madeOn(b), 'Dec 6');
  assert.equal(page.madeOn({ run: { started_at: new Date().toISOString() } }), 'Today');
  assert.ok(page.fridgeCount >= 4);
  assert.equal(page.costEach({ ...b, recipe: null }), '');
  assert.equal(page.costEach({ ...b, run: { ...b.run, weigh: {} } }), '');
  assert.equal(page.fridgeLine({ ...b, food: { serving_size: null } }), '4 of 8 left');

  await week.setLeft(run, 2, ME);
  await Alpine.store('data').refreshCore();
  b = page.fridge.find((x) => x.run.id === 'r-fridge');
  assert.deepEqual([b.left, b.low], [2, true]);
  assert.equal(page.fridgeLine(b), '2 of 8 left · eat these first');

  page.openWeigh();
  assert.equal(page.weighLeft, null, 'a new batch has nothing to clear');
  await page.noneLeft();
  assert.ok(page.weighing, 'and None left does nothing there');
  page.closeWeigh();

  page.openBatch(b);
  assert.deepEqual([page.weighing.foodId, page.weighing.runId], ['f-fridge', 'r-fridge'], 'tapping it opens the batch');
  assert.equal(page.weighLeft.run.id, 'r-fridge', 'None left shows while it is in the fridge');
  await page.noneLeft();
  assert.equal(page.weighing, null, 'and closes the batch');
  assert.equal(page.fridge.find((x) => x.run.id === 'r-fridge'), undefined, 'none left: out of the fridge');
  page.openBatch({ ...b, recipe: page.recipesById.get(138) });
  assert.equal(page.weighLeft, null, 'reopened, it has nothing left to clear');
  page.closeWeigh();
  const kept = (await local.all('cook_runs')).find((r) => r.id === run.id);
  assert.deepEqual([kept.weigh.portions, kept.weigh.full, kept.weigh.left.portions], [8, '5000', 0], 'what it made is kept');
});

test('a fridge batch opens straight to the batch, and correcting it keeps the count someone gave', async () => {
  const page = planPage();
  await local.save('foods', { id: 'f-keep', name: 'Keep Chili', serving_size: 500, calories: 450 }, ME);
  await local.save('containers', { id: 'pot-keep', name: 'Pot', grams: 1000 }, ME);
  await local.save('cook_runs', { id: 'r-keep', recipe_id: 140, food_id: 'f-keep', times: 1, lines: [], extras: [],
    started_at: '2026-12-11T12:00:00.000Z',
    weigh: { container_id: 'pot-keep', loads: [], full: '4000', portions: 6, servings: 6, left: { portions: 3, at: '2026-12-12T12:00:00.000Z' } } }, ME);
  await Alpine.store('data').refreshCore();

  page.openBatch(page.fridge.find((x) => x.run.id === 'r-keep'));
  assert.deepEqual([page.weighing.foodId, page.weighing.runId], ['f-keep', 'r-keep']);
  page.weighing.portions = 5;
  await page.saveWeighed();
  assert.equal(page.weighing?.error ?? '', '', 'saved');
  const run = (await local.all('cook_runs')).find((r) => r.id === 'r-keep');
  assert.equal(run.weigh.portions, 5);
  assert.deepEqual(run.weigh.left, { portions: 3, at: '2026-12-12T12:00:00.000Z' });

  page.closeWeigh();
  assert.equal(page.openBatch({ run: { id: 'not-listed', recipe_id: 999 }, food: { id: 'x', name: 'X' }, recipe: null }), undefined);
  assert.equal(page.weighing, null, 'a batch whose recipe is gone has nothing to open');
});

test('a recipe logged from the recipe itself since the list counts as made, by either of you', () => {
  const foods = [
    { id: 'chili-recipe', source: 'recipe', recipe_id: '38' },
    { id: 'bowls-batch', source: 'batch', recipe_id: 39 },
    { id: 'lemon-recipe', source: 'recipe', recipe_id: 40 },
    { id: 'no-recipe', source: 'recipe', recipe_id: null },
  ];
  const log = [
    { food_id: 'chili-recipe', logged_at: '2026-12-14T19:00:00+00:00', owner_email: PARTNER },
    { food_id: 'bowls-batch', logged_at: '2026-12-14T19:00:00Z' },
    { food_id: 'lemon-recipe', logged_at: '2026-12-13T19:00:00Z' },
    { food_id: 'lemon-recipe', logged_at: '2026-12-14T19:00:00Z', is_planned: true },
    { food_id: 'lemon-recipe', logged_at: '2026-12-14T19:00:00Z', deleted_at: '2026-12-14T20:00:00Z' },
    { food_id: 'no-recipe', logged_at: '2026-12-14T19:00:00Z' },
  ];
  const w = week.weekOf({ plan: PLAN, runs: [], log, foods, now: NOW });
  assert.deepEqual(w.recipes.map((r) => [r.title, r.status, r.run]),
    [['White Chili', 'made', null], ['Burrito Bowls', 'ready', null], ['Lemon Chicken', 'ready', null]],
    'a batch\'s food, a log from before the list, a planned or removed one, do not count');
  const named = { ...PLAN, meals: [{ ...PLAN.meals[0], recipe_id: '38' }] };
  assert.equal(week.weekOf({ plan: named, runs: [], log, foods, now: NOW }).made, 1, 'an id kept as text still matches');
  assert.equal(week.weekOf({ plan: PLAN, runs: [], log, foods: undefined, now: NOW }).made, 0);
  assert.equal(week.weekOf({ plan: PLAN, runs: [], log, foods: null, now: NOW }).made, 0);
  assert.equal(week.weekOf({ plan: PLAN, runs: [], log: null, foods, now: NOW }).made, 0);
  assert.equal(week.weekOf({ plan: PLAN, runs: [], log: undefined, foods, now: NOW }).made, 0);
});

test('a recipe made without weighing counts as made, and the plan keeps it', async () => {
  const w = week.weekOf({ plan: { ...PLAN, meals: [{ ...PLAN.meals[0], made_at: '2026-12-14T12:00:00Z' }, ...PLAN.meals.slice(1)] },
    runs: [], now: NOW });
  assert.deepEqual(w.recipes[0], { recipe_id: 38, title: 'White Chili', portions: 6, run: null, status: 'made' });
  assert.equal(w.made, 1);
  const weighed = [{ id: 'made', recipe_id: 38, food_id: 'f', started_at: '2026-12-14T13:00:00.000Z' }];
  assert.equal(week.weekOf({ plan: { ...PLAN, meals: [{ ...PLAN.meals[0], made_at: 'x' }] }, runs: weighed, now: NOW })
    .recipes[0].run.id, 'made', 'weighed after all: the batch is shown');
});

test('Made it on screen: the week finishes without weighing', async () => {
  const page = planPage();
  // Cooks left open by the tests above would make the chili Cooking.
  for (const r of await local.all('cook_runs')) {
    if (!r.food_id && [138, 139].includes(Number(r.recipe_id))) await local.save('cook_runs', { ...r, deleted_at: new Date().toISOString() }, ME);
  }
  const plan = await newPlan();
  assert.equal(page.week.stage, 'cook');

  const inFridge = page.fridge.length;
  await page.markMade(page.week.recipes[1]);
  const bowls = page.week.recipes[1];
  assert.equal(bowls.status, 'made');
  assert.equal(page.weekChip(bowls), 'Made');
  assert.equal(page.weekLine(bowls), '4 portions · not weighed');
  assert.equal(page.weekSummary, '1 of 2 made');
  page.weekTap(bowls);
  assert.equal(page.weighing.recipeId, 139, 'tapping it can still weigh it');
  page.closeWeigh();
  assert.equal(page.week.recipes[0].status, 'ready', 'the other recipe is untouched');

  await page.markMade(page.week.recipes[0]);
  assert.equal(page.week.stage, 'done');
  assert.deepEqual(page.weekAction, { label: 'Pick the next recipes', detail: '' });
  const saved = (await local.all('meal_plans')).find((p) => p.id === plan.id);
  assert.ok(saved.meals.every((m) => m.made_at), 'kept on the plan');
  assert.equal(saved.meals.length, 2);
  assert.equal(saved.owner_email, ME);
  assert.equal(page.fridge.length, inFridge, 'nothing goes in the fridge without a batch');
});

test('marking one made changes only that one', async () => {
  const plan = await local.save('meal_plans', { week_of: '2026-12-14', accepted_at: '2026-01-01T00:00:00Z',
    meals: [{ recipe_id: 1, title: 'A' }, { recipe_id: '2', title: 'B' }] }, PARTNER);
  const row = await week.markMade(plan, 2, new Date('2026-12-14T20:00:00.000Z'));
  assert.deepEqual(row.meals, [{ recipe_id: 1, title: 'A' }, { recipe_id: '2', title: 'B', made_at: '2026-12-14T20:00:00.000Z' }]);
  assert.equal(row.owner_email, PARTNER, 'still the plan of whoever made it');
  assert.equal(row.id, plan.id);
  assert.deepEqual((await week.markMade({ ...plan, meals: null }, 2)).meals, []);
});

test('All batches lists more than the ten the old screen did', async () => {
  for (let i = 0; i < 12; i += 1) {
    await local.save('foods', { id: `f-many-${i}`, name: `Many ${i}`, serving_size: 300 }, ME);
    await local.save('cook_runs', { id: `r-many-${i}`, recipe_id: 140, food_id: `f-many-${i}`, times: 1, lines: [], extras: [],
      started_at: `2026-11-${String(i + 1).padStart(2, '0')}T12:00:00.000Z`, weigh: { portions: 6 } }, ME);
  }
  await Alpine.store('data').refreshCore();
  const page = planPage();
  assert.equal(page.pastBatches.filter((b) => b.run.id.startsWith('r-many-')).length, 12);
});

test('All batches and Samsung meals open over the screen and come back', () => {
  const page = planPage();
  assert.equal(page.mode, 'home');
  page.homeView = 'batches';
  assert.equal(page.mode, 'batches');
  page.homeView = 'samsung';
  assert.equal(page.mode, 'samsung');
  page.homeView = null;
  assert.equal(page.mode, 'home');
});

test('the screen is wired: the week, the fridge, None left on the batch and the small links', async () => {
  const html = await read('../docs/index.html');
  const home = html.slice(html.indexOf('<template x-if="mode === \'home\'">'), html.indexOf('<template x-if="mode === \'batches\'">'));
  assert.match(home, /x-for="s in weekSteps"[\s\S]*?:class="`is-\$\{s\.state\}`" x-text="s\.label"/);
  assert.match(home, /<template x-if="weekAction">\s*<button[^>]*@click="doWeekAction\(\)">\s*<span x-text="weekAction\.label"><\/span>\s*<small x-show="weekAction\.detail" x-text="weekAction\.detail">/);
  assert.match(home, /x-for="r in week\.recipes"[\s\S]*?@click="weekTap\(r\)"[\s\S]*?x-text="weekLine\(r\)"[\s\S]*?:class="`is-\$\{r\.status\}`" x-text="weekChip\(r\)"/);
  assert.match(home, /x-show="r\.status === 'ready'" @click="markMade\(r\)"[\s\S]*?>Made it<\/button>/);
  assert.match(home, /<div class="week-more" x-show="plan">\s*<button class="btn" @click="planNext\(\)">New week<\/button>\s*<\/div>/);
  assert.doesNotMatch(html, /boughtAll|boughtShare|openShopping|Bought it all|'shop'/, 'no shopping step left on screen');
  assert.match(home, /x-for="b in fridge"[\s\S]*?@click="openBatch\(b\)" :disabled="!b\.recipe"[\s\S]*?x-text="madeOn\(b\)"[\s\S]*?x-text="costEach\(b\)"[\s\S]*?:style="`width: \$\{fridgeShare\(b\)\}`"[\s\S]*?x-text="fridgeLine\(b\)"/);
  assert.match(home, /x-text="count\(fridgeCount, 'portion'\)"/);
  assert.match(home, /<nav class="plan-links">[\s\S]*?Start a batch[\s\S]*?Your pots[\s\S]*?x-show="samsungMeals\.length" @click="homeView = 'samsung'"/);
  assert.ok(home.indexOf('week-card') < home.indexOf('In the fridge'), 'the week, then the fridge');
  assert.ok(home.indexOf('In the fridge') < home.indexOf('plan-links'), 'the links last');

  const samsung = html.slice(html.indexOf('<template x-if="mode === \'samsung\'">'), html.indexOf('<template x-if="mode === \'review\'">'));
  assert.match(samsung, /x-for="c in samsungMeals"[\s\S]*?@click="openReview\(c\)"/);
  assert.match(samsung, /@click="homeView = null" aria-label="Back to Plan"/);

  const batch = html.slice(html.indexOf('<template x-if="weighing && !$store.ui.choosing">'));
  assert.match(batch, /@click="saveWeighed\(\)"[\s\S]*?<button class="btn btn-block" x-show="weighLeft" @click="noneLeft\(\)"[^>]*>None left<\/button>/,
    'None left sits under Save on the batch');
  assert.doesNotMatch(html, /leftForm|openLeft|saveLeft|stepLeft|leftToBatch|How many are left\?/, 'no left sheet');

  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.week-steps \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/, 'one column a step');

  const sw = await read('../docs/sw.js');
  assert.match(sw, /'\/js\/week\.js',/);
});

test('on screen, the chili logged from its recipe after the list says Made, not weighed', async () => {
  const page = planPage();
  await newPlan();
  assert.equal(page.week.recipes[0].status, 'ready');
  await local.save('foods', { id: 'f-chili-recipe', name: 'Week Chili', source: 'recipe', recipe_id: 138, brand: 'Recipe' }, ME);
  await local.save('food_log', { food_id: 'f-chili-recipe', quantity: 1, unit: 'serving', logged_at: new Date(clock + 60_000).toISOString() }, ME);
  await Alpine.store('data').refreshCore();
  assert.equal(page.week.recipes[0].status, 'made');
  assert.equal(page.weekLine(page.week.recipes[0]), '9 portions · not weighed');
});
