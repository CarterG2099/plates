/**
 * The looping exercise clips.
 *
 * Hevy's and Gym visual's artwork, so they come from a members-only bucket and
 * never from the public repo. Everything that is not a clip — no file, no
 * network, reduced motion — has to come back as null so the sheet keeps its
 * drawing.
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

/** Stub the bucket: `clips` maps object path → bytes; anything else is missing. */
function stubBucket(clips, { listFails = false } = {}) {
  const calls = [];
  const real = supabase.storage.from;
  supabase.storage.from = (bucket) => ({
    list: async (prefix, opts) => {
      calls.push({ bucket, list: prefix, opts });
      return listFails
        ? { data: null, error: { message: 'Failed to fetch' } }
        : { data: Object.keys(clips).map((name) => ({ name })), error: null };
    },
    download: async (path) => {
      calls.push({ bucket, path });
      return path in clips
        ? { data: new Blob([clips[path]], { type: 'video/mp4' }), error: null }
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
  const bucket = stubBucket({ 'sumo-deadlift.gv.mp4': 'gv bytes' });
  try {
    const clip = await motion.motionUrl('Sumo Deadlift');
    assert.match(clip.url, /^blob:/);
    assert.equal(clip.credit, '© Gym visual · gymvisual.com');
    assert.deepEqual(bucket.downloads(), ['sumo-deadlift.gv.mp4']);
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

test('the bucket is listed once a session, and an exercise without a clip downloads nothing', async () => {
  const motion = await fresh();
  const bucket = stubBucket({ 'shrug.mp4': 'x' });
  try {
    assert.equal(await motion.motionUrl('Zercher Squat'), null);
    assert.equal(await motion.motionUrl('Zercher Squat'), null);
    assert.equal(await motion.motionUrl('Bird Dog'), null);
    assert.ok(await motion.motionUrl('Shrug'));
    assert.equal(bucket.lists(), 1);
    assert.deepEqual(bucket.downloads(), ['shrug.mp4']);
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
    assert.equal(first, second);
    assert.deepEqual(bucket.downloads(), ['face-pull.mp4']);
  } finally {
    bucket.restore();
  }
});

test('a listing that fails is asked again, not taken to mean there are no clips', async () => {
  const motion = await fresh();
  const failing = stubBucket({ 'lunge-dumbbell.gv.mp4': 'x' }, { listFails: true });
  try {
    assert.equal(await motion.motionUrl('Lunge (Dumbbell)'), null);
  } finally {
    failing.restore();
  }
  const working = stubBucket({ 'lunge-dumbbell.gv.mp4': 'x' });
  try {
    assert.match((await motion.motionUrl('Lunge (Dumbbell)')).url, /^blob:/, 'next opening finds it');
  } finally {
    working.restore();
  }
});

test('offline asks nothing and keeps the drawing, and does not remember a miss', async () => {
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

test('reduced motion keeps the still drawing and asks nothing', async () => {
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

test('a storage failure is null, not a thrown error in the sheet', async () => {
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
  supabase.storage.from = () => ({ list: async () => { throw new Error('boom'); } });
  try {
    assert.equal(await motion.motionUrl('Burpee'), null);
  } finally {
    supabase.storage.from = real;
  }
});

test('the sheet shows the clip in the drawing\'s place, muted and looping, with its credit', async () => {
  const html = await source('../docs/index.html');
  assert.match(html, /class="figure-pair" x-show="!detailMotion"/);
  // Mounted only while there is a clip: a merely hidden player kept decoding the
  // previous exercise's loop.
  assert.match(html, /<template x-if="detailMotion">\s*<figure class="motion-wrap">\s*<video class="motion"/);
  const video = html.match(/<video class="motion"[^>]*>/s)?.[0] ?? '';
  // Null-safe throughout: closing the sheet runs these once more after the
  // clip is cleared, before the x-if removes them, and each threw.
  for (const attr of [':src="detailMotion?.url"', 'autoplay', 'muted', 'loop', 'playsinline']) {
    assert.ok(video.includes(attr), `video is missing ${attr}`);
  }
  // Gym visual's clips are square, and their terms require the credit.
  assert.ok(video.includes(':class="{ square: detailMotion?.credit }"'));
  assert.match(html, /<figcaption class="motion-credit" x-show="detailMotion\?\.credit" x-text="detailMotion\?\.credit">/);
  const block = html.slice(html.indexOf('<template x-if="detailMotion">'), html.indexOf('</figure>'));
  assert.doesNotMatch(block, /detailMotion\.\w/);
  const css = await source('../docs/css/components.css');
  assert.match(css, /\.motion\.square \{ aspect-ratio: 1; \}/);
});

test('opening a sheet asks for its clip and drops a late answer for a closed one', async () => {
  const app = await source('../docs/js/app.js');
  assert.match(app, /motion\.motionUrl\(detail\.exercise\.name \|\| name\)/);
  // Not `this.detail === detail`: Alpine returns a reactive proxy, so identity
  // never holds and every clip was silently dropped. Caught in the browser.
  assert.match(app, /if \(this\.detail\?\.exerciseId === exerciseId\) this\.detailMotion = clip;/);
  assert.doesNotMatch(app, /this\.detail === detail/);
});

test('the module is precached, like every other script the shell imports', async () => {
  assert.match(await source('../docs/sw.js'), /'\/js\/motion\.js',/);
});

test('the bucket is members-read and admin-write, never public', async () => {
  const sql = await source('../supabase/schema.sql');
  const block = sql.slice(sql.indexOf("values ('plates-exercise-motion'"));
  assert.match(block, /^values \('plates-exercise-motion', 'plates-exercise-motion', false,/);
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
