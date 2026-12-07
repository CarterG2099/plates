/**
 * The USDA key stays on the server. A failed fetch in Deno says which URL it
 * couldn't reach, and the search URL carries the key, so passing that text on
 * sent the key back to the phone.
 *
 * index.ts can't be imported here (Deno.serve at the top), so fetchFoods is
 * lifted out of the real file, types stripped, and run with a stand-in fetch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const source = await readFile(new URL('../supabase/functions/lookup-usda/index.ts', import.meta.url), 'utf8');
const start = source.indexOf('async function fetchFoods(');
const body = stripTypeScriptTypes(source.slice(start, source.indexOf('\n}\n', start) + 2));
const KEY = 'SECRET-usda-key-123';

function fetchFoodsWith(fetch) {
  const logged = [];
  const make = new Function('SEARCH_URL', 'DATA_TYPES', 'PAGE_SIZE', 'fetch', 'console', `${body}\nreturn fetchFoods;`);
  const fn = make('https://api.nal.usda.gov/fdc/v1/foods/search', 'Foundation', 25, fetch, { error: (...a) => logged.push(a.join(' ')) });
  return { run: () => fn('oats', KEY, false), logged };
}

test('a fetch that fails does not hand the key back', async () => {
  const { run, logged } = fetchFoodsWith(async (url) => {
    throw new TypeError(`error sending request for url (${url}): connection refused`);
  });
  const result = await run();
  assert.equal(result.error, 'Could not reach USDA.');
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.ok(!logged.join('\n').includes(KEY), 'nor writes it to the function log');
});

test('a refusal still says which, without the key', async () => {
  const { run } = fetchFoodsWith(async () => ({ ok: false, status: 403 }));
  const result = await run();
  assert.equal(result.error, 'USDA responded 403.');
  assert.equal(result.status, 403);
});

test('the key is sent to USDA, where it belongs', async () => {
  let sent = null;
  const { run } = fetchFoodsWith(async (url) => { sent = String(url); return { ok: true, json: async () => ({ foods: [{ fdcId: 1 }] }) }; });
  const result = await run();
  assert.deepEqual(result.foods, [{ fdcId: 1 }]);
  assert.ok(sent.includes(`api_key=${KEY}`));
});
