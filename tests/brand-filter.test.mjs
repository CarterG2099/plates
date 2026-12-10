/**
 * Tapping a search result's brand shows only that brand's foods: browsing a
 * maker without a second search box.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('the same brand however a source spells it, and never a blank one', () => {
  assert.equal(food.sameBrand('Darigold', 'Darigold, Inc.'), true);
  assert.equal(food.sameBrand('GREAT VALUE', 'Great Value'), true);
  assert.equal(food.sameBrand("Bush's", 'Bushs'), true);
  assert.equal(food.sameBrand('Nestlé', 'nestle'), true);
  assert.equal(food.sameBrand('La Costeña', 'LA COSTENA'), true, 'an accent mid-word');
  assert.equal(food.sameBrand('Chipotle', 'Qdoba'), false);
  assert.equal(food.sameBrand('', 'Chipotle'), false);
  assert.equal(food.sameBrand(null, null), false);
  assert.equal(food.sameBrand('!!', '??'), false, 'punctuation alone is no brand');
});

const result = (name, brand, source = 'FatSecret brand') => ({
  draft: { name, brand, calories: 500, protein_g: 1, carbs_g: 1, fat_g: 1, serving_qty: 1, serving_unit: 'serving' },
  missing: [], source,
});
const CHIPOTLE = [
  result('Chicken Burrito Bowl', 'Chipotle'),
  result('Chips & Guacamole', 'CHIPOTLE MEXICAN GRILL'),
  result('Chipotle Peppers in Adobo', 'La Costeña', 'Branded'),
  result('Chipotle Powder', null, 'SR Legacy'),
];

function page(term, results = CHIPOTLE) {
  Alpine.store('auth').session = { user: { email: 'cgividen20@gmail.com' } };
  const p = Alpine.reactive(components.logPage());
  p.term = term;
  p.online = { status: 'done', results, error: '', term, unmatched: [] };
  return p;
}

test('tapping a brand narrows what was searched to that brand, the search left as typed', () => {
  const p = page('burrito bowl');
  p.filterBrand('Chipotle');
  assert.equal(p.term, 'burrito bowl', 'the search is not replaced');
  assert.equal(p.activeBrand, 'Chipotle');
  assert.deepEqual(p.onlineResults.map((r) => r.draft.name), ['Chicken Burrito Bowl', 'Chips & Guacamole'],
    'not another maker\'s chipotle peppers, nor an unbranded one');
});

test('the brand holds while the search changes, until its chip lets it go', () => {
  const p = page('burrito bowl');
  p.filterBrand('Chipotle');
  p.term = 'chips';
  p.online = { status: 'done', results: CHIPOTLE, error: '', term: 'chips', unmatched: [] };
  assert.equal(p.activeBrand, 'Chipotle');
  assert.equal(p.onlineResults.length, 2, 'still only Chipotle');
  p.clearBrand();
  assert.deepEqual([p.term, p.activeBrand], ['chips', null], 'the search stays, the brand goes');
  assert.equal(p.onlineResults.length, 4, 'every brand again');
});

test('with no brand chosen, every result shows', () => {
  const p = page('chipotle');
  assert.equal(p.onlineResults.length, 4);
  assert.equal(page('').clearBrand(), undefined);
});

test('each result has its own brand button beside the food, and the chip to go back', async () => {
  const html = await read('../docs/index.html');
  const saved = html.slice(html.indexOf('<!-- One brand of what was searched'), html.indexOf('<template x-for="item in results"'));
  assert.match(saved, /<div class="chips" x-show="activeBrand">\s*<button class="chip is-active brand-only" @click="clearBrand\(\)"/,
    'above the saved foods, so it shows with no online results');
  assert.match(saved, /x-text="`Only \$\{activeBrand\}`"/);
  const list = html.slice(html.indexOf('<template x-for="(r, i) in onlineResults"'), html.indexOf('<a class="fatsecret-credit" x-show="hasFatSecret(onlineResults)"'));
  assert.match(list, /<div class="row">\s*<button class="row-text" @click="chooseOnline\(r\)">/);
  assert.match(list, /<b x-text="label\(r\.draft\)\.name"><\/b>/);
  assert.match(list, /<button class="chip brand-chip" x-show="label\(r\.draft\)\.brand && !activeBrand" x-text="label\(r\.draft\)\.brand"\s*@click="filterBrand\(label\(r\.draft\)\.brand\)"/);
  assert.match(list, /<button class="tap" @click="chooseOnline\(r\)" :aria-label="`Choose \$\{r\.draft\.name\}`">/);
  assert.doesNotMatch(list, /<button class="row"/, 'no button inside a button');
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.brand-chip \{[^}]*text-overflow: ellipsis;/);
  assert.match(css, /\.brand-only \{[^}]*display: inline-flex;[^}]*white-space: nowrap;/, 'the close mark beside the words');
});

test('a name led by its brand shows without it, the lead as the brand', () => {
  const l = (name, brand) => food.labelOf({ name, brand });
  assert.deepEqual(l('Great value, 1% low fat milk', 'Wal-Mart Stores  Inc.'),
    { name: '1% low fat milk', brand: 'Great Value' }, 'a store brand under its company');
  assert.deepEqual(l('Darigold, Cottage Cheese', 'Darigold, Inc.'), { name: 'Cottage Cheese', brand: 'Darigold' });
  assert.deepEqual(l('Kinder, Chocolate Bar', 'Kinder'), { name: 'Chocolate Bar', brand: 'Kinder' });
  assert.deepEqual(l('Ice Cream', 'Great Value'), { name: 'Ice Cream', brand: 'Great Value' });
  assert.deepEqual(l('Turkey Pepperoni, Turkey', 'Great Value'), { name: 'Turkey Pepperoni, Turkey', brand: 'Great Value' },
    'a comma that isn\'t the brand stays');
  assert.deepEqual(l('Milk, reduced fat, 2%', null), { name: 'Milk, reduced fat, 2%', brand: '' }, 'USDA\'s own order, no brand');
  assert.deepEqual(l('Great Value,', 'Great Value'), { name: 'Great Value,', brand: 'Great Value' }, 'never an empty name');
  assert.deepEqual(l('  Ice Cream ', undefined), { name: 'Ice Cream', brand: '' });
});

test('saved foods show the brand as its own button, and the filter takes them too', async () => {
  await local.wipe();
  const ME = 'me@example.com';
  const base = { serving_qty: 1, serving_unit: 'serving', calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1 };
  await local.save('foods', { ...base, id: 'f1', name: 'Ice Cream', brand: 'Great Value' }, ME);
  await local.save('foods', { ...base, id: 'f2', name: 'Great value, 1% low fat milk', brand: 'Wal-Mart Stores  Inc.' }, ME);
  await local.save('foods', { ...base, id: 'f3', name: 'Great Value Ice Cream Sandwich', brand: 'Blue Bunny' }, ME);
  Alpine.store('auth').session = { user: { email: ME } };
  await Alpine.store('data').refreshCore();
  const p = Alpine.reactive(components.logPage());
  p.term = 'great value';
  assert.equal(p.results.length, 3, 'no brand chosen, all of them');
  p.filterBrand('Great Value');
  assert.deepEqual(p.results.map((f) => f.id).sort(), ['f1', 'f2'], 'the milk filed under Wal-Mart counts, the other maker doesn\'t');
  p.clearBrand();
  assert.equal(p.results.length, 3);

  const html = await read('../docs/index.html');
  const rows = html.slice(html.indexOf('<template x-for="item in results"'), html.indexOf('<template x-if="!results.length && !term'));
  assert.match(rows, /<b x-text="label\(item\)\.name"><\/b>/);
  assert.doesNotMatch(rows, /\(\$\{item\.brand\}\)/, 'no brand in brackets');
  assert.match(rows, /<\/button>\s*<button class="chip brand-chip" x-show="label\(item\)\.brand && !activeBrand" x-text="label\(item\)\.brand"\s*@click="filterBrand\(label\(item\)\.brand\)"/);
});

test('an online result led by its brand shows and filters by that brand', () => {
  const p = page('Great Value', [result('Great value, zesty italian dressing', 'Wal-Mart Stores  Inc.', 'Open Food Facts'), result('Ranch', 'Hidden Valley')]);
  p.filterBrand('Great Value');
  p.online.term = 'Great Value';
  assert.deepEqual(p.onlineResults.map((r) => p.label(r.draft).name), ['zesty italian dressing']);
});

async function mealPage() {
  await local.wipe();
  const ME = 'me@example.com';
  const base = { serving_qty: 1, serving_unit: 'serving', calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1 };
  await local.save('foods', { ...base, id: 'm1', name: 'Great value, 1% low fat milk', brand: 'Wal-Mart Stores  Inc.' }, ME);
  await local.save('foods', { ...base, id: 'm2', name: 'Whole Milk', brand: 'Darigold' }, ME);
  Alpine.store('auth').session = { user: { email: ME } };
  await Alpine.store('data').refreshCore();
  const p = Alpine.reactive(components.logPage());
  p.startMeal();
  p.mealTerm = 'milk';
  p.mealOnline = { status: 'done', term: 'milk', error: '', results: [result('2% Milk', 'Great Value', 'Branded'), result('Milk', 'Horizon', 'Branded')] };
  return p;
}

test('the meal builder narrows its search to a tapped brand, saved and online', async () => {
  const p = await mealPage();
  assert.deepEqual(p.mealChoices.map((f) => f.id).sort(), ['m1', 'm2']);
  assert.equal(p.mealOnlineResults.length, 2);
  p.mealBrand = 'Great Value';
  assert.equal(p.mealTerm, 'milk', 'the search left as typed');
  assert.deepEqual(p.mealChoices.map((f) => f.id), ['m1']);
  assert.deepEqual(p.mealOnlineResults.map((r) => r.draft.name), ['2% Milk']);
  assert.equal(p.activeBrand, null, 'the main search keeps its own');
});

test('the meal builder lets the brand go when an ingredient is added or the meal closes', async () => {
  let p = await mealPage();
  p.mealBrand = 'Great Value';
  p.addIngredient(p.mealChoices[0]);
  assert.equal(p.mealBrand, null);
  for (const leave of [(q) => q.closeMeal(), (q) => q.startMeal(), (q) => q.editMeal({ id: 'c', name: 'Cereal', items: [] })]) {
    p = await mealPage();
    p.mealBrand = 'Great Value';
    leave(p);
    assert.equal(p.mealBrand, null);
  }
});

test('the meal builder and food sheet show the name without its brand, and no brackets', async () => {
  const html = await read('../docs/index.html');
  const meal = html.slice(html.indexOf('placeholder="Add an ingredient…"'), html.indexOf('<a class="fatsecret-credit" x-show="hasFatSecret(mealOnlineResults)"'));
  assert.match(meal, /<div class="chips" x-show="mealBrand">\s*<button class="chip is-active brand-only" @click="mealBrand = null"/);
  assert.match(meal, /<div class="row">\s*<button class="row-text" @click="openIngredient\(choice\)">\s*<b x-text="label\(choice\)\.name"><\/b>/);
  assert.match(meal, /<button class="chip brand-chip" x-show="label\(choice\)\.brand && !mealBrand" x-text="label\(choice\)\.brand"\s*@click="mealBrand = label\(choice\)\.brand"/);
  assert.match(meal, /<button class="tap" @click="addIngredient\(choice\)"/);
  assert.match(meal, /<div class="row">\s*<button class="row-text" @click="openOnlineIngredient\(r\)">\s*<b x-text="label\(r\.draft\)\.name"><\/b>/);
  assert.match(meal, /<button class="chip brand-chip" x-show="label\(r\.draft\)\.brand && !mealBrand" x-text="label\(r\.draft\)\.brand"\s*@click="mealBrand = label\(r\.draft\)\.brand"/);
  assert.match(meal, /<button class="tap" @click="addOnlineIngredient\(r\)"/);
  assert.doesNotMatch(meal, /<button class="row"/, 'no button inside a button');
  assert.doesNotMatch(meal, /`\(\$\{/, 'no brand in brackets');

  const sheet = html.slice(html.indexOf('<template x-if="sheet">'), html.indexOf('<span class="tag-high-protein" x-show="sheetHighProtein">'));
  assert.match(sheet, /<div style="font-weight: 600;" x-text="label\(sheet\.food\)\.name"><\/div>/);
  assert.match(sheet, /<small class="sheet-brand" x-show="label\(sheet\.food\)\.brand" x-text="label\(sheet\.food\)\.brand"><\/small>/);
  assert.doesNotMatch(sheet, /`\(\$\{/, 'no brand in brackets');
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.sheet-brand \{[^}]*display: block;/, 'its own line under the name');
});

test('a chain USDA leads with in capitals is the brand when none is set', () => {
  const l = (name, brand) => food.labelOf({ name, brand });
  assert.deepEqual(l('CHICK-FIL-A, chicken sandwich'), { name: 'chicken sandwich', brand: 'Chick-Fil-A' });
  assert.deepEqual(l('CHICK-FIL-A, Chick-n-Strips'), { name: 'Chick-n-Strips', brand: 'Chick-Fil-A' });
  assert.deepEqual(l('PAPA JOHN\'S 14" Pepperoni Pizza, Original Crust'),
    { name: '14" Pepperoni Pizza, Original Crust', brand: 'Papa John\'s' }, 'two words in capitals, no comma');
  assert.deepEqual(l('KFC, Original Recipe'), { name: 'Original Recipe', brand: 'Kfc' });
  assert.deepEqual(l('KFC, BBQ Wings'), { name: 'BBQ Wings', brand: 'Kfc' }, 'the brand ends at its comma');
  assert.deepEqual(l('BBQ Sauce'), { name: 'BBQ Sauce', brand: '' }, 'one plain word in capitals is just the name');
  assert.deepEqual(l('TRAIL MIX'), { name: 'TRAIL MIX', brand: '' }, 'capitals throughout are the name');
  assert.deepEqual(l('Milk, reduced fat'), { name: 'Milk, reduced fat', brand: '' });
  assert.deepEqual(l('LYTE Blueberry Pomegranate', 'BODYARMOR'), { name: 'LYTE Blueberry Pomegranate', brand: 'BODYARMOR' },
    'a brand already set is left alone');
});

test('a brand takes foods whose name starts with it, whether or not a brand is set', () => {
  assert.equal(food.ofBrand({ name: 'Chick-fil-a Sauce' }, 'Chick-Fil-A'), true);
  assert.equal(food.ofBrand({ name: 'Chick Fil A Sauce' }, 'Chick-Fil-A'), true);
  assert.equal(food.ofBrand({ name: 'CHICK-FIL-A, hash browns' }, 'Chick-Fil-A'), true);
  assert.equal(food.ofBrand({ name: 'Spicy Sandwich', brand: 'Chick-fil-A' }, 'Chick-Fil-A'), true);
  assert.equal(food.ofBrand({ name: 'Chicken Sauce' }, 'Chick-Fil-A'), false);
  assert.equal(food.ofBrand({ name: 'Sauce', brand: 'Raising Cane\'s' }, 'Chick-Fil-A'), false);
  assert.equal(food.ofBrand({ name: 'Anything' }, '!!'), false, 'punctuation alone is no brand');

  const p = page('chick fil a', [
    result('CHICK-FIL-A, chicken sandwich', null, 'SR Legacy'),
    result('Chick-fil-a Sauce', null, 'Open Food Facts'),
    result('Chicken Sandwich', 'Popeyes'),
  ]);
  assert.equal(p.label(p.onlineResults[0].draft).brand, 'Chick-Fil-A', 'the button shows on USDA\'s row');
  p.filterBrand('Chick-Fil-A');
  assert.deepEqual(p.onlineResults.map((r) => r.draft.name), ['CHICK-FIL-A, chicken sandwich', 'Chick-fil-a Sauce']);
});

test('tapping a meal ingredient opens its nutrition, and Add to meal adds the amount chosen there', async () => {
  const p = await mealPage();
  p.openIngredient(p.mealChoices.find((f) => f.id === 'm1'));
  assert.equal(p.sheet.food.id, 'm1');
  assert.equal(p.sheet.forMeal, true);
  assert.equal(p.meal.items.length, 0, 'nothing added just by looking');
  assert.equal(p.sheetMacros.calories, 100);
  p.sheet.amount = 2;
  assert.equal(p.sheetMacros.calories, 200, 'the label follows the amount');
  await p.confirmSheet();
  assert.equal(p.sheet, null);
  assert.deepEqual(p.meal.items.map((i) => [i.food_id, i.quantity, i.unit]), [['m1', 2, 'serving']]);
  assert.equal(p.mealTerm, '', 'the search cleared, as the + does');
  assert.equal(p.mealTotals.calories, 200);
  assert.equal(p.data.log.length, 0, 'nothing logged');
});

test('an online meal ingredient is shown before it is saved, and saved only when added', async () => {
  const p = await mealPage();
  p.openOnlineIngredient(p.mealOnlineResults[0]);
  assert.equal(p.sheet.forMeal, true);
  assert.equal(p.sheet.food.name, '2% Milk');
  assert.equal(p.sheetMacros.calories, 500);
  assert.equal(p.foodsById.size, 2, 'not saved just by looking');
  p.closeSheet();
  assert.equal(p.meal.items.length, 0);
  assert.equal(p.foodsById.size, 2, 'backing out saves nothing');

  p.openOnlineIngredient(p.mealOnlineResults[0]);
  await p.confirmSheet();
  assert.equal(p.meal.items.length, 1);
  const added = p.foodsById.get(p.meal.items[0].food_id);
  assert.equal(added?.name, '2% Milk', 'saved, and the meal points at it');
  assert.equal(p.mealTotals.calories, 500);
  assert.equal(p.data.log.length, 0, 'nothing logged');
});

test('the + on a meal ingredient still adds it in one tap, at its usual amount', async () => {
  const p = await mealPage();
  p.addIngredient(p.mealChoices.find((f) => f.id === 'm2'));
  assert.equal(p.sheet, null);
  assert.deepEqual(p.meal.items.map((i) => [i.food_id, i.quantity]), [['m2', 1]]);
});

test('the food sheet says Add to meal from the meal builder, and Log and Plan only from the logger', async () => {
  const html = await read('../docs/index.html');
  const sheet = html.slice(html.indexOf('<template x-if="sheet">'), html.indexOf('@click="closeSheet()">Cancel</button>'));
  assert.match(sheet, /@click="confirmSheet\(\)" x-show="!\$store\.ui\.choosing && !sheet\?\.forMeal">\s*Log /);
  assert.match(sheet, /@click="confirmSheet\(\)" x-show="sheet\?\.forMeal">\s*Add to meal · <span x-text="Math\.round\(sheetMacros\.calories \?\? 0\)"><\/span> kcal/);
  assert.match(sheet, /x-show="\$store\.ui\.choosing && !sheet\?\.forMeal">Use this one/);
  assert.match(sheet, /@click="confirmSheet\(true\)" x-show="!\$store\.ui\.choosing && !sheet\?\.forMeal">Plan it/);
  // The sheet sits after the meal builder, so it opens over it rather than under.
  assert.ok(html.indexOf('<template x-if="sheet">') > html.indexOf('<template x-if="meal">'));
});

test('from the meal builder the sheet says what is added, not logged', async () => {
  const p = await mealPage();
  p.openIngredient(p.mealChoices.find((f) => f.id === 'm1'));
  p.setSheetLens('kcal');
  assert.equal(p.sheet.lens, 'kcal');
  assert.equal(p.sheetStoredLabel, 'Added as 1 serving');
  p.sheet.forMeal = false;
  assert.match(p.sheetStoredLabel, /^Logged as /);
});
