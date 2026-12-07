/**
 * Signing out clears the phone. What hasn't uploaded yet (no signal at the
 * gym) used to go with it, without a word.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
navigator.onLine = false;
const { loadApp } = await import('./helpers/app.mjs');
const { Alpine } = await loadApp();
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');

const ME = 'me@example.com';
let signedOut = 0;
supabase.auth.signOut = async () => { signedOut++; };
let asked = [];
const answer = (yes) => { asked = []; globalThis.confirm = (msg) => { asked.push(msg); return yes; }; };
const logWeight = () => local.save('weight_log', { measured_at: '2026-12-07T08:00:00.000Z', weight_kg: 80 }, ME);

test('signing out with changes not uploaded asks first, and No keeps them', async () => {
  await local.wipe();
  const row = await logWeight();
  answer(false);
  await Alpine.store('auth').signOut();

  assert.deepEqual(asked, ['One change hasn’t uploaded yet. Signing out deletes it from this phone. Sign out anyway?']);
  assert.equal(signedOut, 0);
  assert.equal(await local.pendingCount(), 1);
  assert.ok(await local.get('weight_log', row.id));
});

test('the question counts the changes waiting', async () => {
  await local.wipe();
  await logWeight();
  await logWeight();
  answer(false);
  await Alpine.store('auth').signOut();
  assert.match(asked[0], /^2 changes haven’t uploaded yet\. Signing out deletes them/);
});

test('with nothing waiting it signs out without asking', async () => {
  await local.wipe();
  answer(false);
  await Alpine.store('auth').signOut();
  assert.deepEqual(asked, []);
  assert.equal(signedOut, 1);
});

test('Yes signs out and clears the phone', async () => {
  await local.wipe();
  const row = await logWeight();
  answer(true);
  await Alpine.store('auth').signOut();
  assert.equal(asked.length, 1);
  assert.equal(signedOut, 2);
  assert.equal(await local.pendingCount(), 0);
  assert.equal(await local.get('weight_log', row.id), undefined);
});
