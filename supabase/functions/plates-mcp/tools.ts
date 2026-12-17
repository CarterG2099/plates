// What Claude can ask Plates, and what it can log, as MCP tools.
//
// Every query goes through `db`, a client carrying the signed-in person's own
// token, so the database's rules decide what comes back: your rows, and those
// of anyone who shares with you, exactly as in the app. Nothing here uses the
// service role. Writes are always the signed-in person's own.
//
// Kept apart from index.ts so tests import the same source Deno runs (see
// tests/plates-mcp.test.mjs), the way notify-reminders keeps due.ts.

// The app's own reading of Open Food Facts products, so a food found here is
// saved exactly as one found in the app. Deployed with the function, at the
// same path from the repo's root.
import { draftsFromProducts } from "../../../docs/js/lookup.js";

/** Where "today" and a day's edges are. Not a member preference yet — one household. */
export const ZONE = "America/Denver";

const METRES_PER_MILE = 1609.344;
const MAX_DAYS = 120;

// deno-lint-ignore no-explicit-any
type Db = any;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export interface Ctx {
  db: Db;
  me: string;
  now?: Date;
  /** The app's food search (the lookup-usda function), asked as the same person. */
  lookup?: (body: Row) => Promise<Row>;
}

// ---- dates, in Denver -----------------------------------------------------------

function parts(at: Date, zone = ZONE) {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(at);
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") % 24, min: get("minute"), s: get("second") };
}

/** "2026-12-08", the day it is in Denver at that instant. */
export function dayOf(at: Date, zone = ZONE): string {
  const { y, m, d } = parts(at, zone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The instant a Denver wall-clock time happens. */
export function instantAt(day: string, h: number, min: number, s: number, zone = ZONE): Date {
  const [y, m, d] = day.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, h, min, s);
  let at = wall;
  // Twice: the offset found at the first guess can differ across a clock change.
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(at), zone);
    const seen = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
    at += wall - seen;
  }
  return new Date(at);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** [start, end) of a Denver day, as ISO instants. */
export function dayBounds(day: string): [string, string] {
  return [instantAt(day, 0, 0, 0).toISOString(), instantAt(addDays(day, 1), 0, 0, 0).toISOString()];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(value: unknown, fallback: string, name = "date"): string {
  if (value == null || value === "") return fallback;
  const v = String(value).trim();
  if (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Refusal(`${name} must look like 2026-12-08.`);
  return v;
}

const CLOCK = /^(\d{1,2}):(\d{2})$/;

/** "18:30" as [18, 30], or null when no time was given. */
function clock(value: unknown): [number, number] | null {
  if (value == null || value === "") return null;
  const m = CLOCK.exec(String(value).trim());
  const h = m ? Number(m[1]) : NaN;
  const min = m ? Number(m[2]) : NaN;
  if (!(h >= 0 && h <= 23 && min >= 0 && min <= 59)) throw new Refusal("time must be a 24-hour Denver time like 18:30.");
  return [h, min];
}

/**
 * When a logged entry happened: at the time given, if one was; otherwise now,
 * for today, and for another day that day at the current Denver clock time,
 * the way the app logs to another day.
 */
export function loggedAt(target: string, now: Date, time: unknown = null): string {
  const at = clock(time);
  if (at) return instantAt(target, at[0], at[1], 0).toISOString();
  if (target === dayOf(now)) return now.toISOString();
  const p = parts(now);
  return instantAt(target, p.h, p.min, p.s).toISOString();
}

// ---- small helpers --------------------------------------------------------------

/** A mistake in what was asked, said back to Claude in words. */
export class Refusal extends Error {}

const r1 = (n: unknown) => (n == null || n === "" || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10) / 10);

const MAIN = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g"] as const;

/** Every nutrient a food or entry carries, in the app's order. */
export const MACROS = [
  "calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg",
  "saturated_fat_g", "trans_fat_g", "cholesterol_mg",
  "sugars_g", "added_sugars_g",
  "vitamin_d_mcg", "calcium_mg", "iron_mg", "potassium_mg",
  "vitamin_a_mcg", "vitamin_c_mg", "vitamin_b12_mcg", "magnesium_mg", "zinc_mg",
];

function totals(entries: Row[]) {
  const out: Row = {};
  for (const m of MAIN) {
    out[m] = r1(entries.reduce((n, e) => n + (Number(e[m]) || 0), 0));
  }
  // A gap stays visible: an entry with unknown protein is not zero protein.
  const unknown = MAIN.filter((m) => entries.some((e) => e[m] == null));
  if (unknown.length) out.unknown_in_some_entries = unknown;
  return out;
}

async function rows(query: Promise<{ data: Row[] | null; error: { message: string } | null }>): Promise<Row[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ---- who ------------------------------------------------------------------------

/** Members by email, lower-cased. The PIN hash is never selected. */
async function members(db: Db): Promise<Row[]> {
  return rows(db.from("members").select("email, display_name"));
}

/**
 * Whose data a question is about: you, by default, or another member named
 * by email or by name. Whether their data comes back is the database's call.
 */
export async function resolvePerson(ctx: Ctx, person: unknown): Promise<{ email: string; name: string }> {
  const all = await members(ctx.db);
  const label = (m: Row | undefined, email: string) => m?.display_name || email.split("@")[0];
  const me = ctx.me.toLowerCase();
  const want = String(person ?? "").trim().toLowerCase();
  if (!want || want === "me" || want === "myself" || want === me) {
    return { email: me, name: label(all.find((m) => m.email.toLowerCase() === me), me) };
  }
  const found = all.find((m) => m.email.toLowerCase() === want)
    ?? all.find((m) => (m.display_name ?? "").toLowerCase() === want)
    ?? all.find((m) => (m.display_name ?? "").toLowerCase().split(/\s+/)[0] === want);
  if (!found) throw new Refusal(`No Plates member called "${person}". Try list_people.`);
  return { email: found.email.toLowerCase(), name: label(found, found.email) };
}

// ---- the tools ------------------------------------------------------------------

const personArg = {
  type: "string",
  description: "Whose data: \"me\" (the default), or another member's name or email. Another person's data shows only if they share it with you in Plates.",
};
const dateArg = (what: string) => ({ type: "string", description: `${what}, as YYYY-MM-DD in Denver time.` });
const timeArg = (what: string) => ({ type: "string", description: `${what}, as 24-hour HH:MM in Denver time, e.g. 18:30.` });

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Row;
  annotations: Row;
  run: (args: Row, ctx: Ctx) => Promise<unknown>;
}

const read = { readOnlyHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export const TOOLS: Tool[] = [
  {
    name: "list_people",
    title: "People in Plates",
    description: "The Plates members: who you are, and who shares their food, weight and training with you.",
    inputSchema: { type: "object", properties: {} },
    annotations: read,
    async run(_args, ctx) {
      const me = ctx.me.toLowerCase();
      const all = await members(ctx.db);
      const grants = await rows(ctx.db.from("share_grants").select("grantor_email, grantee_email"));
      const sharesWithMe = new Set(grants.filter((g) => g.grantee_email.toLowerCase() === me).map((g) => g.grantor_email.toLowerCase()));
      return all.map((m) => {
        const email = m.email.toLowerCase();
        return { name: m.display_name || email.split("@")[0], email, you: email === me, shares_with_you: email !== me && sharesWithMe.has(email) };
      });
    },
  },

  {
    name: "get_day",
    title: "A day's food",
    description: "One day: everything eaten, anything planned but not eaten yet, the totals against the day's targets, weigh-ins, and workouts.",
    inputSchema: { type: "object", properties: { date: dateArg("The day; today if left out"), person: personArg } },
    annotations: read,
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const who = await resolvePerson(ctx, args.person);
      const target = day(args.date, dayOf(now));
      const [from, to] = dayBounds(target);
      const log = await rows(ctx.db.from("food_log")
        .select(["id", "logged_at", "description", "quantity", "unit", "is_planned", ...MAIN].join(", "))
        .eq("owner_email", who.email).is("deleted_at", null)
        .gte("logged_at", from).lt("logged_at", to).order("logged_at", { ascending: true }));
      const goal = await goalOn(ctx, who.email, target);
      const weights = await rows(ctx.db.from("weight_log").select("measured_at, weight_lb")
        .eq("owner_email", who.email).is("deleted_at", null)
        .gte("measured_at", from).lt("measured_at", to).order("measured_at", { ascending: true }));
      const sessions = await rows(ctx.db.from("sessions").select("id, name, started_at, ended_at")
        .eq("owner_email", who.email).is("deleted_at", null)
        .gte("started_at", from).lt("started_at", to).order("started_at", { ascending: true }));

      const eaten = log.filter((e) => !e.is_planned);
      const planned = log.filter((e) => e.is_planned);
      const sum = totals(eaten);
      const entry = (e: Row) => ({
        id: e.id, time: timeOf(e.logged_at), food: e.description, amount: `${r1(e.quantity)} ${e.unit}`,
        ...Object.fromEntries(MAIN.map((m) => [m, r1(e[m])])),
      });
      return {
        person: who.name,
        date: target,
        eaten: eaten.map(entry),
        planned: planned.map(entry),
        totals_eaten: sum,
        targets: goal ? targetsOf(goal) : null,
        left: goal ? {
          calories: goal.calorie_target == null ? null : r1(Number(goal.calorie_target) - sum.calories),
          protein_g: goal.protein_target_g == null ? null : r1(Number(goal.protein_target_g) - sum.protein_g),
        } : null,
        weigh_ins: weights.map((w) => ({ time: timeOf(w.measured_at), lb: r1(w.weight_lb) })),
        workouts: sessions.map((s) => ({ name: s.name, started: timeOf(s.started_at), finished: s.ended_at ? timeOf(s.ended_at) : null })),
      };
    },
  },

  {
    name: "get_food_history",
    title: "Food, day by day",
    description: `Daily totals eaten (calories, protein, carbs, fat, fiber) over a range of days, up to ${MAX_DAYS}, with the target each day. Planned food that wasn't eaten is left out.`,
    inputSchema: {
      type: "object",
      properties: { from: dateArg("First day; 14 days back if left out"), to: dateArg("Last day; today if left out"), person: personArg },
    },
    annotations: read,
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const who = await resolvePerson(ctx, args.person);
      const to = day(args.to, dayOf(now), "to");
      const from = day(args.from, addDays(to, -13), "from");
      const days = span(from, to);
      const log = await rows(ctx.db.from("food_log").select(["logged_at", ...MAIN].join(", "))
        .eq("owner_email", who.email).is("deleted_at", null).eq("is_planned", false)
        .gte("logged_at", dayBounds(from)[0]).lt("logged_at", dayBounds(to)[1]));
      const goals = await rows(ctx.db.from("goals").select("starts_on, ends_on, calorie_target, protein_target_g, carbs_target_g, fat_target_g")
        .eq("owner_email", who.email).is("deleted_at", null));
      const byDay = new Map<string, Row[]>();
      for (const e of log) {
        const k = dayOf(new Date(e.logged_at));
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k)!.push(e);
      }
      return {
        person: who.name,
        days: days.map((d) => {
          const entries = byDay.get(d) ?? [];
          const goal = latestGoal(goals, d);
          return {
            date: d, entries: entries.length, ...totals(entries),
            calorie_target: r1(goal?.calorie_target), protein_target_g: r1(goal?.protein_target_g),
          };
        }),
      };
    },
  },

  {
    name: "get_weight",
    title: "Body weight",
    description: "Weigh-ins in pounds over a range of days, oldest first.",
    inputSchema: {
      type: "object",
      properties: { from: dateArg("First day; 90 days back if left out"), to: dateArg("Last day; today if left out"), person: personArg },
    },
    annotations: read,
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const who = await resolvePerson(ctx, args.person);
      const to = day(args.to, dayOf(now), "to");
      const from = day(args.from, addDays(to, -89), "from");
      if (from > to) throw new Refusal("from comes after to.");
      const list = await rows(ctx.db.from("weight_log").select("measured_at, weight_lb, note")
        .eq("owner_email", who.email).is("deleted_at", null)
        .gte("measured_at", dayBounds(from)[0]).lt("measured_at", dayBounds(to)[1])
        .order("measured_at", { ascending: true }));
      const goal = await goalOn(ctx, who.email, to);
      return {
        person: who.name,
        goal_lb: r1(goal?.target_weight_lb),
        weigh_ins: list.map((w) => ({ date: dayOf(new Date(w.measured_at)), time: timeOf(w.measured_at), lb: r1(w.weight_lb), ...(w.note ? { note: w.note } : {}) })),
      };
    },
  },

  {
    name: "get_workouts",
    title: "Workouts",
    description: "Workouts over a range of days, newest first: each exercise and its sets (weight × reps, warm-ups marked; cardio in miles and minutes). Sets not ticked as done are left out.",
    inputSchema: {
      type: "object",
      properties: { from: dateArg("First day; 30 days back if left out"), to: dateArg("Last day; today if left out"), person: personArg },
    },
    annotations: read,
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const who = await resolvePerson(ctx, args.person);
      const to = day(args.to, dayOf(now), "to");
      const from = day(args.from, addDays(to, -29), "from");
      if (span(from, to).length > MAX_DAYS) throw new Refusal(`At most ${MAX_DAYS} days at a time.`);
      const sessions = await rows(ctx.db.from("sessions").select("id, name, started_at, ended_at, notes")
        .eq("owner_email", who.email).is("deleted_at", null)
        .gte("started_at", dayBounds(from)[0]).lt("started_at", dayBounds(to)[1])
        .order("started_at", { ascending: false }));
      if (!sessions.length) return { person: who.name, workouts: [] };
      const sets = await rows(ctx.db.from("session_sets")
        .select("session_id, exercise_name, set_index, weight_lb, reps, is_warmup, completed_at, distance_m, duration_s")
        .in("session_id", sessions.map((s) => s.id)).is("deleted_at", null)
        .order("set_index", { ascending: true }));
      return {
        person: who.name,
        workouts: sessions.map((s) => ({
          name: s.name, date: dayOf(new Date(s.started_at)), started: timeOf(s.started_at),
          minutes: s.ended_at ? Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000) : null,
          ...(s.notes ? { notes: s.notes } : {}),
          exercises: exercisesOf(sets.filter((x) => x.session_id === s.id)),
        })),
      };
    },
  },

  {
    name: "get_exercise_history",
    title: "One lift's history",
    description: "Every workout that included an exercise (matched by name), newest first: its sets, the heaviest set, and the estimated one-rep max (Epley).",
    inputSchema: {
      type: "object",
      properties: {
        exercise: { type: "string", description: "Part of the exercise's name, e.g. \"bench\"." },
        limit: { type: "number", description: "How many workouts back; 20 if left out, 100 at most." },
        person: personArg,
      },
      required: ["exercise"],
    },
    annotations: read,
    async run(args, ctx) {
      const who = await resolvePerson(ctx, args.person);
      const name = clean(args.exercise);
      if (!name) throw new Refusal("Which exercise?");
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 20));
      const sets = await rows(ctx.db.from("session_sets")
        .select("session_id, exercise_name, set_index, weight_lb, reps, is_warmup, completed_at, distance_m, duration_s")
        .eq("owner_email", who.email).is("deleted_at", null).ilike("exercise_name", `%${name}%`)
        .order("completed_at", { ascending: false }).limit(5000));
      const done = sets.filter((s) => s.completed_at);
      const ids = [...new Set(done.map((s) => s.session_id))];
      const sessions = ids.length
        ? await rows(ctx.db.from("sessions").select("id, name, started_at").in("id", ids).is("deleted_at", null))
        : [];
      const names = [...new Set(done.map((s) => s.exercise_name))];
      const out = sessions
        .sort((a, b) => b.started_at.localeCompare(a.started_at))
        .slice(0, limit)
        .flatMap((s) => exercisesOf(done.filter((x) => x.session_id === s.id)).map((ex) => ({
          date: dayOf(new Date(s.started_at)), workout: s.name, ...ex,
        })));
      return { person: who.name, matched: names, sessions: out };
    },
  },

  {
    name: "get_goals",
    title: "Goals and targets",
    description: "The current goal (cut, maintain or bulk, daily calorie and macro targets, goal weight) and the ones before it.",
    inputSchema: { type: "object", properties: { person: personArg } },
    annotations: read,
    async run(args, ctx) {
      const who = await resolvePerson(ctx, args.person);
      const goals = await rows(ctx.db.from("goals")
        .select("phase, starts_on, ends_on, calorie_target, protein_target_g, carbs_target_g, fat_target_g, target_weight_lb, notes")
        .eq("owner_email", who.email).is("deleted_at", null).order("starts_on", { ascending: false }));
      const today = dayOf(ctx.now ?? new Date());
      const current = latestGoal(goals, today);
      return {
        person: who.name,
        current: current ? { ...targetsOf(current), phase: current.phase, since: current.starts_on, ...(current.notes ? { notes: current.notes } : {}) } : null,
        history: goals.map((g) => ({ phase: g.phase, from: g.starts_on, to: g.ends_on, ...targetsOf(g) })),
      };
    },
  },

  {
    name: "search_foods",
    title: "Find a food",
    description: "Search the foods saved in Plates by name or brand. Your own come first, the ones you log most at the top. Each has its serving and per-serving nutrition, and the id log_food needs. Try this first; for a food nobody has saved, use look_up_food.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words from the food's name or brand." },
        limit: { type: "number", description: "How many; 10 if left out, 30 at most." },
      },
      required: ["query"],
    },
    annotations: read,
    async run(args, ctx) {
      const q = clean(args.query);
      if (!q) throw new Refusal("Search for what?");
      const limit = Math.min(30, Math.max(1, Number(args.limit) || 10));
      // Fetched on the longest word, then every word has to be in the name or
      // brand: "chobani yogurt" is a yogurt whose brand is Chobani.
      const words = q.toLowerCase().split(" ");
      const key = [...words].sort((a, b) => b.length - a.length)[0];
      const found = (await rows(ctx.db.from("foods")
        .select(["id", "owner_email", "name", "brand", "serving_qty", "serving_unit", "serving_size", "serving_size_unit", "serving_text", "source", ...MAIN].join(", "))
        .is("deleted_at", null).or(`name.ilike.%${key}%,brand.ilike.%${key}%`).limit(500)))
        .filter((f) => words.every((w) => `${f.name} ${f.brand ?? ""}`.toLowerCase().includes(w)));
      const since = addDays(dayOf(ctx.now ?? new Date()), -90);
      const recent = found.length
        ? await rows(ctx.db.from("food_log").select("food_id").eq("owner_email", ctx.me.toLowerCase())
          .is("deleted_at", null).gte("logged_at", dayBounds(since)[0]).not("food_id", "is", null).limit(5000))
        : [];
      const times = new Map<string, number>();
      for (const e of recent) times.set(e.food_id, (times.get(e.food_id) ?? 0) + 1);
      const me = ctx.me.toLowerCase();
      const mine = (f: Row) => (f.owner_email ?? "").toLowerCase() === me;
      return found
        .sort((a, b) => Number(mine(b)) - Number(mine(a)) || (times.get(b.id) ?? 0) - (times.get(a.id) ?? 0) || a.name.localeCompare(b.name))
        .slice(0, limit)
        .map((f) => ({
          id: f.id,
          food: f.brand ? `${f.name} · ${f.brand}` : f.name,
          serving: `${r1(f.serving_qty)} ${f.serving_unit}`,
          ...(f.serving_size != null && f.serving_size_unit ? { serving_weighs: `${r1(f.serving_size)} ${f.serving_size_unit}` } : {}),
          ...(f.serving_text ? { serving_text: f.serving_text } : {}),
          per_serving: Object.fromEntries(MAIN.map((m) => [m, r1(f[m])])),
          yours: mine(f),
          logged_last_90_days: times.get(f.id) ?? 0,
        }));
    },
  },

  {
    name: "log_food",
    title: "Log a food",
    description: "Log one of the foods in Plates (find its id with search_foods) for the signed-in person. Give the amount either in the food's own serving unit (quantity) or in grams (grams, only for a food whose serving has a weight). The nutrition is worked out from the food and kept on the entry. Logs to today, now, unless a date or time is given. planned: true puts it on the day's plan instead of counting it as eaten.",
    inputSchema: {
      type: "object",
      properties: {
        food_id: { type: "string" },
        quantity: { type: "number", description: "How much, in the food's own serving unit (see search_foods)." },
        grams: { type: "number", description: "How much, in grams, instead of quantity." },
        date: dateArg("The day to log it to; today if left out"),
        time: timeArg("The time of day it was, or is planned for; now if left out"),
        planned: { type: "boolean", description: "On the plan, not eaten yet. False if left out." },
      },
      required: ["food_id"],
    },
    annotations: write,
    async run(args, ctx) {
      const { data: food, error } = await ctx.db.from("foods").select("*").eq("id", String(args.food_id ?? "")).is("deleted_at", null).maybeSingle();
      if (error) throw new Error(error.message);
      if (!food) throw new Refusal("No food with that id. Find one with search_foods.");
      return saveEntry(entryOf(food, args, ctx), ctx);
    },
  },

  {
    name: "look_up_food",
    title: "Look up a food",
    description: "Search the food databases the Plates app searches (USDA, FatSecret and Open Food Facts), by name or by barcode, for a food that isn't saved in Plates. Try search_foods first: a food the person has saved is the one they eat. Each result has its serving and per-serving nutrition. If more than one result could be what they ate (other brands, flavours or sizes) and they didn't say which, show them the closest few and ask which before logging; if one plainly is what they named, use it. Log the chosen one with log_found_food, passing its found object exactly as given.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The food, with its brand if known, e.g. \"goodles mac and cheese\"." },
        barcode: { type: "string", description: "The UPC or EAN off the package, instead of query." },
        limit: { type: "number", description: "How many; 8 if left out, 20 at most." },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run(args, ctx) {
      if (!ctx.lookup) throw new Error("food lookup isn't available here");
      const query = String(args.query ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      const barcode = String(args.barcode ?? "").replace(/\D/g, "");
      if (!query && !barcode) throw new Refusal("Look up what? Give a name or a barcode.");
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 8));
      const data = await ctx.lookup(barcode ? { barcode } : { query });
      // The app's order on a collision: USDA's labels are the manufacturer's
      // own, FatSecret's its staff's copy, Open Food Facts whoever scanned it.
      const kept: Row[] = [];
      for (const r of [...(data.results ?? []), ...(data.fatsecret ?? []), ...draftsFromProducts(data.off ?? [])]) {
        if (!r?.draft?.name || r.draft.calories == null) continue;
        if (kept.some((k) => sameFood(k.draft, r.draft))) continue;
        kept.push(r);
      }
      if (!kept.length) {
        return {
          results: [],
          note: data.error
            ? `The food databases didn't answer (${data.error}). Try again, or ask for the label's numbers and use log_quick_food.`
            : "Nothing found. Try other words, or ask for the label's numbers and use log_quick_food.",
        };
      }
      return {
        results: kept.slice(0, limit).map((r) => {
          const found = foundOf(r.draft);
          return {
            food: found.brand ? `${found.name} · ${found.brand}` : found.name,
            source: r.dataType ?? r.source ?? found.source,
            serving: r.draft.basis ?? `${r1(found.serving_qty)} ${found.serving_unit}`,
            ...(found.serving_size != null && found.serving_size_unit ? { serving_weighs: `${r1(found.serving_size)} ${found.serving_size_unit}` } : {}),
            per_serving: Object.fromEntries(MAIN.map((m) => [m, r1(found[m])])),
            ...(r.missing?.length ? { missing: r.missing } : {}),
            found,
          };
        }),
      };
    },
  },

  {
    name: "log_found_food",
    title: "Log a food that was looked up",
    description: "Log a result of look_up_food for the signed-in person. Pass its found object exactly as look_up_food gave it. It is saved as one of their foods, as the app does, so search_foods finds it next time; one they already have is used instead. The amount, date, time and planned work as in log_food.",
    inputSchema: {
      type: "object",
      properties: {
        found: { type: "object", description: "The found object of the chosen look_up_food result, unchanged." },
        quantity: { type: "number", description: "How much, in the food's own serving unit." },
        grams: { type: "number", description: "How much, in grams, instead of quantity." },
        date: dateArg("The day to log it to; today if left out"),
        time: timeArg("The time of day it was, or is planned for; now if left out"),
        planned: { type: "boolean", description: "On the plan, not eaten yet. False if left out." },
      },
      required: ["found"],
    },
    annotations: write,
    async run(args, ctx) {
      const fields = checkFound(args.found);
      const me = ctx.me.toLowerCase();
      const mine = await rows(ctx.db.from("foods").select("*").eq("owner_email", me).is("deleted_at", null)
        .ilike("name", fields.name.replace(/[%_\\]/g, "\\$&")));
      let food = mine.find((f) => sameFood(f, fields));
      if (!food && fields.barcode) {
        food = (await rows(ctx.db.from("foods").select("*").eq("owner_email", me).is("deleted_at", null).eq("barcode", fields.barcode)))[0];
      }
      const saved = !food;
      food ??= { id: crypto.randomUUID(), owner_email: me, ...fields, updated_at: (ctx.now ?? new Date()).toISOString() };
      // The amount and day checked before the food is saved, so a refusal leaves nothing behind.
      const entry = entryOf(food, args, ctx);
      if (saved) {
        const { error } = await ctx.db.from("foods").insert(food);
        if (error) throw new Error(error.message);
      }
      return { ...(await saveEntry(entry, ctx)), food_id: food.id, saved_as_new_food: saved };
    },
  },

  {
    name: "log_quick_food",
    title: "Log calories and macros",
    description: "Log something by its own name and numbers, for the signed-in person, when neither search_foods nor look_up_food finds it, or the person gives the numbers themselves. Leave out a number you don't know rather than guessing zero. Logs to today, now, unless a date or time is given. planned: true puts it on the day's plan instead of counting it as eaten.",
    inputSchema: {
      type: "object",
      properties: {
        description: { type: "string", description: "What it was, e.g. \"Chipotle bowl\"." },
        calories: { type: "number" },
        protein_g: { type: "number" },
        carbs_g: { type: "number" },
        fat_g: { type: "number" },
        fiber_g: { type: "number" },
        date: dateArg("The day to log it to; today if left out"),
        time: timeArg("The time of day it was, or is planned for; now if left out"),
        planned: { type: "boolean", description: "On the plan, not eaten yet. False if left out." },
      },
      required: ["description", "calories"],
    },
    annotations: write,
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const target = day(args.date, dayOf(now));
      const description = String(args.description ?? "").trim().slice(0, 200);
      if (!description) throw new Refusal("What was it called?");
      const numbers: Row = {};
      for (const m of MACROS) {
        const v = args[m];
        if (v == null || v === "") { numbers[m] = null; continue; }
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new Refusal(`${m} must be a number, 0 or more.`);
        numbers[m] = r1(n);
      }
      if (numbers.calories == null) throw new Refusal("How many calories?");
      const row = {
        id: crypto.randomUUID(),
        owner_email: ctx.me.toLowerCase(),
        logged_at: loggedAt(target, now, args.time),
        is_planned: args.planned === true,
        meal_slot: null,
        food_id: null,
        recipe_id: null,
        description,
        quantity: 1,
        unit: "serving",
        ...numbers,
        updated_at: now.toISOString(),
      };
      const { error } = await ctx.db.from("food_log").insert(row);
      if (error) throw new Error(error.message);
      return { logged: entrySummary(row), date: target, planned: row.is_planned, id: row.id };
    },
  },

  {
    name: "log_weight",
    title: "Log a weigh-in",
    description: "Log a body weight in pounds for the signed-in person, today unless a date is given.",
    inputSchema: {
      type: "object",
      properties: { weight_lb: { type: "number" }, date: dateArg("The day; today if left out") },
      required: ["weight_lb"],
    },
    annotations: write,
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const target = day(args.date, dayOf(now));
      const lb = Number(args.weight_lb);
      if (!Number.isFinite(lb) || lb < 50 || lb > 700) throw new Refusal("weight_lb must be a body weight in pounds.");
      const row = {
        id: crypto.randomUUID(),
        owner_email: ctx.me.toLowerCase(),
        measured_at: loggedAt(target, now),
        weight_lb: r1(lb),
        note: null,
        updated_at: now.toISOString(),
      };
      const { error } = await ctx.db.from("weight_log").insert(row);
      if (error) throw new Error(error.message);
      return { logged: `${row.weight_lb} lb`, date: target, id: row.id };
    },
  },

  {
    name: "update_food_entry",
    title: "Change a logged food",
    description: "Change an entry on the signed-in person's food log, by the id get_day or a log tool gave. Only what is given changes. A new quantity scales the entry's own numbers, the way the app does; calories or macros given are set as they are, after any scaling. A new date keeps the entry's time of day, and a new time keeps its day. planned: false marks a planned entry as eaten.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        description: { type: "string" },
        quantity: { type: "number", description: "The new amount, in the entry's own unit." },
        calories: { type: "number" },
        protein_g: { type: "number" },
        carbs_g: { type: "number" },
        fat_g: { type: "number" },
        fiber_g: { type: "number" },
        date: dateArg("The day to move it to"),
        time: timeArg("The time of day to move it to"),
        planned: { type: "boolean", description: "True puts it on the plan; false counts it as eaten." },
      },
      required: ["id"],
    },
    annotations: { ...write, idempotentHint: true },
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const id = String(args.id ?? "");
      const { data: entry, error } = await ctx.db.from("food_log").select("*").eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      if (!entry || entry.deleted_at) throw new Refusal("No entry with that id.");
      if (entry.owner_email.toLowerCase() !== ctx.me.toLowerCase()) throw new Refusal("Only your own entries can be changed.");

      const has = (v: unknown) => v != null && v !== "";
      const changes: Row = {};
      if (has(args.description)) {
        const description = String(args.description).trim().slice(0, 200);
        if (!description) throw new Refusal("What is it called?");
        changes.description = description;
      }
      if (has(args.quantity)) {
        const q = Number(args.quantity);
        if (!(q > 0)) throw new Refusal("quantity must be more than 0.");
        const previous = Number(entry.quantity);
        if (!(previous > 0)) throw new Refusal("This entry has no amount to scale from. Give its numbers instead.");
        changes.quantity = q;
        for (const m of MACROS) {
          // An unknown figure stays unknown; scaling doesn't make it zero.
          changes[m] = entry[m] == null ? null : Math.round(Number(entry[m]) * (q / previous) * 10) / 10;
        }
      }
      for (const m of MAIN) {
        if (!has(args[m])) continue;
        const n = Number(args[m]);
        if (!Number.isFinite(n) || n < 0) throw new Refusal(`${m} must be a number, 0 or more.`);
        changes[m] = r1(n);
      }
      if (has(args.date) || has(args.time)) {
        const was = new Date(entry.logged_at);
        const p = parts(was);
        const target = day(args.date, dayOf(was));
        changes.logged_at = has(args.time)
          ? loggedAt(target, now, args.time)
          : instantAt(target, p.h, p.min, p.s).toISOString();
      }
      if (typeof args.planned === "boolean") changes.is_planned = args.planned;
      if (!Object.keys(changes).length) throw new Refusal("Nothing to change.");

      changes.updated_at = now.toISOString();
      const { error: saveError } = await ctx.db.from("food_log").update(changes).eq("id", id);
      if (saveError) throw new Error(saveError.message);
      const row = { ...entry, ...changes };
      return { changed: entrySummary(row), date: dayOf(new Date(row.logged_at)), time: timeOf(row.logged_at), planned: row.is_planned, id };
    },
  },

  {
    name: "remove_food_entry",
    title: "Remove a logged food",
    description: "Take an entry off the signed-in person's food log, by the id get_day or a log tool gave. For undoing a mistake.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { ...write, destructiveHint: true, idempotentHint: true },
    async run(args, ctx) {
      const now = ctx.now ?? new Date();
      const id = String(args.id ?? "");
      const { data: entry, error } = await ctx.db.from("food_log").select("id, owner_email, description, quantity, unit, calories, deleted_at")
        .eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      if (!entry || entry.deleted_at) throw new Refusal("No entry with that id.");
      if (entry.owner_email.toLowerCase() !== ctx.me.toLowerCase()) throw new Refusal("Only your own entries can be removed.");
      const { error: saveError } = await ctx.db.from("food_log")
        .update({ deleted_at: now.toISOString(), updated_at: now.toISOString() }).eq("id", id);
      if (saveError) throw new Error(saveError.message);
      return { removed: entry.description };
    },
  },
];

// ---- the pieces the tools share ---------------------------------------------------

function clean(value: unknown): string {
  // Characters that would change the meaning of a PostgREST filter.
  return String(value ?? "").replace(/[,()*%\\:"']/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function timeOf(at: string): string {
  const { h, min } = parts(new Date(at));
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function span(from: string, to: string): string[] {
  if (from > to) throw new Refusal("from comes after to.");
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    out.push(d);
    if (out.length > MAX_DAYS) throw new Refusal(`At most ${MAX_DAYS} days at a time.`);
  }
  return out;
}

function latestGoal(goals: Row[], d: string): Row | null {
  return goals
    .filter((g) => g.starts_on <= d && (!g.ends_on || g.ends_on >= d))
    .sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1))[0] ?? null;
}

async function goalOn(ctx: Ctx, email: string, d: string): Promise<Row | null> {
  const goals = await rows(ctx.db.from("goals")
    .select("phase, starts_on, ends_on, calorie_target, protein_target_g, carbs_target_g, fat_target_g, target_weight_lb")
    .eq("owner_email", email).is("deleted_at", null));
  return latestGoal(goals, d);
}

function targetsOf(g: Row) {
  return {
    calories: r1(g.calorie_target), protein_g: r1(g.protein_target_g),
    carbs_g: r1(g.carbs_target_g), fat_g: r1(g.fat_target_g), goal_weight_lb: r1(g.target_weight_lb),
  };
}

/** Epley, as the app estimates a one-rep max. */
function oneRepMax(lb: number, reps: number): number | null {
  if (!(lb > 0) || !(reps > 0)) return null;
  return Math.round(reps === 1 ? lb : lb * (1 + reps / 30));
}

/** A workout's sets, grouped by exercise in the order they were done. */
function exercisesOf(sets: Row[]) {
  const byName = new Map<string, Row[]>();
  for (const s of sets.filter((x) => x.completed_at).sort((a, b) => a.set_index - b.set_index)) {
    if (!byName.has(s.exercise_name)) byName.set(s.exercise_name, []);
    byName.get(s.exercise_name)!.push(s);
  }
  return [...byName].map(([name, list]) => {
    const working = list.filter((s) => !s.is_warmup && Number(s.weight_lb) > 0 && Number(s.reps) > 0);
    const top = working.reduce<Row | null>((best, s) =>
      (!best || Number(s.weight_lb) > Number(best.weight_lb)
        || (Number(s.weight_lb) === Number(best.weight_lb) && s.reps > best.reps) ? s : best), null);
    const rm = Math.max(0, ...working.map((s) => oneRepMax(Number(s.weight_lb), s.reps) ?? 0));
    return {
      exercise: name,
      sets: list.map(setText),
      ...(top ? { heaviest: `${r1(top.weight_lb)} lb × ${top.reps}`, estimated_1rm_lb: rm || null } : {}),
    };
  });
}

function setText(s: Row): string {
  const warm = s.is_warmup ? " (warm-up)" : "";
  if (s.distance_m != null || s.duration_s != null) {
    const miles = s.distance_m != null ? `${r1(Number(s.distance_m) / METRES_PER_MILE)} mi` : "";
    const mins = s.duration_s != null ? `${r1(Number(s.duration_s) / 60)} min` : "";
    return [miles, mins].filter(Boolean).join(" in ") + warm;
  }
  if (s.weight_lb == null || Number(s.weight_lb) === 0) return `${s.reps ?? "?"} reps${warm}`;
  return `${r1(s.weight_lb)} lb × ${s.reps ?? "?"}${warm}`;
}

/**
 * How much of a food, in its own serving unit: the amount given, or grams
 * turned into it through what one serving weighs.
 */
export function amountOf(food: Row, args: Row): number {
  const has = (v: unknown) => v != null && v !== "";
  if (has(args.quantity) && has(args.grams)) throw new Refusal("Give quantity or grams, not both.");
  if (has(args.grams)) {
    const g = Number(args.grams);
    if (!(g > 0)) throw new Refusal("grams must be more than 0.");
    const unit = String(food.serving_unit ?? "").trim().toLowerCase();
    const per = Number(food.serving_qty) || 1;
    if (unit === "g") return r1(g)!;
    const size = Number(food.serving_size);
    if (!(size > 0) || String(food.serving_size_unit ?? "").trim().toLowerCase() !== "g") {
      throw new Refusal(`This food is measured in ${food.serving_unit} and doesn't say what that weighs. Use quantity.`);
    }
    return Math.round((g / size) * per * 100) / 100;
  }
  const q = has(args.quantity) ? Number(args.quantity) : Number(food.serving_qty) || 1;
  if (!(q > 0)) throw new Refusal("quantity must be more than 0.");
  return q;
}

/**
 * A food's per-serving nutrition scaled to an amount in its own unit. Unknown
 * stays unknown: a food with no protein figure logs no protein figure, not 0.
 */
export function scaleMacros(food: Row, quantity: number): Row {
  const factor = (Number(quantity) || 0) / (Number(food.serving_qty) || 1);
  const out: Row = {};
  for (const m of MACROS) {
    const raw = food[m];
    if (raw === null || raw === undefined || raw === "") { out[m] = null; continue; }
    const value = Number(raw);
    out[m] = Number.isFinite(value) ? Math.round(value * factor * 10) / 10 : null;
  }
  return out;
}

/** One entry of `food` for the signed-in person's log, as log_food and log_found_food write it. */
function entryOf(food: Row, args: Row, ctx: Ctx): Row {
  const now = ctx.now ?? new Date();
  const target = day(args.date, dayOf(now));
  const quantity = amountOf(food, args);
  return {
    id: crypto.randomUUID(),
    owner_email: ctx.me.toLowerCase(),
    logged_at: loggedAt(target, now, args.time),
    is_planned: args.planned === true,
    meal_slot: null,
    food_id: food.id,
    recipe_id: food.recipe_id ?? null,
    description: food.brand ? `${food.name} · ${food.brand}` : food.name,
    quantity,
    unit: food.serving_unit ?? "g",
    ...scaleMacros(food, quantity),
    updated_at: now.toISOString(),
  };
}

async function saveEntry(row: Row, ctx: Ctx) {
  const { error } = await ctx.db.from("food_log").insert(row);
  if (error) throw new Error(error.message);
  return { logged: entrySummary(row), date: dayOf(new Date(row.logged_at)), planned: row.is_planned, id: row.id };
}

/** The app's rule (food.js matchesDraft): the same barcode, or the same name and brand. */
function sameFood(a: Row, b: Row): boolean {
  if (a.barcode && b.barcode && String(a.barcode) === String(b.barcode)) return true;
  const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
  return norm(a.name) === norm(b.name) && norm(a.brand) === norm(b.brand);
}

const SOURCES = ["usda", "fatsecret", "off"];
const TEXT = ["name", "brand", "barcode", "serving_unit", "serving_size_unit", "serving_text"];

/** What of a lookup draft a saved food keeps, as the app's persistDraft does; unknown figures left out. */
function foundOf(draft: Row): Row {
  const out: Row = {};
  for (const k of TEXT) if (draft[k] != null && String(draft[k]).trim()) out[k] = String(draft[k]).trim();
  for (const k of ["serving_qty", "serving_size", ...MACROS]) if (r1(draft[k]) != null) out[k] = Number(draft[k]);
  out.source = draft.source;
  return out;
}

/** A found object handed back, checked and made into the columns of plates.foods. */
function checkFound(found: unknown): Row {
  if (!found || typeof found !== "object" || Array.isArray(found)) throw new Refusal("found must be the found object look_up_food gave.");
  const f = found as Row;
  const text = (k: string, max: number) => (f[k] == null || !String(f[k]).trim() ? null : String(f[k]).trim().slice(0, max));
  const number = (k: string) => {
    if (f[k] == null || f[k] === "") return null;
    const n = Number(f[k]);
    if (!Number.isFinite(n) || n < 0) throw new Refusal(`found.${k} must be a number, 0 or more.`);
    return n;
  };
  const fields: Row = {
    name: text("name", 200),
    brand: text("brand", 200),
    barcode: text("barcode", 32),
    serving_qty: number("serving_qty"),
    serving_unit: text("serving_unit", 40),
    serving_size: number("serving_size"),
    serving_size_unit: text("serving_size_unit", 20),
    serving_text: text("serving_text", 200),
    ...Object.fromEntries(MACROS.map((m) => [m, number(m)])),
    source: f.source,
  };
  if (!fields.name) throw new Refusal("found has no name. Pass the found object look_up_food gave.");
  if (!(fields.serving_qty > 0) || !fields.serving_unit) throw new Refusal("found has no serving. Pass the found object look_up_food gave.");
  if (fields.calories == null) throw new Refusal("found has no calories. Pass the found object look_up_food gave.");
  if (!SOURCES.includes(fields.source)) throw new Refusal("found isn't from look_up_food.");
  return fields;
}

function entrySummary(row: Row): string {
  const bits = [`${row.description}, ${r1(row.quantity)} ${row.unit}`];
  if (row.calories != null) bits.push(`${Math.round(row.calories)} kcal`);
  if (row.protein_g != null) bits.push(`${r1(row.protein_g)} g protein`);
  return bits.join(" · ");
}
