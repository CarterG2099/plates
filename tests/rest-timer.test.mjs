/**
 * The rest clock outlives Train: leaving the tab rebuilds Train, and closing
 * the app loses everything in memory, and either used to stop a rest.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app.mjs';
import { reset } from './helpers/fake-idb.mjs';

const { Alpine, components } = await loadApp();
const local = await import('../docs/js/local.js');

const ME = 'me@example.com';

async function workout(name = 'Push') {
  reset();
  localStorage.removeItem('plates:rest');
  navigator.onLine = false;
  Alpine.store('auth').session = { user: { email: ME } };
  const session = await local.save('sessions', { name, started_at: new Date().toISOString(), ended_at: null }, ME);
  await Alpine.store('data').refreshTraining();
  return session;
}

/** Every Train opened, so each one's ticker is stopped at the end. */
const opened = [];
test.after(() => { for (const t of opened) clearInterval(t.ticker); });

/** Train as a visit to the tab makes it: built, then started. */
function openTrain() {
  const train = Alpine.reactive(components.trainPage());
  train.$nextTick = () => {};   // the muscle backfill it schedules isn't under test
  train.init();
  opened.push(train);
  return train;
}

test('a rest carries on after leaving Train and coming back', async () => {
  const session = await workout();
  const first = openTrain();
  first.startRest(90);
  const ends = first.restEndsAt;
  first.destroy();

  const again = openTrain();
  assert.equal(again.restEndsAt, ends, 'the same rest, not a new one');
  assert.ok(again.restLeft > 85 && again.restLeft <= 90);
  assert.deepEqual(JSON.parse(localStorage.getItem('plates:rest')), { session: session.id, endsAt: ends });
  again.destroy();
});

test('a rest carries on after the app is closed: only the phone\'s copy is left', async () => {
  await workout();
  const train = openTrain();
  train.startRest(60);
  train.addRest(30);
  const ends = train.restEndsAt;
  train.destroy();
  // Nothing in memory survives a closed app; Train starts from the stored rest.
  const reopened = openTrain();
  assert.equal(reopened.restEndsAt, ends, 'with the 30 seconds added');
  reopened.destroy();
});

test('skipping or finishing the rest forgets it, and a rest already over is not brought back', async () => {
  await workout();
  const train = openTrain();
  train.startRest(60);
  train.endRest();
  assert.equal(localStorage.getItem('plates:rest'), null);
  train.destroy();
  assert.equal(openTrain().restEndsAt, null);

  const t = openTrain();
  t.startRest(60);
  const saved = JSON.parse(localStorage.getItem('plates:rest'));
  localStorage.setItem('plates:rest', JSON.stringify({ ...saved, endsAt: Date.now() - 1000 }));
  t.destroy();
  assert.equal(openTrain().restEndsAt, null, 'over while the app was closed');
});

test('a rest from another workout, or a broken copy, is ignored', async () => {
  await workout();
  localStorage.setItem('plates:rest', JSON.stringify({ session: 'some-other-workout', endsAt: Date.now() + 60_000 }));
  assert.equal(openTrain().restEndsAt, null);
  localStorage.setItem('plates:rest', '{not json');
  assert.equal(openTrain().restEndsAt, null);
});

test('adding rest with none running starts one, and that is kept too', async () => {
  const session = await workout();
  const train = openTrain();
  train.addRest(30);
  assert.equal(JSON.parse(localStorage.getItem('plates:rest')).session, session.id);
  train.destroy();
});

test('coming back cancels the buzz the closed Train left behind, so it buzzes once', async (t) => {
  await workout();
  const buzzes = [];
  navigator.vibrate = (p) => { buzzes.push(p); return true; };
  t.after(() => { delete navigator.vibrate; });
  const train = openTrain();
  train.startRest(0.05);
  train.destroy();
  openTrain();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(buzzes.length, 0, 'the old buzz was cancelled; the open Train\'s own clock buzzes instead');
});

test('with no workout under way, no rest is brought back', async () => {
  for (const s of await local.all('sessions')) {
    if (!s.ended_at) await local.save('sessions', { ...s, ended_at: new Date().toISOString() }, ME);
  }
  await Alpine.store('data').refreshTraining();
  localStorage.setItem('plates:rest', JSON.stringify({ endsAt: Date.now() + 60_000 }));
  const train = openTrain();
  assert.equal(train.session, null, 'nothing under way');
  assert.equal(train.restEndsAt, null);
});
