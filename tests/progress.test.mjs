import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.mjs';

installBrowser();

const progress = await import('../docs/js/progress.js');
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');

const EMAIL = 'carter@example.com';

// ---- the PIN -----------------------------------------------------------------

test('hashPin is deterministic and hex-shaped', async () => {
  const a = await progress.hashPin(EMAIL, '1234');
  const b = await progress.hashPin(EMAIL, '1234');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('hashPin salts with the email, so a shared PIN stores different hashes', async () => {
  const mine = await progress.hashPin('carter@example.com', '1234');
  const hers = await progress.hashPin('aana@example.com', '1234');
  assert.notEqual(mine, hers);
});

test('hashPin treats the email case-insensitively, like auth does', async () => {
  assert.equal(
    await progress.hashPin('Carter@Example.com', '1234'),
    await progress.hashPin('carter@example.com', '1234'),
  );
});

// ---- the PIN pad's state machine ------------------------------------------------

// The regression: setting a first-ever PIN has no stored hash yet, and the
// shipped version re-checked "no hash → go confirm" before "am I confirming",
// so the second entry bounced back to confirm forever.
test('setting a first PIN: enter, confirm, save — not confirm forever', async () => {
  const one = await progress.pinStep({ pin: '1234', stage: 'enter', storedHash: null, first: '', email: EMAIL });
  assert.equal(one.stage, 'confirm');
  assert.equal(one.first, '1234');

  const two = await progress.pinStep({ pin: '1234', stage: 'confirm', storedHash: null, first: '1234', email: EMAIL });
  assert.equal(two.save, '1234', 'the confirmed PIN comes back to be persisted');
  assert.notEqual(two.stage, 'confirm');
});

test('a mismatched confirmation starts the set flow over with an error', async () => {
  const step = await progress.pinStep({ pin: '9999', stage: 'confirm', storedHash: null, first: '1234', email: EMAIL });
  assert.equal(step.stage, 'set');
  assert.ok(step.error);
  assert.equal(step.save, undefined);
});

test('the right PIN unlocks, the wrong one only errors', async () => {
  const hash = await progress.hashPin(EMAIL, '1234');

  const right = await progress.pinStep({ pin: '1234', stage: 'enter', storedHash: hash, email: EMAIL });
  assert.equal(right.unlocked, true);

  const wrong = await progress.pinStep({ pin: '4321', stage: 'enter', storedHash: hash, email: EMAIL });
  assert.equal(wrong.unlocked, undefined);
  assert.equal(wrong.error, 'Wrong PIN.');
});

test('a non-4-digit entry never advances the flow', async () => {
  const step = await progress.pinStep({ pin: '12', stage: 'enter', storedHash: null, first: '', email: EMAIL });
  assert.equal(step.stage, 'enter');
  assert.ok(step.error);
});

// The regression: opening the camera hides the page, hiding relocks, and the
// relock tears down the unlocked template — if the file inputs live inside it,
// they are destroyed while waiting and "Use photo" has no listener left. They
// must sit before (outside) both lock-gated templates.
test('the photo file inputs live outside the lock-gated markup', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync('docs/index.html', 'utf8');

  const camera = html.indexOf('id="pp-camera"');
  const library = html.indexOf('id="pp-library"');
  const lockGate = html.indexOf('x-if="photosLocked"');

  assert.ok(camera !== -1 && library !== -1, 'both inputs exist');
  assert.ok(camera < lockGate && library < lockGate,
    'inputs must come before the lock-gated templates so a relock cannot destroy them');
  assert.match(html.slice(camera - 200, camera + 200), /capture="environment"/,
    'the camera input hands off to the real camera app for full quality');
});

// The hash comes down through my_photo_pin_hash() rather than the members list,
// which every member can read — see membership.test.mjs for it arriving.
test('the members list does not ask for anyone\'s PIN hash', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync('docs/js/supabase.js', 'utf8');
  const select = source.match(/db\('members'\)\.select\('([^']+)'\)/)?.[1] ?? '';
  assert.ok(select && !select.includes('photo_pin_hash'),
    `members select must not carry photo_pin_hash, got: ${select}`);
});

// ---- the rows ------------------------------------------------------------------

test('photosFor sorts newest day first and drops tombstones', () => {
  const rows = [
    { id: 'a', taken_on: '2026-08-01', updated_at: '1', pose: 'front' },
    { id: 'b', taken_on: '2026-09-01', updated_at: '1', pose: 'front' },
    { id: 'c', taken_on: '2026-08-15', updated_at: '1', pose: 'side', deleted_at: 'x' },
    { id: 'd', taken_on: '2026-08-20', updated_at: '1', pose: 'side' },
  ];
  assert.deepEqual(progress.photosFor(rows).map((p) => p.id), ['b', 'd', 'a']);
  assert.deepEqual(progress.photosFor(rows, 'front').map((p) => p.id), ['b', 'a']);
});

test('savePhoto uploads first, then writes the row pointing at the object', async () => {
  const blob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });
  const row = await progress.savePhoto({
    blob, takenOn: '2026-09-02', pose: 'front', note: 'week 1', ownerEmail: EMAIL,
  });

  const uploads = supabase.storage._uploads;
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].bucket, 'plates-progress');
  assert.equal(row.object_path, uploads[0].path, 'the row must point at the uploaded object');

  const stored = await local.get('progress_photos', row.id);
  assert.equal(stored.taken_on, '2026-09-02');
  assert.equal(stored.owner_email, EMAIL);

  // The blob is cached immediately, so the grid never re-downloads what it
  // just uploaded — and the photo renders offline from the moment it exists.
  const cached = await local.getBlob(row.object_path);
  assert.equal(await cached.text(), 'jpeg-bytes');
});

test('removePhoto tombstones the row and drops the cached blob', async () => {
  const blob = new Blob(['bytes'], { type: 'image/jpeg' });
  const row = await progress.savePhoto({
    blob, takenOn: '2026-09-01', pose: 'side', note: '', ownerEmail: EMAIL,
  });

  await progress.removePhoto(row);

  const stored = await local.get('progress_photos', row.id);
  assert.ok(stored.deleted_at, 'soft delete, so it propagates to the other device');
  assert.equal(await local.getBlob(row.object_path), null);
  assert.ok(supabase.storage._removed.includes(row.object_path));
});

// ---- the weight under each pane ------------------------------------------------

const weigh = (measured_at, weight_lb, owner_email = EMAIL) =>
  ({ measured_at, weight_lb, owner_email });

test('nearestWeight picks the closest weigh-in inside the window', () => {
  const log = [
    weigh('2026-08-25T08:00:00Z', 190),
    weigh('2026-09-01T08:00:00Z', 186),
    weigh('2026-09-05T08:00:00Z', 184),
  ];
  assert.equal(progress.nearestWeight(log, EMAIL, '2026-09-02'), 186);
});

test('nearestWeight returns null rather than a stale number', () => {
  const log = [weigh('2026-08-01T08:00:00Z', 190)];
  assert.equal(progress.nearestWeight(log, EMAIL, '2026-09-02'), null);
});

test('nearestWeight only reads the photo owner\'s weigh-ins', () => {
  const log = [
    weigh('2026-09-02T08:00:00Z', 130, 'aana@example.com'),
    weigh('2026-08-30T08:00:00Z', 186, EMAIL),
  ];
  assert.equal(progress.nearestWeight(log, EMAIL, '2026-09-02'), 186);
});

// ---- the photo behind a weight reading ------------------------------------------

test('photoNear picks the closest photo inside three days', () => {
  const photos = [
    { taken_on: '2026-09-01', owner_email: EMAIL },
    { taken_on: '2026-09-06', owner_email: EMAIL },
    { taken_on: '2026-09-09', owner_email: EMAIL },
  ];
  const hit = progress.photoNear(photos, EMAIL, '2026-09-07T08:00:00Z');
  assert.equal(hit.taken_on, '2026-09-06');
});

test('photoNear returns null rather than a photo of a different body or month', () => {
  const photos = [
    { taken_on: '2026-08-01', owner_email: EMAIL },                       // too far
    { taken_on: '2026-09-07', owner_email: 'aana@example.com' },          // not this series
    { taken_on: '2026-09-07', owner_email: EMAIL, deleted_at: 'x' },      // deleted
  ];
  assert.equal(progress.photoNear(photos, EMAIL, '2026-09-07T08:00:00Z'), null);
});

// ---- editing a saved photo ----------------------------------------------------
//
// Two photos taken the same day both landed as "front"; the only fix was to
// delete one and upload it again. The date, pose and note are now editable from
// the viewer. The object in the bucket is never touched by an edit.

test('updatePhoto changes the date, pose and note and nothing else', async () => {
  const row = await progress.savePhoto({
    blob: new Blob(['x']), takenOn: '2026-11-12', pose: 'front', note: '', ownerEmail: EMAIL,
  });

  // A clock tick apart, or the two stamps land in the same millisecond.
  await new Promise((r) => setTimeout(r, 2));
  const saved = await progress.updatePhoto(row, { pose: 'side', note: '  week 6  ' });

  assert.equal(saved.id, row.id);
  assert.equal(saved.pose, 'side');
  assert.equal(saved.note, 'week 6', 'trimmed, like the save sheet');
  assert.equal(saved.taken_on, '2026-11-12', 'untouched fields stay');
  assert.equal(saved.object_path, row.object_path);
  assert.equal(saved.owner_email, EMAIL);
  assert.ok(saved.updated_at > row.updated_at, 'or the sync cursor would skip it');

  const stored = await local.get('progress_photos', row.id);
  assert.equal(stored.pose, 'side');
});

test('updatePhoto clears a blank note and keeps a blank date from erasing the real one', async () => {
  const row = await progress.savePhoto({
    blob: new Blob(['x']), takenOn: '2026-11-12', pose: 'front', note: 'old', ownerEmail: EMAIL,
  });

  const saved = await progress.updatePhoto(row, { note: '   ', taken_on: '' });
  assert.equal(saved.note, null);
  assert.equal(saved.taken_on, '2026-11-12');
});

test('either of you can change a photo of you both; only its owner can change any other', () => {
  const HER = 'her@example.com';
  const together = { owner_email: EMAIL, together: true };
  const solo = { owner_email: EMAIL, together: false };
  assert.equal(progress.canEdit(together, HER), true, 'hers to edit too');
  assert.equal(progress.canEdit(together, EMAIL), true);
  assert.equal(progress.canEdit(solo, HER), false, 'his alone');
  assert.equal(progress.canEdit(solo, 'CARTER@example.com'), true, 'case does not matter');
});

test('the viewer offers editing by who is signed in, not whose stats are open', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync('docs/index.html', 'utf8');
  const viewer = html.slice(html.indexOf('class="photo-full"'), html.indexOf('<!-- Compare two'));
  assert.match(viewer, /<template x-if="canEditPhoto\(viewingPhoto\)">[\s\S]*Delete photo/);
  assert.match(viewer, /x-show="viewingPhoto\.note && !canEditPhoto\(viewingPhoto\)"/, 'the note shows read-only otherwise');
  assert.doesNotMatch(viewer, /owner_email [!=]== email/, 'email is whose stats are open: the other person\'s in partner view');
  const app = fs.readFileSync('docs/js/app.js', 'utf8');
  assert.match(app, /canEditPhoto\(p\) \{\s*return progress\.canEdit\(p, this\.me\);/);
});

test('the database lets either of you change a photo of you both, and only that', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync('supabase/schema.sql', 'utf8');
  const block = sql.slice(sql.indexOf('-- ---- photos of you both are both people\'s'));
  const either = /plates\.is_owner\(owner_email\) or \(together and plates\.can_read\(owner_email\)\)/;
  const update = block.match(/alter policy progress_photos_update[^;]+;/)?.[0] ?? '';
  assert.equal((update.match(new RegExp(either.source, 'g')) ?? []).length, 2, 'using and with check');
  const insert = block.match(/alter policy progress_photos_write[^;]+;/)?.[0] ?? '';
  assert.match(insert, /plates\.is_member\(\) and \(/, 'still members only');
  assert.match(insert, either, 'sync upserts, which the insert policy checks too');
  const bucket = block.match(/alter policy plates_progress_delete[^;]+;/)?.[0] ?? '';
  assert.match(bucket, /plates\.is_owner\(pp\.owner_email\) or \(pp\.together and plates\.can_read\(pp\.owner_email\)\)/);
});
