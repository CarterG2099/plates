import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
const recipes = await import('../docs/js/recipes.js');
const food = await import('../docs/js/food.js');

const BREAD = {
  id: 42, title: "Grandma's Banana Bread", servings: '10', servings_count: 10,
  calories: 210, protein_g: 3.5, carbs_g: 34, fat_g: 7, fiber_g: 1.2, sodium_mg: 180,
  nutrition_source: 'gemini', created_by: 'mgividen@gmail.com',
};

// ---- the draft ----------------------------------------------------------------

test('recipeToDraft is one serving of the recipe, with recipe_id as provenance', () => {
  const d = recipes.recipeToDraft(BREAD);
  assert.equal(d.name, "Grandma's Banana Bread");
  assert.equal(d.brand, 'Recipe');
  assert.equal(d.serving_qty, 1);
  assert.equal(d.serving_unit, 'serving');
  assert.equal(d.basis, '1 of 10 servings');
  assert.equal(d.source, 'recipe');
  assert.equal(d.recipe_id, 42);
  assert.equal(d.calories, 210);
  assert.equal(d.sodium_mg, 180);
});

// The bug this guards against has shipped once already, from the other side:
// Number(null) is 0, and a food whose protein was unknown logged as zero protein.
test('recipeToDraft keeps an unknown macro null rather than zero', () => {
  const d = recipes.recipeToDraft({ ...BREAD, fiber_g: null, sodium_mg: '' });
  assert.equal(d.fiber_g, null);
  assert.equal(d.sodium_mg, null);
  assert.equal(d.calories, 210, 'the known ones are untouched');
});

test('a recipe draft scales like any other food, and nulls survive the scaling', () => {
  const d = recipes.recipeToDraft({ ...BREAD, fiber_g: null });
  const two = food.scaleMacros(d, 2);
  assert.equal(two.calories, 420);
  assert.equal(two.protein_g, 7);
  assert.equal(two.fiber_g, null, 'scaleMacros must not turn the null into 0');
});

test('recipeToDraft copes with a recipe that has no servings count', () => {
  const d = recipes.recipeToDraft({ ...BREAD, servings_count: null });
  assert.equal(d.basis, '1 serving');
  assert.equal(d.serving_qty, 1);
});

test('recipeToDraft never produces a nameless food', () => {
  assert.equal(recipes.recipeToDraft({ ...BREAD, title: '   ' }).name, 'Recipe');
  assert.equal(recipes.recipeToDraft({ ...BREAD, title: null }).name, 'Recipe');
});

// ---- what can be logged -------------------------------------------------------------

test('hasNutrition needs a calorie figure', () => {
  assert.equal(recipes.hasNutrition(BREAD), true);
  assert.equal(recipes.hasNutrition({ ...BREAD, calories: null }), false);
  assert.equal(recipes.hasNutrition({ ...BREAD, calories: '' }), false);
  assert.equal(recipes.hasNutrition({ ...BREAD, calories: 0 }), true, 'zero calories is a number');
  assert.equal(recipes.hasNutrition(null), false);
});

test('missingMacros names the required ones that are absent', () => {
  assert.deepEqual(recipes.missingMacros(BREAD), []);
  assert.deepEqual(recipes.missingMacros({ ...BREAD, protein_g: null, fat_g: '' }), ['protein_g', 'fat_g']);
  assert.deepEqual(recipes.missingMacros({ ...BREAD, fiber_g: null }), [], 'fibre is not required');
});

test('toResults drops recipes with no nutrition and shapes the rest like online hits', () => {
  const rows = recipes.toResults([BREAD, { ...BREAD, id: 43, title: 'Untracked', calories: null }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'Recipe');
  assert.equal(rows[0].draft.recipe_id, 42);
  assert.deepEqual(rows[0].missing, []);
});

// ---- search -------------------------------------------------------------------------

test('searchRecipes matches every word, ignoring case and accents', () => {
  const list = [BREAD, { ...BREAD, id: 2, title: 'Crème Brûlée' }, { ...BREAD, id: 3, title: 'Banana Pancakes' }];
  assert.deepEqual(recipes.searchRecipes(list, 'banana').map((r) => r.id), [42, 3]);
  assert.deepEqual(recipes.searchRecipes(list, 'banana bread').map((r) => r.id), [42]);
  assert.deepEqual(recipes.searchRecipes(list, 'creme brulee').map((r) => r.id), [2]);
  assert.deepEqual(recipes.searchRecipes(list, 'BANANA').map((r) => r.id), [42, 3]);
});

test('searchRecipes with no term returns everything', () => {
  assert.equal(recipes.searchRecipes([BREAD], '').length, 1);
  assert.equal(recipes.searchRecipes([BREAD], '   ').length, 1);
});

// ---- links --------------------------------------------------------------------------

test('recipeUrl points at the other app, view or edit', () => {
  assert.equal(recipes.recipeUrl(BREAD), 'https://recipes.cartergividen.com/recipe.html?id=42');
  assert.equal(recipes.recipeUrl(BREAD, { edit: true }), 'https://recipes.cartergividen.com/edit.html?id=42');
});

// ---- through the logger -------------------------------------------------------------

test('logging a recipe draft stamps recipe_id onto the entry', async () => {
  const draft = recipes.recipeToDraft(BREAD);
  const entry = await food.logFood({ food: draft, quantity: 2, unit: 'serving', ownerEmail: 'me@example.com' });
  assert.equal(entry.recipe_id, 42);
  assert.equal(entry.calories, 420);
  assert.equal(entry.unit, 'serving');
  assert.equal(entry.description, "Grandma's Banana Bread · Recipe");
});

// ---- order ----------------------------------------------------------------------

const BOOK = [
  { id: 1, title: 'Apple Crisp', created_by: 'mgividen@gmail.com' },
  { id: 2, title: 'Banana Bread', created_by: 'CGividen20@gmail.com' },   // saved from mom's
  { id: 3, title: 'Chili', created_by: null },
  { id: 4, title: 'Dal', created_by: 'cgividen20@gmail.com' },
];

test('mineFirst puts my recipes, saved ones included, ahead of the rest, each still by title', () => {
  assert.deepEqual(recipes.mineFirst(BOOK, 'Cgividen20@Gmail.com').map((r) => r.id), [2, 4, 1, 3]);
});

test('mineFirst leaves the order alone when nobody is signed in', () => {
  assert.deepEqual(recipes.mineFirst(BOOK, null).map((r) => r.id), [1, 2, 3, 4]);
});

test('the Recipes list on the add screen shows mine first, and a search keeps that order', async () => {
  const { Alpine, components } = await import('./helpers/app.mjs').then((m) => m.loadApp());
  Alpine.store('auth').session = { user: { email: 'cgividen20@gmail.com' } };
  const log = Alpine.reactive(components.logPage());
  log.recipeBook.list = BOOK;
  assert.deepEqual(log.recipeRows.map((r) => r.id), [2, 4, 1, 3]);
  log.term = 'a';   // every title but Chili
  assert.deepEqual(log.recipeRows.map((r) => r.id), [2, 4, 1]);
});

test('recipes are fetched with their read ingredient lines, so the Plan tab needs no Gemini for them', () => {
  assert.ok(recipes.COLUMNS.split(',').includes('ingredient_items'));
});

// ---- a recipe added while Plates is open ----------------------------------------

const CHILI = {
  id: 38, title: 'High-Protein White Chicken Chili', servings: '6', servings_count: 6,
  calories: 463, protein_g: 68, carbs_g: 28, fat_g: 7, fiber_g: null, sodium_mg: null,
  nutrition_source: 'manual', created_by: 'cgividen20@gmail.com',
};

/** Stub the recipes table and the USDA lookup; `book` is what the table holds now. */
async function stubBackend(book, { usdaFails = false } = {}) {
  const { supabase } = await import('../docs/js/supabase.js');
  const real = { from: supabase.from, invoke: supabase.functions.invoke };
  let reads = 0;
  supabase.from = (table) => ({
    select: () => ({
      order: async () => { reads++; return { data: table === 'recipes' ? [...book] : [], error: null }; },
    }),
  });
  supabase.functions.invoke = async () => (usdaFails
    ? { data: null, error: { message: 'Edge Function returned a non-2xx status code' } }
    : { data: { results: [], off: [] }, error: null });
  return {
    reads: () => reads,
    restore: () => { supabase.from = real.from; supabase.functions.invoke = real.invoke; },
  };
}

async function logPage() {
  const { Alpine, components } = await import('./helpers/app.mjs').then((m) => m.loadApp());
  Alpine.store('auth').session = { user: { email: 'cgividen20@gmail.com' } };
  return Alpine.reactive(components.logPage());
}

test('a recipe added in the other app shows up in search without restarting Plates', async () => {
  const book = [BREAD];
  const backend = await stubBackend(book);
  const realNow = Date.now;
  try {
    const log = await logPage();
    assert.deepEqual((await log.lookupByName('chili')).results, [], 'not written yet');

    book.push(CHILI);
    Date.now = () => realNow() + 61_000;
    const found = (await log.lookupByName('white chicken chili')).results;
    assert.deepEqual(found.map((r) => r.draft.name), ['High-Protein White Chicken Chili']);
    assert.equal(found[0].source, 'Recipe');
  } finally {
    Date.now = realNow;
    backend.restore();
  }
});

test('the recipe list is not asked for again on every keystroke', async () => {
  const backend = await stubBackend([BREAD, CHILI]);
  try {
    const log = await logPage();
    await log.lookupByName('chi');
    await log.lookupByName('chil');
    await log.lookupByName('chili');
    assert.equal(backend.reads(), 1);
  } finally {
    backend.restore();
  }
});

test('with USDA down, your recipes still come up and no error shows', async () => {
  const backend = await stubBackend([BREAD, CHILI], { usdaFails: true });
  try {
    const log = await logPage();
    const out = await log.lookupByName('chicken chili');
    assert.deepEqual(out.results.map((r) => r.draft.name), ['High-Protein White Chicken Chili']);
    assert.equal(out.error, '');
    assert.match(out.sources.usdaError, /non-2xx/, 'the failure is still recorded');

    const none = await log.lookupByName('lasagna');
    assert.deepEqual(none.results, []);
    assert.match(none.error, /non-2xx/, 'with nothing to show, the error does');
  } finally {
    backend.restore();
  }
});
