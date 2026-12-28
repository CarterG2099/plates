/**
 * The + and − beside an amount land on round numbers. A portion logged as
 * 0.64 servings used to step to 0.89 and 1.14; it now goes to 0.75 or 0.5,
 * and whole steps from there.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');

const ME = 'me@example.com';
const CHILI = {
  id: 'step-chili', name: 'Chili', serving_qty: 1, serving_unit: 'serving', serving_size: 400, serving_size_unit: 'g',
  calories: 450, protein_g: 40, carbs_g: 30, fat_g: 10,
};

test('off the grid, a step goes to the next round number in that direction', () => {
  assert.equal(food.stepAmount(0.64, 0.25, 1), 0.75);
  assert.equal(food.stepAmount(0.64, 0.25, -1), 0.5);
  assert.equal(food.stepAmount(1.1, 0.25, 1), 1.25);
  assert.equal(food.stepAmount(1.1, 0.25, -1), 1);
  assert.equal(food.stepAmount(37, 5, 1), 40, 'grams too');
  assert.equal(food.stepAmount(37, 5, -1), 35);
  assert.equal(food.stepAmount(456, 10, 1), 460, 'and calories');
});

test('on the grid, a step is a whole step, even after float drift', () => {
  assert.equal(food.stepAmount(0.75, 0.25, 1), 1);
  assert.equal(food.stepAmount(0.75, 0.25, -1), 0.5);
  assert.equal(food.stepAmount(0.1 + 0.2 + 0.45, 0.25, 1), 1, '0.7500000000000001 is 0.75');
  assert.equal(food.stepAmount(0.1 + 0.2 + 0.45, 0.25, -1), 0.5, 'down a whole step, not back to 0.75');
  assert.equal(food.stepAmount(0.7499999999999999, 0.25, 1), 1, 'up a whole step, not on to 0.75');
  assert.equal(food.stepAmount(40, 5, 1), 45);
  assert.equal(food.stepAmount(2, 1, -1), 1);
});

test('never below zero, and nothing typed counts as zero', () => {
  assert.equal(food.stepAmount(0.1, 0.25, -1), 0);
  assert.equal(food.stepAmount(0, 0.25, -1), 0);
  assert.equal(food.stepAmount('', 0.25, 1), 0.25);
  assert.equal(food.stepAmount(undefined, 5, 1), 5);
});

test('the add food sheet steps onto the grid', () => {
  Alpine.store('auth').session = { user: { email: ME } };
  const log = Alpine.reactive(components.logPage());
  log.openSheet(CHILI);
  log.sheet.amount = 0.64;
  log.step(1);
  assert.equal(log.sheet.amount, 0.75);
  log.step(1);
  assert.equal(log.sheet.amount, 1);
  log.sheet.amount = 0.64;
  log.step(-1);
  assert.equal(log.sheet.amount, 0.5);
});

test('a logged entry\'s edit sheet steps onto the grid', async () => {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  const row = await local.save('foods', CHILI, ME);
  const entry = await food.logFood({ food: row, quantity: 0.64, unit: 'serving', ownerEmail: ME, date: new Date() });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());
  t.openEdit(entry);
  assert.equal(t.editAmount, 0.64);
  t.editStep(1);
  assert.equal(t.edit.amount, 0.75);
  t.editStep(1);
  assert.equal(t.edit.amount, 1);
  t.editStep(-1);
  t.editStep(-1);
  t.editStep(-1);
  assert.equal(t.edit.amount, 0.25);
});
