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

/** The one entry a meal logs as, and its foods. */
const mealLogged = async () => {
  const rows = (await local.all('food_log')).filter((r) => !r.deleted_at);
  assert.equal(rows.length, 1, 'one entry for the whole meal');
  return [[rows[0].description, rows[0].quantity, rows[0].calories], rows[0].items.map((i) => [i.name, i.quantity, i.calories])];
};

test('Log meal logs the portions as adjusted on the sheet, and closes it', async () => {
  const meal = await oatsMeal();
  const p = await page();

  p.editMeal(meal);
  p.stepIngredient(0, 1);   // oats 1 → 1.5
  p.stepIngredient(1, -1);  // milk 1 → 0.5
  await p.logMeal();

  assert.deepEqual(await mealLogged(), [['Breakfast', 1, 275], [['Oats', 1.5, 225], ['Milk', 0.5, 50]]]);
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
  assert.deepEqual(await mealLogged(), [['Breakfast', 1, 225], [['Oats', 1.5, 225]]], 'only what was left on the sheet');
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

// ---- a meal is one entry ----------------------------------------------------------

test('a meal logs as one entry: its name, the portion, its foods at their share, every figure their total', async () => {
  await local.wipe();
  const a = await local.save('foods', { name: 'Rice', brand: 'Kirkland', serving_qty: 100, serving_unit: 'g',
    calories: 130, protein_g: 2.7, carbs_g: 28, fat_g: 0.3, fiber_g: null, sodium_mg: 1, iron_mg: 0.2 }, ME);
  const b = await local.save('foods', { name: 'Chicken', serving_qty: 1, serving_unit: 'serving',
    calories: 165, protein_g: 31, carbs_g: 0, fat_g: 3.6, fiber_g: null, sodium_mg: 74, iron_mg: null }, ME);
  const meal = await food.saveCombo({ name: 'Bowl', items: [
    { food_id: a.id, name: 'Rice', quantity: 200, unit: 'g' },
    { food_id: b.id, name: 'Chicken', quantity: 1, unit: 'serving' },
    { food_id: null, name: 'Salsa', quantity: 1, unit: 'serving', calories: 20, protein_g: 1, carbs_g: 4, fat_g: 0 },
  ] }, ME);
  const byId = new Map((await local.all('foods')).map((f) => [f.id, f]));

  const entry = await food.logCombo({ combo: meal, foodsById: byId, ownerEmail: ME, date: food.toDateOnly(new Date()), portion: 1.5 });
  assert.deepEqual([entry.description, entry.quantity, entry.unit, entry.food_id], ['Bowl', 1.5, 'serving', null]);
  assert.deepEqual(entry.items.map((i) => [i.name, i.quantity, i.unit, i.calories]), [
    ['Rice · Kirkland', 300, 'g', 390], ['Chicken', 1.5, 'serving', 247.5], ['Salsa', 1.5, 'serving', 30],
  ]);
  assert.equal(entry.calories, 667.5);
  assert.equal(entry.protein_g, Math.round((8.1 + 46.5 + 1.5) * 10) / 10);
  assert.equal(entry.fiber_g, null, 'no food recorded it, so the meal has none on record, not zero');
  assert.equal(entry.iron_mg, 0.6, 'one food recorded it: the total is what was recorded, as separate entries summed');
  assert.equal((await local.all('food_log')).length, 1);
});

test('tapping a meal asks how much of it; Log logs that portion as one entry, Edit meal opens the builder', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.openMealSheet(meal);
  assert.equal(p.mealSheet.amount, 1);
  assert.equal(p.mealSheetEntry.calories, 250);
  p.mealSheetStep(1);
  assert.equal(p.mealSheet.amount, 1.5);
  assert.deepEqual(p.mealSheetEntry.items.map((i) => [i.name, i.quantity]), [['Oats', 1.5], ['Milk', 1.5]]);
  p.mealSheetStep(-1); p.mealSheetStep(-1); p.mealSheetStep(-1); p.mealSheetStep(-1);
  assert.equal(p.mealSheet.amount, 0, 'never below nothing');
  await p.logMealSheet();
  assert.deepEqual(await logged(), [], 'nothing logs for no meal');
  assert.ok(p.mealSheet, 'and the sheet stays open');

  p.mealSheet.amount = 0.5;
  await p.logMealSheet();
  assert.deepEqual(await mealLogged(), [['Breakfast', 0.5, 125], [['Oats', 0.5, 75], ['Milk', 0.5, 50]]]);
  assert.equal(p.mealSheet, null);
  assert.equal(Alpine.store('ui').toast, 'Logged Breakfast');

  p.openMealSheet(meal);
  p.editMealFromSheet();
  assert.equal(p.mealSheet, null);
  assert.equal(p.meal.id, meal.id, 'the builder, for changing the saved meal');
  assert.equal(p.mealSheetEntry, null);
});

/** Today's edit sheet on the meal entry just logged. */
async function editLoggedMeal(portion = 1) {
  const meal = await oatsMeal();
  const p = await page();
  await p.logCombo(meal, portion);
  const entry = (await local.all('food_log'))[0];
  const today = Alpine.reactive(components.todayPage());
  today.openEdit(entry);
  return { meal, today, entry };
}

test('a logged meal opens with its foods; changing the portion changes every food and the total', async () => {
  const { today } = await editLoggedMeal();
  assert.equal(today.editIsMeal, true);
  assert.deepEqual(today.editLenses.map((l) => l.key), ['serving'], 'counted in portions of itself only');
  assert.equal(today.editUnitLabel, 'serving');
  assert.deepEqual(today.editMealItems.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 1, 150], ['Milk', 1, 100]]);
  today.edit.amount = 1.5;
  assert.equal(today.editQuantity, 1.5);
  assert.deepEqual(today.editMealItems.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 1.5, 225], ['Milk', 1.5, 150]]);
  assert.equal(today.editMacros.calories, 375);
  assert.equal(today.editMacros.protein_g, 19.5);
});

test('a logged meal\'s foods change for that entry only, and the saved meal stays as it is', async () => {
  const { meal, today } = await editLoggedMeal(2);
  assert.deepEqual(today.editMealItems.map((i) => i.quantity), [2, 2]);
  today.stepMealItem(0, 1);          // oats 2 → 2.5, at the portion logged
  today.setMealItemAmount(1, 3);     // milk typed in as 3
  assert.deepEqual(today.editMealItems.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 2.5, 375], ['Milk', 3, 300]]);
  today.edit.amount = 1;             // then half the portion: each food halves with it
  assert.deepEqual(today.editMealItems.map((i) => i.quantity), [1.25, 1.5]);
  today.edit.amount = 2;
  today.removeMealItem(1);
  assert.deepEqual(today.editMealItems.map((i) => i.name), ['Oats']);
  assert.equal(today.editMacros.calories, 375);
  await today.saveEdit();

  const row = (await local.all('food_log')).find((r) => !r.deleted_at);
  assert.deepEqual([row.description, row.quantity, row.calories, row.protein_g], ['Breakfast', 2, 375, 12.5]);
  assert.deepEqual(row.items.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 2.5, 375]]);
  assert.ok(row.items.every((i) => !('amount' in i)), 'the sheet\'s working figure isn\'t saved');
  assert.equal(today.edit, null);
  const saved = await local.get('meal_combos', meal.id);
  assert.deepEqual(saved.items.map((i) => [i.name, i.quantity]), [['Oats', 1], ['Milk', 1]]);
});

test('a food typed in while the portion is nothing is ignored, not divided by zero', async () => {
  const { today } = await editLoggedMeal();
  today.edit.amount = 0;
  today.setMealItemAmount(0, 5);
  today.edit.amount = 1;
  assert.deepEqual(today.editMealItems.map((i) => i.quantity), [1, 1]);
});

test('an ordinary entry edits as it always has', async () => {
  await local.wipe();
  const oats = await local.save('foods', { name: 'Oats', serving_qty: 1, serving_unit: 'serving', calories: 150, protein_g: 5 }, ME);
  const entry = await food.logFood({ food: oats, quantity: 1, unit: 'serving', ownerEmail: ME, date: food.toDateOnly(new Date()) });
  await page();
  const today = Alpine.reactive(components.todayPage());
  today.openEdit(entry);
  assert.equal(today.editIsMeal, false);
  assert.deepEqual(today.editMealItems, []);
  today.edit.amount = 1.5;
  await today.saveEdit();
  const row = (await local.all('food_log'))[0];
  assert.deepEqual([row.quantity, row.calories, row.items ?? null], [1.5, 225, null]);
});

test('copying a day or saving it as a template keeps a meal\'s foods', async () => {
  const meal = await oatsMeal();
  const p = await page();
  await p.logCombo(meal);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86_400_000);
  await food.copyDay({ log: await local.all('food_log'), ownerEmail: ME, from: today, targets: [tomorrow] });
  const rows = await local.all('food_log');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.items.map((i) => i.name)), [['Oats', 'Milk'], ['Oats', 'Milk']]);
});

test('the meal rows open the amount sheet, which logs, and the edit sheet lists a meal\'s foods', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  assert.equal(html.match(/<button class="row-text" @click="openMealSheet\(combo\)">/g).length, 2, 'the search\'s meals and My meals');
  assert.doesNotMatch(html, /@click="editMeal\(combo\)"/);
  const log = html.slice(html.indexOf('x-data="logPage"'), html.indexOf('x-data="trainPage"'));
  const sheet = log.slice(log.indexOf('<template x-if="mealSheet">'));
  assert.ok(log.includes('<template x-if="mealSheet">'), 'inside the add food panel, where its methods are');
  assert.match(sheet, /@click="mealSheetStep\(-1\)"[\s\S]*?x-model\.number="mealSheet\.amount"[\s\S]*?@click="mealSheetStep\(1\)"/);
  assert.match(sheet, /x-for="\(item, i\) in mealSheetItems"[\s\S]*?@click="stepMealSheetItem\(i, -1\)"[\s\S]*?@click="stepMealSheetItem\(i, 1\)"[\s\S]*?@click="removeMealSheetItem\(i\)"/);
  assert.match(sheet, /mealSheetShare\[m\.key\]/, 'the macro bars a food shows');
  assert.match(sheet, /<div class="nutrition" x-show="mealSheetLabel\.hasAny"[\s\S]*?x-for="r in mealSheetLabel\.printedRows"[\s\S]*?x-for="r in mealSheetLabel\.printedMicros"/, 'and its Nutrition Facts');
  assert.match(sheet, /@click="logMealSheet\(\)"[\s\S]*?@click="editMealFromSheet\(\)">Edit meal</);
  const edit = html.slice(html.indexOf('<template x-if="edit">'), html.indexOf('x-data="logPage"'));
  assert.match(edit, /<template x-if="editIsMeal">[\s\S]*?x-for="\(item, i\) in editMealItems"[\s\S]*?@click="stepMealItem\(i, -1\)"[\s\S]*?@click="stepMealItem\(i, 1\)"[\s\S]*?@click="removeMealItem\(i\)"/);
  const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /alter table plates\.food_log add column if not exists items jsonb;/);
});

test('a food taken down to nothing stays at nothing, and a negative amount is nothing', async () => {
  const gone = food.scaleMealItem({ name: 'Oats', quantity: 0, unit: 'serving', calories: 0, protein_g: 0, fiber_g: null }, 2);
  assert.deepEqual([gone.quantity, gone.calories, gone.protein_g, gone.fiber_g], [2, 0, 0, null], 'no ratio to scale by, so nothing is invented');
  assert.equal(food.scaleMealItem({ quantity: 1, calories: 100 }, -1).quantity, 0);

  const { today } = await editLoggedMeal();
  today.setMealItemAmount(0, -3);
  assert.deepEqual(today.editMealItems.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 0, 0], ['Milk', 1, 100]]);
});

// ---- the log screen: each food, and the label -------------------------------------

test('on the log screen each food changes on its own, the whole meal scales them all, and that is what logs', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.openMealSheet(meal);
  p.stepMealSheetItem(0, 1);                 // oats 1 → 1.5
  p.setMealSheetItemAmount(1, 0.5);          // milk typed as 0.5
  assert.deepEqual(p.mealSheetItems.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 1.5, 225], ['Milk', 0.5, 50]]);
  assert.equal(p.mealSheetEntry.calories, 275);
  p.mealSheet.amount = 2;                    // the whole thing doubles, foods and all
  assert.deepEqual(p.mealSheetItems.map((i) => i.quantity), [3, 1]);
  p.stepMealSheetItem(1, 1);                 // milk 1 → 1.5 at two meals
  assert.deepEqual(p.mealSheetItems.map((i) => i.quantity), [3, 1.5]);
  p.mealSheet.amount = 0;
  p.setMealSheetItemAmount(0, 9);            // nothing to be a share of: ignored
  p.mealSheet.amount = 2;
  assert.deepEqual(p.mealSheetItems.map((i) => i.quantity), [3, 1.5]);
  p.setMealSheetItemAmount(0, -1);
  assert.equal(p.mealSheetItems[0].quantity, 0, 'never below nothing');
  p.setMealSheetItemAmount(0, 3);
  await p.logMealSheet();

  const rows = (await local.all('food_log')).filter((r) => !r.deleted_at);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].description, rows[0].quantity, rows[0].unit, rows[0].calories], ['Breakfast', 2, 'serving', 600]);
  assert.deepEqual(rows[0].items.map((i) => [i.name, i.quantity, i.calories]), [['Oats', 3, 450], ['Milk', 1.5, 150]]);
  assert.ok(rows[0].items.every((i) => !('amount' in i)));
  assert.equal(Alpine.store('ui').toast, 'Logged Breakfast');
  const saved = await local.get('meal_combos', meal.id);
  assert.deepEqual(saved.items.map((i) => [i.name, i.quantity]), [['Oats', 1], ['Milk', 1]], 'the saved meal is untouched');
});

test('a food left out on the log screen isn\'t logged, and a meal with none left doesn\'t log', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.openMealSheet(meal);
  p.removeMealSheetItem(1);
  assert.deepEqual(p.mealSheetItems.map((i) => i.name), ['Oats']);
  p.removeMealSheetItem(0);
  await p.logMealSheet();
  assert.deepEqual(await logged(), []);
  assert.ok(p.mealSheet, 'still open, nothing to log');
});

test('the log screen shows the label, bars and tag a food does, for the meal as it stands', async () => {
  await local.wipe();
  const shake = await local.save('foods', { name: 'Whey', serving_qty: 1, serving_unit: 'serving',
    calories: 120, protein_g: 25, carbs_g: 3, fat_g: 1.5, sodium_mg: 50, calcium_mg: 120 }, ME);
  const meal = await food.saveCombo({ name: 'Shake', items: [{ food_id: shake.id, name: 'Whey', quantity: 1, unit: 'serving' }] }, ME);
  const p = await page();
  p.openMealSheet(meal);
  p.mealSheet.amount = 2;
  assert.equal(p.mealSheetLabel.hasAny, true);
  assert.equal(p.mealSheetLabel.calories, 240);
  assert.deepEqual(p.mealSheetLabel, food.nutritionLabel(p.mealSheetEntry), 'built from the meal\'s totals, as a food\'s from its own');
  assert.deepEqual(p.mealSheetShare, food.calorieShare(p.mealSheetEntry));
  assert.equal(p.mealSheetHighProtein, true);
  p.closeMealSheet();
  assert.equal(p.mealSheetLabel.hasAny, food.nutritionLabel({}).hasAny, 'closed, an empty label rather than a throw');
  assert.equal(p.mealSheetHighProtein, false);
  assert.deepEqual(p.mealSheetItems, []);
});

test('a logged meal\'s edit sheet shows the label for its total too', async () => {
  const { today } = await editLoggedMeal();
  assert.equal(today.editLabel.hasAny, true);
  assert.equal(today.editLabel.calories, 250);
});

// ---- planning a meal, as a food can be planned --------------------------------------

test('Plan it on a meal\'s sheet plans that portion: on Today\'s plan, not in the day, until it is eaten', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.openMealSheet(meal);
  p.mealSheet.amount = 2;
  await p.logMealSheet(true);
  assert.equal(p.mealSheet, null);
  assert.equal(Alpine.store('ui').toast, 'Planned Breakfast');
  const [entry] = (await local.all('food_log')).filter((r) => !r.deleted_at);
  assert.deepEqual([entry.description, entry.quantity, entry.calories, entry.is_planned], ['Breakfast', 2, 500, true]);
  assert.deepEqual(entry.items.map((i) => [i.name, i.quantity]), [['Oats', 2], ['Milk', 2]], 'its foods kept, as a logged meal\'s are');

  const log = await local.all('food_log');
  const today = new Date();
  assert.deepEqual(food.entriesForDay(log, ME, today), [], 'not counted as eaten');
  assert.deepEqual(food.plannedForDay(log, ME, today).map((e) => e.id), [entry.id], 'but on the day\'s plan');

  const eaten = await food.confirmPlanned(entry);
  assert.equal(eaten.is_planned, false);
  assert.equal(eaten.calories, 500, 'eaten as planned');
});

test('Plan it in the meal builder plans the meal with the portions as adjusted there', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.editMeal(meal);
  p.stepIngredient(0, 1);   // oats 1 → 1.5
  await p.logMeal(true);
  assert.equal(p.meal, null);
  const [entry] = (await local.all('food_log')).filter((r) => !r.deleted_at);
  assert.deepEqual([entry.description, entry.calories, entry.is_planned], ['Breakfast', 325, true]);
  assert.equal(Alpine.store('ui').toast, 'Planned Breakfast');
});

test('Log on a meal still logs it as eaten, and the row\'s + still logs in one tap', async () => {
  const meal = await oatsMeal();
  const p = await page();
  await p.logCombo(meal);
  p.openMealSheet(meal);
  await p.logMealSheet();
  const rows = (await local.all('food_log')).filter((r) => !r.deleted_at);
  assert.deepEqual(rows.map((r) => r.is_planned), [false, false]);
});

test('a meal\'s sheet and its builder both offer Plan it, under Log', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const sheet = html.slice(html.indexOf('@click="logMealSheet()"'));
  assert.match(sheet.slice(0, 600), /@click="logMealSheet\(true\)"[\s\S]*?>Plan it<\/button>/);
  const builder = html.slice(html.indexOf('<!-- Meal builder'), html.indexOf('<!-- Meal estimate'));
  assert.match(builder, /@click="logMeal\(\)">Log meal<\/button>\s*<button class="btn btn-block" x-show="meal\.id && meal\.items\.length"\s*@click="logMeal\(true\)">Plan it<\/button>/);
});

test('the meal builder keeps Save meal on screen, pinned to the bottom of the sheet', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const meal = html.slice(html.indexOf('<template x-if="meal">'), html.indexOf('<template x-if="estimate">'));
  assert.match(meal, /<div class="btn-row sheet-footer">\s*<button class="btn btn-ghost" @click="closeMeal\(\)">Cancel<\/button>\s*<button class="btn btn-primary" :disabled="!canSaveMeal" @click="saveMeal\(\)">/);
  assert.ok(meal.lastIndexOf('sheet-footer') > meal.indexOf('mealOnlineResults'), 'after the search results, so it is the last thing in the sheet');

  const css = await readFile(new URL('../docs/css/pages.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('\n.sheet-footer {'), css.indexOf('}', css.indexOf('\n.sheet-footer {')));
  assert.match(rule, /position: sticky;/);
  assert.match(rule, /\n  bottom: calc\(-1 \* \(var\(--space-6\) \+ var\(--inset-bottom\)\)\);/, 'held at the very bottom of the sheet');
  assert.match(rule, /background: var\(--color-surface\);/, 'the results scroll under it, not through it');
  // The sheet scrolls itself, which is what the footer sticks to.
  const sheet = css.slice(css.indexOf('\n.sheet {'), css.indexOf('}', css.indexOf('\n.sheet {')));
  assert.match(sheet, /overflow-y: auto;/);
  assert.match(sheet, /padding: var\(--space-4\) var\(--space-4\) calc\(var\(--space-6\) \+ var\(--inset-bottom\)\);/, 'the padding the footer stands in for');
});

// ---- one food of a meal on its own label -------------------------------------------

test('tapping a food in a logged meal shows its own label, at its amount in the meal', async () => {
  const { today } = await editLoggedMeal(2);
  const label = Alpine.store('ingredient');
  today.stepMealItem(1, 1);                          // milk 2 → 2.5, for this entry
  label.open(today.editMealItems[1]);
  assert.equal(label.item.name, 'Milk');
  assert.equal(label.amount, food.amountLabel(2.5, 'serving'));
  assert.equal(label.label.calories, 250, '2.5 servings of milk, not one, and not the whole meal');
  assert.deepEqual(label.label, food.nutritionLabel(today.editMealItems[1]), 'the same label a food shows, from its share');
  label.close();
  assert.equal(label.item, null);
  assert.equal(label.amount, '');
  assert.equal(label.label.hasAny, food.nutritionLabel({}).hasAny, 'closed, an empty label rather than a throw');
});

test('tapping a food on the log screen\'s meal sheet shows its label at the portion chosen', async () => {
  const meal = await oatsMeal();
  const p = await page();
  p.openMealSheet(meal);
  p.mealSheet.amount = 1.5;
  const label = Alpine.store('ingredient');
  label.open(p.mealSheetItems[0]);
  assert.equal(label.item.name, 'Oats');
  assert.equal(label.amount, food.amountLabel(1.5, 'serving'));
  assert.equal(label.label.calories, 225);
  assert.equal(label.label.hasAny, true);
  label.close();
});

test('each food in both meal sheets opens its label; the label sheet sits over them', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const open = /<button class="row-text" @click="\$store\.ingredient\.open\(item\)">\s*<b x-text="item\.name"><\/b>/;
  const edit = html.slice(html.indexOf('<template x-if="editIsMeal">'), html.indexOf('x-data="logPage"'));
  assert.match(edit.slice(0, edit.indexOf('stepMealItem(i, -1)')), open, 'Today\'s edit sheet');
  const log = html.slice(html.indexOf('<template x-if="mealSheet">'));
  assert.match(log.slice(0, log.indexOf('stepMealSheetItem(i, -1)')), open, 'the log screen\'s meal sheet');

  const sheet = html.slice(html.indexOf('<template x-if="$store.ingredient.item">'));
  assert.ok(html.includes('<template x-if="$store.ingredient.item">'));
  assert.match(sheet, /^<template x-if="\$store\.ingredient\.item">\s*<div class="sheet-backdrop is-nested" @click\.self="\$store\.ingredient\.close\(\)">/, 'over the sheet it opened from');
  assert.match(sheet, /<h2 x-text="\$store\.ingredient\.item\.name"><\/h2>/);
  assert.match(sheet, /x-text="\$store\.ingredient\.amount"[\s\S]*?\$store\.ingredient\.label\.calories[\s\S]*?x-for="r in \$store\.ingredient\.label\.printedRows"[\s\S]*?x-for="r in \$store\.ingredient\.label\.printedMicros"/);
  // Outside both pages, so either can open it, and after them, so it draws on top.
  assert.ok(html.indexOf('<template x-if="$store.ingredient.item">') > html.indexOf('<template x-if="mealSheet">'));
  assert.ok(html.indexOf('<template x-if="$store.ingredient.item">') > html.indexOf('x-data="trainPage"'));
});
