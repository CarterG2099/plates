/**
 * sync.js — reconciles IndexedDB with Supabase in the background.
 *
 * Never called from the UI's critical path. Writes land locally and this drains
 * them whenever the network happens to be available.
 *
 * Conflict resolution is last-write-wins on `updated_at`. Every row has exactly
 * one owner and is almost always edited on one device, so anything more
 * elaborate would be wasted effort.
 */

import { db, supabase } from './supabase.js';
import * as local from './local.js';

/** Pulled in this order so the screens you open first fill first. */
const PULL_ORDER = [
  'goals',
  'day_templates',
  'foods',
  'food_log',
  'weight_log',
  'meal_combos',
  'exercises',
  'routines',
  'routine_exercises',
  'sessions',
  'session_sets',
  'exercise_notes',
  'progress_photos',
  'day_marks',
  'meal_plans',
  'shopping_items',
  'walmart_items',
  'walmart_products',
  'ingredient_measures',
  'containers',
  'cook_runs',
  'ingredient_nutrition',
  'ingredient_products',
  'messages',
  'message_reactions',
];

const PAGE_SIZE = 1000;
/** Rows per upsert request. Keeps a bulk import inside PostgREST's limits. */
const PUSH_CHUNK = 500;
const POLL_MS = 60_000;
/** During a workout, so a set ticked on the watch shows on the phone within a rest. */
const WORKOUT_POLL_MS = 15_000;

const listeners = new Set();
/** The pass in flight, so a second call waits on it rather than starting another. */
let running = null;
/** Set by stop(): signed out, so nothing more is pulled onto the phone. */
let stopped = false;
let timer = null;
let pollMs = POLL_MS;

export const state = {
  online: navigator.onLine,
  status: 'idle',        // idle | syncing | offline | error
  pending: 0,
  rejected: 0,           // changes the database refused, set aside (see push)
  lastSyncedAt: null,
  error: null,
};

export function subscribe(fn) {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

function emit(patch) {
  Object.assign(state, patch);
  for (const fn of listeners) fn(state);
}

async function refreshPending() {
  emit({ pending: await local.pendingCount(), rejected: (await local.getMeta(REJECTED, [])).length });
}

// ---- push ------------------------------------------------------------------

/**
 * Columns that are NOT NULL with a database default.
 *
 * A bulk upsert normalises every row to the union of their keys, so one row
 * omitting a column makes PostgREST send an explicit NULL for it — and an
 * explicit NULL defeats the default. Filling them here rather than at each call
 * site also repairs rows already sitting in the outbox from before the fix.
 */
const NOT_NULL_DEFAULTS = {
  exercises: { secondary_muscles: [], instructions: [], image_urls: [] },
  routines: { notes: null, position: 0 },
  meal_combos: { items: [] },
  day_templates: { items: [] },
  meal_plans: { meals: [] },
  shopping_items: { recipes: [], have: false },
  // A new run has no start time until the database gives it one, which a
  // bulk upsert's explicit NULL prevents.
  cook_runs: { lines: [], extras: [], started_at: (row) => row.updated_at ?? new Date().toISOString() },
};

function fillDefaults(table, row) {
  const defaults = NOT_NULL_DEFAULTS[table];
  if (!defaults) return row;

  const filled = { ...row };
  for (const [key, value] of Object.entries(defaults)) {
    if (filled[key] == null) filled[key] = typeof value === 'function' ? value(row) : value;
  }
  return filled;
}

/**
 * A food's columns, and the only keys of one that are sent. The app dresses
 * copies of a food for its lists: the logger ranks each with how often it was
 * logged and the last amount, a search adds its score. A batch saved such a
 * copy as the food, and the database refused the unknown column on every pass,
 * holding up everything queued behind it; naming the extras to drop missed the
 * next one. Filtering here also lets a row already in the outbox go. A column
 * added to plates.foods must be added here, or it never leaves the phone.
 */
export const COLUMNS = {
  foods: [
    'id', 'owner_email', 'barcode', 'name', 'brand', 'serving_qty', 'serving_unit', 'default_qty',
    'serving_size', 'serving_size_unit', 'serving_count', 'serving_count_unit', 'serving_text',
    'calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg',
    'saturated_fat_g', 'trans_fat_g', 'cholesterol_mg', 'sugars_g', 'added_sugars_g',
    'vitamin_d_mcg', 'calcium_mg', 'iron_mg', 'potassium_mg',
    'vitamin_a_mcg', 'vitamin_c_mg', 'vitamin_b12_mcg', 'magnesium_mg', 'zinc_mg',
    'source', 'recipe_id', 'refreshed_at', 'updated_at', 'deleted_at', 'synced_at',
  ],
};

function onlyColumns(table, row) {
  const cols = COLUMNS[table];
  if (!cols) return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => cols.includes(k)));
}

/** Where refused changes are kept, so nothing is lost and they can be looked at. */
const REJECTED = 'sync-rejected';

/**
 * Whether the database refused the rows themselves, as opposed to the request
 * not getting through. Postgres's data (22) and constraint (23) errors: the
 * same rows will be refused every time, so retrying them only holds up the
 * rest. So is a row-level security refusal: signed in, but this row is not
 * yours to write, such as a change to the other person's photo of you both.
 * That one held up every pull on a phone, messages included, for a day.
 * Signed out reads differently ("permission denied for table", as the anon
 * role has no grants on plates), and an expired sign-in is a 401: both are
 * kept. Anything else (no signal, a server hiccup) is worth retrying as it is.
 */
export function refusesRows(error) {
  const code = String(error?.code ?? '');
  if (/^2[23]/.test(code)) return true;
  return code === '42501' && /row-level security/i.test(String(error?.message ?? ''));
}

/** Send rows; one the database refuses is set aside rather than holding up the others. */
async function upsertRows(table, rows) {
  const { error } = await db(table).upsert(rows, { onConflict: 'id' });
  if (!error) return;
  if (!refusesRows(error)) throw error;
  if (rows.length === 1) {
    const kept = await local.getMeta(REJECTED, []);
    kept.push({ table, row: rows[0], error: error.message ?? String(error), at: new Date().toISOString() });
    await local.setMeta(REJECTED, kept);
    return;
  }
  // Which one? One at a time, so the good ones still go.
  for (const row of rows) await upsertRows(table, [row]);
}

/**
 * Drain the outbox. Entries are grouped per table and upserted in one call each,
 * which matters when a whole workout's sets sync at once after leaving the gym.
 */
async function push() {
  const queued = await local.outbox();
  if (!queued.length) return;

  const byTable = new Map();
  for (const entry of queued) {
    if (!byTable.has(entry.table)) byTable.set(entry.table, []);
    byTable.get(entry.table).push(entry);
  }

  for (const [table, entries] of byTable) {
    // Later writes to the same row supersede earlier ones; send one row each.
    const latest = new Map();
    for (const entry of entries) latest.set(entry.row.id, fillDefaults(table, onlyColumns(table, entry.row)));
    const rows = [...latest.values()];

    // Chunked because a bulk import (a Hevy export is thousands of sets) would
    // otherwise be one request far past what PostgREST will accept.
    // A failure that isn't the rows' fault (usually absent signal) leaves
    // everything queued for the next pass. One the database refuses outright
    // is set aside instead: it would be refused on every pass, and everything
    // queued behind it would wait with it. That held up a phone's food for two
    // days once, over one food the database didn't accept.
    for (let i = 0; i < rows.length; i += PUSH_CHUNK) {
      await upsertRows(table, rows.slice(i, i + PUSH_CHUNK));
    }
    await local.dequeue(entries.map((e) => e.seq));
  }
}

// ---- pull ------------------------------------------------------------------

/**
 * How far back each pull starts from the newest stamp already seen. A row is
 * stamped as it is written, but only shows once its transaction commits, so
 * one that took a moment can land behind a stamp already pulled past.
 */
const LOOKBACK_MS = 10_000;

/**
 * Where each table's pull got to. Named apart from the `cursor:` keys of the
 * updated_at days: those places were set by phone clocks, and a phone that had
 * skipped a row kept skipping it after the switch to synced_at, which is how a
 * saved meal's casein never reached the phone logging it. The new name starts
 * every phone over once, from nothing, and fetches what it missed.
 */
const cursorKeyOf = (table) => `pulled:${table}`;

/**
 * Fetch everything changed since the last cursor for a table.
 *
 * By synced_at, the time the server took the row, not updated_at, which each
 * phone stamps from its own clock: a phone running fast pushed every other
 * device's cursor ahead of real time, and later changes stamped with the right
 * time were never fetched. Which copy of a row wins is still updated_at's call
 * (putManyLocalIfNewer). Starting a little before the cursor means a row comes
 * down twice now and then, which is harmless: the local write is a put.
 */
async function pullTable(table) {
  const cursorKey = cursorKeyOf(table);
  const cursor = await local.getMeta(cursorKey, '1970-01-01T00:00:00.000Z');
  const since = new Date(Math.max(0, Date.parse(cursor) - LOOKBACK_MS)).toISOString();

  let newest = cursor;
  let last = null;
  let applied = 0;

  for (;;) {
    // Each page starts after the last row of the one before, by stamp then id.
    // Paging by position skipped rows: one edited mid-pull moved to the end,
    // everything behind it shifted back a place, and the row that slid across
    // the page boundary was never fetched, with the cursor then moving past it.
    const query = (last
      ? db(table).select('*').or(`synced_at.gt."${last.synced_at}",and(synced_at.eq."${last.synced_at}",id.gt."${last.id}")`)
      : db(table).select('*').gte('synced_at', since))
      .order('synced_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(PAGE_SIZE);

    const { data, error } = await query;
    if (error) throw error;
    if (!data.length) break;

    // Last-write-wins, decided per row inside the write transaction, which is
    // also what counts the news. This used to read every local row of the table
    // first to compare stamps — thousands of sets, on every pull, which during
    // a workout is every 15 seconds — and that copy was stale by the time the
    // response came back anyway.
    for (const remote of data) if (Date.parse(remote.synced_at) > Date.parse(newest)) newest = remote.synced_at;
    applied += await local.putManyLocalIfNewer(table, data);

    if (data.length < PAGE_SIZE) break;
    last = data.at(-1);
  }

  if (newest !== cursor) await local.setMeta(cursorKey, newest);
  return applied;
}

// ---- the loop --------------------------------------------------------------

/** Push then pull. Safe to call often; overlapping calls collapse into one. */
export function sync() {
  if (stopped) return Promise.resolve();
  if (!running) running = pass().finally(() => { running = null; });
  return running;
}

async function pass() {
  if (!navigator.onLine) {
    emit({ online: false, status: 'offline' });
    await refreshPending();
    return;
  }

  emit({ online: true, status: 'syncing', error: null });

  try {
    await push();

    // In parallel. These were pulled one after another, which measured at ~700ms
    // of dead time on a cold start for eleven tables — and they are independent:
    // each upserts into its own object store, and last-write-wins is decided per
    // row against a local timestamp, not against sibling tables.
    //
    // allSettled, not all: one table failing used to abandon every table after
    // it in the list. Now the rest still land and the failure is reported.
    const settled = await Promise.allSettled(PULL_ORDER.map((table) => pullTable(table)));
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;

    // Whether the pull actually brought anything down. A sync that changes
    // nothing used to re-render the whole app anyway, and that re-render is
    // what produced a 0.15 layout shift a second after load — the screen
    // rebuilding itself to show exactly what it was already showing.
    const changed = settled.reduce((n, r) => n + (r.value ?? 0), 0);

    emit({ status: 'idle', lastSyncedAt: new Date().toISOString(), error: null, changed });
  } catch (error) {
    // Queued writes are still on disk, so this is a retry-later, not data loss.
    emit({ status: 'error', error: error.message ?? String(error) });
  } finally {
    await refreshPending();
  }
}

/** Called after a local write: try to sync, but never make the UI wait. */
export function nudge() {
  refreshPending();
  sync();
}

export function start() {
  stopped = false;
  window.addEventListener('online',  () => { emit({ online: true }); sync(); });
  window.addEventListener('offline', () => emit({ online: false, status: 'offline' }));

  // Coming back to the app is the most likely moment for the network to have
  // returned — more reliable than any interval.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync();
  });

  schedule();
  sync();
}

function schedule() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') sync();
  }, pollMs);
}

/** Check every 15 seconds while a workout is open, every minute otherwise. */
export function workoutRunning(open) {
  const next = open ? WORKOUT_POLL_MS : POLL_MS;
  if (next === pollMs) return;
  pollMs = next;
  if (timer) schedule();
}

/**
 * Stop syncing, and resolve once a pass already going has finished. Signing
 * out waits on this before clearing the phone: a pull still in flight used to
 * write the old account's rows back after the wipe.
 */
export function stop() {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
  return running ?? Promise.resolve();
}

/** Forget cursors so the next sync refetches everything. Used after sign-in. */
export async function resetCursors() {
  for (const table of PULL_ORDER) await local.setMeta(cursorKeyOf(table), '1970-01-01T00:00:00.000Z');
}

// Keep the session fresh; a stale JWT would fail every push.
supabase.auth.onAuthStateChange((event) => {
  if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') sync();
});
