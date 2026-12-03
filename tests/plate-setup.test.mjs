/**
 * Plate maths for every exercise that takes plates, not only a barbell: a
 * Smith bar weighs 20 lb, a plate-loaded machine starts at 0 until you say
 * what its sled weighs, and either can be changed per person from the
 * exercise sheet. Driven through the real Train screen where it shows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';
import { reset } from './helpers/fake-idb.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');
const workout = await import('../docs/js/workout.js');

const ME = 'me@example.com';
const HER = 'her@example.com';

// Names and equipment as they sit in the real library, wrong fields and all.
const SMITH = { id: 'ex-smith', name: 'Seated Shoulder Press (Smith Machine)', equipment: 'machine' };
const BENCH = { id: 'ex-bench', name: 'Bench Press (Barbell)', equipment: 'barbell' };
const LEG_CURL = { id: 'ex-curl', name: 'Lying Leg Curl', equipment: 'machine' };
const ISO_ROW = { id: 'ex-iso', name: 'Iso-Lateral Row (Machine)', equipment: null };

// ---- the defaults --------------------------------------------------------------

test('a Smith bar is 20 lb, a barbell 45, a plate machine 0', () => {
  assert.deepEqual(workout.plateDefault(SMITH), { loadsPlates: true, startLb: 20, what: 'Smith bar' });
  assert.deepEqual(workout.plateDefault(BENCH), { loadsPlates: true, startLb: 45, what: 'bar' });
  for (const name of ['Leg Press', 'Leg Press Horizontal (Machine)', 'Hack Squat (Machine)',
    'Iso-Lateral Row (Machine)', 'Iso-Lateral Low Row', 'Hip Thrust (Machine)', 'Single Leg Press (Machine)']) {
    assert.deepEqual(workout.plateDefault({ name }), { loadsPlates: true, startLb: 0, what: 'machine' }, name);
  }
});

test('the name decides, not the equipment field the import got wrong', () => {
  assert.equal(workout.plateDefault({ name: 'Shoulder Press (Machine Plates)', equipment: 'bands' }).loadsPlates, true);
  assert.equal(workout.plateDefault({ name: 'Seated Shoulder Press (Machine)', equipment: 'barbell' }).loadsPlates, false);
});

test('pin-stack machines, dumbbells and cables take no plates by default', () => {
  for (const e of [LEG_CURL, { name: 'Chest Fly (Machine)' }, { name: 'Leg Extension', equipment: 'machine' },
    { name: 'Incline Bench Press (Dumbbell)', equipment: 'machine' }, { name: 'Triceps Pushdown (Cable)' }]) {
    assert.equal(workout.plateDefault(e).loadsPlates, false, e.name);
  }
});

// ---- yours over the default ------------------------------------------------------

test('your row overrides either half; nothing set is the default; hers is not yours', () => {
  const notes = [
    { exercise_id: SMITH.id, owner_email: HER, loads_plates: false, start_weight_lb: 35 },
  ];
  assert.deepEqual(
    { ...workout.plateSetup(notes, ME, SMITH), fallback: undefined },
    { loadsPlates: true, startLb: 20, custom: false, fallback: undefined },
  );

  notes.push({ exercise_id: SMITH.id, owner_email: ME, loads_plates: null, start_weight_lb: 25, notes: 'seat 4' });
  const mine = workout.plateSetup(notes, ME, SMITH);
  assert.equal(mine.loadsPlates, true, 'unset switch keeps the default');
  assert.equal(mine.startLb, 25);
  assert.equal(mine.custom, true);

  notes.push({ exercise_id: LEG_CURL.id, owner_email: ME, loads_plates: true, start_weight_lb: null });
  assert.equal(workout.plateSetup(notes, ME, LEG_CURL).loadsPlates, true);
});

test('a starting weight of 0 is kept, not mistaken for unset', () => {
  const notes = [{ exercise_id: SMITH.id, owner_email: ME, start_weight_lb: 0 }];
  assert.equal(workout.plateSetup(notes, ME, SMITH).startLb, 0);
});

test('turning only the switch counts as changed, so Reset shows', () => {
  const notes = [{ exercise_id: LEG_CURL.id, owner_email: ME, loads_plates: true, start_weight_lb: null }];
  assert.equal(workout.plateSetup(notes, ME, LEG_CURL).custom, true);
});

test('a deleted row counts for nothing', () => {
  const notes = [{ exercise_id: SMITH.id, owner_email: ME, start_weight_lb: 30, deleted_at: 'x' }];
  assert.equal(workout.plateSetup(notes, ME, SMITH).startLb, 20);
});

test('a typed starting weight: blank is the default, 0 to 500 is fine, the rest is refused', () => {
  assert.equal(workout.cleanStartWeight(''), null);
  assert.equal(workout.cleanStartWeight('  '), null);
  assert.equal(workout.cleanStartWeight('0'), 0);
  assert.equal(workout.cleanStartWeight('22.5'), 22.5);
  assert.equal(workout.cleanStartWeight('500'), 500);
  assert.equal(workout.cleanStartWeight('-5'), undefined);
  assert.equal(workout.cleanStartWeight('501'), undefined);
  assert.equal(workout.cleanStartWeight('abc'), undefined);
});

test('plate maths takes the starting weight off before splitting', () => {
  assert.deepEqual(workout.plateMath(110, 20).plates, [45], 'Smith: 45 a side');
  assert.deepEqual(workout.plateMath(180, 0).plates, [45, 45], 'iso-lateral logged for both arms: 90 an arm');
});

test('saving keeps the note, updates the one row, and reset puts both back', async () => {
  reset();
  navigator.onLine = false;
  const note = await workout.setExerciseNotes(SMITH, 'seat 4', ME, []);
  const first = await workout.setPlateSetup(SMITH, { start_weight_lb: 25 }, ME, [note]);
  assert.equal(first.id, note.id, 'the same row, not a second one');
  assert.equal(first.notes, 'seat 4');

  const off = await workout.setPlateSetup(SMITH, { loads_plates: false }, ME, [first]);
  assert.equal(off.start_weight_lb, 25, 'one half changed, the other kept');

  const back = await workout.setPlateSetup(SMITH, { loads_plates: null, start_weight_lb: null }, ME, [off]);
  assert.equal(workout.plateSetup([back], ME, SMITH).custom, false);
  assert.equal(back.notes, 'seat 4');
  assert.equal((await local.all('exercise_notes')).length, 1);
});

// ---- on the Train screen ---------------------------------------------------------

async function train() {
  reset();
  // reset() alone left local.js on its open handle, so one test's starting
  // weights were the next one's.
  await local.wipe();
  navigator.onLine = false;
  Alpine.store('auth').session = { user: { email: ME } };
  for (const e of [SMITH, BENCH, LEG_CURL, ISO_ROW]) await local.save('exercises', { ...e, owner_email: null }, ME);
  await Alpine.store('data').refreshTraining();
  return Alpine.reactive(components.trainPage());
}

const sizes = (page, ex, lb) => page.plateGroups({ exerciseId: ex.id, name: ex.name }, { weight_lb: lb }, 0)
  .map((g) => (g.count > 1 ? `${g.size}x${g.count}` : String(g.size)));

test('each set shows plates after the bar or sled it is on', async () => {
  const page = await train();
  assert.deepEqual(sizes(page, SMITH, 110), ['45']);
  assert.deepEqual(sizes(page, BENCH, 225), ['45x2']);
  assert.deepEqual(sizes(page, ISO_ROW, 180), ['45x2']);
  assert.deepEqual(sizes(page, LEG_CURL, 100), [], 'a pin stack gets none');
});

test('changing it in the exercise sheet changes the chips, and reset undoes it', async () => {
  const page = await train();
  page.openExercise(SMITH.id, SMITH.name);
  assert.equal(page.detailPlates.usual, 'Default: 20 lb Smith bar');

  await page.setDetailStart('30');
  assert.equal(page.detailPlates.startLb, 30);
  assert.deepEqual(sizes(page, SMITH, 110), ['35', '5']);

  await page.setDetailStart('-1');
  assert.equal(page.detailPlates.startLb, 30, 'refused, left as it was');

  await page.setDetailPlates({ loads_plates: false });
  assert.deepEqual(sizes(page, SMITH, 110), []);

  await page.resetDetailPlates();
  assert.equal(page.detailPlates.custom, false);
  assert.deepEqual(sizes(page, SMITH, 110), ['45']);
});

test('a starting weight typed and swiped away is kept, as one row, at the last number typed', async () => {
  const page = await train();
  page.openExercise(BENCH.id, BENCH.name);
  // Keystrokes, no change event, and the sheet shut straight after: what a
  // swipe down does. Not awaited, as Alpine doesn't await an @input handler.
  for (const typed of ['1', '13', '135']) page.setDetailStart(typed, { typing: true });
  page.closeExercise();
  await page.noteSaving;

  const rows = (await local.allRaw('exercise_notes')).filter((r) => r.exercise_id === BENCH.id && r.owner_email === ME);
  assert.equal(rows.length, 1, 'the first keystroke made the row; the rest updated it');
  assert.equal(rows[0].start_weight_lb, 135);
  page.openExercise(BENCH.id, BENCH.name);
  assert.equal(page.detailPlates.startLb, 135);
});

test('half-typed numbers are skipped quietly; only a finished bad one is called out', async () => {
  const page = await train();
  page.openExercise(SMITH.id, SMITH.name);
  const said = [];
  const ui = Alpine.store('ui');
  const real = ui.flash;
  ui.flash = (msg) => said.push(msg);
  try {
    await page.setDetailStart('30', { typing: true });
    await page.setDetailStart('600', { typing: true });
    assert.deepEqual(said, []);
    assert.equal(page.detailPlates.startLb, 30, 'left at the last good number');
    await page.setDetailStart('600');
    assert.deepEqual(said, ['Starting weight is 0 to 500 lb']);
  } finally {
    ui.flash = real;
  }
});

test('a note typed and swiped away is kept, quietly, at the last text typed', async () => {
  const page = await train();
  page.openExercise(SMITH.id, SMITH.name);
  const said = [];
  const ui = Alpine.store('ui');
  const real = ui.flash;
  ui.flash = (msg) => said.push(msg);
  try {
    for (const typed of ['s', 'se', 'seat', 'seat 4']) page.saveExerciseNote(typed, { typing: true });
    page.closeExercise();
    await page.noteSaving;
    assert.deepEqual(said, [], 'no "Noted" on every keystroke');

    const rows = (await local.allRaw('exercise_notes')).filter((r) => r.exercise_id === SMITH.id && r.owner_email === ME);
    assert.equal(rows.length, 1, 'the first keystroke made the row; the rest updated it');
    assert.equal(rows[0].notes, 'seat 4');

    // Tapping out still says so.
    page.openExercise(SMITH.id, SMITH.name);
    await page.saveExerciseNote('seat 4');
    assert.deepEqual(said, ['Noted']);
  } finally {
    ui.flash = real;
  }
});

test('the note and the starting weight typed together end up on one row with both', async () => {
  const page = await train();
  page.openExercise(BENCH.id, BENCH.name);
  page.saveExerciseNote('pause reps', { typing: true });
  page.setDetailStart('35', { typing: true });
  page.saveExerciseNote('pause reps!', { typing: true });
  page.closeExercise();
  await page.noteSaving;
  const rows = (await local.allRaw('exercise_notes')).filter((r) => r.exercise_id === BENCH.id && r.owner_email === ME);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].notes, 'pause reps!');
  assert.equal(rows[0].start_weight_lb, 35, 'the note saves did not undo the weight');
});

test('a machine switched on starts at the plates only until its sled is set', async () => {
  const page = await train();
  page.openExercise(LEG_CURL.id, LEG_CURL.name);
  assert.equal(page.detailPlates.usual, 'Off by default');
  await page.setDetailPlates({ loads_plates: true });
  assert.deepEqual(sizes(page, LEG_CURL, 100), ['45', '5']);

  page.openExercise(ISO_ROW.id, ISO_ROW.name);
  assert.equal(page.detailPlates.usual, 'Default: the plates only');
});

// ---- markup ------------------------------------------------------------------------

const html = await readFile(fileURLToPath(new URL('../docs/index.html', import.meta.url)), 'utf8');

test('the note box saves as typed and keeps what is being typed', () => {
  const box = html.match(/<textarea id="ex-note"[^>]*>/s)?.[0] ?? '';
  assert.match(box, /:value="\$el === document\.activeElement \? \$el\.value : \(detailNote \?\? ''\)"/);
  assert.match(box, /@input="saveExerciseNote\(\$event\.target\.value, \{ typing: true \}\)"/);
  assert.match(box, /@change="saveExerciseNote\(\$event\.target\.value\)"/);
});

test('the sheet has the switch, the starting weight and reset, for real lifts only', () => {
  const at = html.indexOf('<div class="plate-setup"');
  assert.ok(at !== -1);
  const block = html.slice(at, html.indexOf('Reset to default', at));
  assert.match(block, /x-show="detail\.exercise\.id && !detailIsCardio"/);
  assert.match(block, /:checked="detailPlates\.loadsPlates"\s+@change="setDetailPlates\(\{ loads_plates: \$el\.checked \}\)"/);
  assert.match(block, /x-text="detailPlates\.usual"/);
  assert.match(block, /<div class="field" x-show="detailPlates\.loadsPlates">/);
  // Saved as typed, and the box keeps what is being typed while it has focus.
  assert.match(block, /:value="\$el === document\.activeElement \? \$el\.value : detailPlates\.startLb"\s+@input="setDetailStart\(\$event\.target\.value, \{ typing: true \}\)"\s+@change="setDetailStart\(\$event\.target\.value\)"/);
  assert.match(html.slice(at, at + 2000), /x-show="detailPlates\.custom"\s+@click="resetDetailPlates\(\)">Reset to default/);
});

// ---- the plate calculator in each card's menu -------------------------------------

const card = (ex, sets = []) => ({ key: ex.id, exerciseId: ex.id, name: ex.name, sets });
const calc = (page) => ({
  text: page.plateCalc.text,
  plates: page.plateCalc.plates.map((g) => (g.count > 1 ? `${g.size}x${g.count}` : String(g.size))),
});

test('from the menu it opens on the card\'s working weight, not a warm-up, and closes the menu', async () => {
  const page = await train();
  page.openExMenu(card(BENCH, [{ is_warmup: true, weight_lb: 95 }, { is_warmup: false, weight_lb: '225' }]));
  page.plateCalcFromMenu();
  assert.equal(page.exMenu, null, 'its own sheet, not on top of the menu');
  assert.equal(page.plateCalcFor.key, BENCH.id);
  assert.equal(page.plateCalcLb, '225');
  assert.deepEqual(calc(page), { text: 'Per side, after the 45 lb bar: 90 lb', plates: ['45x2'] });

  page.openPlateCalc(card(BENCH, []));
  assert.equal(page.plateCalcLb, '', 'nothing logged, nothing guessed');
  assert.deepEqual(calc(page), { text: 'Takes off the 45 lb bar.', plates: [] });
});

test('it takes off the exercise\'s own starting weight: Smith bar, sled, or yours', async () => {
  const page = await train();
  page.openPlateCalc(card(SMITH));
  page.plateCalcLb = '350';
  assert.deepEqual(calc(page), { text: 'Per side, after the 20 lb Smith bar: 165 lb', plates: ['45x3', '25', '5'] });

  page.openPlateCalc(card(ISO_ROW));
  page.plateCalcLb = '180';
  assert.deepEqual(calc(page), { text: 'Per side: 90 lb', plates: ['45x2'] }, 'a machine starts at 0');

  page.openExercise(SMITH.id, SMITH.name);
  await page.setDetailStart('30');
  page.openPlateCalc(card(SMITH));
  page.plateCalcLb = '350';
  assert.deepEqual(calc(page), { text: 'Per side, after the 30 lb Smith bar: 160 lb', plates: ['45x3', '25'] });

  await page.setDetailPlates({ start_weight_lb: 60 });
  page.openPlateCalc(card(ISO_ROW));
  page.plateCalcLb = '180';
  assert.deepEqual(calc(page), { text: 'Per side: 90 lb', plates: ['45x2'] }, 'one exercise\'s setting is not another\'s');
});

test('what it draws: one side\'s plates heaviest first, the bar\'s label, the figure and the note', async () => {
  const page = await train();
  page.openPlateCalc(card(SMITH));
  page.plateCalcLb = '350';
  const c = page.plateCalc;
  assert.deepEqual(c.stack, [45, 45, 45, 25, 5]);
  assert.equal(c.perSide, 165);
  assert.equal(c.shaft, '20 lb Smith bar');
  assert.equal(c.note, 'After the 20 lb Smith bar');

  page.openPlateCalc(card(ISO_ROW));
  page.plateCalcLb = '181';
  assert.equal(page.plateCalc.shaft, 'No bar');
  assert.equal(page.plateCalc.note, '0.5 lb short a side');

  page.plateCalcLb = '';
  assert.equal(page.plateCalc.perSide, null);
  assert.deepEqual(page.plateCalc.stack, []);
  assert.equal(page.plateCalc.note, 'Type a total.');
});

test('a drawn plate is its own colour, taller and thicker the heavier it is', async () => {
  const page = await train();
  assert.equal(page.plateStyle(45), 'background: #3D6FE0; height: 100%; width: 16px');
  assert.equal(page.plateStyle(2.5), 'background: #AEB8C6; height: 34%; width: 7px');
  const shapes = [45, 35, 25, 10, 5, 2.5].map((s) => workout.PLATE_SHAPE[s]);
  for (let k = 1; k < shapes.length; k++) {
    assert.ok(shapes[k][0] < shapes[k - 1][0] && shapes[k][1] < shapes[k - 1][1], 'each lighter plate is smaller');
  }
});

test('the steppers move five pounds and stop at zero', async () => {
  const page = await train();
  page.openPlateCalc(card(BENCH));
  page.plateCalcLb = '225';
  page.stepPlateCalc(1);
  assert.equal(page.plateCalcLb, '230');
  page.stepPlateCalc(-1);
  page.stepPlateCalc(-1);
  assert.equal(page.plateCalcLb, '220');
  page.plateCalcLb = '';
  page.stepPlateCalc(1);
  assert.equal(page.plateCalcLb, '5', 'from empty, up from nothing');
  page.plateCalcLb = '2';
  page.stepPlateCalc(-1);
  assert.equal(page.plateCalcLb, '0');
});

test('a total it can\'t load says why instead of showing nothing', async () => {
  const page = await train();
  page.openPlateCalc(card(BENCH));
  page.plateCalcLb = '45';
  assert.deepEqual(calc(page), { text: '45 lb is just the 45 lb bar.', plates: [] });
  page.plateCalcLb = '47';
  assert.deepEqual(calc(page), { text: '47 lb can\'t be made with 2.5 lb plates and up.', plates: [] });
  page.plateCalcLb = '233';
  assert.deepEqual(calc(page), { text: 'Per side, after the 45 lb bar: 94 lb · 1.5 lb short a side', plates: ['45x2', '2.5'] });
});

test('closed, the calculator is null rather than a throw', async () => {
  const page = await train();
  page.openPlateCalc(card(BENCH));
  page.closePlateCalc();
  assert.equal(page.plateCalc, null);
});

test('the menu has a button to it, and it is its own sheet with the bar drawn, null-safe', () => {
  const menu = html.slice(html.indexOf('<!-- Exercise card menu'), html.indexOf('<!-- Plate calculator'));
  assert.match(menu, /<button class="btn btn-block" @click="plateCalcFromMenu\(\)">Plate calculator<\/button>/);
  assert.doesNotMatch(menu, /plateCalcLb/, 'no calculator left inside the menu');

  const sheet = html.slice(html.indexOf('<!-- Plate calculator'), html.indexOf('<!-- Exercise picker'));
  assert.match(sheet, /<template x-if="plateCalcFor">\s*<div class="sheet-backdrop" @click\.self="closePlateCalc\(\)">/);
  assert.match(sheet, /x-init="\$swipe\(\$el, \(\) =&gt; \{ closePlateCalc\(\) \}\)"/);
  assert.match(sheet, /<input id="plate-calc" type="number" inputmode="decimal"[^>]*x-model="plateCalcLb"/);
  assert.match(sheet, /@click="stepPlateCalc\(-1\)" aria-label="5 lb less"/);
  assert.match(sheet, /@click="stepPlateCalc\(1\)" aria-label="5 lb more"/);
  // Both sides draw the same stack; the left one is mirrored in CSS.
  assert.equal(sheet.match(/x-for="\(size, pi\) in plateCalc\?\.stack \?\? \[\]"/g)?.length, 2);
  assert.match(sheet, /<span class="pc-plate" :style="plateStyle\(size\)">/);
  assert.match(sheet, /<div class="pc-bar" role="img" :aria-label="plateCalc\?\.text">/);
  assert.match(sheet, /x-text="plateCalc\?\.shaft"/);
  assert.match(sheet, /x-text="plateCalc\?\.perSide"/);
  assert.match(sheet, /x-text="plateCalc\?\.note"/);
  assert.doesNotMatch(sheet, /plateCalc(For)?\.\w/);

  const css = readFileSync(new URL('../docs/css/pages.css', import.meta.url), 'utf8');
  assert.match(css, /\.pc-side\.is-left \{ flex-direction: row-reverse;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.pc-plate \{ animation: none; \}/);
});

test('tapping a set\'s plates opens the calculator on that set\'s weight, without the menu', async () => {
  const page = await train();
  const group = card(SMITH, [{ id: 's1', is_warmup: false, weight_lb: 200 }, { id: 's2', is_warmup: false, weight_lb: 350 }]);
  page.openPlateCalc(group, group.sets[1], 1);
  assert.equal(page.plateCalcFor.key, SMITH.id);
  assert.equal(page.exMenu, null);
  assert.equal(page.plateCalcLb, '350', 'the tapped set, not the first');
  assert.deepEqual(calc(page), { text: 'Per side, after the 20 lb Smith bar: 165 lb', plates: ['45x3', '25', '5'] });
});

test('the set row\'s plates are a button to the calculator, off when there are none', () => {
  const row = html.match(/<button type="button" class="loadout"[^>]*>/s)?.[0] ?? '';
  assert.match(row, /@click="openPlateCalc\(group, set, i\)"/);
  assert.match(row, /:disabled="!plateGroups\(group, set, i\)\.length"/);
  assert.match(row, /:aria-label="loadLabel\(group, set, i\)"/);
  const css = readFileSync(new URL('../docs/css/pages.css', import.meta.url), 'utf8');
  assert.match(css, /button\.loadout \{[^}]*background: none;[^}]*border: 0;/);
});
