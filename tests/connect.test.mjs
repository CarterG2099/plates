/**
 * The page Claude sends you to when Plates is added as a connector
 * (docs/connect.html, docs/js/connect.js): sign in, then Allow or Deny.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const { load, decide } = await import('../docs/js/connect.js');
const html = await readFile(fileURLToPath(new URL('../docs/connect.html', import.meta.url)), 'utf8');

const PAGE = 'https://plates.cartergividen.com/connect.html';

function storage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

function client({ session = { user: { email: 'me@x' } }, details = { authorization_id: 'abc', client: { name: 'Claude' } }, detailsError = null } = {}) {
  const calls = [];
  const answer = (action) => async (id, opts) => {
    calls.push([action, id, opts]);
    return { data: { redirect_url: `https://claude.ai/callback?${action}=${id}` }, error: null };
  };
  return {
    calls,
    auth: {
      getSession: async () => ({ data: { session } }),
      oauth: {
        getAuthorizationDetails: async (id) => { calls.push(['details', id]); return { data: detailsError ? null : details, error: detailsError }; },
        approveAuthorization: answer('approve'),
        denyAuthorization: answer('deny'),
      },
    },
  };
}

const member = async () => ({ isMember: true });
const stranger = async () => ({ isMember: false });

test('a member is asked, by name of the app asking', async () => {
  const c = client();
  const s = await load({ client: c, href: `${PAGE}?authorization_id=abc`, storage: storage(), membership: member });
  assert.deepEqual(s, { stage: 'ask', id: 'abc', app: 'Claude', email: 'me@x' });
});

test('Allow and Deny answer Supabase and go back to Claude, and the page does the going', async () => {
  for (const allow of [true, false]) {
    const c = client();
    const st = storage();
    st.setItem('plates-connect-authorization', 'abc');
    const s = await decide({ client: c, storage: st, id: 'abc', allow });
    const action = allow ? 'approve' : 'deny';
    assert.deepEqual(c.calls, [[action, 'abc', { skipBrowserRedirect: true }]], 'supabase-js would otherwise navigate on its own');
    assert.deepEqual(s, { stage: 'leaving', to: `https://claude.ai/callback?${action}=abc` });
    assert.equal(st.m.size, 0, 'the request is forgotten once answered');
  }
});

test('not signed in: sign in first, and the request survives the trip through Google', async () => {
  const st = storage();
  const out = await load({ client: client({ session: null }), href: `${PAGE}?authorization_id=abc`, storage: st, membership: member });
  assert.equal(out.stage, 'signin');
  // Google returns to the page without the id.
  const back = await load({ client: client(), href: PAGE, storage: st, membership: member });
  assert.equal(back.stage, 'ask');
  assert.equal(back.id, 'abc');
});

test('signed in but not a member: refused, and Claude is told no', async () => {
  const c = client();
  const st = storage();
  const s = await load({ client: c, href: `${PAGE}?authorization_id=abc`, storage: st, membership: stranger });
  assert.deepEqual(s, { stage: 'refused', email: 'me@x' });
  assert.deepEqual(c.calls, [['deny', 'abc', { skipBrowserRedirect: true }]], 'never shown the details, never approved');
  assert.equal(st.m.size, 0);
});

test('nothing to answer, an expired request, and one already allowed before', async () => {
  assert.equal((await load({ client: client(), href: PAGE, storage: storage(), membership: member })).stage, 'missing');
  const gone = await load({ client: client({ detailsError: { message: 'not found' } }), href: `${PAGE}?authorization_id=old`, storage: storage(), membership: member });
  assert.equal(gone.stage, 'expired');
  const before = await load({ client: client({ details: { redirect_url: 'https://claude.ai/callback?code=1' } }), href: `${PAGE}?authorization_id=abc`, storage: storage(), membership: member });
  assert.deepEqual(before, { stage: 'leaving', to: 'https://claude.ai/callback?code=1' });
});

test('the page has a part for every stage, and loads supabase-js pinned', () => {
  for (const stage of ['loading', 'ask', 'signin', 'refused', 'expired', 'missing', 'leaving']) {
    assert.match(html, new RegExp(`data-stage="${stage}"`), stage);
  }
  assert.match(html, /supabase-js@2\.107\.0\/dist\/umd\/supabase\.js" integrity="sha384-/);
  assert.doesNotMatch(html, /supabase\.js"[^>]*\bdefer\b/, 'loaded before the module that needs it');
});
