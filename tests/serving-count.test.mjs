/**
 * "One serving is 4 pieces": a food logged in servings can be logged by the
 * piece, slice or whatever its word is, once someone has said how many make a
 * serving. What gets stored is still servings. Driven through the real add
 * food screen and Today's edit sheet.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const ME = 'me@example.com';
const MANGO = { name: 'Dried Mangoes', serving_qty: 1, serving_unit: 'serving', calories: 140, protein_g: 1, carbs_g: 34, fat_g: 0 };

// ---- the conversion ---------------------------------------------------------

test('a count is only a lens once both the number and the word are known, and only on servings', () => {
  assert.deepEqual(food.servingCount({ ...MANGO, serving_count: 4, serving_count_unit: 'pieces' }), { count: 4, word: 'pieces' });
  assert.equal(food.servingCount(MANGO), null);
  assert.equal(food.servingCount({ ...MANGO, serving_count: 4 }), null, 'no word');
  assert.equal(food.servingCount({ ...MANGO, serving_count: 0, serving_count_unit: 'pieces' }), null, 'no number');
  assert.equal(food.servingCount({ ...MANGO, serving_unit: 'g', serving_count: 4, serving_count_unit: 'pieces' }), null,
    'a count of grams means nothing');

  const lenses = food.lensesFor({ ...MANGO, serving_count: 2, serving_count_unit: 'slices' });
  assert.deepEqual(lenses.map((l) => [l.key, l.label]), [['serving', 'Servings'], ['count', 'Slices'], ['kcal', 'kcal']],
    'the chip says whatever the word is, right after Servings');
});

test('pieces convert to servings and back', () => {
  const mango = { ...MANGO, serving_count: 4, serving_count_unit: 'pieces' };
  assert.equal(food.toQuantity(mango, 6, 'count'), 1.5, '6 pieces is 1.5 servings');
  assert.equal(food.fromQuantity(mango, 1, 'count'), 4);
  assert.equal(food.fromQuantity(mango, 0.5, 'count'), 2);
});

test('the word is spelled for the amount', () => {
  assert.equal(food.countWord(1, 'pieces'), 'piece');
  assert.equal(food.countWord(4, 'pieces'), 'pieces');
  assert.equal(food.countWord(4, 'piece'), 'pieces');
  assert.equal(food.countWord(1, 'glass'), 'glass', 'a double s is not a plural');
  assert.equal(food.servingCountText({ ...MANGO, serving_count: 4, serving_count_unit: 'pieces' }), '4 pieces');
  assert.equal(food.servingCountText({ ...MANGO, serving_count: 1, serving_count_unit: 'bars' }), '1 bar');
  assert.equal(food.servingCountText(MANGO), '');
});

// ---- the add food screen ----------------------------------------------------

async function logPage() {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  await Alpine.store('data').refreshCore();
  Alpine.store('ui').viewDate = food.toDateOnly(new Date());
  return Alpine.reactive(components.logPage());
}

const logged = async () => (await local.all('food_log'))
  .filter((r) => !r.deleted_at)
  .map((r) => [r.quantity, r.unit, r.calories]);

test('Pieces asks once what a serving is, writes it on the food, and logs the pieces as servings', async () => {
  const p = await logPage();
  const row = await local.save('foods', MANGO, ME);

  // A search result: the stored row plus what was last logged.
  p.openSheet({ ...row, lastQuantity: 1, lastUnit: 'serving' });
  assert.deepEqual(p.sheetLenses.map((l) => l.label), ['Servings', 'Pieces', 'kcal'], 'offered before it is known');
  assert.equal(p.sheetAsksCount, false);

  p.setSheetLens('count');
  assert.equal(p.sheetAsksCount, true, 'nothing to count by yet');

  p.countInput = '4';
  p.countWord = 'pieces';
  await p.applySheetCount();

  const stored = await local.get('foods', row.id);
  assert.equal(stored.serving_count, 4);
  assert.equal(stored.serving_count_unit, 'pieces');
  assert.equal('lastQuantity' in stored, false, 'the search extras stay off the row');
  assert.equal(p.sheetAsksCount, false);
  assert.equal(p.sheet.amount, 4, 'the serving that was in the box, in pieces');
  assert.equal(p.sheetServingText, '4 pieces');

  p.sheet.amount = 6;
  assert.equal(p.sheetUnitLabel, 'pieces');
  assert.equal(p.sheetStoredLabel, 'Logged as 1.5 servings');
  await p.confirmSheet();
  assert.deepEqual(await logged(), [[1.5, 'serving', 210]]);
});

test('the word can be anything, and Change corrects the count without moving the amount', async () => {
  const p = await logPage();
  const row = await local.save('foods', { ...MANGO, serving_count: 2, serving_count_unit: 'slices' }, ME);

  p.openSheet(row);
  assert.deepEqual(p.sheetLenses.map((l) => l.label), ['Servings', 'Slices', 'kcal'], 'no second, unknown chip');
  assert.equal(p.countWord, 'slices', 'the form starts on the word already used');
  p.sheet.amount = 1;
  p.setSheetLens('count');
  assert.equal(p.sheet.amount, 2);
  p.sheet.amount = 1;
  assert.equal(p.sheetUnitLabel, 'slice');

  p.countEditing = true;
  assert.equal(p.sheetAsksCount, true);
  p.countInput = '4';
  await p.applySheetCount();
  assert.equal(p.sheetQuantity, 0.5, 'still the half serving it was');
  assert.equal(p.sheet.amount, 2, 'now spelled as 2 of 4 slices');
  assert.equal((await local.get('foods', row.id)).serving_count, 4);
});

test('a food not saved yet keeps the count on the draft and saves it with the food on Log', async () => {
  const p = await logPage();
  p.openDraftSheet({ ...MANGO, source: 'off' });
  p.setSheetLens('count');
  p.countInput = '4';
  p.countWord = 'pieces';
  await p.applySheetCount();
  assert.equal((await local.all('foods')).length, 0, 'nothing saved just by saying it');

  p.sheet.amount = 2;
  await p.confirmSheet();
  const [saved] = await local.all('foods');
  assert.equal(saved.serving_count, 4);
  assert.equal(saved.serving_count_unit, 'pieces');
  assert.deepEqual(await logged(), [[0.5, 'serving', 70]]);
});

test('a blank number or word saves nothing', async () => {
  const p = await logPage();
  const row = await local.save('foods', MANGO, ME);
  p.openSheet(row);
  p.setSheetLens('count');
  p.countInput = '';
  await p.applySheetCount();
  p.countInput = '4';
  p.countWord = '  ';
  await p.applySheetCount();
  assert.equal((await local.get('foods', row.id)).serving_count, undefined);
  assert.equal(p.sheetAsksCount, true, 'still asking');
});

// ---- Today's edit sheet -----------------------------------------------------

test('a logged entry can be corrected in pieces, asked once the same way', async () => {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  const row = await local.save('foods', MANGO, ME);
  const entry = await food.logFood({ food: row, quantity: 1, unit: 'serving', ownerEmail: ME, date: new Date() });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());

  t.openEdit(entry);
  assert.deepEqual(t.editLenses.map((l) => l.key), ['serving', 'count', 'measure', 'kcal']);
  t.setLens('count');
  assert.equal(t.editAsksCount, true);

  t.countInput = '4';
  t.countWord = 'pieces';
  await t.applyEditCount();
  assert.equal((await local.get('foods', row.id)).serving_count, 4);
  assert.equal(t.editAsksCount, false);
  assert.equal(t.edit.amount, 4);
  assert.equal(t.editServingText, '4 pieces');
  assert.equal(t.editLenses.filter((l) => l.key === 'count').length, 1, 'the known chip replaces the unknown one');

  t.edit.amount = 2;
  assert.equal(t.editQuantity, 0.5);
  assert.equal(t.editUnitLabel, 'pieces');
});

// ---- the screens ------------------------------------------------------------

test('both sheets ask for the count in place of the amount, and offer Change once known', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<template x-if="editAsksCount">[\s\S]*?@click="applyEditCount\(\)"/);
  assert.match(html, /<template x-if="\(edit\.lens !== 'measure' \|\| servingSize\) &amp;&amp; !editAsksCount">/);
  assert.match(html, /<template x-if="sheetAsksCount">[\s\S]*?@click="applySheetCount\(\)"/);
  assert.match(html, /<div class="qty" x-show="!sheetAsksCount">/);
  assert.match(html, /class="qty-slider" type="range" min="0" x-show="!sheetAsksCount"/);
  assert.match(html, /editCount\(\)\?\.count[^"]*countEditing = true">Change</);
  assert.match(html, /sheetCount\(\)\?\.count[^"]*countEditing = true">Change</);

  const schema = await read('../supabase/schema.sql');
  assert.match(schema, /add column if not exists serving_count numeric/);
  assert.match(schema, /add column if not exists serving_count_unit text/);
});
