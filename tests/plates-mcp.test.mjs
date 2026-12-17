/**
 * Plates as a Claude connector (supabase/functions/plates-mcp): the tools,
 * the protocol around them, and the sign-in check in front.
 *
 * The same .ts files Deno runs, imported here; the database is a stand-in
 * that applies only the filters the code asks for (helpers/fake-postgrest.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/fake-postgrest.mjs';

const tools = await import('../supabase/functions/plates-mcp/tools.ts');
const mcp = await import('../supabase/functions/plates-mcp/mcp.ts');
const http = await import('../supabase/functions/plates-mcp/http.ts');

const ME = 'carter@example.com';
const HER = 'aana@example.com';
// Noon in Denver on 8 December (Denver is UTC-7 in winter).
const NOW = new Date('2026-12-08T19:00:00.000Z');

const food = (id, extra = {}) => ({
  id, owner_email: ME, name: 'Greek Yogurt', brand: null, serving_qty: 1, serving_unit: 'cup',
  serving_size: null, serving_size_unit: null, calories: 150, protein_g: 20, carbs_g: 8, fat_g: 0, fiber_g: null,
  deleted_at: null, ...extra,
});
const entry = (id, logged_at, extra = {}) => ({
  id, owner_email: ME, logged_at, description: 'Oats', quantity: 1, unit: 'serving', is_planned: false,
  calories: 300, protein_g: 10, carbs_g: 50, fat_g: 5, fiber_g: 8, deleted_at: null, ...extra,
});

function world(extra = {}) {
  const tables = {
    members: [{ email: ME, display_name: 'Carter' }, { email: HER, display_name: 'Aana Braithwaite' }],
    share_grants: [{ grantor_email: HER, grantee_email: ME }],
    goals: [
      { owner_email: ME, phase: 'maintain', starts_on: '2026-01-01', ends_on: '2026-11-30', calorie_target: 2600, protein_target_g: 160, deleted_at: null },
      { owner_email: ME, phase: 'cut', starts_on: '2026-12-01', ends_on: null, calorie_target: 2200, protein_target_g: 180, carbs_target_g: 200, fat_target_g: 70, target_weight_lb: 165, deleted_at: null },
    ],
    food_log: [
      entry('a', '2026-12-08T14:00:00.000Z'),                                         // 7:00 on the 8th
      entry('b', '2026-12-09T06:30:00.000Z', { description: 'Late snack', calories: 200, protein_g: null }), // 23:30 on the 8th
      entry('c', '2026-12-08T06:30:00.000Z', { description: 'Yesterday' }),            // 23:30 on the 7th
      entry('d', '2026-12-08T18:00:00.000Z', { description: 'Lunch plan', is_planned: true, calories: 600 }),
      entry('e', '2026-12-08T15:00:00.000Z', { description: 'Deleted', deleted_at: '2026-12-08T16:00:00.000Z' }),
      entry('h', '2026-12-08T15:00:00.000Z', { owner_email: HER, description: 'Her eggs', calories: 140 }),
    ],
    weight_log: [
      { id: 'w1', owner_email: ME, measured_at: '2026-12-08T13:30:00.000Z', weight_lb: 181.4, deleted_at: null },
      { id: 'w2', owner_email: ME, measured_at: '2026-12-01T13:30:00.000Z', weight_lb: 183, deleted_at: null },
    ],
    sessions: [
      { id: 's1', owner_email: ME, name: 'Upper A', started_at: '2026-12-08T01:00:00.000Z', ended_at: '2026-12-08T02:05:00.000Z', deleted_at: null },
      { id: 's2', owner_email: ME, name: 'Upper A', started_at: '2026-12-01T01:00:00.000Z', ended_at: null, deleted_at: null },
    ],
    session_sets: [
      { session_id: 's1', owner_email: ME, exercise_name: 'Bench Press', set_index: 0, weight_lb: 95, reps: 10, is_warmup: true, completed_at: 'x', deleted_at: null },
      { session_id: 's1', owner_email: ME, exercise_name: 'Bench Press', set_index: 1, weight_lb: 185, reps: 5, is_warmup: false, completed_at: 'x', deleted_at: null },
      { session_id: 's1', owner_email: ME, exercise_name: 'Bench Press', set_index: 2, weight_lb: 225, reps: 3, is_warmup: false, completed_at: null, deleted_at: null },
      { session_id: 's1', owner_email: ME, exercise_name: 'Treadmill', set_index: 3, weight_lb: null, reps: null, is_warmup: false, completed_at: 'x', distance_m: 3218.688, duration_s: 1500, deleted_at: null },
      { session_id: 's2', owner_email: ME, exercise_name: 'Incline Bench Press', set_index: 0, weight_lb: 135, reps: 8, is_warmup: false, completed_at: 'x', deleted_at: null },
    ],
    foods: [
      food('f1'),
      food('f2', { name: 'Yogurt Cup', brand: 'Chobani', serving_unit: 'container', serving_size: 150, serving_size_unit: 'g', calories: 120, protein_g: 12 }),
      food('f3', { owner_email: HER, name: 'Creamy Yogurt', calories: 100 }),
      food('f4', { name: 'Old Yogurt', deleted_at: '2026-01-01' }),
      food('f5', { name: 'Rolled Oats', serving_qty: 40, serving_unit: 'g', calories: 150, protein_g: 5, fat_g: null }),
    ],
    ...extra,
  };
  const db = fakeDb(tables);
  return { db, tables, ctx: { db, me: ME, now: NOW } };
}

const run = (name, args, ctx) => tools.TOOLS.find((t) => t.name === name).run(args, ctx);

// ---- days in Denver ------------------------------------------------------------------

test('a day is Denver\'s, edge to edge, across the clocks changing', () => {
  assert.equal(tools.dayOf(new Date('2026-12-09T06:30:00Z')), '2026-12-08', '23:30 in Denver is still the 8th');
  assert.deepEqual(tools.dayBounds('2026-12-08'), ['2026-12-08T07:00:00.000Z', '2026-12-09T07:00:00.000Z']);
  assert.deepEqual(tools.dayBounds('2026-03-08'), ['2026-03-08T07:00:00.000Z', '2026-03-09T06:00:00.000Z'], 'the spring-forward day is 23 hours');
  assert.deepEqual(tools.dayBounds('2026-07-04'), ['2026-07-04T06:00:00.000Z', '2026-07-05T06:00:00.000Z']);
});

test('logging to another day keeps the time of day it is now, in Denver', () => {
  assert.equal(tools.loggedAt('2026-12-08', NOW), NOW.toISOString(), 'today: now');
  assert.equal(tools.loggedAt('2026-12-05', NOW), '2026-12-05T19:00:00.000Z', 'noon on the 5th');
  assert.equal(tools.loggedAt('2026-07-01', NOW), '2026-07-01T18:00:00.000Z', 'noon in summer time');
});

// ---- whose ----------------------------------------------------------------------------

test('a question is about you unless it names someone, by email, name or first name', async () => {
  const { ctx } = world();
  assert.equal((await tools.resolvePerson(ctx, undefined)).email, ME);
  assert.equal((await tools.resolvePerson(ctx, 'me')).name, 'Carter');
  assert.equal((await tools.resolvePerson(ctx, 'AANA@example.com')).email, HER);
  assert.equal((await tools.resolvePerson(ctx, 'aana')).email, HER);
  await assert.rejects(tools.resolvePerson(ctx, 'bob'), /No Plates member called "bob"/);
});

test('list_people says who shares with you, and never asks for the PIN hash', async () => {
  const { ctx, tables } = world();
  tables.members[0].photo_pin_hash = 'secret';
  const people = await run('list_people', {}, ctx);
  assert.deepEqual(people, [
    { name: 'Carter', email: ME, you: true, shares_with_you: false },
    { name: 'Aana Braithwaite', email: HER, you: false, shares_with_you: true },
  ]);
  assert.doesNotMatch(JSON.stringify(people), /secret/);
});

// ---- reading -----------------------------------------------------------------------------

test('get_day: eaten and planned apart, totals against the target, unknown kept unknown', async () => {
  const { ctx } = world();
  const d = await run('get_day', {}, ctx);
  assert.equal(d.date, '2026-12-08');
  assert.deepEqual(d.eaten.map((e) => e.food), ['Oats', 'Late snack'], 'not yesterday\'s, not deleted, not hers');
  assert.equal(d.eaten[1].time, '23:30');
  assert.deepEqual(d.planned.map((e) => e.food), ['Lunch plan']);
  assert.equal(d.totals_eaten.calories, 500, 'the plan isn\'t counted');
  assert.equal(d.totals_eaten.protein_g, 10);
  assert.deepEqual(d.totals_eaten.unknown_in_some_entries, ['protein_g'], 'a missing protein figure says so');
  assert.equal(d.targets.calories, 2200, 'the cut that started on the 1st');
  assert.deepEqual(d.left, { calories: 1700, protein_g: 170 });
  assert.deepEqual(d.weigh_ins, [{ time: '06:30', lb: 181.4 }]);
  assert.deepEqual(d.workouts, [], 'Upper A started at 18:00 on the 7th');

  const before = await run('get_day', { date: '2026-12-07' }, ctx);
  assert.deepEqual(before.eaten.map((e) => e.food), ['Yesterday']);
  assert.equal(before.workouts[0].name, 'Upper A');
  assert.equal(before.targets.calories, 2200, 'the cut began on the 1st');
});

test('get_day for someone else reads their rows', async () => {
  const { ctx } = world();
  const d = await run('get_day', { person: 'Aana' }, ctx);
  assert.equal(d.person, 'Aana Braithwaite');
  assert.deepEqual(d.eaten.map((e) => e.food), ['Her eggs']);
});

test('get_food_history: a row per day, planned food left out, and a range it refuses', async () => {
  const { ctx } = world();
  const h = await run('get_food_history', { from: '2026-12-06', to: '2026-12-08' }, ctx);
  assert.deepEqual(h.days.map((d) => [d.date, d.entries, d.calories, d.calorie_target]), [
    ['2026-12-06', 0, 0, 2200], ['2026-12-07', 1, 300, 2200], ['2026-12-08', 2, 500, 2200],
  ]);
  assert.equal((await run('get_food_history', {}, ctx)).days.length, 14, 'two weeks by default');
  await assert.rejects(run('get_food_history', { from: '2026-01-01', to: '2026-12-08' }, ctx), /At most 120 days/);
  await assert.rejects(run('get_food_history', { from: '2026-12-08', to: '2026-12-01' }, ctx), /from comes after to/);
  await assert.rejects(run('get_food_history', { from: 'last week' }, ctx), /must look like 2026-12-08/);
});

test('get_weight: readings oldest first, with the goal weight', async () => {
  const { ctx } = world();
  const w = await run('get_weight', {}, ctx);
  assert.deepEqual(w.weigh_ins.map((x) => [x.date, x.lb]), [['2026-12-01', 183], ['2026-12-08', 181.4]]);
  assert.equal(w.goal_lb, 165);
});

test('get_workouts: sets by exercise, warm-ups marked, cardio in miles, unticked sets left out', async () => {
  const { ctx } = world();
  const { workouts } = await run('get_workouts', {}, ctx);
  assert.deepEqual(workouts.map((w) => [w.date, w.minutes]), [['2026-12-07', 65], ['2026-11-30', null]]);
  const [bench, treadmill] = workouts[0].exercises;
  assert.deepEqual(bench, {
    exercise: 'Bench Press', sets: ['95 lb × 10 (warm-up)', '185 lb × 5'],
    heaviest: '185 lb × 5', estimated_1rm_lb: 216,
  }, 'the 225 was never ticked');
  assert.deepEqual(treadmill, { exercise: 'Treadmill', sets: ['2 mi in 25 min'] });
});

test('get_exercise_history matches part of a name and gives each workout\'s best', async () => {
  const { ctx } = world();
  const h = await run('get_exercise_history', { exercise: 'bench' }, ctx);
  assert.deepEqual(h.matched.sort(), ['Bench Press', 'Incline Bench Press']);
  assert.deepEqual(h.sessions.map((s) => [s.date, s.exercise, s.heaviest]), [
    ['2026-12-07', 'Bench Press', '185 lb × 5'], ['2026-11-30', 'Incline Bench Press', '135 lb × 8'],
  ]);
  await assert.rejects(run('get_exercise_history', { exercise: '%' }, ctx), /Which exercise/);
});

test('get_goals: the one in force now, and the ones before', async () => {
  const { ctx } = world();
  const g = await run('get_goals', {}, ctx);
  assert.equal(g.current.phase, 'cut');
  assert.equal(g.current.calories, 2200);
  assert.equal(g.current.goal_weight_lb, 165);
  assert.deepEqual(g.history.map((x) => x.phase), ['cut', 'maintain']);
});

test('search_foods: every word in the name or brand, yours first, most logged first', async () => {
  const { ctx, tables } = world();
  tables.food_log.push(entry('x1', '2026-12-05T15:00:00.000Z', { food_id: 'f2' }), entry('x2', '2026-12-06T15:00:00.000Z', { food_id: 'f2' }));
  const found = await run('search_foods', { query: 'yogurt' }, ctx);
  assert.deepEqual(found.map((f) => f.id), ['f2', 'f1', 'f3'], 'not the deleted one; hers last');
  assert.equal(found[0].logged_last_90_days, 2);
  assert.equal(found[0].serving_weighs, '150 g');
  assert.deepEqual((await run('search_foods', { query: 'chobani yogurt' }, ctx)).map((f) => f.id), ['f2']);
  assert.deepEqual((await run('search_foods', { query: 'yogurt cup' }, ctx)).map((f) => f.id), ['f2'], 'every word, not any');
  assert.deepEqual(await run('search_foods', { query: 'yogurt,brand.ilike.%' }, ctx), [], 'filter syntax in a search is just text');
});

// ---- logging -------------------------------------------------------------------------------

test('log_food: scaled from the food, unknown kept unknown, always your own entry', async () => {
  const { ctx, db } = world();
  const r = await run('log_food', { food_id: 'f5', quantity: 60 }, ctx);
  const row = db.writes.at(-1).row;
  assert.equal(row.owner_email, ME);
  assert.equal(row.logged_at, NOW.toISOString());
  assert.equal(row.is_planned, false);
  assert.deepEqual([row.quantity, row.unit, row.calories, row.protein_g, row.fat_g], [60, 'g', 225, 7.5, null]);
  assert.match(row.id, /^[0-9a-f-]{36}$/, 'the id is made here, as the app makes them');
  assert.equal(r.id, row.id);
  assert.match(r.logged, /Rolled Oats, 60 g · 225 kcal/);
});

test('log_food: a food someone else saved still logs as yours', async () => {
  const { ctx, db } = world();
  await run('log_food', { food_id: 'f3' }, ctx);
  const row = db.writes.at(-1).row;
  assert.equal(row.owner_email, ME);
  assert.equal(row.calories, 100);
});

test('log_food: grams through what a serving weighs, and the amounts it refuses', async () => {
  const { ctx, db } = world();
  await run('log_food', { food_id: 'f2', grams: 225, date: '2026-12-07', planned: true }, ctx);
  const row = db.writes.at(-1).row;
  assert.deepEqual([row.quantity, row.unit, row.calories, row.is_planned], [1.5, 'container', 180, true]);
  assert.equal(row.logged_at, '2026-12-07T19:00:00.000Z');
  assert.equal(row.description, 'Yogurt Cup · Chobani');

  await run('log_food', { food_id: 'f1' }, ctx);
  assert.equal(db.writes.at(-1).row.quantity, 1, 'one serving when no amount is given');
  await assert.rejects(run('log_food', { food_id: 'f1', grams: 100 }, ctx), /measured in cup and doesn't say what that weighs/);
  await assert.rejects(run('log_food', { food_id: 'f1', quantity: 1, grams: 100 }, ctx), /not both/);
  await assert.rejects(run('log_food', { food_id: 'f1', quantity: -1 }, ctx), /more than 0/);
  await assert.rejects(run('log_food', { food_id: 'f4' }, ctx), /No food with that id/, 'a deleted food');
});

test('log_quick_food: its own numbers, a gap left blank, calories required', async () => {
  const { ctx, db } = world();
  await run('log_quick_food', { description: 'Chipotle bowl', calories: 850, protein_g: 52 }, ctx);
  const row = db.writes.at(-1).row;
  assert.deepEqual([row.description, row.calories, row.protein_g, row.carbs_g, row.food_id, row.owner_email],
    ['Chipotle bowl', 850, 52, null, null, ME]);
  await assert.rejects(run('log_quick_food', { description: 'x' }, ctx), /How many calories/);
  await assert.rejects(run('log_quick_food', { description: 'x', calories: 100, fat_g: -2 }, ctx), /fat_g must be a number/);
  await assert.rejects(run('log_quick_food', { description: '  ', calories: 100 }, ctx), /What was it called/);
});

test('a time of day puts the entry then, on today or another day, and nonsense is refused', async () => {
  assert.equal(tools.loggedAt('2026-12-08', NOW, '18:30'), '2026-12-09T01:30:00.000Z', '6:30 pm in Denver is 1:30 UTC the next day');
  assert.equal(tools.loggedAt('2026-07-01', NOW, '7:05'), '2026-07-01T13:05:00.000Z', 'summer time, one-digit hour');
  assert.equal(tools.loggedAt('2026-12-08', NOW, ''), NOW.toISOString(), 'an empty time is no time');
  for (const bad of ['24:00', '18:60', '6pm', '18:3']) {
    assert.throws(() => tools.loggedAt('2026-12-08', NOW, bad), /24-hour Denver time/, bad);
  }

  const { ctx, db } = world();
  await run('log_quick_food', { description: 'Burger', calories: 740, time: '18:30', planned: true }, ctx);
  assert.deepEqual([db.writes.at(-1).row.logged_at, db.writes.at(-1).row.is_planned], ['2026-12-09T01:30:00.000Z', true]);
  await run('log_food', { food_id: 'f1', date: '2026-12-07', time: '08:15' }, ctx);
  assert.equal(db.writes.at(-1).row.logged_at, '2026-12-07T15:15:00.000Z');
  await assert.rejects(run('log_food', { food_id: 'f1', time: 'dinner' }, ctx), /24-hour Denver time/);
  assert.equal(db.writes.length, 2, 'a refused time writes nothing');
});

test('update_food_entry: only what is given changes, numbers set as given', async () => {
  const { ctx, tables, db } = world();
  const r = await run('update_food_entry', { id: 'd', description: 'Hickory BBQ Bacon Burger', calories: 740, protein_g: 39 }, ctx);
  const row = tables.food_log.find((e) => e.id === 'd');
  assert.deepEqual([row.description, row.calories, row.protein_g, row.carbs_g, row.fat_g, row.is_planned, row.logged_at],
    ['Hickory BBQ Bacon Burger', 740, 39, 50, 5, true, '2026-12-08T18:00:00.000Z']);
  assert.equal(row.updated_at, NOW.toISOString(), 'the sync cursor sees it');
  assert.deepEqual(Object.keys(db.writes.at(-1).patch).sort(), ['calories', 'description', 'protein_g', 'updated_at']);
  assert.match(r.changed, /Hickory BBQ Bacon Burger, 1 serving · 740 kcal · 39 g protein/);
  assert.deepEqual([r.date, r.time, r.planned, r.id], ['2026-12-08', '11:00', true, 'd']);
});

test('update_food_entry: a new amount scales the entry\'s own numbers, unknown kept unknown, then given numbers win', async () => {
  const { ctx, tables } = world();
  await run('update_food_entry', { id: 'b', quantity: 0.5 }, ctx);
  const b = tables.food_log.find((e) => e.id === 'b');
  assert.deepEqual([b.quantity, b.calories, b.protein_g, b.carbs_g, b.sodium_mg], [0.5, 100, null, 25, null]);

  await run('update_food_entry', { id: 'a', quantity: 2, calories: 550 }, ctx);
  const a = tables.food_log.find((e) => e.id === 'a');
  assert.deepEqual([a.quantity, a.calories, a.protein_g], [2, 550, 20], 'scaled, then the calories given');

  tables.food_log.push(entry('z', '2026-12-08T14:00:00.000Z', { quantity: 0 }));
  await assert.rejects(run('update_food_entry', { id: 'z', quantity: 1 }, ctx), /no amount to scale from/);
  await assert.rejects(run('update_food_entry', { id: 'a', quantity: 0 }, ctx), /more than 0/);
});

test('update_food_entry: a new day keeps the time, a new time keeps the day, and planned flips', async () => {
  const { ctx, tables } = world();
  const at = () => tables.food_log.find((e) => e.id === 'd').logged_at;
  await run('update_food_entry', { id: 'd', time: '18:30' }, ctx);
  assert.equal(at(), '2026-12-09T01:30:00.000Z', '6:30 pm on the 8th');
  await run('update_food_entry', { id: 'd', date: '2026-12-10' }, ctx);
  assert.equal(at(), '2026-12-11T01:30:00.000Z', 'still 6:30 pm, on the 10th');
  await run('update_food_entry', { id: 'd', date: '2026-12-11', time: '07:00' }, ctx);
  assert.equal(at(), '2026-12-11T14:00:00.000Z');
  await run('update_food_entry', { id: 'd', planned: false }, ctx);
  assert.equal(tables.food_log.find((e) => e.id === 'd').is_planned, false, 'eaten now');
  await run('update_food_entry', { id: 'c', time: '21:00' }, ctx);
  assert.equal(tables.food_log.find((e) => e.id === 'c').logged_at, '2026-12-08T04:00:00.000Z', 'yesterday\'s entry stays on the 7th, not today');
});

test('update_food_entry: only your own, not a removed one, and nonsense refused before anything is written', async () => {
  const { ctx, db } = world();
  await assert.rejects(run('update_food_entry', { id: 'h', calories: 1 }, ctx), /Only your own/);
  await assert.rejects(run('update_food_entry', { id: 'e', calories: 1 }, ctx), /No entry with that id/);
  await assert.rejects(run('update_food_entry', { id: 'nope', calories: 1 }, ctx), /No entry with that id/);
  await assert.rejects(run('update_food_entry', { id: 'a' }, ctx), /Nothing to change/);
  await assert.rejects(run('update_food_entry', { id: 'a', fat_g: -1 }, ctx), /fat_g must be a number/);
  await assert.rejects(run('update_food_entry', { id: 'a', description: '   ' }, ctx), /What is it called/);
  await assert.rejects(run('update_food_entry', { id: 'a', time: '25:00' }, ctx), /24-hour Denver time/);
  await assert.rejects(run('update_food_entry', { id: 'a', date: 'tomorrow' }, ctx), /must look like/);
  assert.equal(db.writes.length, 0);
});

test('log_weight: pounds, today unless told, nonsense refused', async () => {
  const { ctx, db } = world();
  await run('log_weight', { weight_lb: 180.25 }, ctx);
  const row = db.writes.at(-1).row;
  assert.deepEqual([row.weight_lb, row.measured_at, row.owner_email], [180.3, NOW.toISOString(), ME]);
  await assert.rejects(run('log_weight', { weight_lb: 1800 }, ctx), /body weight in pounds/);
});

test('remove_food_entry: soft, and only your own', async () => {
  const { ctx, tables, db } = world();
  const r = await run('remove_food_entry', { id: 'a' }, ctx);
  assert.equal(r.removed, 'Oats');
  assert.equal(tables.food_log.find((e) => e.id === 'a').deleted_at, NOW.toISOString(), 'kept, marked deleted');
  await assert.rejects(run('remove_food_entry', { id: 'h' }, ctx), /Only your own/);
  await assert.rejects(run('remove_food_entry', { id: 'a' }, ctx), /No entry with that id/, 'already removed');
  assert.equal(db.writes.filter((w) => w.kind === 'update').length, 1);
});

// ---- the protocol ----------------------------------------------------------------------------

test('initialize agrees a protocol version, and a notification gets no reply', async () => {
  const { ctx } = world();
  const r = await mcp.answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, ctx);
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.deepEqual(r.result.serverInfo.name, 'plates');
  const newer = await mcp.answer({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }, ctx);
  assert.equal(newer.result.protocolVersion, mcp.VERSIONS[0]);
  assert.equal(await mcp.answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx), null);
});

test('tools/list names every tool, reads marked read-only and writes not', async () => {
  const { ctx } = world();
  const { result } = await mcp.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, ctx);
  const byName = Object.fromEntries(result.tools.map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(byName).sort(), ['get_day', 'get_exercise_history', 'get_food_history', 'get_goals',
    'get_weight', 'get_workouts', 'list_people', 'log_food', 'log_found_food', 'log_quick_food', 'log_weight', 'look_up_food',
    'remove_food_entry', 'search_foods', 'update_food_entry']);
  for (const t of result.tools) {
    assert.equal(t.annotations.readOnlyHint, !/^(log|remove|update)_/.test(t.name), t.name);
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.run, undefined, 'the code itself isn\'t sent');
  }
  assert.equal(byName.remove_food_entry.annotations.destructiveHint, true);
});

test('tools/call: a result as text, a refusal as an error Claude can read, a fault named', async () => {
  const { ctx } = world();
  const okay = await mcp.answer({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_weight', arguments: {} } }, ctx);
  assert.equal(JSON.parse(okay.result.content[0].text).goal_lb, 165);
  const refused = await mcp.answer({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'log_weight', arguments: { weight_lb: 5 } } }, ctx);
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /body weight in pounds/);

  const broken = world();
  const failing = { ...broken.ctx, db: fakeDb(broken.tables, { refuse: (t, op) => t === 'food_log' && op.kind === 'insert' }) };
  const r = await mcp.answer({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'log_quick_food', arguments: { description: 'x', calories: 1 } } }, failing);
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /Plates couldn't do that: refused by the database/);

  const missing = await mcp.answer({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'drop_tables' } }, ctx);
  assert.equal(missing.error.code, -32602);
  assert.equal((await mcp.answer({ jsonrpc: '2.0', id: 5, method: 'resources/list' }, ctx)).error.code, -32601);
  assert.equal((await mcp.answer({ id: 6, method: 'ping' }, ctx)).error.code, -32600);
});

test('a batch gets a batch back, without replies to its notifications', async () => {
  const { ctx } = world();
  const r = await mcp.answerBody([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 7, method: 'ping' },
  ], ctx);
  assert.deepEqual(r, [{ jsonrpc: '2.0', id: 7, result: {} }]);
});

// ---- signing in ------------------------------------------------------------------------------

const RESOURCE = 'https://ref.supabase.co/functions/v1/plates-mcp';
function deps(who) {
  const { db } = world();
  return {
    resource: RESOURCE,
    issuer: 'https://ref.supabase.co/auth/v1',
    connect: async (token) => (token === 'good' ? { db, me: ME, now: NOW, member: true }
      : token === 'stranger' ? { db, me: 'x@y.z', member: false } : null),
  };
}
const post = (body, token) => new Request(RESOURCE, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('no sign-in: a 401 that tells Claude where to sign in', async () => {
  for (const token of [undefined, 'forged']) {
    const res = await http.handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, token), deps());
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('WWW-Authenticate'), `Bearer resource_metadata="${RESOURCE}/.well-known/oauth-protected-resource"`);
  }
  const meta = await http.handle(new Request(`${RESOURCE}/.well-known/oauth-protected-resource`), deps());
  assert.deepEqual(await meta.json(), {
    resource: RESOURCE, authorization_servers: ['https://ref.supabase.co/auth/v1'],
    bearer_methods_supported: ['header'], resource_name: 'Plates',
  });
});

test('signed in but not a member: refused before anything is read', async () => {
  const res = await http.handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_day' } }, 'stranger'), deps());
  assert.equal(res.status, 403);
});

test('a member gets answers; a notification gets 202; GET and bad JSON are turned away', async () => {
  const res = await http.handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_goals', arguments: {} } }, 'good'), deps());
  assert.equal(res.status, 200);
  assert.equal(JSON.parse((await res.json()).result.content[0].text).current.phase, 'cut');
  assert.equal((await http.handle(post({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'good'), deps())).status, 202);
  assert.equal((await http.handle(new Request(RESOURCE, { method: 'GET' }), deps())).status, 405);
  assert.equal((await http.handle(post('{nope', 'good'), deps())).status, 400);
  assert.equal((await http.handle(new Request(RESOURCE, { method: 'OPTIONS' }), deps())).status, 204);
});

// ---- looking a food up, as the app's search does ---------------------------------------------

const usda = (name, extra = {}) => ({
  draft: { external_id: '1', barcode: null, name, brand: null, serving_qty: 1, serving_unit: 'serving', basis: '1 cup (170 g)',
    serving_size: 170, serving_size_unit: 'g', calories: 310, protein_g: 17, carbs_g: 55, fat_g: 5, fiber_g: null, sodium_mg: 540,
    source: 'usda', ...extra },
  dataType: 'Branded', missing: [],
});
const fatsecret = (name, extra = {}) => ({
  draft: { external_id: '9', barcode: null, name, brand: 'Goodles', serving_qty: 1, serving_unit: 'serving', basis: '1 serving',
    calories: 300, protein_g: 16, carbs_g: 50, fat_g: 5, source: 'fatsecret', ...extra },
  dataType: 'FatSecret brand', missing: [],
});
const offProduct = (name, extra = {}) => ({
  code: '0850031990012', product_name: name, brands: 'Great Value',
  nutriments: { 'energy-kcal_100g': 60, proteins_100g: 3, carbohydrates_100g: 12, fat_100g: 0.5 }, ...extra,
});

/** A lookup-usda that answers with `answer` and remembers what it was asked. */
function lookupWith(answer) {
  const asked = [];
  return { asked, lookup: async (body) => { asked.push(body); return answer; } };
}

test('look_up_food: USDA, then FatSecret, then Open Food Facts, each product once', async () => {
  const { ctx } = world();
  const { asked, lookup } = lookupWith({
    results: [usda('Cheddar Mac', { brand: 'Goodles' }), usda('No Calories', { calories: null })],
    fatsecret: [fatsecret('cheddar mac'), fatsecret('Twist My Parm')],
    off: [offProduct('Mixed Vegetables'), offProduct('', { generic_name: '' })],
  });
  const r = await run('look_up_food', { query: '  goodles   mac ' }, { ...ctx, lookup });
  assert.deepEqual(asked, [{ query: 'goodles mac' }]);
  assert.deepEqual(r.results.map((x) => [x.food, x.source]), [
    ['Cheddar Mac · Goodles', 'Branded'],
    ['Twist My Parm · Goodles', 'FatSecret brand'],
    ['Mixed Vegetables · Great Value', 'Open Food Facts'],
  ], 'the same name and brand from FatSecret is dropped; no calories and no name are dropped');
  const mac = r.results[0];
  assert.equal(mac.serving, '1 cup (170 g)');
  assert.equal(mac.serving_weighs, '170 g');
  assert.deepEqual(mac.per_serving, { calories: 310, protein_g: 17, carbs_g: 55, fat_g: 5, fiber_g: null });
  assert.equal(mac.found.sodium_mg, 540, 'every nutrient the label has goes to the saved food');
  assert.equal('fiber_g' in mac.found, false, 'an unknown figure is left out, not sent as 0');
  assert.equal('external_id' in mac.found, false, 'plates.foods has no such column');
  assert.equal(mac.found.source, 'usda');
  assert.equal(r.results[2].found.source, 'off');
  assert.equal(r.results[2].found.barcode, '0850031990012');
});

test('look_up_food: a barcode alone is sent, 8 by default and 20 at most', async () => {
  const { ctx } = world();
  const many = Array.from({ length: 30 }, (_, i) => usda(`Food ${i}`));
  const { asked, lookup } = lookupWith({ results: many });
  assert.equal((await run('look_up_food', { barcode: '0 12345-67890 5', query: 'ignored' }, { ...ctx, lookup })).results.length, 8);
  assert.deepEqual(asked[0], { barcode: '012345678905' });
  assert.equal((await run('look_up_food', { query: 'food', limit: 50 }, { ...ctx, lookup })).results.length, 20);
  assert.equal((await run('look_up_food', { query: 'food', limit: 3 }, { ...ctx, lookup })).results.length, 3);
});

test('look_up_food: nothing found, the databases down, or nothing asked', async () => {
  const { ctx } = world();
  const none = await run('look_up_food', { query: 'zzz' }, { ...ctx, ...lookupWith({ results: [], fatsecret: [], off: [] }) });
  assert.deepEqual(none.results, []);
  assert.match(none.note, /Nothing found.*log_quick_food/);
  const down = await run('look_up_food', { query: 'zzz' }, { ...ctx, ...lookupWith({ error: 'USDA 503' }) });
  assert.match(down.note, /didn't answer \(USDA 503\)/);
  await assert.rejects(run('look_up_food', { query: ' ', barcode: 'abc' }, { ...ctx, ...lookupWith({}) }), /Give a name or a barcode/);
  await assert.rejects(run('look_up_food', { query: 'x' }, ctx), /food lookup isn't available/);
});

test('log_found_food: saved as your food, as the app saves one, then logged from it', async () => {
  const { ctx, tables } = world();
  tables.foods.push(food('nobc', { name: 'Plain Rice', barcode: null }));
  const { results } = await run('look_up_food', { query: 'mac' }, { ...ctx, ...lookupWith({ results: [usda('Cheddar Mac', { brand: 'Goodles' })] }) });
  const r = await run('log_found_food', { found: results[0].found, grams: 85 }, ctx);
  const saved = tables.foods.find((f) => f.id === r.food_id);
  assert.equal(r.saved_as_new_food, true, 'no barcode is not the same barcode as a food without one');
  assert.equal(saved.owner_email, ME);
  assert.equal(saved.name, 'Cheddar Mac');
  assert.equal(saved.brand, 'Goodles');
  assert.equal(saved.source, 'usda');
  assert.equal(saved.serving_size, 170);
  assert.equal(saved.sodium_mg, 540);
  assert.equal(saved.fiber_g, null);
  assert.equal(saved.barcode, null);
  assert.equal(saved.updated_at, NOW.toISOString());
  const logged = tables.food_log.find((e) => e.id === r.id);
  assert.equal(logged.food_id, saved.id);
  assert.equal(logged.owner_email, ME);
  assert.equal(logged.quantity, 0.5, '85 g of a 170 g serving');
  assert.equal(logged.calories, 155);
  assert.equal(logged.sodium_mg, 270);
  assert.equal(logged.fiber_g, null);
  assert.equal(logged.description, 'Cheddar Mac · Goodles');
  assert.match(r.logged, /155 kcal/);
});

test('log_found_food: a food you already have is used, by name and brand or by barcode', async () => {
  const { ctx, tables } = world();
  const mac = { name: 'Cheddar Mac', brand: 'Goodles', serving_qty: 1, serving_unit: 'serving', calories: 310, source: 'usda' };
  const first = await run('log_found_food', { found: mac }, ctx);
  const again = await run('log_found_food', { found: { ...mac, name: 'CHEDDAR MAC ', brand: 'goodles', calories: 999 } }, ctx);
  assert.equal(again.food_id, first.food_id);
  assert.equal(again.saved_as_new_food, false);
  assert.equal(tables.food_log.find((e) => e.id === again.id).calories, 310, 'logged from the food you have');
  assert.equal(tables.foods.filter((f) => /cheddar mac/i.test(f.name)).length, 1);

  tables.foods.push(food('bc', { name: 'Veggies', barcode: '0850031990012' }));
  const byCode = await run('log_found_food', { found: { ...mac, name: 'Mixed Vegetables', brand: 'Great Value', barcode: '0850031990012', source: 'off' } }, ctx);
  assert.equal(byCode.food_id, 'bc');
});

test('log_found_food: someone else\'s food or a deleted one is not yours to reuse', async () => {
  const { ctx, tables } = world();
  const r = await run('log_found_food', { found: { name: 'Creamy Yogurt', serving_qty: 1, serving_unit: 'cup', calories: 100, source: 'fatsecret' } }, ctx);
  assert.equal(r.saved_as_new_food, true, 'f3 is hers');
  const old = await run('log_found_food', { found: { name: 'Old Yogurt', serving_qty: 1, serving_unit: 'cup', calories: 100, source: 'fatsecret' } }, ctx);
  assert.notEqual(old.food_id, 'f4', 'f4 was deleted');
  tables.foods.push(food('herbc', { owner_email: HER, name: 'Beans', barcode: '111' }));
  const code = await run('log_found_food', { found: { name: 'Black Beans', barcode: '111', serving_qty: 1, serving_unit: 'cup', calories: 100, source: 'off' } }, ctx);
  assert.notEqual(code.food_id, 'herbc');
});

test('log_found_food: what it refuses, and nothing saved when it does', async () => {
  const { ctx, tables } = world();
  const ok = { name: 'Thing', serving_qty: 1, serving_unit: 'serving', calories: 100, source: 'usda' };
  const before = tables.foods.length;
  for (const [found, why] of [
    [undefined, /found must be/],
    [[ok], /found must be/],
    [{ ...ok, name: '  ' }, /no name/],
    [{ ...ok, serving_qty: 0 }, /no serving/],
    [{ ...ok, serving_unit: '' }, /no serving/],
    [{ ...ok, calories: null }, /no calories/],
    [{ ...ok, protein_g: -1 }, /found.protein_g must be a number/],
    [{ ...ok, fat_g: 'lots' }, /found.fat_g must be a number/],
    [{ ...ok, source: 'manual' }, /isn't from look_up_food/],
  ]) {
    await assert.rejects(run('log_found_food', { found }, ctx), why, JSON.stringify(found));
  }
  await assert.rejects(run('log_found_food', { found: ok, quantity: 1, grams: 5 }, ctx), /not both/);
  await assert.rejects(run('log_found_food', { found: ok, date: 'Tuesday' }, ctx), /must look like/);
  await assert.rejects(run('log_found_food', { found: ok, time: 'lunch' }, ctx), /24-hour Denver time/);
  assert.equal(tables.foods.length, before);
});

test('log_found_food: the amount, day, time and plan work as log_food\'s', async () => {
  const { ctx, tables } = world();
  const r = await run('log_found_food', { found: { name: 'Bar', serving_qty: 1, serving_unit: 'bar', calories: 200, protein_g: 20, source: 'off' },
    quantity: 2, date: '2026-12-07', time: '08:15', planned: true }, ctx);
  const e = tables.food_log.find((x) => x.id === r.id);
  assert.equal(e.calories, 400);
  assert.equal(e.logged_at, '2026-12-07T15:15:00.000Z');
  assert.equal(e.is_planned, true);
  assert.equal(r.date, '2026-12-07');
});

test('the connector tells Claude to look a food up first and ask when unsure', () => {
  assert.match(mcp.INSTRUCTIONS, /search_foods.*then look_up_food/);
  assert.match(mcp.INSTRUCTIONS, /show the closest few and ask/);
  const by = Object.fromEntries(tools.TOOLS.map((t) => [t.name, t.description]));
  assert.match(by.look_up_food, /ask which before logging/);
  assert.match(by.log_quick_food, /neither search_foods nor look_up_food finds it/);
});

test('a member\'s lookup reaches the tools over HTTP', async () => {
  const { db } = world();
  const { asked, lookup } = lookupWith({ results: [usda('Cheddar Mac')] });
  const d = { ...deps(), connect: async () => ({ db, me: ME, now: NOW, member: true, lookup }) };
  const res = await http.handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look_up_food', arguments: { query: 'mac' } } }, 'good'), d);
  assert.equal(JSON.parse((await res.json()).result.content[0].text).results[0].food, 'Cheddar Mac');
  assert.equal(asked.length, 1);
});
