/**
 * Opening the installed app with no signal. Real supabase-js calls every new
 * auth listener at once with the session it already has (INITIAL_SESSION), and
 * again on each token refresh; the stub in helpers/browser.mjs never does, so
 * this file stands in a client that behaves like auth-js.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
const ME = 'me@example.com';
const session = { user: { email: ME }, access_token: 'x' };
const offline = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
const failing = () => {
  const q = new Proxy({}, { get: (_, k) => (k === 'then' ? (res) => Promise.resolve(offline).then(res) : () => q) });
  return q;
};
let listener = null;
const base = window.supabase.createClient();
window.supabase.createClient = () => ({
  ...base,
  auth: {
    getSession: async () => ({ data: { session } }),
    onAuthStateChange(cb) {
      listener = cb;
      setTimeout(() => cb('INITIAL_SESSION', session), 0);
      return { data: { subscription: { unsubscribe() {} } } };
    },
  },
  from: failing,
  schema: () => ({ from: failing, rpc: async () => offline }),
});
navigator.onLine = false;
localStorage.setItem('plates:membership', JSON.stringify({ email: ME, members: [{ email: ME, display_name: 'Me' }], isAdmin: false }));

const { loadApp } = await import('./helpers/app.mjs');
const { Alpine } = await loadApp();
const sync = await import('../docs/js/sync.js');
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('an offline cold start stays in the app when the session is announced, and at a token refresh', async () => {
  const auth = Alpine.store('auth');
  for (let i = 0; i < 50 && !auth.ready; i++) await settle(5);
  assert.equal(auth.isMember, true, 'painted from the cache');
  await settle();                                   // INITIAL_SESSION arrives
  assert.equal(auth.isMember, true, 'still in the app, not "isn\'t on the list"');
  assert.equal(auth.error, '');

  const refreshed = { ...session, access_token: 'y' };
  listener('TOKEN_REFRESHED', refreshed);
  await settle();
  assert.equal(auth.isMember, true);
  assert.equal(auth.session.access_token, 'y', 'the new token is kept');
});

test('signing out, or someone else signing in, is still acted on', async () => {
  const auth = Alpine.store('auth');
  listener('SIGNED_IN', { user: { email: 'someone@else.com' } });
  await settle();
  assert.equal(auth.isMember, false, 'another account is checked, and offline is not trusted');
  listener('SIGNED_OUT', null);
  await settle();
  assert.equal(auth.session, null);
  sync.stop();
});
