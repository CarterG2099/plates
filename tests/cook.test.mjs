/**
 * Cooking a batch as it actually went (cook.js): the recipe's lines scaled to
 * how many times it was made, each change worked out in grams and priced with
 * USDA's figures, the cook record kept as you go and picked up again, and the
 * batch sheet that ties it to the weighing.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const cook = await import('../docs/js/cook.js');
const m = await import('../docs/js/measures.js');
const batch = await import('../docs/js/batch.js');
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');
const usda = await import('../supabase/functions/lookup-usda/ranking.ts');

const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const ME = 'me@example.com';

const ITEMS = [
  { qty: 3, unit: 'lb', name: 'chicken breast', size: null, staple: false },
  { qty: 2, unit: null, name: 'poblano pepper', size: null, staple: false },
  { qty: 2, unit: 'can', name: 'diced green chile', size: { qty: 4, unit: 'oz' }, staple: false },
  { qty: 1, unit: 'tsp', name: 'salt', size: null, staple: true },
];
const chili = (id) => ({ id, title: `White Chicken Chili ${id}`, servings_count: 6,
  calories: 448, protein_g: 64, carbs_g: 29, fat_g: 7, fiber_g: null, ingredient_items: ITEMS });

const per = (calories, protein_g = 0, fiber_g = null) => ({ calories, protein_g, carbs_g: 0, fat_g: 0, fiber_g });
const NUTRITION = [
  { ingredient_key: 'poblano pepper', usda_name: 'Peppers, hot chili, green, raw', per100: per(40, 2, 1.5), updated_at: '2026-12-01' },
  { ingredient_key: 'canned diced green chile', usda_name: 'Peppers, chili, green, canned', per100: per(21, 0.7), updated_at: '2026-12-01' },
  { ingredient_key: 'cheddar cheese', usda_name: 'Cheese, cheddar', per100: per(403, 25), updated_at: '2026-12-01' },
];

// ---- the lines ---------------------------------------------------------------------

test('the recipe\'s lines are scaled to how many times it was made, a can by its size', () => {
  const lines = cook.linesOf(chili(1), 1.5, null);
  assert.deepEqual(lines.map((l) => l.text),
    ['4.5 lb chicken breast', '3 poblano pepper', '12 oz diced green chile', '1.5 tsp salt']);
  assert.ok(lines.every((l) => l.status === 'as written' && !l.done && l.used === null));
  assert.deepEqual(cook.linesOf({ id: 2, title: 'Unread' }, 1, null), [], 'a recipe not read yet has no lines');
});

test('a weight with grams in brackets is that many grams, tripled: not the grams times the pounds', () => {
  const pesto = { servings_count: 5, ingredient_items: [
    { qty: 2, unit: 'lb', name: 'chicken breast', size: { qty: 907, unit: 'g' } },
    { qty: 10, unit: 'oz', name: 'high-protein spaghetti', size: { qty: 283, unit: 'g' } },
    { qty: 0.333, unit: 'cup', name: 'parmesan', size: { qty: 33, unit: 'g' } },
  ] };
  assert.deepEqual(cook.linesOf(pesto, 3).map((l) => [l.qty, l.unit]), [[2721, 'g'], [849, 'g'], [99, 'g']]);
  const once = m.workOut(pesto, [], []);
  assert.deepEqual(once.lines.map((l) => l.grams), [907, 283, 33], 'and the recipe\'s own nutrition weighs the same');
});

test('a line is known by its place in the recipe, headings included, as the recipes app counts', () => {
  const recipe = { ...chili(1), ingredient_items: [null, ITEMS[0], { name: '' }, ITEMS[1]] };
  const lines = cook.linesOf(recipe, 1, { lines: [{ i: 3, status: 'skipped' }] });
  assert.deepEqual(lines.map((l) => [l.i, l.name, l.status]), [[1, 'chicken breast', 'as written'], [3, 'poblano pepper', 'skipped']]);
});

test('a line\'s record is merged in: ticked, skipped, or what was used', () => {
  let run = { lines: [] };
  run = cook.withLine(run, 0, { done: true });
  run = cook.withLine(run, 2, { status: 'changed', qty: 7, unit: 'oz', done: true });
  run = cook.withLine(run, 1, { status: 'skipped', done: true });
  run = cook.withLine(run, 0, { done: false });
  assert.deepEqual(run.lines.map((l) => l.i), [0, 1, 2], 'one entry per line, in order');
  const lines = cook.linesOf(chili(1), 1.5, run);
  assert.deepEqual(lines.map((l) => [l.done, l.status]),
    [[false, 'as written'], [true, 'skipped'], [true, 'changed'], [false, 'as written']]);
  assert.deepEqual(lines[2].used, { qty: 7, unit: 'oz' });
});

const CHICKEN_G = 453.59237;
const OZ = 28.349523125;

// ---- what went into the pot ----------------------------------------------------------

const ALL = [
  ...NUTRITION,
  { ingredient_key: 'chicken breast', usda_name: 'Chicken, breast, raw', per100: per(120, 22.5, 0), updated_at: '2026-12-01' },
  { ingredient_key: 'salt', usda_name: 'Salt, table', per100: per(0, 0, 0), updated_at: '2026-12-01' },
];

test('the pot is every line added up in grams and priced per 100 g: skipped counts nothing, a change its own amount, an addition too', () => {
  let run = { lines: [] };
  run = cook.withLine(run, 1, { status: 'skipped' });                       // 3 poblanos
  run = cook.withLine(run, 2, { status: 'changed', qty: 7, unit: 'oz' });   // 7 oz, not 12
  const extras = [{ id: 'x', name: 'Cheddar cheese', qty: 50, unit: 'g' }];
  const r = cook.batchOf(cook.linesOf(chili(1), 1.5, run), extras, ALL);

  assert.deepEqual(r.lines.map((l) => [l.name, l.counted, l.grams, l.calories, l.match ?? null]), [
    ['chicken breast', true, 2041, 2449, 'Chicken, breast, raw'],
    ['poblano pepper', false, 0, 0, null],
    ['diced green chile', true, 198, 42, 'Peppers, chili, green, canned'],
    ['salt', true, 9, 0, 'Salt, table'],
  ]);
  assert.deepEqual(r.extras.map((x) => [x.name, x.grams, x.calories]), [['Cheddar cheese', 50, 202]]);
  const chicken = 4.5 * 453.59237;
  const chile = 7 * 28.349523125;
  assert.equal(r.totals.calories, Math.round((chicken * 1.2 + chile * 0.21 + 50 * 4.03) * 10) / 10);
  assert.equal(r.totals.protein_g, Math.round((chicken * 0.225 + chile * 0.007 + 50 * 0.25) * 10) / 10);
  assert.equal(r.totals.fiber_g, null, 'a figure one of them doesn\'t give is unknown, not a smaller total');
  assert.deepEqual([r.waiting, r.needWeights, r.needNutrition], [[], [], []]);
});

test('a line measured in cans is priced as the canned food, as the recipe\'s own total is', () => {
  const lines = cook.linesOf(chili(1), 1, null);
  assert.equal(lines[2].nutritionKey, 'canned diced green chile');
  assert.equal(lines[0].nutritionKey, 'chicken breast');
  const r = cook.batchOf(lines, [], []);
  assert.ok(r.needNutrition.includes('canned diced green chile'));
  assert.equal(m.nutritionKey('Canned  Corn', 'can'), 'canned corn', 'already canned stays as it is');
  assert.equal(m.nutritionKey('salsa verde', 'jar'), 'salsa verde');
});

test('only ticked lines went in: an unticked one counts nothing and needs nothing; with none ticked, all count', () => {
  const ticked = cook.batchOf(cook.linesOf(chili(1), 1, { lines: [{ i: 0, done: true }] }), [], ALL);
  assert.deepEqual(ticked.lines.map((l) => l.counted), [true, false, false, false]);
  assert.equal(ticked.totals.calories, Math.round(3 * CHICKEN_G * 1.2 * 10) / 10);

  // Nobody has the pasta water's nutrition, but it was left out, so it holds nothing up.
  const water = { ...chili(1), ingredient_items: [...ITEMS, { qty: 1, unit: 'cup', name: 'reserved pasta water' }] };
  const left = cook.batchOf(cook.linesOf(water, 1, { lines: [0, 1, 2, 3].map((i) => ({ i, done: true })) }), [], ALL);
  assert.deepEqual([left.waiting, left.needNutrition, left.needWeights], [[], [], []]);
  assert.notEqual(left.totals.calories, null);
  const ticking = cook.batchOf(cook.linesOf(water, 1, { lines: [0, 1, 2, 3, 4].map((i) => ({ i, done: true })) }), [], ALL);
  assert.deepEqual(ticking.needNutrition, ['reserved pasta water'], 'ticked, it has to be known');

  const none = cook.batchOf(cook.linesOf(chili(1), 1, null), [], ALL);
  assert.ok(none.lines.every((l) => l.counted), 'the checklist wasn\'t used: as written');
});

test('a line waits for a weight or nutrition nobody has yet, and the pot has no total meanwhile', () => {
  const recipe = { ...chili(1), ingredient_items: [{ qty: 1, unit: 'package', name: 'taco seasoning' }, { qty: 2, unit: 'cup', name: 'quark' }] };
  const run = cook.withLine({ lines: [] }, 1, { status: 'changed', qty: 3, unit: 'cup' });
  const r = cook.batchOf(cook.linesOf(recipe, 1, run), [], NUTRITION);
  assert.deepEqual(r.lines.map((l) => [l.name, l.waiting]), [['taco seasoning', 'weight'], ['quark', 'weight']]);
  assert.deepEqual(r.waiting.map((l) => l.name), ['taco seasoning', 'quark']);
  assert.deepEqual(r.needWeights, [{ key: 'taco seasoning', name: 'taco seasoning', unit: 'package' }, { key: 'quark', name: 'quark', unit: 'cup' }]);
  assert.equal(r.totals.calories, null);

  const learned = [{ ingredient_key: 'quark', unit: 'cup', grams: 240 }, { ingredient_key: 'taco seasoning', unit: 'package', grams: 28 }];
  const known = cook.batchOf(cook.linesOf(recipe, 1, run), [], NUTRITION, learned);
  assert.equal(known.lines[1].waiting, 'nutrition', 'weighed, but not yet looked up');
  assert.equal(known.lines[1].grams, 720);
  assert.deepEqual(known.needNutrition, ['taco seasoning', 'quark']);
  assert.equal(known.totals.calories, null);

  const skipped = cook.batchOf(cook.linesOf(recipe, 1, { lines: [{ i: 0, status: 'skipped' }, { i: 1, status: 'skipped' }] }), [], []);
  assert.deepEqual([skipped.waiting, skipped.needWeights, skipped.needNutrition], [[], [], []], 'a skipped line needs nothing');
});

test('the latest remembered nutrition for an ingredient wins, and removed ones are ignored', () => {
  const rows = [
    { ingredient_key: 'onion', usda_name: 'old', updated_at: '2026-11-01' },
    { ingredient_key: 'onion', usda_name: 'new', updated_at: '2026-12-01' },
    { ingredient_key: 'onion', usda_name: 'gone', updated_at: '2026-12-02', deleted_at: 'x' },
  ];
  assert.equal(m.nutritionOf('Onion ', rows).usda_name, 'new');
  assert.equal(m.nutritionOf('leek', rows), null);
});

test('the batch\'s portions are the pot\'s totals shared out; a figure nothing gave stays unknown', () => {
  const totals = { calories: 3942, protein_g: 585, fiber_g: null };
  const r = batch.workOut({ recipe: chili(1), servings: 6, times: 1.5, full: 4050, container: null, portions: 9, totals });
  assert.equal(r.totalCalories, 3942);
  assert.equal(r.perPortion.calories, 438);
  assert.equal(r.perPortion.protein_g, 65);
  assert.equal(r.perPortion.fiber_g, null);
  assert.equal(r.perPortion.sugars_g, null);
  assert.deepEqual(batch.workOut({ recipe: chili(1), servings: 6, times: 1, full: 100, portions: 1, totals: { calories: null } }).missing,
    ['every ingredient\'s calories']);

  // A recipe whose ingredients were never read is weighed on its own figures.
  const unread = batch.workOut({ recipe: chili(1), servings: 6, times: 1.5, full: 4050, container: null, portions: 9 });
  assert.equal(unread.totalCalories, 448 * 9);
  assert.equal(unread.perPortion.calories, 448);
  assert.equal(unread.perPortion.fiber_g, null);
});

test('units for what was used: the line\'s own first', () => {
  assert.deepEqual(cook.unitsFor('can').slice(0, 2), ['can', 'g']);
  assert.deepEqual(cook.unitsFor('oz'), cook.UNITS);
  assert.deepEqual(cook.unitsFor(null), cook.UNITS);
  assert.equal(cook.amountText(null, null, 'salt'), 'salt');
  assert.equal(cook.amountText(1 / 3, 'cup', 'oats'), '0.33 cup oats');
});

// ---- the record --------------------------------------------------------------------------

test('a cook is picked up for two days, until it has its batch', () => {
  const now = Date.parse('2026-12-03T18:00:00Z');
  const runs = [
    { id: 'old', recipe_id: 9, updated_at: '2026-11-30T18:00:00Z' },
    { id: 'done', recipe_id: 9, updated_at: '2026-12-03T17:00:00Z', food_id: 'f' },
    { id: 'gone', recipe_id: 9, updated_at: '2026-12-03T17:30:00Z', deleted_at: 'x' },
    { id: 'other', recipe_id: 8, updated_at: '2026-12-03T17:45:00Z' },
    { id: 'live', recipe_id: '9', updated_at: '2026-12-02T19:00:00Z' },
  ];
  assert.equal(cook.openRunFor(9, runs, now).id, 'live');
  assert.equal(cook.openRunFor(7, runs, now), null);
  assert.equal(cook.openRunFor(9, [runs[0]], now), null, 'three days old is not picked up');
});

/** Answer lookup-usda's ingredient mode, and plan-week's measures, recording what was asked. */
function withLookups(answer, fn) {
  return async () => {
    const real = supabase.functions.invoke;
    const calls = [];
    supabase.functions.invoke = async (name, { body }) => {
      calls.push({ name, body });
      const data = await answer(name, body);
      return data instanceof Error ? { data: null, error: data } : { data, error: null };
    };
    try { await fn(calls); } finally { supabase.functions.invoke = real; }
  };
}

const RESULTS = {
  'leek': [{ fdc_id: '1', name: 'Leeks, raw', per100: per(61, 1.5) }, { fdc_id: '2', name: 'Leeks, cooked', per100: per(31, 0.8) }],
};

test('nutrition is looked up once per ingredient, the best match kept, and replaced when changed', withLookups(
  (name, body) => ({ results: RESULTS[body.query] ?? [] }),
  async (calls) => {
    const missed = await cook.learnNutrition(['leek', 'unobtainium'], ME, await local.all('ingredient_nutrition'));
    assert.deepEqual(missed, ['unobtainium']);
    assert.deepEqual(calls.map((c) => [c.name, c.body.mode, c.body.query]),
      [['lookup-usda', 'ingredient', 'leek'], ['lookup-usda', 'ingredient', 'unobtainium']]);
    const first = m.nutritionOf('leek', await local.all('ingredient_nutrition'));
    assert.equal(first.usda_name, 'Leeks, raw');

    await cook.rememberNutrition('leek', RESULTS.leek[1], ME, await local.all('ingredient_nutrition'));
    const rows = (await local.all('ingredient_nutrition')).filter((r) => r.ingredient_key === 'leek');
    assert.equal(rows.length, 1, 'replaced, not added');
    assert.equal(rows[0].id, first.id);
    assert.equal(rows[0].usda_name, 'Leeks, cooked');
  },
));

// A device starting with the household's matches not yet synced worked its
// recipes out without them, so asked for every ingredient; by the time it
// saved, the matches had arrived, and each was replaced in place by whatever
// the search said then, picked by hand or not.
test('an ingredient someone already has a match for is not looked up again or replaced', withLookups(
  (name, body) => ({ results: RESULTS[body.query] ?? [] }),
  async (calls) => {
    const picked = await cook.rememberNutrition('leek', RESULTS.leek[1], ME, await local.all('ingredient_nutrition'));
    const missed = await cook.learnNutrition(['leek'], ME, await local.all('ingredient_nutrition'));
    assert.deepEqual(missed, []);
    assert.deepEqual(calls, [], 'not asked');
    const rows = (await local.all('ingredient_nutrition')).filter((r) => r.ingredient_key === 'leek');
    assert.deepEqual(rows.map((r) => [r.id, r.usda_name]), [[picked.id, 'Leeks, cooked']], 'the pick stands');
  },
));

test('a failed lookup says why', withLookups(() => new Error('offline'), async () => {
  await assert.rejects(cook.lookUp('leek'), /offline/);
}));

const PARSNIP = [{ fdc_id: '3', name: 'Parsnips, raw', per100: per(75, 1.2) }, { fdc_id: '4', name: 'Parsnips, cooked', per100: per(71, 1.3) }];

// ---- the batch sheet -----------------------------------------------------------------------

function planPage(recipe) {
  Alpine.store('auth').session = { user: { email: ME } };
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [recipe];
  return page;
}

const POBLANO = [{ fdc_id: '9', name: 'Peppers, hot chili, green, raw', per100: per(40, 2) }];

/** The household already has these ingredients' nutrition. */
async function remember(rows) {
  for (const row of rows) {
    const existing = m.nutritionOf(row.ingredient_key, await local.all('ingredient_nutrition'));
    await local.save('ingredient_nutrition', { ...(existing ? { id: existing.id } : {}), fdc_id: null, source: 'usda', ...row }, ME);
  }
  await Alpine.store('data').refreshCore();
}


test('cooking it: every line counts, a skipped one doesn\'t, and the batch is what went in; it finishes the cook', withLookups(
  (name, body) => (name === 'lookup-usda' ? { results: body.query === 'poblano pepper' ? POBLANO : [] } : {}),
  async (calls) => {
    await remember(ALL.filter((r) => r.ingredient_key !== 'poblano pepper'));
    const recipe = chili(101);
    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    assert.deepEqual(calls.map((c) => c.body.query), ['poblano pepper'], 'what nobody has is looked up on opening');
    assert.equal(page.weighing.runId, null, 'nothing saved until something is ticked');
    page.stepTimes(0.5);
    assert.equal(page.cookLines[0].text, '4.5 lb chicken breast');
    assert.equal(page.cookTag(page.cookLines[0]), 'Chicken, breast, raw · 2,449 kcal', 'each line says what it counts as');
    assert.equal(page.cookTag(page.cookLines[1]), 'Peppers, hot chili, green, raw · 144 kcal');

    await page.toggleCookLine(page.cookLines[0]);
    const runId = page.weighing.runId;
    assert.ok(runId, 'the first tick starts the record');
    assert.equal(page.cookLines[0].done, true);
    const saved = (await local.all('cook_runs')).find((r) => r.id === runId);
    assert.deepEqual([Number(saved.recipe_id), saved.times], [101, 1.5]);

    page.editCookLine(page.cookLines[1]);
    assert.deepEqual([page.weighing.edit.qty, page.weighing.edit.unit], [3, 'g'], 'a count with no unit offers grams');
    page.weighing.edit.qty = '0';
    await page.saveCookLine();
    assert.equal(page.weighing.edit, null);
    assert.equal(page.cookTag(page.cookLines[1]), 'Skipped', 'none of it went in: skipped');
    assert.equal(page.cookLines[1].done, true);

    for (const line of page.cookLines.slice(2)) await page.toggleCookLine(line);
    page.weighing.full = '4050';
    const pot = 4.5 * CHICKEN_G * 1.2 + 12 * OZ * 0.21;
    assert.equal(page.weighResult.totalCalories, Math.round(Math.round(pot * 10) / 10));

    await page.saveWeighed();
    const food = (await local.all('foods')).find((f) => f.name === recipe.title);
    assert.match(food.serving_text, /as cooked$/);
    assert.equal(food.calories, Math.round((Math.round(pot * 10) / 10 / 9) * 10) / 10);
    const finished = (await local.all('cook_runs')).find((r) => r.id === runId);
    assert.equal(finished.food_id, food.id, 'the cook has its batch');

    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    assert.equal(page.weighing.runId, null, 'a finished cook is not picked up again');
  },
));

test('a cook started elsewhere is picked up with its times; any amount saved ticks the line, the recipe\'s own is as written, none is skipped', withLookups(
  () => ({ results: [] }),
  async () => {
    await remember(ALL);
    const recipe = chili(102);
    const run = await cook.saveRun({ recipe_id: 102, times: 2, lines: [{ i: 0, done: true }], extras: [] }, 'aana@example.com');
    await Alpine.store('data').refreshCore();
    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    assert.deepEqual([page.weighing.runId, page.weighing.times, page.weighing.portions], [run.id, 2, 12]);
    assert.equal(page.cookLines[0].text, '6 lb chicken breast');

    page.editCookLine(page.cookLines[2]);
    const recipeAmount = page.weighing.edit.qty;
    page.weighing.edit.qty = '14';
    await page.saveCookLine();
    assert.equal(page.cookTag(page.cookLines[2]), '14 oz used · Peppers, chili, green, canned · 83 kcal');
    assert.equal(page.cookLines[2].done, true);

    page.editCookLine(page.cookLines[2]);
    assert.equal(page.weighing.edit.qty, 14, 'opens on what was used');
    page.weighing.edit.qty = String(recipeAmount);
    await page.saveCookLine();
    assert.deepEqual([page.cookLines[2].status, page.cookTag(page.cookLines[2])], ['as written', 'Peppers, chili, green, canned · 95 kcal'],
      'back to the recipe\'s amount is as written');
    assert.equal(page.cookLines[2].done, true);

    page.editCookLine(page.cookLines[2]);
    page.weighing.edit.qty = '';
    await page.saveCookLine();
    assert.equal(page.cookLines[2].status, 'skipped', 'an empty amount is none of it');

    page.stepTimes(-0.5);
    const stored = (await local.all('cook_runs')).find((r) => r.id === run.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal((await local.all('cook_runs')).find((r) => r.id === run.id).times, 1.5, 'the times made are kept');
    assert.ok(stored);
  },
));

test('an added ingredient counts, can be removed, and one with no nutrition blocks saving until it has some', withLookups(
  (name, body) => ({ results: body.query === 'cheddar' ? [{ fdc_id: '5', name: 'Cheese, cheddar', per100: per(403, 25) }] : [] }),
  async () => {
    await remember(ALL);
    const recipe = chili(103);
    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    const before = page.cookBatch.totals.calories;
    page.newExtra();
    page.weighing.extra.name = '  ';
    await page.saveExtra();
    assert.ok(page.weighing.extra, 'a name and an amount are needed');
    page.weighing.extra.name = 'cheddar';
    page.weighing.extra.qty = '50';
    await page.saveExtra();
    assert.equal(page.cookRun.extras.length, 1);
    assert.equal(page.extraTag(page.cookRun.extras[0]), 'Cheese, cheddar · 202 kcal');
    assert.equal(page.cookBatch.totals.calories, Math.round((before + 201.5) * 10) / 10);

    page.newExtra();
    page.weighing.extra.name = 'mystery spice';
    page.weighing.extra.qty = '5';
    await page.saveExtra();
    assert.match(page.weighing.lookupError, /No nutrition found for mystery spice/);
    assert.equal(page.extraTag(page.cookRun.extras[1]), 'No nutrition yet · tap to pick what you used');

    page.weighing.full = '4000';
    assert.deepEqual(page.weighResult.missing, ['nutrition for mystery spice']);
    await page.saveWeighed();
    assert.equal(page.weighing.error, 'Still needs nutrition for mystery spice.');
    assert.equal((await local.all('foods')).some((f) => f.name === recipe.title), false);

    await page.removeExtra(page.cookRun.extras[1].id);
    assert.deepEqual(page.cookRun.extras.map((x) => x.name), ['cheddar']);
    assert.deepEqual(page.weighResult.missing, []);
  },
));

test('the generic match a line counts as can be swapped for another USDA food', withLookups(
  (name, body) => ({ results: body.query === 'parsnip' ? PARSNIP : [] }),
  async () => {
    const recipe = { ...chili(104), ingredient_items: [{ qty: 200, unit: 'g', name: 'parsnip' }] };
    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    assert.equal(page.cookTag(page.cookLines[0]), 'Parsnips, raw · 150 kcal', 'the best match was taken on opening');
    assert.equal(page.lineMatch(page.cookLines[0]), 'Parsnips, raw');

    page.editCookLine(page.cookLines[0]);
    await page.openMatch(page.cookLines[0]);
    assert.equal(page.weighing.edit, null);
    assert.deepEqual(page.weighing.matching.results.map((r) => r.name), ['Parsnips, raw', 'Parsnips, cooked']);
    page.weighing.matching.term = 'nothing';
    await page.searchMatch();
    assert.match(page.weighing.matching.error, /Nothing found/);
    page.weighing.matching.term = 'parsnip';
    await page.searchMatch();
    await page.pickMatch(page.weighing.matching.results[1]);
    assert.equal(page.weighing.matching, null);
    assert.equal(page.cookTag(page.cookLines[0]), 'Parsnips, cooked · 142 kcal');
  },
));

test('a lookup that fails says so, and the line says it needs picking, not that it is still looking', withLookups(() => new Error('offline'), async () => {
  const recipe = { ...chili(105), ingredient_items: [{ qty: 200, unit: 'g', name: 'zucchini' }, { qty: 100, unit: 'g', name: 'kohlrabi' }] };
  const page = planPage(recipe);
  page.openWeigh();
  await page.pickWeighRecipe(recipe);
  assert.match(page.weighing.lookupError, /Couldn't look that up: offline/);
  assert.equal(page.weighing.looking, false);
  assert.equal(page.cookTag(page.cookLines[1]), 'No nutrition yet · tap to pick what you used', 'nothing is looking any more');
  page.weighing.full = '500';
  assert.deepEqual(page.weighResult.missing, ['nutrition for zucchini, kohlrabi']);
  page.weighing.looking = true;
  assert.equal(page.cookTag(page.cookLines[1]), 'Looking up its nutrition…', 'while it is');
  assert.deepEqual(page.weighResult.missing, ['its ingredients looked up']);
}));

// A product picked for "high-protein spaghetti" took the generic match's
// figures out of the recipe's total before putting its own in, so it needed
// one; USDA had none, and the batch couldn't be saved. A picked product is
// now just what that line counts as.
test('a picked product is what its line counts as: no generic match is looked up or needed', withLookups(
  () => ({ results: [] }),
  async (calls) => {
    const recipe = { ...chili(110), title: 'Pesto pasta 110', ingredient_items: [{ qty: 10, unit: 'oz', name: 'high-protein spaghetti', size: { qty: 283, unit: 'g' } }] };
    const box = await local.save('foods', { id: 'f-bettergoods', name: 'Protein and Fiber Spaghetti', brand: 'Bettergoods',
      serving_qty: 1, serving_unit: 'serving', serving_size: 56, serving_size_unit: 'g', calories: 190, protein_g: 10 }, ME);
    // Picked for the last batch, so it's taken again.
    await cook.rememberProduct('high-protein spaghetti', box, ME, await local.all('ingredient_products'));
    await Alpine.store('data').refreshCore();

    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    assert.deepEqual(calls, [], 'nothing looked up');
    assert.equal(page.weighing.lookupError, '');
    assert.equal(page.cookTag(page.cookLines[0]), 'Bettergoods Protein and Fiber Spaghetti · 960 kcal');
    assert.equal(page.lineMatch(page.cookLines[0]), '', 'no generic match to swap');

    page.weighing.full = '1200';
    page.weighing.portions = 4;
    assert.equal(page.weighResult.totalCalories, 960);
    await page.saveWeighed();
    assert.equal(page.weighing, null, 'saved, and the sheet closed');
    const food = (await local.all('foods')).find((f) => f.name === recipe.title);
    assert.equal(food.calories, 240.1, '960.2 kcal in four');
    assert.equal(food.protein_g, Math.round((283 * 10 / 56 / 4) * 10) / 10);
  },
));

test('an ingredient from USDA is its figures per 100 g, unscaled, with calories from kJ when that is all there is', () => {
  const food = {
    fdcId: 168577, description: 'PEPPERS, HOT CHILI, GREEN, RAW', dataType: 'SR Legacy',
    foodMeasures: [{ gramWeight: 45, disseminationText: '1 pepper' }],
    foodNutrients: [
      { nutrientNumber: '208', value: 40 }, { nutrientNumber: '203', value: 2 },
      { nutrientNumber: '205', value: 9.46 }, { nutrientNumber: '204', value: 0.2 },
    ],
  };
  const r = usda.per100g(food);
  assert.equal(r.fdc_id, '168577');
  assert.equal(r.name, 'Peppers, Hot Chili, Green, Raw');
  assert.deepEqual([r.per100.calories, r.per100.protein_g, r.per100.carbs_g, r.per100.fat_g], [40, 2, 9.5, 0.2]);
  assert.equal(r.per100.fiber_g, null);
  const kj = usda.per100g({ description: 'x', foodNutrients: [{ nutrientNumber: '268', value: 418.4 }] });
  assert.equal(kj.per100.calories, 100);
});

test('the function has an ingredient mode: reference foods only, per 100 g', async () => {
  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /const INGREDIENT_TYPES = "Foundation,SR Legacy";/);
  assert.match(src, /if \(mode === "ingredient"\) \{[\s\S]*?lookUpIngredient\(query, apiKey\)/);
  assert.match(src, /async function lookUpIngredient\([\s\S]*?const \{ search \} = ingredientTerms\(query\);[\s\S]*?fetchFoods\(search \|\| query, apiKey, false, INGREDIENT_TYPES\)[\s\S]*?rankIngredients\(\[\.\.\.byId\.values\(\)\], query, INGREDIENT_LIMIT\)[\s\S]*?per100g\(food\)/);
});

// ---- the product you used ---------------------------------------------------------------

// The Great Value tub's label: 100 kcal and 17 g protein in a 170 g serving.
const TUB = { id: 'f-tub', name: 'Greek Plain Nonfat Yogurt', brand: 'Great Value', serving_qty: 1, serving_unit: 'serving',
  serving_size: 170, serving_size_unit: 'g', calories: 100, protein_g: 17, carbs_g: 7, fat_g: 0, fiber_g: 0 };
const GREEK = { ...chili(0), ingredient_items: [{ qty: 200, unit: 'g', name: 'greek yogurt' }] };
const GENERIC_GREEK = [{ ingredient_key: 'greek yogurt', usda_name: 'Yogurt, Greek, plain, nonfat', per100: per(61, 10.3), updated_at: '2026-12-01' }];
const TUB_100 = cook.per100OfFood(TUB).per100;
const TUB_PRODUCT = { food_id: 'f-tub', name: 'Great Value Greek Plain Nonfat Yogurt', basis: 'g', per100: TUB_100 };

test('one of your foods is its figures per 100 g, or per 100 ml, from whatever says how much a serving is', () => {
  const tub = cook.per100OfFood(TUB);
  assert.equal(tub.basis, 'g');
  assert.deepEqual([tub.per100.calories, tub.per100.protein_g, tub.per100.fat_g, tub.per100.sugars_g], [58.82, 10, 0, null],
    'a 170 g serving; a figure the label never gave stays unknown');
  assert.equal(cook.per100OfFood({ serving_qty: 30, serving_unit: 'g', calories: 120 }).per100.calories, 400, 'logged in grams');
  assert.equal(cook.per100OfFood({ serving_qty: 2, serving_unit: 'serving', serving_size: 1, serving_size_unit: 'oz', calories: 56.7 }).per100.calories, 100,
    'two servings of an ounce');
  assert.deepEqual(cook.per100OfFood({ serving_qty: 1, serving_unit: 'serving', serving_size: 240, serving_size_unit: 'ml', calories: 120 }),
    { basis: 'ml', per100: { ...Object.fromEntries(Object.keys(TUB_100).map((k) => [k, null])), calories: 50 } }, 'a cup of milk, per 100 ml');
  assert.equal(cook.per100OfFood({ serving_qty: 250, serving_unit: 'ml', calories: 100 }).basis, 'ml', 'logged in millilitres');
  assert.equal(cook.per100OfFood({ serving_qty: 1, serving_unit: 'slice', serving_size: 28, serving_size_unit: 'g', calories: 70 }).per100.calories, 250,
    'any serving that records its weight');
  assert.equal(cook.per100OfFood({ serving_qty: 1, serving_unit: 'serving', calories: 90 }), null, 'nothing says how much it is');
  assert.equal(cook.per100OfFood({ ...TUB, calories: null }), null);

  assert.equal(cook.productName(TUB), 'Great Value Greek Plain Nonfat Yogurt');
  assert.equal(cook.productName({ name: 'Great Value Butter', brand: 'Great Value' }), 'Great Value Butter', 'the brand once');
});

test('a product you used is what its line counts as, however much went in, with no generic match needed', () => {
  const product = TUB_PRODUCT;
  const as = (fields, nutrition = GENERIC_GREEK) => cook.batchOf(cook.linesOf(GREEK, 1, { lines: [{ i: 0, ...fields }] }), [], nutrition);

  const same = as({ product });
  assert.deepEqual(same.lines.map((l) => [l.grams, l.calories, l.match, l.source]),
    [[200, 118, 'Great Value Greek Plain Nonfat Yogurt', 'food']], '200 g of the tub, not USDA\'s');
  assert.equal(same.totals.calories, 117.6);
  assert.equal(same.totals.protein_g, 20);

  assert.deepEqual(as({ product, status: 'changed', qty: 300, unit: 'g' }).lines.map((l) => [l.grams, l.calories]),
    [[300, 176]], '300 g of the tub');
  assert.deepEqual(as({ product, status: 'skipped' }).lines.map((l) => [l.counted, l.calories]), [[false, 0]], 'skipped, it was never in');

  const nothingKnown = as({ product }, []);
  assert.deepEqual([nothingKnown.waiting, nothingKnown.needNutrition, nothingKnown.totals.calories], [[], [], 117.6],
    'the generic match isn\'t needed, known or not');

  const remembered = [{ ingredient_key: 'greek yogurt', ...product, updated_at: '2026-12-07' }];
  const extra = cook.batchOf([], [{ id: 'x', name: 'Greek yogurt', qty: 100, unit: 'g' }], [], [], remembered);
  assert.deepEqual(extra.extras.map((x) => [x.calories, x.match, x.waiting]), [[59, product.name, null]],
    'an added one is the household\'s product, with nothing to look up');
});

test('a product measured by volume goes in by what a cup of the ingredient weighs', () => {
  const KEFIR = { ...chili(0), ingredient_items: [{ qty: 200, unit: 'g', name: 'kefir' }] };
  const product = { food_id: 'f-kefir', name: 'Lifeway Plain Kefir', basis: 'ml', per100: per(54.17, 4.58) };
  const lines = cook.linesOf(KEFIR, 1, { lines: [{ i: 0, product }] });

  const unweighed = cook.batchOf(lines, [], []);
  assert.deepEqual(unweighed.lines.map((l) => l.waiting), ['weight']);
  assert.deepEqual(unweighed.needWeights, [{ key: 'kefir', name: 'kefir', unit: 'cup' }], 'asked like any other weight');
  assert.equal(unweighed.totals.calories, null);

  // A cup weighs 243 g, so 100 ml is 102.7 g: 200 g of it is 194.7 ml.
  const r = cook.batchOf(lines, [], [], [{ ingredient_key: 'kefir', unit: 'cup', grams: 243, updated_at: '2026-12-01' }]);
  assert.deepEqual(r.lines.map((l) => [l.grams, l.calories]), [[200, Math.round(200 * 0.5417 / (243 / 236.588))]]);
  assert.deepEqual(r.needWeights, []);
  // Milk's cup is one the app already knows.
  const milk = { ...chili(0), ingredient_items: [{ qty: 200, unit: 'g', name: 'milk' }] };
  const known = cook.batchOf(cook.linesOf(milk, 1, { lines: [{ i: 0, product }] }), [], []);
  assert.equal(known.lines[0].calories, Math.round(200 * 0.5417 / (244 / 236.588)));
});

test('the household\'s last pick is taken for a line, unless this cook set its own', () => {
  const remembered = [
    { ingredient_key: 'greek yogurt', food_id: 'f-old', name: 'Old tub', per100: per(70), updated_at: '2026-12-01' },
    { ingredient_key: 'greek yogurt', ...TUB_PRODUCT, updated_at: '2026-12-07' },
  ];
  assert.deepEqual(cook.linesOf(GREEK, 1, { lines: [] }, remembered)[0].product, TUB_PRODUCT);
  assert.equal(cook.linesOf(GREEK, 1, { lines: [] }, remembered.slice(0, 1))[0].product.basis, 'g', 'an older pick is by weight');
  assert.equal(cook.linesOf(GREEK, 1, { lines: [{ i: 0, product: null }] }, remembered)[0].product, null, 'generic this time');
  assert.equal(cook.linesOf(GREEK, 1, { lines: [] })[0].product, null, 'none picked, the generic match');
  assert.equal(cook.batchOf(cook.linesOf(GREEK, 1, { lines: [] }), [], GENERIC_GREEK).lines[0].match, 'Yogurt, Greek, plain, nonfat',
    'and it counts as that');
});

const logger = () => Alpine.reactive(components.logPage());
const GENERIC = {
  'greek yogurt': [{ fdc_id: '7', name: 'Yogurt, Greek, plain, nonfat', per100: per(61, 10.3) }],
  'chicken breast': [{ fdc_id: '8', name: 'Chicken, breast, raw', per100: per(120, 22.5) }],
};

test('the product you used is chosen in the food logger: a food of yours comes back to the batch, not into the log', withLookups(
  (name, body) => ({ results: GENERIC[body.query] ?? [] }),
  async () => {
    await local.save('foods', TUB, ME);
    await Alpine.store('data').refreshCore();
    const logged = (await local.all('food_log')).length;
    const ui = Alpine.store('ui');
    const wasOpen = ui.logOpen;
    const recipe = { ...GREEK, id: 107, title: 'Protein whipped cream 107' };
    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    assert.equal(page.cookLines[0].product, null);
    assert.equal(page.cookTag(page.cookLines[0]), 'Yogurt, Greek, plain, nonfat · 122 kcal', 'the generic match until one is picked');

    page.editCookLine(page.cookLines[0]);
    const picking = page.openUsed(page.cookLines[0]);
    assert.equal(page.weighing.edit, null);
    assert.deepEqual([ui.choosing.prompt, ui.logOpen], ['Which greek yogurt did you use?', true], 'the logger, asking');

    const log = logger();
    log.term = 'greek';
    // Tapping it opens it as the logger always does, to see what's in it.
    log.openSheet(await local.get('foods', 'f-tub'));
    assert.equal(log.sheet.food.id, 'f-tub', 'its sheet, with its nutrition');
    assert.equal(log.sheetMacros.calories, 100);
    log.closeSheet();
    assert.ok(ui.choosing, 'backing out of the sheet is still choosing');
    log.openSheet(await local.get('foods', 'f-tub'));
    await log.confirmSheet();
    await picking;
    assert.equal(log.sheet, null, 'its Log hands it back');
    assert.equal(log.term, '', 'the search is left clear');
    assert.deepEqual([ui.choosing, ui.logOpen], [null, wasOpen], 'and it closes again');
    assert.equal((await local.all('food_log')).length, logged, 'nothing was logged');

    assert.equal(page.cookLines[0].product.name, 'Great Value Greek Plain Nonfat Yogurt');
    assert.equal(page.cookLines[0].done, true, 'picking it ticks it off');
    assert.equal(page.cookTag(page.cookLines[0]), 'Great Value Greek Plain Nonfat Yogurt · 118 kcal', 'the tub, in its place');
    const kept = (await local.all('ingredient_products')).filter((r) => r.ingredient_key === 'greek yogurt');
    assert.deepEqual(kept.map((r) => [r.food_id, r.name, r.basis, r.owner_email]), [['f-tub', 'Great Value Greek Plain Nonfat Yogurt', 'g', ME]]);

    // Changing it asks the logger again.
    const again = page.openUsed(page.cookLines[0]);
    assert.equal(page.weighing.matching, null);
    assert.ok(ui.choosing);
    ui.closeLog();
    await again;
    assert.equal(ui.choosing, null, 'backing out of the logger is no choice');
    assert.equal(page.cookLines[0].product.name, 'Great Value Greek Plain Nonfat Yogurt', 'and changes nothing');

    const next = { ...GREEK, id: 108, title: 'Tzatziki 108' };
    const other = planPage(next);
    other.openWeigh();
    await other.pickWeighRecipe(next);
    assert.equal(other.cookLines[0].product.name, 'Great Value Greek Plain Nonfat Yogurt', 'the next batch takes it again');

    await other.useGeneric(other.cookLines[0]);
    assert.equal(other.cookLines[0].product, null);
    assert.equal(other.cookTag(other.cookLines[0]), 'Yogurt, Greek, plain, nonfat · 122 kcal', 'back to the generic match');
    assert.deepEqual((await local.all('ingredient_products')).filter((r) => r.ingredient_key === 'greek yogurt'), [],
      'and it is forgotten for next time');
    assert.equal(page.cookLines[0].product.name, 'Great Value Greek Plain Nonfat Yogurt', 'a cook that picked it keeps it');
  },
));

test('a food the logger finds online, or the + on a row, is chosen the same way; one with no weight is asked for it once', withLookups(
  (name, body) => ({ results: GENERIC[body.query] ?? [] }),
  async () => {
    const ui = Alpine.store('ui');
    const recipe = { ...chili(109), ingredient_items: [{ qty: 500, unit: 'g', name: 'chicken breast' }] };
    const page = planPage(recipe);
    page.openWeigh();
    await page.pickWeighRecipe(recipe);
    const logged = (await local.all('food_log')).length;

    // Freshness Guaranteed's label: 140 kcal and 25 g protein in 4 oz (112 g).
    let picking = page.openUsed(page.cookLines[0]);
    const log = logger();
    log.openDraftSheet({ name: 'Boneless, Skinless Chicken Breasts', brand: 'Freshness Guaranteed', serving_qty: 1,
      serving_unit: 'serving', serving_size: 112, serving_size_unit: 'g', calories: 140, protein_g: 25, carbs_g: 0, fat_g: 3, source: 'usda' });
    assert.equal(log.sheetMacros.protein_g, 25, 'opened like any food found online');
    assert.equal((await local.all('foods')).find((f) => f.brand === 'Freshness Guaranteed'), undefined, 'not saved just for looking');
    await log.confirmSheet();
    assert.equal(log.sheet, null);
    await picking;
    const saved = (await local.all('foods')).find((f) => f.brand === 'Freshness Guaranteed');
    assert.ok(saved, 'saved as one of your foods, as logging it would have');
    assert.equal(page.cookLines[0].product.name, 'Freshness Guaranteed Boneless, Skinless Chicken Breasts');
    assert.equal(page.cookTag(page.cookLines[0]), `Freshness Guaranteed Boneless, Skinless Chicken Breasts · ${5 * 125} kcal`);
    assert.equal((await local.all('food_log')).length, logged, 'nothing was logged');

    // The + logs a food in one tap; asked to choose, it chooses it.
    await local.save('foods', { id: 'f-plain', name: 'Chicken breast, unweighed', serving_qty: 1, serving_unit: 'serving', calories: 150, protein_g: 28 }, ME);
    await Alpine.store('data').refreshCore();
    picking = page.openUsed(page.cookLines[0]);
    // Tapped in the list, as it really is: the ranked copy, carrying count, frecency and the last amount.
    const listed = logger().ranked.find((f) => f.id === 'f-plain');
    assert.ok('count' in listed);
    await logger().quickLog(listed);
    await picking;
    assert.equal(ui.choosing, null);
    assert.equal((await local.all('food_log')).length, logged, 'still nothing logged');
    assert.equal(page.weighing.weightFor.food.id, 'f-plain', 'it never said what a serving weighs, so it asks');
    assert.equal(page.weightForQuestion, 'One serving of Chicken breast, unweighed is 150 kcal. How big is that serving on its label?',
      'about the label\'s serving, not the recipe\'s amount');
    const kcal = page.weighing.weightFor.food.calories;
    page.weighing.weightFor.food.calories = null;
    assert.equal(page.weightForQuestion, 'How big is one serving of Chicken breast, unweighed on its label?', 'no calories to quote');
    page.weighing.weightFor.food.calories = kcal;
    assert.equal(page.cookLines[0].product.name, 'Freshness Guaranteed Boneless, Skinless Chicken Breasts', 'nothing changes yet');

    page.weighing.weightFor.size = '';
    await page.saveWeightFor();
    assert.ok(page.weighing.weightFor, 'a weight is needed');
    page.weighing.weightFor.size = '150';
    await page.saveWeightFor();
    assert.equal(page.weighing.weightFor, null);
    const food = await local.get('foods', 'f-plain');
    assert.deepEqual([food.serving_size, food.serving_size_unit], [150, 'g'], 'kept on the food, for everywhere else too');
    for (const extra of ['count', 'frecency', 'logged', 'lastLoggedAt']) {
      assert.ok(!(extra in food), `${extra} has no column; written, the sync is refused and the queue sticks`);
    }
    assert.equal(page.cookLines[0].product.name, 'Chicken breast, unweighed');
    assert.equal(page.cookBatch.lines[0].calories, 500, '150 kcal in 150 g, for 500 g');
  },
));

// ---- wiring ---------------------------------------------------------------------------------

test('the cook tables are stored locally, synced, precached, and shared with the household only', async () => {
  for (const t of ['cook_runs', 'ingredient_nutrition', 'ingredient_products']) {
    assert.ok(local.TABLES.includes(t), t);
    assert.match(await read('../docs/js/sync.js'), new RegExp(`'${t}',`));
  }
  assert.match(await read('../docs/js/sync.js'), /cook_runs: \{ lines: \[\], extras: \[\], started_at: /);
  assert.match(await read('../docs/sw.js'), /'\/js\/cook\.js',/);
  const sql = await read('../supabase/schema.sql');
  const start = sql.indexOf('-- ---- cooking a batch as it actually went');
  const block = sql.slice(start, sql.indexOf('\n-- ---- ', start + 1));
  assert.match(block, /array\['cook_runs', 'ingredient_nutrition'\]/);
  assert.match(block, /for select using \(plates\.can_read\(owner_email\)\)/);
  assert.match(block, /for insert with check \(plates\.can_read\(owner_email\)\)/);
  assert.doesNotMatch(block, /using \(true\)|allowed_emails|for delete/);

  // The product you used is the household's alone: the recipes app reads the
  // generic matches, never this.
  const picks = sql.slice(sql.indexOf('-- ---- the product a batch\'s ingredient was'));
  assert.match(picks, /create table if not exists plates\.ingredient_products/);
  assert.match(picks, /array\['ingredient_products'\]/);
  assert.match(picks, /for select using \(plates\.can_read\(owner_email\)\)/);
  assert.match(picks, /for insert with check \(plates\.can_read\(owner_email\)\)/);
  assert.doesNotMatch(picks, /using \(true\)|allowed_emails|for delete/);
  const { REFERENCE_TABLES } = await import('../supabase/functions/lookup-usda/reference.ts');
  assert.ok(!('ingredient_products' in REFERENCE_TABLES));
});

test('the sheet\'s checklist, its line editor, added ingredients and the match picker are wired', async () => {
  const html = await read('../docs/index.html');
  const sheet = html.slice(html.indexOf('<template x-if="weighing && !$store.ui.choosing">'), html.indexOf('<!-- A shared product that came without its name'));
  assert.match(sheet, /x-for="line in cookLines"[\s\S]*?@change="toggleCookLine\(line\)"[\s\S]*?@click="editCookLine\(line\)"/);
  // The editor opens under the line tapped, inside the list, not below it.
  // weighing?. because the check runs once more as the sheet closes.
  assert.match(sheet, /x-for="line in cookLines"[\s\S]*?<template x-if="weighing\?\.edit\?\.i === line\.i">[\s\S]*?saveCookLine\(\)/);
  // A select whose options come from x-for has to mark the chosen one itself.
  assert.match(sheet, /<option :value="u" :selected="u === weighing\.edit\.unit"/);
  assert.match(sheet, /<option :value="u" :selected="u === weighing\.extra\.unit"/);
  assert.match(sheet, /@click="saveCookLine\(\)">Used this much/);
  // The amount says it all: the recipe's is as written, none is skipped.
  assert.doesNotMatch(sheet, />As written</);
  assert.doesNotMatch(sheet, />Skipped it</);
  assert.match(sheet, /@click="newExtra\(\)">Add an ingredient/);
  assert.match(sheet, /@click="saveExtra\(\)"/);
  assert.match(sheet, /@click="removeExtra\(x\.id\)"/);
  // Each line says what it counts as; there is no separate list of changes.
  assert.match(sheet, /x-for="line in cookLines"[\s\S]*?x-text="cookTag\(line\)"/);
  assert.doesNotMatch(sheet, /cookChanges|cook-changes|changeLine/);
  assert.match(sheet, /<template x-if="weighing\?\.edit\?\.i === line\.i">[\s\S]*?x-show="!line\.product && line\.qty != null" @click="openMatch\(line\)"[\s\S]*?x-text="lineMatch\(line\) \|\| 'No nutrition yet'"/);
  assert.match(sheet, /x-for="x in cookRun\.extras \?\? \[\]"[\s\S]*?@click="openMatch\(x\)"[\s\S]*?x-text="extraTag\(x\)"/);
  assert.match(sheet, /@click="pickMatch\(r\)"/);
  assert.match(sheet, /<template x-if="weighing\?\.edit\?\.i === line\.i">[\s\S]*?@click="openUsed\(line\)"[\s\S]*?x-show="line\.product" @click="useGeneric\(line\)"/);
  assert.match(sheet, /<template x-if="weighing\.weightFor">\s*<div class="weigh-step">\s*<span class="card-label" x-text="weightForQuestion"><\/span>/);
  assert.match(sheet, /<template x-if="weighing\.weightFor">[\s\S]*?x-model="weighing\.weightFor\.size"[\s\S]*?@click="saveWeightFor\(\)"/);
  // The weight question takes the sheet's place, as the match picker does.
  assert.equal((sheet.match(/!weighing\.matching && !weighing\.weightFor/g) ?? []).length, 3);
});

test('the food logger can be opened to choose a food: the batch sheet steps aside, and meals and undo are hidden', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<template x-if="weighing && !\$store\.ui\.choosing">\s*<div class="sheet-backdrop" @click\.self="closeWeigh\(\)">/);
  const panel = html.slice(html.indexOf('x-data="logPage"'), html.indexOf('<template x-if="weighing && !$store.ui.choosing">'));
  assert.match(panel, /<template x-if="\$store\.ui\.choosing">[\s\S]*?x-text="\$store\.ui\.choosing\.prompt"[\s\S]*?@click="\$store\.ui\.finishChoosing\(null\)">Cancel/);
  assert.match(panel, /<template x-if="comboResults\.length && !\$store\.ui\.choosing">/);
  assert.match(panel, /<template x-if="combos\.length && !term && filter !== 'recipes' && !\$store\.ui\.choosing">/);
  assert.match(panel, /x-show="loggedToday\(item\) && !\$store\.ui\.choosing" @click="undoLast\(item\)"/);
  assert.match(panel, /<template x-if="reviewDay && !\$store\.ui\.choosing">/);
  // A food's sheet opens as ever; its Log becomes Use this one, and Plan it goes.
  const sheet = panel.slice(panel.indexOf('<!-- Quantity sheet'));
  assert.match(sheet, /@click="confirmSheet\(\)" x-show="!\$store\.ui\.choosing && !sheet\?\.forMeal">\s*Log /);
  assert.match(sheet, /@click="confirmSheet\(\)" x-show="\$store\.ui\.choosing && !sheet\?\.forMeal">Use this one</);
  assert.match(sheet, /@click="confirmSheet\(true\)" x-show="!\$store\.ui\.choosing && !sheet\?\.forMeal">Plan it/);
});

// ---- FatSecret's matches ---------------------------------------------------------------

test('a match remembers whether it was USDA\'s or FatSecret\'s, and a line says so', async () => {
  const rows = await local.all('ingredient_nutrition');
  await cook.rememberNutrition('za\'atar', { fatsecret_id: '77', name: 'Za\'atar', per100: per(300, 10), source: 'fatsecret' }, ME, rows);
  await cook.rememberNutrition('sumac', { fdc_id: '5', name: 'Sumac, ground', per100: per(250, 4), source: 'usda' }, ME, rows);
  await cook.rememberNutrition('mace', { fdc_id: '6', name: 'Spices, mace, ground', per100: per(475, 7) }, ME, rows);
  const all = await local.all('ingredient_nutrition');
  const of = (k) => all.find((r) => r.ingredient_key === k);
  assert.deepEqual([of('za\'atar').source, of('za\'atar').fdc_id], ['fatsecret', null]);
  assert.equal(of('sumac').source, 'usda');
  assert.equal(of('mace').source, 'usda', 'a result that doesn\'t say is USDA\'s, as they all were');

  const extras = [{ id: 'z', name: 'za\'atar', qty: 10, unit: 'g' }, { id: 'c', name: 'Cheddar cheese', qty: 10, unit: 'g' }];
  const r = cook.batchOf([], extras, [...NUTRITION, of('za\'atar')]);
  assert.deepEqual(r.extras.map((x) => [x.name, x.source]), [['za\'atar', 'fatsecret'], ['Cheddar cheese', 'usda']],
    'an older row with no source is USDA\'s');
});

// Carter took FatSecret's credit off Cook (2026-12-04) while he decides where it
// goes; each match still records its source for when it comes back.
test('Cook shows no FatSecret credit under its matches or its lines', async () => {
  const html = await read('../docs/index.html');
  const picker = html.slice(html.indexOf('<template x-if="weighing.matching">'), html.indexOf('<!-- The pot:'));
  const lines = html.slice(html.indexOf('<!-- What went in:'), html.indexOf('<template x-if="weighing.matching">'));
  assert.ok(picker.length && lines.length, 'both parts found');
  assert.doesNotMatch(picker, /fatsecret-credit|Powered by fatsecret/i);
  assert.doesNotMatch(lines, /fatsecret-credit|Powered by fatsecret/i);
  assert.equal(Alpine.reactive(components.planPage()).hasFatSecretMatch, undefined);
});

const YOGURT = { ingredient_key: 'greek yogurt', usda_name: 'Yogurt, Greek, plain, nonfat',
  per100: { calories: 59, protein_g: 10.3, carbs_g: 3.6, fat_g: 0.4, fiber_g: 0, sodium_mg: 36 } };

test('a picked product missing a figure takes the generic match\'s, when there is one, rather than none', () => {
  const product = { food_id: 'f', name: 'Store yogurt', per100: { calories: 60, protein_g: null, carbs_g: 4, fat_g: 0, fiber_g: null, sodium_mg: null } };
  const lines = [{ i: 0, key: 'greek yogurt', nutritionKey: 'greek yogurt', name: 'greek yogurt', qty: 200, unit: 'g',
    status: 'as written', used: null, product }];
  const { totals, lines: [line] } = cook.batchOf(lines, [], [YOGURT], [], []);
  assert.equal(totals.protein_g, 20.6, 'protein unknown on the label: the generic 20.6 g stands in');
  assert.equal(totals.sodium_mg, 72);
  assert.equal(totals.calories, 120, 'a figure the product does give is the one used');
  assert.equal(line.calories, 120);
  assert.equal(cook.batchOf(lines, [], [], [], []).totals.protein_g, null, 'with no generic match either, it is unknown');
});

test('a "to taste" line can be changed or skipped without holding up the batch', () => {
  const salt = { ingredient_key: 'salt', usda_name: 'Salt, table', per100: { calories: 0, sodium_mg: 38758 } };
  const recipe = { ingredient_items: [{ qty: null, unit: null, name: 'salt' }] };

  const [changed] = cook.linesOf(recipe, 1, { lines: [{ i: 0, status: 'changed', qty: 1, unit: 'tsp' }] });
  const res = cook.batchOf([changed], [], [salt], [], []);
  assert.equal(res.lines[0].waiting, null, 'what went in counts');
  assert.deepEqual(res.needWeights, []);
  assert.ok(res.totals.sodium_mg > 2000, `a teaspoon of salt went in: ${res.totals.sodium_mg} mg`);

  for (const record of [{ lines: [{ i: 0, status: 'skipped' }] }, { lines: [] }]) {
    const [line] = cook.linesOf(recipe, 1, record);
    const none = cook.batchOf([line], [], [], [], []);
    assert.deepEqual([none.lines[0].counted, none.waiting, none.needWeights, none.needNutrition], [false, [], [], []],
      'no amount, nothing to count or look up');
  }
});
