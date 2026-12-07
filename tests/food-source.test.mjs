/**
 * The line at the foot of a food's label saying where its figures came from,
 * on the sheet you log it from and on a logged entry's sheet.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const ME = 'me@example.com';
const HER = 'her@example.com';
const MEMBERS = [{ email: ME, display_name: 'Carter' }, { email: HER, display_name: 'Aana' }];
navigator.onLine = false;

test('each source says itself', () => {
  const say = (f) => food.sourceLabel({ name: 'x', owner_email: ME, ...f }, MEMBERS, ME);
  assert.equal(say({ source: 'usda' }), 'From USDA');
  assert.equal(say({ source: 'fatsecret' }), 'From FatSecret');
  assert.equal(say({ source: 'off' }), 'From Open Food Facts');
  assert.equal(say({ source: 'label_photo' }), 'Read from a label photo');
  assert.equal(say({ source: 'recipe' }), 'From a recipe');
  assert.equal(say({ source: 'manual', brand: 'Batch · Dec 3' }), 'A cooked batch');
  assert.equal(say({ source: 'manual' }), 'Added by hand by you');
  assert.equal(say({ source: null }), 'Added by hand by you', 'a row from before the column was typed in');
  assert.equal(say({ source: 'manual', owner_email: HER }), 'Added by hand by Aana');
  assert.equal(food.sourceLabel({ source: 'manual', owner_email: 'gone@example.com' }, MEMBERS, ME), 'Added by hand by gone');
  assert.equal(food.sourceLabel(null, MEMBERS, ME), '', 'an entry whose food is gone says nothing');
});

async function setup() {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('auth').members = MEMBERS;
  Alpine.store('ui').viewDate = food.toDateOnly(new Date());
}

test('the logging sheet shows the food\'s source', async () => {
  await setup();
  const milk = await local.save('foods', { name: 'Milk', source: 'usda', serving_qty: 1, serving_unit: 'cup', calories: 120 }, ME);
  await Alpine.store('data').refreshCore();
  const p = Alpine.reactive(components.logPage());
  p.openSheet(milk);
  assert.equal(p.sheetSource, 'From USDA');
});

test('a logged entry\'s sheet shows its food\'s source, and who typed it in', async () => {
  await setup();
  const stew = await local.save('foods', { name: 'Stew', source: 'manual', serving_qty: 1, serving_unit: 'serving', calories: 300 }, HER);
  const entry = await food.logFood({ food: stew, quantity: 1, unit: 'serving', ownerEmail: ME, date: new Date() });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());
  t.openEdit(entry);
  assert.equal(t.editSource, 'Added by hand by Aana');
});

test('both labels end with the line', async () => {
  const html = await readFile(fileURLToPath(new URL('../docs/index.html', import.meta.url)), 'utf8');
  assert.match(html, /x-text="editSource"/);
  assert.match(html, /x-text="sheetSource"/);
});
