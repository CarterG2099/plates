/**
 * measures.js — how many of a Walmart product a shopping-list line needs.
 *
 * A recipe says "1½ cup black bean"; the product is "Great Value Black Beans,
 * 15 oz Can". When the two are in the same kind of measure (ounces and pounds,
 * cups and fluid ounces, three limes and limes sold each) it is arithmetic.
 * When they aren't (a cup of beans against a can's weight, one onion against a
 * 3 lb bag) it needs what a cup, or one, of that ingredient weighs.
 *
 * Those weights come from REFERENCE below first, and otherwise from what Gemini
 * was asked once and the answer kept (plates.ingredient_measures), so nothing
 * here touches the network and the same question is never asked twice.
 *
 * REFERENCE is typical values for home cooking — a cup of an ingredient as
 * recipes usually mean it (chopped, shredded, drained), one of a thing as it is
 * sold. They are approximate, from general knowledge rather than one source:
 * close enough to choose between one can and two, which is all they are for.
 */

/** Grams per unit, for weights a recipe or a label can be in. */
export const MASS = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };

/** Millilitres per unit. A pinch is a sixteenth of a teaspoon. */
export const VOLUME = {
  ml: 1, l: 1000, tsp: 4.92892, tbsp: 14.7868, cup: 236.588, 'fl oz': 29.5735, pinch: 0.308,
  pint: 473.176, quart: 946.353, gallon: 3785.41,
};

const CUP_ML = VOLUME.cup;

/**
 * Containers a recipe counts in whose size it didn't give: one of the
 * product, whatever it holds. (A size it did give is used instead; see
 * lineAmount. A can without one is weighed as the common 15 oz can.)
 */
export const PACKAGES = new Set(['package', 'jar', 'bottle', 'box', 'bag']);

/** A recipe "can" with nothing better known: the common 15 oz can. */
const CAN_GRAMS = 425;

/**
 * Typical weights in grams: per US cup (`cup`), per one as sold (`each` — a
 * head, a bulb, a breast, a tortilla), and per `clove`, `slice`, `bunch` or
 * `can` where recipes count in those. Keyed the way plan-week names
 * ingredients: lower case, singular.
 */
export const REFERENCE = {
  // vegetables
  onion: { cup: 160, each: 150 },
  'red onion': { cup: 160, each: 150 },
  'yellow onion': { cup: 160, each: 150 },
  'white onion': { cup: 160, each: 150 },
  'green onion': { cup: 100, each: 15, bunch: 100 },
  scallion: { cup: 100, each: 15, bunch: 100 },
  shallot: { cup: 160, each: 40 },
  garlic: { cup: 136, each: 50, clove: 5 },
  'bell pepper': { cup: 150, each: 160 },
  'red bell pepper': { cup: 150, each: 160 },
  'green bell pepper': { cup: 150, each: 160 },
  jalapeno: { cup: 90, each: 14 },
  'poblano pepper': { cup: 150, each: 120 },
  tomato: { cup: 180, each: 125 },
  'roma tomato': { cup: 180, each: 62 },
  'cherry tomato': { cup: 150, each: 17 },
  potato: { cup: 150, each: 210 },
  'russet potato': { cup: 150, each: 210 },
  'red potato': { cup: 150, each: 170 },
  'sweet potato': { cup: 133, each: 130 },
  carrot: { cup: 128, each: 61 },
  celery: { cup: 100, each: 40, bunch: 450 },
  cucumber: { cup: 120, each: 300 },
  zucchini: { cup: 124, each: 200 },
  'yellow squash': { cup: 124, each: 200 },
  'butternut squash': { cup: 140, each: 1000 },
  broccoli: { cup: 91, each: 225 },
  cauliflower: { cup: 107, each: 600 },
  spinach: { cup: 30, bunch: 340 },
  'baby spinach': { cup: 30 },
  kale: { cup: 21, bunch: 200 },
  lettuce: { cup: 47, each: 600 },
  'romaine lettuce': { cup: 47, each: 600 },
  cabbage: { cup: 89, each: 900 },
  'red cabbage': { cup: 89, each: 900 },
  mushroom: { cup: 70, each: 18 },
  avocado: { cup: 150, each: 170 },
  ginger: { cup: 96, each: 30 },
  corn: { cup: 150, each: 100 },
  'green bean': { cup: 110 },
  pea: { cup: 145 },
  asparagus: { cup: 134, each: 16, bunch: 450 },
  'brussels sprout': { cup: 88, each: 19 },
  eggplant: { cup: 82, each: 450 },
  'mixed vegetable': { cup: 135 },
  // herbs
  cilantro: { cup: 16, bunch: 50 },
  parsley: { cup: 60, bunch: 60 },
  basil: { cup: 24, bunch: 30 },
  mint: { cup: 20, bunch: 30 },
  dill: { cup: 9, bunch: 25 },
  // fruit
  lemon: { cup: 210, each: 84 },
  lime: { cup: 210, each: 67 },
  'lemon juice': { cup: 244 },
  'lime juice': { cup: 246 },
  // "zest of 1 lemon": one fruit's worth
  'lemon zest': { each: 2 },
  'lime zest': { each: 1 },
  banana: { cup: 150, each: 118 },
  apple: { cup: 125, each: 182 },
  blueberry: { cup: 148 },
  strawberry: { cup: 152, each: 12 },
  raspberry: { cup: 123 },
  mango: { cup: 165, each: 200 },
  pineapple: { cup: 165, each: 900 },
  orange: { cup: 180, each: 140 },
  // beans and cans (drained, a cup; the can as sold)
  bean: { cup: 172, can: CAN_GRAMS },
  'black bean': { cup: 172, can: CAN_GRAMS },
  'kidney bean': { cup: 177, can: CAN_GRAMS },
  'pinto bean': { cup: 171, can: CAN_GRAMS },
  'great northern bean': { cup: 177, can: CAN_GRAMS },
  'cannellini bean': { cup: 177, can: CAN_GRAMS },
  chickpea: { cup: 164, can: CAN_GRAMS },
  'garbanzo bean': { cup: 164, can: CAN_GRAMS },
  'refried bean': { cup: 238, can: 454 },
  lentil: { cup: 192 },
  'diced tomato': { cup: 240, can: 411 },
  'fire-roasted diced tomato': { cup: 240, can: 411 },
  'crushed tomato': { cup: 242, can: 794 },
  'tomato sauce': { cup: 245, can: 425 },
  'tomato paste': { cup: 262, can: 170 },
  'diced green chile': { cup: 240, can: 113 },
  'green chile': { cup: 240, can: 113 },
  'coconut milk': { cup: 226, can: 400 },
  salsa: { cup: 260 },
  'salsa verde': { cup: 250 },
  'enchilada sauce': { cup: 250, can: 283 },
  // broths and liquids
  broth: { cup: 240 },
  'chicken broth': { cup: 240 },
  'chicken bone broth': { cup: 240 },
  'chicken stock': { cup: 240 },
  'beef broth': { cup: 240 },
  'vegetable broth': { cup: 240 },
  water: { cup: 237 },
  // grains and bread (uncooked unless named; a cooked one is tried before them, see gramsPer)
  rice: { cup: 185 },
  'cooked rice': { cup: 158 },
  'cooked white rice': { cup: 158 },
  'cooked brown rice': { cup: 195 },
  'cooked quinoa': { cup: 185 },
  'cooked pasta': { cup: 140 },
  'cooked spaghetti': { cup: 140 },
  'cooked penne': { cup: 140 },
  'cooked macaroni': { cup: 140 },
  'white rice': { cup: 185 },
  'brown rice': { cup: 190 },
  'jasmine rice': { cup: 185 },
  'basmati rice': { cup: 185 },
  quinoa: { cup: 170 },
  oat: { cup: 81 },
  'rolled oat': { cup: 81 },
  flour: { cup: 125 },
  'all-purpose flour': { cup: 125 },
  'whole wheat flour': { cup: 120 },
  pasta: { cup: 100 },
  spaghetti: { cup: 100 },
  penne: { cup: 100 },
  macaroni: { cup: 105 },
  'egg noodle': { cup: 38 },
  breadcrumb: { cup: 108 },
  'panko breadcrumb': { cup: 60 },
  panko: { cup: 60 },
  tortilla: { each: 45 },
  'flour tortilla': { each: 45 },
  'corn tortilla': { each: 26 },
  bread: { slice: 28, each: 570 },
  'hamburger bun': { each: 50 },
  'tortilla chip': { cup: 28 },
  // dairy and eggs
  milk: { cup: 244 },
  'heavy cream': { cup: 238 },
  'half and half': { cup: 242 },
  'sour cream': { cup: 230 },
  yogurt: { cup: 245 },
  'greek yogurt': { cup: 245 },
  'cottage cheese': { cup: 226 },
  'cream cheese': { cup: 232 },
  butter: { cup: 227, each: 113 },
  cheese: { cup: 113, slice: 21 },
  'cheddar cheese': { cup: 113, slice: 21 },
  'shredded cheese': { cup: 113 },
  'mozzarella cheese': { cup: 113, slice: 21 },
  'monterey jack cheese': { cup: 113, slice: 21 },
  'mexican cheese': { cup: 113 },
  'parmesan cheese': { cup: 100 },
  'feta cheese': { cup: 150 },
  egg: { cup: 243, each: 50 },
  'egg white': { cup: 243, each: 33 },
  // meat and fish (raw unless named)
  'chicken breast': { cup: 140, each: 225 },
  'chicken thigh': { cup: 140, each: 115 },
  chicken: { cup: 140 },
  'ground beef': { cup: 225 },
  'ground turkey': { cup: 225 },
  'ground pork': { cup: 225 },
  bacon: { slice: 28 },
  sausage: { each: 75 },
  shrimp: { cup: 145, each: 15 },
  salmon: { each: 170 },
  steak: { each: 225 },
  'pork chop': { each: 200 },
  'pork tenderloin': { each: 450 },
  ham: { cup: 140, slice: 28 },
  'deli turkey': { slice: 28 },
  // oils, sauces, sweeteners
  'olive oil': { cup: 216 },
  'vegetable oil': { cup: 218 },
  'canola oil': { cup: 218 },
  'avocado oil': { cup: 218 },
  'coconut oil': { cup: 218 },
  oil: { cup: 218 },
  'cooking spray': { cup: 218 },
  'soy sauce': { cup: 255 },
  vinegar: { cup: 240 },
  'apple cider vinegar': { cup: 240 },
  'rice vinegar': { cup: 240 },
  'balsamic vinegar': { cup: 255 },
  ketchup: { cup: 240 },
  mustard: { cup: 250 },
  'dijon mustard': { cup: 250 },
  mayonnaise: { cup: 220 },
  'peanut butter': { cup: 258 },
  'hot sauce': { cup: 240 },
  sriracha: { cup: 270 },
  'worcestershire sauce': { cup: 270 },
  'bbq sauce': { cup: 280 },
  'barbecue sauce': { cup: 280 },
  'ranch dressing': { cup: 240 },
  sugar: { cup: 200 },
  'granulated sugar': { cup: 200 },
  'brown sugar': { cup: 220 },
  'powdered sugar': { cup: 120 },
  honey: { cup: 340 },
  'maple syrup': { cup: 315 },
  'vanilla extract': { cup: 208 },
  // baking
  'baking powder': { cup: 192 },
  'baking soda': { cup: 220 },
  cornstarch: { cup: 128 },
  'cocoa powder': { cup: 86 },
  'chocolate chip': { cup: 170 },
  // nuts and dried fruit
  almond: { cup: 143 },
  walnut: { cup: 117 },
  pecan: { cup: 109 },
  peanut: { cup: 146 },
  cashew: { cup: 137 },
  raisin: { cup: 145 },
  'shredded coconut': { cup: 85 },
  // spices
  salt: { cup: 292 },
  'kosher salt': { cup: 240 },
  pepper: { cup: 116 },
  'black pepper': { cup: 116 },
  'chili powder': { cup: 128 },
  cumin: { cup: 96 },
  paprika: { cup: 109 },
  'smoked paprika': { cup: 109 },
  'garlic powder': { cup: 155 },
  'onion powder': { cup: 115 },
  oregano: { cup: 48 },
  'dried oregano': { cup: 48 },
  cinnamon: { cup: 125 },
  'italian seasoning': { cup: 48 },
  'taco seasoning': { cup: 180 },
  'red pepper flake': { cup: 85 },
  thyme: { cup: 43 },
  'dried thyme': { cup: 43 },
  cayenne: { cup: 85 },
  'cayenne pepper': { cup: 85 },
  'curry powder': { cup: 100 },
  'ground ginger': { cup: 87 },
  nutmeg: { cup: 112 },
  'bay leaf': { each: 0.2 },
};

/**
 * The units a weight can be learned for: the ones a recipe counts in, a cup
 * for volume, and the containers ("1 jar marinara"), which a recipe can't be
 * added up without weighing.
 */
export const LEARNABLE = ['cup', 'each', 'clove', 'slice', 'bunch', 'can', ...PACKAGES];

/** One word, singular: "onions" is weighed as onion. */
export function singular(w) {
  // A word that only looks plural (molasses, swiss) is cut the same way in the key and the name, so still matches.
  if (w.length <= 3 || !w.endsWith('s')) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;                     // berries
  if (/(oes|ches|shes|xes)$/.test(w)) return w.slice(0, -2);              // tomatoes, peaches, radishes, boxes
  return w.slice(0, -1);                                                  // beans, chiles
}

/** The key an ingredient's rows are kept under: lower case, single spaces. */
export function ingredientKey(name) {
  return String(name ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * A recipe line's amount in its own unit, a sized container in its size's:
 * "2 can (15 oz)" is 30 oz, which is what a product's size is compared with.
 * After a weight or a volume the brackets are the same amount said another
 * way, not one of several: "2 lb (907g)" is 907 g, not two of them.
 */
export function lineAmount(item) {
  const sized = item?.qty != null && item.size?.qty > 0 && item.size?.unit;
  if (!sized) return { qty: item?.qty ?? null, unit: item?.unit ?? null };
  const restated = item.unit in MASS || item.unit in VOLUME;
  return { qty: restated ? item.size.qty : item.qty * item.size.qty, unit: item.size.unit };
}

/**
 * An amount as a quantity of one kind: grams, millilitres, or a count of some
 * unit ("each", "clove", "can", "package"…). A recipe line with no unit is a
 * count of each.
 */
export function amountOf(qty, unit) {
  if (qty == null) return null;
  if (unit in MASS) return { kind: 'g', value: qty * MASS[unit] };
  if (unit in VOLUME) return { kind: 'ml', value: qty * VOLUME[unit] };
  return { kind: 'count', value: qty, unit: unit || 'each' };
}

/**
 * A product's size, read from its name: "15 oz Can", "Half Gallon, 64 fl oz",
 * "3 lb Bag", "10 Count", "Fresh Banana, Each". A volume wins over a weight
 * when a name has both, as "64 fl oz" is what a jug of milk holds. null when the
 * name doesn't say.
 */
const VULGAR = { '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 1 / 8 };

/** "1 1/2", "1½", "½" and "1/2" as decimals, so a size reads them as one number. */
function decimalFractions(text) {
  return text
    .replace(/(\d+)?\s*([½¼¾⅓⅔⅛])/g, (_, whole, f) => String((Number(whole) || 0) + VULGAR[f]))
    .replace(/(\d+)\s+(\d+)\/(\d+)/g, (_, w, a, b) => String(Number(w) + Number(a) / Number(b)))
    .replace(/(\d+)\/(\d+)/g, (_, a, b) => String(Number(a) / Number(b)));
}

export function sizeOf(name) {
  const s = decimalFractions(String(name ?? '').toLowerCase().replace(/(\d),(\d)/g, '$1$2'));
  // A number and its unit, apart, together or hyphenated: "3 lb", "3lb", "3-lb".
  const n = String.raw`(\d+(?:\.\d+)?|\.\d+)[\s-]*`;

  const volume = [
    [String.raw`${n}\s*(?:fl\.?\s*oz|fluid\s+ounces?)\b`, VOLUME['fl oz']],
    [String.raw`${n}\s*(?:ml|milliliters?)\b`, 1],
    [String.raw`${n}\s*(?:l|liters?|litres?)\b`, 1000],
    [String.raw`${n}\s*(?:gal|gallons?)\b`, VOLUME.gallon],
    [String.raw`${n}\s*(?:qt|quarts?)\b`, VOLUME.quart],
    [String.raw`${n}\s*(?:pt|pints?)\b`, VOLUME.pint],
  ];
  // "12 fl oz, 8 Pack" and "2 x 12 oz" are several of the size, not one.
  const pack = Number(s.match(new RegExp(String.raw`${n}\s*(?:pack|pk)\b`))?.[1])
    || Number(s.match(/(\d+)\s*[x×]\s*(?=\d|\.\d)/)?.[1]) || 1;
  for (const [re, per] of volume) {
    const m = s.match(new RegExp(re));
    if (m) return { kind: 'ml', value: Number(m[1]) * per * pack };
  }
  if (/\bhalf\s+gallon\b/.test(s)) return { kind: 'ml', value: VOLUME.gallon / 2 };
  if (/\bgallon\b/.test(s)) return { kind: 'ml', value: VOLUME.gallon };

  // "1 lb 8 oz" is both, before either is read alone.
  const both = s.match(new RegExp(String.raw`${n}\s*(?:lbs?|pounds?)\s*${n}\s*(?:oz|ounces?)\b`));
  if (both) return { kind: 'g', value: (Number(both[1]) * MASS.lb + Number(both[2]) * MASS.oz) * pack };

  const mass = [
    [String.raw`${n}\s*(?:oz|ounces?)\b`, MASS.oz],
    [String.raw`${n}\s*(?:lbs?|pounds?)\b`, MASS.lb],
    [String.raw`${n}\s*(?:kg|kilograms?)\b`, MASS.kg],
    [String.raw`${n}\s*(?:g|grams?)\b`, 1],
  ];
  for (const [re, per] of mass) {
    const m = s.match(new RegExp(re));
    if (m) return { kind: 'g', value: Number(m[1]) * per * pack };
  }

  const dozens = s.match(new RegExp(String.raw`(?:${n}\s*)?(?:dozen|doz)\b`));
  if (dozens) return { kind: 'count', value: (Number(dozens[1]) || 1) * 12, unit: 'each' };
  const count = s.match(new RegExp(String.raw`${n}\s*(?:count|ct|pack|pk|pieces?|each)\b`));
  if (count) return { kind: 'count', value: Number(count[1]), unit: 'each' };
  if (/\beach\b/.test(s)) return { kind: 'count', value: 1, unit: 'each' };
  if (/\bbunch\b/.test(s)) return { kind: 'count', value: 1, unit: 'bunch' };
  return null;
}

/**
 * The newest live row of those that `match`, or null. Shared rows are read by
 * both apps in whatever order they arrive, so where two people have kept one
 * for the same thing, the latest wins, and both apps pick the same one.
 */
function newest(rows, match) {
  return (rows ?? []).filter((r) => !r.deleted_at && match(r))
    .sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))[0] ?? null;
}

/**
 * What one `unit` of this ingredient weighs, in grams, or null if nobody knows.
 * What was learned for exactly this ingredient wins; then the reference, for
 * the ingredient and then for its last words ("fire-roasted diced tomato" →
 * "diced tomato" → "tomato"), each as written and with its last word singular
 * ("green onions" → green onion), accents dropped (jalapeño → jalapeno); a
 * cooked one tries the cooked entries first, as a cup of cooked rice weighs
 * less than one of dry; then, for a can, the common 15 oz can.
 */
export function gramsPer(key, unit, learned = []) {
  const k = ingredientKey(key);
  const taught = newest(learned, (m) => m.ingredient_key === k && m.unit === unit);
  if (taught) return Number(taught.grams);

  const words = k.normalize('NFD').replace(/\p{Diacritic}/gu, '').split(' ').filter(Boolean);
  const tails = words.map((w, i) => words.slice(i).join(' '));
  const cooked = words.includes('cooked') ? tails.map((t) => (t.startsWith('cooked ') ? t : `cooked ${t}`)) : [];
  for (const phrase of [...cooked, ...tails]) {
    for (const p of [phrase, phrase.replace(/\S+$/, singular)]) {
      if (REFERENCE[p]?.[unit] != null) return REFERENCE[p][unit];
    }
  }
  return unit === 'can' ? CAN_GRAMS : null;
}

/**
 * `qty unit` of an ingredient in grams: {grams}, or {need: unit} naming the
 * weight nobody knows yet, or {grams: null} with no amount at all.
 */
export function gramsOf(qty, unit, key, learned = []) {
  const amount = amountOf(qty, unit);
  return amount ? inGrams(amount, key, learned) : { grams: null };
}

/**
 * The ingredient whose nutrition a line takes. A can is the canned food: "2 cans
 * great northern beans" are canned beans, about a third of dried beans'
 * calories by weight, and USDA's plain "great northern bean" is the dried one.
 */
export function nutritionKey(name, unit) {
  const key = ingredientKey(name);
  return unit === 'can' && !/\bcanned\b/.test(key) ? `canned ${key}` : key;
}

/** The nutrition remembered for an ingredient (plates.ingredient_nutrition), or null. */
export function nutritionOf(key, rows) {
  const k = ingredientKey(key);
  return newest(rows, (r) => r.ingredient_key === k);
}

/** A recipe's own nutrition columns, per serving, and the places each is kept to. */
export const FIGURES = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg'];
export const PLACES = { calories: 0, sodium_mg: 0, protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 1 };
const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

/**
 * The rest of a Nutrition Facts label, added up the same way but returned apart
 * from the six above, which are what a recipe stores. Keys as ingredient_nutrition
 * keeps them per 100 g.
 */
export const LABEL_FIGURES = ['saturated_fat_g', 'trans_fat_g', 'cholesterol_mg', 'sugars_g', 'added_sugars_g',
  'potassium_mg', 'calcium_mg', 'iron_mg', 'magnesium_mg', 'zinc_mg',
  'vitamin_a_mcg', 'vitamin_c_mg', 'vitamin_d_mcg', 'vitamin_b12_mcg'];
export const LABEL_PLACES = { saturated_fat_g: 1, trans_fat_g: 1, cholesterol_mg: 0, sugars_g: 1, added_sugars_g: 1,
  potassium_mg: 0, calcium_mg: 0, iron_mg: 1, magnesium_mg: 0, zinc_mg: 1,
  vitamin_a_mcg: 0, vitamin_c_mg: 1, vitamin_d_mcg: 1, vitamin_b12_mcg: 1 };

/**
 * A match's figure per 100 g. Added sugar comes from a maker's recipe, so only
 * a package label states it: USDA's reference foods (Foundation and SR Legacy,
 * all a USDA ingredient match is) never list it, and a plain food has none, so
 * there it counts as 0. A sweetened one (ketchup, fruit in syrup) is caught by
 * matching that ingredient to the store product instead, whose label says.
 */
function figureOf(record, f) {
  const per = record.per100?.[f];
  if (f === 'added_sugars_g' && per == null && (record.source ?? 'usda') === 'usda') return 0;
  return per;
}

/**
 * Add a recipe up from its ingredient lines, with the household's remembered
 * nutrition (ingredient_nutrition rows) and learned weights (ingredient_measures
 * rows). Both apps run this one copy, Plates in the page and the recipes app
 * in its Calculate, on the same rows, so a recipe adds up the same in each.
 *
 * Returns {complete, perServing, labelPerServing, gramsPerServing, lines,
 * needWeights, needNutrition, missing}: `lines` one per ingredient with its
 * grams, calories and match (or what it's waiting for); `perServing` the
 * figures per serving, only when complete; `labelPerServing` the LABEL_FIGURES
 * per serving on the same terms; `gramsPerServing` the counted lines' raw
 * grams over the servings, also only when complete;
 * `needWeights` [{key, name, unit}] and `needNutrition` [key] to look up; and
 * `missing` what stops it in words. A figure any counted line's match doesn't
 * give is null in `perServing`, not the rest added up as if it were zero.
 */
export function workOut(recipe, nutrition, learned = []) {
  const servings = Number(recipe?.servings_count);
  const ALL = [...FIGURES, ...LABEL_FIGURES];
  const totals = Object.fromEntries(ALL.map((f) => [f, null]));
  let grams = 0;
  const lines = [];
  const needWeights = [];
  const needNutrition = [];
  const unknown = new Set();

  for (const line of nutritionLines(recipe)) {
    if (line.qty == null) { lines.push({ ...line, grams: null, calories: null, waiting: null, counted: false }); continue; }
    const g = gramsOf(line.qty, line.unit, line.key, learned);
    if (g.need) {
      needWeights.push({ key: line.key, name: line.name, unit: g.need });
      lines.push({ ...line, grams: null, calories: null, waiting: 'weight', counted: true });
      continue;
    }
    const record = nutritionOf(line.nutritionKey, nutrition);
    if (!record) {
      needNutrition.push(line.nutritionKey);
      lines.push({ ...line, grams: round(g.grams, 0), calories: null, waiting: 'nutrition', counted: true });
      continue;
    }
    grams += g.grams;
    for (const f of ALL) {
      const per = figureOf(record, f);
      if (per == null) unknown.add(f);
      else totals[f] = (totals[f] ?? 0) + (g.grams / 100) * Number(per);
    }
    lines.push({
      ...line,
      grams: round(g.grams, 0),
      calories: record.per100?.calories == null ? null : round((g.grams / 100) * Number(record.per100.calories), 0),
      match: record.usda_name,
      source: record.source ?? 'usda',
      waiting: null,
      counted: true,
    });
  }

  const missing = [];
  if (!lines.length) missing.push('its ingredients read into amounts');
  if (!(servings > 0)) missing.push('how many servings it makes');
  const waiting = lines.filter((l) => l.waiting);
  if (waiting.length) missing.push(`${waiting.length === 1 ? 'one ingredient' : `${waiting.length} ingredients`} still to look up`);

  const complete = missing.length === 0;
  const each = (figures, places) => (complete
    ? Object.fromEntries(figures.map((f) => [f, totals[f] == null || unknown.has(f) ? null : round(totals[f] / servings, places[f])]))
    : null);

  return {
    complete,
    perServing: each(FIGURES, PLACES),
    labelPerServing: each(LABEL_FIGURES, LABEL_PLACES),
    gramsPerServing: complete ? round(grams / servings, 0) : null,
    lines,
    needWeights: uniqueNeeds(needWeights),
    needNutrition: [...new Set(needNutrition)],
    missing,
  };
}

/** Weights to learn, each ingredient and unit once. */
export function uniqueNeeds(needs) {
  return needs.filter((n, k) => needs.findIndex((o) => o.key === n.key && o.unit === n.unit) === k);
}

/**
 * Each ingredient line of a recipe as it's weighed and looked up: its place in
 * ingredient_items (headings included, as cook records count), name, amount in
 * the line's own unit (a sized container already in its size's unit), the key
 * its weight is known by, the key its nutrition is known by.
 *
 * Here rather than in recipe-nutrition.js so the recipes app's Calculate
 * (its estimate-nutrition Edge Function) reads lines exactly as Plates does.
 */
export function nutritionLines(recipe) {
  const raw = Array.isArray(recipe?.ingredient_items) ? recipe.ingredient_items : [];
  const out = [];
  raw.forEach((item, i) => {
    const name = String(item?.name ?? '').trim();
    if (!name) return;
    out.push({ i, name, key: ingredientKey(name), nutritionKey: nutritionKey(name, item.unit), ...lineAmount(item) });
  });
  return out;
}

/** An amount in grams, using the ingredient's weights where it isn't already one. */
function inGrams(amount, key, learned) {
  if (amount.kind === 'g') return { grams: amount.value };
  if (amount.kind === 'ml') {
    const cup = gramsPer(key, 'cup', learned);
    return cup == null ? { need: 'cup' } : { grams: (amount.value / CUP_ML) * cup };
  }
  const each = gramsPer(key, amount.unit, learned);
  return each == null ? { need: amount.unit } : { grams: amount.value * each };
}

/**
 * Up to 5% over a package still buys one: 15.2 oz of a 15 oz can is a can,
 * not two. Without it the arithmetic's rounding buys a second package of most
 * things.
 */
const SLACK = 0.05;

const packages = (needed, size) => Math.max(1, Math.ceil(needed / size - SLACK));

/**
 * How many of `productName` a line of `qty unit` of `key` needs.
 *
 * `count` is always a number to put in the cart: 1 when nothing better can be
 * worked out. `ratio` is how many before rounding up, what the line costs in
 * packages; null when not worked out. `need` lists what would have to be learned to do better —
 * [{key, unit}] — and is empty when the count is worked out, or when no
 * weight could help (an amount nobody wrote down, a product whose size its
 * name doesn't give).
 */
export function packagesFor({ key, qty, unit }, productName, learned = []) {
  const amount = amountOf(qty, unit);
  const worked = (ratio) => ({ count: packages(ratio, 1), ratio, need: [] });
  if (!amount) return { count: 1, ratio: null, need: [] };
  // A package in the recipe is one of the product, whatever it weighs.
  if (amount.kind === 'count' && PACKAGES.has(amount.unit)) return worked(amount.value);

  const size = sizeOf(productName);
  if (!size) return { count: 1, ratio: null, need: [] };

  if (amount.kind === size.kind && (amount.kind !== 'count' || amount.unit === size.unit)) {
    return worked(amount.value / size.value);
  }

  const a = inGrams(amount, key, learned);
  const p = inGrams(size, key, learned);
  // Never the same unit twice: two counts in one unit are the same kind, handled above.
  const need = [a.need, p.need].filter(Boolean).map((u) => ({ key, unit: u }));
  if (need.length) return { count: 1, ratio: null, need };
  return worked(a.grams / p.grams);
}
