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

// ---- matching and the cart -------------------------------------------------------

const product = (id, name, extra = {}) => ({ id: `p${id}`, walmart_item_id: String(id), name, updated_at: '2026-12-01', ...extra });
const PRODUCTS = [
  product(10804537, 'Great Value Milk 1% Low-fat, Half Gallon, 64 fl oz'),
  product(10315396, 'Great Value Black Beans, 15 oz Can'),
  product(27935840, 'Great Value Boneless Skinless Chicken Breasts, 3 lb'),
  product(30000001, 'Jif Creamy Peanut Butter, 16 oz'),
  product(30000002, 'Great Value Unsalted Butter, 16 oz'),
];
const item = (key, label, extra = {}) => ({ id: key, ingredient_key: key, label, have: false, qty: null, unit: null, ...extra });
const NONE = { products: [], usuals: [], measures: [] };

test('an ingredient fits a product when all its words are in the name, plurals forgiven', () => {
  assert.equal(g.fit('black bean', 'Great Value Black Beans, 15 oz Can'), 20);
  assert.equal(g.fit('bean', 'Great Value Black Beans, 15 oz Can') > 0, true);
  assert.equal(g.fit('pinto bean', 'Great Value Black Beans, 15 oz Can'), 0);
  assert.equal(g.fit('', 'anything'), 0);
});

test('plurals on the shelf match the singular key', () => {
  for (const [key, name] of [
    ['tomato', 'Roma Tomatoes, 2 lb'], ['potato', 'Russet Potatoes, 5 lb Bag'], ['strawberry', 'Fresh Strawberries, 1 lb'],
    ['peach', 'Sliced Peaches, 15 oz'], ['radish', 'Fresh Radishes, Each'], ['black bean', 'Black Beans, 15 oz'],
    ['green chile', 'Chopped Green Chiles, 4 oz'], ['molasses', 'Grandma\'s Molasses, 12 fl oz'],
  ]) assert.ok(g.fit(key, name) > 0, `${key} in ${name}`);
});

test('a brand or describing word in front may go, down to the last two words, and the fuller fit wins', () => {
  assert.ok(g.fit('no-salt-added black bean', 'Great Value Black Beans, 15 oz Can') > 0);
  assert.ok(g.fit('herdez salsa verde', 'Great Value Salsa Verde, 16 oz') > 0);
  assert.ok(g.fit('plain nonfat greek yogurt', 'Chobani Greek Yogurt, 32 oz') > 0);
  assert.ok(g.fit('kodiak cakes pancake mix', 'Great Value Pancake Mix, 32 oz') > 0);
  assert.ok(g.fit('herdez salsa verde', 'Herdez Salsa Verde, 16 oz') > g.fit('herdez salsa verde', 'Great Value Salsa Verde, 16 oz'));
  assert.equal(g.fit('peanut butter', 'Great Value Unsalted Butter, 16 oz'), 0, 'never down to one word');
  assert.equal(g.fit('red potato', 'Russet Potatoes, 5 lb'), 0);
});

test('how something was cut or kept is not needed for a match, but helps one', () => {
  assert.ok(g.fit('diced green chile', 'Old El Paso Chopped Green Chiles, 4.5 oz Can') > 0);
  assert.ok(g.fit('fire-roasted diced tomato', 'Great Value Diced Tomatoes, 14.5 oz') > 0);
  assert.ok(g.fit('diced tomato', 'Great Value Diced Tomatoes, 14.5 oz') > g.fit('diced tomato', 'Great Value Whole Peeled Tomatoes, 28 oz'),
    'the one that says diced wins');
  assert.equal(g.fit('diced green chile', 'Great Value Diced Tomatoes, 14.5 oz'), 0, 'what it is still has to match');
  assert.ok(g.fit('fresh', 'Fresh Express Salad') > 0, 'an ingredient that is only such words still matches on them');
});

test('a product that is really a longer ingredient fits less well: butter is not peanut butter', () => {
  assert.ok(g.fit('butter', 'Great Value Unsalted Butter, 16 oz') > g.fit('butter', 'Jif Creamy Peanut Butter, 16 oz'));
  assert.equal(g.bestProduct('butter', PRODUCTS).walmart_item_id, '30000002');
  assert.equal(g.bestProduct('peanut butter', PRODUCTS).walmart_item_id, '30000001');
});

test('the newest product wins a tie, and a removed one is never picked', () => {
  const products = [
    product(1, 'Store Milk, 1 gal', { updated_at: '2026-11-01' }),
    product(2, 'Other Milk, 1 gal', { updated_at: '2026-11-20' }),
    product(3, 'Gone Milk, 1 gal', { updated_at: '2026-11-30', deleted_at: 'x' }),
  ];
  assert.equal(g.bestProduct('milk', products).walmart_item_id, '2');
  assert.equal(g.bestProduct('kale', products), null);
});

test('a line gets its best product and a worked-out count', () => {
  const line = g.lineFor(item('black bean', 'black bean', { qty: 3, unit: 'cup' }), { ...NONE, products: PRODUCTS });
  assert.equal(line.product.walmart_item_id, '10315396');
  assert.equal(line.count, 2, '3 cups of beans is two 15 oz cans');
  assert.equal(line.chosen, false);
  assert.deepEqual(line.need, []);
});

test('a product picked by hand for an ingredient wins over the best fit, even one not in the catalog', () => {
  const usuals = [{ id: 'u', ingredient_key: 'milk', walmart_item_id: '30000002', label: 'x', updated_at: '1' }];
  const line = g.lineFor(item('milk', 'milk', { qty: 1, unit: 'cup' }), { ...NONE, products: PRODUCTS, usuals });
  assert.equal(line.product.walmart_item_id, '30000002');
  assert.equal(line.chosen, true);

  const unknown = g.lineFor(item('milk', 'milk'), { ...NONE, usuals: [{ ...usuals[0], walmart_item_id: '777777', label: 'Some Milk' }] });
  assert.deepEqual([unknown.product.walmart_item_id, unknown.product.name], ['777777', 'Some Milk']);
});

test('a count typed on the line wins, and asks nothing', () => {
  const line = g.lineFor(item('onion', 'onion', { qty: 1, unit: 'cup', buy_qty: 4 }),
    { ...NONE, products: [product(5, 'Yellow Onions, Each')] });
  assert.equal(line.count, 4);
  assert.deepEqual(line.need, []);
  assert.equal(g.countFor({ ...line.item, buy_qty: null }, 'Yellow Onions, Each', []), 2, 'a cup of onion is 160 g, an onion 150 g');
});

test('a line no weight can settle says what it needs, and buys one meanwhile', () => {
  const line = g.lineFor(item('quark', 'quark', { qty: 2, unit: 'cup' }), { ...NONE, products: [product(6, 'Quark Cheese, 16 oz')] });
  assert.equal(line.count, 1);
  assert.deepEqual(line.need, [{ key: 'quark', unit: 'cup' }]);
});

test('no product for a line is no product, not a guess', () => {
  const line = g.lineFor(item('kale', 'curly kale'), { ...NONE, products: PRODUCTS });
  assert.deepEqual([line.product, line.count], [null, null]);
});

test('the cart link is the confirmed format: bare id for one, id|qty for more, commas between', () => {
  const lines = [
    { item: item('milk', 'milk'), product: product(10804537, 'm'), count: 1 },
    { item: item('chicken breast', 'chicken breast'), product: product(27935840, 'c'), count: 2 },
    { item: item('greek yogurt', 'greek yogurt'), product: product(26559565, 'y'), count: 3 },
  ];
  const { url, count, skipped } = g.cartLink(lines);
  assert.equal(url, 'https://www.walmart.com/sc/cart/addToCart?items=10804537,27935840|2,26559565|3');
  assert.equal(count, 3);
  assert.deepEqual(skipped, []);
});

test('lines with no product stay out of the link and are named; ticked ones are left out quietly', () => {
  const { url, skipped } = g.cartLink([
    { item: item('milk', 'milk'), product: product(10804537, 'm'), count: 1 },
    { item: item('kale', 'curly kale'), product: null, count: null },
    { item: item('greek yogurt', 'greek yogurt', { have: true }), product: product(26559565, 'y'), count: 1 },
  ]);
  assert.equal(url, 'https://www.walmart.com/sc/cart/addToCart?items=10804537');
  assert.deepEqual(skipped, ['curly kale']);
});

test('a product without a numeric id never reaches the link', () => {
  const { url, skipped } = g.cartLink([{ item: item('milk', 'milk'), product: { walmart_item_id: '10804537abc' }, count: 1 }]);
  assert.equal(url, null);
  assert.deepEqual(skipped, ['milk']);
});

test('two lines on one product are one entry with their counts added', () => {
  const { url } = g.cartLink([
    { item: item('chicken breast', 'chicken breast'), product: product(27935840, 'c'), count: 2 },
    { item: item('chicken', 'chicken'), product: product(27935840, 'c'), count: 1 },
  ]);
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

test('the scale line says how much of the recipe to cook', () => {
  assert.equal(g.scaleLine({ portions: 5, makes: 4 }), 'Makes 4 → cook ×1¼');
  assert.equal(g.scaleLine({ portions: 4, makes: 4 }), 'Makes 4 → cook ×1');
  assert.equal(g.scaleLine({ portions: 5, makes: 18 }), 'Makes 18 → cook ×0.28');
  assert.equal(g.scaleLine({ portions: 5, makes: null }), 'Servings not listed · cook enough for 5');
});

const BRISKET = { id: 5, title: 'Texas Style Smoked Beef Brisket', servings_count: '18', calories: '955', protein_g: '56', carbs_g: '1', fat_g: '79', fiber_g: null };

test('a recipe on the plan carries its portions and what it makes', () => {
  assert.deepEqual(g.batchFor(RECIPES.get(1), 6), { recipe_id: 1, title: 'Peanut Chicken', portions: 6, makes: 4 });
  assert.deepEqual(g.batchFor(RECIPES.get(3), 2), { recipe_id: 3, title: 'Mystery Stew', portions: 2, makes: null });
});

const ME = 'cgividen20@gmail.com';
const AANA = 'aanabraithwaite@gmail.com';

// ---- ingredients the recipes app already read ----------------------------------

const ITEMS = [
  { qty: 3, unit: 'lb', size: null, name: 'chicken breast', staple: false },
  { qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' }, name: 'great northern bean', staple: false },
  null,                                                                   // a heading, "For the sauce:"
  { qty: 1, unit: 'jar', size: null, name: 'Salsa Verde', staple: false },
  { qty: 1, unit: 'tsp', size: null, name: 'salt', staple: true },
  { qty: null, unit: null, size: null, name: 'pepper', staple: true },
  { qty: 1, unit: null, size: null, name: '  ', staple: false },          // nothing to buy
];

test('a recipe\'s read lines become shopping entries; a container with its size becomes that much of it', () => {
  assert.deepEqual(g.itemsOf({ ingredient_items: ITEMS }), [
    { key: 'chicken breast', name: 'chicken breast', qty: 3, unit: 'lb', staple: false },
    { key: 'great northern bean', name: 'great northern bean', qty: 30, unit: 'oz', staple: false },
    { key: 'salsa verde', name: 'Salsa Verde', qty: 1, unit: 'jar', staple: false },
    { key: 'salt', name: 'salt', qty: 1, unit: 'tsp', staple: true },
    { key: 'pepper', name: 'pepper', qty: null, unit: null, staple: true },
  ]);
  assert.equal(g.itemsOf({ ingredient_items: null }), null, 'not read yet');
  assert.equal(g.itemsOf({}), null);
  assert.deepEqual(g.itemsOf({ ingredient_items: [] }), [], 'read, and nothing to buy');
});

test('Gemini reads only the recipes the recipes app has not', withPlanWeek({
  ingredients: { recipes: { 3: [{ key: 'stew meat', name: 'stew meat', qty: 2, unit: 'lb', staple: false }] } },
}, async (calls) => {
  const byId = new Map([[1, { id: 1, ingredient_items: ITEMS }], [3, { id: 3, ingredient_items: null }]]);
  const out = await g.ingredientsFor([1, 3], byId);
  assert.deepEqual(calls.map((c) => c.body), [{ mode: 'ingredients', recipe_ids: [3] }]);
  assert.equal(out[1].length, 5);
  assert.equal(out[3][0].key, 'stew meat');

  calls.length = 0;
  await g.ingredientsFor([1], byId);
  assert.equal(calls.length, 0, 'all read already: no call at all');
}));

test('accepting saves the batches and their list locally, staples already ticked', async () => {
  const batches = [g.batchFor(RECIPES.get(1), 4)];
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

// ---- the catalog, typed counts, learned weights ------------------------------------

test('a product is added once by item number; the same one again renames it, keeping its row and owner', async () => {
  const first = await g.addProduct({ itemId: '44444444', name: 'Great Value Diced Tomatoes, 14.5 oz' }, AANA, []);
  assert.deepEqual([first.walmart_item_id, first.name, first.owner_email], ['44444444', 'Great Value Diced Tomatoes, 14.5 oz', AANA]);
  const again = await g.addProduct({ itemId: '44444444', name: 'GV Diced Tomatoes 14.5 oz Can' }, ME, await local.all('walmart_products'));
  assert.deepEqual([again.id, again.owner_email, again.name], [first.id, AANA, 'GV Diced Tomatoes 14.5 oz Can']);
  const unnamed = await g.addProduct({ itemId: '44444444', name: '' }, ME, await local.all('walmart_products'));
  assert.equal(unnamed.name, 'GV Diced Tomatoes 14.5 oz Can', 'a share with no name keeps the one it had');
  const fresh = await g.addProduct({ itemId: '55555556', name: '' }, ME, []);
  assert.equal(fresh.name, '', 'no name rather than a made-up one');
  assert.equal(g.bestProduct('item', [fresh]), null, 'and a product with no name matches nothing');
  assert.ok((await local.outbox()).some((e) => e.table === 'walmart_products' && e.row.id === first.id), 'queued for sync');
});

test('a typed count is kept on its line; clearing it goes back to working it out', async () => {
  const row = await local.save('shopping_items', { plan_id: 'p', ingredient_key: 'lime', label: 'lime', have: false }, AANA);
  const typed = await g.setBuyQty(row, 3);
  assert.deepEqual([typed.buy_qty, typed.owner_email], [3, AANA]);
  assert.equal((await g.setBuyQty(typed, null)).buy_qty, null);
  await assert.rejects(g.setBuyQty(row, 0), /1 to 99/);
});

test('weights are asked once and kept; asking again for one already known updates that row', withPlanWeek({
  measures: { measures: [{ key: 'quark', unit: 'cup', grams: 240 }, { key: 'quark', unit: 'each', grams: 500 }] },
}, async (calls) => {
  const saved = await g.learnMeasures([{ key: 'quark', name: 'quark', unit: 'cup' }, { key: 'quark', name: 'quark', unit: 'each' }],
    ME, await local.all('ingredient_measures'));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { name: 'plan-week', body: { mode: 'measures', items: [
    { key: 'quark', name: 'quark', unit: 'cup' }, { key: 'quark', name: 'quark', unit: 'each' }] } });
  assert.deepEqual(saved.map((r) => [r.ingredient_key, r.unit, r.grams, r.owner_email]), [['quark', 'cup', 240, ME], ['quark', 'each', 500, ME]]);

  const again = await g.learnMeasures([{ key: 'quark', name: 'quark', unit: 'cup' }], AANA, await local.all('ingredient_measures'));
  assert.equal(again[0].id, saved[0].id);
  assert.equal(again[0].owner_email, ME);
  assert.equal((await local.all('ingredient_measures')).filter((r) => r.ingredient_key === 'quark' && r.unit === 'cup').length, 1);
  assert.deepEqual(await g.learnMeasures([], ME, []), [], 'nothing to ask is no call');
  assert.equal(calls.length, 2);
}));

// ---- the Plan tab ---------------------------------------------------------------

function planPage() {
  Alpine.store('auth').session = { user: { email: ME } };
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [...RECIPES.values(), { ...BRISKET, id: 5, created_by: ME }];
  return page;
}

test('search finds recipes, adding one sets its portions to what it makes, and steps stay 1 to 99', () => {
  const page = planPage();
  page.term = 'chick';
  assert.deepEqual(page.searchRows.map((r) => r.title), ['Peanut Chicken', 'Chicken Tacos']);
  page.add(page.searchRows[0]);
  assert.equal(page.term, '', 'the search clears for the next one');
  assert.deepEqual(page.batches.map((b) => [b.title, b.portions]), [['Peanut Chicken', 4]]);
  page.term = 'chick';
  assert.deepEqual(page.searchRows.map((r) => r.title), ['Chicken Tacos'], 'an added recipe leaves the results');

  page.add(RECIPES.get(3));
  assert.equal(page.batches[1].portions, 4, 'a recipe that does not say what it makes starts at four');
  page.step(0, 2);
  assert.equal(page.batches[0].portions, 6);
  page.step(1, -10);
  assert.equal(page.batches[1].portions, 1);
  page.removePick(0);
  assert.deepEqual(page.batches.map((b) => b.title), ['Mystery Stew']);
});

test('making the list reads the ingredients at each recipe\'s portions and saves one list', withPlanWeek({
  ingredients: { recipes: {
    1: [{ key: 'black bean', name: 'black bean', qty: 1, unit: 'cup', staple: false }],
    5: [{ key: 'black bean', name: 'black bean', qty: 2, unit: 'cup', staple: false },
      { key: 'salt', name: 'salt', qty: 1, unit: 'tsp', staple: true }],
  } },
}, async (calls) => {
  const page = planPage();
  page.add(RECIPES.get(1));
  page.add({ ...BRISKET, id: 5 });
  page.step(0, 4);                    // Peanut Chicken: 8 portions of a recipe that makes 4
  await page.makeList();
  assert.equal(page.error, '');
  assert.deepEqual(calls.map((c) => c.body), [{ mode: 'ingredients', recipe_ids: [1, 5] }]);
  assert.equal(page.mode, 'list');
  assert.deepEqual(page.plan.meals.map((b) => [b.title, b.portions]), [['Peanut Chicken', 8], ['Texas Style Smoked Beef Brisket', 18]]);
  const beans = page.items.find((i) => i.ingredient_key === 'black bean');
  assert.deepEqual([beans.qty, beans.unit], [4, 'cup'], 'two of the first recipe plus one of the second');
  assert.deepEqual(page.picks, []);
}));

test('a list from recipes the recipes app has read is made without asking Gemini', withPlanWeek({}, async (calls) => {
  const page = planPage();
  page.recipeList = [{ id: 71, title: 'Bean Chili', servings_count: 4, ingredient_items: ITEMS }];
  page.add(page.recipeList[0]);
  page.step(0, 4);                    // 8 portions of a recipe that makes 4
  // The plan on screen is the latest; a few ms after the last test's, not a tie with it.
  await new Promise((resolve) => setTimeout(resolve, 3));
  await page.makeList();
  assert.equal(page.error, '');
  assert.equal(calls.filter((c) => c.body.mode === 'ingredients').length, 0);
  const beans = page.items.find((i) => i.ingredient_key === 'great northern bean');
  assert.deepEqual([beans.qty, beans.unit], [60, 'oz'], 'two 15 oz cans, doubled');
  assert.equal(page.items.find((i) => i.ingredient_key === 'salt').have, true, 'a staple starts as had');
  await local.remove('meal_plans', page.plan.id);
}));

test('a failed list says why and leaves the recipes chosen', withPlanWeek({ ingredients: { error: 'The reader is slow right now.' } }, async () => {
  const page = planPage();
  page.planning = true;
  page.add(RECIPES.get(2));
  await page.makeList();
  assert.match(page.error, /slow right now/);
  assert.equal(page.picks.length, 1);
  assert.equal(page.busy, '');
}));

test('Plan opens on the batches, not the shopping list; the list and a new one are a tap away', async () => {
  const page = planPage();
  await Alpine.store('data').refreshCore();
  assert.ok(page.plan, 'there is a list');
  assert.equal(page.mode, 'home', 'and Plan still opens on the batches');
  page.openShopping();
  assert.equal(page.mode, 'list');
  page.closeShopping();
  assert.equal(page.mode, 'home');
  page.planNext();
  assert.equal(page.mode, 'prep');
  page.cancelPlanning();
  assert.equal(page.mode, 'home', 'and the current list is kept until a new one is made');
  assert.ok(page.plan);
});

/** A plan on screen with these lines, and these products in the catalog. */
async function listOf(lines, products = []) {
  const plan = await g.acceptPlan({ batches: [g.batchFor(RECIPES.get(1), 4)], lines, email: ME, now: new Date(Date.now() + 60 * 60_000 + Math.random() * 1000) });
  for (const p of products) {
    // A few ms apart, so "newest" means the order given, not a tie inside one millisecond.
    await new Promise((resolve) => setTimeout(resolve, 3));
    await g.addProduct(p, ME, await local.all('walmart_products'));
  }
  await Alpine.store('data').refreshCore();
  return plan;
}

test('the list puts what to buy first, with each line\'s product and count, and the cart follows', async () => {
  const page = planPage();
  const plan = await listOf([
    { key: 'black bean', label: 'black bean', qty: 3, unit: 'cup', staple: false, recipes: [] },
    { key: 'curly kale', label: 'curly kale', qty: 6, unit: 'cup', staple: false, recipes: [] },
    { key: 'salt', label: 'salt', qty: null, unit: null, staple: true, recipes: [] },
  ], [{ itemId: '10315396', name: 'Great Value Black Beans, 15 oz Can' }]);
  try {
    assert.deepEqual(page.lines.map((l) => l.item.label), ['black bean', 'curly kale', 'salt']);
    assert.deepEqual(page.lines.map((l) => page.productTag(l)), ['×2', 'No product', 'Have']);
    assert.equal(page.productLine(page.lines[0]), 'Great Value Black Beans, 15 oz Can', 'a row from before brands');
    assert.equal(page.productLine(page.lines[1]), '');
    assert.deepEqual([page.toBuyCount, page.haveCount], [2, 1]);
    assert.equal(page.cart.url, 'https://www.walmart.com/sc/cart/addToCart?items=10315396|2');
    assert.deepEqual(page.cart.skipped, ['curly kale']);
  } finally { await local.remove('meal_plans', plan.id); }
});

test('counts nobody can work out are asked once, kept, and the counts redo themselves', withPlanWeek({
  measures: { measures: [{ key: 'quark spread', unit: 'cup', grams: 240 }] },
}, async (calls) => {
  const page = planPage();
  const plan = await listOf([{ key: 'quark spread', label: 'quark spread', qty: 4, unit: 'cup', staple: false, recipes: [] }],
    [{ itemId: '66666666', name: 'Quark Spread, 16 oz' }]);
  try {
    assert.equal(page.lines[0].count, 1);
    const asking = page.learn();
    assert.equal(page.learning, true);
    assert.match(page.productLine(page.lines[0]), /working out how many/);
    await asking;
    assert.equal(page.learning, false);
    assert.deepEqual(calls.map((c) => c.body), [{ mode: 'measures', items: [{ key: 'quark spread', name: 'quark spread', unit: 'cup' }] }]);
    assert.equal(page.lines[0].count, 3, '4 cups at 240 g is 960 g: three 16 oz tubs');
    await page.learn();
    assert.equal(calls.length, 1, 'never asked twice');
  } finally { await local.remove('meal_plans', plan.id); }
}));

test('a line already ticked as had is never asked about', withPlanWeek({ measures: { measures: [] } }, async (calls) => {
  const page = planPage();
  const plan = await listOf([{ key: 'labneh', label: 'labneh', qty: 1, unit: 'cup', staple: true, recipes: [] }],
    [{ itemId: '66666668', name: 'Labneh, 8 oz' }]);
  try {
    assert.equal(page.lines[0].item.have, true, 'a staple starts ticked');
    assert.deepEqual(page.lines[0].need, [{ key: 'labneh', unit: 'cup' }]);
    await page.learn();
    assert.equal(calls.length, 0);
  } finally { await local.remove('meal_plans', plan.id); }
}));

test('a failed ask leaves the count at one and is not retried in a loop', withPlanWeek({ measures: { error: 'busy' } }, async (calls) => {
  const page = planPage();
  const plan = await listOf([{ key: 'skyr dip', label: 'skyr dip', qty: 4, unit: 'cup', staple: false, recipes: [] }],
    [{ itemId: '66666667', name: 'Skyr Dip, 16 oz' }]);
  try {
    await page.learn();
    await page.learn();
    assert.equal(calls.length, 1);
    assert.equal(page.lines[0].count, 1);
    assert.equal(page.learning, false);
  } finally { await local.remove('meal_plans', plan.id); }
}));

test('a branded product matches on its food, shows its brand on the line, and is found by brand', async () => {
  const page = planPage();
  const plan = await listOf([{ key: 'garbanzo bean', label: 'garbanzo bean', qty: 1, unit: 'can', staple: false, recipes: [] }],
    [{ itemId: '78787871', name: 'Garbanzo Beans, 15.5 oz Can', brand: 'Marketside' },
      { itemId: '78787872', name: 'Kidney Beans, 15 oz', brand: 'Bush\'s' }]);
  try {
    assert.equal(page.lines[0].product.walmart_item_id, '78787871', 'matched with no brand words in the name');
    assert.equal(page.productLine(page.lines[0]), 'Garbanzo Beans, 15.5 oz Can · Marketside');
    page.openProduct(page.lines[0]);
    page.choosing.term = 'bush';
    assert.deepEqual(page.productRows.map((p) => p.walmart_item_id), ['78787872'], 'the brand is searched too');
    page.choosing.term = 'garbanzo';
    assert.deepEqual(page.productRows.map((p) => p.walmart_item_id), ['78787871']);
    page.choosing = null;
  } finally { await local.remove('meal_plans', plan.id); }
});

test('the product sheet picks from the catalog, redoes the count, and remembers a different product', async () => {
  const page = planPage();
  const plan = await listOf([{ key: 'pinto bean', label: 'pinto bean', qty: 3, unit: 'cup', staple: false, recipes: [] }],
    [{ itemId: '77777771', name: 'Great Value Pinto Beans, 15 oz Can' }, { itemId: '77777772', name: 'Great Value Pinto Beans, 47 oz Can' }]);
  try {
    // Both cans fit; the newest added, the 47 oz, is the best fit, and one holds it.
    assert.equal(page.lines[0].product.walmart_item_id, '77777772');
    page.openProduct(page.lines[0]);
    assert.equal(page.choosing.qty, 1);
    assert.deepEqual(page.productRows.map((p) => p.walmart_item_id).sort(), ['77777771', '77777772'],
      'only the products that fit');
    page.choosing.term = 'pinto 15';
    assert.deepEqual(page.productRows.map((p) => p.walmart_item_id), ['77777771']);

    page.pickProduct(page.productRows[0]);
    assert.equal(page.choosing.qty, 2, 'three cups is two small cans');
    await page.saveProduct();
    assert.equal(page.choosing, null);
    assert.equal(page.lines[0].product.walmart_item_id, '77777771');
    assert.equal(page.lines[0].chosen, true);
    assert.equal(page.lines[0].item.buy_qty ?? null, null, 'the worked-out count is not pinned');
    assert.equal(g.usualFor('pinto bean', await local.all('walmart_items')).walmart_item_id, '77777771');

    page.openProduct(page.lines[0]);
    page.stepQty(2);
    await page.saveProduct();
    assert.equal(page.lines[0].count, 4);
    assert.equal(page.lines[0].item.buy_qty, 4, 'a different count is kept on the line');

    page.openProduct(page.lines[0]);
    await page.resetProduct();
    assert.equal(page.lines[0].chosen, false);
    assert.equal(page.lines[0].item.buy_qty, null);
    assert.equal(page.lines[0].product.walmart_item_id, '77777772');
    assert.equal(page.lines[0].count, 1, 'back to the best fit and its worked-out count');
  } finally { await local.remove('meal_plans', plan.id); }
});

test('only changing the count does not pin the product', async () => {
  const page = planPage();
  const plan = await listOf([{ key: 'garbanzo bean', label: 'garbanzo bean', qty: 1, unit: 'cup', staple: false, recipes: [] }],
    [{ itemId: '77777773', name: 'Great Value Garbanzo Beans, 15.5 oz Can' }]);
  try {
    page.openProduct(page.lines[0]);
    page.stepQty(1);
    await page.saveProduct();
    assert.equal(page.lines[0].count, 2);
    assert.equal(page.lines[0].chosen, false);
    assert.equal(g.usualFor('garbanzo bean', await local.all('walmart_items')), null);
  } finally { await local.remove('meal_plans', plan.id); }
});

test('a pasted link adds its product to the catalog and picks it; a bad one says why', async () => {
  const page = planPage();
  const plan = await listOf([{ key: 'tahini', label: 'tahini', qty: 0.5, unit: 'cup', staple: false, recipes: [] }]);
  try {
    page.openProduct(page.lines[0]);
    assert.equal(page.choosing.itemId, '');
    assert.ok(page.productRows.length > 1, 'nothing fits tahini, so the whole catalog shows');
    await page.saveProduct();
    assert.match(page.choosingError, /Pick a product, or paste/);

    page.choosing.link = 'https://www.walmart.com/search?q=tahini';
    await page.saveProduct();
    assert.match(page.choosingError, /isn't a Walmart product link/);

    page.choosing.link = 'https://www.walmart.com/ip/Tahini/88888881';
    page.choosing.name = 'Soom Tahini, 16 oz';
    await page.saveProduct();
    assert.equal(page.choosing, null);
    assert.ok((await local.all('walmart_products')).some((p) => p.walmart_item_id === '88888881' && p.name === 'Soom Tahini, 16 oz'));
    assert.equal(page.lines[0].product.walmart_item_id, '88888881');
    assert.equal(page.lines[0].count, 1);
  } finally { await local.remove('meal_plans', plan.id); }
});

test('a ticked line opens no product sheet', async () => {
  const page = planPage();
  page.openProduct({ item: { have: true }, product: null, count: null, chosen: false, need: [] });
  assert.equal(page.choosing, null);
});

// ---- markup and wiring ---------------------------------------------------------

const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = await read('../docs/index.html');

test('Plan is a tab, mounted only while open, and swipeable', async () => {
  assert.match(html, /<button[^>]*\$store\.ui\.go\('plan'\)">\s*<svg class="icon"[\s\S]*?<\/svg>\s*<span>Plan<\/span>\s*<\/button>/);
  assert.match(html, /<template x-if="\$store\.ui\.view === 'plan'">\s*<main class="app-main" x-data="planPage">/);
  assert.match(await read('../docs/js/app.js'), /const TABS = \['today', 'plan', 'train', 'stats'\]/);
});

test('the cart button is a plain link to the built URL, opened outside the app', () => {
  assert.match(html, /<a class="btn btn-primary btn-block" x-show="cart\.url" :href="cart\.url" target="_blank"/);
  assert.match(html, /x-text="`No product yet: \$\{cart\.skipped\.join\(', '\)\}/);
});

test('two screens: search-and-add, and the list with each line\'s product sheet; no suggestions', () => {
  for (const mode of ['prep', 'list']) assert.match(html, new RegExp(`<template x-if="mode === '${mode}'">`));
  assert.match(html, /<input type="search" x-model="term" placeholder="Search your recipes"/);
  assert.match(html, /<button class="setting setting-text" @click="add\(r\)">/);
  assert.match(html, /@click="step\(i, -1\)"/);
  assert.match(html, /\$store\.ui\.count\(batches\.length, 'recipe'\)/);
  assert.match(html, /<button class="plan-item-tag" @click="openProduct\(line\)"/);
  // Ticked is buy, unticked is have: the box shows the opposite of the stored flag.
  assert.match(html, /<input type="checkbox" :checked="!line\.item\.have" @change="toggleHave\(line\.item\)"\s*:aria-label="`Buy \$\{line\.item\.label\}`">/);
  assert.match(html, /Ticked goes in the cart\. Untick what you already have\./);
  assert.match(html, /<template x-if="choosing">/);
  assert.match(html, /<template x-if="\$store\.ui\.naming">/);
  assert.match(html, /@click="\$store\.ui\.saveNaming\(\)">Save<\/button>/);
  assert.match(html, /@click="saveProduct\(\)">Save<\/button>/);
  assert.match(html, /<button class="btn btn-block" @click="planNext\(\)">Make a new list<\/button>/);
  assert.doesNotMatch(html, /suggest\(|setCount|openSwap|mode === 'week'|takeShared|x-if="sharing"/);
});

test('the plan tables are stored locally, synced, and the modules are precached', async () => {
  const sync = await read('../docs/js/sync.js');
  for (const t of ['meal_plans', 'shopping_items', 'walmart_items', 'walmart_products', 'ingredient_measures']) {
    assert.ok(local.TABLES.includes(t), t);
    assert.match(sync, new RegExp(`'${t}',`));
  }
  assert.match(await read('../docs/js/local.js'), /const DB_VERSION = 13;/);
  const sw = await read('../docs/sw.js');
  assert.match(sw, /'\/js\/grocery\.js',/);
  assert.match(sw, /'\/js\/measures\.js',/);
});

for (const [heading, tables] of [
  ['-- ---- meal plan, shopping list, Walmart usuals', "array\\['meal_plans', 'shopping_items', 'walmart_items'\\]"],
  ['-- ---- Walmart catalog and ingredient weights', "array\\['walmart_products', 'ingredient_measures'\\]"],
]) {
  test(`${heading.slice(8)}: shared with the household through can_read, never world-readable`, async () => {
    const sql = await read('../supabase/schema.sql');
    const start = sql.indexOf(heading);
    assert.ok(start > 0);
    // Its own section only: later sections (the message bucket) need a delete policy.
    const block = sql.slice(start, sql.indexOf('\n-- ---- ', start + 1));
    assert.match(block, new RegExp(tables));
    assert.match(block, /for select using \(plates\.can_read\(owner_email\)\)/);
    // Insert matches update: sync's upserts are held to the insert policy even
    // when they land as an update, and owner-only stopped Aana ticking Carter's list.
    assert.match(block, /for insert with check \(plates\.can_read\(owner_email\)\)/);
    assert.match(block, /for update using \(plates\.can_read\(owner_email\)\) with check \(plates\.can_read\(owner_email\)\)/);
    assert.match(block, /revoke all on plates\.%I from anon, authenticated/);
    assert.doesNotMatch(block, /using \(true\)|allowed_emails|for delete/);
    assert.match(block, /walmart_item_id text not null check \(walmart_item_id ~ '\^\[0-9\]\+\$'\)/);
  });
}

test('a learned weight is one of the units the app asks for, and a believable number', async () => {
  const sql = await read('../supabase/schema.sql');
  assert.match(sql, /unit\s+text not null check \(unit in \('cup', 'each', 'clove', 'slice', 'bunch', 'can'\)\)/);
  assert.match(sql, /grams\s+numeric not null check \(grams > 0 and grams < 100000\)/);
  assert.match(sql, /add column if not exists buy_qty smallint\s+check \(buy_qty between 1 and 99\)/);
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
  assert.equal(g.sharedProduct(share({ share_title: 'x'.repeat(300), share_url: 'https://walmart.com/ip/12345678' })).name.length, 200,
    'room for the size, which Walmart puts at the end of long names');
});

test('the Walmart app\'s stock sentence is never a name; the link\'s slug is, when it has one', () => {
  // The sentence is what the Walmart app sent on 2026-12-02; only the item number of its link was kept, so the link's shape here is a guess.
  assert.deepEqual(g.sharedProduct(share({ share_text: 'Take a look at this item from Walmart https://www.walmart.com/ip/13925176' })),
    { itemId: '13925176', name: '' });
  assert.deepEqual(g.sharedProduct(share({
    share_title: 'Take a look at this item from Walmart',
    share_url: 'https://www.walmart.com/ip/Great-Value-Black-Beans-15-oz/10315396?athbdg=L1600',
  })), { itemId: '10315396', name: 'Great Value Black Beans 15 oz' });
  assert.equal(g.sharedProduct(share({ share_text: 'Check out this item https://www.walmart.com/ip/Jif-Creamy-Peanut-Butter%2C-16-oz/12345678' })).name,
    'Jif Creamy Peanut Butter, 16 oz', 'escapes in the slug are read');
  assert.equal(g.sharedProduct(share({ share_title: 'Real Name, 12 oz', share_url: 'https://www.walmart.com/ip/Slug-Name/12345678' })).name,
    'Real Name, 12 oz', 'a name that was sent wins over the slug');
});

test('nothing shared is no share; a page that is not a product is a share with no item', () => {
  assert.equal(g.sharedProduct(share({})), null);
  assert.equal(g.sharedProduct(share({ share_url: 'https://www.walmart.com/search?q=beans', share_title: 'beans' })).itemId, null);
  assert.equal(g.sharedProduct(share({ share_text: 'https://example.com/ip/12345678' })).itemId, null);
});

test('a title splits into a store brand at the front, the food, and the size after the last comma', () => {
  assert.deepEqual(g.splitName('Great Value Black Beans, 15 oz Can'), { brand: 'Great Value', name: 'Black Beans', size: '15 oz Can' });
  assert.deepEqual(g.splitName('great value  Ground Cumin, 2.5 oz'), { brand: 'Great Value', name: 'Ground Cumin', size: '2.5 oz' }, 'any case, spaces tidied');
  assert.deepEqual(g.splitName("Sam's Choice Pesto, Basil, 6.7 fl oz"), { brand: "Sam's Choice", name: 'Pesto, Basil', size: '6.7 fl oz' });
  assert.deepEqual(g.splitName('Fresh Poblano Peppers, Each'), { brand: '', name: 'Fresh Poblano Peppers', size: 'Each' });
  assert.deepEqual(g.splitName('Soom Tahini, 16 oz'), { brand: '', name: 'Soom Tahini', size: '16 oz' },
    'a brand that is not a store brand stays in the name, to be moved by hand');
  assert.deepEqual(g.splitName('Marketside Spring Mix, Organic'), { brand: 'Marketside', name: 'Spring Mix, Organic', size: '' },
    'a last part that is not a size stays in the name');
  assert.deepEqual(g.splitName('Great Valueish Corn'), { brand: '', name: 'Great Valueish Corn', size: '' }, 'a whole word, not a prefix');
  assert.deepEqual(g.splitName(''), { brand: '', name: '', size: '' });
  assert.deepEqual(g.splitName(null), { brand: '', name: '', size: '' });
});

test('the saved name is the food and size together; on screen the brand follows it', () => {
  assert.equal(g.joinName(' Black Beans ', ' 15 oz '), 'Black Beans, 15 oz');
  assert.equal(g.joinName('Black Beans', ''), 'Black Beans');
  assert.equal(g.joinName('', '15 oz'), '', 'a size alone is no name');
  assert.equal(g.productLabel({ name: 'Black Beans, 15 oz', brand: 'Great Value' }), 'Black Beans, 15 oz · Great Value');
  assert.equal(g.productLabel({ name: 'Soom Tahini, 16 oz', brand: '' }), 'Soom Tahini, 16 oz');
  assert.equal(g.productLabel({ name: 'Old, 1 oz' }), 'Old, 1 oz', 'a row from before brands');
  assert.equal(g.productLabel({ name: '', brand: 'Great Value', walmart_item_id: '1' }), 'Walmart item 1 · Great Value');
});

test('a product keeps its brand when one isn\'t given, and takes a new or cleared one', async () => {
  const first = await g.addProduct({ itemId: '45454545', name: 'Corn, 12 oz', brand: ' Great Value ' }, ME, []);
  assert.equal(first.brand, 'Great Value');
  const renamed = await g.addProduct({ itemId: '45454545', name: 'Sweet Corn, 12 oz' }, ME, await local.all('walmart_products'));
  assert.deepEqual([renamed.id, renamed.brand], [first.id, 'Great Value'], 'a re-share with no brand found keeps it');
  const cleared = await g.addProduct({ itemId: '45454545', name: 'Sweet Corn, 12 oz', brand: '' }, ME, await local.all('walmart_products'));
  assert.equal(cleared.brand, '', 'emptied in the sheet is emptied');
  const fresh = await g.addProduct({ itemId: '45454546', name: 'Peas' }, ME, []);
  assert.equal(fresh.brand, '', 'never undefined: the column is not null');
});

test('a share is kept at once with its brand guessed, then the sheet asks, and opens Plan', async () => {
  const ui = Alpine.store('ui');
  ui.go('today');
  assert.equal(ui.openShare(''), false);
  assert.equal(ui.view, 'today');

  assert.equal(ui.openShare('?share_url=https%3A%2F%2Fwww.walmart.com%2Fip%2F91919191&share_title=Great%20Value%20Corn%2C%2012%20oz'), true);
  assert.equal(ui.view, 'plan');
  ui.toast = '';
  await ui.addShared({ itemId: '91919192', name: 'Great Value Peas, 12 oz' });
  const products = await local.all('walmart_products');
  assert.ok(products.some((p) => p.walmart_item_id === '91919191'), 'openShare adds it');
  const peas = products.find((p) => p.walmart_item_id === '91919192');
  assert.deepEqual([peas.brand, peas.name], ['Great Value', 'Peas, 12 oz'], 'kept before the sheet is answered');
  assert.deepEqual({ ...ui.naming }, { itemId: '91919192', sent: true, brand: 'Great Value', name: 'Peas', size: '12 oz', error: '' });
  assert.equal(ui.toast, '', 'nothing said until it is confirmed');

  ui.naming.brand = 'Great Value';
  ui.naming.name = 'Sweet Peas';
  await ui.saveNaming();
  assert.equal(ui.naming, null);
  assert.equal(ui.toast, 'Added Sweet Peas, 12 oz · Great Value');
  const saved = (await local.all('walmart_products')).filter((p) => p.walmart_item_id === '91919192');
  assert.deepEqual(saved.map((p) => [p.brand, p.name]), [['Great Value', 'Sweet Peas, 12 oz']], 'the same row, corrected');
});

test('a share of a brand it doesn\'t know leaves the brand empty to fill in, and the brand typed is saved', async () => {
  const ui = Alpine.store('ui');
  await ui.addShared({ itemId: '93939393', name: 'Soom Tahini, 16 oz' });
  assert.deepEqual({ ...ui.naming }, { itemId: '93939393', sent: true, brand: '', name: 'Soom Tahini', size: '16 oz', error: '' });
  ui.naming.brand = 'Soom';
  ui.naming.name = 'Tahini';
  await ui.saveNaming();
  const saved = (await local.all('walmart_products')).find((p) => p.walmart_item_id === '93939393');
  assert.deepEqual([saved.brand, saved.name], ['Soom', 'Tahini, 16 oz']);
});

test('a share with no name asks for all three, and needs at least the food', async () => {
  const ui = Alpine.store('ui');
  ui.toast = '';
  await ui.addShared({ itemId: '92929292', name: '' });
  assert.deepEqual({ ...ui.naming }, { itemId: '92929292', sent: false, brand: '', name: '', size: '', error: '' });

  ui.naming.brand = 'Great Value';
  ui.naming.size = '15 oz';
  await ui.saveNaming();
  assert.equal(ui.naming.error, 'Type what it is.');

  ui.naming.name = ' Pinto Beans ';
  await ui.saveNaming();
  assert.equal(ui.naming, null);
  assert.equal(ui.toast, 'Added Pinto Beans, 15 oz · Great Value');
  const saved = (await local.all('walmart_products')).filter((p) => p.walmart_item_id === '92929292');
  assert.deepEqual(saved.map((p) => [p.brand, p.name]), [['Great Value', 'Pinto Beans, 15 oz']], 'one row, now named');
});

test('a re-share keeps the brand already confirmed when the title has none it knows', async () => {
  const ui = Alpine.store('ui');
  await g.addProduct({ itemId: '94949494', name: 'Tahini, 16 oz', brand: 'Soom' }, ME, await local.all('walmart_products'));
  await Alpine.store('data').refreshCore();
  await ui.addShared({ itemId: '94949494', name: 'Soom Premium Tahini, 16 oz' });
  assert.equal(ui.naming.brand, 'Soom');
  ui.naming = null;
});

test('the sheet has brand, food and size boxes, null-safe while it closes, and the catalog shows the brand', async () => {
  const html = await read('../docs/index.html');
  const sheet = html.slice(html.indexOf('<template x-if="$store.ui.naming">'), html.indexOf('<!-- One line\'s product and count'));
  const ids = [...sheet.matchAll(/<input id="(naming-\w+)"[^>]*x-model="\$store\.ui\.naming\.(\w+)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(ids, [['naming-brand', 'brand'], ['naming-name', 'name'], ['naming-size', 'size']]);
  assert.equal(sheet.match(/@keydown\.enter="\$store\.ui\.saveNaming\(\)"/g)?.length, 3);
  assert.match(sheet, /x-text="\$store\.ui\.naming\?\.sent/);
  assert.doesNotMatch(sheet, /(x-text|x-show)="\$store\.ui\.naming\.\w/, 'read through ?. once it is null');
  assert.match(html, /<b x-text="p\.name \|\| `Walmart item \$\{p\.walmart_item_id\}`"><\/b>\s*<small x-show="p\.brand" x-text="p\.brand"><\/small>/);
  const schema = await read('../supabase/schema.sql');
  assert.match(schema, /alter table plates\.walmart_products add column if not exists brand text not null default '';/);
});

test('a share that is not a product says so, and adds nothing', async () => {
  const ui = Alpine.store('ui');
  const before = (await local.all('walmart_products')).length;
  ui.go('today');
  assert.equal(ui.openShare('?share_url=https%3A%2F%2Fwww.walmart.com%2Fsearch%3Fq%3Dyogurt'), true);
  assert.match(ui.toast, /isn't a Walmart product/);
  assert.equal(ui.view, 'today');
  assert.equal((await local.all('walmart_products')).length, before);
});

test('Plates is in Android\'s share menu, and a share is picked up when the app opens', async () => {
  const manifest = JSON.parse(await read('../docs/manifest.webmanifest'));
  assert.deepEqual(manifest.share_target, {
    action: '/', method: 'GET', params: { title: 'share_title', text: 'share_text', url: 'share_url' },
  });
  const app = await read('../docs/js/app.js');
  assert.match(app, /if \(this\.isMember && Alpine\.store\('ui'\)\.openShare\(globalThis\.location\?\.search\)\) \{\s*history\.replaceState\(null, '', location\.pathname \+ location\.hash\);/);
});
