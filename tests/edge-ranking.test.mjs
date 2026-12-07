/**
 * The USDA Edge Function's ranker.
 *
 * Imported straight from supabase/functions — Node strips the types, so this is
 * the same source Deno runs, not a copy. That matters: the client has its own
 * near-identical scorer in food.js, and the two have already drifted by hand
 * once. Testing the real file is what keeps this half honest.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const r = await import('../supabase/functions/lookup-usda/ranking.ts');

const terms = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);
const score = (q, food) => r.scoreAgainst(terms(q), food);

const sr = (description, extra = {}) => ({ description, dataType: 'SR Legacy', ...extra });
const branded = (description, brandName, extra = {}) =>
  ({ description, brandName, dataType: 'Branded', ...extra });

// ---- the bug that started it -----------------------------------------------

test('milk beats pudding made with milk', () => {
  const milk = score('milk 2%', sr('Milk, reduced fat, fluid, 2% milkfat, with added vitamin A'));
  const pudding = score('milk 2%', sr('Puddings, chocolate flavor, dry mix, prepared with 2% milk'));
  assert.ok(milk > pudding * 2, `milk ${milk} vs pudding ${pudding}`);
});

test('every pudding variant loses to every milk variant', () => {
  const milks = [
    'Milk, reduced fat, fluid, 2% milkfat, protein fortified',
    'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A',
  ].map((d) => score('milk 2%', sr(d)));

  const puddings = [
    'Puddings, vanilla, dry mix, instant, prepared with 2% milk',
    'Pudding, tapioca, ready-to-eat, made with 2% milk',
    'Cereals ready-to-eat, granola, prepared with 2% milk',
  ].map((d) => score('milk 2%', sr(d)));

  assert.ok(Math.min(...milks) > Math.max(...puddings));
});

// ---- brand handling --------------------------------------------------------

test('searching a brand does not rank by whether the maker restated it', () => {
  // "Great Value Black Tea" repeats the brand in its name; the milk does not.
  const tea = score('great value', branded('Great Value Black Tea', 'Great Value'));
  const milk = score('great value', branded('2% Reduced Fat Milk', 'Great Value'));
  assert.equal(Math.round(tea), Math.round(milk));
});

test('adding a food word to a brand search disambiguates it', () => {
  const milk = score('great value milk', branded('Great Value Whole Milk', 'Great Value'));
  const tea = score('great value milk', branded('Great Value Black Tea', 'Great Value'));
  assert.ok(milk > tea * 3, `milk ${milk} vs tea ${tea}`);
});

test('a brand word cannot win the head-noun bonus', () => {
  const butter = score('great value peanut butter', branded('Peanut Butter, Creamy', 'Great Value'));
  const cookies = score('great value peanut butter', branded('Great Value Sandwich Cookies, Peanut Butter', 'Great Value'));
  assert.ok(butter > cookies, `peanut butter ${butter} vs cookies ${cookies}`);
});

test('brand terms match whole words, not substrings', () => {
  // "myprotein".includes("protein") is true. If "protein" counted as a brand
  // word it would be worth 5 instead of 12 on a product called Impact Whey
  // Protein, and barred from the head bonus.
  const s = score('myprotein protein powder', branded('Impact Whey Protein', 'Myprotein'));
  assert.ok(s > 0);
});

test('a brand-only search returns that brand rather than scoring it zero', () => {
  const s = score('myprotein', branded('Impact Whey Protein, Chocolate Brownie', 'Myprotein'));
  assert.ok(s > 0, 'the padding penalty must not exceed the brand credit');
});

test('brandOwner counts as brand when brandName is absent', () => {
  const s = score('walmart', { description: 'Some Product', brandOwner: 'Walmart Inc', dataType: 'Branded' });
  assert.ok(s > 0);
});

// ---- head noun -------------------------------------------------------------

test('a branded name is read from its last word', () => {
  const s = score('milk', branded('Great Value Whole Milk', 'Great Value'));
  assert.ok(s > 0);
});

test('an SR description is read from its first word only', () => {
  const isMilk = score('milk', sr('Milk, reduced fat, fluid'));
  const endsInMilk = score('milk', sr('Puddings, chocolate, prepared with 2% milk'));
  assert.ok(isMilk > endsInMilk * 2, 'the tail must not qualify an SR description');
});

// ---- coverage and padding --------------------------------------------------

test('coverage multiplies, so half an answer loses to a whole one', () => {
  const half = score('milk 2%', branded('Milk Chocolate Candy Bar', 'Hershey'));
  const whole = score('milk 2%', sr('Milk, reduced fat, fluid, 2% milkfat'));
  assert.ok(whole > half * 2, `whole ${whole} vs half ${half}`);
});

test('a tight description beats a long one carrying the terms incidentally', () => {
  const tight = score('chicken breast', sr('Chicken breast, oven-roasted'));
  const padded = score('chicken breast', sr('Soup, chicken broth, canned, prepared with chicken breast and vegetables'));
  assert.ok(tight > padded);
});

test('a food matching nothing scores zero', () => {
  assert.equal(score('clementine', sr('Tangerines, (mandarin oranges), raw')), 0);
  assert.equal(score('zzz', sr('Milk')), 0);
});

test('an empty description does not throw', () => {
  assert.equal(score('milk', sr('')), 0);
  assert.equal(score('milk', {}), 0);
});

// ---- rank, floor and limit -------------------------------------------------

const candidates = [
  sr('Milk, reduced fat, fluid, 2% milkfat, with added vitamin A'),
  branded('2% Reduced Fat Milk', 'Great Value'),
  sr('Puddings, chocolate flavor, dry mix, prepared with 2% milk'),
  sr('Cocoa, hot chocolate, prepared with 2% milk'),
  branded('Milk Chocolate Candy Bar', 'Hershey'),
  sr('Bread, white, commercially prepared'),      // matches nothing
];

test('rankFoods sorts best first and drops non-matches', () => {
  const ranked = r.rankFoods(candidates, terms('milk 2%'), 10);
  assert.ok(ranked.length > 0);
  assert.equal(ranked.every((x) => x.score > 0), true);
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(ranked[i - 1].score >= ranked[i].score, 'must be descending');
  }
  assert.equal(ranked.some((x) => x.food.description.startsWith('Bread')), false);
});

test('rankFoods applies the relevance floor', () => {
  const ranked = r.rankFoods(candidates, terms('milk 2%'), 100);
  const best = ranked[0].score;
  assert.equal(ranked.every((x) => x.score >= best * r.RELEVANCE_FLOOR), true);
});

test('rankFoods respects the limit', () => {
  assert.ok(r.rankFoods(candidates, terms('milk 2%'), 2).length <= 2);
});

test('rankFoods on nothing returns nothing', () => {
  assert.deepEqual(r.rankFoods([], terms('milk'), 10), []);
});

// ---- unmatched terms -------------------------------------------------------

test('a typo is reported as a word that matched nothing', () => {
  // The candidate set has to cover the other words, or they are unmatched too —
  // which is correct, and was how this test was wrong the first time.
  const unmatched = r.unmatchedTerms(terms('2% great value mlik'), [
    branded('Great Value Black Tea', 'Great Value'),
    branded('2% Reduced Fat Milk', 'Great Value'),
  ]);
  assert.deepEqual(unmatched, ['mlik']);
});

test('a word absent from every result is reported, typo or not', () => {
  const unmatched = r.unmatchedTerms(terms('great value zzz'), [
    branded('Great Value Black Tea', 'Great Value'),
  ]);
  assert.deepEqual(unmatched, ['zzz']);
});

test('nothing is reported when every word landed', () => {
  assert.deepEqual(r.unmatchedTerms(terms('great value'), [branded('Black Tea', 'Great Value')]), []);
});

// ---- serving basis ---------------------------------------------------------

test('a branded label serving in grams becomes one serving', () => {
  const serving = r.servingOf({ servingSize: 55, servingSizeUnit: 'g', householdServingFullText: '2/3 cup' });
  assert.deepEqual(serving, { grams: 55, label: '2/3 cup', unit: 'g' });
});

test('a serving with no household text falls back to the measurement', () => {
  assert.equal(r.servingOf({ servingSize: 30, servingSizeUnit: 'ml' }).label, '30 ml');
  assert.equal(r.servingOf({ servingSize: 30, servingSizeUnit: 'ml' }).unit, 'ml', 'a volume, not a weight');
});

test('USDA label-database unit codes scale like their plain words', () => {
  // Branded records carry GRM/MLT/ONZ as often as g/ml — Crunchmaster crackers
  // arrived as 30 GRM, were refused, and landed in the form at 400 kcal/100g.
  assert.deepEqual(r.servingOf({ servingSize: 30, servingSizeUnit: 'GRM' }),
    { grams: 30, label: '30 g', unit: 'g' });
  assert.equal(r.servingOf({ servingSize: 240, servingSizeUnit: 'MLT' }).grams, 240);
  assert.equal(r.servingOf({ servingSize: 240, servingSizeUnit: 'MLT' }).unit, 'ml');
  assert.equal(r.servingOf({ servingSize: 2, servingSizeUnit: 'ONZ' }).unit, 'g', 'ounces are a weight');
  assert.equal(r.servingOf({ servingSize: 2, servingSizeUnit: 'ONZ' }).grams, 2 * 28.3495);
});

test('a serving hiding in the household text is recovered', () => {
  const serving = r.servingOf({ householdServingFullText: '15 crackers (30 g)' });
  assert.deepEqual(serving, { grams: 30, label: '15 crackers (30 g)', unit: 'g' });
  assert.equal(r.servingOf({ householdServingFullText: '1 oz' }).grams, 28.3495);
  assert.equal(r.servingOf({ householdServingFullText: '2 crackers' }), null,
    'a count with no mass still cannot be scaled');
});

test('a serving in a unit that cannot be scaled is refused', () => {
  assert.equal(r.servingOf({ servingSize: 1, servingSizeUnit: 'bar' }), null);
  assert.equal(r.servingOf({ servingSize: 0, servingSizeUnit: 'g' }), null);
  assert.equal(r.servingOf({}), null);
});

test('a household measure supplies the serving for SR and Foundation rows', () => {
  const serving = r.servingOf({ foodMeasures: [{ gramWeight: 74, disseminationText: '1 fruit' }] });
  assert.deepEqual(serving, { grams: 74, label: '1 fruit', unit: 'g' });
});

test('the first usable household measure wins', () => {
  const serving = r.servingOf({ foodMeasures: [
    { gramWeight: 0, disseminationText: 'bad' },
    { gramWeight: 120, disseminationText: '1 cup' },
  ] });
  assert.equal(serving.label, '1 cup');
});

// ---- draft mapping ---------------------------------------------------------

const nutrients = [
  { nutrientId: 1008, value: 59 },      // kcal
  { nutrientId: 1003, value: 10.6 },    // protein
  { nutrientId: 1005, value: 3.5 },     // carbs
  { nutrientId: 1004, value: 0 },       // fat
];

test('a food with a serving is stored as one serving, scaled from per-100g', () => {
  const { draft } = r.toDraft({
    description: 'CLEMENTINES, RAW', foodNutrients: nutrients,
    foodMeasures: [{ gramWeight: 74, disseminationText: '1 fruit' }],
  });
  assert.equal(draft.serving_qty, 1);
  assert.equal(draft.serving_unit, 'serving');
  assert.equal(draft.basis, '1 fruit');
  assert.equal(draft.calories, 43.7);   // 59 × 0.74
  // The basis text has nowhere to live in plates.foods: the weight does.
  assert.deepEqual([draft.serving_size, draft.serving_size_unit], [74, 'g']);
  const drink = r.toDraft({ description: 'Milk, 2%', foodNutrients: nutrients, servingSize: 240, servingSizeUnit: 'MLT' }).draft;
  assert.deepEqual([drink.serving_size, drink.serving_size_unit], [240, 'ml']);
  const ounce = r.toDraft({ description: 'Chicken breast', foodNutrients: nutrients, servingSize: 4, servingSizeUnit: 'ONZ' }).draft;
  assert.deepEqual([ounce.serving_size, ounce.serving_size_unit], [113.4, 'g']);
});

test('a food with no serving stays per 100 g and says so', () => {
  const { draft } = r.toDraft({ description: 'Milk, whole', foodNutrients: nutrients });
  assert.equal(draft.serving_qty, 100);
  assert.equal(draft.serving_unit, 'g');
  assert.equal(draft.basis, 'per 100 g');
  assert.equal(draft.calories, 59);
  assert.deepEqual([draft.serving_size, draft.serving_size_unit], [null, null], 'already in grams');
});

test('kilojoules are converted when kcal is absent', () => {
  const { draft } = r.toDraft({ description: 'Peanut butter', foodNutrients: [{ nutrientId: 1062, value: 2000 }] });
  assert.equal(draft.calories, 478);
});

test('nutrients are found by number when the id is missing', () => {
  const { draft } = r.toDraft({ description: 'X', foodNutrients: [{ nutrientNumber: '208', value: 100 }] });
  assert.equal(draft.calories, 100);
});

test('missing required macros are reported', () => {
  const { missing } = r.toDraft({ description: 'X', foodNutrients: [{ nutrientId: 1008, value: 100 }] });
  assert.deepEqual(missing.sort(), ['carbs_g', 'fat_g', 'protein_g']);
});

test('a food with no nutrients at all does not throw', () => {
  const { draft, missing } = r.toDraft({ description: 'Empty' });
  assert.equal(draft.calories, null);
  assert.equal(missing.length, 4);
});

test('an unnamed food gets a placeholder rather than an empty row', () => {
  assert.equal(r.toDraft({}).draft.name, 'Unnamed food');
});

// ---- name tidying ----------------------------------------------------------

test('shouted branded descriptions are title-cased', () => {
  assert.equal(r.tidyName('GREAT VALUE, BLACK TEA'), 'Great Value, Black Tea');
  assert.equal(r.tidyName('GREAT VALUE, 2% REDUCED FAT MILK'), 'Great Value, 2% Reduced Fat Milk');
  assert.equal(r.tidyName('CHOBANI, NON-FAT GREEK YOGURT (PLAIN)'), 'Chobani, Non-Fat Greek Yogurt (Plain)');
});

test('sentence-case descriptions are left exactly as written', () => {
  for (const name of [
    'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A',
    'Clementines, raw',
    'Peanut butter, smooth style, with salt',
  ]) {
    assert.equal(r.tidyName(name), name);
  }
});

test('tidyName leaves very short strings alone', () => {
  assert.equal(r.tidyName('AB'), 'AB');
  assert.equal(r.tidyName(''), '');
});

test('the brand is tidied as well as the description', () => {
  const { draft } = r.toDraft({ description: 'X', brandName: 'WAL-MART STORES, INC.', foodNutrients: nutrients });
  assert.equal(draft.brand, 'Wal-Mart Stores, Inc.');
});

// ---- barcodes --------------------------------------------------------------

test('UPC-A and EAN-13 forms of the same code compare equal', () => {
  assert.equal(r.normaliseUpc('078742351872'), r.normaliseUpc('0078742351872'));
});

test('normaliseUpc strips non-digits', () => {
  assert.equal(r.normaliseUpc('0-78742-35187-2'), '78742351872');
});

// ---- the client scorer must not drift from this one ------------------------

test('both scorers agree on the orderings that have already broken once', async () => {
  const { installBrowser } = await import('./helpers/browser.mjs');
  installBrowser();
  const food = await import('../docs/js/food.js');

  // Same cases, expressed for each side's input shape.
  const cases = [
    { q: 'milk 2%',
      a: { desc: 'Milk, reduced fat, fluid, 2% milkfat', brand: null },
      b: { desc: 'Puddings, chocolate, dry mix, prepared with 2% milk', brand: null } },
    { q: 'great value peanut butter',
      a: { desc: 'Peanut Butter, Creamy', brand: 'Great Value' },
      b: { desc: 'Great Value Sandwich Cookies, Peanut Butter', brand: 'Great Value' } },
  ];

  for (const { q, a, b } of cases) {
    const edgeA = r.scoreAgainst(terms(q), { description: a.desc, brandName: a.brand, dataType: a.brand ? 'Branded' : 'SR Legacy' });
    const edgeB = r.scoreAgainst(terms(q), { description: b.desc, brandName: b.brand, dataType: b.brand ? 'Branded' : 'SR Legacy' });

    const clientA = food.scoreDraft(terms(q), { name: a.desc, brand: a.brand });
    const clientB = food.scoreDraft(terms(q), { name: b.desc, brand: b.brand });

    assert.equal(edgeA > edgeB, clientA > clientB,
      `"${q}": edge says ${edgeA > edgeB}, client says ${clientA > clientB} — the two scorers have drifted`);
  }
});

// ---- the whole label, not just the six -------------------------------------

test('a USDA food maps every nutrient the label can print', () => {
  // Per 100 g, with a 30 g serving, so everything should come back at 0.3x.
  const usdaFood = {
    fdcId: 1, description: 'Test bar', dataType: 'Branded',
    servingSize: 30, servingSizeUnit: 'g',
    foodNutrients: [
      { nutrientId: 1008, value: 500 },   // calories
      { nutrientId: 1003, value: 20 },    // protein
      { nutrientId: 1005, value: 60 },    // carbs
      { nutrientId: 1004, value: 20 },    // fat
      { nutrientId: 1079, value: 10 },    // fibre
      { nutrientId: 1093, value: 400 },   // sodium
      { nutrientId: 1258, value: 5 },     // saturated fat
      { nutrientId: 1257, value: 0 },     // trans fat
      { nutrientId: 1253, value: 30 },    // cholesterol
      { nutrientId: 2000, value: 40 },    // sugars
      { nutrientId: 1235, value: 25 },    // added sugars
      { nutrientId: 1087, value: 200 },   // calcium
      { nutrientId: 1089, value: 4 },     // iron
      { nutrientId: 1092, value: 300 },   // potassium
      { nutrientId: 1114, value: 2 },     // vitamin D
      { nutrientId: 1106, value: 300 },   // vitamin A, RAE
      { nutrientId: 1162, value: 20 },    // vitamin C
      { nutrientId: 1178, value: 2 },     // B12
      { nutrientId: 1090, value: 100 },   // magnesium
      { nutrientId: 1095, value: 5 },     // zinc
    ],
  };

  const { draft } = r.toDraft(usdaFood);

  assert.equal(draft.calories, 150, '500 per 100 g over a 30 g serving');
  assert.equal(draft.saturated_fat_g, 1.5);
  assert.equal(draft.trans_fat_g, 0, 'a published zero is not a gap');
  assert.equal(draft.cholesterol_mg, 9);
  assert.equal(draft.sugars_g, 12);
  assert.equal(draft.added_sugars_g, 7.5);
  assert.equal(draft.calcium_mg, 60);
  assert.equal(draft.iron_mg, 1.2);
  assert.equal(draft.potassium_mg, 90);
  assert.equal(draft.vitamin_d_mcg, 0.6);
  assert.equal(draft.vitamin_a_mcg, 90);
  assert.equal(draft.vitamin_c_mg, 6);
  assert.equal(draft.vitamin_b12_mcg, 0.6);
  assert.equal(draft.magnesium_mg, 30);
  assert.equal(draft.zinc_mg, 1.5);
});

test('USDA reports the new five by nutrient number too', () => {
  const { draft } = r.toDraft({
    fdcId: 4, description: 'By number', dataType: 'Branded',
    foodNutrients: [
      { nutrientNumber: '208', value: 100 },
      { nutrientNumber: '320', value: 50 }, { nutrientNumber: '401', value: 4 },
      { nutrientNumber: '418', value: 0.5 }, { nutrientNumber: '304', value: 25 },
      { nutrientNumber: '309', value: 1.1 },
    ],
  });
  assert.deepEqual([draft.vitamin_a_mcg, draft.vitamin_c_mg, draft.vitamin_b12_mcg, draft.magnesium_mg, draft.zinc_mg],
    [50, 4, 0.5, 25, 1.1]);
});

test('a nutrient USDA does not publish stays null, not zero', () => {
  const { draft } = r.toDraft({
    fdcId: 2, description: 'Sparse', dataType: 'Branded',
    foodNutrients: [{ nutrientId: 1008, value: 100 }, { nutrientId: 1003, value: 5 }],
  });

  assert.equal(draft.calories, 100);
  assert.equal(draft.saturated_fat_g, null);
  assert.equal(draft.calcium_mg, null);
});

test('nutrientNumber still works where nutrientId is absent', () => {
  // The two identifiers are not consistently populated, which is why pick()
  // carries both — the new rows have to honour that too.
  const { draft } = r.toDraft({
    fdcId: 3, description: 'By number', dataType: 'Branded',
    foodNutrients: [
      { nutrientNumber: '208', value: 100 },
      { nutrientNumber: '606', value: 3 },
      { nutrientNumber: '301', value: 150 },
    ],
  });

  assert.equal(draft.calories, 100);
  assert.equal(draft.saturated_fat_g, 3);
  assert.equal(draft.calcium_mg, 150);
});

// ---- ingredients (a cooked batch's changes) ---------------------------------------

const top = (query, descriptions) =>
  r.rankIngredients(descriptions.map((d) => sr(d)), query, 8).map((x) => x.food.description)[0];

test('an ingredient\'s words, stripped of how it was cut, in USDA\'s spelling', () => {
  assert.deepEqual(r.ingredientTerms('diced green chile'), { required: ['green', 'chili'], soft: [], optional: [], search: 'green chili' });
  assert.deepEqual(r.ingredientTerms('3 Poblano Peppers'), { required: ['pepper', 'hot', 'chili', 'green'], soft: [], optional: [], search: 'pepper hot chili green' });
  assert.deepEqual(r.ingredientTerms('frozen corn'), { required: ['corn'], soft: ['frozen'], optional: [], search: 'frozen corn' });
  assert.deepEqual(r.ingredientTerms('boneless skinless chicken breasts'), { required: ['chicken', 'breast'], soft: [], optional: [], search: 'chicken breast' });
});

test('the plain food beats a dish made from it', () => {
  assert.equal(top('chicken breast', [
    'Chicken breast tenders, breaded, uncooked',
    'Chicken breast, roll, oven-roasted',
    'Chicken breast, deli, rotisserie seasoned, sliced, prepackaged',
    'Chicken, broilers or fryers, breast, meat only, raw',
  ]), 'Chicken, broilers or fryers, breast, meat only, raw');
  assert.equal(top('cottage cheese', [
    'Cheese, cottage, with vegetables',
    'Cheese, cottage, creamed, with fruit',
    'Cheese, cottage, lowfat, 1% milkfat',
  ]), 'Cheese, cottage, lowfat, 1% milkfat');
  assert.equal(top('frozen corn', [
    'Corn dogs, frozen, prepared',
    'Corn grain, white',
    'Corn, sweet, yellow, frozen, kernels cut off cob, boiled, drained, without salt',
  ]), 'Corn, sweet, yellow, frozen, kernels cut off cob, boiled, drained, without salt', 'a long plain entry in the state asked for');
  assert.equal(top('chicken breast', [
    'Chicken, broilers or fryers, breast, meat and skin, raw',
    'Chicken, broiler or fryers, breast, skinless, boneless, meat only, raw',
  ]), 'Chicken, broiler or fryers, breast, skinless, boneless, meat only, raw', 'skinless unless skin is asked for');
  assert.equal(top('chicken breast with skin', [
    'Chicken, broilers or fryers, breast, meat and skin, raw',
    'Chicken, broiler or fryers, breast, skinless, boneless, meat only, raw',
  ]), 'Chicken, broilers or fryers, breast, meat and skin, raw');
  assert.equal(top('great northern bean', [
    'Chili with beans, canned',
    'Beans, great northern, mature seeds, canned',
  ]), 'Beans, great northern, mature seeds, canned');
});

test('raw is preferred unless a state was asked for', () => {
  const peppers = ['Peppers, hot chili, green, canned, pods, excluding seeds', 'Peppers, hot chili, green, raw'];
  assert.equal(top('poblano pepper', [...peppers, 'Pepper, banana, raw']), 'Peppers, hot chili, green, raw');
  assert.equal(top('canned green chile', ['Peppers, chili, green, canned', 'Peppers, hot chili, green, raw']), 'Peppers, chili, green, canned');
});

test('every word that says what it is is needed; one that says which kind is not', () => {
  assert.equal(r.scoreIngredient({ required: ['banana', 'pepper'], soft: [] }, sr('Peppers, hot chili, green, raw')), 0);
  assert.equal(top('smoked paprika', ['Spices, paprika']), 'Spices, paprika');
  assert.deepEqual(r.rankIngredients([sr('Onions, raw')], 'unobtainium', 8), []);
  assert.deepEqual(r.rankIngredients([sr('Onions, raw')], 'diced', 8), [], 'nothing left to look for');
});

// The household's saved matches, every one the old ranking's top pick, were
// these wrong foods: the descriptions are USDA's own, from those rows.
test('the wrong foods the old ranking picked lose to the food itself', () => {
  assert.equal(top('milk', [
    'Milk, buttermilk, dried',
    'Milk, human, mature, fluid',
    'Milk, nonfat, fluid, with added vitamin A and vitamin D (fat free or skim)',
    'Milk, whole, 3.25% milkfat, with added vitamin D',
  ]), 'Milk, whole, 3.25% milkfat, with added vitamin D', '"with added vitamin D" is not a dish made with milk');
  assert.equal(top('eggs', ['Egg, white, raw, fresh', 'Egg, yolk, raw, fresh', 'Egg, whole, raw, fresh']), 'Egg, whole, raw, fresh');
  assert.equal(top('egg white', ['Egg, whole, raw, fresh', 'Egg, white, raw, fresh']), 'Egg, white, raw, fresh');
  assert.equal(top('lemon', ['Lemon juice, raw', 'Lemon peel, raw', 'Lemons, raw, without peel']), 'Lemons, raw, without peel');
  assert.equal(top('lemon juice', ['Lemons, raw, without peel', 'Lemon juice, raw']), 'Lemon juice, raw');
  assert.equal(top('cinnamon', ['Cinnamon buns, frosted (includes honey buns)', 'Spices, cinnamon, ground']), 'Spices, cinnamon, ground');
  assert.equal(top('jalapeño', ['Beverages, PEPSICO QUAKER, Gatorade, G performance O 2, ready-to-drink.', 'Peppers, jalapeno, raw']),
    'Peppers, jalapeno, raw', 'accents dropped, and "o" is not a word of it');
  assert.equal(top('water', ['Water convolvulus,raw', 'Beverages, water, tap, drinking']), 'Beverages, water, tap, drinking');
  assert.equal(top('pepper', ['Pepper, banana, raw', 'Spices, pepper, black']), 'Spices, pepper, black', 'salt and pepper');
  assert.equal(top('bacon', ['Bacon, meatless', 'Pork, cured, bacon, unprepared']), 'Pork, cured, bacon, unprepared');
  assert.equal(top('sweet potato', ['Sweet potato leaves, raw', 'Sweet potato, raw, unprepared (Includes foods for USDA\'s Food Distribution Program)']),
    'Sweet potato, raw, unprepared (Includes foods for USDA\'s Food Distribution Program)');
  assert.equal(top('olive oil', ['Oil, corn, peanut, and olive', 'Oil, olive, salad or cooking']), 'Oil, olive, salad or cooking');
  assert.equal(top('ground nutmeg', ['Oil, nutmeg butter', 'Spices, nutmeg, ground']), 'Spices, nutmeg, ground');
  assert.equal(top('ground ginger', ['Ginger root, raw', 'Spices, ginger, ground']), 'Spices, ginger, ground');
  assert.equal(top('ground beef', ['Beef, cured, corned beef, brisket, raw', 'Beef, variety meats and by-products, liver, raw',
    'Beef, ground, 80% lean meat / 20% fat, raw']), 'Beef, ground, 80% lean meat / 20% fat, raw');
  assert.equal(top('whole milk', ['Milk, human, mature, fluid', 'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D',
    'Milk, whole, 3.25% milkfat, with added vitamin D']), 'Milk, whole, 3.25% milkfat, with added vitamin D');
  assert.equal(top('creamy peanut butter', ['Peanut butter with omega-3, creamy', 'Peanut butter, smooth style, with salt']),
    'Peanut butter, smooth style, with salt', 'the kind is worth less than being the plain food');
  assert.equal(top('baking powder', ['Leavening agents, baking powder, low-sodium', 'Leavening agents, baking powder, double-acting, sodium aluminum sulfate']),
    'Leavening agents, baking powder, double-acting, sodium aluminum sulfate');
  assert.equal(top('salted peanut', ['Nuts, mixed nuts, oil roasted, without peanuts, lightly salted', 'Peanuts, all types, oil-roasted, with salt']),
    'Peanuts, all types, oil-roasted, with salt', '"without peanuts" is not peanuts');
  assert.equal(top('rice', ['Rice, brown, long-grain, raw', 'Rice, white, long-grain, regular, raw, enriched']), 'Rice, white, long-grain, regular, raw, enriched');
  assert.equal(top('sugar', ['Sugars, brown', 'Sugars, granulated']), 'Sugars, granulated');
  assert.equal(top('beef broth', ['Soup, beef broth, cubed, dry', 'Soup, beef broth or bouillon, canned, ready-to-serve']),
    'Soup, beef broth or bouillon, canned, ready-to-serve');
});

// The household's saved matches, run again through the ranking above, still
// picked these wrong foods: the descriptions are USDA's own.
test('a plain name is the plain food, not another one named after it', () => {
  const milks = ['Nuts, coconut milk, raw (liquid expressed from grated meat and water)', 'Milk, sheep, fluid',
    'Milk, goat, fluid, with added vitamin D', 'Milk, whole, 3.25% milkfat, with added vitamin D'];
  assert.equal(top('milk', milks), 'Milk, whole, 3.25% milkfat, with added vitamin D');
  assert.equal(top('coconut milk', milks), 'Nuts, coconut milk, raw (liquid expressed from grated meat and water)');
  assert.equal(top('cream', ['Nuts, coconut cream, raw (liquid expressed from grated meat)', 'Cream, fluid, heavy whipping']),
    'Cream, fluid, heavy whipping', 'coconut cream is filed under nuts');
  assert.equal(top('bacon', ['Bacon, turkey, unprepared', 'Pork, cured, bacon, unprepared']), 'Pork, cured, bacon, unprepared');
  assert.equal(top('turkey bacon', ['Pork, cured, bacon, unprepared', 'Bacon, turkey, unprepared']), 'Bacon, turkey, unprepared');
  assert.equal(top('vanilla', ['SILK Vanilla, soymilk', 'Ice creams, vanilla', 'Vanilla extract']), 'Vanilla extract');
  assert.equal(top('fat free milk', ['Milk, chocolate, fat free, with added vitamin A and vitamin D',
    'Milk, nonfat, fluid, with added vitamin A and vitamin D (fat free or skim)']),
    'Milk, nonfat, fluid, with added vitamin A and vitamin D (fat free or skim)');
  assert.equal(top('salted peanut', ['Peanuts, spanish, raw', 'Peanuts, all types, oil-roasted, with salt']),
    'Peanuts, all types, oil-roasted, with salt', 'USDA says salted as "with salt"');
  assert.equal(top('unsalted butter', ['Butter, salted', 'Butter, without salt']), 'Butter, without salt');
  assert.equal(top('reduced-fat feta', ['Cheese, feta']), 'Cheese, feta', 'the kind is not a word it must have');
  assert.equal(top('chicken bone broth', ['Fish broth', 'Soup, chicken broth, ready-to-serve']), 'Soup, chicken broth, ready-to-serve');
  assert.deepEqual(r.rankIngredients([sr('Cookies, chocolate chip, refrigerated dough')], 'chocolate chips', 8), [], 'dough is not chips');
  assert.deepEqual(r.rankIngredients([sr('Cookies, chocolate chip, soft-type')], 'chocolate chips', 8), [], 'cookies are not chips');
  assert.deepEqual(r.rankIngredients([sr('Waffles, chocolate chip, frozen, ready-to-heat')], 'chocolate chips', 8), [], 'nor waffles');
  assert.deepEqual(r.rankIngredients([sr('Ice creams, BREYERS, All Natural Light Mint Chocolate Chip')], 'chocolate chips', 8), [], 'nor ice cream');
  const greek = ['Yogurt, Greek, Blueberry, CHOBANI', 'Yogurt, Greek, 2% fat, apricot, CHOBANI', 'Yogurt, Greek, fruit, whole milk',
    'Yogurt, Greek, plain, whole milk', 'Yogurt, Greek, plain, lowfat', 'Yogurt, Greek, plain, nonfat'];
  assert.equal(top('greek yogurt', greek), 'Yogurt, Greek, plain, nonfat', 'the household\'s Greek yogurt is plain nonfat, not a flavour');
  assert.equal(top('plain greek yogurt', greek), 'Yogurt, Greek, plain, nonfat');
  assert.equal(top('blueberry greek yogurt', greek), 'Yogurt, Greek, Blueberry, CHOBANI', 'unless a flavour was asked for');
  assert.equal(top('full fat cold greek yogurt', [...greek, 'Yogurt, Greek, 2% fat, plain, CHOBANI']),
    'Yogurt, Greek, plain, whole milk', 'or full fat, which is whole milk, not 2% fat');
  assert.equal(top('butter', ['Butter, Clarified butter (ghee)', 'Butter, salted']), 'Butter, salted', 'butter is not ghee');
});

test('a food missing a word that says what the ingredient is, or far from it, is no match, and FatSecret is asked instead', () => {
  const none = (query, descriptions) => assert.deepEqual(r.rankIngredients(descriptions.map((d) => sr(d)), query, 8), [], query);
  none('coconut flake', ['Onions, dehydrated flakes']);
  none('romaine lettuce heart', ['Hearts of palm, raw']);
  none('red curry paste', ['Nuts, almond paste']);
  none('stew meat', ['Meat extender']);
  none('kalamata olive', ['Olive loaf, pork']);
  none('canned artichoke hearts in water', ['Fish, tuna, light, canned in water, drained solids']);
  none('canned water chestnut', ['Nuts, chestnuts, chinese, dried']);
  none('flax meal', ['Soy meal, defatted, raw']);
  none('italian seasoning', ['Seasoning mix, dry, chili, original']);
  none('ranch dressing mix', ['Beverages, Cocoa mix, powder']);
  none('chocolate chips', ['Cookies, chocolate chip, dry mix'], 'there, but far from it');
  none('coconut sugar', ['Breakfast bars, oats, sugar, raisins, coconut (include granola bar)']);
  none('crushed red pepper flake', ['Onions, dehydrated flakes']);
  none('chicken bone broth', ['Fish broth']);
});

test('the words of an ingredient: joining words and how it was cut go, the kind is optional, a few names are USDA\'s', () => {
  assert.deepEqual(r.ingredientTerms('ground beef'), { required: ['beef'], soft: [], optional: ['ground'], search: 'ground beef' });
  assert.deepEqual(r.ingredientTerms('chicken breast with skin').required, ['chicken', 'breast', 'skin']);
  assert.deepEqual(r.ingredientTerms('salt to taste').required, ['salt']);
  assert.equal(r.ingredientTerms('pepper').search, 'pepper black');
  assert.equal(r.ingredientTerms('black pepper').search, 'black pepper');
  assert.equal(r.ingredientTerms('pepper', { usdaWords: false }).search, 'pepper');
  assert.equal(r.ingredientTerms('jalapeño pepper').search, 'jalapeno pepper');
  assert.deepEqual(r.ingredientTerms('light').required, ['light'], 'a name that is only a kind still needs it');
});

test('an ingredient can be kept in its own words, for FatSecret, which names foods as people do', () => {
  assert.deepEqual(r.ingredientTerms('3 Poblano Peppers', { usdaWords: false }), { required: ['poblano', 'pepper'], soft: [], optional: [], search: 'poblano pepper' });
  assert.equal(r.ingredientTerms('chopped cilantro', { usdaWords: false }).search, 'cilantro');
  const foods = [sr('Poblano Peppers'), sr('Peppers, hot chili, green, raw')];
  assert.deepEqual(r.rankIngredients(foods, 'poblano pepper', 5, { usdaWords: false }).map((x) => x.food.description), ['Poblano Peppers']);
  assert.deepEqual(r.rankIngredients(foods, 'poblano pepper', 5).map((x) => x.food.description), ['Peppers, hot chili, green, raw'], 'USDA\'s words by default, as before');
});
