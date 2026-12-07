/**
 * Food figures that came out wrong: a copied day's label missing most of its
 * rows, a meal at 0 portions stuck at 0, unknowns turning into zeros, a
 * refreshed food mixing per-100 g and per-serving figures, and an amount that
 * drifted just from tapping between grams and calories.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const ME = 'me@example.com';
navigator.onLine = false;

test('copying a day keeps every figure on the label, not just the six on Today', async () => {
  await local.wipe();
  const yogurt = { id: 'f1', name: 'Greek yogurt', serving_qty: 1, serving_unit: 'serving',
    calories: 150, protein_g: 15, carbs_g: 8, fat_g: 6, fiber_g: 0, sodium_mg: 60,
    saturated_fat_g: 4, sugars_g: 7, cholesterol_mg: 25, calcium_mg: 200, potassium_mg: 240 };
  const from = new Date(2026, 7, 10, 12);
  const entry = await food.logFood({ food: yogurt, quantity: 1, ownerEmail: ME, date: from });
  const [copy] = await food.copyDay({ log: [entry], ownerEmail: ME, from, targets: [food.addDays(from, 1)] });
  for (const m of food.MACROS) assert.equal(copy[m], entry[m], m);

  const template = await food.saveDayTemplate({ name: 'Day', log: [entry], ownerEmail: ME, date: from });
  assert.equal(template.items[0].calcium_mg, 200, 'and so does a day template');
});

test('a meal taken to 0 portions comes back when the amounts are put back', () => {
  const items = [
    { food_id: 'a', name: 'Rice', unit: 'g', quantity: 200, calories: 260, protein_g: 5, sodium_mg: null },
    { food_id: 'b', name: 'Chicken', unit: 'g', quantity: 150, calories: 250, protein_g: 46, sodium_mg: 80 },
  ];
  const zeroed = items.map((i) => food.scaleMealItem(i, 0));
  assert.equal(food.mealTotals(zeroed).calories, 0, 'nothing, at zero');
  const back = zeroed.map((i, k) => food.scaleMealItem(i, items[k].quantity));
  assert.equal(food.mealTotals(back).calories, 510);
  assert.equal(back[0].sodium_mg, null, 'unknown stays unknown');
  assert.equal(back[1].sodium_mg, 80);
  assert.equal('per' in back[0], false, 'the kept basis goes once it is used');

  const half = food.scaleMealItem(food.scaleMealItem(items[0], 0), 100);
  assert.equal(half.calories, 130);
});

test('a food refreshed onto a new basis drops the figures the refresh did not bring', () => {
  const old = { serving_qty: 100, serving_unit: 'g', calories: 500, fat_g: 25, saturated_fat_g: 15, sugars_g: 40 };
  const draft = { serving_qty: 1, serving_unit: 'serving', serving_size: 30, serving_size_unit: 'g',
    calories: 150, fat_g: 7.5, saturated_fat_g: null, sugars_g: null };
  const { fields, changes } = food.mergeRefresh(old, draft);
  const merged = { ...old, ...fields };
  assert.equal(merged.fat_g, 7.5);
  assert.equal(merged.saturated_fat_g, null);
  assert.equal(merged.sugars_g, null);
  assert.ok(changes.some((c) => c.key === 'saturated_fat_g' && c.from === 15 && c.to === null));

  // Same basis: a figure the refresh lacks is left alone, as before.
  const same = food.mergeRefresh(old, { serving_qty: 100, serving_unit: 'g', calories: 510 });
  assert.deepEqual(same.fields, { calories: 510 });
});

test('tapping from grams to calories and back leaves the amount where it was', () => {
  const lettuce = { id: 'l', name: 'Lettuce', serving_qty: 100, serving_unit: 'g', calories: 15 };
  const p = Alpine.reactive(components.logPage());
  p.openSheet(lettuce);
  p.sheet.amount = 37;
  const start = p.sheetQuantity;
  p.setSheetLens('kcal');
  assert.equal(p.sheetAmount, 6);
  p.setSheetLens(p.sheetLenses[0].key);
  assert.equal(p.sheetQuantity, start);
  assert.equal(p.sheetAmount, 37);

  // A number typed in the calories box is still taken as typed.
  p.setSheetLens('kcal');
  p.sheet.amount = 30;
  assert.equal(p.sheetQuantity, 200);
});

test('and the same on a logged entry being changed', async () => {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('ui').viewDate = food.toDateOnly(new Date());
  const lettuce = await local.save('foods', { name: 'Lettuce', serving_qty: 100, serving_unit: 'g', calories: 15 }, ME);
  const entry = await food.logFood({ food: lettuce, quantity: 37, unit: 'g', ownerEmail: ME, date: new Date() });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());
  t.openEdit(entry);
  t.setLens('kcal');
  t.setLens(t.editLenses[0].key);
  assert.equal(t.editQuantity, 37);
});
