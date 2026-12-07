/**
 * Two taps on a save button before the first finishes. Each of these closes its
 * sheet only after the write, so the second tap used to run the write again.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';
const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const ME = 'me@example.com';
navigator.onLine = false;
const live = async (t) => (await local.all(t)).filter((r) => !r.deleted_at);

async function setup() {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('ui').viewDate = food.toDateOnly(new Date());
  const oats = await local.save('foods', { name: 'Oats', serving_qty: 1, serving_unit: 'serving', calories: 150, protein_g: 5, carbs_g: 27, fat_g: 3 }, ME);
  await Alpine.store('data').refreshCore();
  return oats;
}

test('Add on the food sheet, tapped twice, logs the food once', async () => {
  const oats = await setup();
  const p = Alpine.reactive(components.logPage());
  p.openSheet(oats);
  await Promise.all([p.confirmSheet(), p.confirmSheet()]);
  assert.equal((await live('food_log')).length, 1, 'expected one entry');
});

test('Copy this day forward, tapped twice, copies each entry once', async () => {
  const oats = await setup();
  await food.logFood({ food: oats, quantity: 1, unit: 'serving', ownerEmail: ME, date: Alpine.store('ui').date });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());
  t.copyCount = 1; t.openPrep('copy');
  await Promise.all([t.copyForward(), t.copyForward()]);
  assert.equal((await live('food_log')).length, 2, 'expected the original plus one copy');
});

test('A day template, tapped twice, is added once', async () => {
  const oats = await setup();
  await food.logFood({ food: oats, quantity: 1, unit: 'serving', ownerEmail: ME, date: Alpine.store('ui').date });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());
  t.templateName = 'Day A'; await t.saveAsTemplate();
  const tpl = t.templates[0];
  t.openPrep('apply');
  await Promise.all([t.applyTemplate(tpl), t.applyTemplate(tpl)]);
  assert.equal((await live('food_log')).length, 2, 'expected the original plus one applied');
});

test('after a save finishes, the next one goes through', async () => {
  const oats = await setup();
  const p = Alpine.reactive(components.logPage());
  p.openSheet(oats);
  await p.confirmSheet();
  p.openSheet(oats);
  await p.confirmSheet();
  assert.equal((await live('food_log')).length, 2);
});
