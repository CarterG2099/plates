/**
 * The ‹ and › inside a set's weight and reps boxes: 5 lb or one rep a tap,
 * landing on round numbers, from what's typed or else the grey suggestion.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';
import { reset } from './helpers/fake-idb.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');

const ME = 'me@example.com';
const read = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function workoutWithSet(fields) {
  reset();
  navigator.onLine = false;
  Alpine.store('auth').session = { user: { email: ME } };
  const session = await local.save('sessions', { name: 'Push', started_at: '2026-12-28T10:00:00.000Z', ended_at: null }, ME);
  const set = await local.save('session_sets', {
    session_id: session.id, exercise_id: null, exercise_name: 'Bench Press',
    set_index: 0, completed_at: null, is_warmup: false, ...fields,
  }, ME);
  await Alpine.store('data').refreshTraining();
  const train = Alpine.reactive(components.trainPage());
  train.placeholderFor = () => ({ weight_lb: 135, reps: 6 });   // what last time suggests
  return { train, set: train.sets.find((s) => s.id === set.id) };
}

test('weight steps 5 lb and reps one, and the set is saved', async () => {
  const { train, set } = await workoutWithSet({ weight_lb: 135, reps: 8 });
  train.stepSet({}, set, 0, 'weight_lb', 1);
  assert.equal(train.currentSet(set).weight_lb, 140);
  train.stepSet({}, set, 0, 'weight_lb', -1);
  train.stepSet({}, set, 0, 'weight_lb', -1);
  assert.equal(train.currentSet(set).weight_lb, 130);
  train.stepSet({}, set, 0, 'reps', 1);
  assert.equal(train.currentSet(set).reps, 9);
  train.stepSet({}, set, 0, 'reps', -1);
  train.stepSet({}, set, 0, 'reps', -1);
  assert.equal(train.currentSet(set).reps, 7);
  await settle();
  const stored = await local.get('session_sets', set.id);
  assert.deepEqual([stored.weight_lb, stored.reps], [130, 7], 'written, not just painted');
});

test('an odd weight rounds to the next 5 in that direction first', async () => {
  const { train, set } = await workoutWithSet({ weight_lb: 137.5, reps: 8 });
  train.stepSet({}, set, 0, 'weight_lb', 1);
  assert.equal(train.currentSet(set).weight_lb, 140);
  train.edit(set, 'weight_lb', '137.5');
  train.stepSet({}, set, 0, 'weight_lb', -1);
  assert.equal(train.currentSet(set).weight_lb, 135);
});

test('an empty box steps from the grey suggestion, and with none from zero', async () => {
  const { train, set } = await workoutWithSet({ weight_lb: null, reps: null });
  train.stepSet({}, set, 0, 'weight_lb', 1);
  assert.equal(train.currentSet(set).weight_lb, 140, '135 suggested, so one tap is 140');
  train.stepSet({}, set, 0, 'reps', -1);
  assert.equal(train.currentSet(set).reps, 5, '6 suggested, so one tap down is 5');

  train.placeholderFor = () => null;
  train.edit(set, 'weight_lb', '');
  train.stepSet({}, set, 0, 'weight_lb', 1);
  assert.equal(train.currentSet(set).weight_lb, 5);
  train.edit(set, 'reps', '');
  train.stepSet({}, set, 0, 'reps', -1);
  assert.equal(train.currentSet(set).reps, 0, 'never below zero');
});

test('the boxes carry their ‹ and ›, hidden on a finished set, and cardio has none', async () => {
  const html = await read('../docs/index.html');
  for (const [field, less, more] of [['weight_lb', '5 lb less', '5 lb more'], ['reps', 'One rep less', 'One rep more']]) {
    assert.match(html, new RegExp(`<span class="cell-step">\\s*<button type="button" class="step-dn" @click="stepSet\\(group, set, i, '${field}', -1\\)" aria-label="${less}"><svg[\\s\\S]*?</svg></button>\\s*<input class="cell num"[^>]*?@change="edit\\(set, '${field}', \\$event\\.target\\.value\\)"[^>]*>\\s*<button type="button" class="step-up" @click="stepSet\\(group, set, i, '${field}', 1\\)" aria-label="${more}"><svg`), field);
  }
  assert.equal(html.match(/class="cell-step"/g).length, 2, 'weight and reps only: not distance or minutes');
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.setrow\.done \.cell-step button \{ visibility: hidden; \}/);
  assert.match(css, /\.cell-step \.step-dn \{ left: 1px; \}/);
  assert.match(css, /\.cell-step \.step-up \{ right: 1px; \}/);
});

test('last time sits under the set number, so the boxes get the room; cardio keeps its own Prev column', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<span>#<\/span><span class="sethead-prev">Prev<\/span>/);
  assert.match(html, /<span class="set-lead">\s*<span class="idx"[^>]*><\/span>\s*<span class="prev-cell"[\s\S]*?previousLabel\(group, i\)"><\/span>\s*<\/span>/);
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.sethead,\n\.setrow \{[^}]*grid-template-columns: 40px minmax\(44px, 1fr\) minmax\(36px, 1fr\) 36px 36px;/,
    'five tracks: number and last time, weight, reps, plates, tick');
  assert.match(css, /\.card:not\(\.is-cardio\):not\(:has\(\.setrow \.loadout b\)\) \.setrow \{\s*grid-template-columns: 40px minmax\(44px, 1fr\) minmax\(36px, 1fr\) 0 36px;/);
  assert.match(css, /\.sethead-prev \{ display: none; \}/);
  assert.match(css, /\.set-lead \{ display: flex; flex-direction: column;/);
  assert.match(css, /\.card\.is-cardio \.sethead-prev \{ display: block; \}/);
  assert.match(css, /\.card\.is-cardio \.set-lead \{ display: contents; \}/, 'cardio lays number and Prev side by side, as before');
  assert.match(css, /\.card\.is-cardio \.setrow \{[^}]*grid-template-columns: 22px minmax\(0, 2\.4fr\)/);
});
