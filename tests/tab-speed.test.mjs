/**
 * Switching tabs stays quick.
 *
 * Stats used to work every figure out again each time the page read it, and a
 * single draw reads most of them many times over: about forty passes over the
 * food log and every set, most of a second on a phone. Each figure is now kept
 * until the data it comes from changes, whose figures they are, or the day.
 *
 * Train started a one-second ticker on every visit and never stopped it, so
 * they piled up the more you switched tabs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';
import { atTime } from './helpers/browser.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');
const food = await import('../docs/js/food.js');

const ME = 'me@example.com';
const HER = 'her@example.com';
navigator.onLine = false;

const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

async function statsPage() {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('auth').members = [{ email: ME, sharing: true }, { email: HER, sharing: true, display_name: 'Her' }];
  Alpine.store('ui').viewAs = null;
  await local.save('goals', { phase: 'cut', calorie_target: 2000, protein_target_g: 150, starts_on: '2026-01-01' }, ME);
  for (let d = 0; d < 5; d++) {
    await local.save('food_log', { logged_at: hoursAgo(24 * d + 1), description: 'Oats', quantity: 1, unit: 'serving', calories: 500, protein_g: 30 }, ME);
    await local.save('weight_log', { measured_at: hoursAgo(24 * d + 2), weight_lb: 180 - d }, ME);
    await local.save('day_marks', { day: food.toDateOnly(new Date(hoursAgo(24 * d + 1))), complete: true }, ME);
  }
  for (let w = 0; w < 3; w++) {
    const s = await local.save('sessions', { name: 'Push', started_at: hoursAgo(24 * 7 * w + 3), ended_at: hoursAgo(24 * 7 * w + 2) }, ME);
    for (let i = 0; i < 3; i++) {
      await local.save('session_sets', { session_id: s.id, exercise_id: null, exercise_name: 'Bench Press', set_index: i,
        weight_lb: 185 + w * 5, reps: 5, is_warmup: false, completed_at: hoursAgo(24 * 7 * w + 2) }, ME);
    }
  }
  await Alpine.store('data').refresh();
  return asAlpineReadsIt(Alpine.reactive(components.statsPage()));
}

/**
 * The page as the screen reads it: through a new wrapper on every read, the
 * way Alpine evaluates each expression. A cache keyed on the wrapper passed a
 * test reading one fixed object and never hit once in the real app.
 */
function asAlpineReadsIt(page) {
  return new Proxy({}, {
    get: (_, key) => Alpine.mergeProxies([page])[key],
    set: (_, key, value) => { Alpine.mergeProxies([page])[key] = value; return true; },
  });
}

const FOOD = ['days', 'weight', 'weightYear', 'weightSummary', 'completeDays', 'calorieSummary', 'protein',
  'caloriePlot', 'adherence', 'goalAverages'];
const TRAINING = ['weeks', 'volumePlot', 'volumeStats', 'sessions', 'consistency', 'lifts', 'muscleSets', 'prs', 'standings'];

test('each Stats figure is worked out once, not on every read', async () => {
  const page = await statsPage();
  for (const name of [...FOOD, ...TRAINING]) {
    const first = page[name];
    assert.ok(first && typeof first === 'object', `${name} has something to show`);
    assert.equal(Alpine.raw(page[name]), Alpine.raw(first), `${name} read twice is the same figure`);
  }
  assert.equal(page.lifts[0].name, 'Bench Press');
  assert.equal(page.days.filter((d) => d.logged).length, 5);
});

test('a food change redoes the food figures and leaves the training ones', async () => {
  const page = await statsPage();
  const before = Object.fromEntries([...FOOD, ...TRAINING].map((n) => [n, Alpine.raw(page[n])]));
  await local.save('food_log', { logged_at: hoursAgo(0.5), description: 'Eggs', quantity: 1, unit: 'serving', calories: 300, protein_g: 20 }, ME);
  await Alpine.store('data').refreshCore();

  assert.notEqual(Alpine.raw(page.days), before.days);
  assert.equal(page.days.at(-1).kcal, 800, 'and the new food is in it');
  for (const n of ['calorieSummary', 'caloriePlot', 'adherence']) assert.notEqual(Alpine.raw(page[n]), before[n], n);
  assert.equal(Alpine.raw(page.lifts), before.lifts, 'training untouched');
});

test('a set changed in place still redoes the training figures', async () => {
  const page = await statsPage();
  const before = Alpine.raw(page.lifts);
  const set = (await local.all('session_sets')).find((s) => s.weight_lb === 195);
  Alpine.store('data').patchSet({ ...set, weight_lb: 225 });
  assert.notEqual(Alpine.raw(page.lifts), before);
  assert.ok(page.lifts[0].best > 250, `best is now from 225 × 5, got ${page.lifts[0].best}`);
});

test('looking at the other person shows their figures, not yours kept', async () => {
  const page = await statsPage();
  assert.equal(page.weight.length, 5);
  Alpine.store('ui').viewAs = HER;
  try {
    assert.equal(page.weight.length, 0);
    assert.deepEqual(page.lifts, []);
  } finally { Alpine.store('ui').viewAs = null; }
  assert.equal(page.weight.length, 5);
});

test('the figures move on with the day', async () => {
  const page = await statsPage();
  const today = Alpine.raw(page.days);
  await atTime(new Date(Date.now() + 86_400_000), () => {
    assert.notEqual(Alpine.raw(page.days), today);
  });
});

// ---- Train's ticker ----------------------------------------------------------------

function trackTimers() {
  const live = new Set();
  const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, setTimeout: globalThis.setTimeout };
  const later = [];
  let next = 1;
  globalThis.setInterval = () => { const id = next++; live.add(id); return id; };
  globalThis.clearInterval = (id) => { live.delete(id); };
  globalThis.setTimeout = (fn, ms) => { later.push({ fn, ms }); return next++; };
  return { live, later, restore: () => Object.assign(globalThis, real) };
}

function openTrain() {
  const page = Alpine.reactive(components.trainPage());
  page.$nextTick = () => {};
  page.init();
  return page;
}

test('leaving Train stops its ticker, so visits don\'t pile them up', () => {
  const timers = trackTimers();
  try {
    for (let i = 0; i < 5; i++) openTrain().destroy();
    assert.equal(timers.live.size, 0, `${timers.live.size} tickers still running after five visits`);
    const open = openTrain();
    assert.equal(timers.live.size, 1, 'one while Train is open');
    open.destroy();
  } finally { timers.restore(); }
});

test('a rest still running buzzes when it\'s up, even after leaving Train', () => {
  const timers = trackTimers();
  const buzzed = [];
  navigator.vibrate = (p) => buzzed.push(p);
  try {
    const page = openTrain();
    page.restEndsAt = Date.now() + 45_000;
    page.destroy();
    assert.equal(timers.later.length, 1);
    assert.ok(Math.abs(timers.later[0].ms - 45_000) < 1000);
    timers.later[0].fn();
    assert.deepEqual(buzzed, [[120, 60, 120]]);

    timers.later.length = 0;
    openTrain().destroy();
    assert.equal(timers.later.length, 0, 'no rest, no buzz');
  } finally { timers.restore(); delete navigator.vibrate; }
});
