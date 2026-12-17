/**
 * A routine's rep ranges: shown on each workout card, set in the routine
 * editor, and "Add weight" once last time's first set reached the top.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';
import { reset } from './helpers/fake-idb.mjs';

const { Alpine, components } = await loadApp();
const workout = await import('../docs/js/workout.js');
const local = await import('../docs/js/local.js');
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const ME = 'me@example.com';

// ---- the range itself ----------------------------------------------------------

test('a range is two numbers with a dash; a single number is a past set, not a range', () => {
  assert.deepEqual(workout.repRange('6-10'), { low: 6, high: 10 });
  assert.deepEqual(workout.repRange(' 8 – 12 '), { low: 8, high: 12 }, 'an en dash and spaces');
  assert.deepEqual(workout.repRange('12-12'), { low: 12, high: 12 });
  assert.equal(workout.repRange('11'), null, 'what a saved workout or Hevy wrote');
  assert.equal(workout.repRange('10-6'), null, 'backwards');
  assert.equal(workout.repRange('0-10'), null);
  assert.equal(workout.repRange('6-10 reps'), null);
  assert.equal(workout.repRange(null), null);
});

test('the editor boxes save a range the right way round, nothing while half typed, null when cleared', () => {
  assert.equal(workout.rangeText('8', '12'), '8-12');
  assert.equal(workout.rangeText(12, 8), '8-12', 'ends swapped');
  assert.equal(workout.rangeText('', ''), null);
  assert.equal(workout.rangeText('8', ''), undefined);
  assert.equal(workout.rangeText('', '12'), undefined);
  assert.equal(workout.rangeText('0', '12'), undefined);
  assert.equal(workout.rangeText('7.6', '12'), '8-12');
});

test('a range reads as reps', () => {
  assert.equal(workout.rangeLabel({ low: 6, high: 10 }), '6–10 reps');
  assert.equal(workout.rangeLabel({ low: 12, high: 12 }), '12 reps');
  assert.equal(workout.rangeLabel({ low: 1, high: 1 }), '1 rep');
  assert.equal(workout.rangeLabel(null), '');
});

test('add weight once the first set at the heaviest weight reached the top', () => {
  const range = { low: 6, high: 10 };
  const sets = (...pairs) => pairs.map(([weight_lb, reps]) => ({ weight_lb, reps }));
  assert.deepEqual(workout.readyToAdd(sets([200, 11], [200, 7], [200, 6]), range), { weight: 200, reps: 11 });
  assert.deepEqual(workout.readyToAdd(sets([200, 10], [200, 7]), range), { weight: 200, reps: 10 }, 'the top itself counts');
  assert.equal(workout.readyToAdd(sets([200, 9], [200, 10]), range), null, 'a later set reaching it is not the cue');
  assert.equal(workout.readyToAdd(sets([0, 12], [15, 7], [15, 5]), range), null,
    'bodyweight pull-ups before the weighted ones do not count');
  assert.deepEqual(workout.readyToAdd(sets([0, 12], [0, 9]), range), { weight: 0, reps: 12 }, 'all bodyweight');
  assert.equal(workout.readyToAdd([], range), null);
  assert.equal(workout.readyToAdd(sets([200, 12]), null), null, 'no range, no cue');
});

// ---- updating the routine from a workout keeps the ranges ------------------------

test('updating a routine from a workout keeps each exercise range, not the reps done', async () => {
  reset();
  const routine = await local.save('routines', { name: 'Upper B', notes: null, position: 0 }, ME);
  await local.save('routine_exercises', { routine_id: routine.id, exercise_id: 'cp', position: 0, target_reps: '6-10', notes: 'Chest Press' }, ME);
  await local.save('routine_exercises', { routine_id: routine.id, exercise_id: null, position: 1, target_reps: '10-15', notes: 'Fly' }, ME);
  await local.save('routine_exercises', { routine_id: routine.id, exercise_id: 'row', position: 2, target_reps: '9', notes: 'Row' }, ME);
  const session = { id: 'w1', owner_email: ME };
  for (const [i, [id, name, reps]] of [['cp', 'Chest Press', 11], [null, 'Fly', 10], ['row', 'Row', 8], ['curl', 'Curl', 12]].entries()) {
    await local.save('session_sets', { session_id: 'w1', exercise_id: id, exercise_name: name, set_index: i, weight_lb: 100, reps, completed_at: 'T', is_warmup: false }, ME);
  }
  await workout.updateRoutineFromSession({
    routine, session, sets: await local.all('session_sets'), ownerEmail: ME,
    allRoutineExercises: await local.all('routine_exercises'),
  });
  const plan = workout.routineExercises(await local.all('routine_exercises'), routine.id);
  assert.deepEqual(plan.map((i) => [i.notes, i.target_reps]),
    [['Chest Press', '6-10'], ['Fly', '10-15'], ['Row', '8'], ['Curl', '12']],
    'ranges kept, by id or by name; a single number is replaced as before; a new exercise gets its reps');
});

// ---- the workout card ----------------------------------------------------------

/** Last week's Upper B, done, and today's started from the routine. */
async function upperB({ ranges = { 'Chest Press': '6-10', Fly: '10-15' }, fromRoutine = true } = {}) {
  reset();
  navigator.onLine = false;
  Alpine.store('auth').session = { user: { email: ME } };
  const routine = await local.save('routines', { name: 'Upper B', notes: null, position: 0 }, ME);
  for (const [i, [name, reps]] of Object.entries(ranges).entries()) {
    await local.save('routine_exercises', { routine_id: routine.id, exercise_id: null, position: i, target_sets: 2, target_reps: reps, notes: name }, ME);
  }
  const last = await local.save('sessions', { name: 'Upper B', routine_id: routine.id, started_at: '2026-12-03T14:00:00Z', ended_at: '2026-12-03T15:00:00Z' }, ME);
  let index = 0;
  for (const [name, weight_lb, reps] of [['Chest Press', 200, 11], ['Chest Press', 200, 7], ['Fly', 185, 10], ['Fly', 185, 8]]) {
    await local.save('session_sets', { session_id: last.id, exercise_id: null, exercise_name: name, set_index: index++, weight_lb, reps, completed_at: '2026-12-03T14:30:00Z', is_warmup: false }, ME);
  }
  const today = await local.save('sessions', { name: 'Upper B', routine_id: fromRoutine ? routine.id : null, started_at: new Date().toISOString(), ended_at: null }, ME);
  index = 0;
  for (const name of ['Chest Press', 'Chest Press', 'Fly', 'Fly']) {
    await local.save('session_sets', { session_id: today.id, exercise_id: null, exercise_name: name, set_index: index++, weight_lb: null, reps: null, completed_at: null, is_warmup: false }, ME);
  }
  await Alpine.store('data').refreshTraining();
  const train = Alpine.reactive(components.trainPage());
  train.$nextTick = (fn) => fn();
  return { train, routine };
}

const card = (train, name) => train.groups.find((g) => g.name === name);

test('each card shows its routine range, and Add weight where last time reached the top', async () => {
  const { train } = await upperB();
  const press = card(train, 'Chest Press');
  const fly = card(train, 'Fly');
  assert.deepEqual(press.range, { low: 6, high: 10 });
  assert.equal(train.rangeLine(press), '6–10 reps');
  assert.equal(train.rangeLine(fly), '10–15 reps');
  assert.equal(train.addWeightLine(press), 'Add weight · 11 reps last time');
  assert.equal(train.addWeightLine(fly), null, '10 is short of 15');
});

test('Add weight goes once a heavier set is ticked, and not for a heavier set left unticked', async () => {
  const { train } = await upperB();
  const set = card(train, 'Chest Press').sets[0];
  Alpine.store('data').patchSet({ ...train.currentSet(set), weight_lb: 210, reps: 8 });
  assert.ok(train.addWeightLine(card(train, 'Chest Press')), 'typed, not ticked');
  Alpine.store('data').patchSet({ ...train.currentSet(set), weight_lb: 200, reps: 8, completed_at: 'T' });
  assert.ok(train.addWeightLine(card(train, 'Chest Press')), 'the same weight again');
  Alpine.store('data').patchSet({ ...train.currentSet(set), weight_lb: 210, reps: 8, completed_at: 'T', is_warmup: true });
  assert.ok(train.addWeightLine(card(train, 'Chest Press')), 'a heavier warm-up is not going up');
  Alpine.store('data').patchSet({ ...train.currentSet(set), weight_lb: 210, reps: 8, completed_at: 'T', is_warmup: false });
  assert.equal(train.addWeightLine(card(train, 'Chest Press')), null);
});

test('no range, no line: a single-number target, or a workout not started from a routine', async () => {
  let { train } = await upperB({ ranges: { 'Chest Press': '11', Fly: '10-15' } });
  assert.equal(card(train, 'Chest Press').range, null);
  assert.equal(train.rangeLine(card(train, 'Chest Press')), '');
  assert.equal(train.addWeightLine(card(train, 'Chest Press')), null);

  ({ train } = await upperB({ fromRoutine: false }));
  assert.equal(card(train, 'Chest Press').range, null);
  assert.equal(train.addWeightLine(card(train, 'Chest Press')), null);
});

// ---- setting it from the card --------------------------------------------------------

test('a card sets its range in place, saved to the routine it came from', async () => {
  const { train, routine } = await upperB({ ranges: { 'Chest Press': '11', Fly: '10-15' } });
  const press = () => card(train, 'Chest Press');
  assert.equal(train.canSetRange(press()), true);
  assert.equal(train.rangeTap(press()), 'Set rep range', 'none yet: the way to set one');
  assert.equal(train.rangeTap(card(train, 'Fly')), '10–15 reps');

  train.openRange(press());
  assert.equal(train.rangeEditing, press().key);
  await train.setRange(press().item, '6', '10');
  const saved = workout.routineExercises(await local.all('routine_exercises'), routine.id)
    .find((i) => i.notes === 'Chest Press');
  assert.equal(saved.target_reps, '6-10', 'kept on the routine, for next time');
  assert.equal(train.rangeTap(press()), '6–10 reps');
  assert.equal(train.addWeightLine(press()), 'Add weight · 11 reps last time', 'and the cue follows at once');
  train.closeRange();
  assert.equal(train.rangeEditing, null);
});

test('no way to set a range without a routine to keep it on, or for cardio', async () => {
  let { train } = await upperB({ fromRoutine: false });
  assert.equal(card(train, 'Chest Press').item, null);
  assert.equal(train.canSetRange(card(train, 'Chest Press')), false);

  ({ train } = await upperB({ ranges: { 'Chest Press': '6-10', Running: null } }));
  const run = { ...card(train, 'Chest Press'), name: 'Running', exerciseId: null };
  assert.equal(train.isCardioGroup(run), true);
  assert.equal(train.canSetRange(run), false);
});

// ---- the routine editor ----------------------------------------------------------

test('the routine editor saves a range once both ends are in, and clears it', async () => {
  const { train, routine } = await upperB();
  train.openRoutine(routine);
  const row = () => train.builderExercises.find((r) => r.name === 'Fly');
  assert.deepEqual(train.rangeOf(row().item), { low: 10, high: 15 });
  assert.match(train.routineRowLine(row()), /^10–15 reps · Last: /);

  await train.setRange(row().item, '8', '');
  assert.equal(row().item.target_reps, '10-15', 'half typed, nothing saved');
  await train.setRange(row().item, '8', '12');
  assert.equal(row().item.target_reps, '8-12');
  assert.equal(train.rangeLine(card(train, 'Fly')), '8–12 reps', 'the card follows');
  assert.equal(train.addWeightLine(card(train, 'Fly')), null, 'last time 10, short of 12');
  await train.setRange(row().item, '6', '10');
  assert.equal(train.addWeightLine(card(train, 'Fly')), 'Add weight · 10 reps last time');
  // Through the boxes, as the editor does: both read together.
  const boxes = (low, high) => {
    const inputs = [{ value: low }, { value: high }];
    return { closest: (sel) => (sel === '.range-edit' ? { querySelectorAll: (q) => (q === 'input' ? inputs : []) } : null) };
  };
  await train.setRangeFrom(row().item, boxes('9', '14'));
  assert.equal(row().item.target_reps, '9-14');
  await train.setRangeFrom(row().item, boxes('12', '12'));
  assert.equal(row().item.target_reps, '12-12', 'a range of one');
  assert.equal(train.rangeLine(card(train, 'Fly')), '12 reps');
  await train.setRange(row().item, '', '');
  assert.equal(row().item.target_reps, null);
  assert.equal(train.rangeOf(row().item), null);
  assert.doesNotMatch(train.routineRowLine(row()), /reps ·/);
});

// ---- markup -------------------------------------------------------------------------

test('the card, the routine view and the editor are wired to the range', async () => {
  const html = await read('../docs/index.html');
  const cardHtml = html.slice(html.indexOf('<template x-for="group in groups"'), html.indexOf('<div class="setgrid">'));
  assert.match(cardHtml, /<template x-if="canSetRange\(group\)">[\s\S]*?<button class="rep-range"[^>]*@click="openRange\(group\)" x-text="rangeTap\(group\)"><\/button>/);
  assert.match(cardHtml, /<div class="add-weight" x-show="addWeightLine\(group\)" x-cloak\s*x-text="addWeightLine\(group\)"><\/div>/);
  // The card's two boxes save to the routine row, as the editor's do, and
  // aren't inside a button: a box in a button can't be typed in.
  const cardBoxes = cardHtml.match(/<input class="range-num"[^>]*>/g) ?? [];
  assert.equal(cardBoxes.length, 2);
  assert.match(cardBoxes[0], /:value="group\.range\?\.low \?\? ''"/);
  assert.match(cardBoxes[1], /:value="group\.range\?\.high \?\? ''"/);
  for (const box of cardBoxes) assert.match(box, /@change="setRangeFrom\(group\.item, \$el\)"/);
  const name = cardHtml.slice(cardHtml.indexOf('<div class="card-name">'));
  let inButton = 0;
  for (const [tag] of name.matchAll(/<\/?(button|input)\b/g)) {
    if (tag === '<button') inButton++;
    else if (tag === '</button') inButton--;
    else assert.equal(inButton, 0, 'a box inside a button');
  }
  assert.match(name, /<button class="chip" @click="closeRange\(\)">Done<\/button>/);
  assert.match(html, /<b x-text="row\.name"><\/b>\s*<small x-text="routineRowLine\(row\)"><\/small>/);

  const editor = html.slice(html.indexOf('<template x-if="builder.mode === \'edit\'">'), html.indexOf('No exercises yet.'));
  const boxes = editor.match(/<input class="range-num"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 2);
  assert.match(boxes[0], /:value="rangeOf\(row\.item\)\?\.low \?\? ''"/);
  assert.match(boxes[1], /:value="rangeOf\(row\.item\)\?\.high \?\? ''"/);
  for (const box of boxes) {
    assert.match(box, /inputmode="numeric"/);
    assert.match(box, /@change="setRangeFrom\(row\.item, \$el\)"/);
  }

  const css = await read('../docs/css/pages.css');
  const rule = css.slice(css.indexOf('\n.range-num {'), css.indexOf('}', css.indexOf('\n.range-num {')));
  assert.match(rule, /font-size: 16px;/, 'iOS zooms in on a smaller box');
  assert.ok(css.includes('\n.rep-range {') && css.includes('\n.add-weight {') && css.includes('\n.range-edit {'));
});
