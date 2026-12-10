/**
 * Words and boxes on screen that said the wrong thing: "1 entries", a copy to
 * 500 days typed into a box meant for 1–14, and a stats card that threw when
 * there was no best week to show.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const food = await import('../docs/js/food.js');
const local = await import('../docs/js/local.js');
const ME = 'me@example.com';
navigator.onLine = false;

const docs = (p) => fileURLToPath(new URL(`../docs/${p}`, import.meta.url));
const live = async (t) => (await local.all(t)).filter((r) => !r.deleted_at);

/**
 * A count put straight in front of a plural noun prints "1 entries" when it
 * is one; stats.count(n, singular) is the way. Shipped more than four times,
 * so this reads every template rather than trusting each screen's test.
 * "2 of 3 sets" is fine at one ("1 of 3 sets"), and the few listed below
 * can't be one where they are.
 */
const NOUNS = 'entries|exercises|sessions|items|sets|days|foods|meals|recipes|weeks|reps|portions|workouts|routines|readings|changes|lines|photos|messages';
const CANNOT_BE_ONE = [
  'Updated ${updated.length} foods',          // the one-food case is its own message
  '`${left} changes haven’t`',                 // ditto
  '`${days} days ago`',                        // 14 or more
  '`${rows.length} times`',                    // only for a series of two or more
  'last ${muscleSets.weeks} weeks',            // a fixed span of weeks
  '${muscleSets.high} sets',                   // a fixed range, 10–20
  '${t.points} readings over',                 // a trend needs three or more
  '${range.low}–${range.high} reps',           // the top is above the bottom, so two or more
];

test('no count is written straight before a plural noun', async () => {
  const files = ['index.html', ...(await readdir(docs('js'))).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
  const bad = [];
  for (const f of files) {
    const lines = (await readFile(docs(f), 'utf8')).split('\n');
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line) || CANNOT_BE_ONE.some((ok) => line.includes(ok))) return;
      for (const m of line.matchAll(new RegExp(`(of (the )?)?\\$\\{[^}]*\\} (${NOUNS})\\b`, 'g'))) {
        if (!m[1]) bad.push(`${f}:${i + 1}  ${m[0]}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});

test('the toasts that count say one in the singular', async () => {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('ui').viewDate = food.toDateOnly(new Date());
  const oats = await local.save('foods', { name: 'Oats', serving_qty: 1, serving_unit: 'serving', calories: 150 }, ME);
  await food.logFood({ food: oats, quantity: 1, unit: 'serving', ownerEmail: ME, date: Alpine.store('ui').date });
  await Alpine.store('data').refreshCore();
  const t = Alpine.reactive(components.todayPage());
  t.copyCount = 1; t.openPrep('copy');
  await t.copyForward();
  assert.equal(Alpine.store('ui').toast, 'Copied 1 entry to 1 day');
});

for (const [typed, days] of [['', 1], [0, 1], [500, 14], [2.6, 3], [-4, 1]]) {
  test(`copying forward with ${JSON.stringify(typed)} typed in the box copies to ${days} day(s)`, async () => {
    await local.wipe();
    Alpine.store('auth').session = { user: { email: ME } };
    Alpine.store('ui').viewDate = food.toDateOnly(new Date());
    const oats = await local.save('foods', { name: 'Oats', serving_qty: 1, serving_unit: 'serving', calories: 150 }, ME);
    await food.logFood({ food: oats, quantity: 1, unit: 'serving', ownerEmail: ME, date: Alpine.store('ui').date });
    await Alpine.store('data').refreshCore();
    const t = Alpine.reactive(components.todayPage());
    t.copyCount = typed; t.openPrep('copy');
    await t.copyForward();
    assert.equal((await live('food_log')).length, 1 + days);
    assert.equal(t.copyCount, days, 'the box shows what was done');
  });
}

test('the best-week card does not throw when there is no best week', async () => {
  // x-show hides the card, but Alpine still evaluates its x-text, and a throw
  // there is an error on every render of Stats for anyone with no full week.
  const html = await readFile(docs('index.html'), 'utf8');
  const exprs = [...html.matchAll(/x-text="([^"]*volumeStats[^"]*\.best\.[^"]*)"/g)].map((m) => m[1]);
  assert.ok(exprs.length >= 2, 'found the card');
  for (const e of exprs) {
    const run = Function('volumeStats', 'thousands', 'weekOf', `return ${e}`);
    assert.doesNotThrow(() => run({ best: null }, String, String), e);
  }
});
