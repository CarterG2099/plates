/**
 * Switching to the other person makes you them: every screen is theirs, and
 * what you log, train, edit or set while switched is theirs too. Messages and
 * the member row stay each person's own. The database lets it land through
 * plates.can_write, which is the same people can_read lets you see.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');
const food = await import('../docs/js/food.js');
const { supabase } = await import('../docs/js/supabase.js');
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const ME = 'me@example.com';
const HER = 'her@example.com';
const ui = () => Alpine.store('ui');

async function asHer() {
  await local.wipe();
  const auth = Alpine.store('auth');
  auth.session = { user: { email: ME } };
  auth.members = [
    { email: ME, display_name: 'Carter', sharing: true },
    { email: HER, display_name: 'Aana', sharing: true },
  ];
  ui().viewAs = '';
  ui().viewDate = food.toDateOnly(new Date());
  await Alpine.store('data').refresh();
  await ui().viewPerson(HER);
}

const noon = () => new Date(`${food.toDateOnly(new Date())}T12:00:00`).toISOString();

// ---- food ---------------------------------------------------------------------

test('food logged while switched to her is hers, on her day', async () => {
  await asHer();
  const row = await local.save('foods', { name: 'Oats', serving_qty: 1, serving_unit: 'serving', calories: 150 }, HER);
  await Alpine.store('data').refreshCore();
  const log = Alpine.reactive(components.logPage());
  assert.equal(log.email, HER);

  log.openSheet(row);
  await log.confirmSheet();
  const [entry] = (await local.all('food_log')).filter((r) => !r.deleted_at);
  assert.equal(entry.owner_email, HER);

  const today = Alpine.reactive(components.todayPage());
  assert.equal(today.ringRows[0].value, '150', 'on her rings');
  ui().backToMe();
  assert.equal(today.ringRows[0].value, '0', 'not on yours');
});

test('her entry opens for editing and stays hers when saved', async () => {
  await asHer();
  const entry = await local.save('food_log', {
    logged_at: noon(), description: 'Hers', quantity: 1, unit: 'serving', calories: 600, protein_g: 40, carbs_g: 60, fat_g: 20,
  }, HER);
  await Alpine.store('data').refreshCore();
  const today = Alpine.reactive(components.todayPage());

  today.openEdit(entry);
  assert.ok(today.edit, 'opens');
  today.edit.amount = 2;
  await today.saveEdit();
  const saved = await local.get('food_log', entry.id);
  assert.equal(saved.owner_email, HER);
  assert.equal(saved.calories, 1200);
  ui().backToMe();
});

// ---- training -----------------------------------------------------------------

test('Train is hers: a workout started while switched is hers, and is the one in progress', async () => {
  await asHer();
  const train = Alpine.reactive(components.trainPage());
  assert.equal(train.email, HER);
  await train.startEmpty();

  const [session] = (await local.all('sessions')).filter((s) => !s.deleted_at);
  assert.equal(session.owner_email, HER);
  assert.equal(train.session?.id, session.id, 'her workout in progress');

  await ui().backToMe();
  assert.equal(train.session ?? null, null, 'not yours');
  await ui().viewPerson(HER);
  assert.equal(train.session?.id, session.id, 'and back');
  ui().backToMe();
});

// ---- stats ----------------------------------------------------------------------

test('a weigh-in and new targets made while switched are hers', async () => {
  await asHer();
  const stats = Alpine.reactive(components.statsPage());
  assert.equal(stats.email, HER);
  assert.equal(stats.me, ME, 'the signed-in person is still you');

  stats.newWeight = '140';
  await stats.saveWeight();
  const [weight] = (await local.all('weight_log')).filter((r) => !r.deleted_at);
  assert.equal(weight.owner_email, HER);

  stats.editGoal();
  stats.draft.calorie_target = 1900;
  await stats.saveGoal();
  const goals = (await local.all('goals')).filter((r) => !r.deleted_at);
  assert.deepEqual(goals.map((g) => g.owner_email), [HER]);
  ui().backToMe();
});

test('her photos are "mine" while switched, hers to edit, and yours are the other tab', async () => {
  await asHer();
  const stats = Alpine.reactive(components.statsPage());
  stats.ownerFilter = 'mine';
  assert.equal(stats.timelineEmail, HER);
  stats.ownerFilter = 'partner';
  assert.equal(stats.timelineEmail, ME);
  assert.equal(stats.partnerName, 'Carter');

  assert.equal(stats.canEditPhoto({ owner_email: HER, together: false }), true);
  assert.equal(stats.canEditPhoto({ owner_email: ME, together: false }), false, 'yours, as she would see it');
  assert.equal(stats.ownedBy({ owner_email: HER }), '');
  assert.equal(stats.ownedBy({ owner_email: ME }), 'Carter');
  ui().backToMe();
});

// ---- reminders and alerts --------------------------------------------------------

function fakeServer() {
  const calls = [];
  const builder = (table) => {
    const call = { table, op: 'select', filters: [] };
    calls.push(call);
    const q = {
      select() { return q; },
      insert(row) { call.op = 'insert'; call.row = row; return q; },
      update(row) { call.op = 'update'; call.row = row; return q; },
      upsert(row) { call.op = 'upsert'; call.row = row; return q; },
      eq(col, val) { call.filters.push([col, val]); return q; },
      is() { return q; },
      single() { return q; },
      maybeSingle() { return q; },
      then(resolve) {
        if (call.op === 'select') return resolve({ data: [], error: null });
        return resolve({ data: { ...call.row }, error: null });
      },
    };
    return q;
  };
  return { calls, schema: () => ({ from: builder, rpc: async () => ({ data: null, error: null }) }) };
}

async function withServer(fn) {
  const server = fakeServer();
  const original = supabase.schema;
  supabase.schema = server.schema;
  try { await fn(server); } finally { supabase.schema = original; }
}

test('a reminder made while switched is hers, and her list is the one shown', async () => {
  await asHer();
  ui().reminderAll = [
    { id: 'm', owner_email: ME, kind: 'meds', label: 'Creatine', at_time: '06:45:00', days: [0, 1, 2, 3, 4, 5, 6], enabled: true },
    { id: 'h', owner_email: HER, kind: 'meds', label: 'Iron', at_time: '08:00:00', days: [0, 1, 2, 3, 4, 5, 6], enabled: true },
  ];
  await ui().viewPerson(HER);
  assert.deepEqual(ui().reminderList.map((r) => r.id), ['h']);

  await withServer(async (server) => {
    ui().newReminder('meds');
    ui().reminderDraft.label = 'Vitamin D';
    await ui().saveReminder();
    const insert = server.calls.find((c) => c.op === 'insert');
    assert.equal(insert.row.owner_email, HER);
  });

  await ui().backToMe();
  assert.deepEqual(ui().reminderList.map((r) => r.id), ['m'], 'yours again');
});

test('her alert switches are the ones read and saved while switched', async () => {
  await asHer();
  await withServer(async (server) => {
    await ui().togglePref('morning_quotes');
    const upsert = server.calls.find((c) => c.op === 'upsert');
    assert.equal(upsert.table, 'notification_prefs');
    assert.equal(upsert.row.owner_email, HER);
  });
  ui().backToMe();
});

test('her meds can be ticked on her day', async () => {
  await asHer();
  const today = Alpine.reactive(components.todayPage());
  assert.equal(today.canTakeMeds, true);
  ui().backToMe();
});

// ---- the screens ------------------------------------------------------------------

test('nothing is hidden while switched, and the bar says whose you are', async () => {
  const html = await read('../docs/index.html');
  const css = await read('../docs/css/pages.css');
  assert.doesNotMatch(html, /mine-only/);
  assert.doesNotMatch(css, /mine-only/);
  assert.match(html, /<div class="fab-stack" x-show="\$store\.ui\.view === 'today' && !\$store\.ui\.logOpen">/, 'adding food to her day');
  assert.match(html, /x-text="`You're \$\{\$store\.ui\.viewName\}`"/);
  assert.doesNotMatch(html, /read-only/);
  // The member row stays each person's own, so its one question is asked only of yourself.
  assert.match(html, /<div class="compare-ask" x-show="!\$store\.ui\.viewAs">/);

  const app = await read('../docs/js/app.js');
  for (const page of ['logPage', 'trainPage', 'planPage', 'todayPage', 'statsPage']) {
    const body = app.slice(app.indexOf(`Alpine.data('${page}'`));
    assert.match(body.slice(0, body.indexOf('\n  get email()') + 80), /get email\(\) \{ return Alpine\.store\('ui'\)\.viewEmail; \}/, page);
  }
});

// ---- the database -------------------------------------------------------------------

test('the database lets either of you write what you can read, but never messages or keys', async () => {
  const sql = await read('../supabase/schema.sql');
  const block = sql.slice(sql.indexOf('-- ---- either of you can act as the other'));
  assert.match(block, /create or replace function plates\.can_write\(row_owner text\)[\s\S]*?select plates\.can_read\(row_owner\);/);
  const tables = block.match(/and tablename in \(([\s\S]*?)\)\s*loop/)[1];
  for (const t of ['food_log', 'foods', 'sessions', 'session_sets', 'routines', 'weight_log', 'goals', 'reminders',
    'notification_prefs', 'progress_photos', 'meal_combos', 'day_marks', 'exercise_notes']) {
    assert.match(tables, new RegExp(`'${t}'`), t);
  }
  for (const t of ['messages', 'message_reactions', 'chat_keys', 'chat_key_vault', 'push_subscriptions', 'members', 'share_grants']) {
    assert.doesNotMatch(tables, new RegExp(`'${t}'`), t);
  }
  assert.match(block, /replace\(replace\(p\.qual, 'plates\.is_owner\(owner_email\)', 'plates\.can_write\(owner_email\)'\),\s*'\(owner_email = auth\.email\(\)\)', 'plates\.can_write\(owner_email\)'\)/);

  const taken = sql.slice(sql.lastIndexOf('create or replace function plates.set_reminder_taken'));
  assert.match(taken, /if who is null or not plates\.can_write\(who\) then/);
  assert.match(taken, /values \(p_reminder, who, p_day, stamp\)/, 'filed under the reminder\'s owner');
});
