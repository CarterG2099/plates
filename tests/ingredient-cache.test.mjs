/**
 * The shared ingredient lookups (lookup-usda's cache.ts): a search answered
 * once is kept, for both this app and the recipes app, with its whole ranked
 * list, and answered from there next time.
 *
 * cache.ts is imported straight from supabase/functions with the store passed
 * in; the table and its locked-down access are checked in schema.sql.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { cachedIngredient, cacheKey, RANKING } = await import('../supabase/functions/lookup-usda/cache.ts');
const { createHash } = await import('node:crypto');

/**
 * The code that decides what an ingredient search returns, by the version it
 * was kept under. Change it and this fails until RANKING is bumped (and its
 * fingerprint added here), so answers kept from the old ranking aren't served
 * as the new one's.
 */
const RANKED_BY = {
  2: '4ace56d160f06f3b',
  3: '297e5b9431063d9f',
  4: 'a65dba30628c330a',
  5: 'a7aa87333f6e1df2',
  6: '785e8fe0389244cb',
  7: '66d433c9c0c3d82c',
  8: '634ce222a0179e2f',
};

test('the ingredient ranking can\'t change without its version changing', async () => {
  const src = (f) => readFile(new URL(`../supabase/functions/lookup-usda/${f}`, import.meta.url), 'utf8');
  const ranking = await src('ranking.ts');
  const fatsecret = await src('fatsecret.ts');
  const code = ranking.slice(ranking.indexOf('// ---- ingredients'))
    + fatsecret.slice(fatsecret.indexOf('export function per100Of'));
  const fingerprint = createHash('sha256').update(code).digest('hex').slice(0, 16);
  assert.equal(fingerprint, RANKED_BY[RANKING], `ranking changed: bump RANKING in cache.ts and add ${fingerprint} for it here`);
});
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const BEANS = { name: 'Beans, black, mature seeds, canned', fdc_id: '173735', source: 'usda', per100: { calories: 91 } };
const BEANS_2 = { name: 'Beans, black, mature seeds, raw', fdc_id: '173734', source: 'usda', per100: { calories: 341 } };
const POBLANO = { name: 'Poblano Pepper', fatsecret_id: '36421', source: 'fatsecret', per100: { calories: 20 } };

function memoryStore(rows = {}) {
  const log = { get: [], put: [] };
  return {
    log,
    rows,
    async get(q) { log.get.push(q); return rows[q] ?? null; },
    async put(row) { log.put.push(row); rows[row.query] = row; },
  };
}
const answering = (body, status = 200) => {
  const calls = { n: 0 };
  const fresh = async () => { calls.n += 1; return { status, body }; };
  return { calls, fresh };
};

test('a search is kept with its whole ranked list, under its plain form, and answered from there next time', async () => {
  const store = memoryStore();
  const first = answering({ query: 'Black Beans', results: [BEANS, BEANS_2] });
  const a = await cachedIngredient('  Black   Beans ', store, first.fresh);
  assert.deepEqual(a.body.results, [BEANS, BEANS_2]);
  assert.equal(first.calls.n, 1);
  assert.deepEqual(store.log.put, [{ query: 'black beans', ranking: RANKING, source: 'usda', results: [BEANS, BEANS_2] }]);

  const again = answering({ results: [] });
  const b = await cachedIngredient('black beans', store, again.fresh);
  assert.equal(again.calls.n, 0, 'USDA isn\'t asked a second time');
  assert.deepEqual(b, { status: 200, body: { query: 'black beans', results: [BEANS, BEANS_2], cached: true } }, 'the picker still gets every match');
});

test('a FatSecret answer is kept and given to both apps, saying where it came from', async () => {
  const store = memoryStore();
  await cachedIngredient('poblano pepper', store, answering({ results: [POBLANO] }).fresh);
  assert.equal(store.rows['poblano pepper'].source, 'fatsecret');

  const again = answering({ results: [] });
  const r = await cachedIngredient('poblano pepper', store, again.fresh);
  assert.equal(again.calls.n, 0, 'FatSecret isn\'t asked a second time, by either app');
  assert.deepEqual(r.body.results, [POBLANO]);
  assert.equal(r.body.results[0].source, 'fatsecret', 'for the app to show the attribution');
});

test('FatSecret\'s answer while USDA was down is given but not kept, so USDA is asked next time', async () => {
  const store = memoryStore();
  const down = answering({ query: 'black beans', results: [POBLANO], usdaError: 'USDA lookup failed (503).' });
  const r = await cachedIngredient('black beans', store, down.fresh);
  assert.deepEqual(r.body.results, [POBLANO], 'still the answer this time');
  assert.deepEqual(store.log.put, [], 'not kept');

  const up = answering({ query: 'black beans', results: [BEANS] });
  await cachedIngredient('black beans', store, up.fresh);
  assert.equal(up.calls.n, 1, 'USDA asked again once it\'s back');
  assert.equal(store.rows['black beans'].source, 'usda');

  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /\.\.\.\(usdaFailed \? \{ usdaError: \(passes\[0\] as \{ error: string \}\)\.error \} : \{\}\)/,
    'lookup-usda marks a FatSecret answer given with USDA down');
});

test('nothing found, or a failure, isn\'t kept, so it\'s asked again next time', async () => {
  const store = memoryStore();
  await cachedIngredient('unobtainium', store, answering({ results: [] }).fresh);
  await cachedIngredient('black beans', store, answering({ error: 'USDA responded 429.' }, 502).fresh);
  assert.deepEqual(store.log.put, []);
});

test('an answer kept by an older ranking is asked again and replaced', async () => {
  const store = memoryStore({ 'black beans': { query: 'black beans', ranking: 'old', source: 'usda', results: [BEANS_2] } });
  const fresh = answering({ results: [BEANS, BEANS_2] });
  const a = await cachedIngredient('black beans', store, fresh.fresh);
  assert.equal(fresh.calls.n, 1);
  assert.deepEqual(a.body.results, [BEANS, BEANS_2]);
  assert.equal(store.rows['black beans'].ranking, RANKING);
});

test('the store failing never fails the lookup', async () => {
  const broken = { get: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } };
  const errors = [];
  const was = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const a = await cachedIngredient('black beans', broken, answering({ results: [BEANS] }).fresh);
    assert.deepEqual(a.body.results, [BEANS]);
  } finally {
    console.error = was;
  }
  assert.equal(errors.length, 2, 'both are logged');
});

test('an empty search goes straight through', async () => {
  const store = memoryStore();
  const fresh = answering({ error: 'Nothing to search for.' }, 400);
  await cachedIngredient('   ', store, fresh.fresh);
  assert.equal(fresh.calls.n, 1);
  assert.deepEqual(store.log.get, []);
  assert.equal(cacheKey(' Diced  GREEN chile '), 'diced green chile');
});

test('the table is shut to both apps: only the function, as the service role, uses it', async () => {
  const sql = await read('../supabase/schema.sql');
  const block = sql.slice(sql.indexOf('create table if not exists plates.ingredient_lookups'));
  assert.match(block, /query\s+text primary key/);
  assert.match(block, /alter table plates\.ingredient_lookups enable row level security;/);
  assert.match(block, /revoke all on plates\.ingredient_lookups from anon, authenticated;/);
  assert.doesNotMatch(block.split('-- ----')[0], /create policy|grant [a-z, ]+ on plates\.ingredient_lookups to (anon|authenticated)/);

  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /Deno\.env\.get\("SUPABASE_SERVICE_ROLE_KEY"\)[\s\S]{0,40}\.schema\("plates"\)\.from\("ingredient_lookups"\)/);
  assert.ok(src.indexOf('cachedIngredient(query') > src.indexOf('if (!isEditor) return json'), 'asked only after the member/editor check');
});
