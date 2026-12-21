/**
 * batch.js — a pot of something cooked, weighed, and saved as a food you can
 * log by the portion or by the gram.
 *
 * A recipe knows its calories per serving and how many servings it makes; it
 * does not know what the cooked food weighs, which is what changes as water
 * cooks off. Weighing the pot full and taking off what it weighs empty gives
 * the cooked weight, and the recipe's total over that weight is right for any
 * spoonful: an uneven split, a different number of portions, or a bowl put on
 * the scale.
 *
 * Containers are the household's pots and dishes with their empty weights,
 * shared between the two of you like the Walmart catalog.
 */
import * as local from './local.js';
import * as sync from './sync.js';
import { recipeYield } from './grocery.js';
import { MACROS } from './food.js';
import { count } from './stats.js';
import { supabase } from './supabase.js';
import { downscale } from './progress.js';

const round = (n, dp = 0) => Math.round(n * 10 ** dp) / 10 ** dp;

/** The household's containers, by name. */
export function containersOf(rows) {
  return (rows ?? []).filter((c) => !c.deleted_at)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Save a new container or a change to one. The name and empty weight are required. */
export async function saveContainer({ id, name, grams }, email) {
  const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
  const g = Number(grams);
  if (!clean) throw new Error('Give it a name.');
  if (!(g > 0)) throw new Error('Weigh it empty and type the grams.');
  // Kept, not replaced: a pot's photo stays when its name or weight changes.
  const existing = id ? await local.get('containers', id) : null;
  const row = await local.save('containers', { ...existing, ...(id ? { id } : {}), name: clean.slice(0, 60), grams: round(g, 1) }, email);
  sync.nudge();
  return row;
}

export async function removeContainer(id) {
  const row = await local.remove('containers', id);
  sync.nudge();
  return row;
}

// ---- a photo of each pot ------------------------------------------------------
//
// So a pot can be told from the others at a glance. Kept in a private bucket and
// cached on the phone after the first look, like progress photos; only taking
// one needs a connection.

export const POT_BUCKET = 'plates-pots';

// Big enough to recognise a pot in a list, a fraction of a camera photo.
const POT_EDGE = 800;

/** Give a pot a photo, or a new one in place of its old. */
export async function savePotPhoto(container, file, email) {
  if (!file) throw new Error('No photo picked.');
  if (!navigator.onLine) throw new Error('Adding a photo needs a connection.');
  const blob = await downscale(file, POT_EDGE);
  const path = `${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from(POT_BUCKET).upload(path, blob, { contentType: 'image/jpeg' });
  if (error) throw new Error(error.message ?? String(error));
  // Only after the upload, so a pot never points at a photo that isn't there.
  const row = await local.save('containers', { ...container, photo_path: path }, email);
  await local.putBlob(path, blob);
  sync.nudge();
  if (container.photo_path) forgetPotPhoto(container.photo_path);
  return row;
}

/** Take a pot's photo off it. */
export async function removePotPhoto(container, email) {
  const row = await local.save('containers', { ...container, photo_path: null }, email);
  sync.nudge();
  if (container.photo_path) forgetPotPhoto(container.photo_path);
  return row;
}

/** The photo, from the phone if it has been seen here, the bucket if not. */
export async function potPhotoBlob(path) {
  const cached = await local.getBlob(path);
  if (cached) return cached;
  const { data, error } = await supabase.storage.from(POT_BUCKET).download(path);
  if (error) throw new Error(error.message ?? String(error));
  await local.putBlob(path, data);
  return data;
}

// Best effort: a photo left in the bucket costs nothing and nobody can see it.
function forgetPotPhoto(path) {
  Promise.resolve(local.deleteBlob(path)).catch(() => {});
  Promise.resolve(supabase.storage.from(POT_BUCKET).remove([path])).catch(() => {});
}

/** The weight of food weighed in loads: each load added up, and the one on the scale now. */
export function weighedTotal(loads, current) {
  const all = [...(loads ?? []), current].map(Number).filter((n) => n > 0);
  return all.length ? round(all.reduce((a, b) => a + b, 0), 1) : '';
}

/**
 * What a batch works out to, or null with `missing` naming what it still needs.
 *
 * `servings` is how many servings the recipe makes and `times` how many times
 * it was made (1.5 for one and a half), so the pot holds servings × times of
 * the recipe's per-serving figures. `full` is the pot weighed full, and the
 * container's empty weight comes off it; with no container, `full` is the food
 * alone (weighed with the scale zeroed on the pot). Left blank, the batch is
 * split by count alone: a portion is a portion, with no grams to it, which is
 * all a small batch (one chicken breast and what went with it) needs. `totals` is each figure for
 * the whole pot, added up from what went in (cook.batchOf); without it, for a
 * recipe whose ingredients were never read, the recipe's own figures are used.
 */
export function workOut({ recipe, servings, times, full, container, portions, totals = null }) {
  const made = Number(servings) * Number(times);
  const weighed = Number(full) > 0;
  const cooked = weighed ? Number(full) - (container ? Number(container.grams) : 0) : null;
  const count = Math.round(Number(portions));
  const missing = [
    !totals && !(recipe?.calories != null && recipe.calories !== '') && 'the recipe\'s calories',
    totals && totals.calories == null && 'every ingredient\'s calories',
    !totals && !(made > 0) && 'how many servings it makes',
    weighed && !(cooked > 0) && 'a weight heavier than the empty pot',
    !(count >= 1) && 'how many portions',
  ].filter(Boolean);
  if (missing.length) return { missing };

  // Each figure for the whole pot, then a portion's share of it. A figure
  // nothing gave stays unknown rather than becoming zero.
  const pot = (m) => {
    const v = totals ? totals[m] : recipe[m] == null || recipe[m] === '' ? null : Number(recipe[m]) * made;
    return v == null ? null : Math.max(0, Number(v));
  };
  const perPortion = {};
  for (const m of MACROS) {
    const v = pot(m);
    perPortion[m] = v == null ? null : round(v / count, 1);
  }
  return {
    missing: [],
    servingsMade: made > 0 ? round(made, 2) : null,
    totalCalories: round(pot('calories')),
    cooked: weighed ? round(cooked) : null,
    portions: count,
    portionGrams: weighed ? round(cooked / count, 1) : null,
    perPortion,
  };
}

/** "Batch · Dec 3": tells two batches of the same chili apart in search. */
export function batchLabel(date) {
  return `Batch · ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

/**
 * Save the batch as a food. One serving is one portion, and the portion's
 * grams are its size, so the logger offers servings, grams and ounces alike.
 * `id` saves over a batch already made (corrected from Plan): the same food,
 * so it stays one batch in search. Portions already logged keep the figures
 * they were logged with, as every log entry does.
 */
export async function saveBatch({ recipe, result, email, date = new Date(), changed = false, id }) {
  const food = await local.save('foods', {
    ...(id ? { id } : {}),
    name: String(recipe.title ?? '').trim() || 'Batch',
    brand: batchLabel(date),
    barcode: null,
    source: 'manual',
    serving_qty: 1,
    serving_unit: 'serving',
    serving_size: result.portionGrams ?? null,
    serving_size_unit: result.portionGrams ? 'g' : null,
    serving_text: `1 of ${count(result.portions, 'portion')}${result.portionGrams ? `, ${result.portionGrams} g` : ''}${changed ? ', as cooked' : ''}`,
    ...result.perPortion,
  }, email);
  sync.nudge();
  return food;
}
