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
const local = await import('../docs/js/local.js');

const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const ME = 'me@example.com';
const PARTNER = 'partner@example.com';

// ---- the fridge ------------------------------------------------------------------------

test('the fridge: every batch, newest first, until none is left; portions are not counted down', () => {
  const runs = [
    { id: 'a', food_id: 'a', started_at: '2026-12-01T12:00:00Z', weigh: { portions: 8, left: { portions: 0, at: '2026-12-03T12:00:00Z' } } },
    { id: 'b', food_id: 'b', started_at: '2026-12-06T12:00:00Z', weigh: { portions: 8 } },
    { id: 'c', food_id: 'c', started_at: '2026-12-10T12:00:00Z', weigh: { portions: 8, left: { portions: 3, at: '2026-12-11T12:00:00Z' } } },
    { id: 'd', food_id: 'd', started_at: '2026-12-12T12:00:00Z', weigh: {} },
    { id: 'e', food_id: 'e', started_at: '2026-12-13T12:00:00Z', weigh: null },
  ];
  const foods = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  assert.deepEqual(week.inFridge(runs, foods).map((b) => [b.run.id, b.made]),
    [['e', null], ['d', null], ['c', 8], ['b', 8]],
    'only none left takes one out; an old count of some left, or never portioned, stays');
  assert.deepEqual(Object.keys(week.inFridge(runs, foods)[0]).sort(), ['food', 'made', 'run']);
});

test('none left is kept on the batch, with when, and nothing else changes', async () => {
  const run = await local.save('cook_runs', { recipe_id: 38, food_id: 'f-left', times: 1, lines: [], extras: [],
    started_at: '2026-12-06T12:00:00Z', weigh: { portions: 18, full: '6620' } }, ME);
  const at = new Date('2026-12-14T20:00:00.000Z');
  let saved = await week.clearBatch(run, ME, at);
  assert.deepEqual(saved.weigh, { portions: 18, full: '6620', left: { portions: 0, at: '2026-12-14T20:00:00.000Z' } });
  assert.equal(saved.id, run.id, 'the same record');
  saved = await week.clearBatch({ ...saved, weigh: null }, ME, at);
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

test('a cook started from Start a batch shows under Cooking now, and tapping it carries it on', async () => {
  const page = planPage();
  page.openWeigh();
  assert.deepEqual(page.weighRows.map((r) => r.id), [138, 139, 140], 'with nothing searched, your recipes');
  page.weighing.term = 'bowl';
  assert.deepEqual(page.weighRows.map((r) => r.id), [139]);
  page.weighing.term = '';
  await page.pickWeighRecipe(CHILI);
  for (const line of page.cookLines) await page.toggleCookLine(line);
  page.closeWeigh();

  const c = page.cooking.find((x) => x.recipe.id === 138);
  assert.equal(page.cookingAction(c), 'Weigh it');
  assert.equal(page.cookingDetail(c), '2 of 2 in · $6.00 so far', '2 lb of chicken at $3 a lb; the onion has no price');
  assert.equal(page.cookingAction({ ...c, done: 1 }), 'Carry on');
  page.continueCooking(c);
  assert.equal(page.weighing.runId, c.run.id, 'tapping it carries it on');
  page.closeWeigh();

  const half = { run: { times: 1.5, lines: [], extras: [] }, recipe: BOWLS, done: 0, total: 1 };
  assert.equal(page.cookingDetail(half), '0 of 1 in · ×1.5');
  for (const r of await local.all('cook_runs')) {
    if (!r.food_id) await local.save('cook_runs', { ...r, deleted_at: new Date().toISOString() }, ME);
  }
  await Alpine.store('data').refreshCore();
});

test('the fridge on screen: what it made, cost each, no countdown, and None left on the batch', async () => {
  const page = planPage();
  const started = '2026-12-06T12:00:00.000Z';
  await local.save('foods', { id: 'f-fridge', name: 'Fridge Chili', serving_size: 400, calories: 486.4, protein_g: 58.2 }, ME);
  const run = await local.save('cook_runs', { id: 'r-fridge', recipe_id: 138, food_id: 'f-fridge', times: 1, lines: [], extras: [],
    started_at: started, weigh: { portions: 8, full: '5000', servings: 6 } }, ME);
  await local.save('food_log', { food_id: 'f-fridge', quantity: 2, unit: 'serving', logged_at: '2026-12-07T19:00:00Z' }, ME);
  await local.save('food_log', { food_id: 'f-fridge', quantity: 800, unit: 'g', logged_at: '2026-12-08T19:00:00Z' }, PARTNER);
  await Alpine.store('data').refreshCore();

  const b = page.fridge.find((x) => x.run.id === 'r-fridge');
  assert.deepEqual([b.made, b.recipe.id], [8, 138]);
  assert.equal(page.fridgeLine(b), 'Made 8 portions · 400 g a portion', 'the same however much was logged from it');
  assert.equal(page.costEach(b), '$0.75', '2 lb of chicken at $3, over 8');
  assert.equal(page.madeOn(b), 'Dec 6');
  assert.equal(page.madeOn({ run: { started_at: new Date().toISOString() } }), 'Today');
  assert.equal(page.costEach({ ...b, recipe: null }), '');
  assert.equal(page.costEach({ ...b, run: { ...b.run, weigh: {} } }), '');
  assert.equal(page.fridgeLine({ ...b, food: { serving_size: null } }), 'Made 8 portions');
  assert.equal(page.fridgeLine({ ...b, made: 1, food: { serving_size: null } }), 'Made 1 portion');
  assert.equal(page.fridgeLine({ ...b, made: null, food: { serving_size: null } }), '', 'never portioned: nothing to say');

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

test('the screen is wired: Start a batch, cooking now, the fridge, None left on the batch and the small links', async () => {
  const html = await read('../docs/index.html');
  const home = html.slice(html.indexOf('<template x-if="mode === \'home\'">'), html.indexOf('<template x-if="mode === \'batches\'">'));
  assert.doesNotMatch(html, /weekSteps|week-steps|fridgeShare|fridgeCount|is-low'/, 'no step bar and no countdown');
  assert.match(home, /^<template x-if="mode === 'home'">\s*<div class="plan-stack plan-home">\s*<!--[^>]*-->\s*<button class="btn btn-primary btn-block" @click="openWeigh\(\)">Start a batch<\/button>/,
    'Start a batch comes first');
  assert.match(home, /<template x-for="c in cooking" :key="c\.run\.id">\s*<div class="card week-cooking">[\s\S]*?x-text="cookingDetail\(c\)"[\s\S]*?@click="continueCooking\(c\)" x-text="cookingAction\(c\)"/);
  assert.doesNotMatch(html, /weekAction|weekTap|weekChip|weekLine|weekSummary|markMade|planNext|savePlan|mode === 'prep'|>This week<|New week|Made it</, 'no weekly plan');
  assert.doesNotMatch(html, /boughtAll|boughtShare|openShopping|Bought it all|'shop'/, 'no shopping step left on screen');
  assert.match(home, /x-for="b in fridge"[\s\S]*?@click="openBatch\(b\)" :disabled="!b\.recipe"[\s\S]*?x-text="madeOn\(b\)"[\s\S]*?x-text="costEach\(b\)"[\s\S]*?x-show="fridgeLine\(b\)" x-text="fridgeLine\(b\)"/);
  assert.match(home, /x-text="count\(fridge\.length, 'batch', 'batches'\)"/);
  assert.match(home, /<nav class="plan-links">\s*<button @click="\$store\.pots\.show\(\)"><span>Your pots[\s\S]*?x-show="samsungMeals\.length" @click="homeView = 'samsung'"/);
  assert.ok(home.indexOf('week-cooking') < home.indexOf('In the fridge'), 'cooking now, then the fridge');
  assert.ok(home.indexOf('In the fridge') < home.indexOf('plan-links'), 'the links last');

  const samsung = html.slice(html.indexOf('<template x-if="mode === \'samsung\'">'), html.indexOf('<template x-if="mode === \'review\'">'));
  assert.match(samsung, /x-for="c in samsungMeals"[\s\S]*?@click="openReview\(c\)"/);
  assert.match(samsung, /@click="homeView = null" aria-label="Back to Plan"/);

  const batch = html.slice(html.indexOf('<template x-if="weighing && !$store.ui.choosing">'));
  assert.match(batch, /@click="saveWeighed\(\)"[\s\S]*?<button class="btn btn-block" x-show="weighLeft" @click="noneLeft\(\)"[^>]*>None left<\/button>/,
    'None left sits under Save on the batch');
  assert.doesNotMatch(html, /leftForm|openLeft|saveLeft|stepLeft|leftToBatch|How many are left\?/, 'no left sheet');

  const css = await read('../docs/css/pages.css');
  assert.doesNotMatch(css, /\.week-steps|\.bar\b|\.week-skip|\.week-made|\.week-card|\.week-recipe|\.week-chip|\.plan-batch|\.plan-count/, 'their styles are gone too');

  const sw = await read('../docs/sw.js');
  assert.match(sw, /'\/js\/week\.js',/);
});
