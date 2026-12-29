/**
 * food.js — food domain logic.
 *
 * Everything here works off arrays already loaded from IndexedDB. Nothing in
 * this file touches the network, because nothing in the logging path is allowed
 * to: that is the whole reason the app exists in this shape.
 */

import * as local from './local.js';
import * as sync from './sync.js';

/**
 * Every nutrient carried on a food and frozen onto an entry.
 *
 * One list, because it is the seam everything else hangs off: scaleMacros
 * scales it, sumTotals adds it, emptyTotals shapes it and logFood spreads it
 * onto the row. Adding a nutrient here gives it all of that — and requires a
 * matching column on plates.foods *and* plates.food_log, or the outbox jams on
 * the first push with a column PostgREST has never heard of.
 *
 * The first six are what Today shows. The rest exist so a food can print a real
 * nutrition label, and are null far more often than not.
 */
export const MACROS = [
  'calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg',
  'saturated_fat_g', 'trans_fat_g', 'cholesterol_mg',
  'sugars_g', 'added_sugars_g',
  'vitamin_d_mcg', 'calcium_mg', 'iron_mg', 'potassium_mg',
  'vitamin_a_mcg', 'vitamin_c_mg', 'vitamin_b12_mcg', 'magnesium_mg', 'zinc_mg',
];

/**
 * The label itself, in the order a label prints it.
 *
 * `indent` is how far under its parent a row sits — saturated fat beneath total
 * fat, added sugars beneath total sugars. `dv` is the FDA daily value used for
 * the percentage; the two rows without one (trans fat, total sugars) have no
 * established value and a label leaves their percentage column blank rather
 * than inventing one.
 */
export const LABEL_ROWS = [
  { key: 'fat_g',           name: 'Total Fat',          unit: 'g',   dv: 78,   indent: 0, bold: true },
  { key: 'saturated_fat_g', name: 'Saturated Fat',      unit: 'g',   dv: 20,   indent: 1 },
  { key: 'trans_fat_g',     name: 'Trans Fat',          unit: 'g',   dv: null, indent: 1 },
  { key: 'cholesterol_mg',  name: 'Cholesterol',        unit: 'mg',  dv: 300,  indent: 0, bold: true },
  { key: 'sodium_mg',       name: 'Sodium',             unit: 'mg',  dv: 2300, indent: 0, bold: true },
  { key: 'carbs_g',         name: 'Total Carbohydrate', unit: 'g',   dv: 275,  indent: 0, bold: true },
  { key: 'fiber_g',         name: 'Dietary Fiber',      unit: 'g',   dv: 28,   indent: 1 },
  { key: 'sugars_g',        name: 'Total Sugars',       unit: 'g',   dv: null, indent: 1 },
  { key: 'added_sugars_g',  name: 'Added Sugars',       unit: 'g',   dv: 50,   indent: 2 },
  { key: 'protein_g',       name: 'Protein',            unit: 'g',   dv: null, indent: 0, bold: true },
];

/** Printed below the rule, in their own block, as a label does. */
export const LABEL_MICROS = [
  { key: 'vitamin_d_mcg', name: 'Vitamin D', unit: 'mcg', dv: 20 },
  { key: 'calcium_mg',    name: 'Calcium',   unit: 'mg',  dv: 1300 },
  { key: 'iron_mg',       name: 'Iron',      unit: 'mg',  dv: 18 },
  { key: 'potassium_mg',  name: 'Potassium', unit: 'mg',  dv: 4700 },
  // Optional on a US label, so blank far more often than the four above; they
  // print in the FDA's order for voluntary nutrients, against its daily values.
  { key: 'vitamin_a_mcg',   name: 'Vitamin A',   unit: 'mcg', dv: 900 },
  { key: 'vitamin_c_mg',    name: 'Vitamin C',   unit: 'mg',  dv: 90 },
  { key: 'vitamin_b12_mcg', name: 'Vitamin B12', unit: 'mcg', dv: 2.4 },
  { key: 'magnesium_mg',    name: 'Magnesium',   unit: 'mg',  dv: 420 },
  { key: 'zinc_mg',         name: 'Zinc',        unit: 'mg',  dv: 11 },
];

/**
 * One label row, ready to print. Null stays null all the way through: a product
 * that never reported its potassium is blank on the label, which is a different
 * statement from zero.
 */
export function labelRow(row, macros) {
  const raw = macros?.[row.key];
  const value = raw === null || raw === undefined || raw === '' ? null : Number(raw);
  const known = value !== null && Number.isFinite(value);

  return {
    ...row,
    value: known ? value : null,
    amount: known ? `${round(value, 1)}${row.unit}` : null,
    percent: known && row.dv ? Math.round((value / row.dv) * 100) : null,
  };
}

/** The whole panel, for a food or for an entry's frozen snapshot. */
export function nutritionLabel(macros) {
  const rows = LABEL_ROWS.map((r) => labelRow(r, macros));
  const micros = LABEL_MICROS.map((r) => labelRow(r, macros));
  const calories = Number(macros?.calories);

  // Only the lines the source actually published. Printing the rest as dashes
  // was why the label had to be hidden for ordinary foods: ten blanks under a
  // "Nutrition Facts" heading is worse than no heading. Omit them and a food
  // carrying just the basics still gets a real, if short, label.
  const printedRows = rows.filter((r) => r.value !== null);
  const printedMicros = micros.filter((r) => r.value !== null);

  return {
    calories: Number.isFinite(calories) ? Math.round(calories) : null,
    rows,
    micros,
    printedRows,
    printedMicros,
    // Anything at all worth printing — which is the question the UI actually
    // has, now that blank rows no longer take up space.
    hasAny: printedRows.length > 0 || printedMicros.length > 0
      || Number.isFinite(calories),
    // Whether there is anything below the six Today already shows. Kept because
    // it is a different question: "is this label worth more than the macro row
    // above it", which is not the same as "is there a label at all".
    hasDetail: [...rows, ...micros].some(
      (r) => r.value !== null && !['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg'].includes(r.key),
    ),
  };
}

// ---- dates -----------------------------------------------------------------

/** Local-midnight bounds for a day, so "today" means the user's today. */
export function dayBounds(date = new Date()) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export function isSameDay(iso, date = new Date()) {
  const { start, end } = dayBounds(date);
  const t = new Date(iso).getTime();
  return t >= start.getTime() && t < end.getTime();
}

/**
 * Which meal you're logging, inferred from the clock so it never has to be
 * picked. Boundaries are deliberately generous — a late breakfast is still
 * breakfast.
 */
export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

export function toDateOnly(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function fromDateOnly(iso) {
  return new Date(`${iso}T00:00:00`);   // parsed as local, not UTC
}

export function dayLabel(date, now = new Date()) {
  const diff = Math.round((dayBounds(date).start - dayBounds(now).start) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === -1) return 'Yesterday';
  if (diff === 1) return 'Tomorrow';
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function isFuture(date, now = new Date()) {
  return dayBounds(date).start > dayBounds(now).start;
}

/**
 * When to stamp an entry: the day you are logging to, at the time you logged it.
 *
 * Used to be the nominal hour of a guessed meal, which put every entry added to
 * another day at the same instant and left the day in no particular order. The
 * clock is the honest answer and it sorts: things added later come later.
 */
export function timestampFor(date, now = new Date()) {
  if (dayBounds(date).start.getTime() === dayBounds(now).start.getTime()) return now;

  const at = new Date(date);
  at.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), 0);
  return at;
}

// ---- goals -----------------------------------------------------------------

/** The goal whose date window contains `date` — the latest one that qualifies. */
export function currentGoal(goals, ownerEmail, date = new Date()) {
  const day = toDateOnly(date);
  return goals
    .filter((g) => g.owner_email === ownerEmail && !g.deleted_at)
    .filter((g) => g.starts_on <= day && (!g.ends_on || g.ends_on >= day))
    .sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1))[0] ?? null;
}

// ---- totals ----------------------------------------------------------------

export function emptyTotals() {
  return Object.fromEntries(MACROS.map((m) => [m, 0]));
}

export function sumTotals(entries) {
  const totals = emptyTotals();
  for (const e of entries) {
    for (const m of MACROS) totals[m] += Number(e[m]) || 0;
  }
  return totals;
}

// ---- complete days -----------------------------------------------------------
//
// A day's entries only prove something was logged, not that everything was.
// Averages built on half-logged days read as eating less than reality, so a day
// earns its way into the numbers by being marked complete. Both answers are
// stored: "incomplete" is an answer, and must not be re-asked forever.

/** The live mark for a day, newest wins when two devices marked it offline. */
export function dayMarkFor(marks, ownerEmail, dayKey) {
  let found = null;
  for (const m of marks ?? []) {
    if (m.deleted_at || m.owner_email !== ownerEmail || m.day !== dayKey) continue;
    if (!found || m.updated_at > found.updated_at) found = m;
  }
  return found;
}

/** true, false, or null for never-reviewed. */
export function isComplete(marks, ownerEmail, dayKey) {
  return dayMarkFor(marks, ownerEmail, dayKey)?.complete ?? null;
}

// ---- the week strip ------------------------------------------------------------

/** Seven local-midnight dates ending on `end`: the strip on Today. */
export function sevenDaysTo(end) {
  const last = dayBounds(end).start;
  return Array.from({ length: 7 }, (_, i) => addDays(last, i - 6));
}

/**
 * The last day the strip shows, as a date key: today, while the day on screen
 * is one of the past seven; otherwise the day on screen itself, so going back
 * further (or ahead to a plan) moves the strip with you.
 */
export function stripEnd(viewKey, todayKey) {
  const oldest = toDateOnly(addDays(fromDateOnly(todayKey), -6));
  return viewKey > todayKey || viewKey < oldest ? viewKey : todayKey;
}

/**
 * One day measured against the goal that was in force on it: what was eaten,
 * the four targets (null where none is set), and the day's mark.
 */
export function dayAgainstGoal({ log, goals, marks }, ownerEmail, date) {
  const entries = entriesForDay(log, ownerEmail, date);
  const goal = currentGoal(goals, ownerEmail, date);
  const target = (key) => Number(goal?.[key]) || null;
  return {
    date,
    key: toDateOnly(date),
    logged: entries.length,
    mark: isComplete(marks, ownerEmail, toDateOnly(date)),
    totals: sumTotals(entries),
    targets: {
      calories: target('calorie_target'),
      protein_g: target('protein_target_g'),
      carbs_g: target('carbs_target_g'),
      fat_g: target('fat_target_g'),
    },
  };
}

/**
 * Where a day stands, for its chip and its mark in the strip:
 * complete | incomplete — the person's answer, which wins whenever there is one;
 * future — not happened yet; today — still going; unreviewed — logged but never
 * marked; empty — nothing logged.
 */
export function dayStatus(day, todayKey) {
  if (day.key > todayKey) return 'future';
  if (day.mark === true) return 'complete';
  if (day.mark === false) return 'incomplete';
  if (day.key === todayKey) return 'today';
  return day.logged ? 'unreviewed' : 'empty';
}

/**
 * The week's average share of each target, over the days marked complete.
 *
 * Only complete days count: an unmarked or incomplete day is a partial record,
 * and averaging it in reads as eating less than really happened. A macro with
 * no target on a day is left out of that day rather than counted as zero.
 * Each value is a whole percent, or null when no complete day had a target.
 */
export function completedAverages(days) {
  const done = days.filter((d) => d.mark === true && d.logged > 0);
  const average = (key) => {
    const shares = done.filter((d) => d.targets[key]).map((d) => d.totals[key] / d.targets[key]);
    return shares.length ? Math.round((shares.reduce((s, x) => s + x, 0) / shares.length) * 100) : null;
  };
  return {
    count: done.length,
    calories: average('calories'),
    protein_g: average('protein_g'),
    carbs_g: average('carbs_g'),
    fat_g: average('fat_g'),
  };
}

export async function setDayMark(marks, ownerEmail, dayKey, complete) {
  const existing = dayMarkFor(marks, ownerEmail, dayKey);
  const row = await local.save('day_marks', {
    id: existing?.id,
    day: dayKey,
    complete: Boolean(complete),
  }, ownerEmail);

  sync.nudge();
  return row;
}

/**
 * The day the logger should ask about: the most recent past day that has
 * entries but was never reviewed. Only the most recent — the point is a
 * one-tap question on opening the logger, not a backlog interrogation.
 */
export function reviewCandidate(log, marks, ownerEmail, now = new Date()) {
  const today = toDateOnly(now);

  let latest = null;
  for (const e of log ?? []) {
    if (e.owner_email !== ownerEmail || e.deleted_at) continue;
    const day = toDateOnly(new Date(e.logged_at));
    if (day >= today) continue;
    if (!latest || day > latest) latest = day;
  }

  if (!latest || isComplete(marks, ownerEmail, latest) !== null) return null;
  return latest;
}

/** How many days actually made it, and the run you are currently on. */
export function completeDayStats(marks, ownerEmail, now = new Date()) {
  const byDay = new Map();
  for (const m of marks ?? []) {
    if (m.deleted_at || m.owner_email !== ownerEmail) continue;
    const seen = byDay.get(m.day);
    if (!seen || m.updated_at > seen.updated_at) byDay.set(m.day, m);
  }

  let total = 0;
  for (const m of byDay.values()) if (m.complete) total += 1;

  // The streak may start today or yesterday — today being unreviewed yet must
  // not read as the streak having ended.
  let cursor = byDay.get(toDateOnly(now))?.complete
    ? fromDateOnly(toDateOnly(now))
    : addDays(fromDateOnly(toDateOnly(now)), -1);

  let streak = 0;
  while (byDay.get(toDateOnly(cursor))?.complete) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }

  return { total, streak };
}

/**
 * The whole nutrition label for a day of eating, summed across every entry.
 *
 * Null-preserving, unlike sumTotals: a nutrient no food reported stays null and
 * its line is omitted, because a day of foods that never mentioned potassium
 * has an unknown potassium, not zero. A line only some foods reported still
 * prints — an undercount beats a blank — and `partial` is true so the label
 * can say so instead of passing an undercount off as a total.
 */
function sumLabelLines(entries) {
  const sums = {};
  let partial = false;

  for (const key of MACROS) {
    let sum = null;
    let reported = 0;
    for (const e of entries ?? []) {
      const value = e[key];
      if (value === null || value === undefined || value === '') continue;
      const n = Number(value);
      if (!Number.isFinite(n)) continue;
      sum = (sum ?? 0) + n;
      reported += 1;
    }
    sums[key] = sum;
    if (sum !== null && reported < (entries?.length ?? 0)) partial = true;
  }

  // Number(null) is 0, so a day with nothing logged would otherwise print a
  // real-looking "Calories 0". Undefined keeps unknown meaning unknown.
  if (sums.calories === null) sums.calories = undefined;

  return { sums, partial };
}

export function dayNutritionLabel(entries) {
  const { sums, partial } = sumLabelLines(entries);
  return { ...nutritionLabel(sums), partial };
}

/**
 * The average logged day over a window, as a label.
 *
 * Averaged across the days that have entries, not the calendar window — three
 * unlogged days would otherwise quietly dilute everything by 40%, turning a
 * gap in the log into a claim about eating less. `loggedDays` is returned so
 * the card can say what the average is actually over.
 */
export function weeklyNutritionLabel(log, ownerEmail, { end = new Date(), days = 7, marks = null } = {}) {
  const entries = [];
  let loggedDays = 0;

  for (let i = 0; i < days; i++) {
    const date = addDays(end, -i);
    // With marks in hand, only days reviewed as complete may shape the average —
    // a half-logged day reads as eating less than reality.
    if (marks && isComplete(marks, ownerEmail, toDateOnly(date)) !== true) continue;
    const dayEntries = entriesForDay(log, ownerEmail, date);
    if (!dayEntries.length) continue;
    loggedDays += 1;
    entries.push(...dayEntries);
  }

  const { sums, partial } = sumLabelLines(entries);
  if (loggedDays > 1) {
    for (const key of Object.keys(sums)) {
      if (sums[key] != null) sums[key] /= loggedDays;
    }
  }

  return { ...nutritionLabel(sums), partial, loggedDays, entries };
}

/**
 * Who put the number there: every entry's share of one label line, largest
 * first, for the sheet behind a tapped row on the day's label.
 *
 * Zero is a share — a food that reported 0 mg sodium answered the question —
 * while an entry that never reported the line is counted, not listed: the sheet
 * says "3 foods didn't report this" instead of pretending they contributed
 * nothing.
 */
export function nutrientContributions(entries, key) {
  const items = [];
  let unreported = 0;

  for (const e of entries ?? []) {
    const raw = e[key];
    const value = raw === null || raw === undefined || raw === '' ? null : Number(raw);
    if (value === null || !Number.isFinite(value)) {
      unreported += 1;
      continue;
    }
    items.push({ id: e.id, description: e.description, quantity: e.quantity, unit: e.unit, value });
  }

  items.sort((a, b) => b.value - a.value);
  return { items, unreported };
}

/**
 * Who put the number on the weekly label: each food's share of the average
 * complete day, largest first. The same food eaten on three days is one line,
 * which is the question the week answers: what did most of it. A food is its
 * food id, or its name when it has none (a quick add), and `times` says how
 * often it was eaten. Each line is its week's sum over the days averaged, so
 * the lines add up to the label. Entries that never reported the line are
 * counted, not listed, as on the day's sheet.
 */
export function weekContributions(entries, key, days) {
  const groups = new Map();
  let unreported = 0;

  for (const e of entries ?? []) {
    const raw = e[key];
    const value = raw === null || raw === undefined || raw === '' ? null : Number(raw);
    if (value === null || !Number.isFinite(value)) {
      unreported += 1;
      continue;
    }
    const id = e.food_id ?? `name:${String(e.description ?? '').trim().toLowerCase()}`;
    const group = groups.get(id) ?? { id, description: e.description, sum: 0, times: 0 };
    group.sum += value;
    group.times += 1;
    groups.set(id, group);
  }

  const per = Math.max(1, days || 0);
  const items = [...groups.values()]
    .map(({ id, description, sum, times }) => ({ id, description, value: sum / per, times }))
    .sort((a, b) => b.value - a.value);
  return { items, unreported };
}

/**
 * Entries for one day, oldest first, grouped ready for the Today screen.
 *
 * Eaten only. Planned entries are excluded HERE, at the funnel every actual
 * surface drinks from — the day's label, the weekly average, the calorie
 * chart, day copies, the logged-today count — so a plan can never inflate a
 * number that claims to describe what was eaten.
 */
export function entriesForDay(log, ownerEmail, date = new Date()) {
  return onDay(log, ownerEmail, date).filter((e) => !e.is_planned);
}

/** The day's plan: entries added to see how they stack, not yet eaten. */
export function plannedForDay(log, ownerEmail, date = new Date()) {
  return onDay(log, ownerEmail, date).filter((e) => e.is_planned);
}

/**
 * The log sorted into days once, per log list.
 *
 * Every day's entries used to be found by checking the whole log, making two
 * dates for each entry checked. Today and Stats ask for dozens of days on each
 * render, so with years of history brought in from Samsung (9,500 entries)
 * opening Stats took eleven seconds. The log is never changed in place, only
 * replaced on each refresh, so a list seen before has the same days.
 */
const byDay = new WeakMap();

function onDay(log, ownerEmail, date) {
  let days = byDay.get(log);
  if (!days) {
    days = new Map();
    for (const e of log) {
      if (e.deleted_at) continue;
      const at = new Date(e.logged_at);
      if (Number.isNaN(at.getTime())) continue;
      const key = `${e.owner_email}|${toDateOnly(at)}`;
      if (!days.has(key)) days.set(key, []);
      days.get(key).push(e);
    }
    for (const list of days.values()) list.sort((a, b) => (a.logged_at < b.logged_at ? -1 : 1));
    byDay.set(log, days);
  }
  return days.get(`${ownerEmail}|${toDateOnly(date)}`) ?? [];
}

/** How many times this food has been logged today — drives the undo affordance. */
export function countLoggedToday(log, ownerEmail, foodId, date = new Date()) {
  if (!foodId) return 0;
  return entriesForDay(log, ownerEmail, date).filter((e) => e.food_id === foodId).length;
}

/**
 * How much of one food is already on a day, eaten or planned, as the row reads
 * an amount: "2 servings", "300g". Entries in different units can't be added,
 * so those say how many times it was logged instead. '' when there are none.
 */
export function loggedAmountLabel(log, ownerEmail, foodId, date = new Date()) {
  if (!foodId) return '';
  const entries = [...entriesForDay(log, ownerEmail, date), ...plannedForDay(log, ownerEmail, date)]
    .filter((e) => e.food_id === foodId);
  if (!entries.length) return '';
  const unit = entries[0].unit;
  if (entries.some((e) => e.unit !== unit)) return `logged ${entries.length === 1 ? 'once' : `${entries.length} times`}`;
  return amountLabel(round(entries.reduce((n, e) => n + (Number(e.quantity) || 0), 0), 2), unit);
}

/** The most recent entry for a food today, so a mis-tap can be taken straight back. */
export function lastEntryForFood(log, ownerEmail, foodId, date = new Date()) {
  if (!foodId) return null;
  const matches = entriesForDay(log, ownerEmail, date).filter((e) => e.food_id === foodId);
  return matches[matches.length - 1] ?? null;   // entriesForDay sorts oldest first
}

// ---- ranking ---------------------------------------------------------------

const RANK_WINDOW_DAYS = 180;
const HALF_LIFE_DAYS = 21;

const DAY_MS = 86400_000;

/**
 * Your foods, ordered by how much you're eating them *now*.
 *
 * Each log entry is worth 0.5^(age / half-life) rather than a flat 1, so the
 * ordering follows the phase you're in. A raw count lets something you ate ten
 * times in March sit above what you've eaten three times this week, and the
 * staples rotate often enough that this was visibly wrong.
 *
 * Computed entirely from the local log — no query, no round trip, correct
 * offline. This is the screen that decides whether the app gets used.
 */
export function rankFoods(foods, log, ownerEmail) {
  const now = Date.now();
  const cutoff = now - RANK_WINDOW_DAYS * DAY_MS;

  const stats = new Map();
  // Ever, not just inside the window: search still favours a food you logged
  // a year ago over one you never have (see searchFoods).
  const ever = new Set();
  for (const e of log) {
    if (e.owner_email !== ownerEmail || e.deleted_at || !e.food_id) continue;
    ever.add(e.food_id);

    const at = new Date(e.logged_at).getTime();
    if (!(at >= cutoff)) continue;      // also rejects an unparseable date

    const s = stats.get(e.food_id)
      ?? { count: 0, frecency: 0, last: '', quantity: null, unit: null };

    s.count += 1;
    s.frecency += 0.5 ** ((now - at) / (HALF_LIFE_DAYS * DAY_MS));

    if (e.logged_at > s.last) {
      s.last = e.logged_at;
      s.quantity = e.quantity;
      s.unit = e.unit;
    }
    stats.set(e.food_id, s);
  }

  return foods
    .filter((f) => !f.deleted_at)
    .map((f) => {
      const s = stats.get(f.id);
      return {
        ...f,
        count: s?.count ?? 0,
        frecency: s?.frecency ?? 0,
        logged: ever.has(f.id),
        lastLoggedAt: s?.last ?? null,
        ...lastAmount(f, s?.quantity ?? null, s?.unit ?? null),
      };
    })
    .sort((a, b) => (b.frecency - a.frecency) || a.name.localeCompare(b.name));
}

/**
 * The last amount logged, in the food's units as they are now.
 *
 * A food's basis can change after it was logged (a rescan, or the background
 * refresh, turns per 100 g into a 40 g serving), and the last amount is in the
 * old one. Read in the new one, 50 g of oats became 50 servings, 7600 kcal on
 * the + button. Grams carry over by the food's serving size; anything that
 * can't be converted is dropped, so the food's own default is offered instead.
 */
export function lastAmount(food, quantity, unit) {
  if (quantity == null) return { lastQuantity: null, lastUnit: null };
  const now = String(food?.serving_unit ?? '').trim().toLowerCase();
  const then = String(unit ?? '').trim().toLowerCase();
  if (!then || !now || then === now) return { lastQuantity: quantity, lastUnit: unit };
  const m = measure(food);
  if (now === 'serving' && m && m.unit === then) {
    return { lastQuantity: round(Number(quantity) / m.size, 2), lastUnit: food.serving_unit };
  }
  return { lastQuantity: null, lastUnit: null };
}

/**
 * How well a food answers what you typed.
 *
 * A plain `includes()` scored "Rolled Oats" and "Chocolate Oatmeal Bar" the
 * same for "oat", leaving history to break a tie that text should have won.
 * These weights multiply frecency, so a staple beats a one-off within a tier
 * while a weak text match can never win on history alone.
 */
const WEIGHT = { barcode: 100, exact: 100, prefix: 40, word: 20, substring: 8, brand: 4 };

/**
 * Lowercase, with accents folded off.
 *
 * Without this, "creme" cannot find "Crème Brûlée" and "jalapeno" cannot find
 * "Jalapeño" — the letters differ, so every match test fails. Nobody types the
 * diacritic when searching, and Open Food Facts is full of names that carry it.
 */
function fold(text) {
  return (text ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/**
 * Whether two brands are the same maker, as each source spells it: "Darigold"
 * and "Darigold, Inc.", "Great Value" and "GREAT VALUE". Letters and digits
 * only, and one may run on past the other.
 */
export function sameBrand(a, b) {
  const x = fold(a).replace(/[^a-z0-9]/g, '');
  const y = fold(b).replace(/[^a-z0-9]/g, '');
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x));
}

/**
 * Walmart's own brands, which its product names start with. A share sends only
 * a title, so these are the brands that can be told apart from the food; any
 * other brand is left in the name for the person to move. Sources file them
 * under the company instead: Great Value's maker is Wal-Mart Stores Inc.
 */
export const STORE_BRANDS = [
  'Great Value', 'Marketside', 'Freshness Guaranteed', "Sam's Choice", 'bettergoods',
  'Equate', "Parent's Choice", 'Prima Della', 'Mainstays',
];

/**
 * A food's name and brand as a list shows them. USDA and Open Food Facts often
 * lead the name with the brand, "Darigold, Cottage Cheese", and file a store
 * brand under its company: "Great value, 1% low fat milk" by Wal-Mart Stores
 * Inc. That lead is taken off the name and shown as the brand. Only what's
 * shown changes; the food keeps its name, and logs keep their snapshot.
 */
export function labelOf(item) {
  const name = String(item?.name ?? '').trim();
  const brand = String(item?.brand ?? '').trim();
  const comma = name.indexOf(',');
  if (comma > 0) {
    const lead = name.slice(0, comma).trim();
    const rest = name.slice(comma + 1).trim();
    const store = STORE_BRANDS.find((b) => fold(b) === fold(lead));
    if (rest && (store || sameBrand(lead, brand))) return { name: rest, brand: store ?? lead };
  }
  if (!brand) {
    const chain = capitalLead(name);
    if (chain) return chain;
  }
  return { name, brand };
}

const isCapitals = (word) => {
  const letters = word.replace(/[^A-Za-z]/g, '');
  return letters.length >= 2 && (word.match(/[A-Z]/g) ?? []).length / letters.length >= 0.8;
};

/**
 * USDA's restaurant foods carry no brand but lead with the chain in capitals:
 * "CHICK-FIL-A, chicken sandwich", "PAPA JOHN'S 14" Pepperoni Pizza". A lead of
 * capitals is the brand when a comma ends it or it's more than one plain word,
 * so "BBQ Sauce" stays a name, and so does a name in capitals throughout.
 */
function capitalLead(name) {
  const words = name.split(/\s+/);
  let n = 0;
  while (n < words.length && isCapitals(words[n].replace(/,$/, ''))) {
    n += 1;
    if (words[n - 1].endsWith(',')) break;
  }
  if (!n) return null;
  const lead = words.slice(0, n).join(' ').replace(/,$/, '');
  const rest = words.slice(n).join(' ').trim();
  const marked = words[n - 1].endsWith(',') || n > 1 || /['’-]/.test(lead);
  if (!marked || !/[a-z]/.test(rest)) return null;
  const titled = lead.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, at, c) => at + c.toUpperCase());
  return { name: rest, brand: titled };
}

/**
 * Whether a food is the brand's, for the brand filter: its brand as shown, or,
 * with no brand at all, its name starting with the brand, as "Chick-fil-a
 * Sauce" does. Only for a brand of two parts or more: a one-word brand is often
 * a food too, and Chipotle Powder isn't the restaurant's.
 */
export function ofBrand(item, brand) {
  const own = labelOf(item).brand;
  if (own) return sameBrand(own, brand);
  const parts = fold(brand).split(/[^a-z0-9]+/).filter(Boolean);
  return parts.length > 1 && fold(item?.name).replace(/[^a-z0-9]/g, '').startsWith(parts.join(''));
}

/** One phrase against one food. */
function phraseWeight(food, q) {
  const name = fold(food.name);
  if (name === q) return WEIGHT.exact;
  if (name.startsWith(q)) return WEIGHT.prefix;
  if (name.split(/[\s\-(,/]+/).some((w) => w.startsWith(q))) return WEIGHT.word;
  if (name.includes(q)) return WEIGHT.substring;

  return fold(food.brand).includes(q) ? WEIGHT.brand : 0;
}

/**
 * How well a food answers what you typed.
 *
 * The whole query used to be matched as one substring, so "milk 2%" could only
 * find a food whose name literally contained "milk 2%" — not "2% Milk", not
 * "Milk, 2% reduced fat". Multi-word searches found almost nothing.
 *
 * Now every word has to appear somewhere, and the score is the average of what
 * each word scored. An exact phrase still wins outright, because typing the
 * whole name is the least ambiguous thing you can do.
 */
function matchWeight(food, q) {
  // A scanned code you already own must beat anything the internet offers.
  if (food.barcode && String(food.barcode) === q) return WEIGHT.barcode;

  const whole = phraseWeight(food, q);
  if (whole >= WEIGHT.prefix) return whole;

  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length < 2) return whole;

  let total = 0;
  for (const term of terms) {
    const weight = phraseWeight(food, term);
    if (!weight) return 0;                 // every word must land somewhere
    total += weight;
  }
  // Averaged, not summed: a two-word match must not out-score an exact name.
  return Math.max(whole, total / terms.length);
}

/**
 * How much a food you've logged counts for in search, over one you haven't:
 * three times, up to six for what you're eating now.
 *
 * It was 1 + frecency, which fades to nothing: logged once three weeks ago
 * was worth half again, six months ago nothing, so one of the other person's
 * foods, or a lookup you saved and never ate, came above the one you log
 * whenever its name matched the typing a little better. Now a word match on
 * your food beats a prefix match on one you've never had; typing a food's
 * exact name still finds that food first.
 */
export function historyBoost(food) {
  return food.logged ? 3 + Math.min(food.frecency ?? 0, 3) : 1;
}

/** Local search. Nothing here is worth a network call. */
export function searchFoods(ranked, term) {
  const q = fold(term.trim());
  if (!q) return ranked;

  return ranked
    .map((f) => ({ food: f, weight: matchWeight(f, q) }))
    .filter((m) => m.weight > 0)
    .map((m) => ({ ...m.food, exact: m.weight >= WEIGHT.exact, score: m.weight * historyBoost(m.food) }))
    // The whole name typed, or its barcode scanned, is the one thing that
    // isn't ambiguous, so it comes first whatever its history.
    .sort((a, b) => (b.exact - a.exact) || (b.score - a.score) || a.name.localeCompare(b.name))
    .map(({ exact: _, ...f }) => f);
}

/**
 * Score a lookup result against a query.
 *
 * Deliberately the same rules as the USDA Edge Function's scoreAgainst — head
 * noun dominant, coverage as a multiplier, brand matches worth less than name
 * matches, padding penalised. USDA and Open Food Facts results are merged into
 * one list, so they have to be ordered by one yardstick; scoring both here is
 * what makes that list coherent rather than two sorted lists stapled together.
 */
export function scoreDraft(terms, draft) {
  const name = fold(draft.name);
  const brand = fold(draft.brand);

  const words = name.split(/[^a-z0-9%.]+/).filter(Boolean);
  const head = words[0] ?? '';
  const tail = words[words.length - 1] ?? '';

  // Whole words, not substrings: "myprotein".includes("protein") is true, which
  // classified "protein" as a brand word on a product called "Impact Whey
  // Protein".
  const brandWords = brand.split(/[^a-z0-9%.]+/).filter(Boolean);
  const isBrandTerm = (t) => brandWords.some((w) => w.startsWith(t));

  let inName = 0;
  let inBrand = 0;
  for (const term of terms) {
    if (isBrandTerm(term)) inBrand += 1;
    else if (name.includes(term)) inName += 1;
  }

  const matched = inName + inBrand;
  if (!matched) return 0;

  let score = inName * 12 + inBrand * 5;

  // A branded name is natural English and ends on its head noun; USDA's own
  // descriptions invert it. Only branded rows get the tail checked.
  const heads = brand ? [head, tail] : [head];
  const headable = terms.filter((t) => !isBrandTerm(t));
  if (headable.some((t) => heads.some((h) => h && (h.startsWith(t) || (t.length > 3 && t.startsWith(h)))))) {
    score += 45;
  }

  // Scaled by how much of the match was in the name. On a brand-only match the
  // other words are the product's own name, not padding — flat, it scored a
  // brand search at zero.
  const padding = Math.min(Math.max(words.length - matched, 0), 14) * 2;
  score -= padding * (inName / matched);

  score = Math.max(score, 0) * (matched / terms.length) ** 1.5;

  // Open Food Facts is a global database, so a search for "myprotein impact
  // whey" surfaced the Cyrillic listings above the English ones. They are real
  // products, but not the packet in your hand — the name won't match the label
  // and the numbers came off a different market's packaging. Demoted, not
  // dropped, so they still appear when nothing else does.
  return isMostlyLatin(draft.name) ? score : score * 0.3;
}

/**
 * Accented Latin counts as Latin: "Héritage", "Müsli" and "Crème" are all names
 * you might read off a label here. Cyrillic, Greek, Arabic and CJK are not.
 *
 * A proportion test is too lenient — "Протеин MyProtein Impact Whey Protein" is
 * 79% Latin and would survive it, and that listing is precisely the problem.
 * A few non-Latin letters are enough to mark a listing as another market's.
 */
function isMostlyLatin(name) {
  const letters = (name ?? '').replace(/[^\p{Letter}]/gu, '');
  if (!letters) return true;

  const foreign = letters.length - (letters.match(/\p{Script=Latin}/gu) ?? []).length;
  return foreign < 3;
}

/** Does this food already cover what a lookup returned? */
export function matchesDraft(food, draft) {
  if (draft.barcode && food.barcode && String(food.barcode) === String(draft.barcode)) return true;

  const norm = (s) => (s ?? '').trim().toLowerCase();
  return norm(food.name) === norm(draft.name) && norm(food.brand) === norm(draft.brand);
}

/**
 * Merge results from more than one source into one ranked list.
 *
 * The same product often exists in both USDA and Open Food Facts — the same
 * barcode, or the same name and brand — and showing it twice makes the list
 * look broken. Earlier sources win a collision, so pass the better-trusted one
 * first.
 */
export function mergeDrafts(groups, term) {
  const terms = fold(term.trim()).split(/\s+/).filter(Boolean);
  const seen = [];

  for (const group of groups) {
    for (const result of group) {
      if (seen.some((kept) => matchesDraft(kept.draft, result.draft))) continue;
      seen.push(result);
    }
  }

  return seen
    .map((r) => ({ ...r, score: scoreDraft(terms, r.draft) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

// ---- scaling ---------------------------------------------------------------

/**
 * Scale a food's per-serving macros to a logged quantity.
 *
 * Assumes the logged unit matches the food's serving unit — true for everything
 * entered through this app, since the quantity stepper inherits the food's own
 * unit. Cross-unit conversion (cups to grams) is a separate problem and is not
 * pretended to be solved here.
 */
export function scaleMacros(food, quantity) {
  const per = Number(food.serving_qty) || 1;
  const factor = (Number(quantity) || 0) / per;

  const out = {};
  for (const m of MACROS) {
    // null must stay null. Number(null) is 0 and passes isFinite, so a food
    // whose protein is genuinely unknown was logging as zero protein — a
    // silent understatement rather than a visible gap.
    const raw = food[m];
    if (raw === null || raw === undefined || raw === '') { out[m] = null; continue; }

    const value = Number(raw);
    out[m] = Number.isFinite(value) ? round(value * factor, 1) : null;
  }
  return out;
}

function round(n, dp) {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/**
 * Rescale an already-logged entry's macros to a different amount.
 *
 * The entry's own snapshot is the basis, never the food it came from: fixing
 * an amount you mis-tapped must not quietly pull in a food that has been
 * edited or rescanned since. The one case the snapshot cannot serve is an
 * amount of zero, which leaves no ratio to scale by — then the food is the
 * only basis left, and if it is gone too the figures are unknown.
 */
export function scaleEntry(entry, quantity, food, { fillGaps = false } = {}) {
  const previous = Number(entry.quantity);
  if (!(previous > 0)) {
    if (food) return scaleMacros(food, quantity);
    // Nothing left to scale from. Still nothing at zero; at any other amount
    // unknown, not 0 kcal, and a figure never recorded stays unrecorded.
    const zero = !(Number(quantity) > 0);
    return Object.fromEntries(MACROS.map((m) => [m, zero && entry[m] != null ? 0 : null]));
  }

  const factor = (Number(quantity) || 0) / previous;
  // Only consulted for figures the entry never recorded — see below, and only
  // when the entry is counted in the food's own unit. scaleMacros says plainly
  // that it does no cross-unit conversion, so 100 g logged against a food sold
  // by the serving would scale it a hundredfold. A blank beats a number that
  // wrong.
  const comparable = food && String(entry.unit ?? '') === String(food.serving_unit ?? '');
  const current = fillGaps && comparable ? scaleMacros(food, quantity) : null;

  const out = {};
  for (const m of MACROS) {
    // Null stays null. A macro nobody recorded is not a macro that is zero, and
    // changing an amount is no occasion to decide otherwise — note that
    // Number(null) is 0 and finite, so this cannot be left to Number.isFinite.
    const value = entry[m] == null ? NaN : Number(entry[m]);
    if (Number.isFinite(value)) {
      out[m] = round(value * factor, 1);
      continue;
    }

    // A gap is not history. Where the entry recorded nothing there is nothing to
    // protect, so the food's current figure fills it rather than printing a
    // blank next to numbers the same food supplied. A figure the entry *did*
    // record is never touched, which is the whole point of the snapshot: what
    // you ate does not change because Open Food Facts was edited afterwards.
    const filled = current?.[m];
    out[m] = filled == null || !Number.isFinite(Number(filled)) ? null : Number(filled);
  }
  return out;
}

/**
 * How much, in words.
 *
 * `serving` is the only unit that reads as a word rather than a symbol, so it
 * is the only one that takes a space and a plural. `170g` is right; `1serving`
 * never was.
 */
/**
 * What a draft's macros are measured against, in words.
 *
 * `basis` off a lookup is sometimes a measure ("55 g", "3/4 cup (170 g)"),
 * sometimes the phrase "one serving", and sometimes "per 100 g" — so it cannot
 * just be pasted after "one serving =", which is how a per-100g food came to
 * announce itself as "one serving = per 100 g".
 *
 * There is no serving at all in the per-100g case: that basis is the fallback
 * for products whose label never published one. Saying so plainly beats
 * inventing a serving that does not exist.
 */
export function basisLabel(draft) {
  if (!draft) return '';

  const unit = (draft.serving_unit ?? '').trim();
  if (unit !== 'serving') {
    const qty = Number(draft.serving_qty) || 1;
    return `per ${qty} ${unit}`.trimEnd();
  }

  const measure = (draft.basis ?? '').trim();
  return measure && measure !== 'one serving' ? `one serving = ${measure}` : 'per serving';
}

// ---- ways of saying how much ------------------------------------------------
//
// Four lenses onto one number. Whichever you type in, what gets stored is a
// quantity in the food's own `serving_unit` — the basis scaleMacros divides by —
// so the entry does not care which one you used and history stays comparable.

const G_PER_OZ = 28.349523125;
const ML_PER_FL_OZ = 29.5735295625;

const IMPERIAL_OF = { g: 'oz', ml: 'fl oz' };

/** Fixed, so the slider means the same thing on every food. */
export const LENS_MAX = { serving: 10, count: 40, measure: 500, imperial: 20, kcal: 1500 };

/** What one drag-step moves, so a slider lands on a number worth reading. */
export const LENS_STEP = { serving: 0.25, count: 1, measure: 5, imperial: 0.25, kcal: 10 };

/**
 * One tap of + or − from `amount`, landing on the step's grid: 0.64 servings
 * goes up to 0.75 or down to 0.5, not to 0.89 or 0.39. An amount already on
 * the grid moves a whole step. Never below zero.
 */
export function stepAmount(amount, size, direction) {
  const at = (Number(amount) || 0) / size;
  const near = Math.round(at);
  const onGrid = Math.abs(at - near) < 1e-6;
  const steps = direction > 0 ? (onGrid ? near + 1 : Math.ceil(at)) : (onGrid ? near - 1 : Math.floor(at));
  return Math.max(0, steps * size);
}

const per = (food) => Number(food?.serving_qty) || 1;

/** What one serving physically measures, and in what — null when unrecorded. */
function measure(food) {
  const size = Number(food?.serving_size) || null;
  const unit = (food?.serving_size_unit ?? '').trim().toLowerCase();
  return size && IMPERIAL_OF[unit] ? { size, unit } : null;
}

/**
 * How many of something one serving is — 4 pieces, 2 slices, 12 crackers —
 * null when nobody has said. Only for a food logged in servings, since a count
 * of grams means nothing.
 */
export function servingCount(food) {
  const unit = (food?.serving_unit ?? '').trim().toLowerCase();
  const count = Number(food?.serving_count) || 0;
  const word = (food?.serving_count_unit ?? '').trim();
  return unit === 'serving' && count > 0 && word ? { count, word } : null;
}

/**
 * The count word for an amount, spelled for it: "1 piece", "4 pieces".
 *
 * The word is whatever was typed, which is usually the plural, since one
 * serving is usually several. A trailing s comes off for exactly one ("glass"
 * keeps its double s), and amountLabel adds one for anything else.
 */
export function countWord(n, word) {
  const w = (word ?? '').trim();
  if (Number(n) === 1) return w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
  // A unit like mL is written up against its number ("2mL"), with no space to cut at.
  return amountLabel(2, w).replace(/^2 ?/, '');
}

/** "4 pieces", for the label's "One serving is" line. */
export function servingCountText(food) {
  const c = servingCount(food);
  return c ? `${round(c.count, 2)} ${countWord(c.count, c.word)}` : '';
}

/**
 * Which lenses this food can actually be seen through.
 *
 * A food logged in grams already is its own measure, so it needs no serving
 * size to offer one; a food logged in servings needs one before grams mean
 * anything. Calories need a calorie figure that is not zero, or the conversion
 * divides by nothing.
 */
export function lensesFor(food) {
  if (!food) return [];

  const unit = (food.serving_unit ?? '').trim().toLowerCase();
  const own = IMPERIAL_OF[unit] ? { size: 1, unit } : null;   // already a measure
  const m = own ?? measure(food);

  const out = [];
  if (unit === 'serving') out.push({ key: 'serving', label: 'Servings', unit: 'serving' });
  const c = servingCount(food);
  if (c) out.push({ key: 'count', label: c.word.charAt(0).toUpperCase() + c.word.slice(1), unit: c.word });
  if (m) {
    out.push({ key: 'measure', label: m.unit, unit: m.unit });
    out.push({ key: 'imperial', label: IMPERIAL_OF[m.unit], unit: IMPERIAL_OF[m.unit] });
  }
  if (unit !== 'serving' && !m) out.push({ key: 'measure', label: unit || 'amount', unit: unit || '' });
  if (Number(food.calories) > 0) out.push({ key: 'kcal', label: 'kcal', unit: 'kcal' });

  return out;
}

/** How many of the food's own units one unit of `lens` is worth. */
function factorFor(food, lens) {
  const unit = (food?.serving_unit ?? '').trim().toLowerCase();
  const m = IMPERIAL_OF[unit] ? { size: 1, unit } : measure(food);

  switch (lens) {
    case 'serving':  return unit === 'serving' ? 1 : (m ? m.size : null);
    case 'count': {
      const c = servingCount(food);
      return c ? 1 / c.count : null;
    }
    case 'measure':  return unit === 'serving' ? (m ? 1 / m.size : null) : 1;
    case 'imperial': {
      if (!m) return null;
      const g = m.unit === 'ml' ? ML_PER_FL_OZ : G_PER_OZ;
      return unit === 'serving' ? g / m.size : g;
    }
    default: return null;
  }
}

/**
 * Display rounding that keeps small amounts intact.
 *
 * Two decimals is right for the amounts anyone eats and wrong at the bottom of
 * the scale: half a gram is 0.0176 oz, and 0.02 is a different amount by a
 * seventh. Below a tenth, two more places.
 */
function show(n, dp) {
  if (!Number.isFinite(n)) return 0;
  return round(n, n !== 0 && Math.abs(n) < 0.1 ? dp + 2 : dp);
}

/** The amount to show, given a stored quantity. */
export function fromQuantity(food, quantity, lens) {
  const q = Number(quantity) || 0;

  if (lens === 'kcal') {
    const kcal = Number(food?.calories) || 0;
    return round(q * (kcal / per(food)), 0);
  }

  const factor = factorFor(food, lens);
  if (!factor) return q;
  return show(q / factor, lens === 'measure' ? 1 : 2);
}

/** And back again — this is the number that gets stored. */
export function toQuantity(food, amount, lens) {
  const a = Number(amount) || 0;

  if (lens === 'kcal') {
    const kcal = Number(food?.calories) || 0;
    if (!kcal) return 0;
    return round((a * per(food)) / kcal, 2);
  }

  const factor = factorFor(food, lens);
  if (!factor) return a;
  return round(a * factor, 2);
}

/** Units printed the way a label prints them, hard against the number. */
const TIGHT_UNITS = new Set(['g', 'kg', 'mg', 'ml', 'l', 'oz', 'lb']);

/** Written short: a space, because "1fl oz" is not a word, but never an s. */
const ABBREVIATED = new Set(['fl oz', 'tsp', 'tbsp', 'kcal', 'cal']);

/**
 * "170g", "1 cup", "2 servings".
 *
 * The rule used to be that `serving` was the only unit reading as a word, so it
 * alone took a space and a plural. Anything else that reads as a word came out
 * as "1cup" — and once meals stopped sectioning Today, every entry showed its
 * amount in one list where that was hard to miss.
 */
export function amountLabel(quantity, unit) {
  const n = Number(quantity) || 0;
  const u = (unit ?? '').trim();
  if (!u) return String(n);

  const key = u.toLowerCase();
  if (TIGHT_UNITS.has(key)) return `${n}${u}`;
  if (ABBREVIATED.has(key)) return `${n} ${u}`;

  // A word. Plural for anything that is not exactly one, which includes zero —
  // "0 servings", as it always has. Never doubled on a unit already plural.
  const plural = n === 1 || u.endsWith('s') ? u : `${u}s`;
  return `${n} ${plural}`;
}

/**
 * Where a food's figures came from, in a line for the foot of its label: who
 * to trust, and where to look if one seems off. A batch is saved as typed in,
 * so its brand ("Batch · Dec 3", batch.js) is what tells it apart.
 */
export function sourceLabel(food, members = [], me = '') {
  if (!food) return '';
  switch (food.source) {
    case 'usda': return 'From USDA';
    case 'fatsecret': return 'From FatSecret';
    case 'off': return 'From Open Food Facts';
    case 'label_photo': return 'Read from a label photo';
    case 'recipe': return 'From a recipe';
  }
  if (String(food.brand ?? '').startsWith('Batch ·')) return 'A cooked batch';
  if (!food.owner_email || food.owner_email === me) return 'Added by hand by you';
  const who = members.find((m) => m.email === food.owner_email);
  return `Added by hand by ${who?.display_name || food.owner_email.split('@')[0]}`;
}

/**
 * A food you made, as opposed to one you merely logged.
 *
 * Every lookup hit becomes a `foods` row on the way to being logged — that is
 * what lets it rank by frecency next time — so owner_email marks everything and
 * says nothing about authorship. `source` does: it is 'manual' only for a food
 * typed in by hand, and the source's name for anything that arrived from USDA,
 * Open Food Facts, a label photo or a recipe. A row with no source predates the
 * column and was typed in, so it counts as made.
 */
export function isCreated(food) {
  return (food?.source ?? 'manual') === 'manual';
}

// ---- writes ----------------------------------------------------------------

/**
 * Log a food. Macros are snapshotted onto the entry rather than referenced, so
 * editing or deleting the food later cannot rewrite what you already ate.
 */
export async function logFood({ food, quantity, unit, ownerEmail, date, planned = false }) {
  const entry = await local.save('food_log', {
    logged_at: timestampFor(date ?? new Date()).toISOString(),
    // Planned means "show me how this stacks" — everything else on the entry
    // is identical, so eating it later is a one-bit change.
    is_planned: Boolean(planned),
    // Left null rather than guessed. The column and everything already in it
    // stay put, so this is reversible; what stops is inventing a meal from the
    // clock and being wrong about it every time you log to another day.
    meal_slot: null,
    food_id: food.id ?? null,
    recipe_id: food.recipe_id ?? null,
    description: food.brand ? `${food.name} · ${food.brand}` : food.name,
    quantity: Number(quantity),
    unit: unit ?? food.serving_unit ?? 'g',
    ...scaleMacros(food, quantity),
  }, ownerEmail);

  sync.nudge();
  return entry;
}

/**
 * A saved meal: several foods logged together under one name.
 *
 * Items reference food_id rather than snapshotting macros, unlike the log
 * itself. That is deliberate and the opposite trade: a meal is a *recipe you
 * intend to repeat*, so correcting a food's macros should correct every future
 * logging of the meal. The snapshot still happens — at log time, in logFood —
 * so history stays frozen either way.
 *
 * The name is carried alongside food_id purely so a meal still reads correctly
 * if the food behind it is removed.
 */
export async function saveCombo({ id, name, items, pending_review }, ownerEmail) {
  // A shared meal stays shared, and stays its first owner's, whoever edits it:
  // the row is replaced whole, so leaving these out would take it from the
  // other person.
  const existing = id ? await local.get('meal_combos', id) : null;
  const shared = existing?.shared === true;
  const row = await local.save('meal_combos', {
    ...(id ? { id } : {}),
    ...(shared ? { shared: true } : {}),
    ...(pending_review !== undefined ? { pending_review } : {}),
    name: name.trim(),
    items: items.map((i) => ({
      food_id: i.food_id ?? null,
      name: i.name ?? null,
      quantity: Number(i.quantity),
      unit: i.unit,
      // Snapshot items carry their own macros because they point at nothing: a
      // meal built from a photo is a set of estimates, not a set of foods.
      ...(i.food_id ? {} : Object.fromEntries(MACROS.map((m) => [m, i[m] ?? null]))),
    })),
  }, shared ? existing.owner_email : ownerEmail);

  sync.nudge();
  return row;
}

/**
 * The food an item refers to, real or snapshotted.
 *
 * An item either points at one of your foods, or carries its own macros. The
 * second kind exists so a meal can be built from a photo without inventing
 * foods for a plate you ate once.
 */
function itemFood(item, foodsById) {
  const real = item.food_id ? foodsById.get(item.food_id) : null;
  if (real) return real;
  if (item.calories == null) return null;

  return {
    id: null,
    name: item.name ?? 'Item',
    brand: null,
    serving_qty: 1,
    serving_unit: item.unit ?? 'serving',
    ...Object.fromEntries(MACROS.map((m) => [m, item[m] ?? null])),
  };
}

export async function deleteCombo(id) {
  const row = await local.remove('meal_combos', id);
  sync.nudge();
  return row;
}

/** Yours and the household's shared ones, still alive, by name. */
export function ownedCombos(combos, ownerEmail) {
  return combos
    .filter((c) => (c.owner_email === ownerEmail || c.shared === true) && !c.deleted_at && !c.pending_review)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Meals brought in from Samsung Health, waiting on the Plan tab to be gone
 * through. Kept out of ownedCombos, so none shows when logging until it's kept.
 * One list for both of you: a shared one shows whoever brought it in.
 */
export function pendingCombos(combos, ownerEmail) {
  return combos
    .filter((c) => (c.owner_email === ownerEmail || c.shared === true) && !c.deleted_at && c.pending_review)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * How much of a Plates food stands in for an imported item: as many calories
 * as the item had, in the food's own unit, so the meal adds up the same until
 * it's changed. A food with no calories starts at one serving.
 */
export function startingQuantity(food, kcal) {
  const q = Number(kcal) > 0 ? toQuantity(food, kcal, 'kcal') : 0;
  if (!(q > 0)) return Number(food?.serving_qty) || 1;
  const unit = String(food?.serving_unit ?? '').trim().toLowerCase();
  return unit === 'g' || unit === 'ml' ? Math.round(q) : round(q, 2);
}

/**
 * Keep an imported meal as one of yours, every food in it now a Plates food.
 * `rows` is [{food, quantity}] for the foods kept, the ones left out already
 * dropped. The item names are the Plates foods' now, not Samsung's.
 */
export function keepCombo(combo, rows, ownerEmail) {
  return saveCombo({
    id: combo.id,
    name: combo.name,
    pending_review: false,
    items: rows.map(({ food: f, quantity }) => ({
      food_id: f.id,
      name: f.brand ? `${f.name} · ${f.brand}` : f.name,
      quantity,
      unit: f.serving_unit,
    })),
  }, ownerEmail);
}

/**
 * What a meal adds up to right now.
 *
 * Computed rather than stored, so editing an ingredient's macros is reflected
 * without having to rewrite every meal that uses it.
 */
export function comboTotals(combo, foodsById) {
  const totals = emptyTotals();

  for (const item of combo.items ?? []) {
    const food = itemFood(item, foodsById);
    if (!food) continue;
    const scaled = scaleMacros(food, item.quantity);
    for (const m of MACROS) totals[m] += Number(scaled[m]) || 0;
  }
  for (const m of MACROS) totals[m] = round(totals[m], 1);
  return totals;
}

/** Meals matching what you typed, best match first. */
export function searchCombos(combos, term) {
  const q = fold(term.trim());
  if (!q) return combos;

  return combos
    .map((c) => ({ combo: c, weight: matchWeight({ name: c.name }, q) }))
    .filter((m) => m.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.combo.name.localeCompare(b.combo.name))
    .map((m) => m.combo);
}

/** Log every item of a saved combo in one go. */
/**
 * Each figure added up over a meal's foods. Unknown only when none of them
 * recorded it: a meal used to log as one entry per food, and the day's totals
 * summed what those had, so a meal entry reads the same as they did.
 */
export function mealTotals(items) {
  const out = {};
  for (const m of MACROS) {
    let total = null;
    for (const item of items ?? []) {
      const v = item?.[m];
      if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) continue;
      total = (total ?? 0) + Number(v);
    }
    out[m] = total == null ? null : round(total, 1);
  }
  return out;
}

/**
 * One food in a logged meal, at another amount. Scaled from what the entry
 * recorded, never from the food: like any entry, a meal is a snapshot.
 */
export function scaleMealItem(item, quantity) {
  const q = Math.max(0, Number(quantity) || 0);
  // At zero there is no ratio left to scale back up by, so a food taken to 0
  // keeps what it was (`per`) and comes back from that; it used to stay at
  // 0 kcal whatever amount was typed in after.
  const from = Number(item.quantity) > 0 ? item : item.per;
  const previous = Number(from?.quantity);
  const { per: _, ...rest } = item;
  const out = { ...rest, quantity: round(q, 2) };
  if (!(previous > 0)) return out;
  for (const m of MACROS) {
    const v = from[m];
    out[m] = v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : round(Number(v) * (q / previous), 1);
  }
  if (q === 0) out.per = { quantity: previous, ...Object.fromEntries(MACROS.map((m) => [m, from[m] ?? null])) };
  return out;
}

/**
 * A saved meal as one log entry: `portion` of it (1 is the meal as saved),
 * each food snapshotted at its share in `items` so the entry can show and
 * change them later, and the entry's figures their total.
 */
export function mealEntry(combo, foodsById, portion = 1) {
  const p = Math.max(0, Number(portion) || 0);
  const items = [];
  for (const item of combo.items ?? []) {
    const f = itemFood(item, foodsById);
    if (!f) continue;
    const quantity = round((Number(item.quantity) || 0) * p, 2);
    items.push({
      food_id: f.id ?? null,
      name: f.brand ? `${f.name} · ${f.brand}` : f.name,
      unit: item.unit ?? f.serving_unit ?? 'serving',
      quantity,
      ...scaleMacros(f, quantity),
    });
  }
  return { description: combo.name, quantity: p, unit: 'serving', items, ...mealTotals(items) };
}

/** Log a saved meal as one entry, `portion` of it; `planned` as logFood's. */
export function logCombo({ combo, foodsById, ownerEmail, date, portion = 1, planned = false }) {
  const { description, quantity, items } = mealEntry(combo, foodsById, portion);
  return logMeal({ description, quantity, items, ownerEmail, date, planned });
}

/**
 * Log a meal as one entry from its foods as they are now: `quantity` portions,
 * each food at the amount given, the entry's figures their total. The amount
 * sheet's way in, where the foods can be changed for this log only.
 */
export async function logMeal({ description, quantity, items, ownerEmail, date, planned = false }) {
  const kept = (items ?? []).map(({ amount, ...item }) => item);
  const entry = await local.save('food_log', {
    logged_at: timestampFor(date ?? new Date()).toISOString(),
    // A meal can be planned as a food can: on Today, not counted until its ✓.
    is_planned: Boolean(planned),
    meal_slot: null,
    food_id: null,
    recipe_id: null,
    description,
    quantity: Number(quantity),
    unit: 'serving',
    items: kept,
    ...mealTotals(kept),
  }, ownerEmail);

  sync.nudge();
  return entry;
}

/**
 * Change a logged meal: how much of it, and its foods for this time only.
 * The saved meal is never touched; the entry's figures are its foods' total.
 */
export async function updateMealEntry({ entry, quantity, items }) {
  const kept = (items ?? []).map(({ amount, ...item }) => item);
  const row = await local.save('food_log', {
    ...entry,
    quantity: Number(quantity),
    items: kept,
    ...mealTotals(kept),
  });

  sync.nudge();
  return row;
}

// ---- meal prep -------------------------------------------------------------

/** The fields that make an entry reproducible on another day. */
function portable(entry) {
  return {
    food_id: entry.food_id ?? null,
    recipe_id: entry.recipe_id ?? null,
    description: entry.description,
    quantity: entry.quantity,
    unit: entry.unit,
    // Every figure, not the six Today shows: a copied day printed a label with
    // no saturated fat, sugars, cholesterol or minerals.
    ...Object.fromEntries(MACROS.map((m) => [m, entry[m] ?? null])),
    items: entry.items ?? null,
  };
}

/**
 * Copy a day's entries onto other days — cook once, eat Monday through Thursday.
 * Macros come from the copied entries, not from the foods, so a copy is a true
 * snapshot even if the food is edited afterwards.
 */
export async function copyDay({ log, ownerEmail, from, targets }) {
  const entries = entriesForDay(log, ownerEmail, from);
  const created = [];

  for (const target of targets) {
    for (const entry of entries) {
      const item = portable(entry);
      created.push(await logEntry(item, target, ownerEmail));
    }
  }

  sync.nudge();
  return created;
}

export async function saveDayTemplate({ name, log, ownerEmail, date }) {
  const items = entriesForDay(log, ownerEmail, date).map(portable);
  const template = await local.save('day_templates', { name, items }, ownerEmail);
  sync.nudge();
  return template;
}

export async function applyDayTemplate({ template, ownerEmail, date }) {
  const created = [];
  for (const item of template.items ?? []) {
    created.push(await logEntry(item, date, ownerEmail));
  }
  sync.nudge();
  return created;
}

function logEntry(item, date, ownerEmail) {
  return local.save('food_log', {
    ...item,
    logged_at: timestampFor(date).toISOString(),
  }, ownerEmail);
}

export async function deleteTemplate(id) {
  const row = await local.remove('day_templates', id);
  sync.nudge();
  return row;
}

export async function saveFood(fields, ownerEmail) {
  const food = await local.save('foods', fields, ownerEmail);
  sync.nudge();
  return food;
}

/** Soft delete. Logged entries keep their own macro snapshot, so history holds. */
export async function deleteFood(id) {
  const row = await local.remove('foods', id);
  sync.nudge();
  return row;
}

export async function deleteEntry(id) {
  const row = await local.remove('food_log', id);
  sync.nudge();
  return row;
}

/**
 * A planned entry was actually eaten. The flag flips and nothing else moves:
 * the macros were snapshotted when the plan was made, and `logged_at` keeps
 * the day the plan was for — flipping at 7pm must not re-date a lunch.
 */
export async function confirmPlanned(entry) {
  const row = await local.save('food_log', { ...entry, is_planned: false });
  sync.nudge();
  return row;
}

/**
 * Change how much of an entry you ate, after the fact.
 *
 * The unit never changes here. Grams are offered as a lens over servings in
 * the UI, but what gets written back is the entry's own unit — a row that was
 * logged in servings goes on reading in servings.
 */
export async function updateEntry({ entry, quantity, food }) {
  const row = await local.save('food_log', {
    ...entry,
    quantity: Number(quantity),
    ...scaleEntry(entry, quantity, food),
  });

  sync.nudge();
  return row;
}

// ---- what's left, in food you actually eat ---------------------------------

/**
 * Express remaining calories as servings of foods you already eat.
 *
 * "253 kcal left" is abstract; "about one chicken breast" is a decision. Built
 * from your own frequents, so it is never generic advice — and it reuses the
 * same ranking that already drives the logger.
 */
export function remainingAsFoods(remainingKcal, rankedFoods, limit = 2) {
  const remaining = Number(remainingKcal);
  if (!Number.isFinite(remaining) || remaining < 50) return [];

  return rankedFoods
    .filter((f) => f.count > 0 && Number(f.calories) > 0)
    .map((f) => {
      const quantity = f.lastQuantity ?? f.serving_qty ?? 1;
      const perServing = Number(f.calories) * (quantity / (Number(f.serving_qty) || 1));
      return { food: f, perServing, servings: Math.round(remaining / perServing) };
    })
    // One to three servings: "6 scoops of whey" is arithmetic, not a suggestion.
    .filter((x) => x.servings >= 1 && x.servings <= 3 && x.perServing >= 40)
    .slice(0, limit)
    .map((x) => ({
      ...x,
      label: x.servings === 1 ? `1 ${x.food.name}` : `${x.servings} × ${x.food.name}`,
    }));
}

// ---- goals -----------------------------------------------------------------

const numeric = (v) => (v === '' || v == null ? null : Number(v));

/**
 * How much of a food's energy each macro supplies, as whole percentages.
 *
 * Measured against the energy the three macros carry (4, 4 and 9 kcal a gram)
 * rather than the label's calorie line: labels round, and fibre and alcohol
 * sit in the label figure without being any of the three, so dividing by it
 * gives bars that don't add up. These always do, give or take rounding.
 */
export function calorieShare({ protein_g, carbs_g, fat_g } = {}) {
  const kcal = {
    protein_g: (Number(protein_g) || 0) * 4,
    carbs_g: (Number(carbs_g) || 0) * 4,
    fat_g: (Number(fat_g) || 0) * 9,
  };
  const total = kcal.protein_g + kcal.carbs_g + kcal.fat_g;
  const out = {};
  for (const key of Object.keys(kcal)) out[key] = total ? Math.round((kcal[key] / total) * 100) : 0;
  return out;
}

/** Carter's bar for a high-protein food: 40% or more of its calories from protein. */
export const HIGH_PROTEIN_SHARE = 40;

/** Whether a food clears that bar, judged by the same share its protein bar draws. */
export function isHighProtein(macros) {
  return calorieShare(macros).protein_g >= HIGH_PROTEIN_SHARE;
}

/** Calories implied by a macro split, for sanity-checking against the target. */
export function caloriesFromMacros({ protein_target_g, carbs_target_g, fat_target_g }) {
  const p = Number(protein_target_g) || 0;
  const c = Number(carbs_target_g) || 0;
  const f = Number(fat_target_g) || 0;
  if (!p && !c && !f) return null;
  return Math.round(p * 4 + c * 4 + f * 9);
}

/** Adjust the goal you're already in — same phase, corrected numbers. */
export async function updateGoal(goal, fields, ownerEmail) {
  const row = await local.save('goals', {
    ...goal,
    // A first goal has no row to keep the date of. Without one it never counted
    // as current, so the targets didn't show and a second save made another.
    starts_on: goal.starts_on ?? toDateOnly(new Date()),
    phase: fields.phase || null,
    calorie_target: numeric(fields.calorie_target),
    protein_target_g: numeric(fields.protein_target_g),
    carbs_target_g: numeric(fields.carbs_target_g),
    fat_target_g: numeric(fields.fat_target_g),
    target_weight_lb: numeric(fields.target_weight_lb),
  }, ownerEmail);

  sync.nudge();
  return row;
}

/**
 * Begin a new phase from today, closing the previous one yesterday.
 *
 * This is why goals are a dated table rather than columns on members: switching
 * from a cut to a bulk should leave the cut's targets intact, so "what was I
 * aiming for in March" stays answerable.
 */
export async function startPhase(fields, current, ownerEmail) {
  if (current) {
    await local.save('goals', {
      ...current,
      ends_on: toDateOnly(addDays(new Date(), -1)),
    }, ownerEmail);
  }

  const row = await local.save('goals', {
    phase: fields.phase || null,
    starts_on: toDateOnly(new Date()),
    ends_on: null,
    calorie_target: numeric(fields.calorie_target),
    protein_target_g: numeric(fields.protein_target_g),
    carbs_target_g: numeric(fields.carbs_target_g),
    fat_target_g: numeric(fields.fat_target_g),
    target_weight_lb: numeric(fields.target_weight_lb),
  }, ownerEmail);

  sync.nudge();
  return row;
}

/** Every phase you've been through, newest first. */
export function goalHistory(goals, ownerEmail) {
  return goals
    .filter((g) => g.owner_email === ownerEmail && !g.deleted_at)
    .sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1));
}

// ---- keeping API foods in step with their source ----------------------------

/** What a refresh is allowed to overwrite: the figures, never the identity. */
const REFRESHABLE_FIELDS = [
  ...MACROS,
  'serving_qty', 'serving_unit', 'serving_size', 'serving_size_unit', 'serving_text',
];

/**
 * Foods due a re-check against the API that produced them.
 *
 * Only `off` rows with a barcode: they are a mirror of an Open Food Facts record
 * rather than anything anyone here wrote, so replacing them loses nothing. A
 * hand-entered food, a label photo, a recipe — those are the owner's own record
 * and are never touched, which is the whole distinction being drawn.
 *
 * USDA rows are excluded despite also coming from an API. plates.foods keeps no
 * fdcId (there is no column for it), so there is no id to look them up by; their
 * barcode would resolve against a different database and quietly swap sources.
 */
export function refreshableFoods(foods, ownerEmail, { now = Date.now(), maxAgeDays = 30, limit = 8 } = {}) {
  const cutoff = now - maxAgeDays * 86_400_000;

  return foods
    .filter((f) => f.owner_email === ownerEmail && !f.deleted_at)
    .filter((f) => f.source === 'off' && f.barcode)
    .filter((f) => !f.refreshed_at || Date.parse(f.refreshed_at) < cutoff)
    // Longest unchecked first, so nothing starves behind a big library.
    .sort((a, b) => (Date.parse(a.refreshed_at ?? 0) || 0) - (Date.parse(b.refreshed_at ?? 0) || 0))
    .slice(0, limit);
}

/**
 * What a fresh lookup would change about a stored food.
 *
 * Pure, and reports rather than writes, so the decision to save is the caller's
 * and the comparison can be tested without a network or a database.
 *
 * A field the source has stopped publishing is left alone rather than blanked:
 * OFF entries lose figures as often as they gain them, usually to an edit that
 * was tidying something else, and a nutrition label that silently empties is
 * worse than one that is a month out of date.
 */
export function mergeRefresh(existing, draft) {
  const changes = [];
  const fields = {};

  for (const key of REFRESHABLE_FIELDS) {
    const next = draft?.[key];
    if (next === undefined || next === null || next === '') continue;

    const before = existing?.[key];
    // Numbers compare as numbers; 355 and "355" are not a change worth writing.
    const same = typeof next === 'number' || typeof before === 'number'
      ? Number(before) === Number(next)
      : String(before ?? '') === String(next);
    if (same) continue;

    fields[key] = next;
    changes.push({ key, from: before ?? null, to: next });
  }

  // A new basis (per 100 g became per 30 g serving) makes every old figure the
  // draft didn't bring wrong by the same factor: saturated fat per 100 g sat
  // beside fat per serving, more than the fat it's part of. Blank, not wrong.
  const basisMoved = ['serving_qty', 'serving_unit'].some((k) => k in fields);
  if (basisMoved) {
    for (const m of MACROS) {
      if (m in fields || existing?.[m] == null) continue;
      fields[m] = null;
      changes.push({ key: m, from: existing[m], to: null });
    }
  }

  return { changed: changes.length > 0, changes, fields };
}

/**
 * Re-check a few API foods against Open Food Facts and write back what moved.
 *
 * Runs off the background sync, never off a tap. The rule is that nothing in the
 * logging path touches the network, and it would be a poor trade anyway: a
 * lookup while the sheet is open could change the calories under the reader
 * between seeing them and pressing Log.
 *
 * Best-effort throughout. A lookup that fails leaves the food exactly as it was
 * and simply does not stamp it, so it comes round again next time — the local
 * copy is always the fallback, never the casualty.
 *
 * @param lookup  injected so this is testable without a network
 */
export async function refreshApiFoods(foods, ownerEmail, lookup, options = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { checked: 0, updated: [] };

  const due = refreshableFoods(foods, ownerEmail, options);
  const updated = [];
  let checked = 0;

  for (const item of due) {
    let result;
    try {
      result = await lookup(String(item.barcode));
    } catch {
      continue;                       // offline, rate-limited, whatever: try later
    }
    if (result?.status !== 'found' || !result.draft) continue;

    checked += 1;
    const { changed, changes, fields } = mergeRefresh(item, result.draft);

    await saveFood({
      ...item,
      ...fields,
      refreshed_at: new Date().toISOString(),
    }, ownerEmail);

    if (changed) updated.push({ name: item.name, changes });
  }

  return { checked, updated };
}
