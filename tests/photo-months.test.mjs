/**
 * Progress photos fold by month, newest open, and Take photo sits above them so
 * it doesn't sink further down the page with every photo added. The Plan tab's
 * shopping buttons sit above the Samsung meals for the same reason.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const progress = await import('../docs/js/progress.js');
const local = await import('../docs/js/local.js');
const html = await readFile(fileURLToPath(new URL('../docs/index.html', import.meta.url)), 'utf8');

const ME = 'me@example.com';
const HER = 'her@example.com';
navigator.onLine = false;

const photo = (id, taken_on, extra = {}) => ({ id, taken_on, pose: 'Front', owner_email: ME, ...extra });

test('photos fall into months, newest first, in the order given', () => {
  const months = progress.byMonth([
    photo('a', '2026-12-05'), photo('b', '2026-12-01'),
    photo('c', '2026-11-28'),
    photo('d', '2025-12-20'),
  ]);
  assert.deepEqual(months.map((m) => [m.key, m.label, m.photos.map((p) => p.id)]), [
    ['2026-12', 'December 2026', ['a', 'b']],
    ['2026-11', 'November 2026', ['c']],
    ['2025-12', 'December 2025', ['d']],
  ], 'the same month a year apart is its own month');
  assert.deepEqual(progress.byMonth([]), []);
  assert.equal(progress.byMonth([photo('x', null)])[0].label, 'Undated');
});

async function page() {
  await local.wipe();
  Alpine.store('auth').session = { user: { email: ME } };
  Alpine.store('auth').members = [{ email: ME, sharing: true }, { email: HER, sharing: true, display_name: 'Her' }];
  for (const p of [photo('n1', '2026-12-05'), photo('n2', '2026-12-01'), photo('o1', '2026-10-03'),
    photo('t1', '2026-11-10', { owner_email: HER, together: true })]) {
    await local.save('progress_photos', p, p.owner_email);
  }
  await Alpine.store('data').refreshCore();
  return Alpine.reactive(components.statsPage());
}

test('the newest month is open and the others folded, and a tap opens or shuts one', async () => {
  const p = await page();
  const [dec, nov, oct] = p.photoMonths;
  assert.deepEqual(p.photoMonths.map((m) => m.label), ['December 2026', 'November 2026', 'October 2026'],
    'a photo of you both is in your months too');
  assert.deepEqual([p.monthOpen(dec), p.monthOpen(nov), p.monthOpen(oct)], [true, false, false]);

  p.toggleMonth(oct);
  assert.equal(p.monthOpen(oct), true);
  p.toggleMonth(dec);
  assert.equal(p.monthOpen(dec), false, 'the newest can be folded too');
  p.toggleMonth(oct);
  assert.equal(p.monthOpen(oct), false);
  assert.equal(p.monthOpen(nov), false, 'the others are left as they were');
});

test('comparing still works across months', async () => {
  const p = await page();
  p.compareMode = true;
  const [dec, , oct] = p.photoMonths;
  p.tapPhoto(dec.photos[0]);
  p.tapPhoto(oct.photos[0]);
  assert.deepEqual(p.comparing.map((x) => x.id), ['o1', 'n1'], 'older on the left');
});

// ---- where things sit ------------------------------------------------------------

const at = (needle) => {
  const i = html.indexOf(needle);
  assert.ok(i >= 0, `${needle} is on the page`);
  return i;
};

test('Take photo sits above the photos', () => {
  assert.ok(at('class="photo-add-row"') < at('x-for="m in photoMonths"'));
  assert.ok(at('x-for="m in photoMonths"') < at('x-for="p in m.photos"'), 'each month holds its photos');
});

test('the shopping list and pots sit above the Samsung meals on Plan', () => {
  assert.ok(at('@click="openShopping()">Shopping list') < at('Meals from Samsung'));
  assert.ok(at('$store.pots.show()"><span>Your pots') < at('Meals from Samsung'));
});
