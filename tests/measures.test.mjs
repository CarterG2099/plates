/**
 * measures.js: how many of a product a list line needs, from the recipe's
 * amount, the size in the product's name, and what an ingredient weighs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
const m = await import('../docs/js/measures.js');
/** packagesFor's count and needs, the shopping list's half of it; `ratio` has its own test. */
const counted = (...a) => { const { ratio, ...rest } = m.packagesFor(...a); return rest; };

test('a product\'s size is read from its name: volume over weight, then a count', () => {
  assert.deepEqual(m.sizeOf('Great Value Black Beans, 15 oz Can'), { kind: 'g', value: 15 * 28.3495 });
  // Sizes the recipes app's costs found misread (2026-12-07).
  const g = (t) => Math.round(m.sizeOf(t)?.value);
  assert.equal(g('Milk, 1/2 gal'), 1893, 'a fraction is a fraction, not 2 gallons');
  assert.equal(g('Milk ½ gal'), 1893);
  assert.equal(g('Butter 1/2 lb'), 227);
  assert.equal(g('Spinach 1 1/2 lb'), 680);
  assert.equal(g('Chicken 1½ lb'), 680);
  assert.equal(g('Soda 2 x 12 oz'), 680, 'a multipack is all of it');
  assert.equal(g('Beef 1 lb 8 oz'), 680, 'pounds and ounces together');
  assert.equal(g('Potatoes 3-lb bag'), 1361);
  assert.deepEqual(m.sizeOf('Eggs 1 doz'), { kind: 'count', value: 12, unit: 'each' });
  assert.equal(m.sizeOf('Great Value Milk 1% Low-fat, Half Gallon, 64 fl oz').kind, 'ml');
  assert.equal(Math.round(m.sizeOf('Great Value Milk 1% Low-fat, Half Gallon, 64 fl oz').value), 1893);
  assert.equal(Math.round(m.sizeOf('Great Value Milk, Fat Free, Half Gallon').value), 1893);
  assert.equal(Math.round(m.sizeOf('Whole Milk, 1 Gallon').value), 3785);
  assert.deepEqual(m.sizeOf('Chicken Breasts, 3 lb'), { kind: 'g', value: 3 * 453.592 });
  assert.deepEqual(m.sizeOf('Taco Seasoning Mix, Original, 1 oz'), { kind: 'g', value: 28.3495 });
  assert.deepEqual(m.sizeOf('Pudding Mix, 4 Servings,1.70 oz Box'), { kind: 'g', value: 1.7 * 28.3495 });
  assert.deepEqual(m.sizeOf('Olive Oil, 500 ml'), { kind: 'ml', value: 500 });
  assert.deepEqual(m.sizeOf('Flour Tortillas, 10 Count'), { kind: 'count', value: 10, unit: 'each' });
  assert.deepEqual(m.sizeOf('Fresh Banana, Each'), { kind: 'count', value: 1, unit: 'each' });
  assert.deepEqual(m.sizeOf('Fresh Cilantro Bunch'), { kind: 'count', value: 1, unit: 'bunch' });
  assert.equal(m.sizeOf('Fresh Whole Green Broccoli Crowns'), null);
  assert.equal(m.sizeOf(''), null);
});

test('an amount is grams, millilitres, or a count of its unit; no unit is a count of each', () => {
  assert.deepEqual(m.amountOf(2, 'lb'), { kind: 'g', value: 2 * 453.592 });
  assert.deepEqual(m.amountOf(1, 'cup'), { kind: 'ml', value: 236.588 });
  assert.deepEqual(m.amountOf(3, null), { kind: 'count', value: 3, unit: 'each' });
  assert.deepEqual(m.amountOf(2, 'clove'), { kind: 'count', value: 2, unit: 'clove' });
  assert.equal(m.amountOf(null, 'cup'), null);
});

test('what a unit weighs: learned first, then the reference, then its last words, then a 15 oz can', () => {
  assert.equal(m.gramsPer('black bean', 'cup'), 172);
  assert.equal(m.gramsPer('fire-roasted diced tomato', 'cup'), 240, 'the exact key');
  assert.equal(m.gramsPer('organic diced tomato', 'cup'), 240, 'its last words');
  assert.equal(m.gramsPer('smoky chipotle black bean', 'cup'), 172);
  assert.equal(m.gramsPer('black bean', 'cup', [{ ingredient_key: 'black bean', unit: 'cup', grams: 180 }]), 180);
  assert.equal(m.gramsPer('black bean', 'cup', [{ ingredient_key: 'black bean', unit: 'cup', grams: 180, deleted_at: 'x' }]), 172);
  assert.equal(m.gramsPer('quark', 'can'), 425);
  assert.equal(m.gramsPer('quark', 'cup'), null);
  assert.equal(m.gramsPer('Garlic', 'clove'), 5, 'keys compare in lower case');
});

test('a multipack holds its size that many times, and a dozen is twelve', () => {
  assert.equal(Math.round(m.sizeOf('LaCroix Sparkling Water, 12 fl oz, 8 Pack').value), Math.round(12 * 29.5735 * 8));
  assert.deepEqual(m.sizeOf('Granola Bars, 1.2 oz, 6 pk'), { kind: 'g', value: 1.2 * 28.3495 * 6 });
  assert.deepEqual(m.sizeOf('Chicken Breasts, 3 lb, 4 Count'), { kind: 'g', value: 3 * 453.592 }, 'a count of pieces is not a multipack');
  assert.deepEqual(m.sizeOf('Great Value Large White Eggs, 1 Dozen'), { kind: 'count', value: 12, unit: 'each' });
  assert.deepEqual(m.sizeOf('Large Eggs, 2 dozen'), { kind: 'count', value: 24, unit: 'each' });
  assert.deepEqual(m.sizeOf('Eggs, Dozen'), { kind: 'count', value: 12, unit: 'each' });
  assert.equal(m.packagesFor({ key: 'egg', qty: 18, unit: null }, 'Large Eggs, 1 Dozen').count, 2);
});

test('a weight is found for a plural, an accented or a cooked name', () => {
  assert.equal(m.gramsPer('onions', 'each'), 150);
  assert.equal(m.gramsPer('eggs', 'each'), 50);
  assert.equal(m.gramsPer('green onions', 'each'), 15, 'the last word made singular');
  assert.equal(m.gramsPer('cherry tomatoes', 'each'), 17);
  assert.equal(m.gramsPer('fresh raspberries', 'cup'), 123);
  assert.equal(m.gramsPer('old-fashioned oats', 'cup'), 81);
  assert.equal(m.gramsPer('brussels sprouts', 'each'), 19, 'only the last word: brussels stays');
  assert.equal(m.gramsPer('jalapeño', 'each'), 14, 'accents dropped');
  assert.equal(m.gramsPer('cooked white rice', 'cup'), 158);
  assert.equal(m.gramsPer('cooked jasmine rice', 'cup'), 158, 'a cooked one finds cooked rice before dry jasmine rice');
  assert.equal(m.gramsPer('jasmine rice', 'cup'), 185, 'dry unless it says cooked');
  assert.equal(m.gramsPer('cooked chicken', 'cup'), 140, 'and the plain entry when there is no cooked one');
  assert.equal(m.gramsPer('lemon zest', 'each'), 2);
  assert.equal(m.gramsPer('eggs', 'each', [{ ingredient_key: 'eggs', unit: 'each', grams: 60 }]), 60, 'what was learned still wins');
  assert.equal(m.gramsOf(3, null, 'Eggs').grams, 150);
});

test('the same kind of measure is arithmetic: ounces against pounds, cups against fluid ounces, counts against counts', () => {
  assert.deepEqual(counted({ key: 'chicken breast', qty: 4, unit: 'lb' }, 'Chicken Breasts, 3 lb'), { count: 2, need: [] });
  assert.deepEqual(counted({ key: 'milk', qty: 10, unit: 'cup' }, 'Milk, Half Gallon, 64 fl oz'), { count: 2, need: [] });
  assert.deepEqual(counted({ key: 'milk', qty: 8, unit: 'cup' }, 'Milk, Half Gallon, 64 fl oz'), { count: 1, need: [] });
  assert.deepEqual(counted({ key: 'tortilla', qty: 12, unit: null }, 'Flour Tortillas, 10 Count'), { count: 2, need: [] });
  assert.deepEqual(counted({ key: 'lime', qty: 3, unit: null }, 'Fresh Lime, Each'), { count: 3, need: [] });
});

test('up to 5% over a package still buys one', () => {
  assert.equal(m.packagesFor({ key: 'x', qty: 15.5, unit: 'oz' }, 'X, 15 oz').count, 1);
  assert.equal(m.packagesFor({ key: 'x', qty: 16, unit: 'oz' }, 'X, 15 oz').count, 2);
});

test('different kinds go through what the ingredient weighs', () => {
  // 1½ cups of beans is 258 g; a 15 oz can is 425 g.
  assert.deepEqual(counted({ key: 'black bean', qty: 1.5, unit: 'cup' }, 'Black Beans, 15 oz Can'), { count: 1, need: [] });
  assert.deepEqual(counted({ key: 'black bean', qty: 3, unit: 'cup' }, 'Black Beans, 15 oz Can'), { count: 2, need: [] });
  // One onion against a 3 lb bag; 10 onions is 1500 g.
  assert.deepEqual(counted({ key: 'onion', qty: 1, unit: null }, 'Yellow Onions, 3 lb Bag'), { count: 1, need: [] });
  assert.deepEqual(counted({ key: 'onion', qty: 10, unit: null }, 'Yellow Onions, 3 lb Bag'), { count: 2, need: [] });
  // Cloves against bulbs sold each.
  assert.deepEqual(counted({ key: 'garlic', qty: 12, unit: 'clove' }, 'Fresh Garlic, Each'), { count: 2, need: [] });
  // Two recipe cans of diced tomato against one big can.
  assert.deepEqual(counted({ key: 'diced tomato', qty: 2, unit: 'can' }, 'Diced Tomatoes, 28 oz Can'), { count: 1, need: [] });
});

test('a package, jar, bottle, box or bag in the recipe is one product, whatever its size', () => {
  for (const unit of ['package', 'jar', 'bottle', 'box', 'bag']) {
    assert.deepEqual(counted({ key: 'taco seasoning', qty: 2, unit }, 'Taco Seasoning, 1 oz'), { count: 2, need: [] }, unit);
  }
});

test('what nobody knows yet is named, and one is bought meanwhile', () => {
  assert.deepEqual(counted({ key: 'quark', qty: 2, unit: 'cup' }, 'Quark, 16 oz'), { count: 1, need: [{ key: 'quark', unit: 'cup' }] });
  assert.deepEqual(counted({ key: 'quark', qty: 2, unit: 'slice' }, 'Quark, Each'),
    { count: 1, need: [{ key: 'quark', unit: 'slice' }, { key: 'quark', unit: 'each' }] });
  // Once learned, worked out.
  const learned = [{ ingredient_key: 'quark', unit: 'cup', grams: 240 }];
  assert.deepEqual(counted({ key: 'quark', qty: 4, unit: 'cup' }, 'Quark, 16 oz', learned), { count: 3, need: [] });
});

test('ratio is the packages a line takes before rounding up, what it costs; null where the count is a guess', () => {
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b} ${msg ?? ''}`);
  near(m.packagesFor({ key: 'chicken breast', qty: 4, unit: 'lb' }, 'Chicken Breasts, 3 lb').ratio, 4 / 3);
  near(m.packagesFor({ key: 'x', qty: 15.5, unit: 'oz' }, 'X, 15 oz').ratio, 15.5 / 15, 'the slack only rounds the count');
  // 1½ cups of beans, 258 g, of a 425 g can.
  near(m.packagesFor({ key: 'black bean', qty: 1.5, unit: 'cup' }, 'Black Beans, 15 oz Can').ratio, 258 / (15 * 28.3495));
  assert.equal(m.packagesFor({ key: 'taco seasoning', qty: 2, unit: 'package' }, 'Taco Seasoning, 1 oz').ratio, 2);
  assert.equal(m.packagesFor({ key: 'quark', qty: 2, unit: 'cup' }, 'Quark, 16 oz').ratio, null);
  assert.equal(m.packagesFor({ key: 'salt', qty: null, unit: null }, 'Salt, 26 oz').ratio, null);
  assert.equal(m.packagesFor({ key: 'broccoli', qty: 4, unit: 'cup' }, 'Fresh Broccoli Crowns').ratio, null);
});

test('no amount, or no size in the name, is one, with nothing to ask', () => {
  assert.deepEqual(counted({ key: 'salt', qty: null, unit: null }, 'Salt, 26 oz'), { count: 1, need: [] });
  assert.deepEqual(counted({ key: 'broccoli', qty: 4, unit: 'cup' }, 'Fresh Broccoli Crowns'), { count: 1, need: [] });
});

test('every reference weight is a positive number for a unit that can be learned', () => {
  for (const [key, units] of Object.entries(m.REFERENCE)) {
    assert.equal(key, key.toLowerCase().trim(), key);
    for (const [unit, grams] of Object.entries(units)) {
      assert.ok(m.LEARNABLE.includes(unit), `${key}: ${unit}`);
      assert.ok(grams > 0 && grams < 5000, `${key}: ${unit} ${grams}`);
    }
  }
  assert.ok(Object.keys(m.REFERENCE).length >= 150);
});

// ---- shared with the recipes app -------------------------------------------------

test('a recipe\'s lines and their nutrition keys are read here, where the recipes app reads them too', async () => {
  const recipe = {
    ingredient_items: [
      { qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' }, name: 'Great Northern Beans' },
      { qty: null, unit: null, name: '' },
      { qty: 1, unit: 'can', name: 'diced green chile' },
      { qty: null, unit: null, name: 'salt' },
    ],
  };
  assert.deepEqual(m.nutritionLines(recipe), [
    { i: 0, name: 'Great Northern Beans', key: 'great northern beans', nutritionKey: 'canned great northern beans', qty: 30, unit: 'oz' },
    { i: 2, name: 'diced green chile', key: 'diced green chile', nutritionKey: 'canned diced green chile', qty: 1, unit: 'can' },
    { i: 3, name: 'salt', key: 'salt', nutritionKey: 'salt', qty: null, unit: null },
  ]);
  assert.deepEqual(m.nutritionLines({ title: 'Unread' }), []);
  assert.equal(m.nutritionKey('Canned  Corn', 'can'), 'canned corn');
  // Plates reads lines the same way: the cook record and the shopping list.
  const cook = await import('../docs/js/cook.js');
  const grocery = await import('../docs/js/grocery.js');
  assert.deepEqual(cook.linesOf(recipe, 1, null).map((l) => [l.i, l.key, l.nutritionKey, l.qty, l.unit]),
    m.nutritionLines(recipe).map((l) => [l.i, l.key, l.nutritionKey, l.qty, l.unit]));
  assert.deepEqual(grocery.itemsOf(recipe).map((l) => [l.key, l.qty, l.unit]), m.nutritionLines(recipe).map((l) => [l.key, l.qty, l.unit]));
});

test('the recipes app loads this file from the Plates site: it imports nothing and keeps the names it uses', async () => {
  const src = await (await import('node:fs/promises')).readFile(new URL('../docs/js/measures.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m, 'a browser and an Edge Function must both load it alone');
  for (const name of ['amountOf', 'sizeOf', 'gramsOf', 'gramsPer', 'packagesFor', 'nutritionKey', 'nutritionLines',
    'nutritionOf', 'workOut', 'FIGURES', 'PLACES', 'REFERENCE', 'MASS', 'VOLUME', 'LEARNABLE', 'PACKAGES',
    'ingredientKey', 'lineAmount', 'singular', 'uniqueNeeds']) {
    assert.ok(name in m, `${name} is still exported`);
  }
});

test('the shapes the recipes app reads stay what it reads', () => {
  // costs.js: amounts and sizes are {kind, value, unit?} in grams, millilitres or a count.
  assert.deepEqual(m.amountOf(2, 'lb'), { kind: 'g', value: 2 * 453.592 });
  assert.deepEqual(m.amountOf(1, 'cup'), { kind: 'ml', value: 236.588 });
  assert.deepEqual(m.amountOf(3, null), { kind: 'count', value: 3, unit: 'each' });
  assert.deepEqual(m.sizeOf('Milk, 64 fl oz'), { kind: 'ml', value: 64 * 29.5735 });
  // costs.js weighs a volume in millilitres, as a cup's worth.
  assert.deepEqual(m.gramsOf(236.588, 'ml', 'milk'), { grams: 244 });
  assert.deepEqual(m.gramsOf(1, 'cup', 'quark'), { need: 'cup' });
  assert.deepEqual(m.gramsOf(null, 'cup', 'milk'), { grams: null });
  // costs.js prices a line as price × ratio.
  assert.deepEqual(Object.keys(m.packagesFor({ key: 'x', qty: 1, unit: 'lb' }, 'X, 1 lb')).sort(), ['count', 'need', 'ratio']);
  assert.ok(m.PACKAGES instanceof Set && m.PACKAGES.has('jar'));
  // costs.js and plates-cook.js key and size lines with these.
  assert.equal(m.ingredientKey('  Black   Beans '), 'black beans');
  assert.deepEqual(m.lineAmount({ qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' } }), { qty: 30, unit: 'oz' });
  assert.deepEqual(m.lineAmount({ qty: 2, unit: 'can' }), { qty: 2, unit: 'can' });
  assert.deepEqual(m.lineAmount({ qty: null, unit: null, size: { qty: 15, unit: 'oz' } }), { qty: null, unit: null });
  // After a weight or volume the brackets restate the whole amount.
  assert.deepEqual(m.lineAmount({ qty: 2, unit: 'lb', size: { qty: 907, unit: 'g' } }), { qty: 907, unit: 'g' });
  assert.deepEqual(m.lineAmount({ qty: 0.333, unit: 'cup', size: { qty: 33, unit: 'g' } }), { qty: 33, unit: 'g' });
  assert.deepEqual(m.lineAmount({ qty: 0.75, unit: 'cup', size: { qty: 180, unit: 'ml' } }), { qty: 180, unit: 'ml' });
  // estimate-nutrition and recipe.js read workOut's result and lines by these names.
  const w = m.workOut({ servings_count: 1, ingredient_items: [{ qty: 1, unit: 'cup', name: 'quark' }] }, [], []);
  assert.deepEqual(Object.keys(w).sort(), ['complete', 'gramsPerServing', 'labelPerServing', 'lines', 'missing', 'needNutrition', 'needWeights', 'perServing']);
  assert.deepEqual(Object.keys(w.lines[0]).sort(), ['calories', 'counted', 'grams', 'i', 'key', 'name', 'nutritionKey', 'qty', 'unit', 'waiting']);
  assert.deepEqual(w.needWeights, [{ key: 'quark', name: 'quark', unit: 'cup' }]);
  // The reference rows it passes in (lookup-usda's reference mode) are read by these fields.
  const row = { ingredient_key: 'quark', fdc_id: '1', usda_name: 'Quark', per100: { calories: 100 }, source: 'usda', updated_at: '1' };
  assert.equal(m.nutritionOf('quark', [row]), row);
  assert.equal(m.gramsPer('quark', 'cup', [{ ingredient_key: 'quark', unit: 'cup', grams: 240, updated_at: '1' }]), 240);
});

test('a figure one counted line\'s match doesn\'t give is unknown, not the rest added up as if it were zero', () => {
  const recipe = {
    servings_count: 1,
    ingredient_items: [{ qty: 100, unit: 'g', name: 'oats' }, { qty: 100, unit: 'g', name: 'bar' }, { qty: null, unit: null, name: 'salt' }],
  };
  const all = { calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 10, sodium_mg: 6 };
  const nutrition = [
    { ingredient_key: 'oats', usda_name: 'Oats', per100: all },
    { ingredient_key: 'bar', usda_name: 'Bar', per100: { ...all, fiber_g: null } },
    { ingredient_key: 'salt', usda_name: 'Salt', per100: { calories: 0 } },
  ];
  const w = m.workOut(recipe, nutrition, []);
  assert.equal(w.complete, true, 'still complete: the rest is known');
  assert.deepEqual(w.perServing, { calories: 200, protein_g: 2, carbs_g: 2, fat_g: 2, fiber_g: null, sodium_mg: 12 });
  assert.equal(m.workOut({ ...recipe, ingredient_items: recipe.ingredient_items.slice(0, 1) }, nutrition, []).perServing.fiber_g, 10,
    'and known when every line gives it');
});

test('the rest of a label adds up apart from the six a recipe stores, unknown where any line lacks it', () => {
  const recipe = {
    servings_count: 2,
    ingredient_items: [{ qty: 200, unit: 'g', name: 'beef' }, { qty: 100, unit: 'g', name: 'pepper' }, { qty: null, unit: null, name: 'salt' }],
  };
  const label = (extra) => ({ ...Object.fromEntries(m.LABEL_FIGURES.map((f) => [f, 1])), ...extra });
  const six = { calories: 100, protein_g: 10, carbs_g: 1, fat_g: 5, fiber_g: 0, sodium_mg: 50 };
  const nutrition = [
    { ingredient_key: 'beef', usda_name: 'Beef', per100: { ...six, ...label({ saturated_fat_g: 3, cholesterol_mg: 70, iron_mg: 2.6, trans_fat_g: 0.33 }) } },
    { ingredient_key: 'pepper', usda_name: 'Pepper', per100: { ...six, ...label({ saturated_fat_g: 0, cholesterol_mg: 0, iron_mg: 0.4, trans_fat_g: null, added_sugars_g: null }) } },
  ];
  const w = m.workOut(recipe, nutrition, []);
  assert.equal(w.complete, true);
  assert.deepEqual(w.perServing, { calories: 150, protein_g: 15, carbs_g: 1.5, fat_g: 7.5, fiber_g: 0, sodium_mg: 75 },
    'the six are what they were');
  assert.deepEqual(Object.keys(w.labelPerServing), m.LABEL_FIGURES);
  assert.equal(w.labelPerServing.saturated_fat_g, 3, '6 g of the beef over 2 servings');
  assert.equal(w.labelPerServing.cholesterol_mg, 70);
  assert.equal(w.labelPerServing.iron_mg, 2.8, '5.2 + 0.4 over 2, to a tenth');
  assert.equal(w.labelPerServing.trans_fat_g, null, 'the pepper never said, so not 0.3');
  assert.equal(w.labelPerServing.added_sugars_g, 1, 'a USDA match with no added sugar figure has none: the beef\'s 2 g over 2');
  assert.equal(w.labelPerServing.sugars_g, 1.5);
  assert.equal(w.gramsPerServing, 150, '300 g raw over 2 servings; salt with no amount weighs nothing');

  assert.deepEqual(Object.keys(m.LABEL_PLACES).sort(), [...m.LABEL_FIGURES].sort(), 'every label figure has its places');
  assert.ok(!m.LABEL_FIGURES.some((f) => m.FIGURES.includes(f)), 'none repeats the six');

  const short = m.workOut(recipe, nutrition.slice(0, 1), []);
  assert.equal(short.complete, false);
  assert.equal(short.labelPerServing, null, 'nothing until every line is worked out');
  assert.equal(short.gramsPerServing, null);
  const unknown = m.workOut({ ...recipe, servings_count: null }, nutrition, []);
  assert.equal(unknown.gramsPerServing, null, 'no servings, no per serving');
});

test('added sugar a USDA reference food never lists counts as none; a store product that never said stays unknown', () => {
  const recipe = { servings_count: 1, ingredient_items: [{ qty: 100, unit: 'g', name: 'onion' }, { qty: 100, unit: 'g', name: 'ketchup' }] };
  const usda = (key) => ({ ingredient_key: key, usda_name: key, per100: { calories: 40, sugars_g: 4 } });
  const onion = { ...usda('onion'), source: 'usda' };
  const legacy = usda('onion');   // kept before matches recorded a source: USDA
  const labelled = { ingredient_key: 'ketchup', usda_name: 'Ketchup', source: 'fatsecret', per100: { calories: 100, added_sugars_g: 20 } };
  const unsaid = { ...labelled, per100: { calories: 100, added_sugars_g: null } };

  assert.equal(m.workOut(recipe, [onion, labelled], []).labelPerServing.added_sugars_g, 20, 'onion 0 plus the label\'s 20');
  assert.equal(m.workOut(recipe, [legacy, labelled], []).labelPerServing.added_sugars_g, 20, 'no source is USDA');
  assert.equal(m.workOut(recipe, [onion, unsaid], []).labelPerServing.added_sugars_g, null,
    'a store product whose label never said is not assumed to have none');
  assert.equal(m.workOut(recipe, [onion, { ...labelled, source: 'usda', per100: { calories: 100, added_sugars_g: 22.5 } }], []).labelPerServing.added_sugars_g,
    22.5, 'a USDA figure that is there is used as it is');
  assert.equal(m.workOut(recipe, [onion, labelled], []).labelPerServing.trans_fat_g, null, 'only added sugar is assumed, nothing else');
});

test('where two people kept a weight or a match for the same thing, the newest wins in any order', () => {
  const old = { ingredient_key: 'black bean', unit: 'cup', grams: 170, updated_at: '2026-12-01T00:00:00Z' };
  const recent = { ingredient_key: 'black bean', unit: 'cup', grams: 180, updated_at: '2026-12-03T00:00:00Z' };
  const gone = { ingredient_key: 'black bean', unit: 'cup', grams: 999, updated_at: '2026-12-04T00:00:00Z', deleted_at: 'x' };
  assert.equal(m.gramsPer('black bean', 'cup', [old, recent, gone]), 180);
  assert.equal(m.gramsPer('black bean', 'cup', [gone, recent, old]), 180, 'the same whichever order the rows came in');

  const a = { ingredient_key: 'onion', usda_name: 'Onions, raw', updated_at: '2026-12-01T00:00:00Z', per100: {} };
  const b = { ingredient_key: 'onion', usda_name: 'Onions, sweet, raw', updated_at: '2026-12-02T00:00:00Z', per100: {} };
  assert.equal(m.nutritionOf('Onion ', [a, b]).usda_name, 'Onions, sweet, raw');
  assert.equal(m.nutritionOf('onion', [b, a]).usda_name, 'Onions, sweet, raw');
});

test('a recipe adds up from the shared rows alone, the same arithmetic both apps run', () => {
  const recipe = {
    servings_count: 2,
    ingredient_items: [
      { qty: 1, unit: 'cup', name: 'Black Beans' },
      { qty: 100, unit: 'g', name: 'Rice' },
      { qty: null, unit: null, name: 'salt' },
    ],
  };
  const nutrition = [
    { ingredient_key: 'black beans', usda_name: 'Beans, black', per100: { calories: 100, protein_g: 8 }, updated_at: '1' },
    { ingredient_key: 'rice', usda_name: 'Rice, white', per100: { calories: 130, protein_g: 2.5 }, source: 'fatsecret', updated_at: '1' },
  ];
  const learned = [{ ingredient_key: 'black beans', unit: 'cup', grams: 200, updated_at: '1' }];
  const w = m.workOut(recipe, nutrition, learned);
  assert.equal(w.complete, true);
  assert.deepEqual(w.perServing, { calories: 165, protein_g: 9.3, carbs_g: null, fat_g: null, fiber_g: null, sodium_mg: null });
  assert.deepEqual(w.lines.map((l) => [l.name, l.grams, l.calories, l.source ?? null]),
    [['Black Beans', 200, 200, 'usda'], ['Rice', 100, 130, 'fatsecret'], ['salt', null, null, null]]);

  const short = m.workOut(recipe, nutrition.slice(1), learned);
  assert.equal(short.complete, false);
  assert.deepEqual(short.needNutrition, ['black beans']);
  assert.deepEqual(short.missing, ['one ingredient still to look up']);
});

test('a line whose match never gave calories shows them as unknown, not 0 kcal', () => {
  const recipe = { servings_count: 2, ingredient_items: [{ qty: 100, unit: 'g', name: 'mystery' }] };
  const res = m.workOut(recipe, [{ ingredient_key: 'mystery', usda_name: 'Mystery', per100: { calories: null, protein_g: 5 } }]);
  assert.equal(res.lines[0].calories, null);
  assert.equal(res.perServing.calories, null);
  assert.equal(res.perServing.protein_g, 2.5);
});
