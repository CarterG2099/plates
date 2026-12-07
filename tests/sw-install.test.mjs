/**
 * Installing a new version: every file of the app comes from the server, not
 * the browser's own cache, which keeps a file up to ten minutes and would fill
 * the new version with some of the old one's code.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const swSource = await readFile(fileURLToPath(new URL('../docs/sw.js', import.meta.url)), 'utf8');

test('the app shell is fetched past the browser cache when a version installs', async () => {
  const listeners = {};
  const added = [];
  // A worker resolves '/js/app.js' against its own address; Node's needs telling.
  const Req = class extends Request { constructor(url, init) { super(new URL(url, 'https://plates.cartergividen.com'), init); } };
  vm.runInNewContext(swSource, {
    self: { location: { origin: 'https://plates.cartergividen.com' }, addEventListener: (n, fn) => { listeners[n] = fn; }, skipWaiting: async () => {} },
    URL, Request: Req, console,
    caches: { open: async () => ({ addAll: async (reqs) => { added.push(...reqs); }, add: async () => {} }) },
  });
  let done;
  listeners.install({ waitUntil: (p) => { done = p; } });
  await done;
  assert.ok(added.length > 5, 'the shell was cached');
  const stale = added.filter((r) => typeof r === 'string' || r.cache !== 'reload').map((r) => r.url ?? r);
  assert.deepEqual(stale, []);
});

test('the barcode reader the scanner loads on an iPhone is saved at install, and opens offline', async () => {
  const scanner = await readFile(fileURLToPath(new URL('../docs/js/scanner.js', import.meta.url)), 'utf8');
  const zxing = scanner.match(/const ZXING_URL = '([^']+)'/)[1];

  const listeners = {};
  const store = new Map();
  const Req = class extends Request { constructor(url, init) { super(new URL(url, 'https://plates.cartergividen.com'), init); } };
  let online = true;
  vm.runInNewContext(swSource, {
    self: { location: { origin: 'https://plates.cartergividen.com' }, addEventListener: (n, fn) => { listeners[n] = fn; }, skipWaiting: async () => {} },
    URL, Request: Req, console, Response: { error: () => 'error' },
    caches: { open: async () => ({
      addAll: async () => {},
      add: async (req) => { store.set(req.url, 'saved'); },
      match: async (req) => store.get(req.url),
      put: async () => {},
    }) },
    fetch: async () => { if (!online) throw new TypeError('Failed to fetch'); return { ok: true, clone: () => ({}) }; },
  });
  let done;
  listeners.install({ waitUntil: (p) => { done = p; } });
  await done;
  assert.ok(store.has(zxing), 'saved at install');

  online = false;
  let response;
  listeners.fetch({ request: { method: 'GET', url: zxing, mode: 'no-cors' }, clientId: 'p', respondWith: (p) => { response = p; } });
  assert.equal(await response, 'saved');
});
