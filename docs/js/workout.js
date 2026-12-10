/**
 * workout.js — training domain logic.
 *
 * Same rules as food.js: works off arrays already in IndexedDB, never touches
 * the network. A gym is the worst signal environment either of us will be in,
 * so a set must land the instant the check is tapped.
 */

import * as local from './local.js';
import * as sync from './sync.js';
import { muscleFor, movementFor } from './muscle-map.js';

export const DEFAULT_REST_SECONDS = 120;

// ---- sessions --------------------------------------------------------------

/** The workout in progress, if any. Only one can be open at a time. */
export function activeSession(sessions, ownerEmail) {
  return sessions
    .filter((s) => s.owner_email === ownerEmail && !s.deleted_at && !s.ended_at)
    .sort((a, b) => (a.started_at < b.started_at ? 1 : -1))[0] ?? null;
}

export function recentSessions(sessions, ownerEmail, limit = 10) {
  return sessions
    .filter((s) => s.owner_email === ownerEmail && !s.deleted_at && s.ended_at)
    .sort((a, b) => (a.started_at < b.started_at ? 1 : -1))
    .slice(0, limit);
}

export async function startSession({ name, routineId, ownerEmail }) {
  const session = await local.save('sessions', {
    name: name || null,
    routine_id: routineId ?? null,
    started_at: new Date().toISOString(),
    ended_at: null,
  }, ownerEmail);

  sync.nudge();
  return session;
}

/**
 * When this workout last actually did anything: the newest checked set.
 *
 * The truth the finish sheet offers when a session was left running — the same
 * definition the idle-workout push uses server-side, because "when you stopped"
 * and "when you remembered the app" are different times, often by hours.
 */
export function lastActivityAt(sets) {
  let newest = null;
  for (const s of sets) {
    if (s.deleted_at || !s.completed_at) continue;
    if (!newest || s.completed_at > newest) newest = s.completed_at;
  }
  return newest;
}

/**
 * The end a stated duration produces, for the finish sheet.
 *
 * "It was about an hour" is how Carter actually remembers a workout, and unlike
 * a wall-clock time it carries no date ambiguity — start plus an hour is one
 * moment whatever day it is, which is why this replaced a resolver that had to
 * guess which day "18:42" meant.
 *
 * Clamped into [started_at, now]: a workout cannot end before it began or after
 * the present. The sheet shows the duration the clamp produces, so entering
 * more time than has elapsed visibly falls back to "so far" rather than
 * silently storing the future.
 */
export function endFromDuration(startedAt, minutes, now = new Date()) {
  const start = new Date(startedAt);
  const wanted = Number(minutes);

  if (!Number.isFinite(wanted) || wanted <= 0) return start;

  const end = new Date(start.getTime() + Math.round(wanted) * 60_000);
  if (end > now) return now < start ? start : now;
  return end;
}

/** @param endedAt  optional — for workouts finished later than they ended. */
export async function finishSession(session, endedAt = null) {
  const started = new Date(session.started_at);
  const wanted = endedAt ? new Date(endedAt) : new Date();

  const saved = await local.save('sessions', {
    ...session,
    ended_at: (wanted < started ? started : wanted).toISOString(),
  }, session.owner_email);

  sync.nudge();
  return saved;
}

export async function discardSession(session, sets) {
  for (const set of setsForSession(sets, session.id)) {
    await local.remove('session_sets', set.id);
  }
  await local.remove('sessions', session.id);
  sync.nudge();
}

// ---- sets ------------------------------------------------------------------

export function setsForSession(sets, sessionId) {
  return sets
    .filter((s) => s.session_id === sessionId && !s.deleted_at)
    .sort((a, b) => a.set_index - b.set_index);
}

/**
 * Sets grouped by exercise, in the order the exercises were first added — so
 * the screen matches the order you actually worked through them.
 */
export function groupByExercise(sets) {
  const groups = new Map();

  for (const set of sets) {
    const key = set.exercise_id ?? set.exercise_name;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        exerciseId: set.exercise_id,
        name: set.exercise_name,
        supersetId: null,
        sets: [],
      });
    }
    const group = groups.get(key);
    group.sets.push(set);
    // Any of its sets will do: a warm-up added before linking may not carry it.
    group.supersetId ??= set.superset_id ?? null;
  }

  return [...groups.values()];
}

// ---- supersets ------------------------------------------------------------------
//
// A superset is exercises done back to back, resting only after the round. It
// is stored as a shared superset_id on every set of each exercise in it (and on
// a routine's exercises), and an exercise is in one only while it sits next to
// another with the same id: drag one away and it is on its own again, drag it
// back and it rejoins. Anything with `supersetId` works here — workout cards and
// routine rows alike.

/** Each item with `superset`: 'first', 'middle' or 'last' of its run, or null. */
export function markSupersets(items) {
  return items.map((item, i) => {
    const id = item.supersetId;
    const before = Boolean(id) && items[i - 1]?.supersetId === id;
    const after = Boolean(id) && items[i + 1]?.supersetId === id;
    const superset = !before && !after ? null : !before ? 'first' : !after ? 'last' : 'middle';
    return { ...item, superset };
  });
}

/** The run of items around index i that share its superset, or just it. */
function runAt(items, i) {
  const id = items[i]?.supersetId;
  if (!id) return [items[i]];
  let from = i;
  let to = i;
  while (items[from - 1]?.supersetId === id) from--;
  while (items[to + 1]?.supersetId === id) to++;
  return items.slice(from, to + 1);
}

/**
 * Join an item to the one after it: both, and any superset either is already
 * in, end up with one id. Returns { id, members } to write, or null when there
 * is nothing after it.
 */
export function supersetWithNext(items, key) {
  const i = items.findIndex((item) => item.key === key);
  if (i === -1 || i === items.length - 1) return null;
  const id = items[i].supersetId || items[i + 1].supersetId || crypto.randomUUID();
  const members = [...new Set([...runAt(items, i), ...runAt(items, i + 1)])];
  return { id, members };
}

/**
 * Join another item to this one's superset, moving it to just after the run
 * so the round is done in one go. Returns { id, members, order } — order is the
 * whole list as it should now stand — or null when the target is already in
 * it. A pair starts a new id: a lone item's leftover id may still be shared
 * with a card somewhere else in the list.
 */
export function supersetJoin(items, key, targetKey) {
  const i = items.findIndex((item) => item.key === key);
  const target = items.find((item) => item.key === targetKey);
  if (i === -1 || !target) return null;
  const run = runAt(items, i);
  if (run.includes(target)) return null;
  const id = run.length > 1 ? items[i].supersetId : crypto.randomUUID();
  const rest = items.filter((item) => item !== target);
  const end = rest.indexOf(run[run.length - 1]);
  const order = [...rest.slice(0, end + 1), target, ...rest.slice(end + 1)];
  return { id, members: [...run, target], order };
}

/**
 * Take an item out of its superset. Returns the items to clear: it, and anyone
 * left on their own by it going — a pair split is no superset at all.
 */
export function leaveSuperset(items, key) {
  const i = items.findIndex((item) => item.key === key);
  if (i === -1 || !items[i].supersetId) return [];
  const after = items.map((item, j) => (j === i ? { ...item, supersetId: null } : item));
  const alone = markSupersets(after).filter((item, j) => j !== i && item.supersetId && !item.superset);
  return [items[i], ...items.filter((item) => alone.some((a) => a.key === item.key))];
}

/**
 * Unlink an item from the one after it, splitting its superset there. Returns
 * [{ item, id }] to write: each side keeps going as a superset if it still has
 * two or more, and a side of one is on its own.
 */
export function splitSupersetAfter(items, key) {
  const i = items.findIndex((item) => item.key === key);
  if (i === -1 || !items[i].supersetId || items[i + 1]?.supersetId !== items[i].supersetId) return [];
  const run = runAt(items, i);
  const at = run.indexOf(items[i]);
  const head = run.slice(0, at + 1);
  const tail = run.slice(at + 1);
  const tailId = tail.length > 1 ? crypto.randomUUID() : null;
  return [
    ...(head.length === 1 ? [{ item: head[0], id: null }] : []),
    ...tail.map((item) => ({ item, id: tailId })),
  ];
}

/**
 * What ticking a set means for the rest clock. Inside a superset, not after
 * the last exercise of the round: no rest, and `next` is the set to go to — the
 * next exercise in it with one still to do. After the round, or with nothing
 * left to go to: rest.
 */
export function afterTick(groups, setId) {
  const marked = markSupersets(groups);
  const i = marked.findIndex((g) => g.sets.some((s) => s.id === setId));
  if (i === -1 || !marked[i].superset) return { rest: true, next: null };
  // The last of the round has nothing after it in the run, so falls through to rest.
  for (let j = i + 1; j < marked.length && marked[j].supersetId === marked[i].supersetId; j++) {
    const next = marked[j].sets.find((s) => !s.completed_at);
    if (next) return { rest: false, next };
  }
  return { rest: true, next: null };
}

/** Put a workout card's sets into a superset, or out of one (null). Writes only what changes. */
export async function setSupersetOf(group, id) {
  for (const set of group.sets) {
    if ((set.superset_id ?? null) !== id) await updateSet(set, { superset_id: id });
  }
}

/**
 * Sets to open an exercise with when nothing else says how many: no routine plan
 * and no history. Three is the working default — a single row meant two taps of
 * "add set" before almost every first-time exercise could start.
 */
export const DEFAULT_SETS = 3;

/**
 * How many sets to open an exercise with when you add it mid-workout.
 *
 * As many as you did last time it appeared, and the default when there is no
 * last time. Adding an exercise used to give a single blank row, so a four-set
 * exercise meant three taps of "add set" before you could start — while the
 * same exercise arriving from a routine opened with its planned count.
 *
 * The rows stay empty on purpose, exactly like the planned ones: last time's
 * numbers show as placeholders per position, and checking a set without typing
 * adopts them. Writing the values in instead would mean clearing a box to change
 * one, which is the thing the placeholder convention exists to avoid.
 */
export function openingSets(previous) {
  return (previous ?? []).length || DEFAULT_SETS;
}

export async function addSet({ session, exercise, weight, reps, isWarmup, ownerEmail, existingSets, supersetId = null }) {
  const forExercise = existingSets.filter((s) => (s.exercise_id ?? s.exercise_name) === (exercise.id ?? exercise.name));
  // After the highest, not the count: with a set deleted the count is one
  // short, and the new set took the same place as the last one.
  const nextIndex = existingSets.reduce((n, s) => Math.max(n, (Number(s.set_index) || 0) + 1), 0);

  const set = await local.save('session_sets', {
    session_id: session.id,
    exercise_id: exercise.id ?? null,
    // Snapshotted for the same reason food_log snapshots macros: renaming or
    // deleting an exercise must not corrupt training history.
    exercise_name: exercise.name,
    set_index: nextIndex,
    weight_lb: weight == null ? null : Number(weight),
    reps: reps == null ? null : Number(reps),
    is_warmup: Boolean(isWarmup),
    completed_at: null,
    superset_id: supersetId,
  }, ownerEmail);

  sync.nudge();
  return { set, positionWithinExercise: forExercise.length + 1 };
}

/**
 * Change one field of a set.
 *
 * Two things are needed to stop the checkmark reverting reps you just typed, and
 * only having the first was why it kept coming back:
 *
 *  1. Re-read the stored row instead of trusting the caller's copy. Handlers
 *     close over the set as it was when the row rendered, which is a revision
 *     behind by the time `click` runs.
 *  2. Serialise per row. Re-reading makes this a read-modify-write, and `change`
 *     and `click` are separate listeners that do not await each other — so the
 *     click's read could land before the change's write and merge the checkmark
 *     into the old reps, putting the prefilled default back.
 */
export async function updateSet(set, fields) {
  const saved = await local.serialise(`session_sets:${set.id}`, async () => {
    const current = (await local.get('session_sets', set.id)) ?? set;
    return local.save('session_sets', { ...current, ...fields }, set.owner_email);
  });

  sync.nudge();
  return saved;
}

export async function removeSet(id) {
  const row = await local.remove('session_sets', id);
  sync.nudge();
  return row;
}

/**
 * Write a session's sets back in the order given, renumbering as it goes.
 *
 * `set_index` is what every reader orders by — the set rows, and the exercise
 * cards through groupByExercise's first-appearance rule — so moving an exercise
 * or slotting a warm-up in front of its working sets is entirely a matter of
 * renumbering. Rows whose index already matches are skipped, so a reorder writes
 * only what actually moved.
 */
export async function reindexSets(ordered) {
  const written = [];

  for (const [index, set] of ordered.entries()) {
    if (set.set_index === index) continue;
    written.push(await updateSet(set, { set_index: index }));
  }

  return written;
}

/**
 * Move one item to an index, leaving the input alone.
 *
 * Exercise cards, routines and a routine's exercises all mean the same thing by
 * "reorder" and differ only in how an item is identified, so they share this
 * rather than each carrying their own copy of the splice.
 */
function moveTo(list, matches, toIndex) {
  const from = list.findIndex(matches);
  if (from === -1) return list;

  const next = list.slice();
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, moved);
  return next;
}

/** Exercise cards in display order, which is what a reorder rearranges. */
export function orderGroups(groups, fromKey, toIndex) {
  return moveTo(groups, (g) => g.key === fromKey, toIndex);
}

/**
 * Add a warm-up to an exercise, ahead of its working sets.
 *
 * Warm-ups come first or they are not warm-ups. addSet can only append to the
 * session, so the set is created and then the whole session is renumbered with
 * it slotted into the front of its own group.
 */
export async function addWarmupSet({ session, group, exercise, weight, ownerEmail, existingSets }) {
  const { set } = await addSet({
    session, exercise, weight, reps: null, isWarmup: true, ownerEmail, existingSets,
    supersetId: group.supersetId ?? null,
  });

  const keyOf = (s) => s.exercise_id ?? s.exercise_name;
  const ordered = [];
  let placed = false;

  for (const s of existingSets) {
    // In front of the first set of this exercise that is not itself a warm-up.
    if (!placed && keyOf(s) === group.key && !s.is_warmup) {
      ordered.push(set);
      placed = true;
    }
    ordered.push(s);
  }
  if (!placed) ordered.push(set);

  await reindexSets(ordered);
  return set;
}

/**
 * Another round of the same exercise: as many more sets as it already has,
 * carrying its current loads.
 *
 * They land in the same card rather than a second one, because a card *is* an
 * exercise here — groupByExercise keys on the exercise, and giving one exercise
 * two independent cards would need an instance column the schema does not have.
 */
export async function duplicateExercise({ session, group, ownerEmail, existingSets }) {
  const exercise = { id: group.exerciseId, name: group.name };
  const source = group.sets.filter((s) => !s.is_warmup);
  const template = source.length ? source : group.sets;

  let existing = existingSets;
  const made = [];

  for (const set of template) {
    const { set: created } = await addSet({
      session,
      exercise,
      weight: set.weight_lb,
      reps: set.reps,
      isWarmup: set.is_warmup,
      ownerEmail,
      existingSets: existing,
      supersetId: group.supersetId ?? null,
    });
    existing = [...existing, created];
    made.push(created);
  }

  return made;
}

/** Take a whole exercise out of the workout. Soft, like every other delete. */
export async function removeExercise(group) {
  for (const set of group.sets) await local.remove('session_sets', set.id);
  sync.nudge();
  return group.sets.length;
}

/**
 * Swap an exercise mid-workout — the rack is taken, the machine is broken.
 *
 * Sets already checked off stay put, under the exercise they were actually done
 * on; only the unchecked ones move across, prefilled from the new exercise's own
 * history. So swapping before you start moves the whole card, and swapping
 * halfway through splits it in two — which is the honest record either way.
 *
 * Set indices are left alone, so the new card lands where the old one was in the
 * workout rather than jumping to the end.
 */
export async function replaceExercise({ session, group, exercise, previous, ownerEmail, existingSets }) {
  const pending = group.sets.filter((s) => !s.completed_at);
  const kept = group.sets.filter((s) => s.completed_at);

  // Stamp what stays behind as an exercise you moved on from. It still counts
  // for volume, history and records — you lifted it — but a replace means "I am
  // switching to this", so rebuilding the routine afterwards should not plan the
  // thing you were switching away from.
  const replacedAt = new Date().toISOString();
  for (const set of kept) await updateSet(set, { replaced_at: replacedAt });

  // Nothing left to move. The card is finished, so the swap means "now do this
  // one instead" — fresh sets, as many as the new exercise took last time,
  // exactly as if it had been added from the picker.
  if (!pending.length) {
    const made = [];
    let existing = existingSets;
    for (let n = 0; n < openingSets(previous); n++) {
      const { set } = await addSet({
        session, exercise, weight: null, reps: null,
        isWarmup: false, ownerEmail, existingSets: existing,
      });
      made.push(set);
      existing = [...existing, set];
    }
    return made;
  }

  const moved = [];
  for (const set of pending) {
    moved.push(await updateSet(set, {
      exercise_id: exercise.id ?? null,
      exercise_name: exercise.name,
      // Cleared, not carried. This used to write the heaviest set of the new
      // exercise's last session into every row — the same flat number repeated,
      // sitting as a real value where a placeholder should be. Null is what
      // lets the per-position placeholders (that exercise's actual last
      // session, set by set) show through, and the checkmark adopts them.
      weight_lb: null,
      reps: null,
    }));
  }
  return moved;
}

// ---- history ---------------------------------------------------------------

/**
 * What you did for this exercise last time, so the set rows can prefill instead
 * of making you remember. This is the single most useful number on the screen.
 */
export function lastPerformance(sets, sessions, ownerEmail, exerciseId, exerciseName, excludeSessionId) {
  const finished = new Map(
    sessions
      .filter((s) => s.owner_email === ownerEmail && !s.deleted_at && s.id !== excludeSessionId)
      .map((s) => [s.id, s]),
  );

  const matching = sets
    .filter((s) => !s.deleted_at && finished.has(s.session_id))
    .filter((s) => (exerciseId ? s.exercise_id === exerciseId : s.exercise_name === exerciseName))
    .filter((s) => !s.is_warmup && s.completed_at);

  if (!matching.length) return null;

  // Most recent session that included this exercise.
  const newest = matching.reduce((best, s) => {
    const a = finished.get(s.session_id).started_at;
    return !best || a > finished.get(best.session_id).started_at ? s : best;
  }, null);

  const sessionId = newest.session_id;
  const sessionSets = matching
    .filter((s) => s.session_id === sessionId)
    .sort((a, b) => a.set_index - b.set_index);

  return {
    date: finished.get(sessionId).started_at,
    sets: sessionSets,
    best: sessionSets.reduce((b, s) => (!b || (s.weight_lb ?? 0) > (b.weight_lb ?? 0) ? s : b), null),
  };
}

/**
 * Every session that included this exercise, newest first, with its sets.
 *
 * Two years of imported history makes this the most informative screen in the
 * app — it answers "am I actually getting stronger" without a chart.
 */
export function exerciseHistory(sets, sessions, ownerEmail, exerciseId, exerciseName, limit = 40) {
  const owned = new Map(
    sessions
      .filter((s) => s.owner_email === ownerEmail && !s.deleted_at)
      .map((s) => [s.id, s]),
  );

  const matching = sets
    .filter((s) => !s.deleted_at && owned.has(s.session_id))
    .filter((s) => (exerciseId ? s.exercise_id === exerciseId : s.exercise_name === exerciseName));

  const grouped = new Map();
  for (const set of matching) {
    if (!grouped.has(set.session_id)) grouped.set(set.session_id, []);
    grouped.get(set.session_id).push(set);
  }

  return [...grouped.entries()]
    .map(([sessionId, entrySets]) => {
      const ordered = entrySets.sort((a, b) => a.set_index - b.set_index);
      // Ticked sets only: one typed in and never ticked (tried 225, failed)
      // was being shown as the lift's best and the bar to beat.
      const working = ordered.filter((s) => !s.is_warmup && s.completed_at);
      const best = working.reduce((b, s) => (!b || (s.weight_lb ?? 0) > (b.weight_lb ?? 0) ? s : b), null);

      return {
        session: owned.get(sessionId),
        date: owned.get(sessionId).started_at,
        sets: ordered,
        best,
        volume: volume(ordered),
        oneRm: best ? estimate1RM(best.weight_lb, best.reps) : null,
      };
    })
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, limit);
}

/** Heaviest set ever, and the best estimated 1RM, across all history. */
export function personalBests(history) {
  let heaviest = null;
  let bestRm = null;
  let furthest = null;

  for (const entry of history) {
    if (entry.best && (!heaviest || (entry.best.weight_lb ?? 0) > (heaviest.weight_lb ?? 0))) {
      heaviest = entry.best;
    }
    if (entry.oneRm && (!bestRm || entry.oneRm > bestRm)) bestRm = entry.oneRm;

    // Every set, not just entry.best: a session's best set is picked by weight,
    // which says nothing at all about how far anybody ran.
    for (const set of entry.sets ?? []) {
      if ((Number(set?.distance_m) || 0) > (Number(furthest?.distance_m) || 0)) furthest = set;
    }
  }
  return { heaviest, bestRm, furthest };
}

// ---- numbers ---------------------------------------------------------------

/**
 * Done vs planned across the whole session, for the header's progress bar.
 * Warm-ups count: they are rows you still have to do before the workout is over,
 * which is the question a progress bar answers — unlike volume, which they
 * rightly sit out of.
 */
export function setProgress(sets) {
  let done = 0;
  let total = 0;
  for (const s of sets ?? []) {
    if (s.deleted_at) continue;
    total += 1;
    if (s.completed_at) done += 1;
  }
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}

/** Total load moved. Warm-ups excluded — they aren't working volume. */
export function volume(sets) {
  return sets
    .filter((s) => !s.deleted_at && !s.is_warmup && s.completed_at)
    // A run contributes no tonnage. It already would not, since weight_lb is
    // null, but saying so stops anyone "fixing" that into distance later.
    .filter((s) => s.distance_m == null && s.duration_s == null)
    // Assisted lifts are logged as negative weight; the help isn't load moved,
    // and counted as given it took that much off the week's total.
    .reduce((total, s) => total + Math.max(Number(s.weight_lb) || 0, 0) * (Number(s.reps) || 0), 0);
}

/** Epley. An estimate, and labelled as one wherever it's shown. */
export function estimate1RM(weightLb, reps) {
  const w = Number(weightLb) || 0;
  const r = Number(reps) || 0;
  // No estimate for an assisted lift (negative weight): scaled by reps, more
  // help came out as a bigger "1RM", and fewer reps at the same help was a PR.
  if (w <= 0 || !r) return null;
  if (r === 1) return w;
  return Math.round(w * (1 + r / 30));
}

export function elapsed(startedAt, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatClock(seconds) {
  const m = Math.floor(Math.max(0, seconds) / 60);
  const s = Math.max(0, seconds) % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ---- routines --------------------------------------------------------------

/**
 * Routines in display order: where you put them, then alphabetically.
 *
 * The name is the tiebreak rather than the sort because `position` defaults to
 * 0 — a routine created offline, or by an importer that never thought about
 * order, still lands somewhere predictable instead of moving between reads.
 */
export function routinesFor(routines, ownerEmail) {
  return routines
    .filter((r) => r.owner_email === ownerEmail && !r.deleted_at)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name));
}

/**
 * Routines grouped into their categories, in display order.
 *
 * Category order is the order the categories first appear in the flat list, so
 * dragging a routine also decides where its category sits — there is no separate
 * ordering to keep in step, and no second reorder UI to build. Uncategorised
 * always goes last: it is the leftovers, not a category anyone chose.
 *
 * Matching is exact rather than case-insensitive. "Push" and "push" being two
 * groups is confusing, but silently folding them means a rename you did not ask
 * for, and the category picker offers the existing spellings precisely so the
 * question does not come up.
 */
export function groupRoutinesByCategory(routines, ownerEmail) {
  const groups = new Map();

  for (const routine of routinesFor(routines, ownerEmail)) {
    const key = routine.category ?? null;
    if (!groups.has(key)) groups.set(key, { category: key, routines: [] });
    groups.get(key).routines.push(routine);
  }

  const out = [...groups.values()];
  const loose = out.findIndex((g) => g.category === null);
  if (loose !== -1) out.push(out.splice(loose, 1)[0]);
  return out;
}

/** The categories in use, for offering rather than retyping. */
export function routineCategories(routines, ownerEmail) {
  return [...new Set(
    routinesFor(routines, ownerEmail).map((r) => r.category).filter(Boolean),
  )].sort((a, b) => a.localeCompare(b));
}

/** Where a newly created routine goes: the end of the list, not the top. */
export function nextRoutinePosition(routines, ownerEmail) {
  return routines
    .filter((r) => r.owner_email === ownerEmail && !r.deleted_at)
    .reduce((next, r) => Math.max(next, (r.position ?? 0) + 1), 0);
}

/**
 * The grouped reorder list: a category header followed by its routines.
 *
 * Headers are rows in the same array as the routines rather than wrappers around
 * them, because $dragCard works on one flat list of equal-height cards and hands
 * back an index into it. Interleaving them is what lets a single drag express
 * both "third in the list" and "and now it is a Lower routine".
 *
 * No headers at all when nothing is categorised: there is only one group, and a
 * lone heading is a row that cannot be dropped anywhere useful.
 */
export function reorderRows(routines, ownerEmail) {
  const groups = groupRoutinesByCategory(routines, ownerEmail);
  if (groups.length < 2 && groups[0]?.category == null) {
    return (groups[0]?.routines ?? []).map((routine) => ({ kind: 'routine', routine }));
  }

  return groups.flatMap((group) => [
    { kind: 'header', category: group.category },
    ...group.routines.map((routine) => ({ kind: 'routine', routine })),
  ]);
}

/**
 * Where a routine ends up when it is dragged in that list.
 *
 * Its category is whichever header it came to rest after — so moving it into
 * another group and moving it within its own group are the same gesture, and
 * dropping it in the uncategorised block clears it. Above the first header it
 * keeps nothing, which is the same thing.
 *
 * Pure: hands back the category and the new routine order, and writes neither.
 */
export function dropRoutineInto(rows, fromId, toIndex) {
  const from = rows.findIndex((r) => r.kind === 'routine' && r.routine.id === fromId);
  if (from === -1) return null;

  const next = rows.slice();
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, moved);

  const landed = next.indexOf(moved);
  let category = null;
  for (let i = landed - 1; i >= 0; i--) {
    if (next[i].kind === 'header') { category = next[i].category; break; }
  }

  return {
    category,
    routines: next.filter((r) => r.kind === 'routine').map((r) => r.routine),
  };
}

/**
 * Persist a routine order, writing only the rows that actually moved.
 *
 * Dragging one routine one place shifts two rows, not the whole list, which
 * keeps the outbox — and therefore the next sync — proportional to the edit.
 */
export async function reindexRoutines(ordered) {
  const written = [];

  for (const [index, routine] of ordered.entries()) {
    if (routine.position === index) continue;
    written.push(await local.save('routines', { ...routine, position: index }, routine.owner_email));
  }

  sync.nudge();
  return written;
}

/**
 * Save a finished session's shape as a reusable routine — cheaper than a
 * separate builder, and the workout you just did is the best description of
 * what you meant to do.
 */
export async function saveSessionAsRoutine({ name, session, sets, ownerEmail, routines = [] }) {
  const routine = await local.save('routines', {
    name,
    notes: null,
    position: nextRoutinePosition(routines, ownerEmail),
  }, ownerEmail);
  await writePlan({ routineId: routine.id, session, sets, ownerEmail });

  sync.nudge();
  return routine;
}

/**
 * Rewrite a routine's plan from the session that was just finished.
 *
 * For when the routine was the plan and the workout was the correction: you
 * swapped an exercise, added a set, went up in weight, and want next week to
 * start from what you actually did. The routine row itself survives, so its
 * name and its id — and therefore its history — carry on.
 *
 * The old plan is tombstoned rather than edited in place. Matching up old rows
 * to new ones has no answer once exercises have been swapped or reordered, and
 * a soft delete is what the sync layer expects anyway.
 */
export async function updateRoutineFromSession({ routine, session, sets, ownerEmail, allRoutineExercises }) {
  // A rep range is a goal you set, not something a workout says: it carries
  // over to the exercise's new row instead of being replaced by today's reps.
  const ranges = new Map();
  for (const item of routineExercises(allRoutineExercises, routine.id)) {
    if (repRange(item.target_reps)) ranges.set(item.exercise_id ?? item.notes, item.target_reps);
    await local.remove('routine_exercises', item.id);
  }
  const written = await writePlan({ routineId: routine.id, session, sets, ownerEmail, ranges });

  sync.nudge();
  return written;
}

/**
 * One exercise per card, in the order they were worked, with what was lifted.
 *
 * Every card in the session goes in, however it got there — planned, added
 * halfway through, or swapped in over something else. The old plan is not
 * consulted at all, so the result is a description of the session rather than
 * a merge with what you meant to do.
 *
 * "Lifted" means checked off. Counting unchecked sets meant a set left sitting
 * at its prefilled weight could set the target: drop from 185 to 155, do two,
 * leave the third untouched, and the routine recorded 185×3 — a weight nobody
 * lifted. Completed sets win; an exercise with none falls back to all of them,
 * so one you skipped entirely stays in the plan at its planned shape instead of
 * silently disappearing.
 */
async function writePlan({ routineId, session, sets, ownerEmail, ranges = new Map() }) {
  // Only cards actually in a superset carry it into the plan; a stray id on a
  // card that was dragged away from its partner is dropped here.
  const groups = markSupersets(groupByExercise(setsForSession(sets, session.id)));
  const written = [];
  let position = 0;

  for (const group of groups) {
    // A card you replaced away from is history, not plan. Its sets stay in the
    // session; they just do not describe what you intend to do next time.
    if (group.sets.every((s) => s.replaced_at)) continue;

    const working = group.sets.filter((s) => !s.is_warmup);
    const done = working.filter((s) => s.completed_at);
    const counted = done.length ? done : working;
    const heaviest = counted.reduce((b, s) => (!b || (s.weight_lb ?? 0) > (b.weight_lb ?? 0) ? s : b), null);

    written.push(await local.save('routine_exercises', {
      routine_id: routineId,
      exercise_id: group.exerciseId ?? null,
      position: position++,
      target_sets: counted.length || group.sets.length,
      target_reps: ranges.get(group.exerciseId ?? group.name) ?? (heaviest?.reps ? String(heaviest.reps) : null),
      target_weight_lb: heaviest?.weight_lb ?? null,
      rest_seconds: DEFAULT_REST_SECONDS,
      notes: group.name,      // keeps the name if the exercise row disappears
      superset_id: group.superset ? group.supersetId : null,
    }, ownerEmail));
  }

  return written;
}

/** Create or rename a routine. Used by the builder; saving from a session uses
 *  saveSessionAsRoutine above. */
export async function upsertRoutine({ id, name, notes, category }, ownerEmail, routines = []) {
  // Renaming has to start from the row on disk. local.save writes exactly what
  // it is handed, so a column left out of the object is a column erased — which
  // is how a rename would drop the routine's place in the list.
  const existing = id ? await local.get('routines', id) : null;

  const routine = await local.save('routines', {
    ...(existing ?? {}),
    ...(id ? { id } : {}),
    name,
    notes: notes ?? existing?.notes ?? null,
    // Trimmed, and blank becomes null: "  " and "" and absent all have to mean
    // uncategorised, or the list grows a group whose heading is whitespace.
    category: category === undefined
      ? (existing?.category ?? null)
      : (String(category).trim() || null),
    position: existing?.position ?? nextRoutinePosition(routines, ownerEmail),
  }, ownerEmail);
  sync.nudge();
  return routine;
}

export async function addRoutineExercise({ routineId, exercise, position, ownerEmail }) {
  const item = await local.save('routine_exercises', {
    routine_id: routineId,
    exercise_id: exercise.id ?? null,
    position,
    // A routine is just an ordered list of exercises. Weights and rep ranges
    // live in history, which is more honest than a target that goes stale.
    target_sets: null,
    target_reps: null,
    target_weight_lb: null,
    rest_seconds: DEFAULT_REST_SECONDS,
    // Keeps the name readable even if the exercise row is later deleted.
    notes: exercise.name,
  }, ownerEmail);
  sync.nudge();
  return item;
}

// ---- rep ranges ------------------------------------------------------------

/**
 * A routine exercise's rep range: "6-10" → {low: 6, high: 10}, else null.
 *
 * Only a written range counts. A routine saved from a workout or imported from
 * Hevy holds a single number in the same column, the reps of one past set,
 * which is a record of what happened rather than a goal.
 */
export function repRange(text) {
  const m = /^\s*(\d+)\s*[-–]\s*(\d+)\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const low = Number(m[1]);
  const high = Number(m[2]);
  return low > 0 && high >= low ? { low, high } : null;
}

/**
 * What the two boxes in the routine editor store: "8-12", the ends put the
 * right way round, or null for both empty. `undefined` while only one end is
 * filled in, which is half typed and not saved.
 */
export function rangeText(low, high) {
  const lo = low === '' || low == null ? null : Math.round(Number(low));
  const hi = high === '' || high == null ? null : Math.round(Number(high));
  if (lo == null && hi == null) return null;
  if (!(lo > 0) || !(hi > 0)) return undefined;
  return `${Math.min(lo, hi)}-${Math.max(lo, hi)}`;
}

const count = (n, singular) => `${n} ${n === 1 ? singular : `${singular}s`}`;

/** "6–10 reps", or "12 reps" for a range of one. */
export function rangeLabel(range) {
  if (!range) return '';
  if (range.low !== range.high) return `${range.low}–${range.high} reps`;
  return count(range.high, 'rep');
}

/**
 * Time to add weight: last time's first set at its heaviest weight reached the
 * top of the range. Returns {weight, reps} for that set, or null.
 *
 * The heaviest weight's first set, not simply the first set: twelve
 * bodyweight pull-ups before the weighted ones are a warm-up in all but name.
 */
export function readyToAdd(previous, range) {
  if (!range || !previous?.length) return null;
  const heaviest = Math.max(...previous.map((s) => Number(s.weight_lb) || 0));
  const first = previous.find((s) => (Number(s.weight_lb) || 0) === heaviest);
  return Number(first?.reps) >= range.high ? { weight: heaviest, reps: Number(first.reps) } : null;
}

export async function updateRoutineExercise(item, fields) {
  const saved = await local.save('routine_exercises', { ...item, ...fields }, item.owner_email);
  sync.nudge();
  return saved;
}

export async function removeRoutineExercise(id) {
  const row = await local.remove('routine_exercises', id);
  sync.nudge();
  return row;
}

/** A routine's exercises in display order, which is what a reorder rearranges. */
export function orderRoutineExercises(items, fromId, toIndex) {
  return moveTo(items, (r) => r.id === fromId, toIndex);
}

/** Persist a routine's exercise order, writing only the rows that moved. */
export async function reindexRoutineExercises(ordered) {
  const written = [];

  for (const [index, item] of ordered.entries()) {
    if (item.position === index) continue;
    written.push(await updateRoutineExercise(item, { position: index }));
  }

  return written;
}

export function routineExercises(routineExercises, routineId) {
  return routineExercises
    .filter((r) => r.routine_id === routineId && !r.deleted_at)
    .sort((a, b) => a.position - b.position);
}

export async function deleteRoutine(routine, allRoutineExercises) {
  for (const re of routineExercises(allRoutineExercises, routine.id)) {
    await local.remove('routine_exercises', re.id);
  }
  await local.remove('routines', routine.id);
  sync.nudge();
}

// ---- exercise library ------------------------------------------------------

export function libraryFor(exercises, ownerEmail) {
  return exercises
    .filter((e) => !e.deleted_at && (e.owner_email === null || e.owner_email === ownerEmail))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// How well one typed word lands. Same idea as food.js's WEIGHT: the whole name
// beats the start of the name, beats a word in it, beats a fragment inside it,
// beats the muscle or the kit, beats a typo. Ordered so the sort is meaningful.
const SEARCH_WEIGHT = { exact: 100, prefix: 60, word: 40, inside: 25, muscle: 15, fuzzy: 10 };

/**
 * Shorthand people type at the gym, tried only when the word itself lands
 * nowhere. "db curl" and "rdl" are how the exercises get said out loud.
 */
const SHORTHAND = {
  db: 'dumbbell', bb: 'barbell', kb: 'kettlebell', ez: 'ez bar', bw: 'bodyweight',
  rdl: 'romanian deadlift', ohp: 'overhead press', bp: 'bench press', dl: 'deadlift',
  tri: 'triceps', tris: 'triceps', bi: 'biceps', bis: 'biceps',
  abs: 'core', ab: 'core', delt: 'shoulders', delts: 'shoulders', pec: 'chest', pecs: 'chest',
  quad: 'quads', ham: 'hamstrings', hams: 'hamstrings', glute: 'glutes',
};

/** Two words one typo apart: a letter added, dropped, changed or swapped with its neighbour. */
function oneEditApart(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1)
      || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/** Everything about an exercise a search could land on, split once per search. */
function haystack(exercise) {
  const name = exercise.name.toLowerCase();
  const tokens = name.split(/[^a-z0-9]+/).filter(Boolean);
  const key = muscleKeyOf(exercise);
  const extra = [
    exercise.primary_muscle, ...(exercise.secondary_muscles ?? []), equipmentOf(exercise),
    key?.replace(/([A-Z])/g, ' $1'), groupOf(key),
  ].join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return { name, tokens, joined: tokens.join(''), extra };
}

/** One typed word against one exercise. Zero means it landed nowhere. */
function wordWeight(hay, word) {
  // "curls" and "flies" should find curl and fly; the stem is tried alongside.
  const stems = [word];
  if (word.length > 3 && word.endsWith('ies')) stems.push(`${word.slice(0, -3)}y`);
  else if (word.length > 3 && word.endsWith('s')) stems.push(word.slice(0, -1));

  for (const w of stems) {
    if (hay.tokens.some((t) => t.startsWith(w))) return SEARCH_WEIGHT.word;
  }
  // "ups" is too short to stem loosely — "ab" is inside "cable" — but as a
  // whole word it is exactly what "pull ups" means.
  if (word.length === 3 && word.endsWith('s') && hay.tokens.includes(word.slice(0, -1))) return SEARCH_WEIGHT.word;
  // Inside the name with its spaces and hyphens removed: "crusher" finds
  // Skullcrusher, "pushups" finds Push-Up, "down" finds Pulldown.
  if (stems.some((w) => hay.joined.includes(w))) return SEARCH_WEIGHT.inside;
  if (hay.extra.some((t) => t.startsWith(word))) return SEARCH_WEIGHT.muscle;
  // A typo, but only in words long enough that one edit can't mean something else.
  if (word.length >= 5 && hay.tokens.some((t) => oneEditApart(t, word))) return SEARCH_WEIGHT.fuzzy;
  return 0;
}

/**
 * A word, or what it is short for, whichever lands better. Both are tried so
 * "abs" reaches Ab Crunch by its name and everything else by the core muscle.
 */
function termWeight(hay, word) {
  const direct = wordWeight(hay, word);
  if (!SHORTHAND[word]) return direct;
  const weights = SHORTHAND[word].split(' ').map((w) => wordWeight(hay, w));
  const expanded = weights.includes(0) ? 0 : Math.min(...weights);
  return Math.max(direct, expanded);
}

/**
 * How well an exercise answers what you typed.
 *
 * The whole query used to be one substring against the name, so "dumbbell curl"
 * could not find "Bicep Curl (Dumbbell)", "skull crusher" could not find
 * "Skullcrusher", and "rdl" found nothing at all. Now every word has to land
 * somewhere — start of a word, inside the name, the muscle or the kit, one typo
 * off, or spelled out from shorthand — and the score is the average of how well
 * each landed. Typing the whole name still wins outright.
 */
function exerciseWeight(hay, q) {
  if (hay.name === q) return SEARCH_WEIGHT.exact;
  if (hay.name.startsWith(q)) return SEARCH_WEIGHT.prefix;

  const words = q.split(/[^a-z0-9]+/).filter(Boolean);
  let total = 0;
  for (const word of words) {
    const weight = termWeight(hay, word);
    if (!weight) return 0;
    total += weight;
  }
  return words.length ? total / words.length : 0;
}

/**
 * Search the library, best match first.
 *
 * Ordered by fit rather than alphabetically once you have typed something, so
 * "curl" puts Curl (Barbell) above Hammer Curl above the exercises that merely
 * use a curl machine. Ties keep alphabetical order.
 */
export function searchExercises(library, term) {
  const q = term.trim().toLowerCase();
  if (!q) return library;
  return library
    .map((e) => ({ e, weight: exerciseWeight(haystack(e), q) }))
    .filter((m) => m.weight > 0)
    .sort((a, b) => (b.weight - a.weight) || a.e.name.localeCompare(b.e.name))
    .map((m) => m.e);
}

/**
 * The muscle families the filter chips offer, over muscle-map's specific keys.
 *
 * Both levels exist because both questions get asked: "something for arms" and
 * "something for triceps" are different sizes of the same request, and folding
 * them into one list means either six chips too vague or thirteen too many.
 */
export const MUSCLE_GROUPS = {
  chest: ['chest'],
  shoulders: ['shoulders'],
  back: ['lats', 'traps', 'lowerBack'],
  arms: ['biceps', 'triceps', 'forearms'],
  legs: ['quads', 'hamstrings', 'glutes', 'calves'],
  core: ['core'],
};

/** muscle-map's key for an exercise, from its data or failing that its name. */
export function muscleKeyOf(exercise) {
  return muscleFor(exercise, exercise?.name ?? '');
}

export function groupOf(muscleKey) {
  for (const [group, keys] of Object.entries(MUSCLE_GROUPS)) {
    if (keys.includes(muscleKey)) return group;
  }
  return null;
}

/**
 * What an exercise is done with, normalised.
 *
 * The name's trailing parenthetical wins over the equipment field, checked
 * against the data rather than assumed: "Triceps Extension (Dumbbell)" arrived
 * from the import with equipment "cable", and it was passing the cable filter
 * while saying Dumbbell on its row. The parenthetical is this library's own
 * naming convention and the thing the user actually reads; the field is
 * whatever the source database thought.
 *
 * Only the parenthetical is read from the name: scanning all of it would make
 * "Cable Crossover" cable by accident and "Barbell Row" barbell by accident —
 * right answers by a rule that also makes wrong ones, which is worse than null.
 * The field remains the fallback for rows with no parenthetical at all.
 */
export function equipmentOf(exercise) {
  const tail = /\(([^)]*)\)\s*$/.exec(exercise?.name ?? '')?.[1]?.toLowerCase() ?? '';
  if (/barbell|smith|ez bar/.test(tail)) return 'barbell';
  if (/dumbbell/.test(tail)) return 'dumbbell';
  if (/rope|cable/.test(tail)) return 'cable';
  if (/machine|plates/.test(tail)) return 'machine';
  if (/band/.test(tail)) return 'bands';
  if (/weighted|bodyweight/.test(tail)) return 'bodyweight';

  const field = (exercise?.equipment ?? '').trim().toLowerCase();
  if (!field || field === 'none') return null;
  if (field === 'body only') return 'bodyweight';
  return field;
}

/**
 * Narrow a library by muscle and equipment.
 *
 * A specific muscle beats its group when both are set, because the specific chip
 * is only reachable through the group chip — asking for "arms, and of arms,
 * triceps" means triceps.
 */
export function filterExercises(library, { group = null, muscle = null, equipment = null } = {}) {
  return library.filter((e) => {
    if (equipment && equipmentOf(e) !== equipment) return false;
    if (muscle || group) {
      const key = muscleKeyOf(e);
      if (muscle) return key === muscle;
      return groupOf(key) === group;
    }
    return true;
  });
}

/**
 * The library reordered by likeness to one exercise, for the replace picker.
 *
 * What "similar" means here, in the order it matters: the same specific muscle,
 * then the same movement shape, then the same family, then the same implement.
 * Weighted so one same-muscle hit beats any pile of weaker matches — replacing
 * a triceps pushdown with another triceps exercise on a different machine is
 * the normal case; replacing it with anything else cable-driven is not.
 *
 * The exercise being replaced is excluded: it is not a replacement for itself.
 */
export function rankSimilar(library, reference) {
  const refMuscle = muscleKeyOf(reference);
  const refGroup = groupOf(refMuscle);
  const refMove = movementFor(reference, reference?.name ?? '');
  const refEquip = equipmentOf(reference);
  const refName = (reference?.name ?? '').toLowerCase();

  const score = (e) => {
    let s = 0;
    const key = muscleKeyOf(e);
    if (refMuscle && key === refMuscle) s += 6;
    else if (refGroup && groupOf(key) === refGroup) s += 3;
    if (refMove && movementFor(e, e.name) === refMove) s += 4;
    if (refEquip && equipmentOf(e) === refEquip) s += 1;
    return s;
  };

  return library
    .filter((e) => (e.name ?? '').toLowerCase() !== refName)
    .map((e) => ({ e, s: score(e) }))
    .sort((a, b) => b.s - a.s || a.e.name.localeCompare(b.e.name))
    .map((x) => x.e);
}

/**
 * The weight a set is effectively at, before it is committed.
 *
 * The placeholder convention stores nothing until a set is checked, which was
 * exactly why the plate calculator only appeared after completion — the one
 * moment it is no longer needed. What you are about to lift is the typed value
 * when there is one, else the placeholder the row is showing; `ghost` says
 * which, so the chips can render tentatively for a weight not yet adopted.
 */
export function effectiveWeight(set, placeholder) {
  if (set?.weight_lb != null && set.weight_lb !== '') {
    return { lb: Number(set.weight_lb), ghost: false };
  }
  const lb = placeholder?.weight_lb;
  if (lb == null || lb === '') return null;
  return { lb: Number(lb), ghost: true };
}

/**
 * Write a personal note onto an exercise.
 *
 * One row per person per exercise, in exercise_notes. The note used to be a
 * column on the exercise row, and the library rows are shared — so a cue Aana
 * wrote for herself showed up on Carter's card too. Sets have an owner; so do
 * notes. Your existing row is updated rather than a second one made, which is
 * what the unique index on (owner, exercise) expects.
 */
export async function setExerciseNotes(exercise, notes, ownerEmail, existingNotes = []) {
  const mine = ownNote(existingNotes, ownerEmail, exercise.id);
  const saved = await local.save('exercise_notes', {
    ...(mine ?? { exercise_id: exercise.id }),
    notes: String(notes ?? '').trim() || null,
  }, ownerEmail);
  sync.nudge();
  return saved;
}

function ownNote(notes, ownerEmail, exerciseId) {
  return notes.find((n) => n.exercise_id === exerciseId && n.owner_email === ownerEmail && !n.deleted_at) ?? null;
}

/** Your note for an exercise, or null. Never anyone else's. */
export function exerciseNoteFor(notes, ownerEmail, exerciseId) {
  return ownNote(notes, ownerEmail, exerciseId)?.notes ?? null;
}

/** Push, pull, legs or core, from the main muscle, the way the shared list files them. */
export function categoryOf(muscle) {
  const m = String(muscle ?? '').toLowerCase();
  if (['chest', 'shoulders', 'triceps'].includes(m)) return 'push';
  if (['lats', 'middle back', 'lower back', 'traps', 'biceps', 'forearms', 'back'].includes(m)) return 'pull';
  if (['quads', 'hamstrings', 'glutes', 'calves', 'legs', 'adductors'].includes(m)) return 'legs';
  if (m === 'core') return 'core';
  return null;
}

export async function createExercise(fields, ownerEmail) {
  const exercise = await local.save('exercises', fields, ownerEmail);
  sync.nudge();
  return exercise;
}

// ---- exercise metadata -----------------------------------------------------
//
// Photographed demonstrations were tried and dropped — see muscle-map.js. This
// still pulls *metadata* from the Free Exercise DB, because primary_muscle is
// what the drawn figure keys off, and exercises imported from Hevy arrive
// without it.

const EXERCISE_DB = 'https://cdn.jsdelivr.net/gh/yuhonas/free-exercise-db@main/dist/exercises.json';

/**
 * Strips the bracketed equipment Hevy appends, so "Iso-Lateral Row (Machine)"
 * and "Iso-Lateral Row" are the same movement.
 */
const normalise = (s) => (s ?? '')
  .toLowerCase()
  .replace(/\([^)]*\)/g, '')
  .replace(/[^a-z0-9]/g, '');

/** Words that describe kit rather than the movement, and shouldn't block a match. */
const NOISE = /(machine|cable|barbell|dumbbell|smith|bodyweight|weighted|assisted|isolateral|seated|standing|lying)/g;
const loose = (s) => normalise(s).replace(NOISE, '');

export async function importExerciseMetadata(exercises, ownerEmail, onProgress = () => {}) {
  onProgress({ status: 'fetching', matched: 0, total: 0 });

  const response = await fetch(EXERCISE_DB);
  if (!response.ok) throw new Error(`Exercise database returned ${response.status}.`);
  const catalogue = await response.json();

  const byName = new Map();
  const byLoose = new Map();
  for (const entry of catalogue) {
    const key = normalise(entry.name);
    if (!byName.has(key)) byName.set(key, entry);
    const l = loose(entry.name);
    if (l.length > 4 && !byLoose.has(l)) byLoose.set(l, entry);
  }

  const targets = exercises.filter((e) => !e.deleted_at && !e.primary_muscle);
  let matched = 0;

  for (const [index, exercise] of targets.entries()) {
    const key = normalise(exercise.name);
    const l = loose(exercise.name);

    const hit = byName.get(key)
      ?? (key.length > 5 && catalogue.find((e) => normalise(e.name).startsWith(key)))
      ?? (l.length > 4 && byLoose.get(l))
      ?? null;

    if (hit) {
      await local.save('exercises', {
        ...exercise,
        primary_muscle: hit.primaryMuscles?.[0] ?? null,
        secondary_muscles: hit.secondaryMuscles ?? [],
        equipment: exercise.equipment ?? hit.equipment ?? null,
        instructions: exercise.instructions?.length ? exercise.instructions : (hit.instructions ?? []),
      }, exercise.owner_email ?? ownerEmail);
      matched++;
    }
    onProgress({ status: 'matching', matched, total: targets.length, done: index + 1 });
  }

  sync.nudge();
  onProgress({ status: 'done', matched, total: targets.length });
  return { matched, total: targets.length };
}

// ---- plate maths -----------------------------------------------------------

/** Standard US gym plates, heaviest first. */
const PLATE_SIZES = [45, 35, 25, 10, 5, 2.5];
export const DEFAULT_BAR_LB = 45;

/**
 * What to load on each side of the bar.
 *
 * Everyone does this between sets and occasionally gets it wrong. Returns null
 * when it wouldn't mean anything — a dumbbell press or a weight under the bar.
 */
export function plateMath(totalLb, barLb = DEFAULT_BAR_LB) {
  const total = Number(totalLb);
  if (!Number.isFinite(total) || total <= barLb) return null;

  let remaining = (total - barLb) / 2;
  const plates = [];

  for (const size of PLATE_SIZES) {
    while (remaining >= size - 1e-9) {
      plates.push(size);
      remaining -= size;
    }
  }
  if (!plates.length) return null;

  return { perSide: (total - barLb) / 2, plates, leftover: Math.round(remaining * 100) / 100 };
}

/** Plates as size and count, 45,45,45,45 as one 45×4, heaviest first. */
export function plateCounts(plates) {
  const counts = [];
  for (const size of plates) {
    const last = counts[counts.length - 1];
    if (last && last.size === size) last.count += 1;
    else counts.push({ size, count: 1 });
  }
  return counts;
}

/** Only barbell movements — plate maths on a machine row is noise. */
export function usesBarbell(exercise, name = '') {
  const haystack = `${exercise?.equipment ?? ''} ${exercise?.name ?? ''} ${name}`.toLowerCase();
  if (/dumbbell|machine|cable|smith|bodyweight|band/.test(haystack)) return false;
  return /barbell|bench press|squat|deadlift|overhead press|row|curl|hip thrust/.test(haystack);
}

export const SMITH_BAR_LB = 20;

/**
 * Machines that take plates on horns. Nothing in a name or the equipment field
 * says whether a machine is plate-loaded or a pin stack (Leg Curl, Chest Fly),
 * and plates on a stack would be nonsense, so these are the ones known to
 * take plates; anyone can switch the rest on for themselves.
 */
const PLATE_MACHINE = /leg press|hack squat|iso-lateral|machine plates|plate[- ]loaded|t-bar|belt squat|pendulum squat|hip thrust \(machine\)/;

/**
 * Whether an exercise takes plates out of the box, and what the empty bar,
 * sled or carriage weighs. Read from the name, not the equipment field, which
 * the Hevy import filled in wrong as often as right ("Shoulder Press (Machine
 * Plates)" arrived as bands). A machine starts at 0: sleds differ by gym.
 */
export function plateDefault(exercise, name = '') {
  const haystack = `${exercise?.name ?? ''} ${name}`.toLowerCase();
  if (haystack.includes('smith')) return { loadsPlates: true, startLb: SMITH_BAR_LB, what: 'Smith bar' };
  if (PLATE_MACHINE.test(haystack)) return { loadsPlates: true, startLb: 0, what: 'machine' };
  if (usesBarbell(exercise, name)) return { loadsPlates: true, startLb: DEFAULT_BAR_LB, what: 'bar' };
  return { loadsPlates: false, startLb: 0, what: null };
}

/**
 * Your plate setup for an exercise: the default, unless you changed either
 * half. Kept on your exercise_notes row, so it is yours alone and the other
 * person's Smith machine can weigh something else.
 */
export function plateSetup(notes, ownerEmail, exercise, name = '') {
  const fallback = plateDefault(exercise, name);
  const mine = exercise?.id ? ownNote(notes, ownerEmail, exercise.id) : null;
  return {
    loadsPlates: mine?.loads_plates ?? fallback.loadsPlates,
    startLb: Number(mine?.start_weight_lb ?? fallback.startLb),
    custom: mine?.loads_plates != null || mine?.start_weight_lb != null,
    fallback,
  };
}

/**
 * A typed starting weight: blank goes back to the default (null), anything
 * else must be 0 to 500 lb, the range the column allows. Undefined means no.
 */
export function cleanStartWeight(value) {
  const text = String(value ?? '').trim();
  if (text === '') return null;
  const lb = Number(text);
  return Number.isFinite(lb) && lb >= 0 && lb <= 500 ? lb : undefined;
}

/**
 * Change your plate setup for an exercise. `changes` is loads_plates and/or
 * start_weight_lb; null in either puts that half back to the default. The note
 * on the same row is kept.
 */
export async function setPlateSetup(exercise, changes, ownerEmail, existingNotes = []) {
  const mine = ownNote(existingNotes, ownerEmail, exercise.id);
  const saved = await local.save('exercise_notes', {
    ...(mine ?? { exercise_id: exercise.id, notes: null }),
    ...changes,
  }, ownerEmail);
  sync.nudge();
  return saved;
}

/**
 * Whether this exercise is measured in distance and time rather than load.
 *
 * `category` is the authority — set to 'cardio' on the shared exercise rows. The
 * name check is a fallback for anything imported from Hevy, which arrives with
 * no category at all; "Cycling" was already sitting in the library like that.
 */
const CARDIO_NAMES = new Set([
  'running', 'treadmill running', 'cycling', 'indoor cycling', 'outdoor cycling',
  'walking', 'swimming', 'hiking', 'elliptical', 'rowing (machine)',
  'stair machine (steps)', 'stair machine',
]);

/**
 * One set as a line of text: a distance and a time for cardio, a weight and a
 * rep count for everything else.
 *
 * A cardio set carries neither weight_lb nor reps, so the lifting format printed
 * it as "— lb × —" everywhere a last performance was shown.
 */
export function setSummary(set, exercise, name = '') {
  if (!set) return '';
  if (isCardio(exercise, name)) return cardioLine(set);
  return `${set.weight_lb ?? '—'} lb × ${set.reps ?? '—'}`;
}

export function isCardio(exercise, name = '') {
  if (exercise?.category === 'cardio') return true;

  // Whole names, not a pattern. A prefix match made "Walking Lunge" cardio,
  // and a substring match would take every Row and Curl with it.
  const candidates = [exercise?.name, name]
    .filter(Boolean)
    .map((n) => n.trim().toLowerCase());
  return candidates.some((n) => CARDIO_NAMES.has(n));
}

/** h:mm:ss once there is an hour to show, m:ss below that. */
function clock(totalSeconds) {
  const t = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * "3.23 mi · 26:00 · 8:03 /mi" — a cardio set in one line.
 *
 * Imperial by default, to match weight_lb everywhere else. The flag stays
 * because plates.members.weight_unit already exists, so a per-person metric
 * preference has somewhere to plug in without touching call sites.
 */
export function distanceLabel(metres, { metric = false } = {}) {
  const m = Number(metres) || 0;
  if (!m) return null;
  return metric ? `${(m / 1000).toFixed(2)} km` : `${(m / 1609.344).toFixed(2)} mi`;
}

export function cardioLine(set, { metric = false } = {}) {
  const parts = [];
  const seconds = Number(set?.duration_s) || 0;

  const distance = distanceLabel(set?.distance_m, { metric });
  if (distance) parts.push(distance);
  if (seconds) parts.push(clock(seconds));

  const pace = pacePer(set, { metric });
  if (pace) parts.push(pace);
  return parts.join(' · ');
}

/** Pace, which is the number anyone actually compares runs by. */
export function pacePer(set, { metric = false } = {}) {
  const metres = Number(set?.distance_m) || 0;
  const seconds = Number(set?.duration_s) || 0;
  if (!metres || !seconds) return null;

  const per = metric ? seconds / (metres / 1000) : seconds / (metres / 1609.344);
  if (!Number.isFinite(per) || per <= 0) return null;
  // Pace is always minutes per unit, so m:ss even for a slow walk.
  return `${clock(per)} /${metric ? 'km' : 'mi'}`;
}

/** Plate face colours, so the loadout reads as plates rather than as a sum. */
export const PLATE_COLOURS = {
  45: '#3D6FE0',   // blue
  35: '#F5B700',   // yellow
  25: '#12B76A',   // green
  10: '#F2EDE4',   // white
  5:  '#E5243B',   // red
  2.5: '#AEB8C6',
};

/** Drawn plates: height as a share of the tallest, and thickness in px. */
export const PLATE_SHAPE = {
  45: [100, 16],
  35: [88, 14],
  25: [74, 12],
  10: [54, 10],
  5: [42, 8],
  2.5: [34, 7],
};

// ---- personal records ------------------------------------------------------

/**
 * The best estimated 1RM for an exercise before this session.
 *
 * Excluding the current session is the whole point: otherwise the first set you
 * complete becomes its own record and nothing ever beats it.
 */
export function bestBefore(sets, sessions, ownerEmail, exerciseId, exerciseName, currentSessionId) {
  const history = exerciseHistory(
    sets, sessions, ownerEmail, exerciseId, exerciseName, 1000,
  ).filter((entry) => entry.session.id !== currentSessionId);

  return personalBests(history).bestRm;
}

/** A completed set beats everything that came before it. */
export function isRecord(set, bestRmBefore) {
  if (!set.completed_at || set.is_warmup) return false;
  const rm = estimate1RM(set.weight_lb, set.reps);
  return Boolean(rm && (bestRmBefore == null || rm > bestRmBefore));
}

// ---- routine cards ---------------------------------------------------------

/** Muscle families, for the coverage bar. */
const FAMILY = {
  chest: 'push', shoulders: 'push', traps: 'push',
  biceps: 'pull', triceps: 'pull', forearms: 'pull', lats: 'pull', lowerBack: 'pull',
  core: 'core',
  quads: 'legs', hamstrings: 'legs', glutes: 'legs', calves: 'legs',
};

const FAMILY_COLOUR = { push: '#E5243B', pull: '#3D6FE0', core: '#F5B700', legs: '#12B76A' };
const FAMILY_LABEL  = { push: 'Push', pull: 'Pull', core: 'Core', legs: 'Legs' };

/**
 * What a routine actually works, as a share of its exercises.
 *
 * Derived rather than stored — the routine already knows its exercises and the
 * muscle map already knows what each one hits, so nothing new needs recording.
 */
export function coverage(routine, allRoutineExercises, exercises) {
  const items = routineExercises(allRoutineExercises, routine.id);
  if (!items.length) return { bars: [], label: null };

  const counts = new Map();
  for (const item of items) {
    const exercise = exercises.find((e) => e.id === item.exercise_id) ?? null;
    const key = muscleFor(exercise, item.notes ?? '');
    const family = FAMILY[key] ?? null;
    if (family) counts.set(family, (counts.get(family) ?? 0) + 1);
  }

  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (!total) return { bars: [], label: null };

  const bars = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([family, n]) => ({
      family,
      colour: FAMILY_COLOUR[family],
      width: Math.round((n / total) * 100),
    }));

  return { bars, label: FAMILY_LABEL[bars[0].family] };
}

/** Times done, when it was last done, and what it typically costs. */
export function routineStats(routine, index) {
  // index.owned is pre-filtered and pre-sorted; volumes are precomputed.
  const mine = index.owned.filter((s) =>
    s.ended_at && (s.routine_id === routine.id || s.name === routine.name));
  if (!mine.length) return { count: 0, last: null, avgVolume: null, avgMinutes: null };

  const last = mine[0].started_at;   // owned is newest-first

  const volumes = mine.map((s) => index.volumeBySession.get(s.id) ?? 0).filter((v) => v > 0);
  const minutes = mine
    .map((s) => (new Date(s.ended_at) - new Date(s.started_at)) / 60000)
    .filter((m) => m > 0 && m < 300);   // ignore sessions left running overnight

  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

  return {
    count: mine.length,
    last,
    avgVolume: volumes.length ? Math.round(mean(volumes)) : null,
    avgMinutes: minutes.length ? Math.round(mean(minutes)) : null,
  };
}

/** "today", "yesterday", "last Thu", "12 days ago" — what tells you it's overdue. */
export function relativeDay(iso, now = new Date()) {
  if (!iso) return null;
  const startOf = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const days = Math.round((startOf(now) - startOf(iso)) / 86_400_000);

  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `last ${new Date(iso).toLocaleDateString(undefined, { weekday: 'short' })}`;
  if (days < 14) return 'last week';
  return `${days} days ago`;
}

// ---- indexing --------------------------------------------------------------

/**
 * Group the log once, instead of scanning it per lookup.
 *
 * With two years imported, `sets` is thousands of rows. Filtering it inside a
 * template getter meant a single render of the Train tab did millions of row
 * comparisons — and Alpine re-runs getters on every reactive change, so every
 * tap paid it again. This is built once per data refresh; lookups are O(1).
 */
export function buildIndex(sets, sessions, ownerEmail) {
  const bySession = new Map();
  const byExercise = new Map();

  for (const s of sets) {
    if (s.deleted_at) continue;

    let bucket = bySession.get(s.session_id);
    if (!bucket) bySession.set(s.session_id, bucket = []);
    bucket.push(s);

    const key = s.exercise_id ?? s.exercise_name;
    if (!key) continue;
    let ex = byExercise.get(key);
    if (!ex) byExercise.set(key, ex = []);
    ex.push(s);
  }

  for (const bucket of bySession.values()) bucket.sort((a, b) => a.set_index - b.set_index);

  const sessionById = new Map();
  const owned = [];
  for (const session of sessions) {
    if (session.deleted_at || session.owner_email !== ownerEmail) continue;
    sessionById.set(session.id, session);
    owned.push(session);
  }
  owned.sort((a, b) => (a.started_at < b.started_at ? 1 : -1));

  // Volume per session, computed once — the routine cards and the weekly chart
  // both want it, and both used to recompute it from scratch.
  const volumeBySession = new Map();
  for (const [id, bucket] of bySession) volumeBySession.set(id, volume(bucket));

  // The workout in progress, resolved once here rather than re-derived on every
  // property read. `session` is reached by a dozen getters and every set row's
  // bindings, and each call used to filter and sort the whole session list —
  // hundreds of rows, tens of times per render.
  const active = owned.find((s) => !s.ended_at) ?? null;

  return { bySession, byExercise, sessionById, owned, volumeBySession, active };
}

export const setsOf = (index, sessionId) => index.bySession.get(sessionId) ?? [];

/** Sessions containing an exercise, newest first — the history screen's source. */
export function historyOf(index, exerciseId, exerciseName, limit = 40) {
  const matches = index.byExercise.get(exerciseId ?? exerciseName) ?? [];

  const grouped = new Map();
  for (const set of matches) {
    if (!index.sessionById.has(set.session_id)) continue;
    let bucket = grouped.get(set.session_id);
    if (!bucket) grouped.set(set.session_id, bucket = []);
    bucket.push(set);
  }

  return [...grouped.entries()]
    .map(([sessionId, entrySets]) => {
      const ordered = entrySets.slice().sort((a, b) => a.set_index - b.set_index);
      // Ticked sets only: one typed in and never ticked (tried 225, failed)
      // was being shown as the lift's best and the bar to beat.
      const working = ordered.filter((s) => !s.is_warmup && s.completed_at);
      const best = working.reduce((b, s) => (!b || (s.weight_lb ?? 0) > (b.weight_lb ?? 0) ? s : b), null);

      return {
        session: index.sessionById.get(sessionId),
        date: index.sessionById.get(sessionId).started_at,
        sets: ordered,
        best,
        volume: volume(ordered),
        oneRm: best ? estimate1RM(best.weight_lb, best.reps) : null,
      };
    })
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, limit);
}

/** Best previous set and best prior 1RM per exercise, precomputed for the session screen. */
export function priorForm(index, excludeSessionId) {
  const out = new Map();

  for (const [key, sets] of index.byExercise) {
    let best = null;
    let bestRm = null;
    let latest = null;

    let latestSession = null;

    for (const set of sets) {
      if (set.session_id === excludeSessionId) continue;
      const session = index.sessionById.get(set.session_id);
      if (!session || set.is_warmup || !set.completed_at) continue;

      const rm = estimate1RM(set.weight_lb, set.reps);
      if (rm && (bestRm == null || rm > bestRm)) bestRm = rm;

      if (!latest || session.started_at > latest) {
        latest = session.started_at;
        best = set;
        latestSession = session.id;
      } else if (latest === session.started_at && (set.weight_lb ?? 0) > (best?.weight_lb ?? 0)) {
        best = set;
      }
    }

    // That session's working sets, in order. The set rows show these in the
    // PREVIOUS column and use them as placeholders, so a set you are repeating
    // can be checked off without typing anything.
    const previous = latestSession
      ? sets
        .filter((s) => s.session_id === latestSession && !s.is_warmup && s.completed_at)
        .sort((a, b) => a.set_index - b.set_index)
      : [];

    out.set(key, { best, bestRm, previous });
  }
  return out;
}
