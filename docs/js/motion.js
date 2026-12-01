/**
 * motion.js — the moving demonstration of an exercise, when there is one.
 *
 * Two sources, both kept out of this public repo in a members-only bucket:
 *
 *   <slug>.mp4      a loop cut from Hevy's own animation (540px, real motion)
 *   <slug>.gv.mp4   Gym visual's demonstration, which fills in where Hevy has
 *                   none: square, the two ends of the rep dissolving into each
 *                   other, and shown with the credit Gym visual asks for
 *
 * Named like the drawings — `artSlug(name)` — so adding one is an upload and
 * nothing else. No clip, no connection, or reduced motion all come back as
 * null, and the sheet keeps the drawing it already shows.
 */

import { supabase } from './supabase.js';
import { artSlug } from './muscle-map.js';

export const BUCKET = 'plates-exercise-motion';
export const GYM_VISUAL = '© Gym visual · gymvisual.com';

// What the bucket holds, asked once a session. With two possible names per
// exercise, asking for each by download would cost two failed requests for
// every exercise that has neither; one listing answers all of them. 176 clips
// today, so the 1000 limit is far off.
let listing = null;

function inBucket() {
  if (!listing) {
    listing = Promise.resolve(supabase.storage.from(BUCKET).list('', { limit: 1000 }))
      .then(({ data, error }) => (error || !data ? null : new Set(data.map((o) => o.name))))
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
const cache = new Map();

/** The clip for an exercise — a playable URL and the credit it needs — or null. */
export function motionUrl(name) {
  const slug = artSlug(name);
  if (!slug) return Promise.resolve(null);
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return Promise.resolve(null);
  if (!navigator.onLine) return Promise.resolve(null);

  if (!cache.has(slug)) {
    let settled = true;
    const pending = inBucket()
      .then((names) => {
        if (!names) { settled = false; return null; }
        const path = [`${slug}.mp4`, `${slug}.gv.mp4`].find((p) => names.has(p));
        if (!path) return null;
        return Promise.resolve(supabase.storage.from(BUCKET).download(path))
          .then(({ data, error }) => (error || !data ? null : {
            url: URL.createObjectURL(data),
            credit: path.endsWith('.gv.mp4') ? GYM_VISUAL : null,
          }));
      })
      .catch(() => null)
      .then((clip) => {
        // A failure that might be the network rather than a missing clip is
        // not worth remembering; only a definite answer stays cached.
        if (clip === null && (!settled || !navigator.onLine)) cache.delete(slug);
        return clip;
      });
    cache.set(slug, pending);
  }
  return cache.get(slug);
}
