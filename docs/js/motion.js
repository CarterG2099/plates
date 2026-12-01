/**
 * motion.js — the moving demonstration of an exercise, and the still from it
 * that every exercise list uses as its picture.
 *
 * Both are cut from Hevy's own exercise animations, so they live in a
 * members-only bucket and never in this public repo:
 *
 *   <slug>.mp4    one loop of the animation, cropped to the figure, 540px
 *   thumbs.json   { slug: base64 JPEG } — a 128px still for every clip, in one
 *                 file so a list of 450 exercises costs one download, not 450
 *
 * Named by `artSlug(name)`, so adding one is an upload and nothing else.
 *
 * A clip played once, and the stills, are kept in Cache Storage under STORE, so
 * the gym's bad signal still shows them. The service worker leaves STORE alone
 * when it clears old app caches.
 */

import { supabase } from './supabase.js';
import { artSlug } from './muscle-map.js';

export const BUCKET = 'plates-exercise-motion';
export const THUMBS = 'thumbs.json';
export const STORE = 'plates-motion';

// Cache Storage wants a URL for a key. Never fetched: nothing serves /motion/.
const key = (path) => `/motion/${path}`;

async function store() {
  try { return await globalThis.caches?.open(STORE) ?? null; } catch { return null; }
}

// What the bucket holds, asked once a session: name → eTag. One listing answers
// "is there a clip?" for every exercise, where asking each by download cost a
// failed request for every exercise without one.
let listing = null;

function inBucket() {
  if (!listing) {
    listing = Promise.resolve(supabase.storage.from(BUCKET).list('', { limit: 1000 }))
      .then(({ data, error }) => (error || !data ? null
        : new Map(data.map((o) => [o.name, o.metadata?.eTag ?? '']))))
      .catch(() => null)
      .then((names) => {
        // A failed listing is asked again next time rather than taken to mean
        // the bucket is empty.
        if (!names) listing = null;
        return names;
      });
  }
  return listing;
}

// slug → Promise<object URL | null>. Misses are remembered too: an exercise
// without a clip should cost nothing after the first look.
const clips = new Map();

/** The clip for an exercise as a playable URL, or null. */
export function motionUrl(name) {
  const slug = artSlug(name);
  if (!slug) return Promise.resolve(null);
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return Promise.resolve(null);

  if (!clips.has(slug)) {
    const path = `${slug}.mp4`;
    let settled = true;
    const pending = (async () => {
      const saved = await (await store())?.match(key(path));
      if (saved) return URL.createObjectURL(await saved.blob());

      if (!navigator.onLine) { settled = false; return null; }
      const names = await inBucket();
      if (!names) { settled = false; return null; }
      if (!names.has(path)) return null;

      const { data, error } = await supabase.storage.from(BUCKET).download(path);
      if (error || !data) { settled = false; return null; }
      await (await store())?.put(key(path), new Response(data, { headers: { 'Content-Type': 'video/mp4' } }));
      return URL.createObjectURL(data);
    })()
      .catch(() => { settled = false; return null; })
      .then((url) => {
        // Only a definite answer stays cached; offline or a failed request is
        // asked again next time.
        if (url === null && !settled) clips.delete(slug);
        return url;
      });
    clips.set(slug, pending);
  }
  return clips.get(slug);
}

// slug → object URL of its still.
let stills = new Map();

/** The still for an exercise, or null when it has none or they haven't loaded. */
export function thumbUrl(name) {
  return stills.get(artSlug(name)) ?? null;
}

function useStills(bundle) {
  for (const url of stills.values()) URL.revokeObjectURL(url);
  stills = new Map(Object.entries(bundle ?? {}).map(([slug, b64]) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return [slug, URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))];
  }));
}

/**
 * Load the stills: the saved copy at once, then a fresh one only when the
 * bucket's copy has changed. `onChange` runs each time the set is replaced, so
 * the lists re-render with them.
 */
export async function loadThumbs(onChange = () => {}) {
  try {
    const cache = await store();
    const saved = await cache?.match(key(THUMBS));
    if (saved) { useStills(await saved.clone().json()); onChange(); }

    if (!navigator.onLine) return;
    const names = await inBucket();
    const tag = names?.get(THUMBS);
    if (!tag || tag === saved?.headers.get('X-ETag')) return;

    const { data, error } = await supabase.storage.from(BUCKET).download(THUMBS);
    if (error || !data) return;
    const text = await data.text();
    useStills(JSON.parse(text));
    onChange();
    await cache?.put(key(THUMBS), new Response(text, {
      headers: { 'Content-Type': 'application/json', 'X-ETag': tag },
    }));
  } catch {
    // Pictures are decoration: the muscle figure stands in until next time.
  }
}
