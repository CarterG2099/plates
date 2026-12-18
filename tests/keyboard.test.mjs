/**
 * keyboard.js: whether the on-screen keyboard is up, on an iPhone that lays it
 * over the page and an Android phone that shrinks the page above it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { keyboardWatch, focusSettler } from '../docs/js/keyboard.js';

const phone = { covered: 0, width: 412, touch: true };

test('iPhone: the part of the page the keyboard covers', () => {
  const up = keyboardWatch();
  assert.equal(up({ ...phone, height: 844, covered: 336, typing: true }), true);
  assert.equal(up({ ...phone, height: 844, covered: 0, typing: true }), false, 'closed, the field still focused');
  assert.equal(up({ ...phone, height: 844, covered: 60, typing: true }), false, 'the toolbar, not a keyboard');
});

test('Android: the page shrinks while typing, and is back to full height once the keyboard closes', () => {
  const up = keyboardWatch();
  assert.equal(up({ ...phone, height: 915, typing: false }), false);
  assert.equal(up({ ...phone, height: 915, typing: true }), false, 'focused before the keyboard arrives');
  assert.equal(up({ ...phone, height: 560, typing: true }), true);
  assert.equal(up({ ...phone, height: 915, typing: true }), false, 'closed with back, the field still focused');
  assert.equal(up({ ...phone, height: 560, typing: false }), false, 'short with nothing focused is not a keyboard');
});

test('turning the phone is measured against the new width\'s own full height', () => {
  const up = keyboardWatch();
  up({ ...phone, height: 915, typing: false });
  assert.equal(up({ ...phone, width: 915, height: 380, typing: true }), false, 'landscape at full height');
  assert.equal(up({ ...phone, width: 915, height: 180, typing: true }), true);
});

test('a mouse and keyboard never count, however short the window', () => {
  const up = keyboardWatch();
  up({ ...phone, touch: false, height: 900, typing: true });
  assert.equal(up({ ...phone, touch: false, height: 500, typing: true }), false);
});

test('leaving a field mid-tap leaves the screen as it is until the tap is done', () => {
  const calls = [];
  const timers = [];
  const settle = focusSettler(() => calls.push('measure'), (fn, ms) => timers.push([fn, ms]));

  settle({ type: 'focusout' });
  assert.deepEqual(calls, [], 'nothing moves while the finger is down');
  assert.deepEqual(timers.map(([, ms]) => ms), [300, 700], 'measured once the keyboard has gone');
  timers.forEach(([fn]) => fn());
  assert.deepEqual(calls, ['measure', 'measure']);

  calls.length = 0; timers.length = 0;
  settle({ type: 'focusin' });
  assert.deepEqual(calls, ['measure'], 'a field taking focus is measured straight away');
  assert.deepEqual(timers.map(([, ms]) => ms), [300, 700]);
});

test('the app re-measures through focusSettler on focus in and out', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const track = app.slice(app.indexOf('function trackKeyboardInset()'), app.indexOf('function', app.indexOf('function trackKeyboardInset()') + 10));
  assert.match(track, /const settle = focusSettler\(apply\);/);
  assert.match(track, /addEventListener\('focusin', settle\);/);
  assert.match(track, /addEventListener\('focusout', settle\);/);
});
