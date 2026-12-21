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
  assert.equal(r.portionGrams, 506.3);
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
  assert.deepEqual(missing({ full: '' }), [], 'the weight is not needed');
  assert.deepEqual(missing({ full: 2000 }), ['a weight heavier than the empty pot']);
  assert.deepEqual(missing({ portions: 0 }), ['how many portions']);
  assert.equal(batch.workOut({ recipe: CHILI, servings: 6, times: 1, full: 2000, container: POT, portions: 6 }).cooked, undefined);
});

test('a batch not weighed is split by count: each portion its share, with no grams to it', async () => {
  for (const full of ['', 0, null]) {
    const r = batch.workOut({ recipe: CHILI, servings: 6, times: 1, full, container: POT, portions: 2 });
    assert.deepEqual(r.missing, []);
    assert.equal(r.cooked, null, 'no weight is made up, the pot\'s included');
    assert.equal(r.portionGrams, null);
    assert.equal(r.portions, 2);
    assert.equal(r.perPortion.calories, CHILI.calories * 3, 'six servings over two portions');
  }

  const result = batch.workOut({ recipe: CHILI, servings: 6, times: 1, full: '', container: null, portions: 2 });
  const saved = await batch.saveBatch({ recipe: CHILI, result, email: ME, date: new Date(2026, 11, 20) });
  assert.deepEqual([saved.serving_qty, saved.serving_unit, saved.serving_size, saved.serving_size_unit],
    [1, 'serving', null, null]);
  assert.equal(saved.serving_text, '1 of 2 portions');
  assert.deepEqual(food.lensesFor(saved).map((l) => l.key), ['serving', 'kcal'], 'logged by the portion, not the gram');
  const changed = await batch.saveBatch({ recipe: CHILI, result, email: ME, changed: true });
  assert.equal(changed.serving_text, '1 of 2 portions, as cooked');
});

test('the weigh sheet says when a batch is not weighed, rather than "null g"', async () => {
  const html = await read('../docs/index.html');
  const sheet = html.slice(html.indexOf('<!-- What it works out to'), html.indexOf('<!-- What it works out to') + 2500);
  assert.match(sheet, /weighResult\.portionGrams\s*\?/, 'grams only when there are some');
  assert.match(sheet, /weighResult\.cooked\s*\?[\s\S]*Not weighed: split into \$\{count\(weighResult\.portions, 'portion'\)\}/);
  assert.match(html, /leave it blank to split it into portions without weighing/);
  const app = await read('../docs/js/app.js');
  assert.match(app, /const each = result\.portionGrams \? `\$\{result\.portionGrams\} g a portion` : stats\.count\(result\.portions, 'portion'\);/);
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

test('a batch saves without a weight: no pot, no scale, just the portions', async () => {
  const page = planPage();
  page.openWeigh();
  page.pickWeighRecipe(page.recipeList.find((r) => r.id === 38));
  page.weighing.containerId = null;
  page.weighing.full = '';
  page.weighing.portions = 2;
  assert.deepEqual(page.weighResult.missing, []);
  await page.saveWeighed();
  assert.equal(page.weighing, null, 'saved, and the sheet closes');
  const saved = (await local.all('foods')).find((f) => f.name === CHILI.title && f.serving_text === '1 of 2 portions');
  assert.ok(saved, 'the batch is in the foods');
  assert.equal(saved.serving_size, null);
  assert.equal(saved.calories, CHILI.calories * 3);
});

test('a batch that is not ready says what it needs and saves nothing; a pot can be changed and removed', async () => {
  const page = planPage();
  page.openWeigh();
  page.pickWeighRecipe(page.recipeList[2]);
  const before = (await local.all('foods')).length;
  page.weighing.portions = 0;
  await page.saveWeighed();
  assert.match(page.weighing.error, /how many portions/);
  assert.equal((await local.all('foods')).length, before);
  page.weighing.portions = 6;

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
  const home = html.slice(html.indexOf('<template x-if="mode === \'home\'">'), html.indexOf('<template x-if="mode === \'batches\'">'));
  assert.match(home, /<button @click="openWeigh\(\)"><span>Start a batch<\/span>/);
  const sheet = html.slice(html.indexOf('<template x-if="weighing && !$store.ui.choosing">'), html.indexOf('<!-- A shared product that came without its name'));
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

// ---- weighed in loads ----------------------------------------------------------------

test('the food weighed in loads is each load added up, and the one on the scale counts too', () => {
  assert.equal(batch.weighedTotal([2000, 2100.5], '1400'), 5500.5);
  assert.equal(batch.weighedTotal([], '6360'), 6360);
  assert.equal(batch.weighedTotal([], ''), '', 'nothing weighed is still nothing, not zero');
  assert.equal(batch.weighedTotal(undefined, '0'), '');
});

test('more than the scale takes: add a load, weigh the next, and the batch works out from the total', () => {
  const page = planPage();
  page.openWeigh();
  page.pickWeighRecipe(page.weighRows.find((r) => r.id === 38) ?? page.recipeList[0]);
  page.stepTimes(0.5);                       // 9 servings of 448
  page.addLoad();
  assert.deepEqual(page.weighing.loads, [], 'an empty scale adds nothing');
  page.weighing.full = '2000';
  page.addLoad();
  page.weighing.full = '1500';
  page.addLoad();
  assert.deepEqual([page.weighing.loads, page.weighing.full], [[2000, 1500], '']);
  page.weighing.full = '550';
  assert.equal(page.weighFull, 4050);
  assert.equal(page.weighResult.cooked, 4050);
  assert.equal(page.weighResult.portionGrams, 450);
  page.removeLoad(0);
  assert.equal(page.weighResult.cooked, 2050);
});

// ---- the pots, with their photos -------------------------------------------------------

const { supabase } = await import('../docs/js/supabase.js');

/** A photo as the file picker gives it, read through the real downscale. */
function withCamera(run) {
  return async () => {
    const make = document.createElement;
    globalThis.createImageBitmap = async () => ({ width: 3000, height: 2000, close() {} });
    document.createElement = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }),
      toBlob: (done) => done(new Blob(['jpeg'], { type: 'image/jpeg' })) });
    try { await run(); } finally { document.createElement = make; delete globalThis.createImageBitmap; }
  };
}

test('a pot\'s photo is uploaded before the pot points at it, and a new one replaces the old', withCamera(async () => {
  const pots = Alpine.store('pots');
  Alpine.store('auth').session = { user: { email: ME } };
  pots.show();
  pots.add();
  pots.form.name = 'Big glass bowl';
  pots.form.grams = '1240';
  await pots.save();
  assert.ok(pots.form?.id, 'a new pot stays open, so it can have its photo');

  const uploads = supabase.storage._uploads;
  const before = uploads.length;
  await pots.takePhoto({ target: { files: [new Blob(['raw'])], value: 'x' } });
  assert.equal(pots.form.error, '');
  assert.equal(uploads.length, before + 1);
  assert.equal(uploads.at(-1).bucket, 'plates-pots');
  const first = uploads.at(-1).path;
  assert.equal(pots.form.photo_path, first);
  assert.equal((await local.get('containers', pots.form.id)).photo_path, first);
  assert.ok(await local.getBlob(first), 'kept on the phone, so the list shows it offline');

  await pots.takePhoto({ target: { files: [new Blob(['raw'])], value: 'x' } });
  const second = uploads.at(-1).path;
  assert.notEqual(second, first);
  assert.ok(supabase.storage._removed.includes(first), 'the old photo goes');
  assert.ok(!(await local.getBlob(first)), 'and leaves the phone');

  // Changing the name or weight keeps the photo.
  pots.form.grams = '1250';
  await pots.save();
  const kept = await local.get('containers', pots.list.find((c) => c.name === 'Big glass bowl').id);
  assert.deepEqual([kept.grams, kept.photo_path], [1250, second]);

  pots.edit(kept);
  await pots.dropPhoto();
  assert.equal(pots.form.photo_path, null);
  assert.equal((await local.get('containers', kept.id)).photo_path, null);
  assert.ok(supabase.storage._removed.includes(second));
  pots.close();
  assert.deepEqual([pots.open, pots.form], [false, null]);
}));

test('a photo needs a connection and a saved pot; a picked file is cleared so the same one can be picked again', withCamera(async () => {
  const pots = Alpine.store('pots');
  pots.show();
  pots.add();
  const input = { files: [new Blob(['raw'])], value: 'IMG_1.jpg' };
  await pots.takePhoto({ target: input });
  assert.equal(input.value, '');
  assert.equal(pots.form.photo_path, null, 'nothing to attach it to until the pot is saved');

  pots.form.name = 'Dutch oven';
  pots.form.grams = 5200;
  await pots.save();
  navigator.onLine = false;
  try {
    await pots.takePhoto({ target: { files: [new Blob(['raw'])], value: '' } });
  } finally { navigator.onLine = true; }
  assert.match(pots.form.error, /connection/);
  assert.equal(pots.form.busy, false);

  const id = pots.form.id;
  await pots.remove();
  assert.ok(!pots.list.some((c) => c.id === id));
  assert.equal(pots.form, null);
}));

test('a pot\'s photo is drawn from the phone once seen, and only asked for once', async () => {
  const pots = Alpine.store('pots');
  await local.putBlob('seen.jpg', new Blob(['jpeg'], { type: 'image/jpeg' }));
  await pots.load('seen.jpg');
  assert.match(pots.urls['seen.jpg'], /^blob:/);
  const url = pots.urls['seen.jpg'];
  await pots.load('seen.jpg');
  assert.equal(pots.urls['seen.jpg'], url);
  await pots.load(null);
  assert.ok(!('null' in pots.urls));
  await pots.load('never-seen.jpg');      // the stub bucket has nothing: tried again next time
  assert.ok(!('never-seen.jpg' in pots.urls));
});

test('the pots open from Plan and Profile, with each pot\'s photo, and the loads are wired', async () => {
  const html = await read('../docs/index.html');
  const home = html.slice(html.indexOf('<template x-if="mode === \'home\'">'), html.indexOf('<template x-if="mode === \'prep\'">'));
  assert.match(home, /<button @click="\$store\.pots\.show\(\)"><span>Your pots<\/span>/);
  const profile = html.slice(html.indexOf('<template x-if="$store.ui.profileOpen">'));
  assert.match(profile.slice(0, profile.indexOf('Sign out')), /\$store\.ui\.profileOpen = false; \$store\.pots\.show\(\)/);
  const sheet = html.slice(html.indexOf('<template x-if="$store.pots.open">'), html.indexOf('<template x-if="$store.ui.profileOpen">'));
  assert.match(sheet, /x-for="c in \$store\.pots\.list"[\s\S]*?@click="\$store\.pots\.edit\(c\)"[\s\S]*?x-init="\$store\.pots\.load\(c\.photo_path\)"/);
  assert.match(sheet, /<input type="file" accept="image\/\*" hidden[^>]*@change="\$store\.pots\.takePhoto\(\$event\)"/);
  assert.match(sheet, /@click="\$store\.pots\.save\(\)"[\s\S]*?@click="\$store\.pots\.remove\(\)"/);
  assert.match(sheet, /@click="\$store\.pots\.dropPhoto\(\)"/);
  const weigh = html.slice(html.indexOf('<template x-if="weighing && !$store.ui.choosing">'));
  assert.match(weigh, /x-for="c in containers"[\s\S]*?x-init="\$store\.pots\.load\(c\.photo_path\)"/);
  assert.match(weigh, /x-for="\(g, i\) in weighing\.loads"[\s\S]*?@click="removeLoad\(i\)"[\s\S]*?@click="addLoad\(\)"/);
});

test('pot photos are private: readable only through a pot you can read, uploaded only by a member', async () => {
  const sql = await read('../supabase/schema.sql');
  const block = sql.slice(sql.indexOf('-- ---- a photo of each pot'));
  assert.match(block, /add column if not exists photo_path text/);
  assert.match(block, /values \('plates-pots', 'plates-pots', false,/);
  assert.match(block, /plates_pots_read[\s\S]*?c\.photo_path = storage\.objects\.name and plates\.can_read\(c\.owner_email\)/);
  assert.match(block, /plates_pots_insert[\s\S]*?plates\.is_member\(\)/);
  assert.doesNotMatch(block, /allowed_emails|using \(true\)/);
});

test('a small portion keeps its tenth of a gram, so logging it by grams comes out right', () => {
  // 25 g of dressing in 10 portions: 2.5 g each, which rounded to 3 g made a
  // 2.5 g log come to 10 kcal instead of 12.
  const r = batch.workOut({ recipe: { calories: 120 }, servings: 1, times: 1, full: 25, container: null, portions: 10 });
  assert.equal(r.portionGrams, 2.5);
  assert.equal(r.perPortion.calories, 12);
});

test('a batch kept as one portion says so in the singular', async () => {
  const result = batch.workOut({ recipe: CHILI, servings: 6, times: 1, full: 2700, container: null, portions: 1 });
  const saved = await batch.saveBatch({ recipe: CHILI, result, email: ME, date: new Date(2026, 11, 2) });
  assert.equal(saved.serving_text, '1 of 1 portion, 2700 g');
});

// ---- Plan's first screen: cooking now, and the batches already made ----------------

const cook = await import('../docs/js/cook.js');
const HOUR = 3_600_000;
const at = (ms) => new Date(ms).toISOString();

test('cooking now is each recipe\'s latest unfinished cook from the last two days', () => {
  const now = Date.parse('2026-12-07T18:00:00Z');
  const runs = [
    { id: 'a', recipe_id: 38, updated_at: at(now - 3 * HOUR) },
    { id: 'b', recipe_id: 38, updated_at: at(now - 1 * HOUR) },
    { id: 'c', recipe_id: 39, updated_at: at(now - 2 * HOUR) },
    { id: 'old', recipe_id: 40, updated_at: at(now - 49 * HOUR) },
    { id: 'done', recipe_id: 41, food_id: 'f', updated_at: at(now - HOUR) },
    { id: 'gone', recipe_id: 42, deleted_at: at(now), updated_at: at(now - HOUR) },
  ];
  assert.deepEqual(cook.cookingNow(runs, now).map((r) => r.id), ['b', 'c'],
    'newest first, one per recipe; past two days, finished and removed ones are not cooking');
  assert.equal(cook.cookingNow(runs, now)[0].id, cook.openRunFor(38, runs, now).id, 'the one the sheet picks up');
});

test('past batches are finished cooks with their food, newest cooked first', () => {
  const runs = [
    { id: 'r1', food_id: 'f1', started_at: '2026-12-01T10:00:00Z' },
    { id: 'r2', food_id: 'f2', started_at: '2026-12-05T10:00:00Z' },
    { id: 'r3', food_id: 'f3', started_at: '2026-12-06T10:00:00Z' },
    { id: 'r4', started_at: '2026-12-07T10:00:00Z' },
    { id: 'r5', food_id: 'f1', deleted_at: '2026-12-07', started_at: '2026-12-07T10:00:00Z' },
  ];
  const foods = [{ id: 'f1' }, { id: 'f2' }, { id: 'f3', deleted_at: '2026-12-07' }];
  assert.deepEqual(cook.pastBatches(runs, foods).map((b) => [b.run.id, b.food.id]), [['r2', 'f2'], ['r1', 'f1']],
    'an unfinished cook, a removed one, and one whose food was removed are left out');
  assert.equal(cook.pastBatches(runs, foods, 1).length, 1);
});

test('a saved batch is listed, opens as it was weighed, and saving it changes the same batch', async () => {
  const page = planPage();
  const STEW = { id: 60, title: 'Beef Stew 60', servings_count: 4, calories: 500, protein_g: 40, carbs_g: 30, fat_g: 20 };
  page.recipeList = [...page.recipeList, STEW];
  await local.save('containers', { id: 'pot-60', name: 'Dutch oven', grams: 1000 }, ME);
  await Alpine.store('data').refreshCore();

  page.openWeigh();
  page.pickWeighRecipe(STEW);
  page.weighing.containerId = 'pot-60';
  page.weighing.full = '3000';
  await page.saveWeighed();
  const foods = () => local.all('foods').then((all) => all.filter((f) => f.name === STEW.title && !f.deleted_at));
  const [made] = await foods();
  assert.equal(made.serving_size, 500, '2000 g in 4 portions');

  const listed = page.pastBatches.find((b) => b.food.id === made.id);
  assert.ok(listed, 'listed under past batches');
  assert.ok(listed.run.started_at, 'dated before it ever syncs');
  assert.deepEqual(listed.run.weigh, { container_id: 'pot-60', loads: [], full: '3000', portions: 4, servings: 4 });
  assert.match(page.batchLine(listed), /^[A-Z][a-z]{2} \d{1,2} · 4 portions · 500 g · 500 kcal each$/);

  page.openBatch(listed);
  const w = page.weighing;
  assert.deepEqual([w.recipeId, w.foodId, w.runId, w.containerId, w.full, w.portions, w.times],
    [60, made.id, listed.run.id, 'pot-60', '3000', 4, 1], 'opened as it was weighed');
  assert.equal(page.weighResult.portionGrams, 500);

  page.weighing.portions = 5;
  await page.saveWeighed();
  const after = await foods();
  assert.equal(after.length, 1, 'still one batch, not a second');
  assert.equal(after[0].id, made.id);
  assert.equal(after[0].serving_size, 400, 'now 5 portions of 400 g');
  assert.equal(after[0].brand, made.brand, 'still dated the day it was cooked');
  const runs = (await local.all('cook_runs')).filter((r) => r.food_id === made.id && !r.deleted_at);
  assert.equal(runs.length, 1, 'and one cook record');
  assert.equal(runs[0].weigh.portions, 5);
  assert.equal(page.pastBatches.filter((b) => b.food.id === made.id).length, 1);
});

test('a batch someone else in the household made stays theirs when you correct it', async () => {
  const page = planPage();
  const SOUP = { id: 61, title: 'Lentil Soup 61', servings_count: 4, calories: 300 };
  page.recipeList = [...page.recipeList, SOUP];
  const PARTNER = 'partner@example.com';
  const food = await local.save('foods', { name: SOUP.title, brand: 'Batch · Dec 1', serving_size: 300 }, PARTNER);
  await local.save('cook_runs', { id: 'run-61', recipe_id: 61, times: 1, lines: [], extras: [], food_id: food.id,
    started_at: '2026-12-01T18:00:00Z', weigh: { container_id: null, loads: [600, 600], full: '', portions: 4, servings: 4 } }, PARTNER);
  await Alpine.store('data').refreshCore();

  page.openBatch(page.pastBatches.find((b) => b.food.id === food.id));
  assert.deepEqual(page.weighing.loads, [600, 600], 'its loads come back');
  assert.equal(page.weighResult.cooked, 1200);
  await page.saveWeighed();
  const saved = await local.get('foods', food.id);
  assert.equal(saved.owner_email, PARTNER);
  assert.equal(saved.brand, 'Batch · Dec 1');
  assert.equal((await local.get('cook_runs', 'run-61')).owner_email, PARTNER);
});

test('a batch whose recipe is gone is listed but can\'t be opened', async () => {
  const page = planPage();
  const food = await local.save('foods', { name: 'Old thing', brand: 'Batch · Nov 1' }, ME);
  await local.save('cook_runs', { id: 'run-gone', recipe_id: 999, times: 1, food_id: food.id, started_at: '2026-11-01T00:00:00Z' }, ME);
  await Alpine.store('data').refreshCore();
  const b = page.pastBatches.find((x) => x.food.id === food.id);
  assert.equal(b.recipe, null);
  page.openBatch(b);
  assert.equal(page.weighing, null);
});

test('a cook under way is listed with how far along it is, and tapping it carries on with it', async () => {
  const page = planPage();
  const TACOS = { id: 62, title: 'Tacos 62', servings_count: 4, calories: 400,
    ingredient_items: [{ qty: 1, unit: 'lb', name: 'ground beef' }, { qty: 8, unit: 'each', name: 'tortilla' }] };
  page.recipeList = [...page.recipeList, TACOS];
  page.openWeigh();
  page.pickWeighRecipe(TACOS);
  await page.toggleCookLine(page.cookLines[0]);
  const runId = page.weighing.runId;
  page.closeWeigh();

  const c = page.cooking.find((x) => x.recipe.id === 62);
  assert.deepEqual([c.run.id, c.done, c.total], [runId, 1, 2]);
  assert.equal(page.cookingDetail(c), '1 of 2 in');
  assert.equal(page.cookingAction(c), 'Carry on');
  assert.equal(page.cookingAction({ done: 2, total: 2 }), 'Weigh it', 'every line in');
  assert.equal(page.cookingAction({ done: 0, total: 0 }), 'Carry on', 'nothing to tick is not done');
  page.continueCooking(c);
  assert.deepEqual([page.weighing.recipeId, page.weighing.runId, page.weighing.foodId], [62, runId, null]);
});

test('Plan\'s first screen is wired: start, carry on, open a past batch, the list, and the sheet says when it is changing one', async () => {
  const html = await read('../docs/index.html');
  const home = html.slice(html.indexOf('<template x-if="mode === \'home\'">'), html.indexOf('<template x-if="mode === \'batches\'">'));
  assert.match(home, /x-for="c in cooking"[\s\S]*?x-text="cookingDetail\(c\)"[\s\S]*?@click="continueCooking\(c\)" x-text="cookingAction\(c\)"/);
  assert.match(home, /@click="homeView = 'batches'"/);
  const all = html.slice(html.indexOf('<template x-if="mode === \'batches\'">'), html.indexOf('<template x-if="mode === \'samsung\'">'));
  assert.match(all, /x-for="b in pastBatches"[\s\S]*?@click="openBatch\(b\)" :disabled="!b\.recipe"[\s\S]*?x-text="batchLine\(b\)"/);
  assert.match(all, /@click="homeView = null" aria-label="Back to Plan"/);
  assert.match(home, /<div class="week-more" x-show="plan">[\s\S]*?@click="planNext\(\)">New list[\s\S]*?@click="openShopping\(\)">Shopping list/);
  const list = html.slice(html.indexOf('<template x-if="mode === \'list\'">'));
  assert.match(list.slice(0, 600), /@click="closeShopping\(\)" aria-label="Back to Plan"/);
  const prep = html.slice(html.indexOf('<template x-if="mode === \'prep\'">'), html.indexOf('<template x-if="mode === \'list\'">'));
  assert.match(prep, /@click="cancelPlanning\(\)" :disabled="busy">Back<\/button>/);
  const sheet = html.slice(html.indexOf('<template x-if="weighing && !$store.ui.choosing">'));
  assert.match(sheet, /x-text="weighing\.foodId \? 'Change this batch' : 'Weigh a cooked batch'"/);
  assert.match(sheet, /x-show="!weighing\.foodId" @click="weighing\.recipeId = null">Change/);
  assert.match(sheet, /weighing\.foodId \? 'Save changes' : 'Save the batch'/);
  const sql = await read('../supabase/schema.sql');
  assert.match(sql, /alter table plates\.cook_runs add column if not exists weigh jsonb;/);
});

test('the batch sheet says its amounts are the whole pot\'s, at the times made', () => {
  const page = planPage();
  page.openWeigh();
  page.pickWeighRecipe(page.recipeList.find((r) => r.id === 38));
  assert.equal(page.potAmountsHint, 'Amounts are for the whole pot, not a serving.');
  assert.equal(page.lineUsedHint({ text: '2 lb chicken breast' }),
    'The recipe says 2 lb chicken breast. Type what went in the whole pot.');
  page.stepTimes(1);
  assert.equal(page.weighing.times, 2);
  assert.equal(page.potAmountsHint, 'Amounts are for the whole pot, the recipe 2×, not a serving.');
  assert.equal(page.lineUsedHint({ text: '4 lb chicken breast' }),
    'The recipe 2× says 4 lb chicken breast. Type what went in the whole pot.');
});

test('the batch sheet: the recipe\'s servings are a fact once its ingredients count, and portions say what they are', async () => {
  const html = await read('../docs/index.html');
  const top = html.slice(html.indexOf('<template x-if="weighRecipe">'), html.indexOf('<!-- What went in'));
  assert.match(top, /<div class="field" x-show="cookLines\.length">\s*<span class="weigh-label">The recipe makes<\/span>\s*<span class="weigh-fixed" x-text="weighing\.servings \? count\(weighing\.servings, 'serving'\) : '–'"><\/span>/,
    'read-only when counted from the ingredients');
  assert.match(top, /<div class="field" x-show="!cookLines\.length">\s*<label for="weigh-servings">Recipe makes<\/label>\s*<input id="weigh-servings"/,
    'a box only for a recipe counted from its own figures');

  const lines = html.slice(html.indexOf('<!-- What went in'), html.indexOf('Add an ingredient</button>'));
  assert.match(lines, /<span class="card-label">What went in<\/span>\s*<small class="plan-hint" x-show="cookLines\.length" x-text="potAmountsHint"><\/small>/);
  const edit = lines.slice(lines.indexOf('<div class="cook-edit">'));
  assert.ok(edit.indexOf('x-text="lineUsedHint(line)"') > 0 && edit.indexOf('x-text="lineUsedHint(line)"') < edit.indexOf('Used this much'),
    'what the recipe says sits over Used this much');
  assert.match(html, /<span class="weigh-label">Portions you'll split it into<\/span>/);
});
