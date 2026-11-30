/**
 * The rings on Today: how far each goes, and what happens past 100%.
 *
 * A ring over its target keeps going round in the same colour; the shadow at
 * the end of that second lap and the tick at the top are the only things that
 * say it lapped. These hold the geometry, so "110%" cannot quietly draw as 10%.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as rings from '../docs/js/rings.js';

const C = (r) => Number((2 * Math.PI * r).toFixed(2));

test('half the target fills half the ring and nothing laps', () => {
  const a = rings.arc({ value: 50, target: 100, r: 80, width: 15, centre: 88 });
  assert.ok(Math.abs(a.first - C(80) / 2) < 0.02, `first lap ${a.first}`);
  assert.equal(a.second, 0);
  assert.equal(a.over, false);
});

test('110% fills the ring and laps another tenth of it', () => {
  const a = rings.arc({ value: 2310, target: 2100, r: 80, width: 15, centre: 88 });
  assert.equal(a.first, C(80));
  assert.ok(Math.abs(a.second - C(80) * 0.1) < 0.02, `second lap ${a.second}`);
  assert.equal(a.over, true);
});

test('past 200% the second lap is full, not a third', () => {
  const a = rings.arc({ value: 500, target: 100, r: 10, width: 4, centre: 22 });
  assert.equal(a.first, C(10));
  assert.equal(a.second, C(10));
});

test('no target draws an empty track rather than a made-up share', () => {
  for (const target of [null, undefined, 0]) {
    const a = rings.arc({ value: 120, target, r: 80, width: 15, centre: 88 });
    assert.equal(a.first, 0);
    assert.equal(a.over, false);
  }
});

test('a negative or missing amount counts as nothing eaten', () => {
  assert.equal(rings.arc({ value: -40, target: 100, r: 80, width: 15, centre: 88 }).first, 0);
  assert.equal(rings.arc({ value: undefined, target: 100, r: 80, width: 15, centre: 88 }).first, 0);
});

test('the cap sits where the second lap ends and the shadow just ahead of it', () => {
  // A quarter lap over: the end is a quarter turn round from the start.
  const r = 80;
  const a = rings.arc({ value: 125, target: 100, r, width: 15, centre: 88 });
  assert.ok(Math.abs(a.cap.x - 88) < 0.05 && Math.abs(a.cap.y - (88 + r)) < 0.05, JSON.stringify(a.cap));
  const angle = Math.atan2(a.shadow.y - 88, a.shadow.x - 88);
  assert.ok(angle > Math.PI / 2, 'the shadow is further round than the cap');
});

test('the tick crosses the ring at its start, wider than the stroke', () => {
  const a = rings.arc({ value: 120, target: 100, r: 80, width: 15, centre: 88 });
  assert.equal(a.tick.x1, 88 + 80 - 7.5 - 1);
  assert.equal(a.tick.x2, 88 + 80 + 7.5 + 1);
});

test('the four rings nest from calories outside to fat inside, without touching', () => {
  const big = [0, 1, 2, 3].map((i) => rings.radius(i, rings.SIZES.big));
  assert.deepEqual(big, [79.5, 61.5, 43.5, 25.5]);
  for (const size of Object.values(rings.SIZES)) {
    const r = [0, 1, 2, 3].map((i) => rings.radius(i, size));
    for (let i = 1; i < 4; i++) assert.ok(r[i - 1] - r[i] >= size.width, 'rings do not overlap');
    assert.ok(r[3] - size.width / 2 > 0, 'the innermost ring has a hole');
  }
});

test('the svg draws a track per ring, an arc only where there is food, and the lap marks only when over', () => {
  const svg = rings.svg(rings.fromTotals(
    { calories: 2310, protein_g: 90, carbs_g: 0, fat_g: 30 },
    { calories: 2100, protein_g: 180, carbs_g: 210, fat_g: 60 },
  ));
  assert.equal(svg.match(/class="ring-track/g).length, 4);
  // calories twice (both laps), protein once, carbs none, fat once.
  assert.equal(svg.match(/class="ring-arc ring-cal"/g).length, 2);
  assert.equal(svg.match(/class="ring-arc ring-p"/g).length, 1);
  assert.equal(svg.match(/class="ring-arc ring-c"/g), null);
  assert.equal(svg.match(/class="ring-arc ring-f"/g).length, 1);
  assert.equal(svg.match(/class="ring-shadow"/g).length, 1);
  assert.equal(svg.match(/class="ring-cap ring-cal"/g).length, 1);
  assert.equal(svg.match(/class="ring-tick"/g).length, 1);
});

test('the big rings are labelled for screen readers and the small ones are hidden', () => {
  assert.match(rings.svg({}, { kind: 'big', label: '1,449 kcal' }), /role="img" aria-label="1,449 kcal"/);
  assert.match(rings.svg({}, { kind: 'mini' }), /aria-hidden="true"/);
  assert.match(rings.svg({}, { kind: 'mini' }), /width="44" height="44" viewBox="0 0 44 44"/);
});

test('a label cannot break out of its attribute', () => {
  assert.doesNotMatch(rings.svg({}, { label: '"><script>x</script>' }), /<script>/);
});

test('fromTotals pairs each ring with its macro and target', () => {
  const v = rings.fromTotals({ calories: 1, protein_g: 2, carbs_g: 3, fat_g: 4 }, { calories: 5, protein_g: 6, carbs_g: 7, fat_g: 8 });
  assert.deepEqual(v, { cal: { value: 1, target: 5, plan: 0 }, p: { value: 2, target: 6, plan: 0 }, c: { value: 3, target: 7, plan: 0 }, f: { value: 4, target: 8, plan: 0 } });
  assert.equal(rings.fromTotals({}, {}, { calories: 300 }).cal.plan, 300);
});

test('the plan is a faded segment from what was eaten to where the plan would take it', () => {
  const C = 2 * Math.PI * 10;
  const near = (a, b) => Math.abs(a - b) < 0.02;
  const [one] = rings.planSegments({ value: 50, plan: 25, target: 100, r: 10 });
  assert.ok(near(one[0], C * 0.5) && near(one[1], C * 0.25), JSON.stringify(one));
  const cross = rings.planSegments({ value: 80, plan: 40, target: 100, r: 10 });
  assert.equal(cross.length, 2, 'past 100% the plan carries on round the second lap');
  assert.ok(near(cross[0][1], C * 0.2) && near(cross[1][0], 0) && near(cross[1][1], C * 0.2));
  const over = rings.planSegments({ value: 130, plan: 20, target: 100, r: 10 });
  assert.equal(over.length, 1);
  assert.ok(near(over[0][0], C * 0.3), 'already over: the plan starts where the second lap ends');
  assert.deepEqual(rings.planSegments({ value: 50, plan: 0, target: 100, r: 10 }), []);
  assert.deepEqual(rings.planSegments({ value: 50, plan: 30, target: null, r: 10 }), [], 'no target, nothing to measure against');
  const svg = rings.svg(rings.fromTotals({ calories: 1000 }, { calories: 2000 }, { calories: 500 }));
  assert.equal((svg.match(/class="ring-plan ring-cal"/g) ?? []).length, 1);
  assert.match(svg, /stroke-dasharray="0 \d/, 'a gap first, so the faded part starts where eating stopped');
});

test('each day status has its mark, and an empty or future day has none', () => {
  assert.match(rings.markIcon('complete'), /mark-complete/);
  assert.match(rings.markIcon('incomplete'), /mark-incomplete/);
  assert.match(rings.markIcon('unreviewed'), /mark-unreviewed/);
  assert.match(rings.markIcon('today'), /mark-today/);
  assert.equal(rings.markIcon('empty'), '');
  assert.equal(rings.markIcon('future'), '');
});

// ---- the percentage on each big ring ---------------------------------------------------

const R = 80;
const W = 15;
const MID = 88;
/** The label's angle, clockwise from the top, in degrees 0-360. */
const angleOf = ({ x, y }) => ((Math.atan2(x - MID, -(y - MID)) * 180) / Math.PI + 360) % 360;
const upright = (rot) => !(rot > 90 && rot < 270);

test('the percentage sits inside the arc, just behind its end, reading upright', () => {
  const half = rings.pctLabel({ value: 50, target: 100, r: R, width: W, centre: MID });
  assert.equal(half.text, '50%');
  assert.equal(half.on, true);
  assert.ok(Math.abs(Math.hypot(half.x - MID, half.y - MID) - R) < 0.01, 'on the ring\'s centre line');
  const a = angleOf(half);
  assert.ok(a < 180 && a > 150, `behind the end at 180°, not past it (${a})`);
  assert.ok(upright(half.rotate), `bottom of the ring, flipped to read upright (${half.rotate})`);

  const quarter = rings.pctLabel({ value: 30, target: 100, r: R, width: W, centre: MID });
  assert.ok(upright(quarter.rotate));
  const three = rings.pctLabel({ value: 75, target: 100, r: R, width: W, centre: MID });
  assert.ok(upright(three.rotate));
  assert.equal(rings.pctLabel({ value: 87.6, target: 100, r: R, width: W, centre: MID }).text, '88%');
});

test('an arc too short to hold its percentage has it just past the end, on the track', () => {
  const tiny = rings.pctLabel({ value: 2, target: 100, r: R, width: W, centre: MID });
  assert.equal(tiny.text, '2%');
  assert.equal(tiny.on, false);
  const a = angleOf(tiny);
  assert.ok(a > 7.2 && a < 40, `past the end at 7.2° (${a})`);
});

test('over target the percentage follows the second lap, and stays off the 100% tick', () => {
  const big = rings.pctLabel({ value: 150, target: 100, r: R, width: W, centre: MID });
  assert.equal(big.text, '150%');
  assert.equal(big.on, true);
  assert.ok(angleOf(big) < 180 && angleOf(big) > 140, 'behind where the second lap ends');

  const just = rings.pctLabel({ value: 106, target: 100, r: R, width: W, centre: MID });
  assert.equal(just.text, '106%');
  const a = angleOf(just);
  const halfDeg = ((just.text.length * 9 * 0.62) / 2 / R) * 180 / Math.PI;
  assert.ok(a > 180 && 360 - a >= halfDeg, `wholly before the tick at the top (${a})`);
});

test('no target, no percentage', () => {
  assert.equal(rings.pctLabel({ value: 50, target: 0, r: R, width: W, centre: MID }), null);
  assert.equal(rings.pctLabel({ value: 50, target: undefined, r: R, width: W, centre: MID }), null);
});

test('the big rings carry a percentage each, the small ones none', () => {
  const values = { cal: { value: 1200, target: 2400 }, p: { value: 3, target: 160 }, c: { value: 90, target: 250 }, f: { value: 10, target: 0 } };
  const big = rings.svg(values, { kind: 'big' });
  const labels = [...big.matchAll(/<text class="ring-pct ring-(\w+)( is-off)?"[^>]*>([^<]*)<\/text>/g)].map((m) => [m[1], m[3], Boolean(m[2])]);
  assert.deepEqual(labels, [['cal', '50%', false], ['p', '2%', true], ['c', '36%', false]], 'fat has no target');
  assert.match(big, /<\/g><g aria-hidden="true"><text /, 'outside the rotated group, so they are placed in screen space');
  assert.doesNotMatch(rings.svg(values, { kind: 'mini' }), /<text/);
});
