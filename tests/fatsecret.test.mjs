/**
 * FatSecret, the third source in the food search.
 *
 * fatsecret.ts is imported straight from supabase/functions, the same source
 * Deno runs, with fetch passed in. The response shapes here follow FatSecret's
 * foods.search.v3 documentation: one food comes back as an object rather than
 * a list, and errors come back with a 200.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const fs = await import('../supabase/functions/lookup-usda/fatsecret.ts');
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const CUP = {
  serving_id: '1', serving_description: '1 cup', metric_serving_amount: '244.000', metric_serving_unit: 'g',
  is_default: '1', calories: '102', protein: '8.22', carbohydrate: '12.18', fat: '2.37', fiber: '0',
  sodium: '107', saturated_fat: '1.545', trans_fat: '0', cholesterol: '12', sugar: '12.69', added_sugars: '0',
  vitamin_d: '2.9', calcium: '305', iron: '0.07', potassium: '366', vitamin_a: '142', vitamin_c: '0',
};
const HUNDRED = { serving_description: '100 g', metric_serving_amount: '100.000', metric_serving_unit: 'g', calories: '42', protein: '3.37', carbohydrate: '4.99', fat: '0.97' };
const MILK = { food_id: '794', food_name: '1% Fat Milk', food_type: 'Generic', servings: { serving: [HUNDRED, CUP] } };
const BOWL = {
  food_id: '4242', food_name: 'CHICKEN BURRITO BOWL', food_type: 'Brand', brand_name: 'CHIPOTLE',
  servings: { serving: { serving_description: '1 bowl', calories: '665', protein: '52', carbohydrate: '60', fat: '24', sodium: '2040' } },
};
const page = (...foods) => ({ foods_search: { results: { food: foods.length === 1 ? foods[0] : foods } } });

// ---- reading a response ---------------------------------------------------------

test('one food comes as an object and several as a list; none is an empty list', () => {
  assert.deepEqual(fs.foodsIn(page(MILK)).map((f) => f.food_id), ['794']);
  assert.deepEqual(fs.foodsIn(page(MILK, BOWL)).map((f) => f.food_id), ['794', '4242']);
  assert.deepEqual(fs.foodsIn({ foods_search: { total_results: '0' } }), []);
  assert.deepEqual(fs.foodsIn(null), []);
});

test('the serving is the one marked default, or else the first', () => {
  assert.equal(fs.servingOf(MILK), CUP);
  assert.equal(fs.servingOf({ servings: { serving: [HUNDRED, { ...CUP, is_default: '0' }] } }), HUNDRED);
  assert.equal(fs.servingOf(BOWL).serving_description, '1 bowl', 'a single serving as an object');
  assert.equal(fs.servingOf({}), null);
});

test('a serving reads as written, with its weight added only when it doesn\'t say one', () => {
  assert.equal(fs.servingLabel(CUP), '1 cup (244 g)');
  assert.equal(fs.servingLabel(HUNDRED), '100 g');
  assert.equal(fs.servingLabel({ serving_description: '1 serving (28 g)', metric_serving_amount: '28', metric_serving_unit: 'g' }), '1 serving (28 g)');
  assert.equal(fs.servingLabel({ serving_description: '1 medium', metric_serving_amount: '118', metric_serving_unit: 'g' }), '1 medium (118 g)');
  assert.equal(fs.servingLabel({ serving_description: '1 bowl' }), '1 bowl');
  assert.equal(fs.servingLabel({ serving_description: 'medium' }), 'medium', 'no weight known, nothing added');
  assert.equal(fs.servingLabel({ metric_serving_amount: '30', metric_serving_unit: 'ml' }), '30 ml');
  assert.equal(fs.servingLabel({}), '1 serving');
});

test('a food becomes the same draft a USDA food does: per one serving, every label nutrient', () => {
  const { draft, dataType, missing } = fs.toDraft(MILK);
  assert.deepEqual(draft, {
    external_id: '794', barcode: null, name: '1% Fat Milk', brand: null,
    serving_qty: 1, serving_unit: 'serving', basis: '1 cup (244 g)', serving_size: 244, serving_size_unit: 'g',
    calories: 102, protein_g: 8.2, carbs_g: 12.2, fat_g: 2.4, fiber_g: 0, sodium_mg: 107,
    saturated_fat_g: 1.5, trans_fat_g: 0, cholesterol_mg: 12, sugars_g: 12.7, added_sugars_g: 0,
    vitamin_d_mcg: 2.9, calcium_mg: 305, iron_mg: 0.1, potassium_mg: 366, vitamin_a_mcg: 142, vitamin_c_mg: 0,
    vitamin_b12_mcg: null, magnesium_mg: null, zinc_mg: null,
    source: 'fatsecret',
  });
  assert.equal(dataType, 'FatSecret');
  assert.deepEqual(missing, []);
});

test('a brand\'s shouting is tidied, and what it leaves out is missing, not zero', () => {
  const { draft, dataType, missing } = fs.toDraft(BOWL);
  assert.deepEqual([draft.name, draft.brand, draft.basis, dataType], ['Chicken Burrito Bowl', 'Chipotle', '1 bowl', 'FatSecret brand']);
  assert.equal(draft.fiber_g, null, 'not given is null');
  assert.deepEqual([draft.serving_size, draft.serving_size_unit], [null, null], 'a bowl with no weight given');
  const soda = fs.toDraft({ food_name: 'Cola', servings: { serving: { serving_description: '1 can', metric_serving_amount: '355.000', metric_serving_unit: 'ml', calories: '140' } } });
  assert.deepEqual([soda.draft.serving_size, soda.draft.serving_size_unit], [355, 'ml']);
  assert.deepEqual(missing, []);
  const bare = fs.toDraft({ food_name: 'Mystery', servings: { serving: { serving_description: '1', calories: '10', protein: '' } } });
  assert.deepEqual(bare.missing, ['protein_g', 'carbs_g', 'fat_g']);
  assert.equal(bare.draft.external_id, null);
  assert.equal(fs.toDraft({}).draft.name, 'Unnamed food');
});

// ---- asking FatSecret -------------------------------------------------------------

/** A stand-in for fetch: answers by URL and keeps every call. */
function fakeFetch(answers) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const a = typeof answers === 'function' ? answers(String(url), calls.length) : answers[String(url).startsWith(fs.TOKEN_URL) ? 'token' : 'search'];
    if (a instanceof Error) throw a;
    return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.body };
  };
  return { fn, calls };
}
const TOKEN = { body: { access_token: 'tok-1', expires_in: 86400 } };
const KEYS = { id: 'id', secret: 'shh' };

test('a search asks for a premier token once, then searches with it', async () => {
  fs.resetToken();
  const { fn, calls } = fakeFetch({ token: TOKEN, search: { body: page(MILK, BOWL) } });
  const out = await fs.searchFatSecret('1% milk', { fetchFn: fn, ...KEYS, now: 0 });
  assert.equal(out.error, '');
  assert.deepEqual(out.results.map((r) => r.draft.name), ['1% Fat Milk', 'Chicken Burrito Bowl']);

  assert.equal(calls[0].url, fs.TOKEN_URL);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Basic ${btoa('id:shh')}`);
  assert.equal(calls[0].init.body, 'grant_type=client_credentials&scope=premier');
  const search = new URL(calls[1].url);
  assert.equal(`${search.origin}${search.pathname}`, fs.SEARCH_URL);
  assert.deepEqual(Object.fromEntries(search.searchParams), {
    search_expression: '1% milk', format: 'json', max_results: String(fs.PAGE_SIZE), flag_default_serving: 'true',
  });
  assert.equal(calls[1].init.headers.Authorization, 'Bearer tok-1');

  await fs.searchFatSecret('banana', { fetchFn: fn, ...KEYS, now: 1000 });
  assert.equal(calls.filter((c) => c.url === fs.TOKEN_URL).length, 1, 'the token is kept between searches');
});

test('the token is renewed a minute before it runs out', async () => {
  fs.resetToken();
  const { fn, calls } = fakeFetch({ token: { body: { access_token: 'tok', expires_in: 3600 } }, search: { body: page(MILK) } });
  await fs.searchFatSecret('milk', { fetchFn: fn, ...KEYS, now: 0 });
  await fs.searchFatSecret('milk', { fetchFn: fn, ...KEYS, now: 3_540_000 - 1 });
  assert.equal(calls.filter((c) => c.url === fs.TOKEN_URL).length, 1);
  await fs.searchFatSecret('milk', { fetchFn: fn, ...KEYS, now: 3_540_000 });
  assert.equal(calls.filter((c) => c.url === fs.TOKEN_URL).length, 2);
});

test('an error sent with a 200 is an error, and a refused token is asked for again', async () => {
  fs.resetToken();
  const { fn, calls } = fakeFetch({ token: TOKEN, search: { body: { error: { code: 13, message: 'Invalid token' } } } });
  const out = await fs.searchFatSecret('milk', { fetchFn: fn, ...KEYS, now: 0 });
  assert.deepEqual(out, { results: [], error: '13 Invalid token' });
  await fs.searchFatSecret('milk', { fetchFn: fn, ...KEYS, now: 1 });
  assert.equal(calls.filter((c) => c.url === fs.TOKEN_URL).length, 2);

  fs.resetToken();
  const other = fakeFetch({ token: TOKEN, search: { body: { error: { code: 21, message: 'Invalid IP address detected' } } } });
  await fs.searchFatSecret('milk', { fetchFn: other.fn, ...KEYS, now: 0 });
  await fs.searchFatSecret('milk', { fetchFn: other.fn, ...KEYS, now: 1 });
  assert.equal(other.calls.filter((c) => c.url === fs.TOKEN_URL).length, 1, 'any other error keeps the token');
});

test('it never throws: no keys, a refused token, a failed search or no network are each an error string', async () => {
  fs.resetToken();
  assert.deepEqual(await fs.searchFatSecret('milk', { fetchFn: () => { throw new Error('called'); } }), { results: [], error: 'not configured' });
  const refused = fakeFetch({ token: { status: 401, body: { error: 'invalid_client' } }, search: { body: page(MILK) } });
  assert.deepEqual(await fs.searchFatSecret('milk', { fetchFn: refused.fn, ...KEYS, now: 0 }), { results: [], error: 'token 401 invalid_client' });
  const down = fakeFetch({ token: TOKEN, search: { status: 503, body: {} } });
  assert.deepEqual(await fs.searchFatSecret('milk', { fetchFn: down.fn, ...KEYS, now: 0 }), { results: [], error: '503' });
  fs.resetToken();
  const offline = fakeFetch(() => new Error('network down'));
  assert.deepEqual(await fs.searchFatSecret('milk', { fetchFn: offline.fn, ...KEYS, now: 0 }), { results: [], error: 'network down' });
});

test('a food with no calories is left out: there is nothing to log', async () => {
  fs.resetToken();
  const blank = { food_id: '9', food_name: 'Water', servings: { serving: { serving_description: '1 cup' } } };
  const { fn } = fakeFetch({ token: TOKEN, search: { body: page(blank, BOWL) } });
  const out = await fs.searchFatSecret('x', { fetchFn: fn, ...KEYS, now: 0 });
  assert.deepEqual(out.results.map((r) => r.draft.external_id), ['4242']);
});

// ---- an ingredient USDA had nothing for ------------------------------------------------

test('a food per 100 g comes from its 100 g serving, or is scaled from another weighed in grams', () => {
  const milk = fs.per100Of(MILK);
  assert.deepEqual([milk.fatsecret_id, milk.name], ['794', '1% Fat Milk']);
  assert.deepEqual([milk.per100.calories, milk.per100.protein_g, milk.per100.carbs_g, milk.per100.fat_g], [42, 3.4, 5, 1]);
  const cupOnly = fs.per100Of({ food_id: '1', food_name: 'Milk', servings: { serving: CUP } });
  assert.equal(cupOnly.per100.calories, 41.8, '102 kcal in 244 g');
  assert.equal(cupOnly.per100.sodium_mg, 43.9);
  assert.equal(cupOnly.per100.vitamin_b12_mcg, null, 'what FatSecret never gives is unknown');
  assert.equal(fs.per100Of(BOWL), null, 'a bowl with no weight can\'t be added up by the gram');
  const pinch = fs.per100Of({ servings: { serving: { metric_serving_amount: '5', metric_serving_unit: 'g', calories: '1', fat: '0.04', sodium: '' } } });
  assert.equal(pinch.per100.fat_g, 0.8, 'scaled before it is rounded: 0.04 g in 5 g, not 0');
  assert.equal(pinch.per100.sodium_mg, null, 'a blank is unknown, not zero');
  assert.equal(fs.per100Of({ servings: { serving: { metric_serving_amount: '30', metric_serving_unit: 'ml', calories: '9' } } }), null);
});

const POBLANO = {
  food_id: '11', food_name: 'Poblano Peppers', food_type: 'Generic',
  servings: { serving: { metric_serving_amount: '100', metric_serving_unit: 'g', calories: '20', protein: '0.9', carbohydrate: '4.6', fat: '0.2' } },
};
const POBLANO_BRAND = { ...POBLANO, food_id: '12', food_type: 'Brand', brand_name: 'LA COSTENA', food_name: 'Roasted Poblano Peppers' };
const SAUCE = { ...POBLANO, food_id: '13', food_name: 'Poblano Cream Sauce' };

test('an ingredient is looked up by name without a default serving, generic foods first, ranked as USDA\'s are', async () => {
  fs.resetToken();
  const { fn, calls } = fakeFetch({ token: TOKEN, search: { body: page(POBLANO_BRAND, SAUCE, POBLANO, BOWL) } });
  const out = await fs.searchFatSecretIngredient('poblano pepper', 8, { fetchFn: fn, ...KEYS, now: 0 });
  assert.equal(out.error, '');
  assert.deepEqual(out.results.map((r) => r.fatsecret_id), ['11'], 'the generic pepper; the sauce lacks "pepper", the brand waits, the bowl has no weight');
  assert.equal(out.results[0].per100.calories, 20);
  const search = new URL(calls[1].url);
  assert.deepEqual(Object.fromEntries(search.searchParams), {
    search_expression: 'poblano pepper', format: 'json', max_results: String(fs.PAGE_SIZE),
  });
});

test('a brand is taken only when no generic food matches; nothing matching is no result and no error', async () => {
  fs.resetToken();
  const brands = fakeFetch({ token: TOKEN, search: { body: page(POBLANO_BRAND, BOWL) } });
  const out = await fs.searchFatSecretIngredient('poblano pepper', 8, { fetchFn: brands.fn, ...KEYS, now: 0 });
  assert.deepEqual(out.results.map((r) => r.fatsecret_id), ['12']);
  const none = fakeFetch({ token: TOKEN, search: { body: page(BOWL) } });
  assert.deepEqual(await fs.searchFatSecretIngredient('poblano pepper', 8, { fetchFn: none.fn, ...KEYS, now: 0 }), { results: [], error: '' });
  assert.deepEqual(await fs.searchFatSecretIngredient('x', 8, {}), { results: [], error: 'not configured' });
});

test('the function asks FatSecret for an ingredient, for either app, when USDA found nothing, and says where each came from', async () => {
  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.doesNotMatch(src, /askFatSecret/, 'no app has to ask for it');
  assert.match(src, /results = ranked\.map\(\(\{ food \}\) => \(\{ \.\.\.per100g\(food\), source: "usda" \}\)\)/);
  assert.match(src, /if \(results\.length\) return \{ status: 200, body: \{ query, results \} \};\s*const fs = await searchFatSecretIngredient/);
  assert.match(src, /searchFatSecretIngredient\(query, INGREDIENT_LIMIT, \{/, "in the name as written");
  assert.match(src, /results: fs\.results\.map\(\(r\) => \(\{ \.\.\.r, source: "fatsecret" \}\)\)/);
  assert.match(src, /if \(usdaFailed && !fs\.results\.length\) return \{ status: 502,/, 'fails only when USDA is down and FatSecret has nothing');
});

test('the recipes app\'s editors may look up ingredients and read the reference, and nothing else', async () => {
  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /if \(!isMember\) \{\s*(\/\/[^\n]*\n\s*)*const editorMode = mode === "ingredient" \|\| mode === "reference";\s*const \{ data: isEditor \} = editorMode \? await supabase\.rpc\("is_editor"\) : \{ data: false \};\s*if \(!isEditor\) return json\(\{ error: "Not a Plates member\." \}, 403\);/);
  assert.ok(src.indexOf('mode = String(body?.mode') < src.indexOf('rpc("is_member")'), 'the mode is read before it decides');
});

// ---- in the function -----------------------------------------------------------------

test('the function asks FatSecret beside the others, for names only, and only fails when all three are empty', async () => {
  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /const fatsecretPromise = barcode\s*\? Promise\.resolve\(\{ results: \[\], error: "" \}\)\s*: searchFatSecret\(term, \{\s*id: Deno\.env\.get\("FATSECRET_CLIENT_ID"\),\s*secret: Deno\.env\.get\("FATSECRET_CLIENT_SECRET"\),/);
  assert.match(src, /await Promise\.all\(\[Promise\.all\(passes\), offPromise, fatsecretPromise\]\)/);
  assert.match(src, /fatsecret: fatsecret\.results,\s*fatsecretError: fatsecret\.error,/);
});

// ---- in the app ----------------------------------------------------------------------

const { Alpine, components } = await import('./helpers/app.mjs').then((m) => m.loadApp());
const { supabase } = await import('../docs/js/supabase.js');

async function search(term, data) {
  const real = { from: supabase.from, invoke: supabase.functions.invoke };
  supabase.from = () => ({ select: () => ({ order: async () => ({ data: [], error: null }) }) });
  supabase.functions.invoke = async () => ({ data, error: null });
  try {
    Alpine.store('auth').session = { user: { email: 'cgividen20@gmail.com' } };
    Object.assign(Alpine.store('recipes'), { list: [], status: 'idle', error: '', fetchedAt: 0 });
    const page = Alpine.reactive(components.logPage());
    return { page, out: await page.lookupByName(term) };
  } finally {
    supabase.from = real.from;
    supabase.functions.invoke = real.invoke;
  }
}

const usdaDraft = (name, brand) => ({
  draft: { name, brand, calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1, serving_qty: 1, serving_unit: 'serving', source: 'usda' },
  missing: [], dataType: 'Branded',
});
const offProduct = (name, brands) => ({
  code: '1', product_name: name, brands, nutriments: { 'energy-kcal_100g': 50, proteins_100g: 1, carbohydrates_100g: 1, fat_100g: 1 },
});

test('the search shows FatSecret\'s foods, USDA\'s first and FatSecret\'s before Open Food Facts\' on the same food', async () => {
  const bowl = fs.toDraft(BOWL);
  const { out } = await search('chicken burrito bowl', {
    results: [usdaDraft('Chicken Burrito Bowl', 'Qdoba')],
    off: [offProduct('Chicken Burrito Bowl', 'Chipotle'), offProduct('Chicken Burrito Bowl Kit', 'Old El Paso')],
    fatsecret: [bowl, fs.toDraft({ ...BOWL, brand_name: 'QDOBA', food_id: '5' })],
  });
  const picked = out.results.map((r) => `${r.draft.brand} · ${r.draft.source}`);
  assert.ok(picked.includes('Chipotle · fatsecret'), 'FatSecret kept over OFF for the same food');
  assert.ok(!picked.includes('Chipotle · off'));
  assert.ok(picked.includes('Qdoba · usda') && !picked.includes('Qdoba · fatsecret'), 'USDA kept over FatSecret');
  assert.ok(picked.includes('Old El Paso · off'), 'and OFF\'s others still come');
  assert.equal(out.results.find((r) => r.draft.source === 'fatsecret').source, 'FatSecret brand');
  assert.deepEqual([out.sources.fatsecret, out.sources.fatsecretError], [2, '']);
});

test('a word only FatSecret knows is not called a misspelling, and its error is reported', async () => {
  const { out } = await search('chipotle bowl', {
    results: [], unmatched: ['chipotle'], off: [], fatsecret: [fs.toDraft(BOWL)], fatsecretError: '',
  });
  assert.deepEqual(out.unmatched, []);
  const failed = await search('milk', { results: [usdaDraft('Milk', null)], off: [], fatsecretError: '21 Invalid IP' });
  assert.deepEqual([failed.out.sources.fatsecret, failed.out.sources.fatsecretError], [0, '21 Invalid IP']);
  assert.equal(failed.out.results.length, 1, 'the rest still show');
});

test('FatSecret\'s credit shows under either list when it has one of its foods', async () => {
  const { page } = await search('x', { results: [] });
  assert.equal(page.hasFatSecret([{ draft: { source: 'usda' } }]), false);
  assert.equal(page.hasFatSecret([{ draft: { source: 'usda' } }, { draft: { source: 'fatsecret' } }]), true);
  assert.equal(page.hasFatSecret(undefined), false);

  const html = await read('../docs/index.html');
  for (const list of ['onlineResults', 'mealOnlineResults']) {
    assert.match(html, new RegExp(`<a class="fatsecret-credit" x-show="hasFatSecret\\(${list}\\)" href="https://www\\.fatsecret\\.com" target="_blank" rel="noopener">Powered by fatsecret</a>`));
  }
  const css = await read('../docs/css/pages.css');
  assert.match(css, /\.fatsecret-credit \{\s*display: block;/);
});

// ---- barcodes -------------------------------------------------------------------------

test('a barcode is looked up in its 13-digit form; what can\'t be one is not looked up', () => {
  assert.equal(fs.gtin13('078742016856'), '0078742016856', 'a UPC-A gets its leading zero');
  assert.equal(fs.gtin13('5000159407236'), '5000159407236', 'an EAN-13 as it is');
  assert.equal(fs.gtin13('96385074'), '0000096385074', 'an EAN-8 padded');
  assert.equal(fs.gtin13(' 0787-4201-6856 '), '0078742016856');
  assert.equal(fs.gtin13('1234567'), null);
  assert.equal(fs.gtin13('12345678901234'), null);
  assert.equal(fs.gtin13(''), null);
});

/** Answers for the barcode and food calls, by URL. */
const barcodeFetch = (foodId, food = BOWL) => fakeFetch((url) => {
  if (url.startsWith(fs.TOKEN_URL)) return TOKEN;
  if (url.startsWith(fs.BARCODE_URL)) return { body: { food_id: { value: foodId } } };
  if (url.startsWith(fs.FOOD_URL)) return { body: { food } };
  throw new Error(`unexpected ${url}`);
});

test('a barcode FatSecret knows is its id, then that food, kept with the code as scanned', async () => {
  fs.resetToken();
  const { fn, calls } = barcodeFetch('4242');
  const out = await fs.findFatSecretBarcode('078742016856', { fetchFn: fn, ...KEYS, now: 0 });
  assert.equal(out.error, '');
  assert.equal(out.results.length, 1);
  assert.deepEqual([out.results[0].draft.name, out.results[0].draft.barcode, out.results[0].draft.source],
    ['Chicken Burrito Bowl', '078742016856', 'fatsecret']);

  const [, find, get] = calls;
  assert.deepEqual(Object.fromEntries(new URL(find.url).searchParams), { barcode: '0078742016856', format: 'json' });
  assert.ok(find.url.startsWith(`${fs.BARCODE_URL}?`));
  assert.deepEqual(Object.fromEntries(new URL(get.url).searchParams), { food_id: '4242', format: 'json', flag_default_serving: 'true' });
  assert.ok(get.url.startsWith(`${fs.FOOD_URL}?`));
  assert.equal(get.init.headers.Authorization, 'Bearer tok-1');
});

test('a barcode FatSecret doesn\'t know, or a code that isn\'t one, is no result and no error', async () => {
  fs.resetToken();
  const unknown = barcodeFetch('0');
  assert.deepEqual(await fs.findFatSecretBarcode('078742016856', { fetchFn: unknown.fn, ...KEYS, now: 0 }), { results: [], error: '' });
  assert.equal(unknown.calls.some((c) => c.url.startsWith(fs.FOOD_URL)), false, 'no food asked for');

  const none = fakeFetch(() => { throw new Error('called'); });
  assert.deepEqual(await fs.findFatSecretBarcode('123', { fetchFn: none.fn, ...KEYS, now: 0 }), { results: [], error: '' });
  assert.equal(none.calls.length, 0);

  const missing = barcodeFetch(undefined);
  assert.deepEqual((await fs.findFatSecretBarcode('078742016856', { fetchFn: missing.fn, ...KEYS, now: 0 })).results, []);
});

test('a barcode lookup reports FatSecret\'s errors rather than throwing, and keeps out a food with no calories', async () => {
  fs.resetToken();
  const refused = fakeFetch((url) => (url.startsWith(fs.TOKEN_URL) ? TOKEN : { body: { error: { code: 211, message: 'No food item detected' } } }));
  assert.deepEqual(await fs.findFatSecretBarcode('078742016856', { fetchFn: refused.fn, ...KEYS, now: 0 }),
    { results: [], error: '211 No food item detected' });
  assert.deepEqual(await fs.findFatSecretBarcode('078742016856', { fetchFn: refused.fn }), { results: [], error: 'not configured' });

  const blank = barcodeFetch('9', { food_id: '9', food_name: 'Water', servings: { serving: { serving_description: '1 cup' } } });
  assert.deepEqual((await fs.findFatSecretBarcode('078742016856', { fetchFn: blank.fn, ...KEYS, now: 0 })).results, []);
});

test('the function falls back to FatSecret for a barcode only when USDA has none, even with USDA down', async () => {
  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /import \{ findFatSecretBarcode, searchFatSecret, searchFatSecretIngredient \} from "\.\/fatsecret\.ts";/);
  assert.match(src, /const fallback = exact\.length\s*\? \{ results: \[\], error: "" \}\s*: await findFatSecretBarcode\(barcode, \{/);
  assert.match(src, /results = \[\.\.\.exact\.map\(\(food\) => \(\{ \.\.\.toDraft\(food\), score: null \}\)\), \.\.\.fallback\.results\]/);
  assert.match(src, /if \(!barcode && usdaDown && !off\.products\.length && !fatsecret\.results\.length\)/);
});

/** A scan in the app, with Open Food Facts answering `off` and the function answering `fn`. */
async function scanInApp(code, { off, fn, online = true }) {
  const realFetch = globalThis.fetch;
  const realInvoke = supabase.functions.invoke;
  const wasOnline = navigator.onLine;
  const asked = [];
  globalThis.fetch = async () => (off === 'down'
    ? { ok: false, status: 500, statusText: 'Server Error' }
    : { ok: true, status: 200, json: async () => off });
  supabase.functions.invoke = async (name, opts) => { asked.push([name, opts.body]); return fn(); };
  navigator.onLine = online;
  try {
    const page = Alpine.reactive(components.logPage());
    return { out: await page.lookupByBarcode(code), asked };
  } finally {
    globalThis.fetch = realFetch;
    supabase.functions.invoke = realInvoke;
    navigator.onLine = wasOnline;
  }
}
const OFF_FOUND = { status: 1, product: { product_name: 'Greek Plain', brands: 'Great Value', nutriments: { 'energy-kcal_100g': 59, proteins_100g: 10, carbohydrates_100g: 3.6, fat_100g: 0.4 } } };
const OFF_MISSING = { status: 0 };

test('a scan Open Food Facts knows never asks the function', async () => {
  const { out, asked } = await scanInApp('078742016856', { off: OFF_FOUND, fn: () => { throw new Error('asked'); } });
  assert.equal(out.results[0].source, 'Open Food Facts');
  assert.deepEqual(asked, []);
});

test('a scan Open Food Facts misses, or fails on, is asked of USDA and FatSecret through the function', async () => {
  const bowl = { ...fs.toDraft(BOWL) };
  bowl.draft = { ...bowl.draft, barcode: '078742016856' };
  for (const off of [OFF_MISSING, 'down']) {
    const { out, asked } = await scanInApp('078742016856', { off, fn: () => ({ data: { results: [bowl] }, error: null }) });
    assert.deepEqual(asked, [['lookup-usda', { barcode: '078742016856' }]]);
    assert.equal(out.error, '');
    assert.deepEqual(out.results.map((r) => [r.draft.name, r.source]), [['Chicken Burrito Bowl', 'FatSecret brand']]);
  }
  const usda = await scanInApp('078742016856', { off: OFF_MISSING, fn: () => ({ data: { results: [{ draft: { name: 'Greek', calories: 1 } }] }, error: null }) });
  assert.deepEqual(usda.out.results.map((r) => [r.source, r.missing]), [['USDA', []]], 'no data type reads as USDA');
});

test('when nothing knows the barcode, or the function fails, the scan says so as before; offline asks nothing', async () => {
  const nobody = await scanInApp('078742016856', { off: OFF_MISSING, fn: () => ({ data: { results: [] }, error: null }) });
  assert.deepEqual(nobody.out, { results: [], error: 'No product with that barcode. Add it by hand.' });
  const failed = await scanInApp('078742016856', { off: OFF_MISSING, fn: () => ({ data: null, error: { message: 'non-2xx' } }) });
  assert.equal(failed.out.error, 'No product with that barcode. Add it by hand.');
  const thrown = await scanInApp('078742016856', { off: OFF_MISSING, fn: () => { throw new Error('network'); } });
  assert.equal(thrown.out.error, 'No product with that barcode. Add it by hand.');
  const offline = await scanInApp('078742016856', { off: OFF_FOUND, online: false, fn: () => { throw new Error('asked'); } });
  assert.deepEqual([offline.out.error, offline.asked], ['', []]);
});
