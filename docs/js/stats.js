/**
 * stats.js — trends, computed on the device.
 *
 * Everything here reads arrays already in IndexedDB. No queries, no aggregation
 * on the server, and it works offline — which matters because the interesting
 * data is two years of imported training history that already lives locally.
 */

import * as local from './local.js';
import * as sync from './sync.js';
import { estimate1RM, historyOf, volume as volumeOf } from './workout.js';
import { groupFor, MUSCLE_GROUPS, MUSCLE_GROUP_LABEL } from './muscle-map.js';
import { STANDARDS, liftKey, rate, dots } from './standards.js';
import { dayBounds, addDays, toDateOnly, fromDateOnly, entriesForDay, sumTotals, currentGoal, isComplete } from './food.js';

const DAY = 86_400_000;

// ---- body weight -----------------------------------------------------------

export function weightSeries(weightLog, ownerEmail, days = 90) {
  const cutoff = Date.now() - days * DAY;

  return weightLog
    .filter((w) => w.owner_email === ownerEmail && !w.deleted_at)
    .filter((w) => new Date(w.measured_at).getTime() >= cutoff)
    .map((w) => ({ id: w.id, at: w.measured_at, lb: Number(w.weight_lb) }))
    .filter((w) => Number.isFinite(w.lb))
    .sort((a, b) => (a.at < b.at ? -1 : 1));
}

export function weightSummary(series, goal) {
  if (!series.length) return null;

  const latest = series[series.length - 1];
  const first = series[0];
  const target = Number(goal?.target_weight_lb) || null;

  return {
    latest: latest.lb,
    change: Math.round((latest.lb - first.lb) * 10) / 10,
    span: series.length,
    target,
    toGo: target ? Math.round((latest.lb - target) * 10) / 10 : null,
  };
}

export async function logWeight(lb, ownerEmail, at = new Date()) {
  const row = await local.save('weight_log', {
    measured_at: at.toISOString(),
    weight_lb: Number(lb),
  }, ownerEmail);
  sync.nudge();
  return row;
}

/** Fix a reading after the fact — a missed decimal shouldn't be forever. */
export async function updateWeight(id, lb) {
  const row = await local.get('weight_log', id);
  if (!row) return null;

  const saved = await local.save('weight_log', { ...row, weight_lb: Number(lb) }, row.owner_email);
  sync.nudge();
  return saved;
}

export async function removeWeight(id) {
  const row = await local.remove('weight_log', id);
  sync.nudge();
  return row;
}

/**
 * The stops the weigh-in wheel offers: ±span around the last reading, stepped.
 *
 * Everything is computed in integer tenths because the floats lie — 184.2 - 15
 * is 169.20000000000002, and a wheel built on raw floats drifts off its own
 * labels within a few dozen stops. `indexOf` clamps, so a value typed beyond
 * the wheel's reach parks it at the nearest end without rewriting the value.
 */
export function wheelStops(base, { span = 15, step = 0.1 } = {}) {
  const scale = Math.round(1 / step);
  const decimals = Math.max(0, String(step).length - 2);   // '0.1' → 1, '1' → 0
  const minT = Math.round((Number(base) - span) * scale);
  const count = 2 * span * scale + 1;

  return {
    count,
    label: (i) => ((minT + i) / scale).toFixed(decimals),
    indexOf: (value) =>
      Math.min(count - 1, Math.max(0, Math.round(Number(value) * scale) - minT)),
  };
}

// ---- training --------------------------------------------------------------

/** Monday-anchored week start, so weeks line up with how people plan them. */
function weekStart(date) {
  const d = dayBounds(date).start;
  const shift = (d.getDay() + 6) % 7;
  return addDays(d, -shift);
}

export function weeklyTraining(index, weeks = 12, now = Date.now()) {
  const buckets = new Map();
  const firstWeek = weekStart(addDays(new Date(now), -(weeks - 1) * 7));

  for (let i = 0; i < weeks; i++) {
    const start = addDays(firstWeek, i * 7);
    buckets.set(toDateOnly(start), { start, volume: 0, sessions: 0 });
  }

  for (const session of index.owned) {
    if (!session.ended_at) continue;
    const bucket = buckets.get(toDateOnly(weekStart(new Date(session.started_at))));
    if (!bucket) continue;

    bucket.sessions += 1;
    bucket.volume += index.volumeBySession.get(session.id) ?? 0;
  }

  return [...buckets.values()].map((b) => ({ ...b, volume: Math.round(b.volume) }));
}

/**
 * Best estimated 1RM per exercise, and whether it's moving.
 *
 * Ranked by how much you actually do the lift, not by how heavy it is — the
 * exercises you care about are the ones you keep coming back to.
 */
export function topLifts(index, limit = 6) {
  const counts = new Map();
  for (const [key, sets] of index.byExercise) {
    // Your own sessions only: byExercise holds everyone's sets, so the partner
    // doing a lot of curls pushed your lifts off your own list.
    const working = sets.filter((s) => s.completed_at && !s.is_warmup && index.sessionById.has(s.session_id));
    if (!working.length) continue;
    counts.set(key, { id: working[0].exercise_id, name: working[0].exercise_name, n: working.length });
  }

  return [...counts.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, limit)
    .map(({ id, name }) => {
      const history = historyOf(index, id, name, 1000);
      const rms = history.map((h) => h.oneRm).filter(Boolean);
      if (!rms.length) return null;

      const best = Math.max(...rms);
      const latest = rms[0];                       // history is newest-first
      const previous = rms.slice(1, 6);            // recent form, not one lucky day
      const baseline = previous.length ? Math.max(...previous) : null;

      return {
        // Carried out because byExercise is keyed by id wherever a set has one,
        // so anything looking this lift up again needs the id and not just the
        // name — liftDetail found nothing at all without it.
        id,
        name,
        best,
        latest,
        delta: baseline ? latest - baseline : null,
        sessions: history.length,
        isBest: latest >= best,
      };
    })
    .filter(Boolean);
}

// ---- sets per muscle -------------------------------------------------------

/** Hard sets a week per muscle group that most hypertrophy guidance lands on. */
export const WEEKLY_SETS = { low: 10, high: 20 };

/**
 * Working sets a week for each muscle group, averaged over the last few weeks.
 *
 * Sets rather than tonnage: the question is "is each muscle getting enough
 * work", and that is answered in sets — a set of curls and a set of squats are
 * each one hard set for the muscle they train, which a pound count can never
 * say, because the squat moves five times the weight.
 *
 * A set counts once for its exercise's primary group and half for each other
 * group its secondary muscles belong to (a bench set is chest, plus half for
 * arms through the triceps). Warm-ups, unfinished sets and cardio count for
 * nothing. Sets the map cannot place are counted in `unplaced`, not dropped.
 */
export function muscleSets(index, exercises, { weeks = 4, now = Date.now() } = {}) {
  const cutoff = now - weeks * 7 * DAY;
  const byId = new Map((exercises ?? []).map((e) => [e.id, e]));

  const totals = new Map(MUSCLE_GROUPS.map((g) => [g, 0]));
  let unplaced = 0;
  let sessions = 0;

  for (const session of index.owned) {
    if (!session.ended_at) continue;
    if (new Date(session.started_at).getTime() < cutoff) continue;

    const sets = (index.bySession.get(session.id) ?? []).filter((s) =>
      s.completed_at && !s.is_warmup && !s.deleted_at
      && s.distance_m == null && s.duration_s == null);
    if (!sets.length) continue;
    sessions += 1;

    for (const set of sets) {
      const exercise = byId.get(set.exercise_id) ?? null;
      const primary = groupFor(exercise, set.exercise_name ?? '');
      if (!primary || !totals.has(primary)) { unplaced += 1; continue; }
      totals.set(primary, totals.get(primary) + 1);

      // Each other group once, however many of its muscles are listed: bench's
      // triceps and front delts are half a set for arms and half for shoulders.
      const others = new Set();
      for (const muscle of exercise?.secondary_muscles ?? []) {
        const group = groupFor({ primary_muscle: muscle });
        if (group && group !== primary && totals.has(group)) others.add(group);
      }
      for (const group of others) totals.set(group, totals.get(group) + 0.5);
    }
  }

  const perWeek = (n) => Math.round((n / weeks) * 10) / 10;

  return {
    weeks,
    sessions,
    unplaced: perWeek(unplaced),
    low: WEEKLY_SETS.low,
    high: WEEKLY_SETS.high,
    groups: MUSCLE_GROUPS.map((key) => {
      const sets = perWeek(totals.get(key));
      return {
        key,
        label: MUSCLE_GROUP_LABEL[key],
        sets,
        status: sets < WEEKLY_SETS.low ? 'low' : sets > WEEKLY_SETS.high ? 'high' : 'ok',
      };
    }),
  };
}

// ---- nutrition -------------------------------------------------------------

export function calorieDays(log, goals, ownerEmail, days = 14, marks = null) {
  const out = [];

  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(new Date(), -i);
    const entries = entriesForDay(log, ownerEmail, date);
    const goal = currentGoal(goals, ownerEmail, date);
    const logged = entries.length > 0;
    const totals = sumTotals(entries);

    out.push({
      date,
      label: date.toLocaleDateString(undefined, { weekday: 'narrow' }),
      kcal: Math.round(totals.calories),
      protein: Math.round(totals.protein_g),
      // sumTotals reads a missing value as 0, so a day with a food of unknown
      // protein would undercount. Such a day is kept out of the protein average.
      proteinKnown: entries.every((e) => e.protein_g != null && e.protein_g !== ''),
      proteinTarget: Number(goal?.protein_target_g) || null,
      target: Number(goal?.calorie_target) || null,
      logged,
      // true | false | null (never reviewed). Today counts while unreviewed —
      // it is still being written and must not read as a partial day.
      complete: marks
        ? (isComplete(marks, ownerEmail, toDateOnly(date)) ?? (i === 0 && logged ? true : null))
        : logged,
    });
  }
  return out;
}

/**
 * Averages over days marked complete — a blank day isn't a zero-calorie day,
 * and a half-logged one reads as eating less than reality.
 */
export function calorieSummary(days) {
  const complete = days.filter((d) => d.logged && d.complete === true);
  if (!complete.length) return null;

  const mean = complete.reduce((sum, d) => sum + d.kcal, 0) / complete.length;
  const target = complete[complete.length - 1].target;

  return {
    average: Math.round(mean),
    target,
    delta: target ? Math.round(mean - target) : null,
    loggedDays: complete.length,
    totalDays: days.length,
  };
}

/** The range most guidance gives for someone lifting: grams per lb of body weight. */
export const PROTEIN_PER_LB = { low: 0.7, high: 1.0 };

/**
 * Average daily protein over complete days, and what that is per pound of body
 * weight — the number that actually says whether it is enough, since 150g is
 * plenty at 150lb and short at 220.
 *
 * Only complete days where every food has a protein value count; anything else
 * undercounts. Null without a complete day or without a body weight to divide by.
 */
export function proteinSummary(days, bodyWeightLb) {
  const counted = days.filter((d) => d.logged && d.complete === true && d.proteinKnown);
  if (!counted.length) return null;

  const average = Math.round(counted.reduce((sum, d) => sum + d.protein, 0) / counted.length);
  const perLb = bodyWeightLb ? Math.round((average / bodyWeightLb) * 100) / 100 : null;

  return {
    average,
    days: counted.length,
    target: counted[counted.length - 1].proteinTarget,
    perLb,
    status: perLb == null ? null
      : perLb < PROTEIN_PER_LB.low ? 'low' : perLb > PROTEIN_PER_LB.high ? 'high' : 'ok',
  };
}

// ---- body weight, in detail -------------------------------------------------
// Four readings is not a trend, and the honest thing is to say so rather than
// draw a confident line through noise. Everything here reports how much it had
// to work with so the UI can be careful.

/** Every reading, newest first, with the step from the one before it. */
export function weightReadings(series) {
  return series
    .map((point, i) => {
      const previous = i > 0 ? series[i - 1] : null;
      return {
        id: point.id,
        at: point.at,
        lb: point.lb,
        delta: previous ? round1(point.lb - previous.lb) : null,
        daysSincePrevious: previous
          ? Math.max(1, Math.round((Date.parse(point.at) - Date.parse(previous.at)) / DAY))
          : null,
      };
    })
    .reverse();
}

/**
 * A number with its sign shown, for a column where the direction is the point.
 *
 * `decimals` is explicit because the right precision is per-domain, not
 * universal: weight wants one, so that a column of "-1.0" and "-0.8" aligns
 * under tabular-nums, and calories want none, because "+300.0 kcal" claims a
 * tenth of a calorie nobody measured.
 */
export function signed(n, unit = '', decimals = 1) {
  if (n == null) return '\u2014';
  const value = Number(n);
  if (!Number.isFinite(value)) return '\u2014';
  return `${value > 0 ? '+' : ''}${value.toFixed(decimals)}${unit}`;
}

/**
 * "1 day", "2 days" — the plural this project keeps getting wrong.
 *
 * Shipped as "1serving", then "2 serving", then "1 days after the one before",
 * then "1 days logged". Four times is enough to stop writing it by hand in
 * template strings where no test can see it.
 */
export function count(n, singular, plural = `${singular}s`) {
  return `${n} ${n === 1 ? singular : plural}`;
}

/**
 * The gap since the previous weigh-in, in words.
 *
 * Lives here rather than in the template because "1 days" is the mistake this
 * project keeps shipping — it reached production as "1serving" and again as
 * "2 serving" — and a template string is not somewhere a test can reach.
 */
/** "today", "3 days ago", "5 weeks ago", "4 months ago": coarser as it gets older. */
export function agoLabel(days) {
  if (days <= 0) return 'today';
  if (days < 14) return `${count(days, 'day')} ago`;
  if (days < 60) return `${count(Math.round(days / 7), 'week')} ago`;
  return `${count(Math.round(days / 30), 'month')} ago`;
}

export function gapLabel(days) {
  if (days == null) return 'First reading';
  return `${count(days, 'day')} after the one before`;
}

/**
 * Least squares over (days, lb), reported per week because that is the unit
 * people actually think in.
 *
 * r2 is carried out deliberately: a slope through scattered weigh-ins looks
 * exactly as authoritative as a slope through a clean run, and it should not.
 * Under three readings there is no line worth drawing at all.
 */
export function weightTrend(series, { target = null, now = Date.now() } = {}) {
  if (series.length < 3) {
    return { enough: false, points: series.length, needed: 3 };
  }

  const t0 = Date.parse(series[0].at);
  const xs = series.map((p) => (Date.parse(p.at) - t0) / DAY);
  const ys = series.map((p) => p.lb);
  const n = xs.length;

  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - meanX) * (ys[i] - meanY);
    sxx += (xs[i] - meanX) ** 2;
  }
  // Every weigh-in on the same day: a vertical scatter, not a trend.
  if (sxx === 0) return { enough: false, points: n, needed: 3, sameDay: true };

  const slope = sxy / sxx;                       // lb per day
  const intercept = meanY - slope * meanX;

  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    ssRes += (ys[i] - (intercept + slope * xs[i])) ** 2;
    ssTot += (ys[i] - meanY) ** 2;
  }
  const r2 = ssTot === 0 ? 1 : Math.max(0, 1 - ssRes / ssTot);

  const latest = series[series.length - 1];
  const lbPerWeek = round1(slope * 7);

  // Only project when the line actually points at the target. "142 lb by never"
  // is the truthful answer to a slope going the wrong way.
  let projectedAt = null;
  let weeksAway = null;
  if (target != null && slope !== 0) {
    const daysAway = (target - latest.lb) / slope;
    if (daysAway > 0 && daysAway < 365 * 3) {
      projectedAt = new Date(Date.parse(latest.at) + daysAway * DAY).toISOString();
      weeksAway = round1(daysAway / 7);
    }
  }

  return {
    enough: true,
    points: n,
    lbPerWeek,
    direction: lbPerWeek > 0.1 ? 'up' : lbPerWeek < -0.1 ? 'down' : 'flat',
    r2: Math.round(r2 * 100) / 100,
    // A line this scattered should be described, not trusted.
    noisy: r2 < 0.5,
    spanDays: Math.round((Date.parse(latest.at) - t0) / DAY),
    projectedAt,
    weeksAway,
    now,
  };
}

/**
 * This window against the one before it — the "compared to history" question.
 *
 * Averaged rather than compared endpoint-to-endpoint, because day-to-day body
 * weight swings by more than a week of real change.
 */
export function weightWindows(series, days = 7, now = Date.now()) {
  const inWindow = (from, to) => series.filter((p) => {
    const at = Date.parse(p.at);
    return at > from && at <= to;
  });

  const recent = inWindow(now - days * DAY, now);
  const prior = inWindow(now - 2 * days * DAY, now - days * DAY);
  const mean = (rows) => (rows.length ? round1(rows.reduce((a, b) => a + b.lb, 0) / rows.length) : null);

  const recentMean = mean(recent);
  const priorMean = mean(prior);

  return {
    days,
    recent: recentMean,
    prior: priorMean,
    recentCount: recent.length,
    priorCount: prior.length,
    // Null rather than zero when there is nothing to compare against: "no
    // change" and "no data" are different answers.
    change: recentMean != null && priorMean != null ? round1(recentMean - priorMean) : null,
  };
}

/** Highest, lowest and the whole range, which a trend line hides. */
export function weightExtremes(series) {
  if (!series.length) return null;
  const high = series.reduce((a, b) => (b.lb > a.lb ? b : a));
  const low = series.reduce((a, b) => (b.lb < a.lb ? b : a));
  return { high, low, range: round1(high.lb - low.lb) };
}

function round1(n) { return Math.round(n * 10) / 10; }

/**
 * Plot geometry for the weight chart, as data rather than as an SVG string.
 *
 * The older charts here build markup and hand it to x-html, which cannot carry a
 * pointer layer — you get a picture, not a chart you can interrogate. This returns
 * coordinates so the template can render real elements and put a crosshair and a
 * tooltip on them.
 *
 * The y-axis is padded around the data rather than zeroed: body weight varies by
 * two or three pounds against a value near 180, and a zero baseline flattens
 * every real movement into a straight line.
 */
export function weightPlot(series, { width = 100, height = 46, pad = 3, target = null } = {}) {
  if (!series.length) return null;

  const lbs = series.map((p) => p.lb);
  let lo = Math.min(...lbs);
  let hi = Math.max(...lbs);
  if (target != null) { lo = Math.min(lo, target); hi = Math.max(hi, target); }

  // A flat series would divide by zero; give it a pound of air either side.
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const headroom = (hi - lo) * 0.15;
  lo -= headroom;
  hi += headroom;

  const t0 = Date.parse(series[0].at);
  const t1 = Date.parse(series[series.length - 1].at);
  const spanMs = t1 - t0;

  const x = (at) => (spanMs === 0
    ? width / 2
    : pad + ((Date.parse(at) - t0) / spanMs) * (width - pad * 2));
  const y = (lb) => pad + (1 - (lb - lo) / (hi - lo)) * (height - pad * 2);

  const points = series.map((p) => ({
    at: p.at, lb: p.lb,
    x: round2(x(p.at)), y: round2(y(p.lb)),
  }));

  const line = points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ');

  return {
    width, height, points, line,
    // Closed back along the baseline, so the line can carry a soft fill.
    area: `${line} L${points[points.length - 1].x} ${height} L${points[0].x} ${height} Z`,
    targetY: target == null ? null : round2(y(target)),
    lo: round1(lo), hi: round1(hi),
  };
}

function round2(n) { return Math.round(n * 100) / 100; }

// ---- training, in detail ----------------------------------------------------

/**
 * Bars for the weekly-volume chart, as geometry rather than markup.
 *
 * The old chart was an SVG string with `preserveAspectRatio="none"`, which both
 * stretched the bars and left nothing for a pointer to interrogate. These are
 * real coordinates in a real aspect ratio, and `slot` is carried out so the
 * selection layer can turn a pointer x into a week index — a zero-volume week has
 * no rectangle to hit but is still a week you can ask about.
 */
export function volumePlot(weeks, { width = 100, height = 40, gap = 1.4 } = {}) {
  const slot = width / Math.max(weeks.length, 1);
  const max = Math.max(...weeks.map((w) => w.volume), 1);

  return {
    width,
    height,
    slot,
    max,
    bars: weeks.map((week, i) => {
      // A trained week always draws something: 400 lb against a 40k week
      // rounds to nothing, and "no bar" already means "no session".
      const h = week.volume > 0 ? Math.max(0.8, (week.volume / max) * height) : 0;
      return {
        i,
        x: i * slot,
        w: Math.max(slot - gap, 0.5),
        y: height - h,
        h,
        volume: week.volume,
        sessions: week.sessions,
        start: week.start,
      };
    }),
  };
}

/**
 * The numbers around the chart.
 *
 * Averaged over weeks that were actually trained, matching calorieSummary's
 * reasoning that a blank day is not a zero — twelve weeks of history that only
 * contains nine weeks of training should not report a quarter less volume than
 * was lifted.
 *
 * `partial` matters: the current week is compared against a finished one, so
 * the UI has to be able to say the comparison is not yet fair.
 */
export function volumeStats(weeks, { now = Date.now() } = {}) {
  if (!weeks.length) return null;

  const current = weeks[weeks.length - 1];
  const previous = weeks.length > 1 ? weeks[weeks.length - 2] : null;
  const trained = weeks.filter((w) => w.sessions > 0);

  const best = trained.reduce((top, w) => (top && top.volume >= w.volume ? top : w), null);
  const daysIn = Math.min(7, Math.floor((now - current.start.getTime()) / DAY) + 1);

  return {
    current: current.volume,
    previous: previous ? previous.volume : null,
    change: previous ? current.volume - previous.volume : null,
    average: trained.length
      ? Math.round(trained.reduce((sum, w) => sum + w.volume, 0) / trained.length)
      : 0,
    best: best ? { volume: best.volume, start: best.start } : null,
    sessions: weeks.reduce((sum, w) => sum + w.sessions, 0),
    weeksTrained: trained.length,
    weeks: weeks.length,
    perWeek: trained.length
      ? round1(weeks.reduce((sum, w) => sum + w.sessions, 0) / trained.length)
      : 0,
    partial: daysIn < 7,
    daysIn,
  };
}

/**
 * Finished sessions, newest first, with what each one actually contained.
 *
 * Duration comes from the timestamps rather than a stored field, so a session
 * left running and ended later reads as however long it was open. Past six
 * hours that is a forgotten timer rather than a workout — which is a thing this
 * app already sends a notification about — and no duration beats a wrong one.
 */
export function sessionSummaries(index, limit = 12) {
  const out = [];

  for (const session of index.owned) {
    if (!session.ended_at) continue;
    if (out.length >= limit) break;

    const sets = (index.bySession.get(session.id) ?? []).filter((s) => !s.deleted_at);
    const done = sets.filter((s) => s.completed_at);

    // Started, ended, nothing checked off. It is a mis-tap, not a workout, and
    // it read as "Workout · 0 sets · 0 exercises". Tested on completed sets
    // rather than on volume, so a run — which has no tonnage by design — stays.
    if (!done.length) continue;

    const minutes = Math.round(
      (Date.parse(session.ended_at) - Date.parse(session.started_at)) / 60_000);

    out.push({
      id: session.id,
      at: session.started_at,
      name: session.name || 'Workout',
      volume: Math.round(index.volumeBySession.get(session.id) ?? 0),
      sets: done.length,
      exercises: new Set(done.map((s) => s.exercise_id ?? s.exercise_name)).size,
      minutes: minutes > 0 && minutes <= 6 * 60 ? minutes : null,
    });
  }

  return out;
}

// ---- nutrition, in detail ---------------------------------------------------

/**
 * Bars for the calorie chart, plus where the target sits on the same scale.
 *
 * An unlogged day is not a zero-calorie day, so it gets no bar at all rather
 * than a bar of height zero — the gap is the honest mark for "we don't know".
 */
export function caloriePlot(days, { width = 100, height = 40, gap = 1.4 } = {}) {
  const slot = width / Math.max(days.length, 1);
  const target = days.reduce((t, d) => t ?? d.target, null) ?? null;
  const max = Math.max(...days.map((d) => d.kcal), target ?? 0, 1);

  return {
    width,
    height,
    slot,
    max,
    targetY: target ? height - (target / max) * height : null,
    target,
    bars: days.map((day, i) => {
      const h = day.logged && day.kcal > 0 ? Math.max(0.8, (day.kcal / max) * height) : 0;
      return {
        i,
        x: i * slot,
        w: Math.max(slot - gap, 0.5),
        y: height - h,
        h,
        kcal: day.kcal,
        date: day.date,
        label: day.label,
        logged: day.logged,
        target: day.target ?? null,
        over: day.target ? day.kcal > day.target : null,
      };
    }),
  };
}

/**
 * How the logged days sat against their targets.
 *
 * Counted only over days that were logged, and `unlogged` is reported so the
 * card can admit its own gaps instead of implying fourteen clean days. A day
 * within `slack` of target counts as on it: nobody eats to the calorie, and
 * "6 over" is not a miss worth colouring.
 */
export function calorieAdherence(days, { slack = 50 } = {}) {
  const logged = days.filter((d) => d.logged && d.complete === true && d.target);
  if (!logged.length) return null;

  let over = 0;
  let under = 0;
  let on = 0;
  for (const day of logged) {
    const delta = day.kcal - day.target;
    if (Math.abs(delta) <= slack) on += 1;
    else if (delta > 0) over += 1;
    else under += 1;
  }

  const worst = logged.reduce((top, d) =>
    (top && Math.abs(top.kcal - top.target) >= Math.abs(d.kcal - d.target) ? top : d), null);

  return {
    days: logged.length,
    unlogged: days.length - days.filter((d) => d.logged).length,
    over,
    under,
    on,
    slack,
    biggest: worst ? { date: worst.date, kcal: worst.kcal, delta: worst.kcal - worst.target } : null,
  };
}

/**
 * The longest run of consecutive logged days ending today, and the best run in
 * the window. A streak that ended yesterday is not a current streak.
 */
export function loggingStreak(days) {
  let current = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (!days[i].logged) break;
    current += 1;
  }

  let best = 0;
  let run = 0;
  for (const day of days) {
    run = day.logged ? run + 1 : 0;
    if (run > best) best = run;
  }

  return { current, best };
}

// ---- a lift, in detail ------------------------------------------------------

/**
 * One lift's estimated 1RM over time, as a line plus the numbers around it.
 *
 * Built from historyOf, so it is one point per session — the best working set
 * of that day, not every set — because a session's 1RM is what its top set
 * says, and plotting all of them draws the warm-up ramp as a sawtooth.
 *
 * Reuses weightPlot for the geometry: the shape is identical (a value against a
 * date, an axis framed to the data), and there is no reason for two of them.
 */
export function liftDetail(index, lift, { limit = 30 } = {}) {
  const history = historyOf(index, lift.id, lift.name, limit)
    .filter((h) => h.oneRm)
    .reverse();                                   // historyOf is newest-first

  if (!history.length) return null;

  const series = history.map((h) => ({ at: h.date, lb: Math.round(h.oneRm) }));
  const first = series[0];
  const latest = series[series.length - 1];

  return {
    name: lift.name,
    series,
    plot: weightPlot(series, { height: 26 }),
    sessions: history.length,
    best: Math.max(...series.map((p) => p.lb)),
    latest: latest.lb,
    // Over the window shown, not over all time — the card says how long it is.
    change: series.length > 1 ? latest.lb - first.lb : null,
    heaviest: history.reduce((top, h) => (
      top && (top.best?.weight_lb ?? 0) >= (h.best?.weight_lb ?? 0) ? top : h), null),
    recent: history.slice(-6).reverse().map((h) => ({
      at: h.date,
      oneRm: Math.round(h.oneRm),
      weight: h.best?.weight_lb ?? null,
      reps: h.best?.reps ?? null,
      sets: h.sets.filter((s) => s.completed_at && !s.is_warmup).length,
    })),
  };
}

/**
 * Which way a lift is getting better: heavier, more reps, or more work done.
 *
 * Three measures with three units cannot share one axis honestly, so each is
 * indexed to the first session shown: every line starts at 0% and the chart
 * reads as "how far has this moved since then". Weight up while reps dip is a
 * trade, both up is progress, and volume says which of the two the trade
 * favoured.
 *
 * Per session, from completed working sets only:
 *   weight — the heaviest set's load
 *   reps   — that same set's reps (ties on load go to the most reps), so the
 *            two lines describe one real set rather than a mix of two
 *   volume — load × reps summed over the working sets
 *
 * A measure with nothing to index against (a bodyweight lift has no load, so
 * no weight and no volume) is left out rather than drawn flat at zero.
 *
 * @param {object[]} history  historyOf() output, newest first
 */
export function progressPlot(history, { width = 100, height = 46, pad = 3 } = {}) {
  const sessions = history
    .map((entry) => {
      const working = entry.sets.filter((s) => s.completed_at && !s.is_warmup && !s.deleted_at
        && s.distance_m == null && s.duration_s == null && Number(s.reps) > 0);
      if (!working.length) return null;

      const top = working.reduce((best, s) => {
        const w = Number(s.weight_lb) || 0;
        const bw = Number(best.weight_lb) || 0;
        return w > bw || (w === bw && Number(s.reps) > Number(best.reps)) ? s : best;
      });

      return {
        at: entry.date,
        weight: Number(top.weight_lb) || 0,
        reps: Number(top.reps),
        volume: Math.round(volumeOf(working)),
      };
    })
    .filter(Boolean)
    .reverse();                                     // oldest first, for drawing

  if (sessions.length < 2) return null;

  const first = sessions[0];
  const series = PROGRESS_SERIES
    .filter((s) => first[s.key] > 0)
    .map((s) => ({ ...s, base: first[s.key] }));
  if (!series.length) return null;

  const change = (value, base) => Math.round(((value / base) - 1) * 1000) / 10;
  for (const session of sessions) {
    session.pct = Object.fromEntries(series.map((s) => [s.key, change(session[s.key], s.base)]));
  }

  // Framed to the data with 0% always in view: the baseline is the reference
  // every line is read against.
  const all = sessions.flatMap((p) => Object.values(p.pct));
  let lo = Math.min(0, ...all);
  let hi = Math.max(0, ...all);
  if (hi - lo < 10) { const mid = (hi + lo) / 2; lo = mid - 5; hi = mid + 5; }
  const headroom = (hi - lo) * 0.12;
  lo -= headroom;
  hi += headroom;

  const t0 = Date.parse(first.at);
  const spanMs = Date.parse(sessions[sessions.length - 1].at) - t0;
  const x = (at) => (spanMs === 0 ? width / 2 : pad + ((Date.parse(at) - t0) / spanMs) * (width - pad * 2));
  const y = (pct) => pad + (1 - (pct - lo) / (hi - lo)) * (height - pad * 2);

  const points = sessions.map((p) => ({ ...p, x: round2(x(p.at)) }));
  const last = sessions[sessions.length - 1];

  // A time axis: four evenly spaced dates from the first session to the last.
  // Months once the chart spans half a year or more, days below that — "Feb 21"
  // under a 20-month chart says nothing about when.
  const lastAt = Date.parse(last.at);
  const ticks = spanMs === 0
    ? [{ at: last.at, x: round2(width / 2) }]
    : [0, 1 / 3, 2 / 3, 1].map((f) => {
      const at = new Date(t0 + spanMs * f).toISOString();
      return { at, x: round2(x(at)) };
    });

  return {
    width, height, points,
    ticks,
    tickUnit: (lastAt - t0) >= 180 * DAY ? 'month' : 'day',
    zeroY: round2(y(0)),
    lo: Math.round(lo), hi: Math.round(hi),
    since: first.at,
    series: series.map((s) => ({
      key: s.key,
      label: s.label,
      line: points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${round2(y(p.pct[s.key]))}`).join(' '),
      ys: points.map((p) => round2(y(p.pct[s.key]))),
      latest: last.pct[s.key],
    })),
  };
}

// ---- personal records ---------------------------------------------------------

/** Completed, non-warm-up, non-cardio sets with reps: the sets a record can come from. */
function workingSets(sets) {
  return sets.filter((s) => s.completed_at && !s.is_warmup && !s.deleted_at
    && s.distance_m == null && s.duration_s == null && Number(s.reps) > 0);
}

/** Heaviest set, ties to the most reps. */
function topSet(sets) {
  return sets.reduce((best, s) => {
    const w = Number(s.weight_lb) || 0;
    const bw = Number(best.weight_lb) || 0;
    return w > bw || (w === bw && Number(s.reps) > Number(best.reps)) ? s : best;
  });
}

/**
 * How far back a record has to beat. Six months, not all time: a lifter coming
 * back from a break or partway through a cut is measured against where they
 * have been lately, so a record is something they can actually set this month.
 */
export const RECORD_WINDOW_DAYS = 182;

/**
 * One lift's sessions, oldest first, each marked with the records it set.
 *
 * A session sets a record when, against the six months before it, it has:
 *   weight — a heavier top set
 *   reps   — more reps at some weight than any set in that window at that
 *            weight or heavier (so 225 × 9 beats 225 × 8 and 235 × 8, but not
 *            205 × 12)
 *   1rm    — a higher estimated 1RM
 * A session with nothing in its window — the first, or the first back after a
 * long break — is a baseline and sets none: there is nothing to beat.
 *
 * Shared by the PR timeline and the stall check, so "improved" means one thing.
 *
 * @param {object[]} history  historyOf() output, newest first
 */
export function recordWalk(history, { window = RECORD_WINDOW_DAYS } = {}) {
  const seen = [];                 // every earlier working set, as {t, weight, reps, rm}
  const out = [];

  for (const entry of history.slice().reverse()) {
    const sets = workingSets(entry.sets);
    if (!sets.length) continue;

    const t = Date.parse(entry.date);
    const prior = seen.filter((p) => p.t >= t - window * DAY);

    const top = topSet(sets);
    const topWeight = Number(top.weight_lb) || 0;
    const rms = sets.map((s) => ({ s, rm: estimate1RM(Number(s.weight_lb) || 0, Number(s.reps)) || 0 }));
    const bestOfDay = rms.reduce((a, b) => (b.rm > a.rm ? b : a));

    const kinds = [];
    let repSet = null;
    if (prior.length) {
      const heaviest = Math.max(...prior.map((p) => p.weight));
      const bestRm = Math.max(...prior.map((p) => p.rm));
      if (topWeight > heaviest) kinds.push('weight');
      if (bestOfDay.rm > bestRm && topWeight > 0) kinds.push('1rm');
      for (const s of sets) {
        const w = Number(s.weight_lb) || 0;
        const earlier = prior.filter((p) => p.weight >= w);
        if (!earlier.length) continue;                  // heavier than the window: a weight record, not a rep one
        if (Number(s.reps) > Math.max(...earlier.map((p) => p.reps))
            && (!repSet || w > (Number(repSet.weight_lb) || 0))) repSet = s;
      }
      if (repSet) kinds.push('reps');
    }

    out.push({
      at: entry.date,
      sessionId: entry.session?.id ?? null,
      top: { weight: topWeight, reps: Number(top.reps) },
      rm: bestOfDay.rm,
      repSet: repSet && { weight: Number(repSet.weight_lb) || 0, reps: Number(repSet.reps) },
      kinds,
      baseline: !prior.length,
    });

    for (const { s, rm } of rms) seen.push({ t, weight: Number(s.weight_lb) || 0, reps: Number(s.reps), rm });
  }
  return out;
}

/** The display name an exercise was last logged under: a snapshot, never a live lookup. */
function nameOf(history) {
  for (const entry of history) {
    const named = entry.sets.find((s) => s.exercise_name);
    if (named) return named.exercise_name;
  }
  return '';
}

/**
 * Every record you have set, newest first, plus the date of each lift's latest.
 *
 * @returns {{ events: object[], lastByKey: Map<string, string> }}
 */
export function prTimeline(index, { limit = 25 } = {}) {
  const events = [];
  const lastByKey = new Map();

  for (const key of index.byExercise.keys()) {
    const history = historyOf(index, key, key, Infinity);
    if (!history.length) continue;
    const name = nameOf(history);

    for (const session of recordWalk(history)) {
      if (!session.kinds.length) continue;
      events.push({ key, name, ...session });
      lastByKey.set(key, session.at);            // oldest first, so the last write wins
    }
  }

  events.sort((a, b) => (a.at < b.at ? 1 : -1));
  return { events: events.slice(0, limit), lastByKey };
}

/** Sessions without a record before a lift counts as stalled. */
export const STALL_SESSIONS = 3;

/**
 * The most reps the nudge will ask for before it asks for more weight instead.
 * Heavy compound lifts stop at 8: a 12-rep squat or deadlift set is mostly a
 * conditioning test, and not the way anyone wants to set a squat record.
 */
export const REP_CEILING = { heavy: 8, default: 12 };

const HEAVY = /squat|deadlift|^(flat )?bench press( \(barbell\))?$|^(standing )?(overhead|military) press( \(barbell\))?$/i;

export function repCeiling(name) {
  return HEAVY.test(String(name ?? '').trim()) ? REP_CEILING.heavy : REP_CEILING.default;
}

/**
 * The fewest reps a suggestion asks for once it has moved up in weight. Above
 * anything lifted lately, a single is technically a record, and "try 250 × 1"
 * is no use to anyone — so a heavier suggestion asks for a real set: 5 reps on
 * the heavy lifts, 8 on everything else (the bottom of the usual ranges).
 */
export const REP_FLOOR = { heavy: 5, default: 8 };

export function repFloor(name) {
  return HEAVY.test(String(name ?? '').trim()) ? REP_FLOOR.heavy : REP_FLOOR.default;
}

/**
 * The most reps ever done at each weight, as [{weight, reps}] heaviest first —
 * everything a new set has to beat to be a rep or weight record.
 */
function frontierOf(history) {
  const best = new Map();
  for (const entry of history) {
    for (const s of workingSets(entry.sets)) {
      const w = Number(s.weight_lb) || 0;
      best.set(w, Math.max(best.get(w) ?? 0, Number(s.reps)));
    }
  }
  return [...best].map(([weight, reps]) => ({ weight, reps })).sort((a, b) => b.weight - a.weight);
}

/** Most reps ever done at `weight` or heavier, or 0 if nothing that heavy has been lifted. */
function repsToBeat(frontier, weight) {
  let most = 0;
  for (const p of frontier) if (p.weight >= weight) most = Math.max(most, p.reps);
  return most;
}

/**
 * Whether a set is a record against what came before it: more reps than ever at
 * its weight or heavier, which covers a heavier-than-ever set too (nothing to
 * beat, so any rep counts). The same rule recordWalk applies session by session.
 */
export function beatsFrontier(set, frontier) {
  if (!set?.completed_at || set.is_warmup || set.deleted_at) return false;
  if (set.distance_m != null || set.duration_s != null) return false;
  const reps = Number(set.reps);
  if (!(reps > 0)) return false;
  return reps > repsToBeat(frontier, Number(set.weight_lb) || 0);
}

/**
 * Whether a lift has stopped moving, and the smallest step that would move it.
 *
 * Stalled is STALL_SESSIONS sessions in a row with no record of any kind since
 * the last one (or since the baseline). The next step is the smallest set that
 * would actually be a record at the weight you are lifting now: one more rep
 * than you have ever done at that weight or heavier. If that is more reps than
 * the lift's ceiling (repCeiling), the weight goes up five pounds at a time
 * until a record fits under it — which, past your heaviest ever set at that
 * many reps, can be a heavy single or double. Bodyweight lifts cap the same
 * way: past the ceiling the step is added weight — +5 lb on a belt or between
 * the feet — and `addedWeight` says the weight is on top of body weight.
 *
 * `frontier` goes out with it so the session screen can tell, set by set, when
 * the stall is broken.
 *
 * @param {object[]} history  historyOf() output, newest first, finished sessions
 */
export function stallFor(history, { ceiling = REP_CEILING.default, floor = REP_FLOOR.default, now = Date.now(), window = RECORD_WINDOW_DAYS } = {}) {
  const walk = recordWalk(history, { window });
  if (walk.length < STALL_SESSIONS + 1) return null;

  // A baseline (first session, or first back after a break) restarts the count
  // the same way a record does: there was nothing to beat before it.
  let lastProgress = 0;
  walk.forEach((s, i) => { if (s.kinds.length || s.baseline) lastProgress = i; });
  const since = walk.length - 1 - lastProgress;
  if (since < STALL_SESSIONS) return null;

  // What today's session has to beat: the last six months, as recordWalk will
  // judge it. Nothing in that window means today is a baseline, not a stall.
  const recent = history.filter((h) => Date.parse(h.date) >= now - window * DAY);
  if (!recent.length) return null;
  const frontier = frontierOf(recent);
  const { weight, reps } = walk[walk.length - 1].top;

  let next = { weight, reps: repsToBeat(frontier, weight) + 1 };
  // Above the heaviest recent set the floor is enough for a record, and the
  // floor is under the ceiling, so this always ends.
  while (next.reps > ceiling) {
    const up = next.weight + 5;
    next = { weight: up, reps: Math.max(repsToBeat(frontier, up) + 1, Math.min(floor, ceiling)) };
  }

  return { since, top: { weight, reps }, next, frontier, addedWeight: !weight };
}

/**
 * Every stalled lift, keyed as the index keys exercises. Built once per data
 * refresh rather than per render: the session screen re-renders on every rep.
 *
 * The running session is left out, so the flag describes the sessions before
 * today and does not flicker while you are halfway through beating it.
 */
export function stallMap(index, excludeSessionId = null, { now = Date.now() } = {}) {
  const out = new Map();
  for (const key of index.byExercise.keys()) {
    const history = historyOf(index, key, key, Infinity)
      .filter((h) => h.session?.ended_at && h.session.id !== excludeSessionId);
    const name = nameOf(history);
    const stall = stallFor(history, { ceiling: repCeiling(name), floor: repFloor(name), now });
    if (stall) out.set(key, stall);
  }
  return out;
}

// ---- strength for your size ---------------------------------------------------

/**
 * Estimated 1RM as a multiple of body weight, now and about three months ago.
 *
 * Each session is paired with the weigh-in nearest to it, within two weeks; a
 * session with no weigh-in that close has no ratio rather than a guessed one.
 * During a cut this is the line that should hold steady or climb while the plain
 * 1RM sags — keeping strength as the scale drops is the win it shows.
 *
 * @param {object[]} history  historyOf() output, newest first
 * @param {{at: string, lb: number}[]} weights  body weight, oldest first
 */
export function relativeStrength(history, weights, { window = 90, near = 14 } = {}) {
  if (!weights?.length) return null;

  const ratioAt = (entry) => {
    if (!entry.oneRm) return null;
    const t = Date.parse(entry.date);
    let best = null;
    for (const w of weights) {
      const gap = Math.abs(Date.parse(w.at) - t);
      if (gap <= near * DAY && (!best || gap < best.gap)) best = { gap, lb: w.lb };
    }
    return best ? Math.round((entry.oneRm / best.lb) * 100) / 100 : null;
  };

  const now = history.find((h) => ratioAt(h) != null);
  if (!now) return null;

  const from = Date.parse(now.date) - window * DAY;
  const earlier = history
    .filter((h) => Date.parse(h.date) >= from && Date.parse(h.date) <= Date.parse(now.date) - 30 * DAY)
    .reverse()
    .find((h) => ratioAt(h) != null);

  return {
    ratio: ratioAt(now),
    then: earlier ? { ratio: ratioAt(earlier), at: earlier.date } : null,
  };
}

// ---- against other lifters ------------------------------------------------------

/**
 * Each rated free-weight lift you have logged, ranked against the standards for
 * your sex at your body weight, plus a DOTS score when the big three are recent.
 *
 * A lift logged under more than one name ("Squat" and "Squat (Barbell)" from an
 * import) is rated from whichever was trained most recently. A lift whose latest
 * session has no weigh-in within two weeks is listed but not rated — see
 * relativeStrength — rather than rated against a body weight from another time.
 *
 * @param {{at: string, lb: number}[]} weights  body weight, oldest first
 */
export function standings(index, weights, sex, { now = Date.now(), dotsWithin = 180 } = {}) {
  const latestByLift = new Map();

  for (const [key, sets] of index.byExercise) {
    const name = sets.find((s) => s.exercise_name)?.exercise_name ?? '';
    const lift = liftKey(name);
    if (!lift) continue;
    const history = historyOf(index, key, key, Infinity).filter((h) => h.oneRm);
    if (!history.length) continue;
    const held = latestByLift.get(lift);
    if (!held || history[0].date > held.history[0].date) latestByLift.set(lift, { name, history });
  }

  const bodyWeight = weights?.length ? weights[weights.length - 1].lb : null;

  const rows = Object.keys(STANDARDS)
    .filter((lift) => latestByLift.has(lift))
    .map((lift) => {
      const { name, history } = latestByLift.get(lift);
      // The latest session only: the 1RM, the date and the rating shown together
      // must all be the same session's.
      const rel = relativeStrength(history.slice(0, 1), weights);
      const rating = rel && sex ? rate(lift, sex, rel.ratio) : null;
      return {
        lift,
        label: STANDARDS[lift].label,
        name,
        oneRm: Math.round(history[0].oneRm),
        at: history[0].date,
        ratio: rel?.ratio ?? null,
        rating,
        nextLb: rating?.next && bodyWeight ? Math.round((rating.next.ratio * bodyWeight) / 5) * 5 : null,
      };
    });

  // DOTS needs all three, each recent enough to describe the same lifter.
  const big = ['squat', 'bench', 'deadlift'].map((l) => rows.find((r) => r.lift === l));
  const recent = big.every((r) => r && now - Date.parse(r.at) <= dotsWithin * DAY);
  const total = recent ? big.reduce((sum, r) => sum + r.oneRm, 0) : null;

  return {
    rows,
    dots: total && sex && bodyWeight ? { score: dots(total, bodyWeight, sex), total, bodyWeight } : null,
  };
}

// Fixed order, so a lift with no load (weight and volume dropped) keeps reps in
// its own colour rather than inheriting the first slot's.
const PROGRESS_SERIES = [
  { key: 'weight', label: 'Weight' },
  { key: 'reps', label: 'Reps' },
  { key: 'volume', label: 'Volume' },
];

// ---- consistency ------------------------------------------------------------

/**
 * Distinct local dates that carry a finished session, newest first.
 *
 * Local, not UTC: a 9pm workout in Denver is a different UTC date, and a streak
 * that breaks because you trained late is not a streak anyone would keep.
 */
function trainedDays(index) {
  const days = new Set();
  for (const session of index.owned) {
    if (!session.ended_at || session.deleted_at) continue;
    days.add(toDateOnly(new Date(session.started_at)));
  }
  return [...days].sort().reverse();
}

/** Consecutive entries in `has`, walking back one step at a time from `from`. */
function runLength(has, from, step) {
  let n = 0;
  for (let cursor = from; has(cursor); cursor = step(cursor)) n += 1;
  return n;
}

/**
 * Day and week streaks, the gaps between, and the longest of each.
 *
 * Both streaks are forgiving of the period you are still in: not having trained
 * yet today does not end a run at 6am. So the count starts at today, and if
 * today is empty it starts at yesterday instead — a rest day only breaks the
 * streak once a second one follows it. Weeks work the same way against the
 * Monday-anchored week, which is what weeklyTraining already uses.
 */
export function trainingConsistency(index, { now = Date.now() } = {}) {
  const days = trainedDays(index);
  if (!days.length) {
    return {
      any: false, dayStreak: 0, weekStreak: 0, bestDayStreak: 0, bestWeekStreak: 0,
      daysSinceLast: null, longestGap: null, lastAt: null, sessions: 0, trainedDays: 0,
    };
  }

  const dayset = new Set(days);
  const today = dayBounds(new Date(now)).start;
  const hasDay = (d) => dayset.has(toDateOnly(d));
  const backOne = (d) => addDays(d, -1);

  // Today if it counts, else yesterday — see the note above about 6am.
  const dayAnchor = hasDay(today) ? today : addDays(today, -1);

  const weekset = new Set(days.map((d) => toDateOnly(weekStart(fromDateOnly(d)))));
  const thisWeek = weekStart(today);
  const hasWeek = (w) => weekset.has(toDateOnly(w));
  const backWeek = (w) => addDays(w, -7);
  const weekAnchor = hasWeek(thisWeek) ? thisWeek : addDays(thisWeek, -7);

  // Longest runs ever: walk the sorted days once rather than probing every date.
  const ascending = [...days].reverse().map(fromDateOnly);
  let bestDayStreak = 1;
  let dayRun = 1;
  let longestGap = 0;
  for (let i = 1; i < ascending.length; i++) {
    const gap = Math.round((ascending[i] - ascending[i - 1]) / DAY);
    if (gap > longestGap) longestGap = gap;
    dayRun = gap === 1 ? dayRun + 1 : 1;
    if (dayRun > bestDayStreak) bestDayStreak = dayRun;
  }

  const weeksAscending = [...weekset].sort().map(fromDateOnly);
  let bestWeekStreak = 1;
  let weekRun = 1;
  for (let i = 1; i < weeksAscending.length; i++) {
    weekRun = Math.round((weeksAscending[i] - weeksAscending[i - 1]) / DAY) === 7 ? weekRun + 1 : 1;
    if (weekRun > bestWeekStreak) bestWeekStreak = weekRun;
  }

  const lastAt = index.owned.find((s) => s.ended_at && !s.deleted_at)?.started_at ?? null;

  return {
    any: true,
    dayStreak: runLength(hasDay, dayAnchor, backOne),
    weekStreak: runLength(hasWeek, weekAnchor, backWeek),
    bestDayStreak,
    bestWeekStreak,
    daysSinceLast: Math.round((today - fromDateOnly(days[0])) / DAY),
    longestGap,
    lastAt,
    sessions: index.owned.filter((s) => s.ended_at && !s.deleted_at).length,
    trainedDays: days.length,
  };
}

/**
 * A day grid for the last `weeks` weeks, Monday-anchored, oldest column first.
 *
 * Trained or not is the signal, so it is one hue at two steps rather than a
 * gradient — volume already has its own chart, and shading these by tonnage
 * would make a light day look like a missed one.
 */
export function trainingGrid(index, { weeks = 12, now = Date.now() } = {}) {
  const days = new Set(trainedDays(index));
  const sessionsByDay = new Map();
  for (const session of index.owned) {
    if (!session.ended_at || session.deleted_at) continue;
    const key = toDateOnly(new Date(session.started_at));
    sessionsByDay.set(key, (sessionsByDay.get(key) ?? 0) + 1);
  }

  const today = dayBounds(new Date(now)).start;
  const firstColumn = addDays(weekStart(today), -(weeks - 1) * 7);
  const columns = [];

  for (let w = 0; w < weeks; w++) {
    const cells = [];
    for (let d = 0; d < 7; d++) {
      const date = addDays(firstColumn, w * 7 + d);
      const key = toDateOnly(date);
      cells.push({
        date,
        key,
        trained: days.has(key),
        sessions: sessionsByDay.get(key) ?? 0,
        future: date > today,
      });
    }
    columns.push({ start: addDays(firstColumn, w * 7), cells });
  }

  return columns;
}

/**
 * What to say when a workout is finished.
 *
 * The specific line always wins over the generic one: "longest run yet" beats a
 * stock phrase, and coming back after two weeks off deserves acknowledging
 * rather than being told the streak is 1. Only when nothing notable happened
 * does it reach for the list.
 *
 * `pick` is injectable so the tests are not at the mercy of Math.random.
 */
const ENCOURAGEMENT = [
  'Logged. That is the part most people skip.',
  'Another one in the bank.',
  'That is the work. See you next time.',
  'Done is the whole point.',
  'Banked. Nothing else to prove today.',
  'One more than yesterday.',
];

export function finishNote(consistency, session = {}, { pick = null } = {}) {
  const choose = pick ?? ((list) => list[Math.floor(Math.random() * list.length)]);
  const { dayStreak = 0, weekStreak = 0, bestDayStreak = 0, bestWeekStreak = 0, sessions = 0 } = consistency ?? {};

  const headline = weekStreak > 1 ? count(weekStreak, 'week') + ' in a row'
    : dayStreak > 1 ? count(dayStreak, 'day') + ' in a row'
      : 'Workout done';

  if (sessions <= 1) return { headline: 'First one logged', note: 'That is the hard one. The rest are easier.' };

  if (dayStreak > 1 && dayStreak >= bestDayStreak) {
    return { headline, note: `${count(dayStreak, 'day')} straight — your longest run yet.` };
  }
  if (weekStreak > 1 && weekStreak >= bestWeekStreak) {
    return { headline, note: `${count(weekStreak, 'week')} without missing one. Best you have done.` };
  }
  // Only meaningful before this session extended the streak to 1.
  if (weekStreak <= 1 && dayStreak <= 1 && bestWeekStreak > 1) {
    return { headline: 'Back at it', note: 'The streak restarts today. That is all a streak ever is.' };
  }
  if (weekStreak > 1) {
    return { headline, note: `Keep it up and next week makes ${weekStreak + 1}.` };
  }

  return { headline, note: choose(ENCOURAGEMENT) };
}

// ---- the Stats tabs ------------------------------------------------------------

/** The tabs the Stats screen splits into, in their first order. */
export const STATS_TABS = {
  food:     { label: 'Food',     sub: 'Calories by day, days on target' },
  body:     { label: 'Body',     sub: 'Weight against your goal, progress photos' },
  training: { label: 'Training', sub: 'Streak, volume, sets, records, best lifts' },
  goals:    { label: 'Goals',    sub: 'Weight goal, daily targets, sets per muscle' },
};

/**
 * A saved tab arrangement, made safe to use: every tab exactly once in the
 * order (unknown ones dropped, missing ones added at the end), and at least
 * one tab left showing. Saved per phone, so it may come from an older version
 * of the app that had different tabs.
 */
export function normaliseStatsTabs(saved) {
  const known = Object.keys(STATS_TABS);
  const order = [...new Set((saved?.order ?? []).filter((k) => known.includes(k)))];
  for (const k of known) if (!order.includes(k)) order.push(k);
  let hidden = [...new Set((saved?.hidden ?? []).filter((k) => known.includes(k)))];
  if (hidden.length >= known.length) hidden = [];
  return { order, hidden };
}
