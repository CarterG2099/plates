/**
 * Weighing a cooked batch: the arithmetic (batch.js), the containers it takes
 * off, the food it saves and how that food logs, the Plan tab's sheet, and the
 * table's wiring and policies.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const batch = await import('../docs/js/batch.js');
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');

const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const ME = 'me@example.com';

// The white chicken chili: 448 kcal a serving, makes 6, made one and a half times.
const CHILI = { id: 38, title: 'High-Protein White Chicken Chili', servings_count: 6,
  calories: 448, protein_g: 64, carbs_g: 29, fat_g: 7, fiber_g: null, sodium_mg: null };
const POT = { id: 'pot', name: 'Crockpot insert', grams: 2310 };

// ---- the arithmetic --------------------------------------------------------------

test('the pot\'s total over its cooked weight: 9 portions of the chili', () => {
  const r = batch.workOut({ recipe: CHILI, servings: 6, times: 1.5, full: 6360, container: POT, portions: 9 });
  assert.deepEqual(r.missing, []);
  assert.equal(r.servingsMade, 9);
  assert.equal(r.totalCalories, 4032);
  assert.equal(r.cooked, 4050, 'the pot\'s empty weight comes off');
  assert.equal(r.portionGrams, 450);
  assert.equal(r.perPortion.calories, 448, 'nine portions of nine servings is one serving each');
  assert.equal(r.perPortion.protein_g, 64);
  assert.equal(r.perPortion.fiber_g, null, 'unknown stays unknown, not zero');
});

test('a different number of portions shares the same pot', () => {
  const r = batch.workOut({ recipe: CHILI, servings: 6, times: 1.5, full: 6360, container: POT, portions: 8 });
  assert.equal(r.portionGrams, 506);
  assert.equal(r.perPortion.calories, 504);
  assert.equal(r.perPortion.protein_g, 72);
});

test('with no pot picked, the weight typed is the food alone', () => {
  const r = batch.workOut({ recipe: CHILI, servings: 6, times: 1, full: 2700, container: null, portions: 6 });
  assert.equal(r.cooked, 2700);
  assert.equal(r.portionGrams, 450);
});

test('what is still needed is named, and nothing is worked out until it is there', () => {
  const missing = (over) => batch.workOut({
    recipe: CHILI, servings: 6, times: 1, full: 6360, container: POT, portions: 6, ...over,
  }).missing;
  assert.deepEqual(missing({ recipe: { ...CHILI, calories: null } }), ['the recipe\'s calories']);
  assert.deepEqual(missing({ servings: null }), ['how many servings it makes']);
  assert.deepEqual(missing({ full: '' }), ['the weight']);
  assert.deepEqual(missing({ full: 2000 }), ['a weight heavier than the empty pot']);
  assert.deepEqual(missing({ portions: 0 }), ['how many portions']);
  assert.equal(batch.workOut({ recipe: CHILI, servings: 6, times: 1, full: '', container: POT, portions: 6 }).cooked, undefined);
});

// ---- containers --------------------------------------------------------------------

test('a container needs a name and an empty weight; removed ones leave the list', async () => {
  await assert.rejects(batch.saveContainer({ name: '  ', grams: 100 }, ME), /name/);
  await assert.rejects(batch.saveContainer({ name: 'Pot', grams: 0 }, ME), /grams/);
  const pot = await batch.saveContainer({ name: '  Dutch   oven ', grams: '4210.04' }, ME);
  assert.equal(pot.name, 'Dutch oven');
  assert.equal(pot.grams, 4210);
  const dish = await batch.saveContainer({ name: 'Baking dish', grams: 1800 }, ME);

  const changed = await batch.saveContainer({ id: pot.id, name: 'Dutch oven', grams: 4200 }, ME);
  assert.equal(changed.id, pot.id, 'a change keeps its row');
  assert.deepEqual(batch.containersOf(await local.allRaw('containers')).filter((c) => [pot.id, dish.id].includes(c.id))
    .map((c) => [c.name, c.grams]), [['Baking dish', 1800], ['Dutch oven', 4200]], 'by name');

  await batch.removeContainer(dish.id);
  assert.ok(!batch.containersOf(await local.allRaw('containers')).some((c) => c.id === dish.id));
});

// ---- the saved food --------------------------------------------------------------

test('the batch is a food where one serving is one portion, logged by the portion or by the gram', async () => {
  const result = batch.workOut({ recipe: CHILI, servings: 6, times: 1.5, full: 6360, container: POT, portions: 9 });
  const saved = await batch.saveBatch({ recipe: CHILI, result, email: ME, date: new Date(2026, 11, 2) });
  assert.equal(saved.name, CHILI.title);
  assert.equal(saved.brand, 'Batch · Dec 2');
  assert.deepEqual([saved.serving_qty, saved.serving_unit, saved.serving_size, saved.serving_size_unit],
    [1, 'serving', 450, 'g']);
  assert.equal(saved.serving_text, '1 of 9 portions, 450 g');
  assert.equal(saved.source, 'manual');
  assert.equal(saved.calories, 448);

  assert.deepEqual(food.lensesFor(saved).map((l) => l.key), ['serving', 'measure', 'imperial', 'kcal']);
  const bowl = food.toQuantity(saved, 380, 'measure');
  // 380 g of a 450 g portion is 378 kcal; the logger keeps servings to two
  // decimals (0.84), as it does for every food, so it lands within a percent.
  assert.equal(bowl, 0.84);
  assert.ok(Math.abs(food.scaleMacros(saved, bowl).calories - 378) < 4);
});

// ---- the Plan tab's sheet --------------------------------------------------------

function planPage() {
  Alpine.store('auth').session = { user: { email: ME } };
  const page = Alpine.reactive(components.planPage());
  page.recipeList = [CHILI, { id: 39, title: 'Red Chicken & Lentil Chili', servings_count: 6, calories: 400 },
    { id: 40, title: 'Overnight Oats', servings_count: 4, calories: 300 }];
  return page;
}

test('the sheet: pick the recipe, how many times, the pot, the weight, and the portions follow', async () => {
  const page = planPage();
  page.openWeigh();
  assert.equal(page.weighRecipe, null);
  page.weighing.term = 'chili';
  assert.deepEqual(page.weighRows.map((r) => r.id), [38, 39]);

  page.pickWeighRecipe(page.weighRows[0]);
  assert.equal(page.weighRecipe.id, 38);
  assert.equal(page.weighing.term, '');
  assert.deepEqual([page.weighing.servings, page.weighing.portions], [6, 6]);
  page.stepTimes(0.5);
  assert.deepEqual([page.weighing.times, page.weighing.portions], [1.5, 9], 'portions follow the times made');
  page.stepTimes(-5);
  assert.equal(page.weighing.times, 0.5, 'never below half');
  page.stepTimes(1);
  page.stepPortions(-20);
  assert.equal(page.weighing.portions, 1);
  page.stepPortions(8);

  page.newPot();
  page.potForm.name = 'Crockpot insert';
  page.potForm.grams = '2310';
  await page.savePot();
  assert.equal(page.potForm, null);
  assert.equal(page.weighContainer.name, 'Crockpot insert', 'a new pot is picked');

  page.weighing.full = '6360';
  assert.equal(page.weighResult.portionGrams, 450);

  await page.saveWeighed();
  assert.equal(page.weighing, null, 'the sheet closes');
  const saved = (await local.all('foods')).find((f) => f.name === CHILI.title && f.serving_size === 450);
  assert.ok(saved, 'the batch is in the foods');
  assert.equal(saved.owner_email, ME);
});

test('a batch that is not ready says what it needs and saves nothing; a pot can be changed and removed', async () => {
  const page = planPage();
  page.openWeigh();
  page.pickWeighRecipe(page.recipeList[2]);
  const before = (await local.all('foods')).length;
  await page.saveWeighed();
  assert.match(page.weighing.error, /the weight/);
  assert.equal((await local.all('foods')).length, before);

  page.newPot();
  page.potForm.name = '';
  await page.savePot();
  assert.match(page.potForm.error, /name/);
  page.potForm.name = 'Sheet pan';
  page.potForm.grams = 900;
  await page.savePot();
  const pan = page.weighContainer;
  page.editPot(pan);
  page.potForm.grams = 950;
  await page.savePot();
  assert.equal(page.weighContainer.grams, 950);
  page.editPot(page.weighContainer);
  await page.deletePot();
  assert.equal(page.weighing.containerId, null, 'a removed pot is no longer picked');
  assert.ok(!page.containers.some((c) => c.id === pan.id));
  page.closeWeigh();
  assert.equal(page.weighing, null);
});

test('with nothing searched, the recipes on the current list come first', () => {
  const page = planPage();
  Object.defineProperty(page, 'plan', { value: { meals: [{ recipe_id: 39 }] } });
  page.openWeigh();
  assert.deepEqual(page.weighRows.map((r) => r.id), [39]);
});

// ---- wiring ------------------------------------------------------------------------

test('containers are stored locally, synced and precached with the module', async () => {
  assert.ok(local.TABLES.includes('containers'));
  assert.match(await read('../docs/js/sync.js'), /'containers',/);
  assert.match(await read('../docs/sw.js'), /'\/js\/batch\.js',/);
});

test('containers are shared with the household through can_read, never world-readable or deletable', async () => {
  const sql = await read('../supabase/schema.sql');
  const start = sql.indexOf('-- ---- containers for weighing a cooked batch');
  assert.ok(start > 0);
  const block = sql.slice(start, sql.indexOf('\n-- ---- ', start + 1));
  assert.match(block, /alter table plates\.containers enable row level security/);
  assert.match(block, /for select using \(plates\.can_read\(owner_email\)\)/);
  assert.match(block, /for insert with check \(plates\.can_read\(owner_email\)\)/);
  assert.match(block, /for update using \(plates\.can_read\(owner_email\)\) with check \(plates\.can_read\(owner_email\)\)/);
  assert.match(block, /revoke all on plates\.containers from anon, authenticated/);
  assert.doesNotMatch(block, /using \(true\)|allowed_emails|for delete/);
});

test('the Plan tab opens the sheet, and its steps are wired', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<button class="btn btn-block plan-weigh" @click="openWeigh\(\)">Weigh a cooked batch<\/button>/);
  const sheet = html.slice(html.indexOf('<template x-if="weighing">'), html.indexOf('<!-- A shared product that came without its name'));
  assert.match(sheet, /x-for="r in weighRows"[\s\S]*?@click="pickWeighRecipe\(r\)"/);
  assert.match(sheet, /@click="stepTimes\(-0\.5\)"[\s\S]*?@click="stepTimes\(0\.5\)"/);
  assert.match(sheet, /x-for="c in containers"/);
  assert.match(sheet, /@click="newPot\(\)">Add a pot<\/button>/);
  assert.match(sheet, /x-model="weighing\.full"/);
  assert.match(sheet, /@click="stepPortions\(-1\)"[\s\S]*?@click="stepPortions\(1\)"/);
  assert.match(sheet, /@click="savePot\(\)"/);
  assert.match(sheet, /@click="deletePot\(\)"/);
  // A bare length would leave the button disabled at 0: Alpine drops a boolean
  // attribute only for false, null or undefined.
  assert.match(sheet, /@click="saveWeighed\(\)" :disabled="weighing\.saving \|\| weighResult\.missing\.length > 0"/);
});
