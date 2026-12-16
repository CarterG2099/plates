/**
 * Today opens on today. The day on screen was set once, when the app loaded,
 * so a phone that kept the app in the background overnight came back on
 * yesterday and the morning's food was logged there.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadApp } from './helpers/app.mjs';

const { Alpine } = await loadApp();
const food = await import('../docs/js/food.js');

const ui = Alpine.store('ui');
const TODAY = () => food.toDateOnly(new Date());
const YESTERDAY = () => food.toDateOnly(food.addDays(new Date(), -1));
const MIN = 60 * 1000;

test('back after a while away, the app is on today again', () => {
  ui.viewDate = YESTERDAY();
  ui.onVisibility('hidden', 0);
  ui.onVisibility('visible', 8 * 60 * MIN);
  assert.equal(ui.viewDate, TODAY());
});

test('back after exactly five minutes counts as a while', () => {
  ui.viewDate = YESTERDAY();
  ui.onVisibility('hidden', 0);
  ui.onVisibility('visible', 5 * MIN);
  assert.equal(ui.viewDate, TODAY());
});

test('a quick look at another app keeps the day picked', () => {
  ui.viewDate = YESTERDAY();
  ui.onVisibility('hidden', 0);
  ui.onVisibility('visible', 5 * MIN - 1);
  assert.equal(ui.viewDate, YESTERDAY());
});

test('each time away is measured on its own', () => {
  ui.viewDate = YESTERDAY();
  ui.onVisibility('hidden', 0);
  ui.onVisibility('visible', MIN);
  ui.onVisibility('hidden', 60 * MIN);
  ui.onVisibility('visible', 61 * MIN);
  assert.equal(ui.viewDate, YESTERDAY());
});

test('becoming visible without having been hidden changes nothing', () => {
  ui.hiddenAt = null;
  ui.viewDate = YESTERDAY();
  ui.onVisibility('visible', Date.now());
  assert.equal(ui.viewDate, YESTERDAY());
});

test('tapping Today in the tab bar opens it on today', () => {
  ui.view = 'plan';
  ui.viewDate = YESTERDAY();
  ui.go('today');
  assert.equal(ui.view, 'today');
  assert.equal(ui.viewDate, TODAY());
});

test('opening another tab leaves the day alone', () => {
  ui.viewDate = YESTERDAY();
  ui.go('plan');
  assert.equal(ui.view, 'plan');
  assert.equal(ui.viewDate, YESTERDAY());
});

test('the app listens for coming back to it', () => {
  const src = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  assert.match(src, /addEventListener\('visibilitychange', \(\) => this\.onVisibility\(document\.visibilityState\)\)/);
  const html = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
  assert.match(html, /@click="\$store\.ui\.go\('today'\)"/);
});
