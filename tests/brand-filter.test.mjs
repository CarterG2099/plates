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

test('tapping a brand searches it and shows only that brand\'s foods', () => {
  const p = page('burrito bowl');
  p.filterBrand('Chipotle');
  assert.equal(p.term, 'Chipotle', 'the search becomes the brand, so every source is asked for it');
  assert.equal(p.activeBrand, 'Chipotle');
  p.online = { status: 'done', results: CHIPOTLE, error: '', term: 'Chipotle', unmatched: [] };
  assert.deepEqual(p.onlineResults.map((r) => r.draft.name), ['Chicken Burrito Bowl', 'Chips & Guacamole'],
    'not another maker\'s chipotle peppers, nor an unbranded one');
});

test('the chip goes back to what was searched, and typing anything else lets the brand go', () => {
  const p = page('burrito bowl');
  p.filterBrand('Chipotle');
  p.clearBrand();
  assert.deepEqual([p.term, p.brandFilter, p.activeBrand], ['burrito bowl', null, null]);

  p.filterBrand('Chipotle');
  p.term = 'Chipotle bowl';
  assert.equal(p.activeBrand, null);
  p.online = { status: 'done', results: CHIPOTLE, error: '', term: 'Chipotle bowl', unmatched: [] };
  assert.equal(p.onlineResults.length, 4, 'every brand again');

  p.term = 'Chipotle';
  assert.equal(p.activeBrand, 'Chipotle', 'back to the brand on its own, the filter holds again');
  p.term = ' Chipotle ';
  assert.equal(p.activeBrand, 'Chipotle', 'spaces round it don\'t count');
});

test('a fresh tap after typing goes back to the newer search', () => {
  const p = page('burrito bowl');
  p.filterBrand('Chipotle');
  p.term = 'guacamole';
  p.filterBrand('Wholly');
  p.clearBrand();
  assert.equal(p.term, 'guacamole');
});

test('with no brand chosen, every result shows', () => {
  const p = page('chipotle');
  assert.equal(p.onlineResults.length, 4);
  assert.equal(page('').clearBrand(), undefined);
});

test('each result has its own brand button beside the food, and the chip to go back', async () => {
  const html = await read('../docs/index.html');
  const list = html.slice(html.indexOf('<!-- Browsing one brand'), html.indexOf('<a class="fatsecret-credit" x-show="hasFatSecret(onlineResults)"'));
  assert.match(list, /<div class="chips" x-show="activeBrand">\s*<button class="chip is-active brand-only" @click="clearBrand\(\)"/);
  assert.match(list, /x-text="`Only \$\{activeBrand\}`"/);
  assert.match(list, /<template x-for="\(r, i\) in onlineResults" :key="i">[\s\S]*?<div class="row">\s*<button class="row-text" @click="chooseOnline\(r\)">/);
  assert.match(list, /<b x-text="label\(r\.draft\)\.name"><\/b>/);
  assert.match(list, /<button class="chip brand-chip" x-show="label\(r\.draft\)\.brand && !activeBrand" x-text="label\(r\.draft\)\.brand"\s*@click="filterBrand\(label\(r\.draft\)\.brand\)"/);
  assert.match(list, /<button class="chip is-active brand-only" @click="clearBrand\(\)"/);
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
