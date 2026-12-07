/**
 * Setting targets for the first time with "Update current targets". There was
 * no goal row to keep the start date of, so the new one had none, never counted
 * as current, and a second save made another row.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');
const food = await import('../docs/js/food.js');
const ME = 'me@example.com';
navigator.onLine = false;
const live = async () => (await local.all('goals')).filter((g) => !g.deleted_at);

test('first targets show at once, and saving again edits them rather than adding a goal', async () => {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  await Alpine.store('data').refreshCore();
  const s = Alpine.reactive(components.statsPage());
  assert.equal(s.goal, null);

  s.editGoal();
  s.draft.calorie_target = '2000';
  await s.saveGoal();
  await Alpine.store('data').refreshCore();
  assert.equal(s.goal?.calorie_target, 2000, 'the target just saved is the current goal');
  assert.equal(s.goal.starts_on, food.toDateOnly(new Date()));

  s.editGoal();
  s.draft.calorie_target = '1900';
  await s.saveGoal();
  await Alpine.store('data').refreshCore();
  assert.equal((await live()).length, 1);
  assert.equal(s.goal.calorie_target, 1900);
});

test('editing a goal keeps the day it started', async () => {
  await local.wipe();
  const g = await local.save('goals', { starts_on: '2026-01-05', ends_on: null, calorie_target: 2200 }, ME);
  const row = await food.updateGoal(g, { calorie_target: '2100' }, ME);
  assert.equal(row.starts_on, '2026-01-05');
});
