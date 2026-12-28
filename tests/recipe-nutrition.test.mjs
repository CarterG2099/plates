/**
 * A recipe's nutrition added up from its ingredients (recipe-nutrition.js):
 * the arithmetic, what stops it, when it's written onto the recipe, the
 * background pass, and the Recipes view's line-by-line sheet.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app.mjs';

const { Alpine, components } = await loadApp();
const rn = await import('../docs/js/recipe-nutrition.js');
const m = await import('../docs/js/measures.js');
const local = await import('../docs/js/local.js');
const { supabase } = await import('../docs/js/supabase.js');

const ITEMS = [
  null,                                                                         // "For the chili:"
  { qty: 2, unit: 'lb', size: null, name: 'chicken breast' },
  { qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' }, name: 'great northern bean' },
  { qty: 1, unit: 'cup', size: null, name: 'quark' },
  { qty: null, unit: null, size: null, name: 'salt', staple: true },
];
const CHILI = { id: 38, title: 'White Chicken Chili', servings_count: 6, ingredient_items: ITEMS,
  calories: 448, protein_g: 64, carbs_g: 29, fat_g: 7, fiber_g: null, sodium_mg: null, nutrition_source: 'gemini',
  created_by: 'me@example.com' };

const per = (calories, protein_g, carbs_g, fat_g, fiber_g = null, sodium_mg = null) => ({ calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg });
const row = (ingredient_key, usda_name, per100) => ({ ingredient_key, usda_name, per100, updated_at: '2026-12-03' });
const NUTRITION = [
  row('chicken breast', 'Chicken, breast, meat only, raw', { ...per(120, 22.5, 0, 2.6, 0, 45), cholesterol_mg: 73, iron_mg: 0.4 }),
  row('canned great northern bean', 'Beans, great northern, canned', { ...per(114, 7.4, 21, 0.4, 5, 4), cholesterol_mg: 0, iron_mg: 1.5 }),
  row('quark', 'Cheese, quark', { ...per(68, 12, 4, 0.2, 0, 40), cholesterol_mg: 5, iron_mg: 0.1 }),
];
const LEARNED = [{ ingredient_key: 'quark', unit: 'cup', grams: 240 }];

// ---- the arithmetic ------------------------------------------------------------------

test('every line is weighed, priced per 100 g, added up and divided by the servings', () => {
  const r = m.workOut(CHILI, NUTRITION, LEARNED);
  assert.equal(r.complete, true);
  assert.deepEqual(r.missing, []);
  // 907.2 g chicken, 850.5 g canned beans, 240 g quark.
  const kcal = (907.184 * 1.2 + 850.4855 * 1.14 + 240 * 0.68) / 6;
  assert.equal(r.perServing.calories, Math.round(kcal));
  assert.equal(r.perServing.protein_g, Math.round(((907.184 * 22.5 + 850.4855 * 7.4 + 240 * 12) / 100 / 6) * 10) / 10);
  assert.equal(r.perServing.sodium_mg, Math.round((907.184 * 0.45 + 850.4855 * 0.04 + 240 * 0.4) / 6));
  assert.deepEqual(r.lines.map((l) => [l.i, l.name, l.grams, l.calories, l.match ?? null, l.counted]), [
    [1, 'chicken breast', 907, 1089, 'Chicken, breast, meat only, raw', true],
    [2, 'great northern bean', 850, 970, 'Beans, great northern, canned', true],
    [3, 'quark', 240, 163, 'Cheese, quark', true],
    [4, 'salt', null, null, null, false],
  ]);
});

test('a can is the canned food, sized by its size', () => {
  const [, beans] = m.nutritionLines(CHILI);
  assert.deepEqual([beans.qty, beans.unit, beans.nutritionKey, beans.key], [30, 'oz', 'canned great northern bean', 'great northern bean']);
});

test('a figure no ingredient has stays unknown, not zero', () => {
  const only = { ...CHILI, ingredient_items: [ITEMS[1]] };
  const r = m.workOut(only, [row('chicken breast', 'Chicken', per(120, 22.5, 0, 2.6))], []);
  assert.equal(r.perServing.fiber_g, null);
  assert.equal(r.perServing.calories, Math.round(907.184 * 1.2 / 6));
});

test('what stops it is said, and nothing is worked out until it is all there', () => {
  const r = m.workOut(CHILI, NUTRITION.slice(0, 1), []);
  assert.equal(r.complete, false);
  assert.equal(r.perServing, null);
  assert.deepEqual(r.needWeights, [{ key: 'quark', name: 'quark', unit: 'cup' }]);
  assert.deepEqual(r.needNutrition, ['canned great northern bean']);
  assert.deepEqual(r.missing, ['2 ingredients still to look up']);
  assert.deepEqual(r.lines.map((l) => l.waiting), [null, 'nutrition', 'weight', null]);
  assert.equal(r.lines[1].grams, 850, 'the weight is known while the nutrition is looked up');

  assert.deepEqual(m.workOut({ ...CHILI, servings_count: null }, NUTRITION, LEARNED).missing, ['how many servings it makes']);
  assert.deepEqual(m.workOut({ ...CHILI, ingredient_items: null }, NUTRITION, LEARNED).missing, ['its ingredients read into amounts']);
  assert.deepEqual(m.workOut({ ...CHILI, ingredient_items: [ITEMS[1], ITEMS[1]] }, [], []).missing, ['2 ingredients still to look up']);
  assert.deepEqual(m.workOut({ ...CHILI, ingredient_items: [ITEMS[1], ITEMS[1]] }, [], []).needNutrition, ['chicken breast'], 'asked once');
  assert.deepEqual(m.workOut({ ...CHILI, ingredient_items: [ITEMS[1]] }, [], []).missing, ['one ingredient still to look up']);
  assert.deepEqual(m.workOut({ ...CHILI, ingredient_items: [ITEMS[3], ITEMS[3]] }, NUTRITION, []).needWeights,
    [{ key: 'quark', name: 'quark', unit: 'cup' }], 'a weight asked once, however many lines need it');
});

// ---- writing it onto the recipe ------------------------------------------------------

test('written when complete, different, and not typed in by hand', () => {
  const r = m.workOut(CHILI, NUTRITION, LEARNED);
  assert.equal(rn.shouldWrite(CHILI, r), true, 'over an AI estimate');
  assert.equal(rn.shouldWrite({ ...CHILI, nutrition_source: null, calories: null }, r), true, 'where there was nothing');
  assert.equal(rn.shouldWrite({ ...CHILI, nutrition_source: 'manual' }, r), false, 'never over typed-in numbers');
  const same = { ...CHILI, ...stored(r), nutrition_source: 'ingredients' };
  assert.equal(rn.shouldWrite(same, r), false, 'already says this');
  assert.equal(rn.shouldWrite({ ...same, nutrition_source: 'gemini' }, r), true, 'the same numbers from an estimate are still relabelled');
  assert.equal(rn.shouldWrite({ ...same, calories: same.calories + 1 }, r), true, 'the ingredients changed');
  assert.equal(rn.shouldWrite({ ...same, fiber_g: null }, r), true, 'a figure gained');
  assert.equal(rn.shouldWrite({ ...same, calories: String(same.calories) }, r), false, 'numbers come back as text from Postgres');
  assert.equal(rn.shouldWrite({ ...same, protein_g: same.protein_g + 0.04 }, r), false, 'within the rounding');
  assert.equal(rn.shouldWrite(CHILI, m.workOut(CHILI, [], [])), false, 'not while incomplete');

  assert.equal(rn.shouldWrite({ ...same, label_nutrients: null, serving_grams: null }, r), true,
    'worked out before the label was kept: written again so the recipes app gets it');
  assert.equal(rn.shouldWrite({ ...same, serving_grams: same.serving_grams + 5 }, r), true, 'the grams per serving changed');
  assert.equal(rn.shouldWrite({ ...same, serving_grams: String(same.serving_grams) }, r), false, 'grams back as text');
  const label = same.label_nutrients;
  assert.ok(label.cholesterol_mg > 0 && label.iron_mg > 0, 'the chili has label figures to compare');
  assert.equal(rn.shouldWrite({ ...same, label_nutrients: { ...label, cholesterol_mg: label.cholesterol_mg + 3 } }, r), true, 'a label figure changed');
  assert.equal(rn.shouldWrite({ ...same, label_nutrients: { ...label, iron_mg: label.iron_mg + 0.04 } }, r), false, 'within its rounding');
  assert.equal(rn.shouldWrite({ ...same, label_nutrients: { ...label, iron_mg: label.iron_mg + 0.2 } }, r), true, 'iron is kept to a tenth, so 0.2 is a change');
  assert.equal(rn.shouldWrite({ ...same, label_nutrients: { ...label, iron_mg: null } }, r), true, 'a label figure gained');
});

/** What a recipe holds once a result has been written onto it. */
function stored(result) {
  return { ...result.perServing, serving_grams: result.gramsPerServing, label_nutrients: result.labelPerServing };
}

function stubRpc(error = null) {
  const calls = [];
  const real = supabase.schema;
  supabase.schema = (name) => ({ rpc: async (fn, args) => { calls.push([name, fn, args]); return { data: null, error }; } });
  return { calls, restore: () => { supabase.schema = real; } };
}

test('writing back sends the figures to the members-only function and updates the recipe here', async () => {
  const rpc = stubRpc();
  try {
    const recipe = { ...CHILI };
    const result = m.workOut(CHILI, NUTRITION, LEARNED);
    const figures = result.perServing;
    assert.ok(result.gramsPerServing > 0 && result.labelPerServing, 'the chili has a label to send');
    await rn.writeBack(recipe, result);
    assert.deepEqual(rpc.calls, [['plates', 'set_recipe_nutrition', {
      p_recipe: 38,
      p_figures: { ...figures, label: result.labelPerServing, serving_grams: result.gramsPerServing },
      p_replace_manual: false,
    }]]);
    assert.equal(recipe.calories, figures.calories);
    assert.equal(recipe.nutrition_source, 'ingredients');
    assert.deepEqual(recipe.label_nutrients, result.labelPerServing, 'and the rest of the label, here too');
    assert.equal(recipe.serving_grams, result.gramsPerServing);
    assert.equal(rn.matches(recipe, result), true, 'so the next pass leaves it');
    await rn.writeBack(recipe, result, { replaceManual: true });
    assert.equal(rpc.calls[1][2].p_replace_manual, true);
  } finally {
    rpc.restore();
  }
  const failing = stubRpc(new Error('Only Plates members'));
  try {
    const recipe = { ...CHILI };
    await assert.rejects(rn.writeBack(recipe, { perServing: { calories: 1 }, labelPerServing: null, gramsPerServing: null }), /Only Plates members/);
    assert.equal(recipe.calories, 448, 'unchanged when it failed');
  } finally {
    failing.restore();
  }
});

// ---- the background pass ---------------------------------------------------------

test('a pass looks up what\'s missing once, then writes only the complete, changed recipes', async () => {
  const rpc = stubRpc();
  try {
    const done = { ...CHILI, id: 39, ...stored(m.workOut(CHILI, NUTRITION, LEARNED)), nutrition_source: 'ingredients' };
    const noLabel = { ...CHILI, id: 43, ...m.workOut(CHILI, NUTRITION, LEARNED).perServing, nutrition_source: 'ingredients' };
    const typed = { ...CHILI, id: 40, nutrition_source: 'manual' };
    const unread = { ...CHILI, id: 41, ingredient_items: null };
    const chili = { ...CHILI };
    const asked = [];
    const twin = { ...CHILI, id: 42 };
    const out = await rn.keepUp([chili, done, typed, unread, twin, noLabel], {
      nutrition: NUTRITION.slice(0, 1),
      learned: [],
      learn: async (need) => { asked.push(need); return { nutrition: NUTRITION, learned: LEARNED }; },
    });
    assert.deepEqual(asked, [{ needWeights: [{ key: 'quark', name: 'quark', unit: 'cup' }], needNutrition: ['canned great northern bean'] }]);
    assert.deepEqual(rpc.calls.map((c) => c[2].p_recipe), [38, 42, 43], 'the six alone, with no label kept, is written again');
    assert.deepEqual(out, { written: 3, incomplete: [41] });
    const worked = m.workOut(CHILI, NUTRITION, LEARNED);
    assert.deepEqual(rpc.calls[2][2].p_figures.label, worked.labelPerServing, 'the pass sends the label too');
    assert.equal(rpc.calls[2][2].p_figures.serving_grams, worked.gramsPerServing);
  } finally {
    rpc.restore();
  }
});

test('a pass with nothing to look up asks nothing; offline it looks up and writes nothing', async () => {
  const rpc = stubRpc();
  try {
    let asked = 0;
    const learn = async () => { asked++; return { nutrition: NUTRITION, learned: LEARNED }; };
    await rn.keepUp([{ ...CHILI }], { nutrition: NUTRITION, learned: LEARNED, learn });
    assert.equal(asked, 0);
    assert.equal(rpc.calls.length, 1);

    const real = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      const out = await rn.keepUp([{ ...CHILI }, { ...CHILI, id: 50, ingredient_items: [{ qty: 1, unit: 'lb', name: 'turnip' }] }],
        { nutrition: NUTRITION, learned: LEARNED, learn });
      assert.equal(asked, 0, 'nothing looked up offline');
      assert.equal(rpc.calls.length, 1, 'no write offline');
      assert.deepEqual(out.incomplete, [50]);
    } finally {
      if (real) Object.defineProperty(navigator, 'onLine', real); else delete navigator.onLine;
    }
  } finally {
    rpc.restore();
  }
});

test('two passes at once are one pass', async () => {
  const rpc = stubRpc();
  try {
    let asked = 0;
    const learn = async () => { asked++; await new Promise((r) => setTimeout(r, 5)); return { nutrition: NUTRITION, learned: LEARNED }; };
    const args = { nutrition: [], learned: [], learn };
    await Promise.all([rn.keepUp([{ ...CHILI }], args), rn.keepUp([{ ...CHILI }], args)]);
    assert.equal(asked, 1);
    await rn.keepUp([{ ...CHILI, id: 60 }], args);
    assert.equal(asked, 2, 'and the next one runs once that is done');
  } finally {
    rpc.restore();
  }
});

test('ingredients USDA has nothing for are remembered, so they aren\'t asked every time', async () => {
  await rn.rememberMissed(['dragon fruit glaze']);
  await rn.rememberMissed(['mystery spice', 'dragon fruit glaze']);
  assert.deepEqual([...(await rn.missedKeys())].sort(), ['dragon fruit glaze', 'mystery spice']);
});

// ---- the app -------------------------------------------------------------------------

function signIn() {
  Alpine.store('auth').session = { user: { email: 'me@example.com' } };
  Alpine.store('auth').members = [{ email: 'me@example.com' }];
}

function logPage() {
  signIn();
  const page = Alpine.reactive(components.logPage());
  Object.assign(Alpine.store('recipes'), { list: [{ ...CHILI }], status: 'done', fetchedAt: Date.now() });
  return page;
}

test('the Recipes view says where each recipe\'s numbers came from', () => {
  const page = logPage();
  assert.equal(page.recipeSourceText({ nutrition_source: 'ingredients' }), '· from its ingredients');
  assert.equal(page.recipeSourceText({ nutrition_source: 'gemini' }), '· estimated by AI');
  assert.equal(page.recipeSourceText({ nutrition_source: 'manual' }), '· typed in');
  assert.equal(page.recipeSourceText({ nutrition_source: null }), '');
});

test('the sheet: each line with its grams, calories and match, and what\'s still missing', async () => {
  const page = logPage();
  for (const r of NUTRITION) await local.save('ingredient_nutrition', { ...r }, 'me@example.com');
  await local.save('ingredient_measures', { ingredient_key: 'quark', unit: 'cup', grams: 240 }, 'me@example.com');
  await Alpine.store('data').refreshCore();
  page.openBreakdown(CHILI);
  assert.equal(page.breakdownRecipe.id, 38);
  const result = page.breakdownResult;
  assert.equal(result.complete, true);
  assert.match(page.breakdownSummary, new RegExp(`^${result.perServing.calories} kcal a serving, added up from its ingredients`));
  assert.equal(page.breakdownLineText(result.lines[0]), '907 g · 1089 kcal · Chicken, breast, meat only, raw');
  assert.equal(page.breakdownLineText(result.lines[3]), 'No amount, so not counted');
  assert.equal(page.breakdownLineText({ counted: true, waiting: 'weight' }), 'Waiting to learn what it weighs');
  assert.equal(page.breakdownLineText({ counted: true, waiting: 'nutrition', grams: 85 }), '85 g · not found yet — tap to search');
  assert.equal(page.breakdownLineText({ counted: true, waiting: null, grams: 85, calories: null, match: 'Mystery' }), '85 g · calories unknown · Mystery');

  Alpine.store('recipes').list[0].nutrition_source = 'manual';
  Alpine.store('recipes').list[0].calories = result.perServing.calories;
  assert.match(page.breakdownSummary, /^\d+ kcal a serving, added up/, 'typed-in numbers that agree aren\'t called out');
  Alpine.store('recipes').list[0].calories = 500;
  assert.match(page.breakdownSummary, /The recipe has 500, typed in\.$/);
  Alpine.store('recipes').list[0].ingredient_items = [{ qty: 1, unit: 'cup', name: 'mystery flour' }];
  assert.equal(page.breakdownSummary, 'Not all of it is worked out yet, so the recipe keeps its old numbers.');
  page.closeBreakdown();
  assert.equal(page.breakdown, null);
  assert.equal(page.breakdownResult, null);
});

test('the sheet: a line\'s match is changed, and the recipe is worked out again with it', async () => {
  const page = logPage();
  const realInvoke = supabase.functions.invoke;
  const rpc = stubRpc();
  const realPass = Alpine.store('data').refreshRecipeNutrition;
  let passes = 0;
  Alpine.store('data').refreshRecipeNutrition = async () => { passes++; };
  supabase.functions.invoke = async (_, { body }) => ({ data: { results: body.query === 'nothing' ? [] : [
    { fdc_id: '1', name: 'Quark, low fat', per100: per(60, 11, 4, 0.1) },
  ] }, error: null });
  try {
    page.openBreakdown(CHILI);
    await page.openRecipeMatch({ nutritionKey: 'quark', name: 'quark' });
    assert.equal(page.breakdown.matching.term, 'quark');
    assert.deepEqual(page.breakdown.matching.results.map((r) => r.name), ['Quark, low fat']);
    page.breakdown.matching.term = 'nothing';
    await page.searchRecipeMatch();
    assert.equal(page.breakdown.matching.error, 'Nothing found. Try a plainer name.');
    await page.pickRecipeMatch({ fdc_id: '1', name: 'Quark, low fat', per100: per(60, 11, 4, 0.1) });
    assert.equal(page.breakdown.matching, null);
    assert.equal(page.breakdownResult.lines.find((l) => l.name === 'quark').match, 'Quark, low fat');
    assert.equal(passes, 1, 'every recipe is worked out again');
  } finally {
    supabase.functions.invoke = realInvoke;
    Alpine.store('data').refreshRecipeNutrition = realPass;
    rpc.restore();
  }
});

test('the sheet: a lookup that fails says why', async () => {
  const page = logPage();
  const realInvoke = supabase.functions.invoke;
  supabase.functions.invoke = async () => ({ data: null, error: new Error('USDA is down') });
  try {
    page.openBreakdown(CHILI);
    await page.openRecipeMatch({ nutritionKey: 'quark', name: 'quark' });
    assert.equal(page.breakdown.matching.error, 'USDA is down');
    assert.equal(page.breakdown.matching.busy, false);
  } finally {
    supabase.functions.invoke = realInvoke;
  }
});

test('the sheet: typed-in numbers are replaced only when asked', async () => {
  const page = logPage();
  Object.assign(Alpine.store('recipes').list[0], { nutrition_source: 'manual', calories: 500 });
  const rpc = stubRpc();
  try {
    page.openBreakdown(CHILI);
    await page.useWorkedOut();
    assert.equal(rpc.calls.length, 1);
    assert.equal(rpc.calls[0][2].p_replace_manual, true);
    assert.equal(Alpine.store('recipes').list[0].nutrition_source, 'ingredients');
  } finally {
    rpc.restore();
  }
  const failing = stubRpc(new Error('denied'));
  try {
    await page.useWorkedOut();
    assert.equal(page.breakdown.error, "Couldn't save that: denied");
    assert.equal(page.breakdown.busy, false);
  } finally {
    failing.restore();
  }
  Alpine.store('recipes').list[0].ingredient_items = [{ qty: 1, unit: 'cup', name: 'mystery flour' }];
  const none = stubRpc();
  try {
    await page.useWorkedOut();
    assert.equal(none.calls.length, 0, 'nothing to use while incomplete');
  } finally {
    none.restore();
  }
});

test('the app works recipes out in the background at start, looking up only what it hasn\'t', async () => {
  const store = Alpine.store('data');
  signIn();
  Object.assign(Alpine.store('recipes'), { list: [{ ...CHILI, id: 70, ingredient_items: [
    { qty: 1, unit: 'lb', name: 'parsnip' }, { qty: 1, unit: 'lb', name: 'dragon fruit glaze' },
    { qty: 1, unit: 'lb', name: 'kohlrabi paste' }, { qty: 1, unit: 'package', name: 'taco seasoning' },
  ] }, { ...CHILI, id: 71, created_by: 'mom@example.com', ingredient_items: [{ qty: 1, unit: 'lb', name: 'rutabaga' }] },
  ], status: 'done', fetchedAt: Date.now() });
  const realInvoke = supabase.functions.invoke;
  const asked = [];
  const gemini = [];
  supabase.functions.invoke = async (fn, { body }) => {
    if (fn === 'plan-week') { gemini.push(body); return { data: { measures: [] }, error: null }; }
    asked.push(body.query);
    return { data: { results: body.query === 'parsnip' ? [{ fdc_id: '2', name: 'Parsnips, raw', per100: per(75, 1.2, 18, 0.3) }] : [] }, error: null };
  };
  const rpc = stubRpc();
  try {
    await store.refreshRecipeNutrition();
    assert.deepEqual(asked, ['parsnip', 'kohlrabi paste'], "one already known to have no match is not asked again, and Mom's recipe isn't worked out");
    assert.deepEqual(gemini, [{ mode: 'measures', items: [{ key: 'taco seasoning', name: 'taco seasoning', unit: 'package' }] }],
      'a package is weighed like any other unit, or a recipe with one never adds up');
    assert.ok((await rn.missedKeys()).has('kohlrabi paste'), 'and the new one with no match is remembered');
    assert.equal(rpc.calls.length, 0, 'incomplete, so not written');
  } finally {
    supabase.functions.invoke = realInvoke;
    rpc.restore();
  }
  const app = await readFile(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  assert.equal(app.match(/^ +Alpine\.store\('data'\)\.refreshRecipeNutrition\(\);/gm).length, 2, 'started on both ways in');
});

test('the Recipes view and the sheet are wired', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  assert.match(html, /x-for="r in recipeRows"[\s\S]*?@click="openBreakdown\(r\)"/);
  assert.match(html, /<template x-if="breakdown">[\s\S]*?x-for="line in breakdownResult\.lines"[\s\S]*?@click="openRecipeMatch\(line\)"/);
  assert.match(html, /@click="pickRecipeMatch\(r\)"/);
  assert.match(html, /@click="useWorkedOut\(\)"/);
  const sw = await readFile(new URL('../docs/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /'\/js\/recipe-nutrition\.js'/);
});

test('the function that writes onto the recipe is members-only, touches only the figures, and leaves typed-in numbers', async () => {
  const sql = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const start = sql.indexOf('create or replace function plates.set_recipe_nutrition');
  assert.ok(start > 0);
  const fn = sql.slice(start, sql.indexOf('grant execute on function plates.set_recipe_nutrition', start));
  assert.match(fn, /security definer set search_path = ''/);
  assert.match(fn, /if not plates\.is_member\(\) then\s+raise exception/);
  assert.match(fn, /and \(p_replace_manual or nutrition_source is distinct from 'manual'\)/);
  assert.match(fn, /nutrition_source = 'ingredients'/);
  const set = fn.slice(fn.indexOf('update public.recipes set'), fn.indexOf('where id = p_recipe'));
  assert.deepEqual([...set.matchAll(/^\s+(\w+)\s+=/gm)].map((m) => m[1]),
    ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg', 'label_nutrients', 'serving_grams', 'nutrition_source', 'nutrition_updated_at'], 'nothing else');
  assert.match(set, /label_nutrients = case when jsonb_typeof\(p_figures -> 'label'\) = 'object' then p_figures -> 'label' end,/);
  assert.match(set, /serving_grams = \(p_figures ->> 'serving_grams'\)::numeric,/);
  assert.match(fn, /jsonb_typeof\(p_figures -> 'serving_grams'\) not in \('number', 'null'\) or \(p_figures ->> 'serving_grams'\)::numeric < 0 then\s+raise exception/);
  assert.match(fn, /jsonb_typeof\(p_figures -> 'label'\) not in \('object', 'null'\) then\s+raise exception/);
  assert.match(fn, /where jsonb_typeof\(e\.value\) not in \('number', 'null'\) or \(jsonb_typeof\(e\.value\) = 'number' and e\.value::numeric < 0\)\) then\s+raise exception/);
  assert.match(fn, /revoke all on function plates\.set_recipe_nutrition\(bigint, jsonb, boolean\) from public, anon;/);
  assert.doesNotMatch(fn, /allowed_emails/);
});

// ---- working one out from the food log -------------------------------------------------

test('a pass started while another is going waits for it, then runs itself', async () => {
  const rpc = stubRpc();
  try {
    const asked = [];
    const learn = async (need) => { asked.push(need.needNutrition); await new Promise((r) => setTimeout(r, 5)); return { nutrition: NUTRITION, learned: LEARNED }; };
    const background = rn.keepUp([{ ...CHILI }], { nutrition: [], learned: [], learn });
    const one = { ...CHILI, id: 61, ingredient_items: [{ qty: 1, unit: 'lb', name: 'turnip' }] };
    const out = await rn.workOutNow(one, { nutrition: [], learned: [], learn });
    await background;
    assert.deepEqual(asked, [['chicken breast', 'canned great northern bean'], ['turnip']], 'its own lookups, after the other pass');
    assert.deepEqual(out, { written: 0, incomplete: [61] });
  } finally {
    rpc.restore();
  }
});

const SKYR = { fdc_id: '9', name: 'Yogurt, skyr', per100: per(63, 11, 4, 0.2, 0, 40) };

/** A recipe with no numbers yet, whose skyr nobody has looked up. */
async function unworked(page, { extra = [], name = 'skyr' } = {}) {
  for (const r of NUTRITION.slice(0, 2)) await local.save('ingredient_nutrition', { ...r }, 'me@example.com');
  await Alpine.store('data').refreshCore();
  const recipe = { ...CHILI, id: 80, ingredient_items: [...ITEMS.slice(0, 3), { qty: 200, unit: 'g', name }, ...extra], ...Object.fromEntries(m.FIGURES.map((f) => [f, null])), nutrition_source: null };
  Object.assign(Alpine.store('recipes'), { list: [recipe], status: 'done', fetchedAt: Date.now() });
  return Alpine.store('recipes').list[0];
}

function stubUsda(found) {
  const real = supabase.functions.invoke;
  const asked = [];
  supabase.functions.invoke = async (fn, { body }) => {
    if (fn === 'plan-week') return { data: { measures: [] }, error: null };
    asked.push(body.query);
    return { data: { results: found[body.query] ? [found[body.query]] : [] }, error: null };
  };
  return { asked, restore: () => { supabase.functions.invoke = real; } };
}

test('Work it out: looks up what\'s missing, even one the background gave up on, writes it, keeps it, and opens it to log', async () => {
  const page = logPage();
  const recipe = await unworked(page);
  await rn.rememberMissed(['skyr']);
  const usda = stubUsda({ skyr: SKYR });
  const rpc = stubRpc();
  try {
    page.openBreakdown(recipe);   // from the sheet's button, which closes it
    const going = page.workOutRecipe(recipe);
    assert.equal(page.workingOut, 80, 'says it is working');
    await going;
    assert.deepEqual(usda.asked, ['skyr'], 'asked again because someone asked');
    assert.deepEqual(rpc.calls.map((c) => c[2].p_recipe), [80]);
    assert.equal(page.workingOut, null);
    const expected = Math.round((907.184 * 1.2 + 850.4855 * 1.14 + 200 * 0.63) / 6);
    assert.equal(recipe.calories, expected);
    assert.equal((await local.getMeta('recipes')).find((r) => r.id === 80).calories, expected, 'kept on the phone with its numbers');
    assert.deepEqual([page.sheet?.food.recipe_id, page.sheet?.food.calories], [80, expected], 'the amount sheet, to log it');
    assert.equal(page.breakdown, null);
  } finally {
    usda.restore();
    rpc.restore();
  }
});

test('Work it out: what can\'t be found opens the line-by-line sheet, and nothing is written', async () => {
  const page = logPage();
  const recipe = await unworked(page, { name: 'labneh', extra: [{ qty: 1, unit: 'lb', name: 'unobtainium' }] });
  const usda = stubUsda({});
  const rpc = stubRpc();
  try {
    await page.workOutRecipe(recipe);
    assert.deepEqual(usda.asked.sort(), ['labneh', 'unobtainium']);
    assert.equal(rpc.calls.length, 0);
    assert.equal(page.breakdown?.recipeId, 80, 'shows what\'s missing');
    assert.equal(page.sheet, null);
    assert.equal(recipe.calories, null);
  } finally {
    usda.restore();
    rpc.restore();
  }
});

test('Work it out: offline it says so and asks nothing; a failed save says why', async () => {
  const page = logPage();
  const recipe = await unworked(page);
  const usda = stubUsda({});
  const real = Object.getOwnPropertyDescriptor(navigator, 'onLine');
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  try {
    await page.workOutRecipe(recipe);
    assert.equal(Alpine.store('ui').toast, 'Working it out needs a connection');
    assert.deepEqual(usda.asked, []);
  } finally {
    if (real) Object.defineProperty(navigator, 'onLine', real); else Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  }
  const failing = stubRpc(new Error('Only Plates members'));
  try {
    await page.workOutRecipe(recipe);
    assert.equal(Alpine.store('ui').toast, "Couldn't work it out: Only Plates members");
    assert.equal(page.workingOut, null);
    assert.equal(page.sheet, null);
  } finally {
    usda.restore();
    failing.restore();
  }
});

test('Work it out: one at a time', async () => {
  const page = logPage();
  const recipe = await unworked(page);
  page.workingOut = 99;
  const usda = stubUsda({});
  const rpc = stubRpc();
  try {
    await page.workOutRecipe(recipe);
    assert.deepEqual(usda.asked, []);
    assert.equal(rpc.calls.length, 0);
    assert.equal(page.workingOut, 99, 'the other one is still going');
  } finally {
    usda.restore();
    rpc.restore();
    page.workingOut = null;
  }
});

test('a greyed recipe says why it can\'t be logged, in a few words', () => {
  const page = logPage();
  assert.equal(page.recipeWhyNot({ ...CHILI, servings_count: null }), 'No servings count');
  assert.equal(page.recipeWhyNot({ ...CHILI, servings_count: 0 }), 'No servings count');
  assert.equal(page.recipeWhyNot({ ...CHILI, ingredient_items: null }), 'Ingredients not read yet');
  assert.equal(page.recipeWhyNot({ ...CHILI, ingredient_items: [null, { name: ' ' }] }), 'Ingredients not read yet');
  assert.equal(page.recipeWhyNot(CHILI), 'No nutrition yet');
});

test('Work it out is offered only where it can help: not for servings or ingredients, which the recipes app fixes', () => {
  const page = logPage();
  const blank = { ...CHILI, calories: null };
  assert.equal(page.recipeCanWorkOut(blank), true);
  assert.equal(page.recipeCanWorkOut(CHILI), false, 'already has nutrition');
  assert.equal(page.recipeCanWorkOut({ ...blank, servings_count: null }), false);
  assert.equal(page.recipeCanWorkOut({ ...blank, ingredient_items: null }), false);
});

test('Work it out is offered in the search, the Recipes view and the sheet', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const button = /x-show="recipeCanWorkOut\(r\)" @click="workOutRecipe\(r\)"/;
  const search = html.slice(html.indexOf('x-for="r in recipeMatches"'), html.indexOf('x-for="item in results"'));
  assert.match(search, button);
  assert.match(search, /x-text="recipeWhyNot\(r\)"/);
  const view = html.slice(html.indexOf('x-for="r in recipeRows"'), html.indexOf('<template x-if="breakdown">'));
  assert.match(view, button);
  assert.match(view, /x-text="recipeWhyNot\(r\)"/);
  const sheet = html.slice(html.indexOf('<template x-if="breakdown">'));
  assert.match(sheet, /@click="workOutRecipe\(breakdownRecipe\)"/);
});

// ---- FatSecret's matches ---------------------------------------------------------------

test('a line matched to a FatSecret food says so, and the summary names no source', async () => {
  const page = logPage();
  const fromFatSecret = NUTRITION.map((r) => (r.ingredient_key === 'quark' ? { ...r, usda_name: 'Quark', source: 'fatsecret' } : r));
  const w = m.workOut(CHILI, fromFatSecret, LEARNED);
  assert.deepEqual(w.lines.filter((l) => l.counted).map((l) => l.source), ['usda', 'usda', 'fatsecret']);
  assert.equal(page.hasFatSecretMatch, undefined);

  for (const r of fromFatSecret) await local.save('ingredient_nutrition', { ...r }, 'me@example.com');
  await local.save('ingredient_measures', { ingredient_key: 'quark', unit: 'cup', grams: 240 }, 'me@example.com');
  await Alpine.store('data').refreshCore();
  page.openBreakdown(CHILI);
  assert.match(page.breakdownSummary, /kcal a serving, added up from its ingredients\. Tap a line/);
  assert.doesNotMatch(page.breakdownSummary, /USDA|FatSecret/);
  const cook = await import('../docs/js/cook.js');
  await cook.rememberNutrition('quark', { fdc_id: '1', name: 'Cheese, quark', per100: NUTRITION[2].per100, source: 'usda' },
    'me@example.com', await local.all('ingredient_nutrition'));
  await Alpine.store('data').refreshCore();
  assert.doesNotMatch(page.breakdownSummary, /USDA|FatSecret/);
});

// Carter took FatSecret's credit off the line-by-line sheet (2026-12-04) while
// he decides where it goes; the source is still kept for when it comes back.
test('the sheet shows no FatSecret credit under its lines or its matches', async () => {
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const sheet = html.slice(html.indexOf('<template x-if="breakdown">'));
  const lines = sheet.slice(0, sheet.indexOf('<template x-if="breakdown?.matching">'));
  const picker = sheet.slice(sheet.indexOf('<template x-if="breakdown?.matching">'));
  assert.ok(lines.length && picker.length, 'both parts found');
  assert.doesNotMatch(lines, /fatsecret-credit/);
  assert.doesNotMatch(picker.slice(0, picker.indexOf('@click="breakdown.matching = null"')), /fatsecret-credit/);
  assert.match(html, /x-for="r in breakdown\.matching\.results" :key="r\.fdc_id \?\? r\.fatsecret_id \?\? r\.name"/, 'FatSecret results have no fdc_id to key on');
  const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /alter table plates\.ingredient_nutrition add column if not exists source text check \(source in \('usda', 'fatsecret'\)\);/);
});
