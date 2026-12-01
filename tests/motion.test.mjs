/**
 * The looping exercise clips, and the stills the exercise lists show.
 *
 * Hevy's artwork, and for a few exercises Gym visual's, so they come from a
 * members-only bucket and never from the public repo. Everything that is not a clip — no file, no network, reduced
 * motion — has to come back as null so the sheet keeps its figure. A clip
 * played once and the stills are kept on the phone for the gym's bad signal.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();
const { supabase } = await import('../docs/js/supabase.js');

// A fresh copy of the module per test: what the bucket holds is remembered for
// the session, and each test is its own session.
let copies = 0;
const fresh = () => import(`../docs/js/motion.js?session=${++copies}`);

const source = (path) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** Cache Storage, in memory. `install()` returns the caches by name. */
function fakeCaches() {
  const byName = new Map();
  const caches = {
    async open(name) {
      if (!byName.has(name)) {
        const entries = new Map();
        byName.set(name, {
          entries,
          async match(key) { return entries.get(String(key))?.clone(); },
          async put(key, response) { entries.set(String(key), response.clone()); },
        });
      }
      return byName.get(name);
    },
  };
  globalThis.caches = caches;
  return { byName, restore: () => { delete globalThis.caches; } };
}

/** Stub the bucket: `files` maps object path → bytes; `tags` their eTags. */
function stubBucket(files, { listFails = false, tags = {} } = {}) {
  const calls = [];
  const real = supabase.storage.from;
  supabase.storage.from = (bucket) => ({
    list: async (prefix, opts) => {
      calls.push({ bucket, list: prefix, opts });
      return listFails
        ? { data: null, error: { message: 'Failed to fetch' } }
        : { data: Object.keys(files).map((name) => ({ name, metadata: { eTag: tags[name] ?? `"${name}"` } })), error: null };
    },
    download: async (path) => {
      calls.push({ bucket, path });
      return path in files
        ? { data: new Blob([files[path]]), error: null }
        : { data: null, error: { message: 'Object not found' } };
    },
  });
  return {
    calls,
    downloads: () => calls.filter((c) => c.path).map((c) => c.path),
    lists: () => calls.filter((c) => 'list' in c).length,
    restore: () => { supabase.storage.from = real; },
  };
}

// ---- clips -------------------------------------------------------------------

test('a Hevy clip comes back as a playable URL with no credit, from the private bucket, named by slug', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'seated-incline-curl-dumbbell.mp4': 'mp4 bytes' });
  try {
    const clip = await motion.motionUrl('Seated Incline Curl (Dumbbell)');
    assert.match(clip.url, /^blob:/);
    assert.equal(clip.credit, null);
    assert.ok(bucket.calls.every((c) => c.bucket === 'plates-exercise-motion'));
    assert.deepEqual(bucket.downloads(), ['seated-incline-curl-dumbbell.mp4']);
  } finally {
    bucket.restore();
  }
});

test('where Hevy has no clip, Gym visual\'s plays, carrying its credit', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'pin-press.gv.mp4': 'gv' });
  try {
    const clip = await motion.motionUrl('Pin Press');
    assert.match(clip.url, /^blob:/);
    assert.equal(clip.credit, '© Gym visual — gymvisual.com');
    assert.deepEqual(bucket.downloads(), ['pin-press.gv.mp4']);
  } finally {
    bucket.restore();
  }
});

test('when both exist, Hevy\'s is the one shown', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'face-pull.mp4': 'hevy', 'face-pull.gv.mp4': 'gv' });
  try {
    const clip = await motion.motionUrl('Face Pull');
    assert.equal(clip.credit, null);
    assert.deepEqual(bucket.downloads(), ['face-pull.mp4']);
  } finally {
    bucket.restore();
  }
});

test('a saved Gym visual clip keeps its credit offline', async () => {
  const caches = fakeCaches();
  const bucket = stubBucket({ 'pin-press.gv.mp4': 'gv' });
  try {
    await (await fresh()).motionUrl('Pin Press');
    navigator.onLine = false;
    const clip = await (await fresh()).motionUrl('Pin Press');
    assert.match(clip.url, /^blob:/);
    assert.equal(clip.credit, '© Gym visual — gymvisual.com');
  } finally {
    navigator.onLine = true;
    bucket.restore();
    caches.restore();
  }
});

test('the bucket is listed once a session, and an exercise without a clip downloads nothing', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'face-pull.mp4': 'x' });
  try {
    assert.equal(await motion.motionUrl('Zercher Squat'), null);
    assert.equal(await motion.motionUrl('Zercher Squat'), null);
    assert.equal(await motion.motionUrl('Burpee'), null);
    assert.equal(bucket.lists(), 1);
    assert.deepEqual(bucket.downloads(), []);
  } finally {
    bucket.restore();
  }
});

test('a clip is downloaded once however often the sheet opens', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'face-pull.mp4': 'x' });
  try {
    const first = await motion.motionUrl('Face Pull');
    const second = await motion.motionUrl('Face Pull');
    assert.equal(first.url, second.url);
    assert.deepEqual(bucket.downloads(), ['face-pull.mp4']);
  } finally {
    bucket.restore();
  }
});

test('a clip played once plays again offline, in a later session', async () => {
  const caches = fakeCaches();
  const bucket = stubBucket({ 'lat-pulldown.mp4': 'clip bytes' });
  try {
    assert.match((await (await fresh()).motionUrl('Lat Pulldown')).url, /^blob:/);
    const saved = caches.byName.get('plates-motion').entries.get('/motion/lat-pulldown.mp4');
    assert.equal(await saved.clone().text(), 'clip bytes');
    assert.equal(saved.headers.get('Content-Type'), 'video/mp4');

    navigator.onLine = false;
    const later = await fresh();
    const clip = await later.motionUrl('Lat Pulldown');
    assert.match(clip.url, /^blob:/);
    assert.equal(bucket.lists(), 1, 'the second session asked the bucket nothing');
    assert.deepEqual(bucket.downloads(), ['lat-pulldown.mp4']);
  } finally {
    navigator.onLine = true;
    bucket.restore();
    caches.restore();
  }
});

test('a listing that fails is asked again, not taken to mean there are no clips', async () => {
  const motion = await fresh();
  let bucket = stubBucket({}, { listFails: true });
  try {
    assert.equal(await motion.motionUrl('Shrug'), null);
  } finally {
    bucket.restore();
  }
  bucket = stubBucket({ 'shrug.mp4': 'x' });
  try {
    assert.match((await motion.motionUrl('Shrug')).url, /^blob:/);
  } finally {
    bucket.restore();
  }
});

test('offline with nothing saved asks nothing, and does not remember a miss', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'shrug.mp4': 'x' });
  navigator.onLine = false;
  try {
    assert.equal(await motion.motionUrl('Shrug'), null);
    assert.equal(bucket.calls.length, 0);
  } finally {
    navigator.onLine = true;
  }
  try {
    assert.match((await motion.motionUrl('Shrug')).url, /^blob:/, 'back online, the clip loads');
  } finally {
    bucket.restore();
  }
});

test('reduced motion keeps the figure and asks nothing', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'lat-pulldown.mp4': 'x' });
  globalThis.matchMedia = (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' });
  try {
    assert.equal(await motion.motionUrl('Lat Pulldown'), null);
    assert.equal(bucket.calls.length, 0);
  } finally {
    delete globalThis.matchMedia;
    bucket.restore();
  }
});

test('a storage failure is null, not a thrown error in the sheet, and is asked again', async () => {
  const motion = await fresh();
  const real = supabase.storage.from;
  supabase.storage.from = () => ({
    list: async () => ({ data: [{ name: 'hip-thrust.mp4' }], error: null }),
    download: async () => { throw new Error('boom'); },
  });
  try {
    assert.equal(await motion.motionUrl('Hip Thrust'), null);
  } finally {
    supabase.storage.from = real;
  }
  const bucket = stubBucket({ 'hip-thrust.mp4': 'x' });
  try {
    assert.match((await motion.motionUrl('Hip Thrust')).url, /^blob:/);
  } finally {
    bucket.restore();
  }
});

// ---- stills ------------------------------------------------------------------

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
const bundle = (...slugs) => JSON.stringify(Object.fromEntries(slugs.map((s) => [s, JPEG])));

test('the stills arrive in one download and each exercise gets its own', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'thumbs.json': bundle('bench-press-barbell', 'face-pull') });
  let changes = 0;
  try {
    assert.equal(motion.thumbUrl('Bench Press (Barbell)'), null, 'nothing before they load');
    await motion.loadThumbs(() => { changes++; });
    const bench = motion.thumbUrl('Bench Press (Barbell)');
    assert.match(bench, /^blob:/);
    assert.notEqual(bench, motion.thumbUrl('Face Pull'));
    assert.equal(motion.thumbUrl('Zercher Squat'), null);
    assert.equal(changes, 1, 'the lists are told to redraw');
    assert.deepEqual(bucket.downloads(), ['thumbs.json']);
  } finally {
    bucket.restore();
  }
});

test('the stills are kept, and fetched again only when the bucket\'s copy changes', async () => {
  const caches = fakeCaches();
  let bucket = stubBucket({ 'thumbs.json': bundle('face-pull') }, { tags: { 'thumbs.json': '"v1"' } });
  try {
    await (await fresh()).loadThumbs();
    assert.deepEqual(bucket.downloads(), ['thumbs.json']);
  } finally {
    bucket.restore();
  }

  bucket = stubBucket({ 'thumbs.json': bundle('face-pull') }, { tags: { 'thumbs.json': '"v1"' } });
  try {
    const motion = await fresh();
    let changes = 0;
    await motion.loadThumbs(() => { changes++; });
    assert.deepEqual(bucket.downloads(), [], 'unchanged: the saved copy is used');
    assert.match(motion.thumbUrl('Face Pull'), /^blob:/);
    assert.equal(changes, 1);
  } finally {
    bucket.restore();
  }

  bucket = stubBucket({ 'thumbs.json': bundle('face-pull', 'shrug') }, { tags: { 'thumbs.json': '"v2"' } });
  try {
    const motion = await fresh();
    let changes = 0;
    await motion.loadThumbs(() => { changes++; });
    assert.deepEqual(bucket.downloads(), ['thumbs.json']);
    assert.match(motion.thumbUrl('Shrug'), /^blob:/, 'the new still is there');
    assert.equal(changes, 2, 'saved copy first, then the fresh one');
  } finally {
    bucket.restore();
    caches.restore();
  }
});

test('offline, the saved stills still show', async () => {
  const caches = fakeCaches();
  const bucket = stubBucket({ 'thumbs.json': bundle('shrug') });
  try {
    await (await fresh()).loadThumbs();
    navigator.onLine = false;
    const motion = await fresh();
    await motion.loadThumbs();
    assert.match(motion.thumbUrl('Shrug'), /^blob:/);
    assert.equal(bucket.lists(), 1, 'offline asked nothing');
  } finally {
    navigator.onLine = true;
    bucket.restore();
    caches.restore();
  }
});

test('a broken stills file leaves the figures, not an error', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'thumbs.json': '{not json' });
  try {
    await motion.loadThumbs();
    assert.equal(motion.thumbUrl('Shrug'), null);
  } finally {
    bucket.restore();
  }
});

// ---- wiring ------------------------------------------------------------------

test('the sheet shows the clip in the figures\' place, muted and looping, fitted whole, with any credit', async () => {
  const html = await source('../docs/index.html');
  assert.match(html, /class="figure-pair" x-show="!detailMotion"/);
  // Mounted only while there is a clip: a merely hidden player kept decoding the
  // previous exercise's loop.
  assert.match(html, /<template x-if="detailMotion">\s*<figure class="motion-wrap">\s*<video class="motion"/);
  const video = html.match(/<video class="motion"[^>]*>/s)?.[0] ?? '';
  // Null-safe: closing the sheet runs these once more after the clip is cleared.
  for (const attr of [':src="detailMotion?.url"', 'autoplay', 'muted', 'loop', 'playsinline']) {
    assert.ok(video.includes(attr), `video is missing ${attr}`);
  }
  assert.match(html, /<figcaption class="motion-credit" x-show="detailMotion\?\.credit" x-text="detailMotion\?\.credit">/);
  const block = html.slice(html.indexOf('<template x-if="detailMotion">'), html.indexOf('</figure>', html.indexOf('<template x-if="detailMotion">')));
  assert.doesNotMatch(block, /detailMotion\.\w/);
  // Each clip is cropped to its own figure: cover would cut the wide ones.
  const css = await source('../docs/css/components.css');
  const rule = css.match(/\n\.motion \{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /aspect-ratio: 1;/);
  assert.match(rule, /object-fit: contain;/);
});

test('opening a sheet asks for its clip and drops a late answer for a closed one', async () => {
  const app = await source('../docs/js/app.js');
  assert.match(app, /motion\.motionUrl\(detail\.exercise\.name \|\| name\)/);
  // Not `this.detail === detail`: Alpine returns a reactive proxy, so identity
  // never holds and every clip was silently dropped. Caught in the browser.
  assert.match(app, /if \(this\.detail\?\.exerciseId === exerciseId\) this\.detailMotion = clip;/);
  assert.doesNotMatch(app, /this\.detail === detail/);
});

test('the stills load on both ways in, and the lists redraw when they land', async () => {
  const app = await source('../docs/js/app.js');
  assert.equal(app.match(/Alpine\.store\('data'\)\.refreshThumbs\(\);/g)?.length, 2,
    'the cached-membership start and a fresh sign-in');
  assert.match(app, /refreshThumbs\(\) \{\s*return motion\.loadThumbs\(\(\) => \{ this\.thumbsVersion\+\+; \}\);/);
  assert.match(app, /muscleMap\(exerciseId, name\) \{\s*Alpine\.store\('data'\)\.thumbsVersion;/);
  assert.match(app, /exerciseArt\(exercise, name, motion\.thumbUrl\(exercise\?\.name \|\| name\)\)/);
});

test('the module is precached, and a new app version keeps the saved clips', async () => {
  const sw = await source('../docs/sw.js');
  assert.match(sw, /'\/js\/motion\.js',/);
  const motion = await fresh();
  assert.match(sw, new RegExp(`const KEEP = new Set\\(\\['${motion.STORE}'\\]\\);`));
  assert.match(sw, /names\.filter\(\(n\) => n !== CACHE_VERSION && !KEEP\.has\(n\)\)/);
});

test('the bucket is members-read and admin-write, never public, and takes the stills file', async () => {
  const sql = await source('../supabase/schema.sql');
  const block = sql.slice(sql.indexOf("values ('plates-exercise-motion'"));
  assert.match(block, /^values \('plates-exercise-motion', 'plates-exercise-motion', false, \d+, array\['video\/mp4', 'application\/json'\]\)/);
  assert.match(block, /plates_motion_read[\s\S]*?plates\.is_member\(\)/);
  for (const op of ['insert', 'update', 'delete']) {
    assert.match(block, new RegExp(`plates_motion_${op}[\\s\\S]*?plates\\.is_admin\\(\\)`), `${op} must be admin-only`);
  }
});

test('no clip is ever committed to the public repo', async () => {
  const { execFileSync } = await import('node:child_process');
  const tracked = execFileSync('git', ['ls-files'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' });
  assert.doesNotMatch(tracked, /\.(mp4|gif|webm)$/m);
});
