/**
 * The week's meals → shopping list → Walmart cart.
 *
 * The cart link's format was confirmed by hand on 2026-11-05 (Safari and the
 * iOS app): `items=<id>|<qty>,<id>`, a quantity of one as the bare id, and an
 * unknown id dropped while the rest still land. These tests hold the code to
 * that format, and to only ever putting numeric ids in it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const g = await import('../docs/js/grocery.js');
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');

// ---- links --------------------------------------------------------------------

test('the item number comes from a pasted product link, query string and all', () => {
  assert.equal(g.walmartItemId(
    'https://www.walmart.com/ip/Great-Value-Milk-1-Lowfat-Half-Gallon-Plastic-Jug/10804537?classType=REGULAR&athbdg=L1100&from=/search'),
  '10804537');
  assert.equal(g.walmartItemId('https://www.walmart.com/ip/24OZ-GRTVALU-2-LF-COTCHS-X12/12444458'), '12444458');
  assert.equal(g.walmartItemId('walmart.com/ip/27935840'), '27935840');
  assert.equal(g.walmartItemId('  26559565 '), '26559565');
});

test('anything that is not a product link gives no item number', () => {
  assert.equal(g.walmartItemId('https://www.walmart.com/search?q=milk'), null);
  assert.equal(g.walmartItemId('https://www.target.com/ip/milk/10804537'), null);
  assert.equal(g.walmartItemId('https://www.walmart.com/ip/Milk-2-Percent'), null);
  assert.equal(g.walmartItemId(''), null);
  assert.equal(g.walmartItemId(null), null);
});

const USUALS = [
  { id: 'u1', ingredient_key: 'milk', walmart_item_id: '10804537', default_qty: 1, updated_at: '1' },
  { id: 'u2', ingredient_key: 'chicken breast', walmart_item_id: '27935840', default_qty: 2, updated_at: '1' },
  { id: 'u3', ingredient_key: 'greek yogurt', walmart_item_id: '26559565', default_qty: 3, updated_at: '1' },
];
const item = (key, label, extra = {}) => ({ id: key, ingredient_key: key, label, have: false, ...extra });

test('the cart link is the confirmed format: bare id for one, id|qty for more, commas between', () => {
  const { url, count, skipped } = g.cartLink(
    [item('milk', 'milk'), item('chicken breast', 'chicken breast'), item('greek yogurt', 'greek yogurt')], USUALS);
  assert.equal(url, 'https://www.walmart.com/sc/cart/addToCart?items=10804537,27935840|2,26559565|3');
  assert.equal(count, 3);
  assert.deepEqual(skipped, []);
});

test('unmapped items stay out of the link and are named; ticked ones are left out quietly', () => {
  const { url, skipped } = g.cartLink([
    item('milk', 'milk'),
    item('kale', 'curly kale'),
    item('greek yogurt', 'greek yogurt', { have: true }),
  ], USUALS);
  assert.equal(url, 'https://www.walmart.com/sc/cart/addToCart?items=10804537');
  assert.deepEqual(skipped, ['curly kale']);
});

test('a mapping without a numeric id never reaches the link', () => {
  const { url, skipped } = g.cartLink([item('milk', 'milk')],
    [{ ...USUALS[0], walmart_item_id: '10804537abc' }]);
  assert.equal(url, null);
  assert.deepEqual(skipped, ['milk']);
});

test('two ingredients on one product are one entry with their quantities added', () => {
  const usuals = [USUALS[1], { id: 'u4', ingredient_key: 'chicken', walmart_item_id: '27935840', default_qty: 1, updated_at: '1' }];
  const { url } = g.cartLink([item('chicken breast', 'chicken breast'), item('chicken', 'chicken')], usuals);
  assert.equal(url, 'https://www.walmart.com/sc/cart/addToCart?items=27935840|3');
});

test('the newest mapping wins when both of you made one, and a forgotten one does not count', () => {
  const usuals = [
    { id: 'a', ingredient_key: 'milk', walmart_item_id: '111111', updated_at: '2026-11-01' },
    { id: 'b', ingredient_key: 'milk', walmart_item_id: '222222', updated_at: '2026-11-03' },
    { id: 'c', ingredient_key: 'milk', walmart_item_id: '333333', updated_at: '2026-11-04', deleted_at: 'x' },
  ];
  assert.equal(g.usualFor('milk', usuals).id, 'b');
});

// ---- amounts ------------------------------------------------------------------

const RECIPES = new Map([
  [1, { id: 1, title: 'Peanut Chicken', servings_count: 4 }],
  [2, { id: 2, title: 'Chicken Tacos', servings: '15-20' }],
  [3, { id: 3, title: 'Mystery Stew' }],
]);

test('what a recipe makes: servings_count first, else the first number in the servings text', () => {
  assert.equal(g.recipeYield(RECIPES.get(1)), 4);
  assert.equal(g.recipeYield(RECIPES.get(2)), 15);
  assert.equal(g.recipeYield(RECIPES.get(3)), null);
  assert.equal(g.scaleFor(2, RECIPES.get(1)), 0.5);
  assert.equal(g.scaleFor(2, RECIPES.get(3)), 1, 'no yield: cook it whole');
});

test('ingredients are scaled per meal and added up within one kind of measure', () => {
  const ingredients = {
    1: [
      { key: 'chicken breast', name: 'chicken breast', qty: 1, unit: 'lb', staple: false },
      { key: 'kale', name: 'curly kale', qty: 6, unit: 'cup', staple: false },
      { key: 'salt', name: 'salt', qty: 0.5, unit: 'tsp', staple: true },
    ],
    3: [
      { key: 'chicken breast', name: 'chicken breast', qty: 8, unit: 'oz', staple: false },
      { key: 'kale', name: 'kale', qty: 2, unit: 'tbsp', staple: false },
      { key: 'chicken breast', name: 'chicken breast', qty: 2, unit: null, staple: false },
    ],
  };
  // Peanut Chicken twice at 2 servings each (half the recipe each time), Mystery Stew once, whole.
  const meals = [{ recipe_id: 1, servings: 2 }, { recipe_id: 1, servings: 2 }, { recipe_id: 3, servings: 2 }];
  const lines = g.combine(meals, ingredients, RECIPES);
  const find = (key, unit) => lines.find((l) => l.key === key && l.unit === unit);

  // 1 lb × ½ × 2 = 1 lb, + 8 oz = 1.5 lb, shown in the unit it first came in.
  assert.equal(find('chicken breast', 'lb').qty, 1.5);
  // A count of breasts is not a weight: its own line.
  assert.equal(find('chicken breast', null).qty, 2);
  // 6 cup × ½ × 2 = 6 cup, + 2 tbsp = 6.125 cup, rounded up to the quarter.
  assert.equal(find('kale', 'cup').qty, 6.25);
  assert.deepEqual(find('kale', 'cup').recipes, ['Peanut Chicken', 'Mystery Stew']);
  assert.equal(find('salt', 'tsp').staple, true);
});

test('an amount nobody wrote down stays unknown, not zero', () => {
  const lines = g.combine([{ recipe_id: 3, servings: 1 }],
    { 3: [{ key: 'pepper', name: 'pepper', qty: null, unit: null, staple: true }] }, RECIPES);
  assert.equal(lines[0].qty, null);
  assert.equal(g.amountLabel(lines[0].qty, lines[0].unit), '');
});

test('amounts read the way a recipe writes them, and round up', () => {
  assert.equal(g.amountLabel(1.5, 'cup'), '1½ cup');
  assert.equal(g.amountLabel(0.25, 'tsp'), '¼ tsp');
  assert.equal(g.amountLabel(3, 'each'), '3');
  assert.equal(g.amountLabel(2, null), '2');
  assert.equal(g.amountLabel(200, 'g'), '200 g');
  assert.equal(g.roundUp(0.3), 0.5);
  assert.equal(g.roundUp(0.25), 0.25);
  assert.equal(g.roundUp(10.2), 11);
});

test('the week starts on Monday', () => {
  assert.equal(g.weekOf(new Date(2026, 10, 5)), '2026-11-02');    // a Thursday
  assert.equal(g.weekOf(new Date(2026, 10, 2)), '2026-11-02');    // the Monday itself
  assert.equal(g.weekOf(new Date(2026, 10, 8)), '2026-11-02');    // the Sunday after
});

test('the plan on screen is the latest accepted, ignoring discarded ones', () => {
  const plans = [
    { id: 'a', accepted_at: '2026-11-01T00:00:00Z' },
    { id: 'b', accepted_at: '2026-11-04T00:00:00Z' },
    { id: 'c', accepted_at: '2026-11-05T00:00:00Z', deleted_at: 'x' },
  ];
  assert.equal(g.currentPlan(plans).id, 'b');
  assert.equal(g.currentPlan([]), null);
});

// ---- portions -----------------------------------------------------------------

test('portions are every dinner and lunch, for everyone eating', () => {
  assert.equal(g.portionCount({ dinners: 5, lunches: 0, people: 2 }), 10);
  assert.equal(g.portionCount({ dinners: 5, lunches: 3, people: 2 }), 16);
  assert.equal(g.portionCount({ dinners: 4, lunches: 0, people: 1 }), 4);
});

test('portions split as evenly as they go, the odd one to the first batch', () => {
  assert.deepEqual(g.splitPortions(10, 2), [5, 5]);
  assert.deepEqual(g.splitPortions(11, 2), [6, 5]);
  assert.deepEqual(g.splitPortions(7, 1), [7]);
  assert.deepEqual(g.splitPortions(7, 0), []);
});

const BRISKET = { id: 5, title: 'Texas Style Smoked Beef Brisket', servings_count: '18', calories: '955', protein_g: '56', carbs_g: '1', fat_g: '79', fiber_g: null };

test('a batch carries its share, what the recipe makes, and its macros as they stand', () => {
  const [a, b] = g.batchesFor([{ recipe_id: 1, reason: 'Yours.' }, { recipe_id: 5 }], 11,
    new Map([...RECIPES, [5, BRISKET]]));
  assert.deepEqual([a.title, a.portions, a.makes, a.reason], ['Peanut Chicken', 6, 4, 'Yours.']);
  assert.equal(a.calories, null, 'unknown stays unknown');
  assert.deepEqual([b.portions, b.makes, b.calories, b.protein_g, b.fiber_g], [5, 18, 955, 56, null]);
});

test('the scale line says how much of the recipe to cook', () => {
  assert.equal(g.scaleLine({ portions: 5, makes: 4 }), 'Makes 4 → cook ×1¼');
  assert.equal(g.scaleLine({ portions: 4, makes: 4 }), 'Makes 4 → cook ×1');
  assert.equal(g.scaleLine({ portions: 5, makes: 18 }), 'Makes 18 → cook ×0.28');
  assert.equal(g.scaleLine({ portions: 5, makes: null }), 'Servings not listed · cook enough for 5');
});

const ME = 'cgividen20@gmail.com';
const AANA = 'aanabraithwaite@gmail.com';

test('accepting saves the batches and their list locally, staples already ticked', async () => {
  const batches = g.batchesFor([{ recipe_id: 1 }], 4, RECIPES);
  const plan = await g.acceptPlan({
    batches,
    lines: [
      { key: 'kale', label: 'curly kale', qty: 3, unit: 'cup', staple: false, recipes: ['Peanut Chicken'] },
      { key: 'salt', label: 'salt', qty: 0.25, unit: 'tsp', staple: true, recipes: ['Peanut Chicken'] },
    ],
    email: ME,
    now: new Date(2026, 10, 5, 12),
  });
  assert.equal(plan.week_of, '2026-11-02');
  assert.equal(plan.meals[0].portions, 4);
  assert.equal(plan.meals[0].title, 'Peanut Chicken');

  const items = (await local.all('shopping_items')).filter((i) => i.plan_id === plan.id);
  assert.equal(items.length, 2);
  assert.equal(items.find((i) => i.ingredient_key === 'salt').have, true);
  assert.equal(items.find((i) => i.ingredient_key === 'kale').have, false);
  const queued = (await local.outbox()).map((e) => e.table);
  assert.ok(queued.includes('meal_plans') && queued.includes('shopping_items'), 'queued for sync');
});

// ---- prepped recipes as Meals ----------------------------------------------------

const food = await import('../docs/js/food.js');

async function prepPlan(recipes, when = new Date(2025, 11, 6, 18)) {
  return g.acceptPlan({ batches: g.batchesFor(recipes.map((id) => ({ recipe_id: id })), 10,
    new Map([...RECIPES, [5, BRISKET], [6, CHILI]])), lines: [], email: ME, now: when });
}

const CHILI = { id: 6, title: 'Turkey Chili', servings_count: 6, calories: 420, protein_g: 38, carbs_g: 30, fat_g: 14, fiber_g: 9, sodium_mg: 700 };
const combosOf = async (email) => (await local.all('meal_combos')).filter((c) => c.owner_email === email);

test('a prepped recipe becomes a Meal: one portion at its macros, named by the prep date', async () => {
  const plan = await prepPlan([6]);
  const [meal] = await g.prepMeals(plan, await local.allRaw('meal_combos'), ME, 'en-US');
  assert.equal(meal.name, 'Turkey Chili · Dec 6');
  assert.equal(meal.owner_email, ME);
  assert.equal(meal.items.length, 1);
  const [item] = meal.items;
  assert.deepEqual([item.food_id, item.recipe_id, item.quantity, item.unit], [null, 6, 1, 'serving']);
  assert.deepEqual([item.calories, item.protein_g, item.carbs_g, item.fat_g, item.fiber_g, item.sodium_mg],
    [420, 38, 30, 14, 9, 700]);
  assert.ok((await local.outbox()).some((e) => e.table === 'meal_combos' && e.row.id === meal.id), 'queued for sync');

  // Logged from search, it is a portion of the recipe at those macros.
  const [entry] = await food.logCombo({ combo: meal, foodsById: new Map(), ownerEmail: ME, date: new Date() });
  assert.deepEqual([entry.calories, entry.protein_g, entry.quantity, entry.recipe_id], [420, 38, 1, 6]);
  assert.match(entry.description, /Turkey Chili/);
});

test('a recipe with no nutrition makes no Meal, since it would log nothing', async () => {
  const plan = await prepPlan([1]);
  assert.deepEqual(await g.prepMeals(plan, await local.allRaw('meal_combos'), ME, 'en-US'), []);
});

test('the same prep twice, or on two phones, is one Meal, and a deleted one stays deleted', async () => {
  const plan = await prepPlan([5], new Date(2025, 11, 13, 18));
  const [first] = await g.prepMeals(plan, await local.allRaw('meal_combos'), AANA, 'en-US');
  // The other phone, before the first one's Meal has synced to it, makes the same row.
  const [again] = await g.prepMeals(plan, [], AANA, 'en-US');
  assert.equal(again.id, first.id);
  assert.equal((await combosOf(AANA)).filter((c) => c.items[0]?.recipe_id === 5).length, 1);

  await food.deleteCombo(first.id);
  assert.deepEqual(await g.prepMeals(plan, await local.allRaw('meal_combos'), AANA, 'en-US'), []);
});

test('each of you gets your own copy of the shared prep', async () => {
  const plan = await prepPlan([6], new Date(2025, 11, 20, 18));
  const mine = await g.prepMeals(plan, [], ME, 'en-US');
  const hers = await g.prepMeals(plan, [], AANA, 'en-US');
  assert.equal(mine[0].owner_email, ME);
  assert.equal(hers[0].owner_email, AANA);
  assert.notEqual(mine[0].id, hers[0].id);
});

test('prepping it again reuses the Meal while the macros match, and adds a dated one when they change', async () => {
  const email = 'third@example.com';
  const first = await prepPlan([6], new Date(2025, 11, 6, 18));
  const [dec] = await g.prepMeals(first, await local.allRaw('meal_combos'), email, 'en-US');

  const same = await prepPlan([6], new Date(2026, 0, 3, 18));
  assert.deepEqual(await g.prepMeals(same, await local.allRaw('meal_combos'), email, 'en-US'), [], 'nothing changed');

  // Versions are ordered by when they were saved, a month apart in life; a few ms here.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const changed = await g.acceptPlan({ batches: g.batchesFor([{ recipe_id: 6 }], 10,
    new Map([[6, { ...CHILI, calories: 450 }]])), lines: [], email: ME, now: new Date(2026, 0, 10, 18) });
  const [jan] = await g.prepMeals(changed, await local.allRaw('meal_combos'), email, 'en-US');
  assert.equal(jan.name, 'Turkey Chili · Jan 10');
  assert.equal(jan.items[0].calories, 450);

  const old = (await combosOf(email)).find((c) => c.id === dec.id);
  assert.equal(old.items[0].calories, 420, 'the earlier version is left as it was');
  assert.equal(old.deleted_at ?? null, null);

  // Search shows them together, newest first.
  const found = food.searchCombos(food.ownedCombos(await local.allRaw('meal_combos'), email), 'chili');
  assert.deepEqual(found.map((c) => c.name), ['Turkey Chili · Jan 10', 'Turkey Chili · Dec 6']);
});

test('ticking an item off keeps its owner when the other of you does it', async () => {
  const row = await local.save('shopping_items', { plan_id: 'p', ingredient_key: 'milk', label: 'milk', have: false }, ME);
  const ticked = await g.setHave(row, true);
  assert.equal(ticked.owner_email, ME);
  assert.equal(ticked.have, true);
});

test('a usual is saved from a pasted link, and a bad link or quantity says why', async () => {
  const saved = await g.saveUsual({ key: 'milk', link: 'https://www.walmart.com/ip/Milk/10804537?x=1', label: 'GV milk', qty: 2 }, ME);
  assert.equal(saved.walmart_item_id, '10804537');
  assert.equal(saved.default_qty, 2);

  await assert.rejects(g.saveUsual({ key: 'milk', link: 'https://www.walmart.com/search?q=milk', qty: 1 }, ME),
    /isn't a Walmart product link/);
  await assert.rejects(g.saveUsual({ key: 'milk', link: '10804537', qty: 0 }, ME), /1 to 99/);
});

test('replacing a usual keeps its id and owner — switching brands is an edit, not a second mapping', async () => {
  const first = await g.saveUsual({ key: 'yogurt', link: '26559565', qty: 1 }, AANA);
  const changed = await g.saveUsual({ id: first.id, key: 'yogurt', link: 'walmart.com/ip/Other-Yogurt/99999999', qty: 1 }, ME, first);
  assert.equal(changed.id, first.id);
  assert.equal(changed.owner_email, AANA);
  assert.equal(changed.walmart_item_id, '99999999');

  await g.removeUsual(first.id);
  assert.equal((await local.all('walmart_items')).some((u) => u.id === first.id), false, 'soft deleted');
});

// ---- the Plan tab ---------------------------------------------------------------

/** Answer plan-week the way the function does, and record what was asked. */
function withPlanWeek(answers, fn) {
  return async () => {
    const real = supabase.functions.invoke;
    const calls = [];
    supabase.functions.invoke = async (name, { body }) => {
      calls.push({ name, body });
      return { data: answers[body.mode], error: null };
    };
    try { await fn(calls); } finally { supabase.functions.invoke = real; }
  };
}

function planPage(members = [{ email: ME, sharing: true }, { email: AANA, sharing: true, display_name: 'Aana' }]) {
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('auth').members = members;
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [...RECIPES.values(), { ...BRISKET, id: 5, created_by: ME }];
  return page;
}

test('the tab starts at five dinners for the two of you, two recipes', () => {
  const page = planPage();
  page.loadRecipes = async () => {};
  page.suggest = async () => {};
  page.init();
  assert.equal(page.portions, 10);
  assert.equal(page.count, 2);
  assert.equal(page.portionsBreakdown, '5 dinners × 2');
  page.stepLunches(3);
  assert.equal(page.portions, 16);
  assert.equal(page.portionsBreakdown, '5 dinners × 2\n3 lunches × 2');

  const alone = planPage([{ email: ME, sharing: true }]);
  alone.loadRecipes = async () => {};
  alone.suggest = async () => {};
  alone.init();
  assert.equal(alone.portions, 5, 'on your own, one each');
});

test('suggestions fill the batches, a swap replaces one, and only the list saves anything', withPlanWeek({
  plan: { picks: [{ recipe_id: 1, reason: 'Yours.' }, { recipe_id: 2, reason: 'Quick.' }] },
  ingredients: { recipes: {
    1: [{ key: 'chicken breast', name: 'chicken breast', qty: 1, unit: 'lb', staple: false }],
    3: [{ key: 'carrot', name: 'carrot', qty: 3, unit: null, staple: false }],
  } },
}, async (calls) => {
  const page = planPage();
  page.people = 2;
  const plansBefore = (await local.all('meal_plans')).length;

  await page.suggest();
  assert.deepEqual(calls[0], { name: 'plan-week', body: { mode: 'plan', batches: 2, portions: 10, exclude: [] } });
  assert.deepEqual(page.batches.map((b) => [b.recipe_id, b.portions]), [[1, 5], [2, 5]]);
  assert.equal((await local.all('meal_plans')).length, plansBefore, 'suggesting saves nothing');

  page.openSwap(1);
  assert.ok(!page.swapRows.some((r) => r.id === 1 || r.id === 2), 'what is already cooking is not offered');
  page.chooseSwap(3);
  assert.equal(page.swapIndex, null);
  assert.deepEqual(page.batches.map((b) => b.recipe_id), [1, 3]);

  await page.makeList();
  assert.deepEqual(calls[1].body, { mode: 'ingredients', recipe_ids: [1, 3] });
  assert.equal(page.mode, 'list');
  assert.deepEqual(page.plan.meals.map((b) => [b.title, b.portions]), [['Peanut Chicken', 5], ['Mystery Stew', 5]]);
  // 1 lb for a recipe that makes 4, cooked for 5: 1¼ lb. Mystery Stew doesn't say, so whole.
  assert.deepEqual(page.items.map((i) => [i.label, i.qty, i.unit]), [['carrot', 3, null], ['chicken breast', 1.25, 'lb']]);
}));

test('one recipe drops the second; going back to two asks for one more, leaving out the first', withPlanWeek({
  plan: { picks: [{ recipe_id: 2, reason: '' }] },
}, async (calls) => {
  const page = planPage();
  page.picks = [{ recipe_id: 1, reason: '' }, { recipe_id: 3, reason: '' }];
  page.setCount(1);
  assert.deepEqual(page.batches.map((b) => [b.recipe_id, b.portions]), [[1, page.portions]]);
  assert.equal(calls.length, 0);

  await page.setCount(2);
  assert.deepEqual(calls[0].body, { mode: 'plan', batches: 1, portions: page.portions, exclude: [1] });
  assert.deepEqual(page.picks.map((p) => p.recipe_id), [1, 2]);
}));

test('"let Plates suggest one" replaces just that batch, excluding what is chosen', withPlanWeek({
  plan: { picks: [{ recipe_id: 5, reason: 'High protein.' }] },
}, async (calls) => {
  const page = planPage();
  page.picks = [{ recipe_id: 1, reason: '' }, { recipe_id: 2, reason: '' }];
  page.openSwap(0);
  await page.suggestSwap();
  assert.deepEqual(calls[0].body.exclude, [1, 2]);
  assert.equal(calls[0].body.batches, 1);
  assert.deepEqual(page.picks.map((p) => p.recipe_id), [5, 2]);
  // 56 g protein of 955 kcal is 24% from protein: not the 40% that High protein means.
  assert.equal(page.isHighProtein(page.batches[0]), false);
  assert.equal(page.isHighProtein({ calories: 245, protein_g: 40, carbs_g: 10, fat_g: 5 }), true);
  assert.equal(page.isHighProtein({ calories: null, protein_g: null }), false, 'no nutrition, no tag');
  assert.equal(page.isMine(page.batches[0]), true);
}));

test('a failed suggestion says why and saves nothing', withPlanWeek({ plan: { error: 'The reader is slow right now — try again in a moment.' } },
  async () => {
    const page = planPage();
    await page.suggest();
    assert.deepEqual(page.picks, []);
    assert.match(page.error, /slow right now/);
    assert.equal(page.busy, '');
  }));

test('planning next Sunday keeps this week\'s list on hand until the new one is made', async () => {
  const page = planPage();
  page.suggest = async () => {};
  await Alpine.store('data').refreshCore();
  assert.equal(page.mode, 'list');
  page.planNext();
  assert.equal(page.mode, 'prep');
  page.cancelPlanning();
  assert.equal(page.mode, 'list');
});

test('making the list saves the recipes as Meals for whoever made it', withPlanWeek({
  ingredients: { recipes: {} },
}, async () => {
  const page = planPage();
  // Macros no earlier test used, so this is a new Meal rather than a reused one.
  page.recipeList = [...page.recipeList, { ...CHILI, calories: 515 }];
  page.picks = [{ recipe_id: 6 }];
  page.count = 1;
  await page.makeList();
  assert.equal(page.error, '');
  assert.equal(page.mode, 'list');
  const meals = (await combosOf(ME)).filter((c) => c.items[0]?.recipe_id === 6 && c.items[0].calories === 515);
  assert.ok(meals.some((c) => c.name === `Turkey Chili · ${new Date(page.plan.accepted_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`),
    'in my Meals, named by today');
}));

test('the other phone makes its own copy when the plan syncs to it, and a deleted one stays deleted', async () => {
  // Macros no earlier test used, so an older Chili Meal can't stand in for this one.
  const plan = await g.acceptPlan({ batches: g.batchesFor([{ recipe_id: 6 }], 10,
    new Map([[6, { ...CHILI, calories: 611 }]])), lines: [], email: ME, now: new Date() });
  Alpine.store('auth').session = { user: { email: AANA } };
  const hersNow = async () => (await combosOf(AANA)).filter((c) => c.items[0]?.recipe_id === 6 && c.items[0].calories === 611);
  try {
    await Alpine.store('data').refreshCore();
    assert.equal((await hersNow()).length, 0, 'not made until a sync brings the plan in');
    await Alpine.store('data').refresh();
    const hers = await hersNow();
    assert.equal(hers.length, 1);
    assert.equal(plan.owner_email, ME, 'the plan was mine');

    await food.deleteCombo(hers[0].id);
    await Alpine.store('data').refresh();
    assert.equal((await hersNow()).length, 0, 'stays deleted');
  } finally {
    Alpine.store('auth').session = { user: { email: ME } };
    await local.remove('meal_plans', plan.id);
  }
});

test('the list puts what to buy first, tags each row with its product, and the cart follows', async () => {
  const page = planPage();
  const plan = await g.acceptPlan({
    batches: g.batchesFor([{ recipe_id: 1 }], 4, RECIPES),
    lines: [
      { key: 'milk', label: 'milk', qty: 1, unit: 'cup', staple: false, recipes: [] },
      { key: 'zz-unmapped', label: 'curly kale', qty: 6, unit: 'cup', staple: false, recipes: [] },
      { key: 'salt', label: 'salt', qty: null, unit: null, staple: true, recipes: [] },
    ],
    email: ME,
    now: new Date(Date.now() + 240_000),   // newest, so it is the plan on screen
  });
  await g.saveUsual({ key: 'milk', link: '10804537', label: 'GV milk', qty: 2 }, ME);
  await Alpine.store('data').refreshCore();

  assert.equal(page.plan.id, plan.id);
  assert.deepEqual(page.items.map((i) => i.label), ['curly kale', 'milk', 'salt']);
  assert.deepEqual(page.items.map((i) => page.productTag(i)), ['No product', 'Walmart ×2', 'Have']);
  assert.equal(page.toBuyCount, 2);
  assert.equal(page.haveCount, 1);
  assert.equal(page.cart.url, 'https://www.walmart.com/sc/cart/addToCart?items=10804537|2');
  assert.deepEqual(page.cart.skipped, ['curly kale']);
});

test('the mapping sheet opens on what is there and saves a pasted link', async () => {
  const page = planPage();
  page.openUsual({ ingredient_key: 'oats', label: 'rolled oats' });
  assert.deepEqual({ ...page.usual, existing: null }, { key: 'oats', label: 'rolled oats', link: '', qty: 1, existing: null });

  page.usual.link = 'not a link';
  await page.saveUsual();
  assert.match(page.usualError, /isn't a Walmart product link/);
  assert.ok(page.usual, 'stays open to fix');

  page.usual.link = 'https://www.walmart.com/ip/Oats/10315394';
  await page.saveUsual();
  assert.equal(page.usual, null);
  assert.equal(g.usualFor('oats', page.usuals).walmart_item_id, '10315394');
});

// ---- markup and wiring ---------------------------------------------------------

const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = await read('../docs/index.html');

test('Plan is a tab, mounted only while open, and swipeable', async () => {
  assert.match(html, /<button[^>]*\$store\.ui\.go\('plan'\)">\s*<svg class="icon"[\s\S]*?<\/svg>\s*<span>Plan<\/span>\s*<\/button>/);
  assert.match(html, /<template x-if="\$store\.ui\.view === 'plan'">\s*<main class="app-main" x-data="planPage" x-effect="takeShared\(\)">/);
  assert.match(await read('../docs/js/app.js'), /const TABS = \['today', 'plan', 'train', 'stats'\]/);
});

test('the cart button is a plain link to the built URL, opened outside the app', () => {
  assert.match(html, /<a class="btn btn-primary btn-block" x-show="cart\.url" :href="cart\.url" target="_blank"/);
  assert.match(html, /x-text="`Not in the cart, no product yet: \$\{cart\.skipped\.join\(', '\)\}/);
});

test('two screens chosen by mode; no countdown, and the list says the recipes are in Meals', () => {
  for (const mode of ['prep', 'list']) assert.match(html, new RegExp(`<template x-if="mode === '${mode}'">`));
  assert.doesNotMatch(html, /mode === 'week'|logPortion|portions left/);
  assert.match(html, /Each recipe is in your Meals as one portion\. Search for it on Today to log it\./);
  assert.match(html, /<button class="btn btn-block" @click="planNext\(\)">Plan next Sunday<\/button>/);
  assert.match(html, /@click="setCount\(1\)">1 recipe<\/button>/);
});

test('the three tables are stored locally, synced, and the module is precached', async () => {
  const sync = await read('../docs/js/sync.js');
  for (const t of ['meal_plans', 'shopping_items', 'walmart_items']) {
    assert.ok(local.TABLES.includes(t), t);
    assert.match(sync, new RegExp(`'${t}',`));
  }
  assert.match(await read('../docs/sw.js'), /'\/js\/grocery\.js',/);
});

test('the tables are shared with the household through can_read, never world-readable', async () => {
  const sql = await read('../supabase/schema.sql');
  const start = sql.indexOf('-- ---- meal plan, shopping list, Walmart usuals');
  // Its own section only: later sections (the message bucket) need a delete policy.
  const block = sql.slice(start, sql.indexOf('\n-- ---- ', start + 1));
  assert.match(block, /array\['meal_plans', 'shopping_items', 'walmart_items'\]/);
  assert.match(block, /for select using \(plates\.can_read\(owner_email\)\)/);
  // Insert matches update: sync's upserts are held to the insert policy even
  // when they land as an update, and owner-only stopped Aana ticking Carter's list.
  assert.match(block, /for insert with check \(plates\.can_read\(owner_email\)\)/);
  assert.match(block, /for update using \(plates\.can_read\(owner_email\)\) with check \(plates\.can_read\(owner_email\)\)/);
  assert.match(block, /revoke all on plates\.%I from anon, authenticated/);
  assert.doesNotMatch(block, /using \(true\)|allowed_emails|for delete/);
  assert.match(block, /walmart_item_id text not null check \(walmart_item_id ~ '\^\[0-9\]\+\$'\)/);
});

// ---- shared from Walmart ------------------------------------------------------------
//
// Android only: the manifest's share_target puts Plates in the share menu, and
// the share opens the app with share_title / share_text / share_url. Which of
// them carries the link differs between the Walmart app and the browser, so
// each shape is covered.

const share = (fields) => new URLSearchParams(fields);

test('a shared product page gives its item number and name, whichever field the link is in', () => {
  assert.deepEqual(g.sharedProduct(share({ share_url: 'https://www.walmart.com/ip/Great-Value-Black-Beans-15-oz/10315396?athbdg=L1600', share_title: 'Great Value Black Beans, 15 oz' })),
    { itemId: '10315396', name: 'Great Value Black Beans, 15 oz' });
  assert.deepEqual(g.sharedProduct(share({ share_text: 'Great Value Milk 1% Low-fat, Half Gallon https://www.walmart.com/ip/10450115' })),
    { itemId: '10450115', name: 'Great Value Milk 1% Low-fat, Half Gallon' });
  assert.equal(g.sharedProduct(share({ share_title: 'x'.repeat(200), share_url: 'https://walmart.com/ip/12345678' })).name.length, 80);
});

test('nothing shared is no share; a page that is not a product is a share with no item', () => {
  assert.equal(g.sharedProduct(share({})), null);
  assert.equal(g.sharedProduct(share({ share_url: 'https://www.walmart.com/search?q=beans', share_title: 'beans' })).itemId, null);
  assert.equal(g.sharedProduct(share({ share_text: 'https://example.com/ip/12345678' })).itemId, null);
});

test('the likeliest ingredient comes first: every word in the name, the most words, plurals forgiven', () => {
  const items = [
    { ingredient_key: 'bean', label: 'bean' },
    { ingredient_key: 'black bean', label: 'black bean' },
    { ingredient_key: 'onion', label: 'onion' },
  ];
  const usuals = [{ ingredient_key: 'milk', walmart_item_id: '1', updated_at: '2026-11-01' }];
  const choices = g.ingredientChoices('Great Value Black Beans, 15 oz Can', items, usuals);
  assert.deepEqual(choices.map((c) => [c.key, c.score]), [['black bean', 2], ['bean', 1], ['onion', 0], ['milk', 0]]);
  assert.deepEqual(choices.slice(0, 2).map((c) => c.key), ['black bean', 'bean']);
  assert.equal(choices.find((c) => c.key === 'milk').onList, false, 'mapped before, not on this list');
  assert.equal(choices.find((c) => c.key === 'milk').mapped, true);
});

test('on a tie, an unmapped line on this week\'s list wins over one that already has a product', () => {
  const tied = g.ingredientChoices('Great Value Whole Milk', [{ ingredient_key: 'a', label: 'whole milk' }, { ingredient_key: 'b', label: 'milk whole' }],
    [{ ingredient_key: 'a', walmart_item_id: '1', updated_at: '2026-11-01' }]);
  assert.deepEqual(tied.map((c) => c.key), ['b', 'a']);
});

test('opening from the share menu goes to Plan with the product; an ordinary open does nothing', () => {
  const ui = Alpine.store('ui');
  ui.go('today');
  assert.equal(ui.openShare(''), false);
  assert.equal(ui.view, 'today');
  assert.equal(ui.openShare('?share_url=https%3A%2F%2Fwww.walmart.com%2Fip%2F10315396&share_title=Black%20Beans'), true);
  assert.equal(ui.view, 'plan');
  assert.deepEqual({ ...ui.shared }, { itemId: '10315396', name: 'Black Beans' });
  ui.shared = null;
});

test('a shared product opens the sheet on the best guess, and one tap saves it as that ingredient\'s product', async () => {
  const page = planPage();
  const plan = await g.acceptPlan({ batches: g.batchesFor([{ recipe_id: 1 }], 4, RECIPES),
    lines: [{ key: 'black bean', label: 'black bean', qty: 1, unit: 'can', staple: false, recipes: [] }],
    email: ME, now: new Date(Date.now() + 60 * 60_000) });
  await Alpine.store('data').refreshCore();
  try {
    Alpine.store('ui').openShare('?share_url=https%3A%2F%2Fwww.walmart.com%2Fip%2Fx%2F10315396&share_title=Great%20Value%20Black%20Beans%2C%2015%20oz');
    page.takeShared();
    assert.equal(Alpine.store('ui').shared, null, 'taken once');
    assert.equal(page.sharing.key, 'black bean');
    assert.equal(page.sharingKey, 'black bean');

    await page.saveShared();
    assert.equal(page.sharing, null);
    assert.equal(page.sharingError, '');
    const usual = g.usualFor('black bean', await local.all('walmart_items'));
    assert.deepEqual([usual.walmart_item_id, usual.label, usual.default_qty, usual.owner_email],
      ['10315396', 'Great Value Black Beans, 15 oz', 1, ME]);
    assert.equal(page.cart.url, `${g.WALMART_CART_URL}?items=10315396`, 'and it is in the cart link');
    assert.match(Alpine.store('ui').toast, /Saved for black bean/);

    // Sharing another can for it replaces the product, keeping the row and its quantity.
    await g.saveUsual({ id: usual.id, key: 'black bean', link: '10315396', label: usual.label, qty: 3 }, ME, usual);
    await Alpine.store('data').refreshCore();
    Alpine.store('ui').openShare('?share_text=Bush%27s%20Black%20Beans%20https%3A%2F%2Fwww.walmart.com%2Fip%2F55555555');
    page.takeShared();
    await page.saveShared();
    const replaced = g.usualFor('black bean', await local.all('walmart_items'));
    assert.deepEqual([replaced.id, replaced.walmart_item_id, replaced.default_qty], [usual.id, '55555555', 3]);
  } finally {
    await local.remove('meal_plans', plan.id);
  }
});

test('a typed ingredient wins over the ticked one; nothing picked says so; a non-product page never opens the sheet', async () => {
  const page = planPage();
  Alpine.store('ui').openShare('?share_url=https%3A%2F%2Fwww.walmart.com%2Fip%2F77777777&share_title=Chobani%20Plain');
  page.takeShared();
  assert.equal(page.sharing.key, '', 'nothing fits, so nothing is guessed');
  await page.saveShared();
  assert.match(page.sharingError, /Pick the ingredient/);
  assert.equal(g.usualFor('', await local.all('walmart_items')), null);

  page.sharing.key = 'black bean';   // ticked, then typed over
  page.sharing.custom = '  Greek Yogurt ';
  assert.equal(page.sharingKey, 'greek yogurt');
  await page.saveShared();
  assert.equal(g.usualFor('greek yogurt', await local.all('walmart_items')).walmart_item_id, '77777777');

  Alpine.store('ui').openShare('?share_url=https%3A%2F%2Fwww.walmart.com%2Fsearch%3Fq%3Dyogurt');
  page.takeShared();
  assert.equal(page.sharing, null);
  assert.match(Alpine.store('ui').toast, /isn't a Walmart product/);
});

test('Plates is in Android\'s share menu, and a share is picked up on open and on the Plan tab', async () => {
  const manifest = JSON.parse(await read('../docs/manifest.webmanifest'));
  assert.deepEqual(manifest.share_target, {
    action: '/', method: 'GET', params: { title: 'share_title', text: 'share_text', url: 'share_url' },
  });
  const app = await read('../docs/js/app.js');
  assert.match(app, /if \(this\.isMember && Alpine\.store\('ui'\)\.openShare\(globalThis\.location\?\.search\)\) \{\s*history\.replaceState\(null, '', location\.pathname \+ location\.hash\);/);
  assert.match(html, /<main class="app-main" x-data="planPage" x-effect="takeShared\(\)">/);
  assert.match(html, /<template x-if="sharing">/);
  assert.match(html, /@click="saveShared\(\)" :disabled="!sharingKey"/);
});
