/**
 * Training numbers that were wrong: a best that was never lifted, someone
 * else's lifts on your list, an assisted pull-up announced as a record, and two
 * sets in one place after a delete.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
const local = await import('../docs/js/local.js');
const stats = await import('../docs/js/stats.js');
const workout = await import('../docs/js/workout.js');

const ME = 'me@example.com';
const HER = 'her@example.com';
const done = '2026-12-01T18:00:00.000Z';
const session = (id, owner, at, ended = at) => ({ id, owner_email: owner, started_at: at, ended_at: ended });
const set = (id, sessionId, ex, w, r, i = 0, extra = {}) => ({
  id, session_id: sessionId, exercise_id: ex, exercise_name: ex, set_index: i,
  weight_lb: w, reps: r, is_warmup: false, completed_at: done, ...extra,
});

test('a set typed in but never ticked is not the lift\'s best', () => {
  // Tried 225 x 5, failed, never ticked it. Did 185 x 5 and 195 x 5 for real.
  const sessions = [session('a', ME, '2026-11-24T18:00:00Z'), session('b', ME, '2026-12-01T18:00:00Z')];
  const sets = [
    set('s1', 'a', 'bench', 185, 5, 0),
    set('s2', 'a', 'bench', 225, 5, 1, { completed_at: null }),
    set('s3', 'b', 'bench', 195, 5, 0),
  ];
  const index = workout.buildIndex(sets, sessions, ME);
  const pb = workout.personalBests(workout.historyOf(index, 'bench', 'bench'));
  assert.equal(stats.topLifts(index)[0].best, 228);                 // 195 x 5
  assert.equal(pb.heaviest.weight_lb, 195);
  assert.equal(pb.bestRm, 228);
  assert.equal(workout.bestBefore(sets, sessions, ME, 'bench', 'bench', 'today'), 228, 'nor the bar a new set must beat');
});

test('your top lifts are yours, however much the other person trains', () => {
  const sessions = [session('m1', ME, '2026-12-01T18:00:00Z'), session('h1', HER, '2026-12-01T19:00:00Z')];
  const sets = [];
  ['bench', 'squat', 'dead', 'row', 'ohp', 'pullup'].forEach((ex, k) => {
    for (let n = 0; n < 3; n++) sets.push(set(`m-${ex}-${n}`, 'm1', ex, 100, 5, k * 3 + n));
  });
  for (let n = 0; n < 20; n++) sets.push(set(`h-curl-${n}`, 'h1', 'curl', 20, 10, n));
  const lifts = stats.topLifts(workout.buildIndex(sets, sessions, ME), 6);
  assert.deepEqual(lifts.map((l) => l.name).sort(), ['bench', 'dead', 'ohp', 'pullup', 'row', 'squat']);
});

test('a lift from a deleted workout drops off the list', () => {
  const sessions = [session('m1', ME, '2026-12-01T18:00:00Z'), { ...session('gone', ME, '2026-12-02T18:00:00Z'), deleted_at: '2026-12-03T00:00:00Z' }];
  const sets = [set('a', 'm1', 'bench', 100, 5), ...Array.from({ length: 9 }, (_, n) => set(`g${n}`, 'gone', 'curl', 20, 10, n))];
  assert.deepEqual(stats.topLifts(workout.buildIndex(sets, sessions, ME)).map((l) => l.name), ['bench']);
});

test('fewer reps at the same assistance is not a record', () => {
  const sessions = [session('a', ME, '2026-11-24T18:00:00Z')];
  const sets = [set('s1', 'a', 'apu', -50, 10)];
  const before = workout.bestBefore(sets, sessions, ME, 'apu', 'apu', 'today');
  assert.equal(workout.isRecord({ completed_at: done, is_warmup: false, weight_lb: -50, reps: 8 }, before), false);
  assert.equal(workout.estimate1RM(-50, 8), null);
  assert.equal(workout.estimate1RM(100, 5), 117, 'a loaded lift still gets one');
});

test('an assisted lift takes nothing off the week\'s volume', () => {
  const sets = [set('s1', 'a', 'bench', 200, 5), set('s2', 'a', 'apu', -60, 10, 1)];
  assert.equal(workout.volume(sets), 1000);
});

test('a set added after deleting one goes after the last, not on top of it', async () => {
  await local.wipe();
  const s = { id: 'w1', owner_email: ME };
  const ex = { id: 'bench', name: 'bench' };
  const made = [];
  for (let i = 0; i < 3; i++) {
    made.push((await workout.addSet({ session: s, exercise: ex, weight: 100, reps: 5, isWarmup: false, ownerEmail: ME, existingSets: made })).set);
  }
  await workout.removeSet(made[0].id);
  const alive = workout.setsForSession(await local.all('session_sets'), 'w1');
  const { set: added } = await workout.addSet({ session: s, exercise: ex, weight: null, reps: null, isWarmup: false, ownerEmail: ME, existingSets: alive });
  assert.equal(added.set_index, 3);
  const idx = workout.setsForSession(await local.all('session_sets'), 'w1').map((x) => x.set_index);
  assert.equal(new Set(idx).size, idx.length, idx.join(','));
});
