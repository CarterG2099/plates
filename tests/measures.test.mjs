/**
 * measures.js: how many of a product a list line needs, from the recipe's
 * amount, the size in the product's name, and what an ingredient weighs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
const m = await import('../docs/js/measures.js');

test('a product\'s size is read from its name: volume over weight, then a count', () => {
  assert.deepEqual(m.sizeOf('Great Value Black Beans, 15 oz Can'), { kind: 'g', value: 15 * 28.3495 });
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

test('the same kind of measure is arithmetic: ounces against pounds, cups against fluid ounces, counts against counts', () => {
  assert.deepEqual(m.packagesFor({ key: 'chicken breast', qty: 4, unit: 'lb' }, 'Chicken Breasts, 3 lb'), { count: 2, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'milk', qty: 10, unit: 'cup' }, 'Milk, Half Gallon, 64 fl oz'), { count: 2, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'milk', qty: 8, unit: 'cup' }, 'Milk, Half Gallon, 64 fl oz'), { count: 1, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'tortilla', qty: 12, unit: null }, 'Flour Tortillas, 10 Count'), { count: 2, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'lime', qty: 3, unit: null }, 'Fresh Lime, Each'), { count: 3, need: [] });
});

test('up to 5% over a package still buys one', () => {
  assert.equal(m.packagesFor({ key: 'x', qty: 15.5, unit: 'oz' }, 'X, 15 oz').count, 1);
  assert.equal(m.packagesFor({ key: 'x', qty: 16, unit: 'oz' }, 'X, 15 oz').count, 2);
});

test('different kinds go through what the ingredient weighs', () => {
  // 1½ cups of beans is 258 g; a 15 oz can is 425 g.
  assert.deepEqual(m.packagesFor({ key: 'black bean', qty: 1.5, unit: 'cup' }, 'Black Beans, 15 oz Can'), { count: 1, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'black bean', qty: 3, unit: 'cup' }, 'Black Beans, 15 oz Can'), { count: 2, need: [] });
  // One onion against a 3 lb bag; 10 onions is 1500 g.
  assert.deepEqual(m.packagesFor({ key: 'onion', qty: 1, unit: null }, 'Yellow Onions, 3 lb Bag'), { count: 1, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'onion', qty: 10, unit: null }, 'Yellow Onions, 3 lb Bag'), { count: 2, need: [] });
  // Cloves against bulbs sold each.
  assert.deepEqual(m.packagesFor({ key: 'garlic', qty: 12, unit: 'clove' }, 'Fresh Garlic, Each'), { count: 2, need: [] });
  // Two recipe cans of diced tomato against one big can.
  assert.deepEqual(m.packagesFor({ key: 'diced tomato', qty: 2, unit: 'can' }, 'Diced Tomatoes, 28 oz Can'), { count: 1, need: [] });
});

test('a package, jar, bottle, box or bag in the recipe is one product, whatever its size', () => {
  for (const unit of ['package', 'jar', 'bottle', 'box', 'bag']) {
    assert.deepEqual(m.packagesFor({ key: 'taco seasoning', qty: 2, unit }, 'Taco Seasoning, 1 oz'), { count: 2, need: [] }, unit);
  }
});

test('what nobody knows yet is named, and one is bought meanwhile', () => {
  assert.deepEqual(m.packagesFor({ key: 'quark', qty: 2, unit: 'cup' }, 'Quark, 16 oz'), { count: 1, need: [{ key: 'quark', unit: 'cup' }] });
  assert.deepEqual(m.packagesFor({ key: 'quark', qty: 2, unit: 'slice' }, 'Quark, Each'),
    { count: 1, need: [{ key: 'quark', unit: 'slice' }, { key: 'quark', unit: 'each' }] });
  // Once learned, worked out.
  const learned = [{ ingredient_key: 'quark', unit: 'cup', grams: 240 }];
  assert.deepEqual(m.packagesFor({ key: 'quark', qty: 4, unit: 'cup' }, 'Quark, 16 oz', learned), { count: 3, need: [] });
});

test('no amount, or no size in the name, is one, with nothing to ask', () => {
  assert.deepEqual(m.packagesFor({ key: 'salt', qty: null, unit: null }, 'Salt, 26 oz'), { count: 1, need: [] });
  assert.deepEqual(m.packagesFor({ key: 'broccoli', qty: 4, unit: 'cup' }, 'Fresh Broccoli Crowns'), { count: 1, need: [] });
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
  // Plates' own names for them are these same functions.
  const cook = await import('../docs/js/cook.js');
  const rn = await import('../docs/js/recipe-nutrition.js');
  assert.equal(cook.nutritionKey, m.nutritionKey);
  assert.equal(rn.nutritionKey, m.nutritionKey);
  assert.equal(rn.linesOf, m.nutritionLines);
});

test('the recipes app loads this file from the Plates site: it imports nothing and keeps the names it uses', async () => {
  const src = await (await import('node:fs/promises')).readFile(new URL('../docs/js/measures.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m, 'a browser and an Edge Function must both load it alone');
  for (const name of ['amountOf', 'sizeOf', 'gramsOf', 'gramsPer', 'packagesFor', 'nutritionKey', 'nutritionLines',
    'nutritionOf', 'workOut', 'FIGURES', 'PLACES', 'REFERENCE']) {
    assert.ok(name in m, `${name} is still exported`);
  }
  // Plates' own names for the add-up are these same functions.
  const cook = await import('../docs/js/cook.js');
  const rn = await import('../docs/js/recipe-nutrition.js');
  assert.equal(cook.nutritionOf, m.nutritionOf);
  assert.equal(rn.workOut, m.workOut);
  assert.equal(rn.FIGURES, m.FIGURES);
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
