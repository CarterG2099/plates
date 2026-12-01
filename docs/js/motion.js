/**
 * motion.js — the moving demonstration of an exercise, and the still from it
 * that every exercise list uses as its picture.
 *
 * Both are cut from Hevy's own exercise animations, so they live in a
 * members-only bucket and never in this public repo:
 *
 *   <slug>.mp4    one loop of the animation, cropped to the figure, 540px
 *   <slug>.gv.mp4 Gym visual's animation, for the few exercises Hevy has no
 *                 clip for: the same style, but 180px, as Gym visual's terms
 *                 allow, and shown with the credit they require. No still in
 *                 the lists, so the credit never has to squeeze in there.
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
export const GYM_VISUAL = '© Gym visual — gymvisual.com';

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

// slug → Promise<{ url, credit } | null>. Misses are remembered too: an
// exercise without a clip should cost nothing after the first look.
const clips = new Map();

const credited = (path, url) => ({ url, credit: path.endsWith('.gv.mp4') ? GYM_VISUAL : null });

/** The clip for an exercise — a playable URL and the credit it needs — or null. */
export function motionUrl(name) {
  const slug = artSlug(name);
  if (!slug) return Promise.resolve(null);
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return Promise.resolve(null);

  if (!clips.has(slug)) {
    // Hevy's first; Gym visual's only where Hevy has none.
    const paths = [`${slug}.mp4`, `${slug}.gv.mp4`];
    let settled = true;
    const pending = (async () => {
      const cache = await store();
      for (const path of paths) {
        const saved = await cache?.match(key(path));
        if (saved) return credited(path, URL.createObjectURL(await saved.blob()));
      }

      if (!navigator.onLine) { settled = false; return null; }
      const names = await inBucket();
      if (!names) { settled = false; return null; }
      const path = paths.find((p) => names.has(p));
      if (!path) return null;

      const { data, error } = await supabase.storage.from(BUCKET).download(path);
      if (error || !data) { settled = false; return null; }
      await cache?.put(key(path), new Response(data, { headers: { 'Content-Type': 'video/mp4' } }));
      return credited(path, URL.createObjectURL(data));
    })()
      .catch(() => { settled = false; return null; })
      .then((clip) => {
        // Only a definite answer stays cached; offline or a failed request is
        // asked again next time.
        if (clip === null && !settled) clips.delete(slug);
        return clip;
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
