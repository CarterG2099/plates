/**
 * The checkmark on a set, driven through the real Train screen code in app.js.
 *
 * The tick paints from memory and is written to IndexedDB behind it. A full
 * refresh — which a sync runs whenever the pull brought anything, so whenever
 * the other person logs something — re-reads every store, and a read that began
 * before the tick's write landed carries the row without it. Assigning that
 * over memory took the tick back off the screen until the next refresh, which
 * is what tapping the check and watching it go grey again was.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';
import { reset } from './helpers/fake-idb.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');
const sync = await import('../docs/js/sync.js');

const ME = 'me@example.com';
const STARTED = '2026-10-15T10:00:00.000Z';

async function workoutWithOneSet() {
  reset();
  navigator.onLine = false;   // the sync nudge after each write stays out of it
  Alpine.store('auth').session = { user: { email: ME } };

  const session = await local.save('sessions', { name: 'Push', started_at: STARTED, ended_at: null }, ME);
  const set = await local.save('session_sets', {
    session_id: session.id, exercise_id: null, exercise_name: 'Bench Press',
    set_index: 0, weight_lb: 135, reps: 8, completed_at: null, is_warmup: false,
  }, ME);

  await Alpine.store('data').refreshTraining();
  const train = Alpine.reactive(components.trainPage());
  return { train, set: train.sets.find((s) => s.id === set.id) };
}

/** Until every queued write has landed, so storage is what memory says. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a tick shows straight away', async () => {
  const { train, set } = await workoutWithOneSet();
  train.toggleDone(set);
  assert.ok(train.currentSet(set).completed_at);
});

test('a refresh already reading when the tick lands does not take the tick back off', async () => {
  const { train, set } = await workoutWithOneSet();

  const refreshing = Alpine.store('data').refreshTraining();   // a sync brought something in
  train.toggleDone(set);
  await refreshing;

  assert.ok(train.currentSet(set).completed_at, 'the set went back to unticked');
  await settle();
  assert.ok((await local.get('session_sets', set.id)).completed_at, 'and storage has it too');
});

test('an untick is not undone by a refresh in flight either', async () => {
  const { train, set } = await workoutWithOneSet();
  train.toggleDone(set);
  await settle();
  await Alpine.store('data').refreshTraining();

  const refreshing = Alpine.store('data').refreshTraining();
  train.toggleDone(train.currentSet(set));
  await refreshing;

  assert.equal(train.currentSet(set).completed_at, null);
});

test('a refresh that starts after the tick shows what was stored', async () => {
  const { train, set } = await workoutWithOneSet();
  train.toggleDone(set);
  await settle();
  await Alpine.store('data').refreshTraining();
  assert.ok(train.currentSet(set).completed_at);
});

test('a tap on a row holding an older copy of the set goes by what the screen shows', async () => {
  const { train, set } = await workoutWithOneSet();
  const rendered = set;   // the row's copy, from before the tick
  train.toggleDone(set);

  // The row is green, so a second tap means untick — not tick it again.
  train.toggleDone(rendered);
  assert.equal(train.currentSet(set).completed_at, null);
});

test('an open workout makes sync check every 15 seconds, and finishing it slows it back down', async () => {
  await workoutWithOneSet();
  const delays = [];
  const set = globalThis.setInterval;
  globalThis.setInterval = (_, ms) => { delays.push(ms); return delays.length; };
  try {
    sync.start();
    // Every open one, including those the tests above left behind.
    for (const open of (await local.all('sessions')).filter((x) => !x.ended_at)) {
      await local.save('sessions', { ...open, ended_at: new Date().toISOString() }, ME);
    }
    await Alpine.store('data').refreshTraining();
    sync.stop();
  } finally {
    globalThis.setInterval = set;
  }
  assert.deepEqual(delays, [15_000, 60_000]);
});

// ---- the rest clock pinned to the top ------------------------------------------------

/** Stands in for the browser's IntersectionObserver: `seen(false)` is the timer bar scrolling away. */
function watching() {
  const made = [];
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; this.watched = []; this.stopped = false; made.push(this); }
    observe(el) { this.watched.push(el); }
    disconnect() { this.stopped = true; }
  };
  return { made, seen: (visible) => made.at(-1).callback([{ isIntersecting: visible }]) };
}

test('the slim rest bar shows only while resting with the timer bar scrolled away', async () => {
  const { train } = await workoutWithOneSet();
  const io = watching();
  const bar = { id: 'timer' };
  train.watchTimer(bar);
  assert.deepEqual(io.made[0].watched, [bar], 'the timer bar is what is watched');
  assert.equal(train.restPinned, false);

  io.seen(false);
  assert.equal(train.restPinned, false, 'scrolled away, but no rest running');
  train.addRest(90);
  assert.equal(train.restPinned, true, 'resting, timer bar out of view');
  assert.equal(train.restClock, '1:30');
  train.addRest(-30);
  assert.equal(train.restClock, '1:00', 'its buttons are the timer bar\'s own');

  io.seen(true);
  assert.equal(train.restPinned, false, 'back in view, the timer bar is enough');
  io.seen(false);
  train.endRest();
  assert.equal(train.restPinned, false, 'the rest is over');
  clearInterval(train.ticker);
});

test('showing the workout again watches its new timer bar, and closing Train stops watching', async () => {
  const { train } = await workoutWithOneSet();
  const io = watching();
  train.watchTimer({});
  io.seen(false);
  train.watchTimer({});
  assert.equal(io.made[0].stopped, true, 'the old bar is no longer watched');
  assert.equal(train.timerOff, false, 'a new bar starts in view');
  train.destroy();
  assert.equal(io.made[1].stopped, true);
});

test('the slim rest bar pins with the progress bar and floats over the cards', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../docs/css/components.css', import.meta.url), 'utf8');
  assert.match(html, /<div class="timer" x-init="watchTimer\(\$el\)">/);
  const start = html.indexOf('<div class="session-pin">');
  const pin = html.slice(start, html.indexOf('<div class="cardstack"', start));
  assert.match(pin, /class="session-progress"/);
  assert.match(pin, /<div class="rest-pin" x-show="restPinned" x-cloak[\s>][\s\S]*?x-text="restClock"/);
  assert.match(pin, /@click="addRest\(-30\)"[\s\S]*?@click="addRest\(30\)"[\s\S]*?@click="endRest\(\)"/);
  // Same sides as the timer bar: buttons on the left, the clock on the right.
  const timer = html.slice(html.indexOf('<div class="timer"'), start);
  assert.ok(timer.indexOf('endRest()') < timer.indexOf('restClock'), 'the timer bar has its buttons first');
  assert.ok(pin.indexOf('endRest()') < pin.indexOf('restClock'), 'and so does the slim bar');
  // It animates in and out, with classes that exist.
  assert.match(pin, /x-transition:enter="rest-pin-in" x-transition:enter-start="rest-pin-away"/);
  assert.match(pin, /x-transition:leave="rest-pin-out" x-transition:leave-end="rest-pin-away"/);
  assert.match(css, /\.rest-pin-in \{[^}]*transition:/);
  assert.match(css, /\.rest-pin-out \{[^}]*transition:/);
  assert.match(css, /\.rest-pin-away \{[^}]*opacity: 0;[^}]*transform:/);
  assert.doesNotMatch(pin, /elapsed/, 'no workout duration in it');
  assert.match(css, /\.session-pin \{\s*position: sticky;/);
  assert.match(css, /\.rest-pin \{\s*position: absolute;/, 'over the cards, not a row that pushes them down');
});
