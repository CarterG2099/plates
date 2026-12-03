/**
 * Supersets — exercises done back to back, resting only after the round — and
 * making your own exercise from the picker.
 *
 * The rules are in workout.js and work on anything carrying `supersetId`, so
 * they are tested on plain items first; then through the real Train screen
 * (app.js), the routine builder and the Hevy import.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';
import { reset } from './helpers/fake-idb.mjs';

const { Alpine, components } = await loadApp();
const workout = await import('../docs/js/workout.js');
const local = await import('../docs/js/local.js');
const hevy = await import('../docs/js/import-hevy.js');

const ME = 'me@example.com';
const item = (key, supersetId = null) => ({ key, supersetId });
const positions = (items) => workout.markSupersets(items).map((i) => i.superset);

// ---- the rules -------------------------------------------------------------------

test('a superset is a run of neighbours sharing an id: first, middle, last', () => {
  assert.deepEqual(positions([item('a', 's'), item('b', 's'), item('c', 's'), item('d')]), ['first', 'middle', 'last', null]);
  assert.deepEqual(positions([item('a', 's'), item('b'), item('c', 's')]), [null, null, null], 'apart is not a superset');
  assert.deepEqual(positions([item('a', 's'), item('b', 's'), item('c', 't'), item('d', 't')]), ['first', 'last', 'first', 'last']);
});

test('joining with the next makes a pair, extends a superset, or merges two', () => {
  const pair = workout.supersetWithNext([item('a'), item('b'), item('c')], 'a');
  assert.match(pair.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(pair.members.map((m) => m.key), ['a', 'b']);

  const extend = workout.supersetWithNext([item('a', 's'), item('b', 's'), item('c')], 'b');
  assert.equal(extend.id, 's');
  assert.deepEqual(extend.members.map((m) => m.key), ['a', 'b', 'c']);

  const merge = workout.supersetWithNext([item('a', 's'), item('b', 's'), item('c', 't'), item('d', 't')], 'b');
  assert.equal(merge.id, 's');
  assert.deepEqual(merge.members.map((m) => m.key), ['a', 'b', 'c', 'd']);

  assert.equal(workout.supersetWithNext([item('a'), item('b')], 'b'), null, 'nothing after the last');
  assert.equal(workout.supersetWithNext([item('a')], 'zz'), null);
});

test('leaving a superset takes anyone left alone with it', () => {
  const keys = (list) => list.map((m) => m.key);
  assert.deepEqual(keys(workout.leaveSuperset([item('a', 's'), item('b', 's')], 'a')), ['a', 'b'], 'a pair split is no superset');
  assert.deepEqual(keys(workout.leaveSuperset([item('a', 's'), item('b', 's'), item('c', 's')], 'c')), ['c'], 'two still make one');
  assert.deepEqual(keys(workout.leaveSuperset([item('a', 's'), item('b', 's'), item('c', 's')], 'b')), ['b', 'a', 'c'], 'the middle leaves both ends alone');
  assert.deepEqual(workout.leaveSuperset([item('a'), item('b')], 'a'), []);
});

test('unlinking from the next splits the superset there; each side of two or more goes on', () => {
  const trio = [item('a', 's'), item('b', 's'), item('c', 's')];
  const afterA = workout.splitSupersetAfter(trio, 'a');
  assert.deepEqual(afterA.map((c) => c.item.key), ['a', 'b', 'c']);
  assert.equal(afterA[0].id, null, 'a on its own');
  assert.ok(afterA[1].id && afterA[1].id !== 's' && afterA[1].id === afterA[2].id, 'b and c a superset of their own');

  const afterB = workout.splitSupersetAfter(trio, 'b');
  assert.deepEqual(afterB.map((c) => [c.item.key, c.id]), [['c', null]], 'a and b keep theirs');

  assert.deepEqual(workout.splitSupersetAfter([item('a', 's'), item('b', 's')], 'a').map((c) => [c.item.key, c.id]), [['a', null], ['b', null]]);
  assert.deepEqual(workout.splitSupersetAfter([item('a', 's'), item('b', 't')], 'a'), [], 'not linked to the next');
});

const group = (key, supersetId, done) => ({
  key, supersetId, sets: done.map((d, i) => ({ id: `${key}${i}`, completed_at: d ? 'x' : null })),
});

test('inside a superset a tick goes straight to the next exercise; after the round it rests', () => {
  const groups = [group('a', 's', [true, false]), group('b', 's', [false, false]), group('c', null, [false])];
  assert.deepEqual(workout.afterTick(groups, 'a0'), { rest: false, next: groups[1].sets[0] });
  assert.deepEqual(workout.afterTick(groups, 'b0'), { rest: true, next: null }, 'the last of the round rests');
  assert.deepEqual(workout.afterTick(groups, 'c0'), { rest: true, next: null }, 'not in a superset');

  const bDone = [group('a', 's', [false]), group('b', 's', [true]), group('c', 's', [false])];
  assert.deepEqual(workout.afterTick(bDone, 'a0'), { rest: false, next: bDone[2].sets[0] }, 'skips an exercise with nothing left');
  const allDone = [group('a', 's', [false]), group('b', 's', [true])];
  assert.deepEqual(workout.afterTick(allDone, 'a0'), { rest: true, next: null }, 'nothing left to go to: rest');
});

test('a card takes its superset from any of its sets, not only the first', () => {
  const [g] = workout.groupByExercise([
    { exercise_id: 'e', exercise_name: 'Curl', superset_id: null },
    { exercise_id: 'e', exercise_name: 'Curl', superset_id: 's' },
  ]);
  assert.equal(g.supersetId, 's');
});

test('an exercise you make is filed push, pull, legs or core by its main muscle', () => {
  assert.deepEqual(['chest', 'lats', 'quads', 'core', 'full body', 'Shoulders'].map(workout.categoryOf),
    ['push', 'pull', 'legs', 'core', null, 'push']);
});

// ---- the Train screen --------------------------------------------------------------

async function workoutOf(cards) {
  reset();
  navigator.onLine = false;
  Alpine.store('auth').session = { user: { email: ME } };
  const session = await local.save('sessions', { name: 'Push', started_at: new Date().toISOString(), ended_at: null }, ME);
  let index = 0;
  for (const [name, count, supersetId = null] of cards) {
    for (let n = 0; n < count; n++) {
      await local.save('session_sets', {
        session_id: session.id, exercise_id: null, exercise_name: name, set_index: index++,
        weight_lb: 20, reps: 10, completed_at: null, is_warmup: false, superset_id: supersetId,
      }, ME);
    }
  }
  await Alpine.store('data').refreshTraining();
  const train = Alpine.reactive(components.trainPage());
  train.$nextTick = (fn) => fn();
  return { train, session };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('ticking the first exercise of a superset starts no rest; ticking the last does', async () => {
  const { train } = await workoutOf([['Front Raise', 2, 's'], ['Lateral Raise', 2, 's'], ['Curl', 1]]);
  assert.deepEqual(train.groups.map((g) => g.superset), ['first', 'last', null]);

  const went = [];
  train.goToSet = (set) => went.push(set?.exercise_name);
  train.toggleDone(train.groups[0].sets[0]);
  assert.equal(train.restEndsAt, null, 'no rest between the two');
  assert.deepEqual(went, ['Lateral Raise'], 'on to the next exercise');

  train.toggleDone(train.groups[1].sets[0]);
  assert.ok(train.restEndsAt > Date.now(), 'rest after the round');
  train.endRest();
  train.toggleDone(train.groups[2].sets[0]);
  assert.ok(train.restEndsAt, 'an exercise on its own rests as always');
  await settle();
});

test('the next set is brought into view', async () => {
  const { train } = await workoutOf([['Front Raise', 1, 's'], ['Lateral Raise', 1, 's']]);
  const seen = [];
  globalThis.document.querySelector = (selector) => ({ scrollIntoView: () => seen.push(selector) });
  train.goToSet(train.groups[1].sets[0]);
  assert.deepEqual(seen, [`[data-set="${train.groups[1].sets[0].id}"]`]);
  train.goToSet(null);
  assert.equal(seen.length, 1);
});

test('joining moves the other item to just after the round', () => {
  const keys = (j) => j.order.map((i) => i.key);
  const pair = workout.supersetJoin([item('a'), item('b'), item('c')], 'a', 'c');
  assert.match(pair.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(pair.members.map((m) => m.key), ['a', 'c']);
  assert.deepEqual(keys(pair), ['a', 'c', 'b']);

  const third = workout.supersetJoin([item('d'), item('a', 's'), item('b', 's'), item('c')], 'a', 'd');
  assert.equal(third.id, 's', 'a superset keeps its id');
  assert.deepEqual(keys(third), ['a', 'b', 'd', 'c'], 'after the last of the round, not after the card');
  assert.deepEqual(third.members.map((m) => m.key), ['a', 'b', 'd']);

  const stale = workout.supersetJoin([item('a', 'old'), item('b'), item('c', 'old')], 'a', 'b');
  assert.notEqual(stale.id, 'old', 'a lone card\'s leftover id is not reused');

  assert.equal(workout.supersetJoin([item('a', 's'), item('b', 's')], 'a', 'b'), null, 'already in it');
  assert.equal(workout.supersetJoin([item('a'), item('b')], 'a', 'zz'), null);
});

test('Superset with… offers the workout\'s other cards, and a tap joins one and moves it up', async () => {
  const { train } = await workoutOf([['Front Raise', 2], ['Curl', 1], ['Lateral Raise', 2]]);
  train.openExMenu(train.groups[0]);
  train.openSupersetPicker();
  assert.equal(train.picker, true);
  assert.equal(train.supersetting.name, 'Front Raise');
  assert.deepEqual(train.supersetCandidates.map((g) => g.name), ['Curl', 'Lateral Raise'], 'not itself');
  train.pickerTerm = 'lat';
  assert.deepEqual(train.supersetCandidates.map((g) => g.name), ['Lateral Raise'], 'the search narrows them');

  await train.applySuperset(train.supersetCandidates[0]);
  assert.equal(train.picker, false);
  assert.equal(train.supersetting, null);
  assert.deepEqual(train.groups.map((g) => [g.name, g.superset]),
    [['Front Raise', 'first'], ['Lateral Raise', 'last'], ['Curl', null]]);
  const id = train.groups[0].supersetId;
  assert.ok(train.sets.filter((s) => s.exercise_name !== 'Curl').every((s) => s.superset_id === id), 'every set of both');

  train.openExMenu(train.groups[1]);
  train.openSupersetPicker();
  assert.deepEqual(train.supersetCandidates.map((g) => g.name), ['Curl'], 'the round is not offered to itself');

  train.openExMenu(train.groups[1]);
  assert.equal(train.exMenuInSuperset, true);
  await train.leaveSupersetFromMenu();
  assert.deepEqual(train.groups.map((g) => g.superset), [null, null, null]);
  await settle();
});

test('an exercise from the search is added to the workout straight into the superset', async () => {
  const { train } = await workoutOf([['Front Raise', 2], ['Curl', 1]]);
  train.openExMenu(train.groups[0]);
  train.openSupersetPicker();
  await train.applySuperset({ id: null, name: 'T Raise' });
  assert.deepEqual(train.groups.map((g) => [g.name, g.superset]),
    [['Front Raise', 'first'], ['T Raise', 'last'], ['Curl', null]]);
  assert.equal(train.groups[1].sets.length, workout.DEFAULT_SETS);
  assert.deepEqual(train.sets.map((s) => s.set_index), [...train.sets.keys()], 'numbered in the new order');

  // A search result already in the workout joins as its card, not a second one.
  train.openExMenu(train.groups[0]);
  train.openSupersetPicker();
  await train.applySuperset({ id: null, name: 'Curl' });
  assert.deepEqual(train.groups.map((g) => [g.name, g.sets.length, g.superset]),
    [['Front Raise', 2, 'first'], ['T Raise', workout.DEFAULT_SETS, 'middle'], ['Curl', 1, 'last']]);
  await settle();
});

test('an exercise made from the picker while supersetting joins the superset', async () => {
  const { train } = await workoutOf([['Front Raise', 1]]);
  train.openExMenu(train.groups[0]);
  train.openSupersetPicker();
  train.pickerTerm = 'Y Raise';
  train.startCreateExercise();
  train.creating.muscle = 'shoulders';
  await train.saveCreatedExercise();
  assert.deepEqual(train.groups.map((g) => [g.name, g.superset]), [['Front Raise', 'first'], ['Y Raise', 'last']]);
  await settle();
});

test('a set added to a card in a superset, a warm-up and a duplicate all stay in it', async () => {
  const { train } = await workoutOf([['Front Raise', 1, 's'], ['Lateral Raise', 1, 's']]);
  await train.addSetTo(train.groups[0]);
  train.openExMenu(train.groups[1]);
  await train.addWarmupFromMenu();
  train.openExMenu(train.groups[1]);
  await train.duplicateFromMenu();
  assert.ok(train.sets.every((s) => s.superset_id === 's'));
  // Duplicating copies the working sets only: one set, a warm-up, then one more.
  assert.deepEqual(train.groups.map((g) => [g.sets.length, g.superset]), [[2, 'first'], [3, 'last']]);
  await settle();
});

test('a superset goes from a workout into the routine saved from it, and back into the next workout', async () => {
  const { train, session } = await workoutOf([['Front Raise', 2, 's'], ['Lateral Raise', 2, 's'], ['Curl', 1, 'stray']]);
  const routine = await workout.saveSessionAsRoutine({
    name: 'Shoulders', session, sets: await local.all('session_sets'), ownerEmail: ME, routines: [],
  });
  const items = workout.routineExercises(await local.all('routine_exercises'), routine.id);
  assert.deepEqual(items.map((i) => i.superset_id), ['s', 's', null], 'a stray id on its own is not carried');

  await workout.finishSession(session);
  await Alpine.store('data').refreshTraining();
  await train.startFromRoutine(routine);
  assert.deepEqual(train.groups.map((g) => [g.name, g.superset]),
    [['Front Raise', 'first'], ['Lateral Raise', 'last'], ['Curl', null]]);
  await settle();
});

test('in the routine builder a row links to the one below, and unlinks', async () => {
  reset();
  navigator.onLine = false;
  Alpine.store('auth').session = { user: { email: ME } };
  const routine = await workout.upsertRoutine({ name: 'Arms' }, ME, []);
  for (const [position, name] of ['Curl', 'Pushdown', 'Hammer Curl'].entries()) {
    await workout.addRoutineExercise({ routineId: routine.id, exercise: { id: null, name }, position, ownerEmail: ME });
  }
  await Alpine.store('data').refreshTraining();
  const train = Alpine.reactive(components.trainPage());
  train.builder = { mode: 'edit', routine, name: 'Arms' };

  const rows = () => train.builderExercises;
  await train.toggleRoutineSuperset(rows()[0]);
  await train.toggleRoutineSuperset(rows()[1]);
  assert.deepEqual(rows().map((r) => r.superset), ['first', 'middle', 'last']);
  assert.deepEqual(rows().map((r) => train.linkedToNext(r)), [true, true, false]);

  await train.toggleRoutineSuperset(rows()[0]);
  assert.deepEqual(rows().map((r) => r.superset), [null, 'first', 'last'], 'split after the first');
  await settle();
});

// ---- your own exercise ---------------------------------------------------------------

test('a made exercise is private, filed by its muscle, and comes back picked', async () => {
  const { train } = await workoutOf([['Curl', 1]]);
  train.openPicker();
  train.pickerTerm = 'Cuban Press';
  train.startCreateExercise();
  assert.deepEqual({ ...train.creating }, { name: 'Cuban Press', muscle: '', equipment: '', error: '' });

  await train.saveCreatedExercise();
  assert.match(train.creating.error, /main muscle/);

  train.creating.muscle = 'shoulders';
  train.creating.equipment = 'dumbbell';
  await train.saveCreatedExercise();
  assert.equal(train.creating, null);
  const made = (await local.all('exercises')).find((e) => e.name === 'Cuban Press');
  assert.deepEqual([made.owner_email, made.primary_muscle, made.equipment, made.category], [ME, 'shoulders', 'dumbbell', 'push']);
  assert.deepEqual(train.picked.map((e) => e.name), ['Cuban Press']);
  await settle();
});

test('a name already in the list, or no name, is refused', async () => {
  const { train } = await workoutOf([['Curl', 1]]);
  await local.save('exercises', { name: 'Lateral Raise', owner_email: null }, null);
  await Alpine.store('data').refreshTraining();
  train.openPicker();
  train.pickerTerm = '  lateral   raise ';
  train.startCreateExercise();
  train.creating.muscle = 'shoulders';
  await train.saveCreatedExercise();
  assert.match(train.creating.error, /already Lateral Raise/);

  train.creating.name = '   ';
  await train.saveCreatedExercise();
  assert.match(train.creating.error, /Give it a name/);
  train.closePicker();
  assert.equal(train.creating, null, 'closing the picker closes it too');
});

test('made while replacing, it replaces', async () => {
  const { train } = await workoutOf([['Curl', 2]]);
  train.openPicker(train.groups[0]);
  train.pickerTerm = 'Spider Curl';
  train.startCreateExercise();
  train.creating.muscle = 'biceps';
  await train.saveCreatedExercise();
  assert.deepEqual(train.groups.map((g) => g.name), ['Spider Curl']);
  await settle();
});

// ---- Hevy ----------------------------------------------------------------------------

test('Hevy\'s superset numbers become supersets, per workout, in the sessions and the routines', async () => {
  reset();
  navigator.onLine = false;
  const header = 'title,start_time,end_time,exercise_title,superset_id,set_index,weight_lbs,reps,set_type';
  const rows = [];
  for (let day = 1; day <= 5; day++) {
    const when = `"${day} Feb 2026, 07:30","${day} Feb 2026, 08:15"`;
    rows.push(`"Hevy Shoulders",${when},"Front Raise (Dumbbell)",0,0,20,10,normal`);
    rows.push(`"Hevy Shoulders",${when},"Lateral Raise",0,0,15,12,normal`);
    rows.push(`"Hevy Shoulders",${when},"Shrug",,0,100,10,normal`);
  }
  await hevy.importHevy([header, ...rows].join('\n'), { ownerEmail: ME, existingExercises: [] });

  // Only the imported workouts': earlier tests' sets share this database.
  const imported = new Set((await local.all('sessions')).filter((x) => x.name === 'Hevy Shoulders').map((x) => x.id));
  const sets = (await local.all('session_sets')).filter((x) => imported.has(x.session_id));
  const bySession = Map.groupBy(sets, (s) => s.session_id);
  const ids = [...bySession.values()].map((list) => {
    const raise = list.filter((s) => s.exercise_name !== 'Shrug').map((s) => s.superset_id);
    assert.ok(raise[0] && raise.every((id) => id === raise[0]), 'front and lateral share one');
    assert.equal(list.find((s) => s.exercise_name === 'Shrug').superset_id, null);
    return raise[0];
  });
  assert.equal(new Set(ids).size, 5, 'each workout its own');

  const shoulders = (await local.all('routines')).find((r) => r.name === 'Hevy Shoulders');
  const items = workout.routineExercises(await local.all('routine_exercises'), shoulders.id);
  assert.equal(items.length, 3);
  assert.ok(items[0].superset_id && items[0].superset_id === items[1].superset_id);
  assert.equal(items[2].superset_id, null);
});

// ---- markup ------------------------------------------------------------------------

const html = await readFile(fileURLToPath(new URL('../docs/index.html', import.meta.url)), 'utf8');

test('a superset shows as one block, its menu items, the routine link and the create sheet are wired', () => {
  assert.match(html, /'is-superset': group\.superset,\s*\[`superset-\$\{group\.superset\}`\]: group\.superset/);
  assert.match(html, /<div class="superset-label" x-show="group\.superset === 'first'"/);
  assert.match(html, /:data-set="set\.id"/);
  assert.match(html, /@click="openSupersetPicker\(\)">Superset with…<\/button>/);
  assert.match(html, /x-for="g in supersetCandidates"[\s\S]*?@click="applySuperset\(g\)"/);
  assert.match(html, /@click="replacing \? applyReplace\(e\) : supersetting \? applySuperset\(e\) : togglePick\(e\)"/);
  assert.match(html, /x-show="!replacing && !supersetting"\s*:disabled="!picked\.length"/);
  assert.match(html, /@click="leaveSupersetFromMenu\(\)">Remove from superset<\/button>/);
  assert.match(html, /@click="toggleRoutineSuperset\(row\)"/);
  assert.match(html, /@click="startCreateExercise\(\)"/);
  assert.match(html, /<template x-if="creating">\s*<div class="sheet-backdrop is-nested"/);
  assert.match(html, /@click="saveCreatedExercise\(\)">Create<\/button>/);
  // Over the picker: after it in the page, on the same layer.
  assert.ok(html.indexOf('@click="saveCreatedExercise()"') > html.indexOf('<template x-if="picker">'));
});

test('the superset columns are in the schema', async () => {
  const sql = await readFile(fileURLToPath(new URL('../supabase/schema.sql', import.meta.url)), 'utf8');
  assert.match(sql, /alter table plates\.session_sets\s+add column if not exists superset_id text;/);
  assert.match(sql, /alter table plates\.routine_exercises add column if not exists superset_id text;/);
});
