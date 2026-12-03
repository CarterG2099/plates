/**
 * Opening the app on a weak signal: docs/sw.js run against a stand-in network
 * and cache. A page that doesn't arrive in a few seconds opens from the cache,
 * and that page's code then comes from the cache too, so a saved page never
 * runs a newer build's modules. A page that arrives in time is fresh, as is its
 * code.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const swSource = await readFile(fileURLToPath(new URL('../docs/sw.js', import.meta.url)), 'utf8');
const ORIGIN = 'https://plates.cartergividen.com';

/**
 * A fresh service worker. `network(url)` answers each fetch: a Response-like
 * object, 'hang' (never answers), or 'offline' (fails at once). The cache holds
 * `saved`. Timers fire when `tick()` is called, so the wait is not real time.
 */
function worker({ network, saved = {} }) {
  const listeners = {};
  const timers = [];
  const store = new Map(Object.entries(saved));
  const fetched = [];
  const cache = {
    match: async (req) => store.get(typeof req === 'string' ? req : new URL(req.url).pathname),
    put: async (req, res) => { store.set(new URL(req.url).pathname, res); },
  };
  vm.runInNewContext(swSource, {
    self: { location: { origin: ORIGIN }, addEventListener: (n, fn) => { listeners[n] = fn; }, clients: {} },
    URL, console, Response: { error: () => 'error' },
    caches: { open: async () => cache },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    fetch: (url) => {
      fetched.push(new URL(url).pathname);
      const answer = network(new URL(url).pathname);
      if (answer === 'hang') return new Promise(() => {});
      if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(answer);
    },
  });
  const request = (path, extra = {}) => {
    let response;
    listeners.fetch({
      request: { method: 'GET', url: ORIGIN + path, ...extra.request },
      clientId: extra.clientId ?? '',
      resultingClientId: extra.resultingClientId ?? '',
      respondWith: (p) => { response = p; },
    });
    return response;
  };
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    fetched,
    timers,
    store,
    open: (path, id) => request(path, { request: { mode: 'navigate' }, resultingClientId: id }),
    load: (path, id) => request(path, { clientId: id }),
    async tick() { await settle(); timers.splice(0).forEach((t) => t.fn()); await settle(); },
  };
}

const fresh = (name) => ({ ok: true, clone() { return this; }, name });
const SAVED = { '/index.html': 'saved page', '/js/app.js': 'saved app.js' };

test('a page that is slow to arrive opens from the cache after three seconds', async () => {
  const sw = worker({ network: () => 'hang', saved: SAVED });
  const page = sw.open('/index.html', 'tab1');
  await sw.tick();
  assert.equal(sw.timers.length, 0);
  assert.equal(await page, 'saved page');
});

test('the wait is three seconds', async () => {
  const sw = worker({ network: () => 'hang', saved: SAVED });
  sw.open('/index.html', 'tab1');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sw.timers.map((t) => t.ms), [3000]);
});

test('a page that opened from the cache takes its code from the cache, without asking the network', async () => {
  const sw = worker({ network: () => 'hang', saved: SAVED });
  const page = sw.open('/index.html', 'tab1');
  await sw.tick();
  await page;
  const before = sw.fetched.length;
  assert.equal(await sw.load('/js/app.js', 'tab1'), 'saved app.js');
  assert.equal(sw.fetched.length, before, 'no fetch for it');
});

test('a page that arrives in time is fresh, and so is its code', async () => {
  const sw = worker({ network: (p) => fresh(p), saved: SAVED });
  const page = sw.open('/index.html', 'tab2');
  assert.equal((await page).name, '/index.html');
  assert.equal((await sw.load('/js/app.js', 'tab2')).name, '/js/app.js');
  assert.equal(sw.store.get('/index.html').name, '/index.html', 'and is saved for next time');
});

test('a page that arrives after the wait still refreshes the cache for next time', async () => {
  let arrive;
  const sw = worker({
    network: (p) => (p === '/index.html' ? { then: (ok) => { arrive = ok; } } : 'hang'),
    saved: SAVED,
  });
  const page = sw.open('/index.html', 'tab3');
  await sw.tick();
  assert.equal(await page, 'saved page');
  arrive(fresh('new page'));
  await new Promise((r) => setImmediate(r));
  assert.equal(sw.store.get('/index.html').name, 'new page');
});

test('offline opens from the cache at once, with no wait', async () => {
  const sw = worker({ network: () => 'offline', saved: SAVED });
  const page = sw.open('/index.html', 'tab4');
  assert.equal(await page, 'saved page');
});

test('a first visit with nothing saved waits for the network however long it takes', async () => {
  let arrive;
  const sw = worker({ network: (p) => (p === '/index.html' ? { then: (ok) => { arrive = ok; } } : 'hang') });
  const page = sw.open('/index.html', 'tab5');
  await sw.tick();
  arrive(fresh('first'));
  assert.equal((await page).name, 'first', 'arriving after the wait, it is still used');
});

test('a page that is not saved falls back to the saved app page', async () => {
  const sw = worker({ network: () => 'offline', saved: SAVED });
  assert.equal(await sw.open('/somewhere', 'tab6'), 'saved page');
});
