/**
 * What a batch cost (prices.js): the household's price list from the recipes
 * app, matched to each ingredient the way that app matches them, real prices
 * before estimated ones, each line costed as the share of the package it
 * used, and the batch sheet and past batches saying what it came to.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const prices = await import('../docs/js/prices.js');
const m = await import('../docs/js/measures.js');
const cook = await import('../docs/js/cook.js');
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const ME = 'me@example.com';

const price = (id, name, size, dollars, extra = {}) => ({
  id, name, size, price: dollars, store: 'Walmart', seen_on: '2026-12-05', ingredient_key: null, ...extra,
});
const estimate = (id, name, size, dollars, extra = {}) => price(id, name, size, dollars, { store: 'Estimate', seen_on: '2026-01-01', ...extra });

// ---- matching a price to an ingredient ------------------------------------------------------

test('a price linked to the ingredient wins, the newest real one before any estimate', () => {
  const list = [
    estimate(1, 'Chicken', '1 lb', 1, { ingredient_key: 'chicken breast', seen_on: '2026-12-31' }),
    price(2, 'Chicken Breasts', '3 lb', 9, { ingredient_key: 'chicken breast', seen_on: '2026-11-01' }),
    price(3, 'Boneless Chicken Breasts', '5.7 lb', 12.55, { ingredient_key: 'chicken breast' }),
    price(4, 'Chicken Breast', '1 lb', 2),
  ];
  assert.equal(prices.matchPrice('chicken breast', list).id, 3, 'the real one, though the estimate was seen later');
  assert.equal(prices.matchPrice('chicken breast', [list[0], list[3]]).id, 1, 'linked, even an estimate, before a name that fits');
});

test('among linked prices Walmart\'s comes first, as recipes picks, then the newest; an estimate still last', () => {
  const list = [
    price(1, 'Chicken Breasts', '3 lb', 9, { store: "Smith's", ingredient_key: 'chicken breast', seen_on: '2026-12-20' }),
    price(2, 'Chicken Breasts', '3 lb', 8, { store: 'Walmart Supercenter', ingredient_key: 'chicken breast', seen_on: '2026-12-01' }),
    price(3, 'Chicken Breasts', '3 lb', 8.5, { store: 'walmart', ingredient_key: 'chicken breast', seen_on: '2026-12-10' }),
    estimate(4, 'Chicken', '1 lb', 1, { ingredient_key: 'chicken breast', seen_on: '2026-12-31' }),
  ];
  assert.equal(prices.matchPrice('chicken breast', list).id, 3, "Walmart's newest, though Smith's was seen later");
  assert.equal(prices.matchPrice('chicken breast', [list[0], list[3]]).id, 1, "Smith's when there is no Walmart, before the estimate");
  assert.equal(prices.matchPrice('chicken breast', [
    price(5, 'Chicken', '1 lb', 3, { store: 'Not Walmart', ingredient_key: 'chicken breast', seen_on: '2026-12-01' }),
    price(6, 'Chicken', '1 lb', 3, { store: "Smith's", ingredient_key: 'chicken breast', seen_on: '2026-12-02' }),
  ]).id, 6, 'only a store starting with the word Walmart');
});

test('the product picked for a line in a batch puts its own price first, whatever the store', () => {
  const linked = (id, store, name, seen_on) => price(id, name, '1 each', 1, { store, ingredient_key: 'k', seen_on });
  const peas = [
    linked(1, "Smith's", 'Kroger® Frozen Sweet Green Peas, 12 oz', '2026-12-22'),
    linked(2, 'Walmart', 'Great Value Sweet Peas, 12 oz (Frozen) Steamable Bag', '2026-12-17'),
  ];
  assert.equal(prices.matchPrice('k', peas, 'Kroger Frozen Sweet Green Peas').id, 1, "Smith's, because that is what was picked");
  assert.equal(prices.matchPrice('k', peas, 'Great Value Frozen Sweet Peas').id, 2);
  assert.equal(prices.matchPrice('k', peas).id, 2, 'nothing picked: Walmart');
  assert.equal(prices.matchPrice('k', peas, 'Kirkland Organic Garden Peas').id, 2, 'a pick with no price of its own: Walmart');
  const few = [
    linked(1, "Smith's", 'Kroger Frozen Sweet Green Peas', '2026-12-22'),
    linked(2, 'Walmart', 'Great Value Sweet Peas', '2026-12-17'),
  ];
  assert.equal(prices.matchPrice('k', few, 'Kirkland Signature Organic Frozen Sweet Peas Bag').id, 2,
    "three of its seven words is not the Kirkland bag, so it isn't Smith's either");

  // A source's brand can come out odd; the most words in common still finds it.
  const milk = [
    linked(1, "Smith's", 'Kroger® 1% Lowfat Milk Quart, 1 qt', '2026-12-22'),
    linked(2, 'Walmart', 'Great Value 1% Low-Fat Milk, Gallon', '2026-12-17'),
  ];
  assert.equal(prices.matchPrice('k', milk, 'Wal-Mart Stores  Inc. Great value, 1% low fat milk').id, 2);

  // Both fit as well as each other: the usual order decides.
  const cottage = [
    linked(1, "Smith's", 'Kroger® 2% Low Fat Small Curd Cottage Cheese, 16 oz', '2026-12-22'),
    linked(2, 'Walmart', 'Great Value 2% Low-fat Cottage Cheese, 24 oz', '2026-12-17'),
  ];
  assert.equal(prices.matchPrice('k', cottage, 'Great Value Low Fat Small Curd Cottage Cheese').id, 2);

  const estimateFits = [
    estimate(1, 'Kroger Frozen Sweet Green Peas', '12 oz', 1, { ingredient_key: 'k' }),
    linked(2, 'Walmart', 'Great Value Sweet Peas', '2026-12-17'),
  ];
  assert.equal(prices.matchPrice('k', estimateFits, 'Kroger Frozen Sweet Green Peas').id, 1, 'picked wins over even an estimate');

  const unlinked = [
    price(1, 'Frozen Peas', '12 oz', 1, { store: 'Walmart' }),
    price(2, 'Kroger Frozen Sweet Green Peas', '12 oz', 1, { store: "Smith's" }),
  ];
  assert.equal(prices.matchPrice('frozen peas', unlinked, 'Kroger Frozen Sweet Green Peas').id, 2, 'by name too');
  assert.equal(prices.matchPrice('frozen peas', unlinked).id, 1);
});

test('a batch line costs at the price of the product picked for it', () => {
  const peasAt = cook.linesOf(RECIPE, 3, { lines: [] }).find((l) => l.key === 'frozen peas').i;
  const list = [
    ...LIST.filter((p) => p.id !== 3),
    price(30, 'Great Value Sweet Peas', '12 oz', 0.98, { ingredient_key: 'frozen peas', seen_on: '2026-12-17' }),
    price(31, 'Kroger Frozen Sweet Green Peas', '12 oz', 1.5, { store: "Smith's", ingredient_key: 'frozen peas', seen_on: '2026-12-22' }),
  ];
  const peas = (run) => prices.batchCost(RECIPE, linesFor(run), [], list).lines.find((l) => l.name === 'frozen peas');
  assert.equal(peas({ lines: [] }).price.id, 30, 'Walmart when nothing is picked');
  const picked = { lines: [{ i: peasAt, product: { food_id: 'f', name: 'Kroger Frozen Sweet Green Peas', per100: {} } }] };
  assert.equal(peas(picked).price.id, 31);
  assert.equal(Math.round(peas(picked).cost * 100), 450, '36 oz at 1.50 a 12 oz bag');
});

test('by name: every word whole, plurals too, real before estimate, then names ending in it, then the shortest', () => {
  const list = [
    estimate(1, 'Onions', '3 lb', 3.47),
    price(2, 'Red Onion', 'each', 1.12),
    price(3, 'Eggplant', 'each', 1.5),
    price(4, 'Large Eggs', '12 ct', 2.5),
    price(5, 'Cream Cheese', '8 oz', 1.5),
    price(6, 'Heavy Whipping Cream', '16 fl oz', 3.5),
    price(7, 'Fresh Strawberries', '1 lb', 2.5),
    price(8, 'Basil Pesto', '6.7 oz', 2.93, { ingredient_key: 'basil pesto' }),
  ];
  assert.equal(prices.matchPrice('onion', list).id, 2, 'the real one, though the estimate is shorter');
  assert.equal(prices.matchPrice('onion', list.filter((p) => p.id !== 2)).id, 1, 'the estimate when nothing real fits');
  assert.equal(prices.matchPrice('egg', list).id, 4, 'Eggs, not Eggplant');
  assert.equal(prices.matchPrice('egg', [price(3, 'Eggplant', 'each', 1.5)]), null, 'a word inside another word is no match');
  assert.equal(prices.matchPrice('cream', list).id, 6, 'a name ending in cream first');
  assert.equal(prices.matchPrice('strawberry', list).id, 7, 'berry → berries');
  assert.equal(prices.matchPrice('red onion', list).id, 2);
  assert.equal(prices.matchPrice('pesto', list), null, 'a price linked to another ingredient is not matched by name');
  assert.equal(prices.matchPrice('tofu', list), null);
  assert.equal(prices.matchPrice('1%', list), null, 'no word long enough to match on');
  assert.equal(prices.matchPrice('to go', [price(1, 'To Go Cups', '1 ct', 1)]), null, 'words under three letters are not matched on');
  assert.equal(prices.matchPrice('onion', [price(1, 'Red Onion', 'each', 1), price(2, 'Sweet Yellow Onion', 'each', 1)]).id, 1, 'the shorter name');
  assert.equal(prices.matchPrice('onion', null), null);
  const twoReal = [price(9, 'Yellow Onions', '3 lb', 3), price(10, 'Yellow Onions', '3 lb', 4, { seen_on: '2026-12-10' })];
  assert.equal(prices.matchPrice('onion', twoReal).id, 10, 'the same name twice: the newest');
});

test('what a price buys: its size, "per lb" as a pound, its name\'s size, else one of it', () => {
  assert.equal(prices.packageLabel(price(1, 'Bananas', 'per lb', 0.5)), '1 lb');
  assert.equal(prices.packageLabel(price(1, 'Ground Beef', '$/lb', 5)), '1 lb');
  assert.equal(prices.packageLabel(price(1, 'Ground Beef', 'lb', 5)), '1 lb');
  assert.equal(prices.packageLabel(price(1, 'Peas', '12 oz', 1)), '12 oz');
  assert.equal(prices.packageLabel(price(1, 'Peas, 12 oz Bag', null, 1)), 'Peas, 12 oz Bag');
  assert.equal(prices.packageLabel(price(1, 'Garlic', null, 0.5)), '1 each');
});

// ---- what an amount costs -----------------------------------------------------------------

test('an amount costs its share of the package: exact in the same measure, estimated across measures', () => {
  const chicken = price(1, 'Chicken Breasts', '5.7 lb', 12.55);
  assert.deepEqual(prices.amountCost({ key: 'chicken breast', qty: 5.7, unit: 'lb' }, chicken), { cost: 12.55, estimate: false });
  const half = prices.amountCost({ key: 'chicken breast', qty: 2.85, unit: 'lb' }, chicken);
  assert.equal(Math.round(half.cost * 100), 628);

  const milk = price(2, '1% Milk', '1 gal', 3.28);
  const cup = prices.amountCost({ key: '1% milk', qty: 1, unit: 'cup' }, milk);
  assert.ok(Math.abs(cup.cost - 3.28 * (m.VOLUME.cup / m.VOLUME.gallon)) < 1e-9, 'a cup\'s share of a gallon');
  assert.equal(cup.estimate, false, 'both volumes, so exact');

  const peas = price(3, 'Sweet Peas', '12 oz', 0.98);
  const cupOfPeas = prices.amountCost({ key: 'frozen peas', qty: 1, unit: 'cup' }, peas, [
    { ingredient_key: 'frozen peas', unit: 'cup', grams: 170, updated_at: '2026-12-01' },
  ]);
  assert.equal(cupOfPeas.estimate, true, 'a cup against ounces goes through what a cup weighs');
  assert.equal(Math.round(cupOfPeas.cost * 100), Math.round((170 / (12 * 28.3495)) * 98));

  assert.equal(prices.amountCost({ key: 'mystery', qty: 1, unit: 'cup' }, price(4, 'Mystery', '8 oz', 2)), null,
    'no weight for a cup of it: no cost rather than a guess');
  assert.equal(prices.amountCost({ key: 'chicken breast', qty: null, unit: 'lb' }, chicken), null, 'no amount');
  assert.equal(prices.amountCost({ key: 'chicken breast', qty: 1, unit: 'lb' }, { ...chicken, price: null }), null, 'no price');

  const beans = price(5, 'Black Beans', null, 0.88);
  assert.deepEqual(prices.amountCost({ key: 'black bean', qty: 2, unit: 'can' }, beans), { cost: 1.76, estimate: false },
    'a can priced with no size is one can');
  const jar = prices.amountCost({ key: 'salsa verde', qty: 1, unit: 'jar' }, price(6, 'Salsa Verde', '16 oz', 2.98));
  assert.deepEqual(jar, { cost: 2.98, estimate: false }, 'a jar in the recipe is one of the product');
});

// ---- a batch ---------------------------------------------------------------------------------

const RECIPE = {
  id: 50,
  ingredient_items: [
    null,
    { qty: 2, unit: 'lb', name: 'chicken breast', size: null, staple: false },
    { qty: 1, unit: 'tsp', name: 'salt', size: null, staple: true },
    { qty: 10, unit: 'oz', name: 'high-protein spaghetti', size: null, staple: false },
    { qty: 1, unit: 'cup', name: 'reserved pasta water', size: null, staple: false },
    { qty: 12, unit: 'oz', name: 'frozen peas', size: null, staple: false },
    { qty: 0.5, unit: 'cup', name: 'basil pesto', size: { qty: 120, unit: 'g' }, staple: false },
    { qty: null, unit: null, name: 'fresh basil', size: null, staple: false },
    { qty: 1, unit: 'each', name: 'dragon fruit', size: null, staple: false },
  ],
};
const LIST = [
  price(1, 'Chicken Breasts', '5.7 lb', 12.55, { ingredient_key: 'chicken breast' }),
  price(2, 'Bettergoods Protein & Fiber Spaghetti', '10 oz', 2.14, { ingredient_key: 'high-protein spaghetti' }),
  price(3, 'Sweet Peas', '12 oz', 0.98, { ingredient_key: 'frozen peas' }),
  estimate(4, 'Basil Pesto', '6 oz', 3),
  price(5, 'Salt', '26 oz', 0.5),
  estimate(6, 'Mushrooms', '8 oz', 2),
];
const linesFor = (run, times = 3) => cook.linesOf(RECIPE, times, run);

test('a batch: each line at the amount used, staples, water, skipped and unamounted lines free, the rest unpriced', () => {
  const cost = prices.batchCost(RECIPE, linesFor({ lines: [] }), [], LIST);
  const names = (kind) => cost.lines.filter((l) => l.kind === kind).map((l) => l.name);
  assert.deepEqual(names('priced'), ['chicken breast', 'high-protein spaghetti', 'frozen peas', 'basil pesto']);
  assert.deepEqual(names('free'), ['reserved pasta water']);
  assert.deepEqual(cost.unpriced, ['dragon fruit']);
  assert.ok(!cost.lines.some((l) => l.name === 'salt' || l.name === 'fresh basil'), 'a staple and a line with no amount are left out');
  // 6 lb of 5.7 lb at 12.55, 30 oz of 10 oz at 2.14, 36 oz of 12 oz at 0.98, 360 g of 6 oz at 3.
  const cents = [12.55 * 6 / 5.7, 2.14 * 3, 0.98 * 3, 3 * 360 / (6 * 28.3495)].map((c) => Math.round(c * 100));
  assert.equal(cost.total, cents.reduce((a, b) => a + b, 0) / 100, 'each line in whole cents, added up');
  assert.equal(cost.estimate, true, 'the pesto is an estimated price');
  assert.equal(cost.lines.find((l) => l.name === 'chicken breast').estimate, false);
});

test('a batch counts what went in: a changed amount, a skipped line, unticked lines once any are ticked, and extras', () => {
  const run = {
    lines: [
      { i: 1, done: true, status: 'changed', qty: 5.7, unit: 'lb' },
      { i: 3, done: true, status: 'skipped' },
      { i: 5, done: true },
    ],
    extras: [],
  };
  const extras = [
    { id: 'x', name: 'Mushrooms', qty: 16, unit: 'oz' },
    { id: 'y', name: 'Mystery Spice', qty: 1, unit: 'tsp' },
    { id: 'z', name: 'Mushrooms', qty: null, unit: 'oz' },
    { id: 'w', name: '  ', qty: 1, unit: 'oz' },
  ];
  const cost = prices.batchCost(RECIPE, linesFor(run), extras, LIST);
  assert.deepEqual(cost.lines.map((l) => [l.name, l.kind]), [
    ['chicken breast', 'priced'], ['frozen peas', 'priced'], ['Mushrooms', 'priced'], ['Mystery Spice', 'unpriced'],
  ]);
  assert.equal(cost.total, 19.49, '12.55 + 2.94 + 4.00');
  assert.equal(cost.estimate, true, 'the mushrooms are estimated');
  assert.deepEqual(cost.unpriced, ['Mystery Spice']);

  const none = prices.batchCost(RECIPE, linesFor({ lines: [] }), [], []);
  assert.deepEqual([none.total, none.estimate], [null, false], 'nothing priced is no total, not $0');
  const real = prices.batchCost(RECIPE, linesFor({ lines: [{ i: 1, done: true }] }), [], LIST);
  assert.deepEqual([real.total, real.estimate], [Math.round(12.55 * 6 / 5.7 * 100) / 100, false]);
  assert.equal(prices.batchCost(null, null, null, LIST).total, null);
});

test('the cost line: total, a portion, ~ when estimated, and what is left out', () => {
  assert.equal(prices.costLine({ total: 21.4, estimate: false, unpriced: [] }, 18), '$21.40 · $1.19 a portion');
  assert.equal(prices.costLine({ total: 21.4, estimate: true, unpriced: ['a'] }, 18), '~$21.40 · ~$1.19 a portion · 1 ingredient not priced');
  assert.equal(prices.costLine({ total: 1234.5, estimate: false, unpriced: ['a', 'b'] }, null), '$1,234.50 · 2 ingredients not priced');
  assert.equal(prices.costLine({ total: null, estimate: false, unpriced: ['a'] }, 4), '');
  assert.equal(prices.costLine(null, 4), '');
  assert.equal(prices.money(3), '$3.00');
});

// ---- the list, kept on the phone ----------------------------------------------------------------

function serve(rows, { fail = false } = {}) {
  const asked = [];
  const original = supabase.from;
  supabase.from = (table) => {
    asked.push(table);
    const q = {
      select(cols) { asked.push(cols); return q; },
      then(resolve) { return Promise.resolve(fail ? { data: null, error: new Error('down') } : { data: rows, error: null }).then(resolve); },
    };
    return q;
  };
  return { asked, restore: () => { supabase.from = original; } };
}

test('the price list: the kept copy at once, the network\'s after and kept, the copy when offline or failing', async () => {
  await local.setMeta('prices', null);
  const net = serve([price(1, 'Peas', '12 oz', 0.98)]);
  const seen = [];
  try {
    const list = await prices.loadPrices((l) => seen.push(l.map((p) => p.id)));
    assert.deepEqual(list.map((p) => p.id), [1]);
    assert.deepEqual(seen, [[1]], 'nothing kept yet: only the network\'s');
    assert.equal(net.asked[0], 'prices');
    assert.match(net.asked[1], /ingredient_key/);
  } finally { net.restore(); }
  assert.deepEqual((await local.getMeta('prices')).map((p) => p.id), [1], 'kept on the phone');

  const down = serve(null, { fail: true });
  const later = [];
  try {
    const list = await prices.loadPrices((l) => later.push(l.length));
    assert.deepEqual(list.map((p) => p.id), [1], 'a failed fetch keeps the copy');
    assert.deepEqual(later, [1]);
  } finally { down.restore(); }

  const offline = serve([price(2, 'Corn', '12 oz', 1)]);
  const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  try {
    const list = await prices.loadPrices();
    assert.deepEqual(list.map((p) => p.id), [1]);
    assert.equal(offline.asked.length, 0, 'offline asks nothing');
  } finally {
    offline.restore();
    if (online) Object.defineProperty(navigator, 'onLine', online); else delete navigator.onLine;
  }
  await local.setMeta('prices', null);
});

// ---- on screen ---------------------------------------------------------------------------------

test('the batch sheet and past batches say what the batch cost', async () => {
  Alpine.store('auth').session = { user: { email: ME } };
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [RECIPE];
  page.priceList = LIST;
  page.openWeigh();
  page.weighing.recipeId = 50;
  page.weighing.times = 3;
  page.weighing.portions = 18;
  const total = page.weighCost.total;
  assert.ok(total > 20);
  assert.equal(page.weighCostLine, `~${prices.money(total)} · ~${prices.money(total / 18)} a portion · 1 ingredient not priced`);
  page.priceList = [];
  assert.equal(page.weighCostLine, '', 'nothing priced, nothing said');
  page.closeWeigh();
  assert.equal(page.weighCost, null);

  await local.setMeta('prices', LIST);
  const net = serve(null, { fail: true });
  try {
    const fresh = Alpine.reactive(components.planPage());
    fresh.init();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fresh.priceList.map((p) => p.id), LIST.map((p) => p.id), 'opening the page loads the kept prices');
  } finally { net.restore(); await local.setMeta('prices', null); }

  page.priceList = LIST;
  const b = { run: { id: 'r', times: 3, lines: [{ i: 1, done: true }], extras: [], weigh: { portions: 9 } }, recipe: RECIPE };
  assert.equal(page.batchCostLine(b), '$13.21 · $1.47 a portion', 'only the ticked chicken: 6 lb of 5.7 lb at $12.55, over 9 portions');
  const added = { ...b, run: { ...b.run, extras: [{ id: 'x', name: 'Mushrooms', qty: 8, unit: 'oz' }] } };
  assert.equal(page.batchCostLine(added), '~$15.21 · ~$1.69 a portion', 'with what was added: an estimated $2 of mushrooms');
  assert.equal(page.batchCostLine({ ...b, recipe: null }), '');

  const html = await read('../docs/index.html');
  assert.match(html, /<div class="batch-cost" x-show="weighCostLine" x-cloak x-text="weighCostLine"><\/div>/);
  assert.match(html, /<small class="batch-cost" x-show="batchCostLine\(b\)" x-cloak x-text="batchCostLine\(b\)"><\/small>/);
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.batch-cost \{[^}]*tabular-nums/);
  const sw = await read('../docs/sw.js');
  assert.match(sw, /'\/js\/prices\.js'/, 'precached, so a batch costs out offline');
});

// ---- each ingredient's cost --------------------------------------------------------------------

test('each line says what it cost and which price it came from', () => {
  const cost = prices.batchCost(RECIPE, linesFor({ lines: [] }), [{ id: 'x', name: 'Mushrooms', qty: 8, unit: 'oz' }], LIST);
  const at = (i) => cost.lines.find((l) => l.i === i);
  assert.equal(prices.lineText(at(1)), prices.money(Math.round(12.55 * 6 / 5.7 * 100) / 100), 'the chicken, exact');
  assert.equal(prices.lineText(at(6)), `~${prices.money(3 * 360 / (6 * 28.3495))}`, 'the pesto, on an estimate');
  assert.equal(at(4).kind, 'free', 'water, still found by its line');
  assert.equal(prices.lineText(at(4)), '', 'water shows nothing');
  assert.equal(prices.lineText(at(8)), 'No price');
  assert.equal(prices.lineText(cost.lines.find((l) => l.id === 'x')), '~$2.00', 'an extra keeps its id');
  assert.equal(prices.lineText(undefined), '');
  assert.equal(prices.sourceText(at(1)), 'Chicken Breasts, 5.7 lb · $12.55 · Dec 5');
  assert.equal(prices.sourceText(at(6)), 'Basil Pesto, 6 oz · $3.00 · estimate');
  assert.equal(prices.sourceText({ price: price(9, 'Garlic', null, 0.5, { seen_on: null }) }), 'Garlic · $0.50');
  assert.equal(prices.sourceText(at(8)), '');
});

test('the batch sheet puts each line\'s cost at its right, and names the price when the line is opened', async () => {
  Alpine.store('auth').session = { user: { email: ME } };
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [RECIPE];
  page.priceList = LIST;
  page.openWeigh();
  page.weighing.recipeId = 50;
  page.weighing.times = 3;
  const line = (i) => page.cookLines.find((l) => l.i === i);
  assert.equal(page.lineCost(line(3)), '$6.42', '30 oz of spaghetti at $2.14 a 10 oz box');
  assert.equal(page.lineCost(line(8)), 'No price');
  assert.equal(page.lineCost(line(4)), '');
  assert.equal(page.linePrice(line(3)), 'Priced from Bettergoods Protein & Fiber Spaghetti, 10 oz · $2.14 · Dec 5');
  assert.equal(page.linePrice(line(8)), '', 'no price, nothing to name');
  assert.equal(page.extraCost({ id: 'nope' }), '');
  page.closeWeigh();
  assert.equal(page.lineCost({ i: 3 }), '');
  assert.equal(page.linePrice({ i: 3 }), '');

  const html = await read('../docs/index.html');
  assert.match(html, /<span class="cook-cost" x-show="lineCost\(line\)" x-text="lineCost\(line\)"><\/span>/);
  assert.match(html, /<span class="cook-cost" x-show="extraCost\(x\)" x-text="extraCost\(x\)"><\/span>/);
  assert.match(html, /<small class="plan-hint" x-show="linePrice\(line\)" x-text="linePrice\(line\)"><\/small>/);
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.cook-cost \{[^}]*flex: none[^}]*tabular-nums/);
});
