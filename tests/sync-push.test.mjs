/**
 * Pushing the outbox against a stand-in for PostgREST: what the database
 * refuses is set aside and reported, and everything else still goes.
 *
 * The phone that couldn't upload a recipe food held two days of food behind
 * it; a second note for one exercise from another device would do the same.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
navigator.onLine = false;

const server = { tables: new Map(), refuse: null, down: false, clock: () => new Date().toISOString() };
// When the server took a row. Rows seeded straight into a table take their
// updated_at, as the backfill did.
const stamp = (r) => r.synced_at ?? r.updated_at;
const rows = (t) => server.tables.get(t) ?? server.tables.set(t, new Map()).get(t);

function from(table) {
  const q = { op: 'select', payload: null };
  const api = {
    select() { return api; }, order() { return api; }, eq() { return api; },
    gte(_, v) { q.since = v; return api; },
    // Only the shape sync.js sends: after (stamp, id).
    or(f) { const [, at, id] = f.match(/^synced_at\.gt\."([^"]+)",and\(synced_at\.eq\."[^"]+",id\.gt\."([^"]+)"\)$/); q.after = { at, id }; return api; },
    limit(n) { q.limit = n; return api; },
    upsert(r) { q.op = 'upsert'; q.payload = r; return api; },
    then(res, rej) { return Promise.resolve(server.gate).then(() => run(table, q)).then(res, rej); },
  };
  return api;
}

function run(table, q) {
  if (server.down) return { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
  if (q.op === 'select') {
    const page = [...rows(table).values()]
      .filter((r) => (q.since == null || stamp(r) >= q.since)
        && (!q.after || stamp(r) > q.after.at || (stamp(r) === q.after.at && r.id > q.after.id)))
      .sort((a, b) => stamp(a).localeCompare(stamp(b)) || a.id.localeCompare(b.id))
      .map((r) => ({ ...r, synced_at: stamp(r) }))
      .slice(0, q.limit ?? Infinity);
    server.onPage?.(table, page);
    return { data: page, error: null };
  }
  for (const row of q.payload) {
    const refused = server.refuse?.(table, row);
    if (refused) return { data: null, error: refused };   // all or nothing, like one statement
  }
  const cols = new Set(q.payload.flatMap((r) => Object.keys(r)));
  for (const row of q.payload) {
    const next = {};
    for (const c of cols) next[c] = c in row ? row[c] : null;   // a missing key is an explicit NULL
    next.synced_at = server.clock();                            // the server's time, as the trigger sets it
    rows(table).set(row.id, next);
  }
  return { data: null, error: null };
}

const { supabase } = await import('../docs/js/supabase.js');
supabase.schema = () => ({ from, rpc: async () => ({ data: null }) });
const local = await import('../docs/js/local.js');
const sync = await import('../docs/js/sync.js');

const ME = 'me@example.com';
async function syncOnce() {
  navigator.onLine = true;
  await sync.sync();
  navigator.onLine = false;
  return { ...sync.state };
}

test('a row the database refuses is set aside, and the rest of the outbox still goes, and the pull still runs', async () => {
  await local.wipe();
  server.tables.clear();
  rows('exercise_notes').set('theirs', { id: 'theirs', owner_email: ME, exercise_id: 'E', updated_at: '2026-12-07T10:00:00.000Z' });
  rows('food_log').set('partner', { id: 'partner', owner_email: 'her@example.com', description: 'Lunch', updated_at: '2026-12-07T11:00:00.000Z' });
  server.refuse = (table, row) => {
    if (table !== 'exercise_notes') return null;
    const clash = [...rows(table).values()].some((r) => r.id !== row.id && r.exercise_id === row.exercise_id);
    return clash ? { code: '23505', message: 'duplicate key value violates unique constraint "exercise_notes_owner_exercise"' } : null;
  };

  const mine = await local.save('exercise_notes', { exercise_id: 'E', notes: 'new cue' }, ME);
  const other = await local.save('exercise_notes', { exercise_id: 'F', notes: 'fine' }, ME);
  const eggs = await local.save('food_log', { description: 'Eggs' }, ME);

  const state = await syncOnce();
  assert.ok(rows('food_log').has(eggs.id), 'the food behind it went up');
  assert.ok(rows('exercise_notes').has(other.id), 'and the good row in the same request');
  assert.ok(!rows('exercise_notes').has(mine.id));
  assert.ok(await local.get('food_log', 'partner'), 'the pull ran');
  assert.ok(await local.get('exercise_notes', 'theirs'), 'and brought the other device\'s note');
  assert.equal(state.pending, 0, 'nothing left stuck in the outbox');
  assert.equal(state.rejected, 1);
  assert.equal(state.status, 'idle');

  const kept = await local.getMeta('sync-rejected', []);
  assert.deepEqual([kept[0].table, kept[0].row.id], ['exercise_notes', mine.id], 'kept, not lost');
  assert.match(kept[0].error, /duplicate key/);
});

test('no signal is not the rows\' fault: everything stays queued for next time', async () => {
  await local.wipe();
  server.tables.clear();
  server.refuse = null;
  const eggs = await local.save('food_log', { description: 'Eggs' }, ME);
  server.down = true;
  let state;
  try { state = await syncOnce(); } finally { server.down = false; }
  assert.equal(state.status, 'error');
  assert.equal(state.pending, 1);
  assert.deepEqual(await local.getMeta('sync-rejected', []), [], 'nothing set aside');
  state = await syncOnce();
  assert.ok(rows('food_log').has(eggs.id), 'and it goes when the signal comes back');
  assert.equal(state.pending, 0);
});

test('an edit to the other person\'s photo of you both is set aside, and their message still arrives', async () => {
  await local.wipe();
  server.tables.clear();
  const HIS = 'him@example.com';
  const photo = { id: 'p1', owner_email: HIS, taken_on: '2026-12-14', pose: 'front', together: true, updated_at: '2026-12-14T15:35:00.000Z' };
  rows('progress_photos').set('p1', photo);
  rows('messages').set('m1', { id: 'm1', owner_email: HIS, recipient_email: ME, body: 'sealed', photo_path: 'clip.bin', sent_at: '2026-12-18T22:48:04.000Z', updated_at: '2026-12-18T22:48:04.000Z' });
  // The update policy: only the owner may change a row.
  server.refuse = (table, row) => (table === 'progress_photos' && rows(table).get(row.id)?.owner_email !== ME
    ? { code: '42501', message: 'new row violates row-level security policy for table "progress_photos"' } : null);

  await local.save('progress_photos', { ...photo, note: 'us' }, HIS);
  let state;
  try { state = await syncOnce(); } finally { server.refuse = null; }

  assert.ok(await local.get('messages', 'm1'), 'the message came down');
  assert.equal(state.status, 'idle');
  assert.equal(state.pending, 0, 'not retried, and refused, on every pass');
  const kept = await local.getMeta('sync-rejected', []);
  assert.deepEqual([kept[0].table, kept[0].row.id], ['progress_photos', 'p1'], 'kept, not lost');
});

test('only the database\'s data and constraint errors, and row-level security, set rows aside', () => {
  assert.equal(sync.refusesRows({ code: '23505' }), true);
  assert.equal(sync.refusesRows({ code: '23514' }), true);
  assert.equal(sync.refusesRows({ code: '22P02' }), true);
  assert.equal(sync.refusesRows({ code: '42501', message: 'new row violates row-level security policy for table "progress_photos"' }), true,
    'signed in, and the row is not ours to write');
  assert.equal(sync.refusesRows({ code: '42501', message: 'permission denied for table progress_photos' }), false,
    'signed out: the anon role has no grants, so keep it for after sign-in');
  assert.equal(sync.refusesRows({ code: '42501' }), false);
  assert.equal(sync.refusesRows({ code: 'PGRST301' }), false);
  assert.equal(sync.refusesRows({ message: 'Failed to fetch' }), false);
  assert.equal(sync.refusesRows(null), false);
});

test('a food saved from the logger\'s ranked copy still goes, and what was queued behind it', async () => {
  await local.wipe();
  server.tables.clear();
  const EXTRAS = ['count', 'frecency', 'logged', 'lastLoggedAt', 'lastQuantity', 'lastUnit', 'score', 'exact'];
  // PostgREST's answer to a key with no column: not the rows' fault by its code, so retried forever.
  server.refuse = (table, row) => {
    const bad = EXTRAS.find((k) => k in row);
    return bad ? { code: 'PGRST204', message: `Could not find the '${bad}' column of '${table}' in the schema cache` } : null;
  };
  // Already in the outbox from before the fix, as the batch's serving size wrote it.
  const sauce = await local.save('foods', { name: 'Honey Mustard', serving_size: 28, serving_size_unit: 'g',
    count: 3, frecency: 1.2, logged: true, lastLoggedAt: '2026-12-27T18:00:00.000Z', lastQuantity: 1, lastUnit: 'serving',
    score: 4.5, exact: true }, ME);
  const lunch = await local.save('food_log', { description: 'Lunch' }, ME);
  let state;
  try { state = await syncOnce(); } finally { server.refuse = null; }
  assert.equal(state.status, 'idle');
  assert.equal(state.pending, 0, 'nothing stuck retrying');
  assert.equal(state.rejected, 0, 'and nothing set aside: the food itself was fine');
  const sent = rows('foods').get(sauce.id);
  assert.equal(sent.serving_size, 28, 'the change it carried arrived');
  for (const k of EXTRAS) assert.ok(!(k in sent), k);
  assert.ok(rows('food_log').has(lunch.id), 'the food queued behind it went too');
});

test('every column schema.sql gives plates.foods is one the push sends', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const block = sql.match(/create table if not exists plates\.foods \(([\s\S]*?)\n\);/)[1];
  const created = [...block.matchAll(/^\s+([a-z_0-9]+)\s+(?:uuid|text|numeric|bigint|timestamptz)\b/gm)].map((m) => m[1]);
  const added = [...sql.matchAll(/alter table plates\.foods\b[^;]*;/g)]
    .flatMap((m) => [...m[0].matchAll(/add column if not exists ([a-z_0-9]+)/g)].map((a) => a[1]));
  assert.ok(created.length > 20 && added.includes('serving_count'), 'read the schema');
  for (const c of [...created, ...added]) assert.ok(sync.COLUMNS.foods.includes(c), c);
});

test('a new cook run sent with an older one gets a start time rather than a NULL the database refuses', async () => {
  await local.wipe();
  server.tables.clear();
  server.refuse = (table, row) => (table === 'cook_runs' && row.started_at == null
    ? { code: '23502', message: 'null value in column "started_at" violates not-null constraint' } : null);
  const old = await local.save('cook_runs', { recipe_id: 1, started_at: '2026-12-06T18:00:00.000Z' }, ME);
  const fresh = await local.save('cook_runs', { recipe_id: 2 }, ME);
  const state = await syncOnce();
  assert.equal(state.rejected, 0);
  assert.equal(rows('cook_runs').get(old.id).started_at, '2026-12-06T18:00:00.000Z');
  assert.equal(rows('cook_runs').get(fresh.id).started_at, fresh.updated_at);
});

test('the sync line says when something couldn\'t be saved', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  assert.match(src, /if \(this\.rejected\) return `Synced · \$\{this\.rejected\} not saved`;/);
});

// ---- an older change never replaces a newer one ------------------------------
// The server's half of last-write-wins: a trigger skips an update older than
// the row. Every table sync.js pulls needs it, or an offline phone's stale copy
// overwrites the laptop's newer edit there.

import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const names = (text) => [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();

test('every table the app syncs keeps the newer change on the server', async () => {
  const sync = await source('../docs/js/sync.js');
  const pulled = names(sync.match(/const PULL_ORDER = \[([\s\S]*?)\];/)[1]);

  const sql = await source('../supabase/schema.sql');
  const start = sql.indexOf('create or replace function plates.keep_newer()');
  assert.ok(start > 0, 'keep_newer is defined');
  const block = sql.slice(start);
  assert.match(block, /if new\.updated_at < old\.updated_at then return null; end if;/);
  assert.match(block, /before update on plates\.%1\$I for each row execute function plates\.keep_newer\(\)/);
  const guarded = names(block.match(/foreach t in array array\[([\s\S]*?)\] loop/)[1]);

  assert.deepEqual(guarded, pulled);
});

// ---- pulling in pages ---------------------------------------------------------

test('a row edited while a big pull is under way does not push another out of it', async () => {
  await local.wipe();
  server.tables.clear();
  const stamp = (i) => new Date(Date.UTC(2026, 11, 1) + i * 1000).toISOString();
  for (let i = 0; i < 1500; i++) {
    const id = `s${String(i).padStart(4, '0')}`;
    rows('session_sets').set(id, { id, owner_email: ME, reps: i, updated_at: stamp(i) });
  }
  // A tick on the watch lands between the first page and the second.
  server.onPage = (table, page) => {
    if (table !== 'session_sets' || page[0]?.id !== 's0000') return;
    server.onPage = null;
    rows('session_sets').set('s0000', { ...rows('session_sets').get('s0000'), reps: 99, updated_at: stamp(5000) });
  };

  await syncOnce();
  for (let i = 0; i < 1500; i++) {
    const id = `s${String(i).padStart(4, '0')}`;
    assert.ok(await local.get('session_sets', id), `${id} was pulled`);
  }
  assert.equal((await local.get('session_sets', 's0000')).reps, 99, 'and the edit itself arrived');
});

test('rows sharing one stamp across a page boundary all arrive', async () => {
  await local.wipe();
  server.tables.clear();
  for (let i = 0; i < 1200; i++) {
    const id = `f${String(i).padStart(4, '0')}`;
    rows('foods').set(id, { id, owner_email: ME, name: id, updated_at: '2026-12-01T00:00:00.000Z' });
  }
  await syncOnce();
  assert.equal((await local.all('foods')).length, 1200);
});

// ---- a phone whose clock runs fast -----------------------------------------------

test('a phone with its clock ahead does not hide later changes from the others', async () => {
  await local.wipe();
  server.tables.clear();
  server.clock = () => '2026-12-07T12:00:00.000Z';
  // The fast phone's row says next week; the server took it at noon.
  rows('foods').set('fast', { id: 'fast', owner_email: ME, name: 'From the fast phone', updated_at: '2026-12-14T12:00:00.000Z', synced_at: '2026-12-07T12:00:00.000Z' });
  await syncOnce();
  assert.ok(await local.get('foods', 'fast'));

  // A minute later the laptop, clock right, adds a food.
  rows('foods').set('later', { id: 'later', owner_email: ME, name: 'From the laptop', updated_at: '2026-12-07T12:01:00.000Z', synced_at: '2026-12-07T12:01:00.000Z' });
  await syncOnce();
  assert.ok(await local.get('foods', 'later'), 'pulled, though its stamp is behind the fast phone\'s');
  server.clock = () => new Date().toISOString();
});

test('a row that lands a moment behind the cursor is still fetched', async () => {
  await local.wipe();
  server.tables.clear();
  rows('foods').set('a', { id: 'a', owner_email: ME, name: 'A', updated_at: '2026-12-07T12:00:05.000Z', synced_at: '2026-12-07T12:00:05.000Z' });
  await syncOnce();
  // Stamped before A, but its transaction committed after the pull above.
  rows('foods').set('b', { id: 'b', owner_email: ME, name: 'B', updated_at: '2026-12-07T12:00:01.000Z', synced_at: '2026-12-07T12:00:01.000Z' });
  await syncOnce();
  assert.ok(await local.get('foods', 'b'));
});

// ---- stopping, for signing out -----------------------------------------------
// Last in this file: once stopped, this module's sync stays stopped.

test('a phone that skipped a row before the switch to synced_at fetches it now', async () => {
  await local.wipe();
  server.tables.clear();
  // Its place from the updated_at days, past a food it never got: the casein
  // in a saved meal, which the meal kept leaving out.
  await local.setMeta('cursor:foods', '2026-12-10T00:00:00.000Z');
  rows('foods').set('casein', { id: 'casein', owner_email: ME, name: 'Micellar Casein', updated_at: '2026-12-06T02:15:51.891Z' });
  await syncOnce();
  assert.ok(await local.get('foods', 'casein'));
  assert.equal(await local.getMeta('pulled:foods'), '2026-12-06T02:15:51.891Z', 'and keeps its place from there');
});

test('signing in again starts every table over', async () => {
  await local.wipe();
  server.tables.clear();
  rows('foods').set('f1', { id: 'f1', owner_email: ME, name: 'Oats', updated_at: '2026-12-06T00:00:00.000Z' });
  await syncOnce();
  await local.wipe();
  await local.setMeta('pulled:foods', '2026-12-20T00:00:00.000Z');
  await sync.resetCursors();
  await syncOnce();
  assert.ok(await local.get('foods', 'f1'));
});

test('stop waits for a pull already going, and nothing is pulled after it', async () => {
  await local.wipe();
  server.tables.clear();
  rows('foods').set('f1', { id: 'f1', owner_email: ME, name: 'Theirs', updated_at: '2026-12-07T10:00:00.000Z' });

  let open;
  server.gate = new Promise((r) => { open = r; });
  navigator.onLine = true;
  const going = sync.sync();
  let stopped = false;
  const stopping = sync.stop().then(() => { stopped = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(stopped, false, 'still waiting on the pull');

  open();
  server.gate = null;
  await stopping;
  await going;
  assert.ok(await local.get('foods', 'f1'), 'the pull in flight finished before stop resolved');

  // Signed out and cleared: a sync from a timer or a tab coming back pulls nothing.
  await local.wipe();
  await sync.sync();
  navigator.onLine = false;
  assert.equal(await local.get('foods', 'f1'), undefined);
});
