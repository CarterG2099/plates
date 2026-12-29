import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser, NOW, daysAgo, atTime } from './helpers/browser.mjs';

installBrowser();
const food = await import('../docs/js/food.js');
// The refresh tests read back what saveFood wrote, through the real store.
const local = await import('../docs/js/local.js');

const ME = 'me@example.com';
const OTHER = 'aana@example.com';

// ---- dates -----------------------------------------------------------------

test('dayBounds spans local midnight to midnight', () => {
  const { start, end } = food.dayBounds(new Date('2026-08-10T15:30:00'));
  assert.equal(start.getHours(), 0);
  assert.equal(start.getMinutes(), 0);
  assert.equal(end.getTime() - start.getTime(), 86_400_000);
});

test('isSameDay is inclusive of midnight and exclusive of the next', () => {
  const day = new Date('2026-08-10T12:00:00');
  const midnight = new Date('2026-08-10T00:00:00').toISOString();
  const nextMidnight = new Date('2026-08-11T00:00:00').toISOString();

  assert.equal(food.isSameDay(midnight, day), true);
  assert.equal(food.isSameDay(nextMidnight, day), false);
});

test('toDateOnly pads and stays local, never UTC-shifted', () => {
  assert.equal(food.toDateOnly(new Date(2026, 0, 5)), '2026-01-05');
  // Late evening must not roll into tomorrow via UTC.
  assert.equal(food.toDateOnly(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});

test('fromDateOnly round-trips through toDateOnly', () => {
  for (const iso of ['2026-01-01', '2026-06-15', '2026-12-31']) {
    assert.equal(food.toDateOnly(food.fromDateOnly(iso)), iso);
  }
});

test('dayLabel names the neighbouring days', () => {
  const now = new Date(2026, 7, 10);
  assert.equal(food.dayLabel(new Date(2026, 7, 10), now), 'Today');
  assert.equal(food.dayLabel(new Date(2026, 7, 9), now), 'Yesterday');
  assert.equal(food.dayLabel(new Date(2026, 7, 11), now), 'Tomorrow');
  assert.match(food.dayLabel(new Date(2026, 7, 4), now), /Aug/);
});

test('timestampFor stamps the day you are logging to, at the time you did it', () => {
  const now = new Date(2026, 7, 10, 14, 30);
  assert.equal(food.timestampFor(new Date(2026, 7, 10), now).getTime(), now.getTime());

  const planned = food.timestampFor(new Date(2026, 7, 12), now);
  assert.equal(planned.getDate(), 12, 'the day you chose');
  assert.equal(planned.getHours(), 14, 'the time you chose it');
  assert.equal(planned.getMinutes(), 30);
});

test('entries added to another day sort in the order they were added', () => {
  // The old nominal-hour stamp put every entry on a past day at the same
  // instant, so the day came back in no order at all. The clock breaks the tie
  // by construction, which is the whole reason it is the clock.
  const day = new Date(2026, 7, 12);
  const first = food.timestampFor(day, new Date(2026, 7, 10, 9, 0));
  const second = food.timestampFor(day, new Date(2026, 7, 10, 9, 1));
  assert.ok(first < second);
});

// ---- goals -----------------------------------------------------------------

const goals = [
  { owner_email: ME, starts_on: '2026-01-01', ends_on: '2026-06-30', calorie_target: 2500 },
  { owner_email: ME, starts_on: '2026-07-01', ends_on: null, calorie_target: 2100 },
  { owner_email: OTHER, starts_on: '2026-01-01', ends_on: null, calorie_target: 1800 },
];

test('currentGoal picks the phase containing the date', () => {
  assert.equal(food.currentGoal(goals, ME, new Date(2026, 2, 1))?.calorie_target, 2500);
  assert.equal(food.currentGoal(goals, ME, new Date(2026, 7, 1))?.calorie_target, 2100);
});

test('currentGoal never crosses owners', () => {
  assert.equal(food.currentGoal(goals, OTHER, new Date(2026, 7, 1))?.calorie_target, 1800);
  assert.equal(food.currentGoal(goals, 'nobody@example.com', new Date(2026, 7, 1)), null);
});

test('currentGoal ignores deleted phases and gaps', () => {
  const deleted = [{ owner_email: ME, starts_on: '2026-01-01', ends_on: null, calorie_target: 9, deleted_at: '2026-02-02' }];
  assert.equal(food.currentGoal(deleted, ME, new Date(2026, 7, 1)), null);
  assert.equal(food.currentGoal(goals, ME, new Date(2025, 5, 1)), null);   // before any phase
});

// ---- totals ----------------------------------------------------------------

test('sumTotals adds every macro and tolerates nulls', () => {
  const totals = food.sumTotals([
    { calories: 100, protein_g: 10, carbs_g: 5, fat_g: 2, fiber_g: null, sodium_mg: 50 },
    { calories: 50, protein_g: null, carbs_g: 5, fat_g: 1, fiber_g: 3, sodium_mg: undefined },
  ]);
  assert.equal(totals.calories, 150);
  assert.equal(totals.protein_g, 10);
  assert.equal(totals.fiber_g, 3);
  assert.equal(totals.sodium_mg, 50);
});

test('sumTotals of nothing is all zeros, not NaN', () => {
  const totals = food.sumTotals([]);
  for (const m of food.MACROS) assert.equal(totals[m], 0);
});

// ---- the day ---------------------------------------------------------------

const log = [
  { id: 'a', owner_email: ME, logged_at: '2026-08-10T08:00:00.000Z', meal_slot: 'breakfast', food_id: 'f1', calories: 100 },
  { id: 'b', owner_email: ME, logged_at: '2026-08-10T13:00:00.000Z', meal_slot: 'lunch', food_id: 'f2', calories: 200 },
  { id: 'c', owner_email: ME, logged_at: '2026-08-10T19:00:00.000Z', meal_slot: 'dinner', food_id: 'f1', calories: 300 },
  { id: 'd', owner_email: OTHER, logged_at: '2026-08-10T08:00:00.000Z', meal_slot: 'breakfast', food_id: 'f1', calories: 999 },
  { id: 'e', owner_email: ME, logged_at: '2026-08-10T09:00:00.000Z', meal_slot: 'breakfast', food_id: 'f1', calories: 50, deleted_at: '2026-08-10T10:00:00.000Z' },
];

test('entriesForDay excludes other owners and deleted rows', () => {
  const entries = food.entriesForDay(log, ME, new Date('2026-08-10T12:00:00'));
  assert.deepEqual(entries.map((e) => e.id), ['a', 'b', 'c']);
});

test('entriesForDay returns oldest first', () => {
  const entries = food.entriesForDay(log, ME, new Date('2026-08-10T12:00:00'));
  assert.ok(entries[0].logged_at < entries[entries.length - 1].logged_at);
});

test('countLoggedToday counts only that food, and nothing without an id', () => {
  const day = new Date('2026-08-10T12:00:00');
  assert.equal(food.countLoggedToday(log, ME, 'f1', day), 2);
  assert.equal(food.countLoggedToday(log, ME, 'f2', day), 1);
  assert.equal(food.countLoggedToday(log, ME, null, day), 0);
});

test('loggedAmountLabel adds up one food on a day, eaten and planned, in its own unit', () => {
  const day = new Date('2026-08-12T12:00:00');
  const at = (h) => new Date(`2026-08-12T${h}:00:00`).toISOString();
  const entries = [
    { id: '1', owner_email: ME, logged_at: at('08'), food_id: 'p', quantity: 1, unit: 'serving' },
    { id: '2', owner_email: ME, logged_at: at('12'), food_id: 'p', quantity: 1.5, unit: 'serving' },
    { id: '3', owner_email: ME, logged_at: at('18'), food_id: 'p', quantity: 1, unit: 'serving', is_planned: true },
    { id: '4', owner_email: ME, logged_at: at('09'), food_id: 'p', quantity: 5, unit: 'serving', deleted_at: at('10') },
    { id: '5', owner_email: OTHER, logged_at: at('09'), food_id: 'p', quantity: 9, unit: 'serving' },
    { id: '6', owner_email: ME, logged_at: new Date('2026-08-11T12:00:00').toISOString(), food_id: 'p', quantity: 4, unit: 'serving' },
    { id: '7', owner_email: ME, logged_at: at('08'), food_id: 'r', quantity: 150, unit: 'g' },
    { id: '8', owner_email: ME, logged_at: at('13'), food_id: 'r', quantity: 150, unit: 'g' },
    { id: '9', owner_email: ME, logged_at: at('08'), food_id: 'm', quantity: 1, unit: 'serving' },
    { id: '10', owner_email: ME, logged_at: at('13'), food_id: 'm', quantity: 200, unit: 'g' },
  ];
  assert.equal(food.loggedAmountLabel(entries, ME, 'p', day), '3.5 servings', 'eaten and planned, not deleted, not hers, not yesterday');
  assert.equal(food.loggedAmountLabel(entries, ME, 'r', day), '300g');
  assert.equal(food.loggedAmountLabel(entries, ME, 'm', day), 'logged 2 times', 'servings and grams do not add');
  assert.equal(food.loggedAmountLabel(entries.slice(8, 9), ME, 'm', day), '1 serving');
  assert.equal(food.loggedAmountLabel(entries, ME, 'none', day), '');
  assert.equal(food.loggedAmountLabel(entries, ME, null, day), '');
});

test('lastEntryForFood returns the most recent, not the first', () => {
  const day = new Date('2026-08-10T12:00:00');
  assert.equal(food.lastEntryForFood(log, ME, 'f1', day).id, 'c');
  assert.equal(food.lastEntryForFood(log, ME, 'nope', day), null);
});

// ---- scaling ---------------------------------------------------------------

test('scaleMacros scales from the stored basis', () => {
  const perHundred = { serving_qty: 100, calories: 59, protein_g: 10.6, carbs_g: 3.5, fat_g: 0, fiber_g: 0, sodium_mg: 38 };
  const scaled = food.scaleMacros(perHundred, 170);
  assert.equal(scaled.calories, 100.3);
  assert.equal(scaled.protein_g, 18);
  assert.equal(scaled.sodium_mg, 64.6);
});

test('scaleMacros is identity for one serving of a per-serving food', () => {
  const perServing = { serving_qty: 1, calories: 120, protein_g: 25, carbs_g: 3, fat_g: 1.5, fiber_g: 0, sodium_mg: 60 };
  const scaled = food.scaleMacros(perServing, 1);

  // Field by field rather than deep-equal on the whole shape, which would break
  // every time a nutrient joins MACROS without saying anything about scaling.
  for (const [key, value] of Object.entries(perServing)) {
    if (key === 'serving_qty') continue;
    assert.equal(scaled[key], value, key);
  }

  // And what the food never carried stays unknown rather than becoming zero.
  assert.equal(scaled.saturated_fat_g, null);
  assert.equal(scaled.calcium_mg, null);
});

// ---- the nutrition label ----------------------------------------------------

const LABELLED = {
  calories: 150, fat_g: 5, saturated_fat_g: 3, trans_fat_g: 0, cholesterol_mg: 15,
  sodium_mg: 60, carbs_g: 8, fiber_g: 0, sugars_g: 6, added_sugars_g: 0,
  protein_g: 15, vitamin_d_mcg: 0, calcium_mg: 200, iron_mg: 0, potassium_mg: 240,
};

const row = (label, key) => [...label.rows, ...label.micros].find((r) => r.key === key);

test('the label prints in the order a label prints', () => {
  const label = food.nutritionLabel(LABELLED);
  assert.deepEqual(label.rows.map((r) => r.key), [
    'fat_g', 'saturated_fat_g', 'trans_fat_g', 'cholesterol_mg', 'sodium_mg',
    'carbs_g', 'fiber_g', 'sugars_g', 'added_sugars_g', 'protein_g',
  ]);
  assert.deepEqual(label.micros.map((r) => r.key),
    ['vitamin_d_mcg', 'calcium_mg', 'iron_mg', 'potassium_mg',
      'vitamin_a_mcg', 'vitamin_c_mg', 'vitamin_b12_mcg', 'magnesium_mg', 'zinc_mg']);
});

test('vitamins A, C, B12, magnesium and zinc print against their FDA daily values', () => {
  const label = food.nutritionLabel({ calories: 100, vitamin_a_mcg: 450, vitamin_c_mg: 9, vitamin_b12_mcg: 1.2, magnesium_mg: 42, zinc_mg: 2.2 });
  const shown = Object.fromEntries(label.printedMicros.map((r) => [r.key, [r.name, r.amount, r.percent]]));
  assert.deepEqual(shown, {
    vitamin_a_mcg: ['Vitamin A', '450mcg', 50],
    vitamin_c_mg: ['Vitamin C', '9mg', 10],
    vitamin_b12_mcg: ['Vitamin B12', '1.2mcg', 50],
    magnesium_mg: ['Magnesium', '42mg', 10],
    zinc_mg: ['Zinc', '2.2mg', 20],
  });
  assert.equal(label.hasDetail, true);
});

test('a day adds the new five like the rest: a gap is a gap, not a zero', () => {
  const label = food.dayNutritionLabel([
    { calories: 100, vitamin_c_mg: 30, zinc_mg: null },
    { calories: 100, vitamin_c_mg: 15 },
  ]);
  const c = label.printedMicros.find((r) => r.key === 'vitamin_c_mg');
  assert.equal(c.value, 45);
  assert.equal(c.percent, 50);
  assert.equal(label.printedMicros.some((r) => r.key === 'zinc_mg'), false, 'nobody reported zinc');
});

test('every stored nutrient has a column on both tables in the schema', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  for (const table of ['foods', 'food_log']) {
    const body = sql.match(new RegExp(`create table if not exists plates\\.${table} \\(([\\s\\S]*?)\\n\\);`))[1];
    for (const key of food.MACROS) assert.match(body, new RegExp(`\\n\\s+${key}\\s+numeric`), `${table}.${key}`);
  }
});

test('percentages are of the FDA daily value, and rounded', () => {
  const label = food.nutritionLabel(LABELLED);
  assert.equal(row(label, 'fat_g').percent, 6, '5 of 78 g');
  assert.equal(row(label, 'saturated_fat_g').percent, 15, '3 of 20 g');
  assert.equal(row(label, 'sodium_mg').percent, 3, '60 of 2300 mg');
  assert.equal(row(label, 'calcium_mg').percent, 15, '200 of 1300 mg');
});

test('the two rows with no established daily value show no percentage', () => {
  const label = food.nutritionLabel(LABELLED);
  assert.equal(row(label, 'trans_fat_g').percent, null);
  assert.equal(row(label, 'sugars_g').percent, null, 'total sugars has no DV; added sugars does');
  assert.equal(row(label, 'added_sugars_g').percent, 0);
  assert.equal(row(label, 'protein_g').percent, null, 'a label leaves protein blank');
});

test('unknown is blank and zero is zero, and they are not the same', () => {
  const label = food.nutritionLabel({ calories: 100, fat_g: 0, saturated_fat_g: null });

  const zero = row(label, 'fat_g');
  assert.equal(zero.value, 0);
  assert.equal(zero.amount, '0g', 'a food with no fat says so');
  assert.equal(zero.percent, 0);

  const unknown = row(label, 'saturated_fat_g');
  assert.equal(unknown.value, null);
  assert.equal(unknown.amount, null, 'a product that never reported it stays blank');
  assert.equal(unknown.percent, null, 'and gets no percentage of nothing');
});

test('a food carrying only the old six has no detail worth a panel', () => {
  const plain = { calories: 150, protein_g: 15, carbs_g: 8, fat_g: 5, fiber_g: 0, sodium_mg: 60 };
  assert.equal(food.nutritionLabel(plain).hasDetail, false);
  assert.equal(food.nutritionLabel(LABELLED).hasDetail, true);

  // One extra nutrient is enough to be worth showing.
  assert.equal(food.nutritionLabel({ ...plain, sugars_g: 6 }).hasDetail, true);
});

test('the label survives a food with nothing on it at all', () => {
  const label = food.nutritionLabel({});
  assert.equal(label.calories, null);
  assert.equal(label.hasDetail, false);
  assert.equal(label.rows.every((r) => r.amount === null), true);

  assert.equal(food.nutritionLabel(null).calories, null, 'and no food at all');
});

test('the label scales with the amount, because it reads a scaled snapshot', () => {
  // nutritionLabel takes macros, not a food — so two servings is the same call
  // on the output of scaleMacros, and the percentages double with it.
  const two = food.scaleMacros({ serving_qty: 1, ...LABELLED }, 2);
  const label = food.nutritionLabel(two);

  assert.equal(label.calories, 300);
  assert.equal(row(label, 'saturated_fat_g').amount, '6g');
  assert.equal(row(label, 'saturated_fat_g').percent, 30);
});

test('MACROS is the list, and the label is drawn from it', () => {
  // Pinned deliberately: every key here needs a column on plates.foods *and*
  // plates.food_log, or the first push jams the outbox on an unknown column.
  assert.deepEqual(food.MACROS, [
    'calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg',
    'saturated_fat_g', 'trans_fat_g', 'cholesterol_mg',
    'sugars_g', 'added_sugars_g',
    'vitamin_d_mcg', 'calcium_mg', 'iron_mg', 'potassium_mg',
    'vitamin_a_mcg', 'vitamin_c_mg', 'vitamin_b12_mcg', 'magnesium_mg', 'zinc_mg',
  ]);

  const printed = [...food.LABEL_ROWS, ...food.LABEL_MICROS].map((r) => r.key);
  for (const key of printed) {
    assert.ok(food.MACROS.includes(key), `${key} is printed but never stored`);
  }
});

test('scaleMacros keeps nulls null rather than turning them into zero', () => {
  const scaled = food.scaleMacros({ serving_qty: 1, calories: 100, protein_g: null }, 2);
  assert.equal(scaled.calories, 200);
  assert.equal(scaled.protein_g, null);
});

test('scaleMacros survives a zero or missing basis instead of dividing by zero', () => {
  assert.equal(food.scaleMacros({ serving_qty: 0, calories: 100 }, 5).calories, 500);
  assert.equal(Number.isFinite(food.scaleMacros({ calories: 100 }, 2).calories), true);
});

test('scaleMacros treats a zero quantity as zero, not as the whole serving', () => {
  assert.equal(food.scaleMacros({ serving_qty: 1, calories: 100 }, 0).calories, 0);
});

// ---- ranking ---------------------------------------------------------------

const foods = [
  { id: 'milk2', name: '2% Reduced Fat Milk', brand: 'Great Value', barcode: '222' },
  { id: 'whole', name: 'Milk, Whole', brand: 'Kroger', barcode: null },
  { id: 'pudding', name: 'Chocolate Pudding Cup', brand: 'Jell-O', barcode: null },
  { id: 'oats', name: 'Rolled Oats', brand: 'Quaker', barcode: null },
  { id: 'oatmilk', name: 'Oat Milk', brand: 'Oatly', barcode: null },
  { id: 'chicken', name: 'Chicken Breast, raw', brand: null, barcode: null },
  { id: 'gone', name: 'Deleted Food', brand: null, deleted_at: '2026-01-01' },
];

const history = [
  // Daily this week.
  ...Array.from({ length: 10 }, (_, i) => ({ food_id: 'oats', owner_email: ME, logged_at: daysAgo(i % 7), quantity: 40, unit: 'g' })),
  // Heavily eaten, but months ago.
  ...Array.from({ length: 20 }, (_, i) => ({ food_id: 'whole', owner_email: ME, logged_at: daysAgo(90 + i), quantity: 250, unit: 'ml' })),
  { food_id: 'milk2', owner_email: ME, logged_at: daysAgo(1), quantity: 1.5, unit: 'serving' },
  { food_id: 'oats', owner_email: OTHER, logged_at: daysAgo(0), quantity: 99, unit: 'g' },
];

test('rankFoods drops deleted foods', async () => {
  await atTime(NOW, () => {
    const ranked = food.rankFoods(foods, history, ME);
    assert.equal(ranked.some((f) => f.id === 'gone'), false);
  });
});

// The agent's case: oats logged as 50 g when the food was per 100 g, then the
// food was refreshed to 1 serving = 40 g. Quick + reused 50 as servings: 7600 kcal.
test('quick log converts the last amount when the food changed basis', async () => {
  const oats = { id: 'oats2', name: 'Oats', serving_qty: 1, serving_unit: 'serving', serving_size: 40, serving_size_unit: 'g', calories: 152 };
  const log = [{ food_id: 'oats2', owner_email: ME, logged_at: daysAgo(1), quantity: 50, unit: 'g' }];
  await atTime(NOW, () => {
    const [ranked] = food.rankFoods([oats], log, ME);
    assert.equal(ranked.lastQuantity, 1.25);
    assert.equal(ranked.lastUnit, 'serving');
    assert.equal(food.scaleMacros(oats, ranked.lastQuantity).calories, 190);
  });
});

test('a last amount that cannot be converted is dropped, not reused', () => {
  const perGram = { serving_qty: 100, serving_unit: 'g', calories: 380 };
  assert.deepEqual(food.lastAmount(perGram, 2, 'serving'), { lastQuantity: null, lastUnit: null });
  const noMeasure = { serving_qty: 1, serving_unit: 'serving', calories: 152 };
  assert.deepEqual(food.lastAmount(noMeasure, 50, 'g'), { lastQuantity: null, lastUnit: null });
});

test('a last amount in the same unit is kept as it was', () => {
  const perGram = { serving_qty: 100, serving_unit: 'g', calories: 380 };
  assert.deepEqual(food.lastAmount(perGram, 40, 'G'), { lastQuantity: 40, lastUnit: 'G' });
  assert.deepEqual(food.lastAmount(perGram, 40, null), { lastQuantity: 40, lastUnit: null });
  assert.deepEqual(food.lastAmount(perGram, null, 'g'), { lastQuantity: null, lastUnit: null });
});

test('recent beats more-but-older — frecency, not raw count', async () => {
  await atTime(NOW, () => {
    const ranked = food.rankFoods(foods, history, ME);
    const oats = ranked.find((f) => f.id === 'oats');
    const whole = ranked.find((f) => f.id === 'whole');

    assert.equal(oats.count, 10);
    assert.equal(whole.count, 20);              // twice as many logs
    assert.ok(oats.frecency > whole.frecency);  // and still ranks lower
    assert.ok(ranked.indexOf(oats) < ranked.indexOf(whole));
  });
});

test("rankFoods ignores the other person's log", async () => {
  await atTime(NOW, () => {
    const ranked = food.rankFoods(foods, history, ME);
    assert.equal(ranked.find((f) => f.id === 'oats').count, 10);   // not 11
  });
});

test('rankFoods carries the last amount and unit forward', async () => {
  await atTime(NOW, () => {
    const milk = food.rankFoods(foods, history, ME).find((f) => f.id === 'milk2');
    assert.equal(milk.lastQuantity, 1.5);
    assert.equal(milk.lastUnit, 'serving');
  });
});

test('rankFoods survives an unparseable logged_at', async () => {
  await atTime(NOW, () => {
    const ranked = food.rankFoods(foods, [{ food_id: 'oats', owner_email: ME, logged_at: 'not a date' }], ME);
    const oats = ranked.find((f) => f.id === 'oats');
    assert.equal(oats.count, 0);
    assert.equal(Number.isFinite(oats.frecency), true);
  });
});

// ---- search ----------------------------------------------------------------

const ranked = await atTime(NOW, () => food.rankFoods(foods, history, ME));
const names = (list) => list.map((f) => f.name);

test('an empty search returns everything, ranked', () => {
  assert.equal(food.searchFoods(ranked, '').length, ranked.length);
  assert.equal(food.searchFoods(ranked, '   ').length, ranked.length);
});

test('multi-word search matches regardless of word order', () => {
  assert.deepEqual(names(food.searchFoods(ranked, 'milk 2%')), ['2% Reduced Fat Milk']);
  assert.deepEqual(names(food.searchFoods(ranked, '2% milk')), ['2% Reduced Fat Milk']);
});

test('every word must land somewhere', () => {
  assert.deepEqual(food.searchFoods(ranked, 'milk pudding'), []);
  assert.deepEqual(food.searchFoods(ranked, 'zzz'), []);
});

test('search matches on brand as well as name', () => {
  assert.deepEqual(names(food.searchFoods(ranked, 'quaker')), ['Rolled Oats']);
});

test('a scanned barcode you already own beats everything', () => {
  const hits = food.searchFoods(ranked, '222');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '2% Reduced Fat Milk');
});

test('search is case-insensitive', () => {
  assert.deepEqual(names(food.searchFoods(ranked, 'ROLLED OATS')), ['Rolled Oats']);
});

test('a weak text match never outranks a staple on history alone', () => {
  // "oat" hits Rolled Oats (eaten daily) and Oat Milk (never eaten).
  const hits = names(food.searchFoods(ranked, 'oat'));
  assert.equal(hits[0], 'Rolled Oats');
  assert.ok(hits.includes('Oat Milk'));
});

// ---- lookup-result scoring -------------------------------------------------

const score = (q, draft) => food.scoreDraft(q.toLowerCase().split(/\s+/), draft);

test('the head noun separates milk from pudding made with milk', () => {
  const milk = score('milk 2%', { name: 'Milk, reduced fat, fluid, 2% milkfat', brand: null });
  const pudding = score('milk 2%', { name: 'Puddings, chocolate, dry mix, prepared with 2% milk', brand: null });
  assert.ok(milk > pudding * 2, `milk ${milk} should dominate pudding ${pudding}`);
});

test('a brand-only search returns that brand instead of scoring zero', () => {
  const s = score('myprotein', { name: 'Impact Whey Protein, Chocolate Brownie', brand: 'Myprotein' });
  assert.ok(s > 0, 'a brand match must not be wiped out by the padding penalty');
});

test('brand words match on word boundaries, not substrings', () => {
  // "myprotein".includes("protein") is true; that must not make "protein" a brand word.
  const s = score('myprotein protein powder', { name: 'Impact Whey Protein', brand: 'Myprotein' });
  const noBrand = score('myprotein protein powder', { name: 'Impact Whey Protein', brand: null });
  assert.ok(s >= noBrand);
});

test('a brand word cannot win the head-noun bonus', () => {
  const real = score('great value peanut butter', { name: 'Peanut Butter, Creamy', brand: 'Great Value' });
  const cookies = score('great value peanut butter', { name: 'Great Value Sandwich Cookies, Peanut Butter', brand: 'Great Value' });
  assert.ok(real > cookies, `peanut butter ${real} should beat cookies ${cookies}`);
});

test('restating the brand in the product name earns no advantage', () => {
  const tea = score('great value', { name: 'Great Value Black Tea', brand: 'Great Value' });
  const milk = score('great value', { name: '2% Reduced Fat Milk', brand: 'Great Value' });
  assert.equal(Math.round(tea), Math.round(milk));
});

test('a branded name is read from its last word, a USDA description from its first', () => {
  const branded = score('milk', { name: 'Great Value Whole Milk', brand: 'Great Value' });
  const sr = score('milk', { name: 'Milk, reduced fat, fluid', brand: null });
  assert.ok(branded > 0 && sr > 0);
  // The SR trap: a description ending in "milk" that is not milk.
  const trap = score('milk', { name: 'Puddings, chocolate, prepared with 2% milk', brand: null });
  assert.ok(sr > trap * 2);
});

test('coverage multiplies: half an answer loses to a full one', () => {
  const half = score('milk 2%', { name: 'Milk Chocolate Candy Bar', brand: 'Hershey' });
  const full = score('milk 2%', { name: 'Milk, reduced fat, fluid, 2% milkfat', brand: null });
  assert.ok(full > half * 2);
});

test('other-market listings are demoted but not dropped', () => {
  const latin = score('myprotein impact whey', { name: 'Impact Whey Protein MyProtein', brand: 'Myprotein' });
  const cyrillic = score('myprotein impact whey', { name: 'Протеин MyProtein Impact Whey Protein', brand: null });
  assert.ok(cyrillic > 0, 'demoted, not filtered out');
  assert.ok(latin > cyrillic, `latin ${latin} should beat cyrillic ${cyrillic}`);
});

test('accented Latin is not treated as another market', () => {
  // Scored on a word both names share, so this isolates the demotion from the
  // accent-folding question below.
  const plain = score('dessert', { name: 'Creme Brulee Dessert', brand: null });
  const accented = score('dessert', { name: 'Crème Brûlée Dessert', brand: null });
  assert.ok(accented >= plain * 0.9, 'accents must not trigger the demotion');
});

test('accents are folded, so a plain query finds an accented name', () => {
  assert.ok(score('creme brulee', { name: 'Crème Brûlée Dessert', brand: null }) > 0);
  assert.ok(score('jalapeno', { name: 'Jalapeño Poppers', brand: null }) > 0);
});

test('a query that matches nothing scores zero', () => {
  assert.equal(score('zzz', { name: 'Milk', brand: null }), 0);
});

// ---- dedupe and merge ------------------------------------------------------

test('matchesDraft pairs on barcode', () => {
  assert.equal(food.matchesDraft({ barcode: '222', name: 'A' }, { barcode: '222', name: 'B' }), true);
});

test('matchesDraft pairs on name and brand when there is no barcode', () => {
  assert.equal(food.matchesDraft({ name: ' Milk ', brand: 'GV' }, { name: 'milk', brand: 'gv' }), true);
  assert.equal(food.matchesDraft({ name: 'Milk', brand: 'GV' }, { name: 'Milk', brand: 'Other' }), false);
});

test('mergeDrafts keeps the earlier source on a collision', () => {
  const usda = [{ draft: { name: 'Milk', brand: 'GV', barcode: '9' }, missing: [], source: 'USDA' }];
  const off = [{ draft: { name: 'Milk different name', brand: null, barcode: '9' }, missing: [], source: 'OFF' }];
  const merged = food.mergeDrafts([usda, off], 'milk');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].source, 'USDA');
});

test('mergeDrafts survives either source being empty', () => {
  const one = [{ draft: { name: 'Milk', brand: null, barcode: '1' }, missing: [], source: 'OFF' }];
  assert.equal(food.mergeDrafts([[], one], 'milk').length, 1);
  assert.equal(food.mergeDrafts([one, []], 'milk').length, 1);
  assert.equal(food.mergeDrafts([[], []], 'milk').length, 0);
});

test('mergeDrafts drops results that answer nothing', () => {
  const junk = [{ draft: { name: 'Sardines', brand: null, barcode: '1' }, missing: [], source: 'OFF' }];
  assert.equal(food.mergeDrafts([junk], 'milk').length, 0);
});

// ---- meals -----------------------------------------------------------------

const byId = new Map([
  ['whey', { id: 'whey', name: 'Whey', serving_qty: 1, serving_unit: 'serving', calories: 120, protein_g: 25, carbs_g: 3, fat_g: 1.5, fiber_g: 0, sodium_mg: 60 }],
]);

test('comboTotals sums items that point at real foods, scaled by quantity', () => {
  const combo = { items: [{ food_id: 'whey', quantity: 2, unit: 'serving' }] };
  assert.equal(food.comboTotals(combo, byId).calories, 240);
  assert.equal(food.comboTotals(combo, byId).protein_g, 50);
});

test('comboTotals sums snapshot items that carry their own macros', () => {
  const combo = { items: [
    { food_id: null, name: 'Chicken', quantity: 1, unit: 'serving', calories: 245, protein_g: 46, carbs_g: 0, fat_g: 5 },
    { food_id: null, name: 'Rice', quantity: 1, unit: 'serving', calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0 },
  ] };
  assert.equal(food.comboTotals(combo, byId).calories, 450);
});

test('comboTotals scales a snapshot item too', () => {
  const combo = { items: [{ food_id: null, name: 'Chicken', quantity: 2, unit: 'serving', calories: 245 }] };
  assert.equal(food.comboTotals(combo, byId).calories, 490);
});

test('comboTotals mixes both kinds of item', () => {
  const combo = { items: [
    { food_id: 'whey', quantity: 1, unit: 'serving' },
    { food_id: null, name: 'Banana', quantity: 1, unit: 'serving', calories: 105 },
  ] };
  assert.equal(food.comboTotals(combo, byId).calories, 225);
});

test('an item pointing at a removed food contributes zero, not NaN', () => {
  const combo = { items: [{ food_id: 'deleted', name: 'Ghost', quantity: 1, unit: 'g' }] };
  const totals = food.comboTotals(combo, byId);
  assert.equal(totals.calories, 0);
  for (const m of food.MACROS) assert.equal(Number.isFinite(totals[m]), true);
});

test('comboTotals of an empty or itemless meal is zero', () => {
  assert.equal(food.comboTotals({ items: [] }, byId).calories, 0);
  assert.equal(food.comboTotals({}, byId).calories, 0);
});

test('ownedCombos filters to you, alive, sorted by name', () => {
  const all = [
    { id: '1', name: 'Zebra', owner_email: ME },
    { id: '2', name: 'Apple', owner_email: ME },
    { id: '3', name: 'Hers', owner_email: OTHER },
    { id: '4', name: 'Old', owner_email: ME, deleted_at: '2026-01-01' },
  ];
  assert.deepEqual(food.ownedCombos(all, ME).map((c) => c.name), ['Apple', 'Zebra']);
});

test('searchCombos ranks meals by how well the name matches', () => {
  const mine = [{ id: '1', name: 'Protein Shake' }, { id: '2', name: 'Overnight Oats' }];
  assert.deepEqual(food.searchCombos(mine, 'shake').map((c) => c.name), ['Protein Shake']);
  assert.deepEqual(food.searchCombos(mine, 'oat').map((c) => c.name), ['Overnight Oats']);
  assert.deepEqual(food.searchCombos(mine, 'zzz'), []);
  assert.equal(food.searchCombos(mine, '').length, 2);
});

// ---- ways of saying how much -----------------------------------------------
//
// Four lenses onto one stored number. The property that matters is the round
// trip: whichever one you type in, what lands in the log is a quantity in the
// food's own unit, and reading it back through the same lens gives you what you
// typed. Anything else and switching chips would walk the amount.

const YOGHURT = {                       // logged in servings, one serving = 170 g
  serving_unit: 'serving', serving_qty: 1,
  serving_size: 170, serving_size_unit: 'g',
  calories: 150, protein_g: 15,
};

const RICE = {                          // logged by weight, macros per 100 g
  serving_unit: 'g', serving_qty: 100,
  serving_size: null, serving_size_unit: null,
  calories: 130, protein_g: 2.7,
};

const SODA = {                          // a volume, so millilitres and fl oz
  serving_unit: 'serving', serving_qty: 1,
  serving_size: 355, serving_size_unit: 'ml',
  calories: 140,
};

test('a food logged in servings can be seen four ways', () => {
  assert.deepEqual(food.lensesFor(YOGHURT).map((l) => l.key),
    ['serving', 'measure', 'imperial', 'kcal']);
  assert.deepEqual(food.lensesFor(YOGHURT).map((l) => l.label),
    ['Servings', 'g', 'oz', 'kcal']);
});

test('a volume offers millilitres and fluid ounces, not grams', () => {
  assert.deepEqual(food.lensesFor(SODA).map((l) => l.label), ['Servings', 'ml', 'fl oz', 'kcal']);
});

test('a food logged by weight is already its own measure', () => {
  // No serving size on record, and it does not need one: grams are the unit.
  const keys = food.lensesFor(RICE).map((l) => l.key);
  assert.deepEqual(keys, ['measure', 'imperial', 'kcal']);
  assert.equal(keys.includes('serving'), false, 'nothing says what a serving of it is');
});

test('one serving reads the same amount through every lens', () => {
  assert.equal(food.fromQuantity(YOGHURT, 1, 'serving'), 1);
  assert.equal(food.fromQuantity(YOGHURT, 1, 'measure'), 170);
  assert.equal(food.fromQuantity(YOGHURT, 1, 'imperial'), 6);      // 170 g ≈ 5.996 oz
  assert.equal(food.fromQuantity(YOGHURT, 1, 'kcal'), 150);
  assert.equal(food.fromQuantity(YOGHURT, 1.5, 'kcal'), 225,
    'the quick-add row shows this for last time\'s amount, not one serving\'s worth');
});

test('every lens round-trips back to the quantity that gets stored', () => {
  // Quantities in each food's own unit, so these are amounts someone eats:
  // servings for the yoghurt and the can, grams for the rice.
  for (const [item, lenses, amounts] of [
    [YOGHURT, ['serving', 'measure', 'imperial', 'kcal'], [0.5, 1, 2.25, 7]],
    [RICE, ['measure', 'imperial', 'kcal'], [10, 45, 100, 225]],
    [SODA, ['serving', 'measure', 'imperial', 'kcal'], [0.5, 1, 2]],
  ]) {
    for (const lens of lenses) {
      for (const quantity of amounts) {
        const shown = food.fromQuantity(item, quantity, lens);
        const back = food.toQuantity(item, shown, lens);
        // Relative, because the trip goes through a rounded display on purpose.
        assert.ok(Math.abs(back - quantity) / quantity < 0.02,
          `${lens} walked ${quantity} to ${back} via ${shown}`);
      }
    }
  }
});

test('tapping through every chip and back comes home to the same amount', () => {
  // What setSheetLens does on each tap: read the quantity through the lens you
  // are leaving, write it through the one you are arriving at. Four hops must
  // not walk the amount, or the number drifts every time you change your mind.
  const hop = (item, quantity, lens) => food.toQuantity(item, food.fromQuantity(item, quantity, lens), lens);

  for (const [item, order, start] of [
    [YOGHURT, ['serving', 'measure', 'imperial', 'kcal', 'serving'], 2],
    [SODA, ['serving', 'imperial', 'measure', 'kcal', 'serving'], 1],
    [RICE, ['measure', 'imperial', 'kcal', 'measure'], 150],
  ]) {
    let quantity = start;
    for (const lens of order) quantity = hop(item, quantity, lens);
    assert.ok(Math.abs(quantity - start) / start < 0.02,
      `${order.join(' -> ')} walked ${start} to ${quantity}`);
  }
});

test('a coarse lens cannot describe a fine amount, and does not pretend to', () => {
  // Half a gram of rice is 0.65 kcal. Shown as a whole number of calories — which
  // is the right display for every amount anyone eats — it reads 1, and 1 kcal of
  // rice is 0.77 g. The loss is in the lens, not the arithmetic: switch to a unit
  // coarser than the amount and the amount is gone.
  assert.equal(food.fromQuantity(RICE, 0.5, 'kcal'), 1);
  assert.equal(food.toQuantity(RICE, 1, 'kcal'), 0.77);

  // Which is why the ones people use keep their precision.
  assert.equal(food.toQuantity(RICE, food.fromQuantity(RICE, 100, 'kcal'), 'kcal'), 100);
});

test('grams convert to ounces at the real ratio, not a rounded one', () => {
  assert.equal(food.toQuantity(RICE, 1, 'imperial'), 28.35, 'one ounce of rice, in grams');
  assert.equal(food.fromQuantity(RICE, 100, 'imperial'), 3.53);
  assert.equal(food.toQuantity(SODA, 12, 'imperial'), 1,
    'a twelve fl oz can is one 355 ml serving');
});

test('calories are a lens like any other, and scale the macros with them', () => {
  // 300 kcal of yoghurt is two servings, which is 340 g and 30 g of protein.
  const q = food.toQuantity(YOGHURT, 300, 'kcal');
  assert.equal(q, 2);
  assert.equal(food.fromQuantity(YOGHURT, q, 'measure'), 340);
  assert.equal(food.scaleMacros(YOGHURT, q).protein_g, 30);
});

test('a food with no calories on it cannot be logged by calories', () => {
  const unknown = { ...RICE, calories: null };
  assert.equal(food.lensesFor(unknown).some((l) => l.key === 'kcal'), false);
  assert.equal(food.toQuantity(unknown, 300, 'kcal'), 0, 'and never divides by nothing');
});

test('the slider means the same thing on every food', () => {
  assert.deepEqual(food.LENS_MAX, { serving: 10, count: 40, measure: 500, imperial: 20, kcal: 1500 });
  assert.deepEqual(food.LENS_STEP, { serving: 0.25, count: 1, measure: 5, imperial: 0.25, kcal: 10 });
});

// ---- made vs logged -----------------------------------------------------------
// Every lookup hit is written as a food when it is logged, so owner_email marks
// all of them. "My foods" meant the whole list until this drew the line.

test('isCreated is true only for a food typed in by hand', () => {
  assert.equal(food.isCreated({ source: 'manual' }), true);
  assert.equal(food.isCreated({ source: 'usda' }), false);
  assert.equal(food.isCreated({ source: 'off' }), false);
  assert.equal(food.isCreated({ source: 'label_photo' }), false);
  assert.equal(food.isCreated({ source: 'recipe' }), false);
});

test('isCreated treats a food with no source as made, since it predates the column', () => {
  assert.equal(food.isCreated({}), true);
  assert.equal(food.isCreated({ source: null }), true);
  assert.equal(food.isCreated(null), true);
});

// ---- a label for ordinary foods too ----------------------------------------

test('a food with only the basics still gets a label', () => {
  // What a hand-entered or saved food usually carries. Before printedRows this
  // produced hasDetail:false and the label was hidden outright.
  const basic = { calories: 39, protein_g: 0, carbs_g: 17, fat_g: 0, fiber_g: 9, sodium_mg: 25 };
  const label = food.nutritionLabel(basic);

  assert.equal(label.hasAny, true, 'there is plainly something to show');
  assert.equal(label.hasDetail, false, 'but nothing beyond the six');
  assert.deepEqual(label.printedRows.map((r) => r.key),
    ['fat_g', 'sodium_mg', 'carbs_g', 'fiber_g', 'protein_g']);
  assert.deepEqual(label.printedMicros, []);
});

test('unpublished figures are omitted, not printed as dashes', () => {
  const label = food.nutritionLabel({ calories: 100, protein_g: 5 });
  assert.deepEqual(label.printedRows.map((r) => r.key), ['protein_g']);
  assert.ok(label.rows.length > label.printedRows.length, 'the full list is still there');
  assert.ok(label.rows.every((r) => 'value' in r), 'and still carries the nulls');
});

test('a food with nothing at all has no label to show', () => {
  const label = food.nutritionLabel({});
  assert.equal(label.hasAny, false);
  assert.deepEqual(label.printedRows, []);
  assert.deepEqual(label.printedMicros, []);
});

test('calories alone are enough to be worth a label', () => {
  const label = food.nutritionLabel({ calories: 90 });
  assert.equal(label.hasAny, true);
  assert.equal(label.calories, 90);
  assert.deepEqual(label.printedRows, [], 'even with no rows under it');
});

test('a zero is published data and prints; null does not', () => {
  const label = food.nutritionLabel({ calories: 0, fat_g: 0, sugars_g: null });
  assert.deepEqual(label.printedRows.map((r) => r.key), ['fat_g']);
  assert.equal(label.printedRows[0].amount, '0g', 'zero fat is a fact, not a gap');
  assert.equal(label.hasAny, true);
});

test('micros print separately when the source has them', () => {
  const label = food.nutritionLabel({ calories: 100, calcium_mg: 260, iron_mg: 1.8 });
  assert.deepEqual(label.printedMicros.map((r) => r.key), ['calcium_mg', 'iron_mg']);
  assert.equal(label.printedMicros[0].percent, 20, '260 of 1300');
});

// ---- refreshing API foods --------------------------------------------------

const NOW_MS = Date.parse('2026-08-31T12:00:00Z');
const daysBefore = (n) => new Date(NOW_MS - n * 86_400_000).toISOString();

const apiFood = (name, over = {}) => ({
  id: name, owner_email: ME, name, source: 'off', barcode: '123', ...over,
});

test('only API foods with a barcode are ever refreshed', () => {
  const foods = [
    apiFood('scanned'),
    apiFood('typed', { source: 'manual' }),
    apiFood('photographed', { source: 'label_photo', barcode: null }),
    apiFood('usda', { source: 'usda' }),
    apiFood('no barcode', { barcode: null }),
    apiFood('someone else', { owner_email: 'her@example.com' }),
    apiFood('deleted', { deleted_at: daysBefore(1) }),
  ];
  const due = food.refreshableFoods(foods, ME, { now: NOW_MS, limit: 99 });
  assert.deepEqual(due.map((f) => f.name), ['scanned']);
});

test('a food checked recently is left alone', () => {
  const foods = [
    apiFood('fresh', { refreshed_at: daysBefore(2) }),
    apiFood('stale', { refreshed_at: daysBefore(40) }),
    apiFood('never'),
  ];
  const due = food.refreshableFoods(foods, ME, { now: NOW_MS, limit: 99 });
  assert.deepEqual(due.map((f) => f.name), ['never', 'stale'],
    'longest unchecked first, and the recent one not at all');
});

test('the batch is capped so a big library cannot flood the network', () => {
  const foods = Array.from({ length: 20 }, (_, i) => apiFood(`f${i}`));
  assert.equal(food.refreshableFoods(foods, ME, { now: NOW_MS }).length, 8);
});

test('mergeRefresh reports what actually moved', () => {
  const existing = { calories: 190, protein_g: 22, serving_size: 114, serving_text: null };
  const draft = { calories: 210, protein_g: 22, serving_size: 120, serving_text: '2 skewers' };
  const result = food.mergeRefresh(existing, draft);

  assert.equal(result.changed, true);
  assert.deepEqual(Object.keys(result.fields).sort(),
    ['calories', 'serving_size', 'serving_text']);
  assert.deepEqual(result.changes.find((c) => c.key === 'calories'), { key: 'calories', from: 190, to: 210 });
});

test('an unchanged food produces no write at all', () => {
  const same = { calories: 190, protein_g: 22, serving_unit: 'serving' };
  const result = food.mergeRefresh(same, { ...same });
  assert.equal(result.changed, false);
  assert.deepEqual(result.fields, {});
});

test('a figure the source has dropped does not blank the stored one', () => {
  // OFF entries lose values to unrelated edits; a label that empties itself is
  // worse than one a month out of date.
  const existing = { calories: 190, fiber_g: 3, sodium_mg: 400 };
  const result = food.mergeRefresh(existing, { calories: 190, fiber_g: null, sodium_mg: undefined });
  assert.equal(result.changed, false);
  assert.deepEqual(result.fields, {});
});

test('mergeRefresh never touches identity, only the figures', () => {
  const existing = { name: 'Mine', brand: 'Mine', barcode: '123', calories: 100 };
  const draft = { name: 'Theirs', brand: 'Theirs', barcode: '999', calories: 120 };
  const result = food.mergeRefresh(existing, draft);

  assert.deepEqual(Object.keys(result.fields), ['calories']);
});

test('a numeric string is not a change worth writing', () => {
  const result = food.mergeRefresh({ serving_size: 355 }, { serving_size: '355' });
  assert.equal(result.changed, false);
});

test('refreshApiFoods writes what moved and stamps what it checked', async () => {
  const stored = apiFood('Skewers', { calories: 190, serving_text: null });
  await local.save('foods', stored, ME);

  const lookup = async () => ({
    status: 'found',
    draft: { calories: 210, serving_text: '2 skewers (114 g)' },
  });
  const out = await food.refreshApiFoods([stored], ME, lookup, { now: NOW_MS });

  assert.equal(out.checked, 1);
  assert.equal(out.updated.length, 1);
  assert.deepEqual(out.updated[0].changes.map((c) => c.key), ['calories', 'serving_text']);

  const after = await local.get('foods', stored.id);
  assert.equal(after.calories, 210);
  assert.equal(after.serving_text, '2 skewers (114 g)');
  assert.ok(after.refreshed_at, 'stamped, so it is not re-checked tomorrow');
});

test('a failed lookup leaves the food alone and unstamped', async () => {
  const stored = apiFood('Flaky', { id: 'flaky', calories: 190 });
  await local.save('foods', stored, ME);

  const out = await food.refreshApiFoods([stored], ME, async () => { throw new Error('offline'); },
    { now: NOW_MS });

  assert.equal(out.checked, 0);
  const after = await local.get('foods', 'flaky');
  assert.equal(after.calories, 190);
  assert.equal(after.refreshed_at ?? null, null, 'so it comes round again next time');
});

test('a barcode the source no longer knows is not treated as an empty food', async () => {
  const stored = apiFood('Gone', { id: 'gone', calories: 190 });
  await local.save('foods', stored, ME);

  await food.refreshApiFoods([stored], ME, async () => ({ status: 'not_found' }), { now: NOW_MS });

  const after = await local.get('foods', 'gone');
  assert.equal(after.calories, 190, 'the local copy is the fallback, not the casualty');
});

test('refreshApiFoods leaves hand-entered foods entirely alone', async () => {
  const mine = apiFood('Typed', { id: 'typed', source: 'manual', calories: 100 });
  await local.save('foods', mine, ME);

  let called = false;
  const out = await food.refreshApiFoods([mine], ME, async () => { called = true; }, { now: NOW_MS });

  assert.equal(called, false, 'not even looked up');
  assert.equal(out.checked, 0);
  assert.equal((await local.get('foods', 'typed')).calories, 100);
});

test('a refresh carries the whole label, not just the six', async () => {
  const stored = apiFood('Oreo', { id: 'oreo', calories: 160, saturated_fat_g: null });
  await local.save('foods', stored, ME);

  const lookup = async () => ({
    status: 'found',
    draft: {
      calories: 160, saturated_fat_g: 2.5, sugars_g: 14, cholesterol_mg: 0,
      calcium_mg: 20, iron_mg: 1.1, potassium_mg: 55, vitamin_d_mcg: 0.2,
    },
  });
  await food.refreshApiFoods([stored], ME, lookup, { now: NOW_MS });

  const after = await local.get('foods', 'oreo');
  assert.equal(after.saturated_fat_g, 2.5);
  assert.equal(after.sugars_g, 14);
  assert.equal(after.calcium_mg, 20);
  assert.equal(after.potassium_mg, 55);
  assert.equal(after.vitamin_d_mcg, 0.2);
});

test('every nutrient the label can print is refreshable', () => {
  // The label reads food.MACROS; anything missing from the refresh set would be
  // a row that can never be filled in after the fact.
  const draft = Object.fromEntries(food.MACROS.map((m) => [m, 7]));
  const result = food.mergeRefresh({}, draft);
  assert.deepEqual(Object.keys(result.fields).sort(), [...food.MACROS].sort());
});

test('the draft save enumerates nothing — it spreads food.MACROS', async () => {
  // This is the bug that lost saturated fat, sugars, cholesterol and every
  // micronutrient on 27 scanned foods: lookup.js read them, the columns existed
  // to hold them, and the save named its fields one by one and dropped the rest.
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const src = await readFile(fileURLToPath(new URL('../docs/js/app.js', import.meta.url)), 'utf8');

  assert.match(src, /\.\.\.Object\.fromEntries\(food\.MACROS\.map\(\(m\) => \[m, numeric\(d\[m\]\)\]\)\)/,
    'the food draft must save every nutrient, not a hand-written subset');
  assert.doesNotMatch(src, /fiber_g: numeric\(d\.fiber_g\)/,
    'the enumerated list should be gone, not merely supplemented');
});

// ---- the day's full label -----------------------------------------------------

test('dayLabel sums every line across the day', () => {
  const label = food.dayNutritionLabel([
    { calories: 500, fat_g: 10, sodium_mg: 300, potassium_mg: 400 },
    { calories: 300, fat_g: 5, sodium_mg: 200, potassium_mg: 100 },
  ]);
  assert.equal(label.calories, 800);
  assert.equal(label.rows.find((r) => r.key === 'fat_g').value, 15);
  assert.equal(label.micros.find((r) => r.key === 'potassium_mg').value, 500);
  assert.equal(label.partial, false);
});

test('a nutrient nobody reported stays off the label instead of printing as zero', () => {
  // Unknown and zero are different statements; sumTotals coerces to 0 for the
  // macro bars, but the label must not claim 0mg of a thing nobody measured.
  const label = food.dayNutritionLabel([
    { calories: 500, fat_g: 10 },
    { calories: 300, fat_g: 5 },
  ]);
  assert.equal(label.printedMicros.length, 0);
  assert.equal(label.micros.find((r) => r.key === 'potassium_mg').value, null);
});

test('a line only some foods reported still prints, and the label says partial', () => {
  const label = food.dayNutritionLabel([
    { calories: 500, fat_g: 10, potassium_mg: 400 },
    { calories: 300, fat_g: 5 },
  ]);
  assert.equal(label.micros.find((r) => r.key === 'potassium_mg').value, 400);
  assert.equal(label.partial, true, 'an undercount must announce itself');
});

test('dayLabel of an empty day has nothing to print', () => {
  const label = food.dayNutritionLabel([]);
  assert.equal(label.hasAny, false);
  assert.equal(label.partial, false);
});

// ---- who contributed to a label line --------------------------------------------

test('nutrientContributions lists shares largest first', () => {
  const { items, unreported } = food.nutrientContributions([
    { id: 'a', description: 'Chicken', sodium_mg: 640 },
    { id: 'b', description: 'Shake', sodium_mg: 200 },
    { id: 'c', description: 'Rice', sodium_mg: 950 },
  ], 'sodium_mg');
  assert.deepEqual(items.map((i) => i.description), ['Rice', 'Chicken', 'Shake']);
  assert.equal(unreported, 0);
});

test('a reported zero is a share; an unreported line is a count', () => {
  // Zero answered the question; silence did not. The sheet lists the first and
  // counts the second, because "contributed nothing" and "contributed an
  // unknown amount" are different claims.
  const { items, unreported } = food.nutrientContributions([
    { id: 'a', description: 'Water', sodium_mg: 0 },
    { id: 'b', description: 'Mystery', sodium_mg: null },
    { id: 'c', description: 'Homemade', sodium_mg: undefined },
  ], 'sodium_mg');
  assert.deepEqual(items.map((i) => i.description), ['Water']);
  assert.equal(unreported, 2);
});

test('nutrientContributions of an empty day is empty, not an error', () => {
  assert.deepEqual(food.nutrientContributions([], 'sodium_mg'), { items: [], unreported: 0 });
  assert.deepEqual(food.nutrientContributions(undefined, 'sodium_mg'), { items: [], unreported: 0 });
});

// ---- the week's average day -----------------------------------------------------

test('weeklyNutritionLabel averages across logged days only', () => {
  const now = new Date(2026, 8, 8, 12);
  const log = [
    { owner_email: 'c@x.com', logged_at: new Date(2026, 8, 8, 9).toISOString(), calories: 2000, protein_g: 150 },
    { owner_email: 'c@x.com', logged_at: new Date(2026, 8, 7, 9).toISOString(), calories: 1000, protein_g: 50 },
    { owner_email: 'c@x.com', logged_at: new Date(2026, 8, 7, 13).toISOString(), calories: 800, protein_g: 70 },
    // Three unlogged days in between must not dilute the average.
  ];
  const label = food.weeklyNutritionLabel(log, 'c@x.com', { end: now });
  assert.equal(label.loggedDays, 2);
  assert.equal(label.calories, Math.round((2000 + 1800) / 2));
  assert.equal(label.rows.find((r) => r.key === 'protein_g').value, (150 + 120) / 2);
});

test('weeklyNutritionLabel ignores entries outside the window and other owners', () => {
  const now = new Date(2026, 8, 8, 12);
  const log = [
    { owner_email: 'c@x.com', logged_at: new Date(2026, 8, 8, 9).toISOString(), calories: 2000 },
    { owner_email: 'c@x.com', logged_at: new Date(2026, 7, 20, 9).toISOString(), calories: 9000 },
    { owner_email: 'a@x.com', logged_at: new Date(2026, 8, 8, 9).toISOString(), calories: 9000 },
  ];
  const label = food.weeklyNutritionLabel(log, 'c@x.com', { end: now });
  assert.equal(label.loggedDays, 1);
  assert.equal(label.calories, 2000);
});

test('weekContributions sums each food across the week, as its share of the average day', () => {
  const now = new Date(2026, 8, 8, 12);
  const at = (d, h) => new Date(2026, 8, d, h).toISOString();
  const log = [
    { id: 'a', owner_email: 'c@x.com', logged_at: at(8, 9), food_id: 'shake', description: 'Protein Shake', calories: 380, sodium_mg: 390 },
    { id: 'b', owner_email: 'c@x.com', logged_at: at(7, 9), food_id: 'shake', description: 'Protein Shake', calories: 380, sodium_mg: 390 },
    { id: 'c', owner_email: 'c@x.com', logged_at: at(7, 13), food_id: 'bowl', description: 'Breakfast Bowl', calories: 460, sodium_mg: 990 },
    { id: 'd', owner_email: 'c@x.com', logged_at: at(8, 13), description: 'Apple', calories: 80, sodium_mg: null },
    { id: 'e', owner_email: 'c@x.com', logged_at: at(7, 15), description: 'apple', calories: 80 },
  ];
  const label = food.weeklyNutritionLabel(log, 'c@x.com', { end: now });
  assert.equal(label.entries.length, 5, 'the label hands over the entries it averaged');

  const cal = food.weekContributions(label.entries, 'calories', label.loggedDays);
  assert.deepEqual(cal.items.map((i) => [i.description, i.value, i.times]),
    [['Protein Shake', 380, 2], ['Breakfast Bowl', 230, 1], ['Apple', 80, 2]],
    'the same food on two days is one line, worth its share of the average day; no food id groups by name');
  assert.equal(cal.items.reduce((n, i) => n + i.value, 0), label.calories, 'the lines add up to the label');

  const sodium = food.weekContributions(label.entries, 'sodium_mg', label.loggedDays);
  assert.deepEqual(sodium.items.map((i) => [i.description, i.value]), [['Breakfast Bowl', 495], ['Protein Shake', 390]]);
  assert.equal(sodium.unreported, 2, 'the apples never said, so they are counted, not listed as zero');
});

test('weekContributions of an empty week is empty', () => {
  assert.deepEqual(food.weekContributions([], 'calories', 0), { items: [], unreported: 0 });
});

test('an empty week has no label and says zero logged days', () => {
  const label = food.weeklyNutritionLabel([], 'c@x.com');
  assert.equal(label.loggedDays, 0);
  assert.equal(label.hasAny, false);
});

// ---- complete days ---------------------------------------------------------------

const MARK_ME = 'c@x.com';
const mark = (day, complete, updated_at = '2026-10-01T10:00:00Z', extra = {}) =>
  ({ id: `m-${day}-${updated_at}`, owner_email: MARK_ME, day, complete, updated_at, ...extra });

test('isComplete answers true, false, or never-reviewed', () => {
  const marks = [mark('2026-09-30', true), mark('2026-09-29', false)];
  assert.equal(food.isComplete(marks, MARK_ME, '2026-09-30'), true);
  assert.equal(food.isComplete(marks, MARK_ME, '2026-09-29'), false);
  assert.equal(food.isComplete(marks, MARK_ME, '2026-09-28'), null);
  assert.equal(food.isComplete(marks, 'a@x.com', '2026-09-30'), null, 'marks are per person');
});

test('two devices marking the same day offline: the newer verdict wins', () => {
  const marks = [
    mark('2026-09-30', true, '2026-10-01T08:00:00Z'),
    mark('2026-09-30', false, '2026-10-01T09:00:00Z'),
  ];
  assert.equal(food.isComplete(marks, MARK_ME, '2026-09-30'), false);
});

test('setDayMark updates the existing row rather than growing a second verdict', async () => {
  const first = await food.setDayMark([], MARK_ME, '2026-09-30', true);
  // Without this line the test passed with first.id === second.id === undefined
  // while every real device threw: a first-time mark must actually get an id.
  assert.ok(first.id, 'a first-time mark gets an id');
  const second = await food.setDayMark([first], MARK_ME, '2026-09-30', false);
  assert.equal(second.id, first.id);
  assert.equal(second.complete, false);
});

test('reviewCandidate asks about the most recent past logged day, once', () => {
  const now = new Date(2026, 9, 2, 12);
  const log = [
    { owner_email: MARK_ME, logged_at: new Date(2026, 9, 1, 9).toISOString(), calories: 500 },
    { owner_email: MARK_ME, logged_at: new Date(2026, 8, 29, 9).toISOString(), calories: 700 },
    { owner_email: MARK_ME, logged_at: new Date(2026, 9, 2, 9).toISOString(), calories: 300 },  // today: still being written
  ];
  assert.equal(food.reviewCandidate(log, [], MARK_ME, now), '2026-10-01');

  // Either answer settles it — "no" must not be re-asked forever.
  for (const verdict of [true, false]) {
    assert.equal(food.reviewCandidate(log, [mark('2026-10-01', verdict)], MARK_ME, now), null,
      'an answered day is settled; older unreviewed days are not interrogated');
  }
});

test('reviewCandidate has nothing to ask on an empty log', () => {
  assert.equal(food.reviewCandidate([], [], MARK_ME), null);
});

test('completeDayStats counts verdicts and the current run', () => {
  const now = new Date(2026, 9, 2, 12);
  const marks = [
    mark('2026-10-01', true),
    mark('2026-09-30', true),
    mark('2026-09-29', false),   // breaks the streak
    mark('2026-09-27', true),    // counted in total, outside the run
  ];
  const stats = food.completeDayStats(marks, MARK_ME, now);
  assert.equal(stats.total, 3);
  assert.equal(stats.streak, 2, 'today being unreviewed must not end the streak');
});

test('the weekly average trusts only days marked complete', () => {
  const now = new Date(2026, 9, 2, 12);
  const log = [
    { owner_email: MARK_ME, logged_at: new Date(2026, 9, 1, 9).toISOString(), calories: 2200 },
    { owner_email: MARK_ME, logged_at: new Date(2026, 8, 30, 9).toISOString(), calories: 600 },  // half a day
  ];
  const marks = [mark('2026-10-01', true), mark('2026-09-30', false)];

  const label = food.weeklyNutritionLabel(log, MARK_ME, { end: now, marks });
  assert.equal(label.loggedDays, 1);
  assert.equal(label.calories, 2200, 'the 600 kcal half-day must not drag the average');
});

// ---- logged foods first in search -------------------------------------------

const LOGGED_FOODS = [
  { id: 'mine', name: 'Chicken Breast, grilled', owner_email: ME },        // "breast" is a word match
  { id: 'never', name: 'Breaded Chicken Strips', owner_email: ME },       // "brea" is a prefix match
  { id: 'old', name: 'Greek Yogurt', owner_email: ME },
  { id: 'exact', name: 'Bread', owner_email: ME },
];

test('a food you have logged beats a slightly better name match you never have', async () => {
  await atTime(NOW, () => {
    const log = [{ food_id: 'mine', owner_email: ME, logged_at: new Date(NOW - 21 * 86_400_000).toISOString() }];
    const hits = names(food.searchFoods(food.rankFoods(LOGGED_FOODS, log, ME), 'brea'));
    assert.equal(hits[0], 'Chicken Breast, grilled');
  });
});

test('a food logged long ago still counts as logged, past the six-month window', async () => {
  await atTime(NOW, () => {
    const log = [{ food_id: 'old', owner_email: ME, logged_at: new Date(NOW - 400 * 86_400_000).toISOString() }];
    const ranked = food.rankFoods(LOGGED_FOODS, log, ME);
    const old = ranked.find((f) => f.id === 'old');
    assert.equal(old.logged, true);
    assert.equal(old.frecency, 0, 'the default order still follows what you eat now');
    assert.equal(food.historyBoost(old), 3);
  });
});

test('typing a food\'s exact name still finds it first, logged or not', async () => {
  await atTime(NOW, () => {
    const log = [{ food_id: 'never', owner_email: ME, logged_at: new Date(NOW - 86_400_000).toISOString() }];
    assert.equal(names(food.searchFoods(food.rankFoods(LOGGED_FOODS, log, ME), 'bread'))[0], 'Bread');
  });
});

test('only your own logs count: the other person\'s and deleted ones don\'t', async () => {
  await atTime(NOW, () => {
    const at = new Date(NOW - 86_400_000).toISOString();
    const log = [
      { food_id: 'mine', owner_email: 'her@example.com', logged_at: at },
      { food_id: 'old', owner_email: ME, logged_at: at, deleted_at: at },
    ];
    const ranked = food.rankFoods(LOGGED_FOODS, log, ME);
    assert.deepEqual(ranked.filter((f) => f.logged), []);
  });
});

// ---- the log by day, with years of history ------------------------------------

test('asking for many days reads each entry once, not once per day asked', () => {
  // 9,500 entries came in from Samsung; Stats asks for 14 days several times
  // per render, and checking the whole log for each one took eleven seconds.
  let reads = 0;
  const log = Array.from({ length: 500 }, (_, i) => {
    const at = new Date(2026, 0, 1 + i, 12).toISOString();
    return { owner_email: ME, get logged_at() { reads++; return at; } };
  });
  for (let d = 0; d < 14; d++) food.entriesForDay(log, ME, new Date(2026, 0, 1 + d));
  for (let d = 0; d < 14; d++) food.plannedForDay(log, ME, new Date(2026, 0, 1 + d));
  assert.ok(reads <= 500, `read ${reads} times for 500 entries`);
  assert.equal(food.entriesForDay(log, ME, new Date(2026, 0, 3)).length, 1);
});

test('a new log after a change is read afresh: nothing is remembered from the old one', () => {
  const day = new Date(2026, 2, 4, 9);
  const first = [{ id: 'a', owner_email: ME, logged_at: day.toISOString() }];
  assert.deepEqual(food.entriesForDay(first, ME, day).map((e) => e.id), ['a']);
  const second = [...first, { id: 'b', owner_email: ME, logged_at: new Date(2026, 2, 4, 8).toISOString() }];
  assert.deepEqual(food.entriesForDay(second, ME, day).map((e) => e.id), ['b', 'a'], 'in time order');
  const third = [{ ...first[0], deleted_at: day.toISOString() }, second[1]];
  assert.deepEqual(food.entriesForDay(third, ME, day).map((e) => e.id), ['b']);
  assert.deepEqual(food.entriesForDay(second, 'her@example.com', day), [], 'only that person\'s');
  assert.deepEqual(food.entriesForDay([{ id: 'x', owner_email: ME, logged_at: 'nonsense' }], ME, day), []);
});
