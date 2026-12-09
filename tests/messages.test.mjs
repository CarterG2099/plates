/**
 * The private conversation behind the progress-photo PIN.
 *
 * Writes go through the real local.js and the real Stats screen in app.js;
 * only the network is a stand-in (the stub client's bucket, and a Realtime
 * channel that hands its handler to the test).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const messages = await import('../docs/js/messages.js');
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');
const { fakeKeyServer, readyChat } = await import('./helpers/e2ee.mjs');
const keyServer = fakeKeyServer(supabase);

const ME = 'cgividen20@gmail.com';
const AANA = 'aanabraithwaite@gmail.com';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

globalThis.createImageBitmap = async () => ({ width: 3000, height: 4000, close() {} });
document.createElement = () => ({
  width: 0, height: 0,
  getContext: () => ({ drawImage() {} }),
  toBlob: (done) => done(new Blob(['jpeg'], { type: 'image/jpeg' })),
});
URL.createObjectURL = () => 'blob:test';
URL.revokeObjectURL = () => {};

/** Offline for the duration, so the outbox is still holding what was written. */
async function offline(fn) {
  navigator.onLine = false;
  try { return await fn(); } finally { navigator.onLine = true; }
}

/**
 * Realtime channels whose handlers the test can call, and which record removal.
 * `handler` is the messages table's; `handlers` has every table and broadcast
 * by name, and `sent` what this side broadcast.
 */
function fakeChannel() {
  const channel = { handler: null, handlers: {}, sent: [], removed: false, opened: [] };
  supabase.channel = (topic, options) => (channel.opened.push({ topic, options }), {
    on(_kind, filter, fn) {
      const name = filter?.table ?? filter?.event;
      channel.handlers[name] = fn;
      if (name === 'messages') channel.handler = fn;
      return this;
    },
    subscribe() { return this; },
    send(message) { channel.sent.push(message); return Promise.resolve('ok'); },
  });
  supabase.removeChannel = () => { channel.removed = true; };
  return channel;
}

function statsPage() {
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('auth').members = [{ email: ME, sharing: true }, { email: AANA, sharing: true, display_name: 'Aana' }];
  const page = Alpine.reactive(components.statsPage());
  page.$refs = {};
  page.$nextTick = async () => {};
  return page;
}

const msg = (id, sent_at, owner_email = AANA, extra = {}) =>
  ({ id, owner_email, recipient_email: owner_email === ME ? AANA : ME, body: id, sent_at, updated_at: sent_at, ...extra });

// ---- reading the thread ---------------------------------------------------------

test('the thread reads oldest first and leaves out unsent messages', () => {
  const rows = [
    msg('b', '2026-11-20T10:05:00.000Z'),
    msg('a', '2026-11-20T10:00:00.000Z', ME),
    msg('x', '2026-11-20T10:02:00.000Z', ME, { deleted_at: '2026-11-20T10:03:00.000Z' }),
  ];
  assert.deepEqual(messages.thread(rows).map((m) => m.id), ['a', 'b']);
});

// The server stamps `+00:00` with microseconds, this phone writes `Z` with
// milliseconds. As strings, .500Z sorts after .500900+00:00 ('Z' > '9'), so a
// reply in the same millisecond would jump above the message it answers.
test('the thread orders server and phone stamps by time, not by text', () => {
  const rows = [
    msg('later', '2026-11-20T10:00:00.500900+00:00'),
    msg('earlier', '2026-11-20T10:00:00.500Z', ME),
  ];
  assert.deepEqual(messages.thread(rows).map((m) => m.id), ['earlier', 'later']);
});

test('unread counts only their messages, after the last look', () => {
  const rows = [
    msg('old', '2026-11-20T09:00:00.000Z'),
    msg('new', '2026-11-20T11:00:00.000Z'),
    msg('mine', '2026-11-20T12:00:00.000Z', ME),
    msg('gone', '2026-11-20T12:30:00.000Z', AANA, { deleted_at: '2026-11-20T12:31:00.000Z' }),
  ];
  assert.equal(messages.unreadCount(rows, ME, null), 2);
  assert.equal(messages.unreadCount(rows, ME, '2026-11-20T10:00:00.000Z'), 1);
  assert.equal(messages.unreadCount(rows, ME.toUpperCase(), '2026-11-20T10:00:00.000Z'), 1,
    'my own message never counts, whatever the case of the email');
});

test('marking read moves forward and never back', async () => {
  const first = await messages.markRead([msg('a', '2026-11-20T10:00:00.000Z')]);
  assert.equal(first, '2026-11-20T10:00:00.000Z');
  const again = await messages.markRead([msg('b', '2026-11-19T10:00:00.000Z')]);
  assert.equal(again, '2026-11-20T10:00:00.000Z');
});

// ---- sending --------------------------------------------------------------------

test('a text message is written locally and queued, with no network needed', async () => {
  await offline(async () => {
    const row = await messages.sendText({ text: '  hi you  ', ownerEmail: ME, recipientEmail: AANA });
    assert.match(row.id, /^[0-9a-f-]{36}$/, 'the id is made on the phone');

    const stored = await local.get('messages', row.id);
    assert.equal(stored.body, 'hi you');
    assert.equal(stored.owner_email, ME);
    assert.equal(stored.recipient_email, AANA);
    assert.ok(stored.sent_at);

    const queued = (await local.outbox()).filter((e) => e.table === 'messages' && e.row.id === row.id);
    assert.equal(queued.length, 1, 'it waits in the outbox until there is signal');
  });
});

test('an empty message or one with no recipient is refused', async () => {
  await assert.rejects(messages.sendText({ text: '   ', ownerEmail: ME, recipientEmail: AANA }), /Nothing to send/);
  await assert.rejects(messages.sendText({ text: 'hi', ownerEmail: ME, recipientEmail: undefined }), /No one/);
});

test('a photo is uploaded to the messages bucket before the row points at it', async () => {
  const before = supabase.storage._uploads.length;
  const blob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });
  const row = await messages.savePhotoMessage({ blob, text: 'look', ownerEmail: ME, recipientEmail: AANA });

  const upload = supabase.storage._uploads[before];
  assert.equal(upload.bucket, 'plates-messages', 'never the progress bucket');
  assert.equal(row.photo_path, upload.path);
  assert.equal(row.body, 'look');
  assert.equal(await (await local.getBlob(row.photo_path)).text(), 'jpeg-bytes', 'cached, so it shows offline');
});

test('a photo with no caption stores no text', async () => {
  const row = await messages.savePhotoMessage({ blob: new Blob(['x']), text: '  ', ownerEmail: ME, recipientEmail: AANA });
  assert.equal(row.body, null);
});

test('sending a photo offline says so and uploads nothing', async () => {
  const before = supabase.storage._uploads.length;
  await offline(() => assert.rejects(
    messages.sendPhoto({ file: new Blob(['x']), text: '', ownerEmail: ME, recipientEmail: AANA }),
    /needs a connection/));
  assert.equal(supabase.storage._uploads.length, before);
});

// ---- unsending ------------------------------------------------------------------

test('unsend tombstones the row, clears the text, and removes the photo', async () => {
  const row = await messages.savePhotoMessage({ blob: new Blob(['x']), text: 'secret', ownerEmail: ME, recipientEmail: AANA });

  await offline(async () => {
    await messages.unsend(row);

    const stored = await local.get('messages', row.id);
    assert.ok(stored.deleted_at, 'soft, so it reaches the other phone');
    assert.equal(stored.body, null, 'the text does not stay on the server');

    const queued = (await local.outbox()).filter((e) => e.table === 'messages' && e.row.id === row.id).at(-1);
    assert.ok(queued.row.deleted_at);
    assert.equal(queued.row.body, null, 'the queued copy is the cleared one');
  });

  assert.equal(await local.getBlob(row.photo_path), null);
  assert.ok(supabase.storage._removed.includes(row.photo_path));
});

test('a photo the other person unsent is dropped from this phone', async () => {
  const theirs = msg('their-photo', '2026-11-20T10:00:00.000Z', AANA,
    { photo_path: 'their.jpg', deleted_at: '2026-11-20T10:01:00.000Z' });
  await local.putLocal('messages', theirs);
  await local.putBlob('their.jpg', new Blob(['x']));
  await local.putBlob('kept.jpg', new Blob(['y']));
  await local.putLocal('messages', msg('kept', '2026-11-20T10:00:00.000Z', AANA, { photo_path: 'kept.jpg' }));

  await messages.purgeUnsent();
  assert.equal(await local.getBlob('their.jpg'), null);
  assert.ok(await local.getBlob('kept.jpg'), 'a live message keeps its photo');
});

// ---- live delivery --------------------------------------------------------------

test('a live row lands locally, and an older copy never overwrites a newer one', async () => {
  const channel = fakeChannel();
  const seen = [];
  const stop = messages.listen((row) => seen.push(row.id));

  const fresh = msg('live-1', '2026-11-20T10:00:00.000Z', AANA, { updated_at: '2026-11-20T10:05:00.000Z' });
  await channel.handler({ new: fresh });
  assert.equal((await local.get('messages', 'live-1')).body, 'live-1');
  assert.deepEqual(seen, ['live-1']);

  await channel.handler({ new: { ...fresh, body: 'stale', updated_at: '2026-11-20T10:01:00.000Z' } });
  assert.equal((await local.get('messages', 'live-1')).body, 'live-1');
  assert.deepEqual(seen, ['live-1'], 'nothing to redraw for a stale copy');

  stop();
  assert.equal(channel.removed, true);
});

// ---- who gets a conversation ------------------------------------------------------

const ANDRA = 'andragividen@gmail.com';
const TEST = 'carterhustle20@gmail.com';

// As loadMembership leaves it: sharing is true only for members whose grant
// reaches this account. Andra and the test account share with no one.
const household = (viewer) => [ME, AANA, ANDRA, TEST].map((email) => ({
  email,
  sharing: (viewer === ME && email === AANA) || (viewer === AANA && email === ME),
}));

test('Carter and Aana each get the other, and only the other', () => {
  assert.equal(messages.partnerFor(household(ME), ME)?.email, AANA);
  assert.equal(messages.partnerFor(household(AANA), AANA)?.email, ME);
});

test('Andra and the test account get no one to message', () => {
  assert.equal(messages.partnerFor(household(ANDRA), ANDRA), undefined);
  assert.equal(messages.partnerFor(household(TEST), TEST), undefined);
});

// partnerOf() reads an unknown `sharing` as "any other member". A failed
// grants query, or a membership cached before the flag, must not turn that
// into a conversation.
test('a membership without confirmed sharing gives no one to message', () => {
  const unknown = [ME, AANA, ANDRA].map((email) => ({ email }));
  assert.equal(messages.partnerFor(unknown, ANDRA), undefined);
  assert.equal(messages.partnerFor(unknown, ME), undefined);
});

test('for Andra there is no Messages button and the conversation will not open', () => {
  fakeChannel();
  Alpine.store('auth').session = { user: { email: ANDRA } };
  Alpine.store('auth').members = household(ANDRA);
  const page = Alpine.reactive(components.statsPage());
  page.$refs = {};
  page.photosLocked = false;

  assert.equal(page.chatPartner, undefined, 'the button is shown on chatPartner');
  page.openChat();
  assert.equal(page.chatOpen, false);
});

test('the Messages button is shown only when there is someone to message', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<button class="btn" x-show="chatPartner" @click="openChat\(\)"/);
});

// ---- the screen -----------------------------------------------------------------

test('the conversation will not open while the photos are locked', () => {
  fakeChannel();
  const page = statsPage();
  page.openChat();
  assert.equal(page.chatOpen, false);
});

test('locking closes the conversation and stops listening', () => {
  const channel = fakeChannel();
  const page = statsPage();
  page.photosLocked = false;
  page.openChat();
  page.chatText = 'half typed';
  assert.equal(page.chatOpen, true);

  page.relockPhotos();
  assert.equal(page.chatOpen, false);
  assert.equal(page.chatText, '', 'a half-typed message does not survive the lock');
  assert.equal(channel.removed, true);
});

test('Send writes to the other person, locked, even offline, and clears the box', async () => {
  fakeChannel();
  const page = statsPage();
  page.photosLocked = false;
  page.openChat();
  await readyChat(page, keyServer, AANA);
  page.chatText = 'see you at 6';

  const before = new Set((await local.all('messages')).map((m) => m.id));
  await offline(() => page.sendChat());
  assert.equal(page.chatText, '');
  const sent = (await local.all('messages')).find((m) => !before.has(m.id));
  assert.equal(sent.owner_email, ME);
  assert.equal(sent.recipient_email, AANA);
  assert.ok(sent.enc, 'sealed');
  assert.doesNotMatch(sent.body, /see you/, 'nothing readable is stored or queued');
  assert.doesNotMatch(JSON.stringify(await local.outbox()), /see you at 6/);
  await page.chatUnlockPending();
  assert.equal(page.chatBody(sent), 'see you at 6');
  page.closeChat();
});

test('until encryption is ready, nothing can be sent', async () => {
  fakeChannel();
  const page = statsPage();
  page.photosLocked = false;
  page.openChat();
  page.chatCrypto = 'waiting';
  page.chatText = 'should not go';
  const before = (await local.all('messages')).length;
  await page.sendChat();
  assert.equal((await local.all('messages')).length, before);
  assert.match(Alpine.store('ui').toast, /isn’t set up/);
  page.closeChat();
});

// ---- wiring ---------------------------------------------------------------------

test('messages are stored locally, synced, and the module is precached', async () => {
  assert.ok(local.TABLES.includes('messages'));
  assert.match(await read('../docs/js/sync.js'), /'messages',/);
  assert.match(await read('../docs/sw.js'), /'\/js\/messages\.js',/);
});

test('the photo picker sits outside the lock, the conversation inside it', async () => {
  const html = await read('../docs/index.html');
  const input = html.indexOf('id="pm-photo"');
  const lockGate = html.indexOf('x-if="photosLocked"');
  assert.ok(input !== -1 && input < lockGate, 'a relock must not destroy the input mid-pick');
  assert.match(html, /<template x-if="chatOpen && !photosLocked">/);
  assert.match(html, /<template x-if="chatViewing && chatOpen && !photosLocked">/);
});

test('only the sender and the recipient can read a message', async () => {
  const sql = await read('../supabase/schema.sql');
  const start = sql.indexOf('-- ---- private messages');
  // Up to the recipe nutrition section, which writes public.recipes on purpose.
  const stop = sql.indexOf("-- ---- a recipe's nutrition from its ingredients");
  const block = sql.slice(start, stop);
  assert.ok(start !== -1);

  assert.match(block, /create policy messages_read on plates\.messages\s+for select using \(plates\.is_member\(\) and \(plates\.is_owner\(owner_email\) or plates\.is_owner\(recipient_email\)\)\)/);
  // can_read() follows share_grants; reading a message must not.
  assert.doesNotMatch(block.match(/create policy messages_read[^;]+;/)[0], /can_read/);
  assert.doesNotMatch(block, /using \(true\)|allowed_emails|public\./);
  assert.match(block, /bucket_id = 'plates-messages'\s+and exists \([\s\S]+?m\.deleted_at is null/,
    'an unsent photo is unreadable even if its object is still there');
  assert.match(block, /alter publication supabase_realtime add table plates\.messages/);
  assert.match(block, /after insert on plates\.messages/, 'a retried upsert lands as an update and must not push twice');
});

test('the push says there is a message and nothing about it', async () => {
  const fn = await read('../supabase/functions/notify-message/index.ts');
  const payload = fn.match(/const payload = JSON\.stringify\((\{[^}]+\})\)/)[1];
  assert.doesNotMatch(payload, /body:\s*message|photo|owner_email|display_name/);
  assert.match(fn, /x-cron-secret/);
});

// ---- the thread's layout ------------------------------------------------------------

const NOON = new Date(2026, 10, 24, 12, 0);              // local time, so day labels are stable
const local_ = (h, m, dayOffset = 0) => new Date(2026, 10, 24 + dayOffset, h, m).toISOString();
const row = (id, sent_at, owner_email = AANA) => ({ id, owner_email, sent_at, body: id, updated_at: sent_at });

test('a new day gets a marker: Today, Yesterday, or the date', () => {
  const items = messages.layout([
    row('a', local_(9, 0, -3)), row('b', local_(9, 0, -1)), row('c', local_(9, 0)),
  ], NOON);
  const markers = items.filter((i) => i.kind === 'marker').map((i) => i.label);
  assert.equal(markers.length, 3);
  assert.notEqual(markers[0], 'Yesterday');
  assert.deepEqual(markers.slice(1), ['Yesterday', 'Today']);
});

test('a quiet hour on the same day gets the time as its marker', () => {
  const items = messages.layout([row('a', local_(8, 0)), row('b', local_(8, 59)), row('c', local_(10, 0))], NOON);
  const labels = items.map((i) => (i.kind === 'marker' ? `[${i.label}]` : i.m.id));
  assert.deepEqual(labels.slice(0, 3), ['[Today]', 'a', 'b'], 'under an hour: no marker');
  assert.equal(labels[3], `[${messages.clockLabel(local_(10, 0))}]`);
  assert.equal(labels[4], 'c');
});

test('one person\'s messages within five minutes run together; the other person or a gap breaks the run', () => {
  const items = messages.layout([
    row('a1', local_(9, 0)), row('a2', local_(9, 4)), row('a3', local_(9, 8)),   // each within 5 min of the last
    row('m1', local_(9, 9), ME),                                                  // the other person
    row('a4', local_(9, 10)), row('a5', local_(9, 16)),                           // 6 minutes apart
  ], NOON).filter((i) => i.kind === 'msg');
  assert.deepEqual(items.map((i) => [i.m.id, i.place]), [
    ['a1', 'first'], ['a2', 'middle'], ['a3', 'last'],
    ['m1', 'single'],
    ['a4', 'single'], ['a5', 'single'],
  ]);
});

test('a marker always ends a run, even between one person\'s messages', () => {
  const items = messages.layout([row('a', local_(23, 58, -1)), row('b', local_(0, 1))], NOON)
    .filter((i) => i.kind === 'msg');
  assert.deepEqual(items.map((i) => i.place), ['single', 'single'], 'midnight splits them');
});

test('unsent messages leave no gap in a run', () => {
  const items = messages.layout([
    row('a', local_(9, 0)), { ...row('x', local_(9, 1)), deleted_at: local_(9, 2) }, row('b', local_(9, 2)),
  ], NOON).filter((i) => i.kind === 'msg');
  assert.deepEqual(items.map((i) => [i.m.id, i.place]), [['a', 'first'], ['b', 'last']]);
});

// ---- reactions ------------------------------------------------------------------------

const reaction = (id, message_id, owner_email, emoji, updated_at, extra = {}) =>
  ({ id, message_id, owner_email, emoji, updated_at, ...extra });

test('each person shows their newest live reaction, and only on its own message', () => {
  const rows = [
    reaction('r1', 'msg-1', ME, '🔥', '2026-11-24T10:00:00Z'),
    reaction('r2', 'msg-1', ME, '😍', '2026-11-24T10:05:00Z'),            // a second phone, newer
    reaction('r3', 'msg-1', AANA, '😈', '2026-11-24T10:01:00Z'),
    reaction('r4', 'msg-1', AANA, '❤️', '2026-11-24T10:09:00Z', { deleted_at: '2026-11-24T10:09:00Z' }),
    reaction('r5', 'msg-2', ME, '👍', '2026-11-24T10:00:00Z'),
  ];
  const shown = messages.reactionsFor(rows, 'msg-1');
  assert.deepEqual(shown.map((r) => [r.owner_email, r.emoji]), [[AANA, '😈'], [ME, '😍']]);
});

test('reacting writes my own row locally and queues it, with no network needed', async () => {
  const before = (await local.outbox()).length;
  const r = await offline(() => messages.react({ reactions: [], messageId: 'react-1', emoji: '🔥', ownerEmail: ME }));
  assert.equal(r.owner_email, ME);
  assert.equal(r.message_id, 'react-1');
  assert.equal(r.emoji, '🔥');
  assert.ok((await local.outbox()).length > before);
});

test('a different emoji changes my reaction; the same one takes it back', async () => {
  const first = await offline(() => messages.react({ reactions: [], messageId: 'react-2', emoji: '🔥', ownerEmail: ME }));
  const changed = await offline(() => messages.react({ reactions: [first], messageId: 'react-2', emoji: '😈', ownerEmail: ME }));
  assert.equal(changed.id, first.id, 'the same row, changed');
  assert.equal(changed.emoji, '😈');
  const gone = await offline(() => messages.react({ reactions: [changed], messageId: 'react-2', emoji: '😈', ownerEmail: ME }));
  assert.ok(gone.deleted_at, 'taken back');
  assert.deepEqual(messages.reactionsFor(await local.allRaw('message_reactions'), 'react-2'), []);
});

test('taking a reaction back also clears an older duplicate from another phone, and never touches theirs', async () => {
  const old = reaction('dup-old', 'react-3', ME, '🔥', '2026-11-24T09:00:00Z');
  const newer = reaction('dup-new', 'react-3', ME, '😍', '2026-11-24T09:05:00Z');
  const theirs = reaction('dup-theirs', 'react-3', AANA, '😍', '2026-11-24T09:06:00Z');
  await offline(() => messages.react({ reactions: [old, newer, theirs], messageId: 'react-3', emoji: '😍', ownerEmail: ME }));
  assert.ok((await local.get('message_reactions', 'dup-old')).deleted_at);
  assert.ok((await local.get('message_reactions', 'dup-new')).deleted_at);
  assert.equal(await local.get('message_reactions', 'dup-theirs'), undefined, 'their row was never written');
});

test('a reaction arrives live like a message does', async () => {
  const channel = fakeChannel();
  const seen = [];
  const stop = messages.listen((r) => seen.push(r.id));
  await channel.handlers.message_reactions({ new: reaction('live-r', 'm', AANA, '🥵', '2026-11-24T11:00:00Z') });
  assert.equal((await local.get('message_reactions', 'live-r')).emoji, '🥵');
  assert.deepEqual(seen, ['live-r']);
  stop();
});

test('reactions are stored locally, synced, and in a new local database version', async () => {
  assert.ok(local.TABLES.includes('message_reactions'));
  assert.match(await read('../docs/js/sync.js'), /'message_reactions',/);
  // 9 added reactions; later tables only raise it.
  assert.ok(Number((await read('../docs/js/local.js')).match(/const DB_VERSION = (\d+);/)[1]) >= 9);
});

test('only the two people in a message see or add reactions to it, and only as themselves', async () => {
  const sql = await read('../supabase/schema.sql');
  const start = sql.indexOf('-- ---- message reactions');
  const next = sql.indexOf('\n-- ---- ', start + 10);
  const block = sql.slice(start, next > 0 ? next : undefined);
  assert.match(block, /create policy message_reactions_read on plates\.message_reactions\s+for select using \(\s*plates\.is_member\(\)\s+and exists \(select 1 from plates\.messages m where m\.id = message_id\)/,
    'the exists() runs under messages_read: sender or recipient only');
  assert.match(block, /for insert with check \(\s*plates\.is_member\(\) and plates\.is_owner\(owner_email\)/);
  assert.match(block, /for update using \(plates\.is_owner\(owner_email\)\)\s+with check \(plates\.is_owner\(owner_email\)\)/);
  assert.doesNotMatch(block, /can_read|using \(true\)|allowed_emails|public\./);
  const code = block.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.doesNotMatch(code, /unique/i, 'two phones reacting offline must not jam the outbox');
});

// ---- typing -----------------------------------------------------------------------------

test('a typing signal carries a short tag, never an email', async () => {
  const mine = await messages.typingTag(ME);
  assert.match(mine, /^[0-9a-f]{12}$/);
  assert.equal(mine, await messages.typingTag(ME.toUpperCase()), 'case does not matter');
  assert.notEqual(mine, await messages.typingTag(AANA));
});

test('their typing shows, goes after five quiet seconds, and mine or anyone else\'s is ignored', async (t) => {
  const channel = fakeChannel();
  const states = [];
  const typing = messages.typingChannel({ myEmail: ME, partnerEmail: AANA, onChange: (on) => states.push(on) });
  const [meTag, andraTag, aanaTag] = await Promise.all([ME, ANDRA, AANA].map(messages.typingTag));
  await new Promise((r) => setTimeout(r, 0));         // the channel hashes its tags asynchronously
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const fire = channel.handlers.typing;
  fire({ payload: { from: meTag, on: true } });
  fire({ payload: { from: andraTag, on: true } });
  assert.deepEqual(states, [], 'not from them');

  fire({ payload: { from: aanaTag, on: true } });
  assert.deepEqual(states, [true]);
  t.mock.timers.tick(messages.TYPING_MS - 1);
  assert.deepEqual(states, [true]);
  t.mock.timers.tick(1);
  assert.deepEqual(states, [true, false], 'gone quiet');

  fire({ payload: { from: aanaTag, on: true } });
  fire({ payload: { from: aanaTag, on: false } });
  assert.deepEqual(states, [true, false, true, false], 'they sent or cleared the box');
  typing.close();
});

test('my typing is signalled at most every few seconds, stopped once, and nothing names me', async (t) => {
  const channel = fakeChannel();
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const typing = messages.typingChannel({ myEmail: ME, partnerEmail: AANA, onChange() {} });
  // Signals wait on hashing the tags, which can take more than one tick under
  // a full test run: wait for what was sent, then give a straggler a chance.
  const sentUntil = async (n) => {
    for (let i = 0; i < 200 && channel.sent.length < n; i++) await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  typing.typing();
  typing.typing();
  await sentUntil(1);
  assert.equal(channel.sent.length, 1, 'throttled');
  t.mock.timers.tick(3000);
  typing.typing();
  typing.stopped();
  typing.stopped();
  await sentUntil(3);
  assert.deepEqual(channel.sent.map((s) => s.payload.on), [true, true, false]);
  assert.ok(channel.sent.every((s) => s.type === 'broadcast' && s.event === 'typing'));
  assert.doesNotMatch(JSON.stringify(channel.sent), /@/, 'no email on the wire');
  typing.close();
  assert.equal(channel.removed, true);
});

// ---- the screen: gestures -----------------------------------------------------------------

function openChatPage() {
  const channel = fakeChannel();
  const page = statsPage();
  page.photosLocked = false;
  page.openChat();
  return { page, channel };
}

const text = { id: 'g-text', owner_email: AANA, body: 'hey you', sent_at: '2026-11-24T10:00:00Z' };
const photo = { id: 'g-photo', owner_email: AANA, photo_path: 'x.jpg', body: null, sent_at: '2026-11-24T10:00:00Z' };
const at0 = { clientX: 100, clientY: 100 };

test('a tap on a message shows its time; another tap hides it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(text, at0, 'text');
  page.chatPressEnd(text);
  assert.equal(page.chatTimeFor, null, 'waits to see if it is a double-tap');
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatTimeFor, text.id);

  page.chatPressStart(text, at0, 'text');
  page.chatPressEnd(text);
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatTimeFor, null);
  page.closeChat();
});

test('a double-tap hearts the message and does not show the time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(text, at0, 'text'); page.chatPressEnd(text);
  t.mock.timers.tick(100);
  page.chatPressStart(text, at0, 'text'); page.chatPressEnd(text);
  t.mock.timers.tick(1000);
  t.mock.timers.reset();
  await new Promise((r) => setImmediate(r));

  assert.equal(page.chatTimeFor, null);
  const mine = messages.reactionsFor(await local.allRaw('message_reactions'), text.id);
  assert.deepEqual(mine.map((r) => [r.owner_email, r.emoji]), [[ME, '❤️']]);
  page.closeChat();
});

test('holding a photo uncovers it only while held, and does not open it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(photo, at0, 'photo');
  t.mock.timers.tick(page.revealMs - 1);
  assert.equal(page.chatRevealed, null, 'not on first touch, so a scroll never flashes it');
  assert.ok(page.revealMs >= 100);
  t.mock.timers.tick(1);
  assert.equal(page.chatRevealed, photo.id);
  page.chatPressEnd(photo);
  assert.equal(page.chatRevealed, null, 'covered again on letting go');
  t.mock.timers.tick(1000);
  assert.equal(page.chatViewing, null);
  page.closeChat();
});

test('a tap on a photo opens it full screen, still covered', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(photo, at0, 'photo'); page.chatPressEnd(photo);
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatViewing?.id, photo.id);
  assert.equal(page.chatRevealed, null);
  page.closeChat();
});

// The full-screen photo, driven the way a phone drives it: pointer events on a
// 400 x 600 frame at the top left of the screen.
const frame = { getBoundingClientRect: () => ({ width: 400, height: 600, left: 0, top: 0 }) };
const finger = (id, x, y) => ({ pointerId: id, clientX: x, clientY: y, currentTarget: frame });

function openViewer(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatViewing = photo;
  page.viewerReset();
  const tap = (x = 200, y = 300) => { page.viewerDown(finger(1, x, y)); page.viewerUp(finger(1, x, y)); };
  return { page, tap };
}

test('full screen, a tap uncovers the photo and it stays; another tap covers it', (t) => {
  const { page, tap } = openViewer(t);
  assert.equal(page.chatRevealed, null);
  tap();
  assert.equal(page.chatRevealed, 'viewer', 'uncovered at once, nothing to hold');
  t.mock.timers.tick(5000);
  assert.equal(page.chatRevealed, 'viewer', 'and still uncovered with no finger on it');
  tap();
  assert.equal(page.chatRevealed, 'viewer', 'covering waits a beat for a double tap');
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatRevealed, null);
  page.closeChat();
});

test('full screen, a double tap zooms in to where it was tapped, and back out', (t) => {
  const { page, tap } = openViewer(t);
  tap(100, 150); tap(100, 150);
  const z = page.viewerZoom;
  assert.equal(z.scale, page.viewerDoubleTapZoom);
  assert.ok(z.x > 0 && z.y > 0, 'a tap up and left of the middle moves the picture down and right');
  assert.equal(page.chatRevealed, 'viewer');
  assert.match(page.viewerStyle, /translate\(.+px, .+px\) scale\(2\.5\)/);
  t.mock.timers.tick(page.doubleTapMs);
  tap(); tap();
  assert.deepEqual(page.viewerZoom, { scale: 1, x: 0, y: 0 });
  assert.equal(page.viewerStyle, '');
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatRevealed, 'viewer', 'zooming back out does not cover it');
  page.closeChat();
});

test('full screen, a pinch zooms, within limits, and is never taken as a tap', (t) => {
  const { page, tap } = openViewer(t);
  tap();
  t.mock.timers.tick(page.doubleTapMs);
  page.viewerDown(finger(1, 150, 300)); page.viewerDown(finger(2, 250, 300));
  page.viewerMove(finger(1, 100, 300)); page.viewerMove(finger(2, 300, 300));
  assert.equal(page.viewerZoom.scale, 2, 'fingers twice as far apart, twice the size');
  page.viewerMove(finger(1, -1000, 300)); page.viewerMove(finger(2, 1400, 300));
  assert.equal(page.viewerZoom.scale, page.viewerMaxZoom);
  page.viewerMove(finger(1, 199, 300)); page.viewerMove(finger(2, 201, 300));
  assert.equal(page.viewerZoom.scale, 1, 'never smaller than the screen');
  page.viewerMove(finger(1, 100, 300)); page.viewerMove(finger(2, 300, 300));
  page.viewerUp(finger(2, 300, 300));
  const x = page.viewerZoom.x;
  page.viewerMove(finger(1, 80, 300));
  assert.equal(page.viewerZoom.x, x - 20, 'the finger left on the glass carries on moving it');
  page.viewerUp(finger(1, 80, 300));
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatRevealed, 'viewer', 'lifting the fingers is not a tap');
  assert.equal(page.viewerZoom.scale, 2);
  page.closeChat();
});

test('full screen, one finger moves a zoomed photo about, but not off its edges', (t) => {
  const { page, tap } = openViewer(t);
  tap(); tap();
  t.mock.timers.tick(page.doubleTapMs);
  const before = { ...page.viewerZoom };
  page.viewerDown(finger(1, 200, 300)); page.viewerMove(finger(1, 180, 290));
  assert.equal(page.viewerZoom.x, before.x - 20);
  assert.equal(page.viewerZoom.y, before.y - 10);
  page.viewerMove(finger(1, 5000, 5000));
  assert.equal(page.viewerZoom.x, (page.viewerZoom.scale - 1) * 400 / 2, 'the left edge stops at the frame');
  assert.equal(page.viewerZoom.y, (page.viewerZoom.scale - 1) * 600 / 2);
  page.viewerMove(finger(1, 200, 5000));
  page.viewerUp(finger(1, 200, 5000));
  t.mock.timers.tick(page.doubleTapMs);
  assert.ok(page.chatViewing, 'a downward move while zoomed is a pan, not a close');
  assert.equal(page.chatRevealed, 'viewer', 'nor a tap');
  page.closeChat();
});

test('full screen, a swipe down closes it; a short or sideways one does not', (t) => {
  const { page } = openViewer(t);
  const swipe = (dx, dy) => { page.viewerDown(finger(1, 200, 300)); page.viewerMove(finger(1, 200 + dx, 300 + dy)); page.viewerUp(finger(1, 200 + dx, 300 + dy)); };
  swipe(0, page.viewerSwipePx - 1);
  swipe(page.viewerSwipePx * 2, page.viewerSwipePx);
  swipe(0, -page.viewerSwipePx * 2);
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatViewing?.id, photo.id);
  assert.equal(page.chatRevealed, null, 'and none of them was a tap');
  swipe(0, page.viewerSwipePx);
  assert.equal(page.chatViewing, null);
  page.closeChat();
});

test('full screen, a cancelled touch does nothing, and leaving Plates covers it and zooms out', (t) => {
  const { page, tap } = openViewer(t);
  tap();
  page.viewerReset();
  assert.equal(page.chatRevealed, null, 'opening again starts covered');
  page.viewerDown(finger(1, 200, 300)); page.viewerUp(finger(1, 200, 300), true);
  t.mock.timers.tick(page.doubleTapMs);
  assert.equal(page.chatRevealed, null);
  tap(); tap();
  assert.equal(page.chatRevealed, 'viewer');
  const listeners = {};
  const { addEventListener: add, removeEventListener: remove } = document;
  document.addEventListener = (type, fn) => { listeners[type] = fn; };
  document.removeEventListener = () => {};
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  try {
    page.init();
    listeners.visibilitychange();
  } finally {
    delete document.visibilityState;
    document.addEventListener = add;
    document.removeEventListener = remove;
  }
  assert.equal(page.chatRevealed, null);
  assert.deepEqual(page.viewerZoom, { scale: 1, x: 0, y: 0 });
  page.closeChat();
});

test('the viewer wires its gestures, opens covered, and keeps the phone\'s own off the photo', async () => {
  const html = await read('../docs/index.html');
  const css = await read('../docs/css/components.css');
  const viewer = html.slice(html.indexOf('<div class="chat-viewer" '), html.indexOf('<p class="chat-viewer-text"'));
  assert.match(viewer, /x-init="viewerReset\(\)"/, 'reopening never starts uncovered or zoomed');
  assert.match(viewer, /@dragstart\.prevent/, 'a long press must not pick the picture up and drag it');
  const photoTag = viewer.slice(viewer.indexOf('<div class="chat-viewer-photo"'));
  const open = photoTag.slice(0, photoTag.indexOf('>'));
  for (const wire of [/@pointerdown="viewerDown\(\$event\)"/, /@pointermove="viewerMove\(\$event\)"/,
    /@pointerup="viewerUp\(\$event\)"/, /@pointercancel="viewerUp\(\$event, true\)"/, /@touchstart\.prevent/]) {
    assert.match(open, wire);
  }
  assert.doesNotMatch(open, /pointerleave/, 'a pinch strays past the edge; that must not end it');
  assert.equal((viewer.match(/:style="chatRevealed === 'viewer' \? viewerStyle : ''"/g) ?? []).length, 2, 'photo and clip both zoom');
  assert.match(html, /<video :src="chatPhotoUrl\(chatViewing\) \|\| null"[^>]*draggable="false"/);
  assert.match(css, /\.chat-viewer-photo \{ touch-action: none; \}/, 'or the phone takes slides and pinches for itself');
  const viewerCss = css.slice(css.indexOf('\n.chat-viewer {'), css.indexOf('\n.chat-viewer-head'));
  for (const rule of [/overflow: hidden;/, /overscroll-behavior: contain;/, /touch-action: none;/]) {
    assert.match(viewerCss, rule, 'the viewer never scrolls, nor what is behind it');
  }
});

test('moving the finger is a scroll: it covers the photo and cancels the tap', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(photo, at0, 'photo');
  t.mock.timers.tick(page.revealMs);
  page.chatPressMove({ clientX: 100, clientY: 140 });
  assert.equal(page.chatRevealed, null);
  page.chatPressEnd(photo);
  t.mock.timers.tick(1000);
  assert.equal(page.chatViewing, null);
  page.closeChat();
});

test('holding a text bubble opens the reactions menu; choosing one closes it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(text, at0, 'text');
  t.mock.timers.tick(page.holdMs);
  assert.equal(page.chatMenu?.id, text.id);
  page.chatPressEnd(text);
  t.mock.timers.tick(1000);
  assert.equal(page.chatTimeFor, null, 'a hold is not a tap');
  t.mock.timers.reset();
  await page.chatReact(text, '🥵');
  assert.equal(page.chatMenu, null);
  page.closeChat();
});

test('typing in the box tells them; sending, clearing or closing stops it', async () => {
  const { page, channel } = openChatPage();
  const aanaTag = await messages.typingTag(AANA);
  await new Promise((r) => setTimeout(r, 0));
  page.chatText = 'on my';
  page.chatInput({ target: null });
  page.chatText = '';
  page.chatInput({ target: null });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(channel.sent.map((s) => s.payload.on), [true, false]);

  channel.handlers.typing({ payload: { from: aanaTag, on: true } });
  assert.equal(page.chatTheyType, true);
  page.closeChat();
  assert.equal(page.chatTheyType, false);
  assert.equal(channel.removed, true);
});

test('locking mid-hold covers the photo and drops the menu', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page } = openChatPage();
  page.chatPressStart(photo, at0, 'photo');
  t.mock.timers.tick(page.revealMs);
  page.chatMenu = text;
  page.relockPhotos();
  assert.equal(page.chatRevealed, null);
  assert.equal(page.chatMenu, null);
});

// ---- the screen: markup and styles ----------------------------------------------------------

test('every photo surface is blurred unless held, in the thread, the box, and full screen', async () => {
  const css = await read('../docs/css/components.css');
  const covered = css.match(/\.chat-photo img, \.chat-viewer-photo img, \.chat-pending img,\s*\.chat-photo video, \.chat-viewer-photo video, \.chat-pending video \{[^}]+\}/)?.[0] ?? '';
  assert.match(covered, /filter: blur\(\d+px\)/, 'photos and clips alike');
  assert.match(css, /\.chat-photo\.is-revealed img, \.chat-viewer-photo\.is-revealed img, \.chat-pending\.is-revealed img,\s*\.chat-photo\.is-revealed video, \.chat-viewer-photo\.is-revealed video, \.chat-pending\.is-revealed video \{\s*filter: none;/);

  const html = await read('../docs/index.html');
  assert.match(html, /class="chat-photo" :class="chatRevealed === item\.m\.id && 'is-revealed'"/);
  assert.match(html, /class="chat-pending" :class="chatRevealed === 'pending' && 'is-revealed'"/);
  assert.match(html, /class="chat-viewer-photo" :class="chatRevealed === 'viewer' && 'is-revealed'"/);
});

test('the conversation has its own dark colours and Send is an icon', async () => {
  const css = await read('../docs/css/components.css');
  assert.match(css, /\.chat, \.chat-scrim, \.chat-viewer \{\s*--chat-ground: #0c0a0f;/);
  assert.match(css, /color-scheme: dark;/);
  const html = await read('../docs/index.html');
  assert.match(html, /<button class="chat-icon chat-send" type="submit" aria-label="Send"/);
  assert.match(html, /<textarea class="chat-box" x-ref="chatBox"/);
});

test('the thread draws markers and runs from layout, and reactions under each bubble', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<template x-for="item in chatItems" :key="item\.key">/);
  assert.match(html, /<div class="chat-marker" x-text="item\.label"><\/div>/);
  assert.match(html, /`is-\$\{item\.place\}`/);
  assert.match(html, /<template x-for="r in chatReactions\(item\.m\)" :key="r\.id">/);
  assert.match(html, /<template x-for="e in chatReactionBar" :key="e">/);
});

// ---- a photo that won't load -----------------------------------------------------------
//
// It used to vanish: the error was dropped and the empty box had no height.

/** The bucket's download, answering from `answer` and counting calls. */
function fakeDownload(answer) {
  const calls = [];
  const real = supabase.storage.from;
  supabase.storage.from = function (bucket) {
    return { ...real.call(this, bucket), download: async (path) => { calls.push(path); return answer(path); } };
  };
  return { calls, restore() { supabase.storage.from = real; } };
}

const settle = () => new Promise((r) => setImmediate(r));

test('a photo that won\'t load says why, and is not retried on every redraw', async () => {
  const dl = fakeDownload(() => ({ data: null, error: { message: 'Object not found' } }));
  try {
    const { page } = openChatPage();
    const m = { id: 'nf-1', owner_email: ME, photo_path: 'never-cached.jpg', body: 'caption', sent_at: '2026-11-24T22:05:00Z' };
    assert.equal(page.chatPhotoUrl(m), '');
    assert.equal(page.chatPhotoState(m), 'loading');
    await settle(); await settle();
    assert.equal(page.chatPhotoState(m), 'failed');
    assert.match(page.chatUrlFailed[m.id], /Object not found/);

    page.chatPhotoUrl(m); page.chatPhotoUrl(m);
    await settle();
    assert.equal(dl.calls.length, 1, 'no retry loop');
    page.closeChat();
    assert.deepEqual(page.chatUrlFailed, {}, 'closing forgets it');
  } finally {
    dl.restore();
  }
});

test('tapping a photo that failed tries again instead of opening it', async (t) => {
  let ok = false;
  const dl = fakeDownload(() => (ok
    ? { data: new Blob(['jpeg'], { type: 'image/jpeg' }), error: null }
    : { data: null, error: { message: 'Failed to fetch' } }));
  try {
    const { page } = openChatPage();
    const m = { id: 'nf-2', owner_email: ME, photo_path: 'flaky.jpg', body: null, sent_at: '2026-11-24T22:05:00Z' };
    page.chatPhotoUrl(m);
    await settle(); await settle();
    assert.equal(page.chatPhotoState(m), 'failed');

    ok = true;
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    page.chatPressStart(m, { clientX: 0, clientY: 0 }, 'photo');
    page.chatPressEnd(m);
    t.mock.timers.tick(page.doubleTapMs);
    t.mock.timers.reset();
    await settle(); await settle();

    assert.equal(page.chatViewing, null, 'a retry, not the viewer');
    assert.equal(dl.calls.length, 2);
    assert.equal(page.chatPhotoState(m), 'ready');
    assert.equal(page.chatUrlFailed[m.id], undefined);
    page.closeChat();
  } finally {
    dl.restore();
  }
});

test('the photo box keeps its size and says what is happening before the photo arrives', async () => {
  const css = await read('../docs/css/components.css');
  assert.match(css, /\.chat-photo \{ width: 220px; max-width: 100%; min-height: 160px;/);
  const html = await read('../docs/index.html');
  assert.match(html, /chatPhotoState\(item\.m\) === 'failed' \? 'Couldn’t load · tap to try again'/);
  assert.match(html, /<span class="chat-photo-error" x-show="chatUrlFailed\[item\.m\.id\]" x-text="chatUrlFailed\[item\.m\.id\]"><\/span>/);
});

// ---- Messages from the top bar ----------------------------------------------------------

const progressMod = await import('../docs/js/progress.js');

/** Signed in as `email`, with a PIN of 1234 set, on `view`. */
async function signedIn(email = ME, view = 'today') {
  fakeChannel();
  const members = household(email).map((m) => ({ ...m, display_name: m.email === AANA ? 'Aana' : 'Carter' }));
  const me = members.find((m) => m.email === email);
  me.photo_pin_hash = await progressMod.hashPin(email, '1234');
  Alpine.store('auth').session = { user: { email } };
  Alpine.store('auth').members = members;
  const ui = Alpine.store('ui');
  ui.view = view;
  ui.chatRequested = false;
  ui.chatReturnTo = null;
  return ui;
}

function stats() {
  const page = Alpine.reactive(components.statsPage());
  page.$refs = {};
  page.$nextTick = async () => {};
  return page;
}

test('the Messages icon is only for the two people who have a conversation', async () => {
  for (const [who, has] of [[ME, true], [AANA, true], [ANDRA, false], [TEST, false]]) {
    const ui = await signedIn(who);
    assert.equal(ui.canMessage, has, who);
    ui.openMessages();
    assert.equal(ui.view, has ? 'stats' : 'today', `${who} ${has ? 'goes' : 'stays'}`);
  }
});

test('from the icon with the photos locked, the PIN comes first and the conversation waits', async () => {
  const ui = await signedIn(ME, 'train');
  ui.openMessages();
  assert.equal(ui.view, 'stats');
  const page = stats();
  page.takeChatRequest();
  assert.equal(page.photosLocked, true);
  assert.equal(page.chatGate, true);
  assert.equal(page.chatOpen, false, 'nothing shown before the PIN');

  page.pinEntry = '0000';
  await page.submitPin();
  page.takeChatRequest();
  assert.equal(page.chatOpen, false, 'a wrong PIN opens nothing');
  assert.equal(page.chatGate, true);

  page.pinEntry = '1234';
  await page.submitPin();
  page.takeChatRequest();
  assert.equal(page.chatOpen, true);
  assert.equal(page.chatGate, false);
  assert.equal(ui.chatRequested, false, 'the request is used up');
  page.closeChat();
});

test('closing a conversation opened from the icon locks the photos and goes back', async () => {
  const ui = await signedIn(ME, 'plan');
  ui.openMessages();
  const page = stats();
  page.pinEntry = '1234';
  await page.submitPin();
  page.takeChatRequest();
  assert.equal(page.chatOpen, true);

  page.leaveChat();
  assert.equal(page.chatOpen, false);
  assert.equal(page.photosLocked, true, 'the progress photos are not left open');
  assert.equal(ui.view, 'plan');
});

test('Lock in a conversation opened from the icon also goes back', async () => {
  const ui = await signedIn(ME, 'today');
  ui.openMessages();
  const page = stats();
  page.pinEntry = '1234';
  await page.submitPin();
  page.takeChatRequest();
  page.lockFromChat();
  assert.equal(page.photosLocked, true);
  assert.equal(ui.view, 'today');
});

test('opened from the photos card, closing just closes: photos stay unlocked, the screen stays', async () => {
  const ui = await signedIn(ME, 'stats');
  const page = stats();
  page.pinEntry = '1234';
  await page.submitPin();
  page.openChat();
  page.leaveChat();
  assert.equal(page.chatOpen, false);
  assert.equal(page.photosLocked, false);
  assert.equal(ui.view, 'stats');
});

test('backing out of the PIN pad opens nothing and goes back', async () => {
  const ui = await signedIn(ME, 'train');
  ui.openMessages();
  const page = stats();
  page.takeChatRequest();
  page.pinEntry = '12';
  page.cancelChatGate();
  assert.equal(page.chatGate, false);
  assert.equal(page.pinEntry, '');
  assert.equal(ui.chatRequested, false);
  assert.equal(ui.view, 'train');
  page.takeChatRequest();
  assert.equal(page.chatOpen, false);
});

test('the icon\'s dot counts her messages since the conversation was last seen', async () => {
  const ui = await signedIn(ME);
  const before = ui.messagesUnread;
  await local.putManyLocalIfNewer('messages', [msg('dot-1', '2099-01-01T00:00:00.000Z', AANA)]);
  await Alpine.store('data').refreshCore();
  assert.equal(ui.messagesUnread, before + 1);

  const page = stats();
  page.photosLocked = false;
  page.openChat();
  await page.chatSeen();
  assert.equal(ui.messagesUnread, 0, 'seen in the conversation clears the icon too');
  page.closeChat();
});

test('the top bar has the icon for the two of you, and Stats answers it behind the PIN', async () => {
  const html = await read('../docs/index.html');
  assert.match(html, /<button class="tap app-bar-messages" x-show="\$store\.ui\.canMessage" @click="\$store\.ui\.openMessages\(\)"/);
  assert.match(html, /<main class="app-main" x-data="statsPage" x-effect="takeChatRequest\(\)">/);
  assert.match(html, /<template x-if="chatGate && photosLocked">/);
  assert.match(html, /<button class="chat-icon" @click="leaveChat\(\)" aria-label="Close">/);
  assert.match(html, /<button class="chat-icon" @click="lockFromChat\(\)" aria-label="Lock">/);
});

// ---- the end of the conversation stays in view ----------------------------------------

/** A scrolling list with its sizes, events and a ResizeObserver the test can fire. */
function fakeList({ scrollHeight = 2000, clientHeight = 600 } = {}) {
  const listeners = {};
  const list = {
    scrollHeight, clientHeight, scrollTop: 0,
    addEventListener(type, fn, options) { (listeners[type] ??= []).push({ fn, options }); },
    fire(type) { for (const { fn } of listeners[type] ?? []) fn(); },
    listeners,
  };
  return list;
}

function fakeResizeObserver(t) {
  const observers = [];
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(fn) { this.fn = fn; this.on = []; this.off = false; observers.push(this); }
    observe(el) { this.on.push(el); }
    disconnect() { this.off = true; }
  };
  t.after(() => { globalThis.ResizeObserver = original; });
  return observers;
}

test('opening the conversation scrolls the list to its very end, padding and all', async () => {
  const page = statsPage();
  const list = fakeList();
  page.$refs = { chatList: list };
  page.chatOpen = true;
  await page.chatSeen();
  assert.equal(list.scrollTop, 2000, 'scrollHeight, not a marker short of the bottom padding');
  page.closeChat();
});

test('the end stays in view as the keyboard shrinks the list or a photo grows it, until you scroll up', (t) => {
  const observers = fakeResizeObserver(t);
  const page = statsPage();
  const list = fakeList();
  page.followChatEnd(list);
  const [observer] = observers;
  assert.deepEqual(observer.on, [list]);

  list.clientHeight = 300;                 // the keyboard comes up
  observer.fn();
  assert.equal(list.scrollTop, 2000);

  list.scrollHeight = 2400;                // a photo loads
  for (const { fn, options } of list.listeners.load) { assert.equal(options, true, 'load does not bubble'); fn(); }
  assert.equal(list.scrollTop, 2400);
  list.scrollHeight = 2600;
  list.fire('loadedmetadata');             // a video
  assert.equal(list.scrollTop, 2600);

  list.scrollTop = 1000;                   // scrolled up to read
  list.fire('scroll');
  list.scrollHeight = 3000;
  list.fire('load');
  observer.fn();
  assert.equal(list.scrollTop, 1000, 'left where you are');

  list.scrollTop = 3000 - 300 - 30;        // back near the end
  list.fire('scroll');
  list.scrollHeight = 3200;
  list.fire('load');
  assert.equal(list.scrollTop, 3200, 'following again');

  page.closeChat();
  assert.equal(observer.off, true, 'closing stops watching');
});

test('the list follows its end, and the chat fills what the keyboard leaves, not 100dvh', async () => {
  const html = await read('../docs/index.html');
  const css = await read('../docs/css/components.css');
  assert.match(html, /<div class="chat-list" x-ref="chatList" x-init="followChatEnd\(\$el\)">/);
  assert.doesNotMatch(html, /x-ref="chatEnd"/);
  const chat = css.match(/\n\.chat \{[^}]*\}/)[0];
  assert.match(chat, /top: var\(--viewport-top, 0px\);/);
  assert.match(chat, /bottom: var\(--keyboard-inset, 0px\);/);
  assert.doesNotMatch(chat, /100dvh|inset: 0/);
  assert.match(css, /\.keyboard-up \.chat \{ padding-bottom: 0; \}/);
});

test('typing goes over a private channel that only members can join', async () => {
  const channel = fakeChannel();
  const typing = messages.typingChannel({ myEmail: ME, partnerEmail: AANA, onChange() {} });
  assert.deepEqual(channel.opened, [{ topic: 'plates-typing', options: { config: { private: true, broadcast: { self: false } } } }]);
  typing.close();

  const sql = await read('../supabase/schema.sql');
  for (const verb of ['select', 'insert']) {
    assert.match(sql, new RegExp(`on realtime\\.messages for ${verb} to authenticated\\s+(using|with check) \\(realtime\\.topic\\(\\) = 'plates-typing' and extension = 'broadcast' and plates\\.is_member\\(\\)\\)`), verb);
  }
});
