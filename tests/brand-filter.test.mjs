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
  assert.match(list, /<div class="chips" x-show="activeBrand">\s*<button class="chip is-active" @click="clearBrand\(\)"/);
  assert.match(list, /x-text="`Only \$\{activeBrand\}`"/);
  assert.match(list, /<template x-for="\(r, i\) in onlineResults" :key="i">[\s\S]*?<div class="row">\s*<button class="row-text" @click="chooseOnline\(r\)">/);
  assert.match(list, /<button class="chip brand-chip" x-show="r\.draft\.brand && !activeBrand" x-text="r\.draft\.brand"\s*@click="filterBrand\(r\.draft\.brand\)"/);
  assert.match(list, /<button class="tap" @click="chooseOnline\(r\)" :aria-label="`Choose \$\{r\.draft\.name\}`">/);
  assert.doesNotMatch(list, /<button class="row"/, 'no button inside a button');
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.brand-chip \{[^}]*text-overflow: ellipsis;/);
});
