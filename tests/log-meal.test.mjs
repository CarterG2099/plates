/**
 * Logging a saved meal with today's portions: tap the meal, nudge an amount,
 * Log meal. The log gets what was on the sheet; the saved meal keeps its own,
 * because a bigger bowl today is not a new recipe. Driven through the real
 * add food screen.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');

const ME = 'me@example.com';

async function page() {
  Alpine.store('auth').session = { user: { email: ME } };
  await Alpine.store('data').refreshCore();
  Alpine.store('ui').viewDate = food.toDateOnly(new Date());
  return Alpine.reactive(components.logPage());
}

async function oatsMeal() {
  await local.wipe();
  const oats = await local.save('foods', {
    name: 'Oats', serving_qty: 1, serving_unit: 'serving', calories: 150, protein_g: 5, carbs_g: 27, fat_g: 3,
  }, ME);
  const milk = await local.save('foods', {
    name: 'Milk', serving_qty: 1, serving_unit: 'serving', calories: 100, protein_g: 8, carbs_g: 12, fat_g: 2,
  }, ME);
  return food.saveCombo({
    name: 'Breakfast',
    items: [
      { food_id: oats.id, name: 'Oats', quantity: 1, unit: 'serving' },
      { food_id: milk.id, name: 'Milk', quantity: 1, unit: 'serving' },
    ],
  }, ME);
}

const logged = async () => (await local.all('food_log'))
  .filter((r) => !r.deleted_at)
  .map((r) => [r.description, r.quantity, r.calories])
  .sort();

test('Log meal logs the portions as adjusted on the sheet, and closes it', async () => {
  const meal = await oatsMeal();
  const p = await page();

  p.editMeal(meal);
  p.stepIngredient(0, 1);   // oats 1 → 1.5
  p.stepIngredient(1, -1);  // milk 1 → 0.5
  await p.logMeal();

  assert.deepEqual(await logged(), [['Milk', 0.5, 50], ['Oats', 1.5, 225]]);
  assert.equal(p.meal, null, 'the sheet closes');
});

test('the saved meal keeps its own portions after a tweaked log', async () => {
  const meal = await oatsMeal();
  const p = await page();

  p.editMeal(meal);
  p.stepIngredient(0, 1);
  p.removeIngredient(1);
  await p.logMeal();

  const saved = await local.get('meal_combos', meal.id);
  assert.deepEqual(saved.items.map((i) => [i.name, i.quantity]), [['Oats', 1], ['Milk', 1]]);
  assert.deepEqual(await logged(), [['Oats', 1.5, 225]], 'only what was left on the sheet');
});

test('an untouched meal logs exactly as the row\'s + does', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.editMeal(meal);
  await p.logMeal();
  const viaSheet = await logged();

  await oatsMeal();
  const q = await page();
  await q.logCombo((await local.all('meal_combos'))[0]);
  assert.deepEqual(viaSheet, await logged());
});

test('Log meal sits under the meal\'s total, for a saved meal, with Save meal still at the bottom', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const sheet = html.slice(html.indexOf('<!-- Meal builder'), html.indexOf('<!-- Meal estimate'));
  const total = sheet.indexOf('mealTotals.fat_g');
  const log = sheet.indexOf('@click="logMeal()"');
  const search = sheet.indexOf('placeholder="Add an ingredient…"');
  const save = sheet.indexOf('@click="saveMeal()"');
  assert.ok(total > 0 && total < log && log < search && search < save, 'total, Log meal, search, Save meal');
  assert.match(sheet, /<button class="btn btn-primary btn-block" x-show="meal\.id && meal\.items\.length"\s*@click="logMeal\(\)">Log meal<\/button>/);
});
