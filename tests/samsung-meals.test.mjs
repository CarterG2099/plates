/**
 * Meals brought in from Samsung Health wait on the Plan tab: each of their
 * foods is swapped for a Plates food (or left out) and the meal is kept as one
 * of yours, or it is removed. Until then none shows when logging.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const ME = 'me@example.com';
navigator.onLine = false;

// As the import writes them: each item's figures per one of its unit.
const OATS_MEAL = {
  name: 'Overnight Oats', pending_review: true,
  items: [
    { food_id: null, name: 'Old Fashioned Oats(Great Value)', quantity: 80, unit: 'g', calories: 3.75, protein_g: 0.125 },
    { food_id: null, name: 'Greek Nonfat Yogurt(Great Value)', quantity: 1, unit: 'serving', calories: 90, protein_g: 16 },
  ],
};

async function setup() {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  const meal = await local.save('meal_combos', OATS_MEAL, ME);
  const mine = await local.save('meal_combos', { name: 'Protein Shake', items: [], pending_review: null }, ME);
  const oats = await local.save('foods', { name: 'Rolled Oats', serving_qty: 40, serving_unit: 'g', calories: 150, protein_g: 5 }, ME);
  const yogurt = await local.save('foods', { name: 'Greek Yogurt', brand: 'Fage', serving_qty: 1, serving_unit: 'serving', calories: 80, protein_g: 18 }, ME);
  await Alpine.store('data').refreshCore();
  return { meal, mine, oats, yogurt };
}

test('a meal waiting to be gone through is kept out of your meals, and an ordinary one out of the list', async () => {
  const { meal, mine } = await setup();
  const all = await local.all('meal_combos');
  assert.deepEqual(food.pendingCombos(all, ME).map((c) => c.id), [meal.id]);
  assert.deepEqual(food.ownedCombos(all, ME).map((c) => c.id), [mine.id], 'blank, as a bulk upload leaves it, is an ordinary meal');
  assert.deepEqual(food.pendingCombos(all, 'her@example.com'), [], 'only your own');
});

test('a Plates food starts at as many calories as the Samsung food had', () => {
  const oats = { serving_qty: 40, serving_unit: 'g', calories: 150 };
  assert.equal(food.startingQuantity(oats, 300), 80);
  assert.equal(food.startingQuantity(oats, 310), 83, 'grams, to the gram, not 82.67');
  assert.equal(food.startingQuantity({ serving_qty: 1, serving_unit: 'serving', calories: 80 }, 90), 1.13);
  assert.equal(food.startingQuantity({ serving_qty: 1, serving_unit: 'cup', calories: null }, 90), 1, 'no calories: one serving');
  assert.equal(food.startingQuantity(oats, null), 40, 'nothing to match: the food\'s own serving');
});

test('the Plan tab lists them, and going through one swaps each food for a Plates food', async () => {
  const { meal, oats, yogurt } = await setup();
  const page = Alpine.reactive(components.planPage());
  assert.deepEqual(page.samsungMeals.map((c) => c.name), ['Overnight Oats']);
  assert.equal(page.samsungLine(page.samsungMeals[0]), '2 foods · 390 kcal · 26 g protein');

  page.openReview(page.samsungMeals[0]);
  assert.equal(page.mode, 'review');
  const [r1, r2] = page.reviewing.rows;
  assert.equal(page.itemText(r1.item), '80g · 300 kcal');
  assert.equal(page.reviewReady, false, 'nothing chosen yet');

  const ui = Alpine.store('ui');
  const real = ui.chooseFood;
  try {
    ui.chooseFood = async () => oats;
    await page.chooseFor(r1);
    assert.equal(r1.quantity, 80);
    assert.equal(page.rowKcal(r1), 300);
    assert.equal(page.reviewReady, false, 'the yogurt is still Samsung\'s');

    page.leaveOut(r2);
    assert.equal(page.reviewReady, true, 'left out counts as gone through');
    page.leaveOut(r2);
    ui.chooseFood = async () => yogurt;
    await page.chooseFor(r2);
    assert.equal(page.reviewTotals, 'Samsung 390 kcal · now 390 kcal');
    r2.quantity = 2;
    assert.equal(page.reviewTotals, 'Samsung 390 kcal · now 460 kcal');

    ui.chooseFood = async () => null;
    await page.chooseFor(r2);
    assert.equal(r2.food.id, yogurt.id, 'backing out of the chooser changes nothing');
  } finally { ui.chooseFood = real; }

  await page.keepReviewed();
  assert.equal(page.reviewing, null);
  const kept = await local.get('meal_combos', meal.id);
  assert.equal(kept.pending_review, false);
  assert.deepEqual(kept.items.map((i) => [i.food_id, i.name, i.quantity, i.unit]),
    [[oats.id, 'Rolled Oats', 80, 'g'], [yogurt.id, 'Greek Yogurt · Fage', 2, 'serving']]);
  assert.deepEqual(page.samsungMeals, [], 'off the list');
  assert.ok(food.ownedCombos(await local.all('meal_combos'), ME).some((c) => c.id === meal.id), 'and one of your meals');
  assert.equal(Alpine.store('ui').toast, 'Kept Overnight Oats');
});

test('a food left out is not kept, and Keep waits until every food is handled', async () => {
  const { meal, oats } = await setup();
  const page = Alpine.reactive(components.planPage());
  page.openReview(page.samsungMeals[0]);
  const [r1, r2] = page.reviewing.rows;
  page.leaveOut(r1); page.leaveOut(r2);
  assert.equal(page.reviewReady, false, 'a meal with nothing left in it');
  await page.keepReviewed();
  assert.equal((await local.get('meal_combos', meal.id)).pending_review, true, 'not kept');

  page.leaveOut(r1);
  r1.food = oats; r1.quantity = 0;
  assert.equal(page.reviewReady, false, 'an amount of nothing');
  r1.quantity = 40;
  await page.keepReviewed();
  assert.deepEqual((await local.get('meal_combos', meal.id)).items.map((i) => i.food_id), [oats.id]);
});

test('Remove takes a meal off the list without keeping it', async () => {
  const { meal } = await setup();
  const page = Alpine.reactive(components.planPage());
  page.openReview(page.samsungMeals[0]);
  await page.removeReviewed();
  assert.ok((await local.get('meal_combos', meal.id)).deleted_at);
  assert.deepEqual(page.samsungMeals, []);
  assert.equal(page.mode, 'home');
});

// ---- one list for the household --------------------------------------------------

const HER = 'her@example.com';

test('a shared meal is on both lists, and only a shared one', async () => {
  await setup();
  const hers = await local.save('meal_combos', { ...OATS_MEAL, name: 'Her Oats', shared: true }, HER);
  const herOwn = await local.save('meal_combos', { ...OATS_MEAL, name: 'Her Private' }, HER);
  const herKept = await local.save('meal_combos', { name: 'Her Shake', items: [], shared: true, pending_review: false }, HER);
  const all = await local.all('meal_combos');
  assert.ok(food.pendingCombos(all, ME).some((c) => c.id === hers.id), 'hers to go through too');
  assert.ok(!food.pendingCombos(all, ME).some((c) => c.id === herOwn.id), 'not one she kept to herself');
  assert.ok(food.ownedCombos(all, ME).some((c) => c.id === herKept.id), 'kept by her, there when I log');
  assert.ok(!food.ownedCombos(all, ME).some((c) => c.id === hers.id), 'not until it is kept');
});

test('keeping a shared meal keeps it for both: still shared, still its owner\'s', async () => {
  const { oats } = await setup();
  const hers = await local.save('meal_combos', { ...OATS_MEAL, name: 'Her Oats', shared: true }, HER);
  await Alpine.store('data').refreshCore();
  const page = Alpine.reactive(components.planPage());
  page.openReview(page.samsungMeals.find((c) => c.id === hers.id));
  const [r1, r2] = page.reviewing.rows;
  r1.food = oats; r1.quantity = 80;
  page.leaveOut(r2);
  await page.keepReviewed();

  const kept = await local.get('meal_combos', hers.id);
  assert.equal(kept.owner_email, HER, 'the database lets either of you change it only while it is hers and shared');
  assert.equal(kept.shared, true);
  assert.equal(kept.pending_review, false);
  assert.ok(food.ownedCombos(await local.all('meal_combos'), HER).some((c) => c.id === hers.id), 'and shows when she logs');
});

test('editing a shared meal later leaves it shared, and an ordinary one stays ordinary', async () => {
  const { mine } = await setup();
  const hers = await local.save('meal_combos', { name: 'Her Shake', items: [], shared: true, pending_review: false }, HER);
  await food.saveCombo({ id: hers.id, name: 'Her Shake, bigger', items: [] }, ME);
  const after = await local.get('meal_combos', hers.id);
  assert.deepEqual([after.owner_email, after.shared, after.name], [HER, true, 'Her Shake, bigger']);

  await food.saveCombo({ id: mine.id, name: 'Protein Shake', items: [] }, ME);
  const plain = await local.get('meal_combos', mine.id);
  assert.equal(plain.shared, undefined, 'never marked shared by being edited');
  assert.equal(plain.owner_email, ME);
});
