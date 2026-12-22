/**
 * prices.js — what a batch cost, from the household's price list.
 *
 * The price list is the recipes app's (public.prices): receipts read on its
 * Prices page, one row per product, kept for the household. Plates reads it
 * with the member's own sign-in, which its rules allow for anyone on the
 * recipes allowlist, and never writes to it. A copy is kept on the phone so a
 * batch shows its cost with no signal.
 *
 * Matching a price to an ingredient is the recipes app's rule (its costs.js),
 * so both apps cost a line from the same price: a price linked to the
 * ingredient first, else one whose name has each of the ingredient's words.
 * Rows with store "Estimate" are typical prices standing in until a receipt
 * gives a real one, so any real price that fits is taken before them.
 *
 * A line's cost is the share of the package it used, worked out with the same
 * sizes and weights as the shopping list (measures.js).
 */
import * as local from './local.js';
import { supabase } from './supabase.js';
import { PACKAGES, amountOf, packagesFor, sizeOf } from './measures.js';

const KEPT = 'prices';
export const ESTIMATE = 'Estimate';

/** Every price the household's list holds, from the network, kept on the phone. */
export async function refreshPrices() {
  // Plain `supabase.from`: the table is the recipes app's, in `public`.
  const { data, error } = await supabase
    .from('prices')
    .select('id, name, size, price, store, seen_on, ingredient_key');
  if (error) throw error;
  await local.setMeta(KEPT, data ?? []);
  return data ?? [];
}

/** The prices kept on the phone, then the network's when there is a signal. A failed fetch keeps the copy. */
export async function loadPrices(onList = () => {}) {
  const kept = await local.getMeta(KEPT, null);
  if (Array.isArray(kept)) onList(kept);
  if (!navigator.onLine) return kept ?? [];
  try {
    const fresh = await refreshPrices();
    onList(fresh);
    return fresh;
  } catch {
    return kept ?? [];
  }
}

const newest = (a, b) => String(b.seen_on ?? '').localeCompare(String(a.seen_on ?? '')) || (b.id ?? 0) - (a.id ?? 0);
const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isEstimate = (p) => p?.store === ESTIMATE;

/** A whole word `w` in a product name, also as a plural: egg → Eggs, berry → Berries, not Eggplant. */
function wordRe(w) {
  const forms = [`${escape(w)}(?:e?s)?`];
  if (/[^aeiou]y$/.test(w)) forms.push(`${escape(w.slice(0, -1))}ies`);
  return new RegExp(`(?:^|[^a-zà-ÿ0-9])(?:${forms.join('|')})(?![a-zà-ÿ0-9])`);
}

/**
 * How well a price's name fits the product picked for a line: the number of
 * the product's words in it, when that is at least half of them, else 0. Every
 * price linked to the food shares its plain words ("sweet peas"), so the
 * product's own brand is what puts one ahead; two that fit as well as each
 * other are left to the usual order, Walmart first.
 */
function productFit(productName, price) {
  const words = String(productName ?? '').toLowerCase().split(/[^a-zà-ÿ0-9]+/).filter((w) => w.length >= 3);
  if (!words.length) return 0;
  const name = String(price?.name ?? '').toLowerCase();
  const fit = words.filter((w) => wordRe(w).test(name)).length;
  return fit * 2 >= words.length ? fit : 0;
}

/**
 * The price for ingredient `key`, or null: the one linked to it, else one
 * linked to nothing whose name has each of the key's words of 3+ letters.
 * Real prices before estimates; then names ending in the key's last word
 * ("cream" is Heavy Cream before Cream Cheese), the shortest, the newest.
 */
export function matchPrice(key, prices, product = null) {
  const list = prices ?? [];
  // The product picked for the line in a batch is what was bought, so a price
  // for it comes before any store's; with none that fits, the usual order.
  const fit = (p) => (product ? productFit(product, p) : 0);
  // Walmart's when there is one, as recipes' costs.js picks, so the two apps
  // cost the same food at the same store; an estimate still comes last.
  const walmartFirst = (p) => (/^\s*walmart\b/i.test(String(p.store ?? '')) ? 0 : 1);
  const order = (a, b) => fit(b) - fit(a) || Number(isEstimate(a)) - Number(isEstimate(b))
    || walmartFirst(a) - walmartFirst(b) || newest(a, b);
  const linked = list.filter((p) => p.ingredient_key === key).sort(order);
  if (linked.length) return linked[0];
  const words = String(key ?? '').split(/[^a-zà-ÿ0-9]+/).filter((w) => w.length >= 3);
  if (!words.length) return null;
  const res = words.map(wordRe);
  const fits = list.filter((p) => !p.ingredient_key && res.every((re) => re.test(String(p.name).toLowerCase())));
  const head = new RegExp(`${wordRe(words.at(-1)).source}\\W*$`);
  const endsIn = (p) => (head.test(String(p.name).toLowerCase()) ? 0 : 1);
  fits.sort((a, b) => fit(b) - fit(a) || Number(isEstimate(a)) - Number(isEstimate(b))
    || endsIn(a) - endsIn(b) || String(a.name).length - String(b.name).length || newest(a, b));
  return fits[0] ?? null;
}

/** What one price buys, as sizeOf reads it: its size ("per lb" is 1 lb), else its name's, else one of it. */
export function packageLabel(price) {
  const size = String(price?.size ?? '').replace(/^\s*(?:\$\s*)?(?:price\s+)?(?:per\s+|\/\s*)/i, '1 ');
  if (sizeOf(size)) return size;
  if (sizeOf(`1 ${size}`)) return `1 ${size}`;
  if (sizeOf(price?.name)) return price.name;
  return '1 each';
}

/**
 * What `qty unit` of `key` costs from `price`: {cost, estimate}, or null when
 * the amounts can't be compared. `estimate` is true when the line and the
 * package are different kinds of measure, compared through the food's weights.
 */
export function amountCost({ key, qty, unit }, price, learned = []) {
  const amount = amountOf(qty, unit);
  // Number(null) is 0: a price nobody wrote down is no price, not free.
  if (!amount || price?.price == null || price.price === '' || !(Number(price.price) >= 0)) return null;
  const label = packageLabel(price);
  // A can priced with no size is one can, not one of something fresh.
  if (amount.kind === 'count' && amount.unit === 'can' && label === '1 each' && !sizeOf(price.size)) {
    return { cost: Number(price.price) * amount.value, estimate: false };
  }
  const { ratio } = packagesFor({ key, qty, unit }, label, learned);
  if (ratio == null || !Number.isFinite(ratio)) return null;
  const size = sizeOf(label);
  const exact = (amount.kind === 'count' && PACKAGES.has(amount.unit))
    || (amount.kind === size.kind && (amount.kind !== 'count' || amount.unit === size.unit));
  return { cost: Number(price.price) * ratio, estimate: !exact };
}

/** Water a recipe calls for ("reserved pasta water") costs nothing, and isn't left unpriced. */
const free = (key) => /\bwater$/.test(key);

/**
 * What a batch cost: each line that went in (cook.linesOf, which this counts
 * the way cook.batchOf does) at the amount used, and anything added.
 * Staples, skipped lines, lines left unticked while others are ticked, and
 * lines with no amount cost nothing. Returns {total, estimate, unpriced,
 * lines}: `lines` each with the recipe line's `i` or the extra's `id`, its
 * `kind` (priced, unpriced or free), and for a priced one its `price` and
 * `cost`; `total` in dollars over the priced lines, null when none are;
 * `estimate` when any priced line used an estimated price or compared unlike
 * measures; `unpriced` the names with no price that fits.
 */
export function batchCost(recipe, lines, extras, prices, learned = []) {
  const items = Array.isArray(recipe?.ingredient_items) ? recipe.ingredient_items : [];
  const ticking = (lines ?? []).some((l) => l.done);
  const out = [];
  const price = (at, key, name, qty, unit, product = null) => {
    if (free(key)) return { ...at, name, kind: 'free' };
    const p = matchPrice(key, prices, product);
    const c = p && amountCost({ key, qty, unit }, p, learned);
    if (!c) return { ...at, name, kind: 'unpriced', price: p ?? null };
    return { ...at, name, kind: 'priced', price: p, cost: c.cost, estimate: c.estimate || isEstimate(p) };
  };
  for (const line of lines ?? []) {
    if (items[line.i]?.staple || line.status === 'skipped' || (ticking && !line.done)) continue;
    const [qty, unit] = line.status === 'changed' ? [line.used?.qty, line.used?.unit] : [line.qty, line.unit];
    if (qty == null) continue;
    out.push(price({ i: line.i }, line.key, line.name, qty, unit, line.product?.name));
  }
  for (const extra of extras ?? []) {
    const key = String(extra?.name ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
    if (!key || extra.qty == null) continue;
    out.push(price({ id: extra.id }, key, extra.name, extra.qty, extra.unit));
  }
  const priced = out.filter((l) => l.kind === 'priced');
  return {
    // In whole cents, line by line, so the lines add up to the total.
    total: priced.length ? priced.reduce((sum, l) => sum + Math.round(l.cost * 100), 0) / 100 : null,
    estimate: priced.some((l) => l.estimate),
    unpriced: out.filter((l) => l.kind === 'unpriced').map((l) => l.name),
    lines: out,
  };
}

/** What one line shows at its right: "$2.93", "~$0.74" when estimated, "No price", or '' when it costs nothing. */
export function lineText(line) {
  if (!line || line.kind === 'free') return '';
  if (line.kind === 'unpriced') return 'No price';
  return `${line.estimate ? '~' : ''}${money(line.cost)}`;
}

/** Where a line's cost came from: "Great Value Basil Pesto, 6.7 oz · $2.93 · Dec 5", "· estimate" for a stand-in. */
export function sourceText(line) {
  const p = line?.price;
  if (!p) return '';
  const when = isEstimate(p) ? 'estimate'
    : p.seen_on ? new Date(`${p.seen_on}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
  return [[p.name, p.size].filter(Boolean).join(', '), money(p.price), when].filter(Boolean).join(' · ');
}

export function money(dollars) {
  return Number(dollars).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/**
 * "$21.40 · $1.19 a portion", with "~" when part of it is estimated and the
 * count of ingredients it leaves out; '' when nothing is priced.
 */
export function costLine(cost, portions) {
  if (cost?.total == null) return '';
  const mark = cost.estimate ? '~' : '';
  const each = Number(portions) >= 1 ? `${mark}${money(cost.total / Number(portions))} a portion` : '';
  const left = cost.unpriced.length;
  const missing = left ? `${left} ${left === 1 ? 'ingredient' : 'ingredients'} not priced` : '';
  return [`${mark}${money(cost.total)}`, each, missing].filter(Boolean).join(' · ');
}
