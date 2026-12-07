// ranking.ts — the pure half of lookup-usda: mapping and ranking, no I/O.
//
// Split out of index.ts so it can be tested. index.ts imports `jsr:` and calls
// Deno.serve at module scope, so importing it from `node --test` fails before a
// single assertion runs. Nothing in here touches the network, Deno, or the
// clock, which is exactly what makes it worth testing.
//
// Deno resolves `./ranking.ts` and Node strips the types on import, so the same
// file serves the function and the suite.

// FoodData Central nutrient ids. `nutrientNumber` is carried as a fallback
// because the two identifiers are not consistently populated across datasets.
export const NUTRIENTS: Record<string, { id: number; number: string }> = {
  calories: { id: 1008, number: "208" },
  // Some entries carry only kilojoules — "Peanut butter, creamy" is one.
  energy_kj: { id: 1062, number: "268" },
  protein_g: { id: 1003, number: "203" },
  carbs_g: { id: 1005, number: "205" },
  fat_g: { id: 1004, number: "204" },
  fiber_g: { id: 1079, number: "291" },
  sodium_mg: { id: 1093, number: "307" },

  // The rest of the label. USDA publishes all of these and the six above were
  // simply all anyone had asked for — which is why a searched food printed a
  // five-row label while the same food scanned printed the full panel.
  saturated_fat_g: { id: 1258, number: "606" },
  trans_fat_g: { id: 1257, number: "605" },
  cholesterol_mg: { id: 1253, number: "601" },
  sugars_g: { id: 2000, number: "269" },
  added_sugars_g: { id: 1235, number: "539" },
  calcium_mg: { id: 1087, number: "301" },
  iron_mg: { id: 1089, number: "303" },
  potassium_mg: { id: 1092, number: "306" },
  // D2 + D3 in micrograms, which is what the label prints.
  vitamin_d_mcg: { id: 1114, number: "328" },
  // RAE, which is what a label prints, not IU.
  vitamin_a_mcg: { id: 1106, number: "320" },
  vitamin_c_mg: { id: 1162, number: "401" },
  vitamin_b12_mcg: { id: 1178, number: "418" },
  magnesium_mg: { id: 1090, number: "304" },
  zinc_mg: { id: 1095, number: "309" },
};

/** Everything the label can print, in the order plates.foods stores it. */
export const LABEL_NUTRIENTS = [
  "calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg",
  "saturated_fat_g", "trans_fat_g", "cholesterol_mg",
  "sugars_g", "added_sugars_g",
  "vitamin_d_mcg", "calcium_mg", "iron_mg", "potassium_mg",
  "vitamin_a_mcg", "vitamin_c_mg", "vitamin_b12_mcg", "magnesium_mg", "zinc_mg",
];

export const REQUIRED = ["calories", "protein_g", "carbs_g", "fat_g"];

/** Everything far below the best match is noise, however many slots are free. */
export const RELEVANCE_FLOOR = 0.28;

export interface UsdaNutrient {
  nutrientId?: number;
  nutrientNumber?: string;
  value?: number;
}

export interface UsdaFood {
  fdcId?: number;
  description?: string;
  brandOwner?: string;
  brandName?: string;
  gtinUpc?: string;
  dataType?: string;
  foodNutrients?: UsdaNutrient[];
  // Branded foods carry the label serving directly.
  servingSize?: number;
  servingSizeUnit?: string;
  householdServingFullText?: string;
  // Foundation and SR Legacy carry household measures instead — this is where
  // "1 fruit" for a clementine lives.
  foodMeasures?: { gramWeight?: number; disseminationText?: string }[];
}

export function pick(nutrients: UsdaNutrient[], key: string): number | null {
  const want = NUTRIENTS[key];
  const hit = nutrients.find(
    (n) => n.nutrientId === want.id || n.nutrientNumber === want.number,
  );
  const value = Number(hit?.value);
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

export function kjToKcal(kj: number | null): number | null {
  return kj == null ? null : Math.round(kj / 4.184);
}

/**
 * One serving, wherever USDA gives us one.
 *
 * Search results always report nutrients per 100 g, but that is a measurement
 * basis, not a portion. You search for a clementine to log a clementine, so the
 * per-100g figures are scaled onto whatever serving USDA recorded and the food
 * is stored as `1 serving` — matching the Open Food Facts mapping exactly, so
 * one scaling rule serves both sources.
 *
 * Per 100 g remains the fallback for foods with no recorded portion, because
 * there is then nothing to express a serving in.
 */
// Branded records spell their units as the old label-database codes as often as
// the plain words — GRM for grams, MLT for millilitres, ONZ for ounces. All of
// them are a mass or volume the per-100g figures can be scaled onto, and
// refusing the codes left those foods in the form at per-100g numbers nobody
// eats ("why is Crunchmaster 400 calories?").
const SCALABLE_UNITS: Record<string, { factor: number; shown: string }> = {
  g: { factor: 1, shown: "g" },
  gm: { factor: 1, shown: "g" },
  grm: { factor: 1, shown: "g" },
  ml: { factor: 1, shown: "ml" },
  mlt: { factor: 1, shown: "ml" },
  oz: { factor: 28.3495, shown: "oz" },
  onz: { factor: 28.3495, shown: "oz" },
};

// `grams` is millilitres when `unit` is ml: a drink's serving is a volume, and
// USDA's per-100 figures for it are per 100 ml.
export function servingOf(food: UsdaFood): { grams: number; label: string; unit: "g" | "ml" } | null {
  // Branded: the label serving, but only as a mass or volume. A "1 bar" serving
  // with no weight cannot be scaled from a per-100g figure.
  const size = Number(food.servingSize);
  const unit = SCALABLE_UNITS[(food.servingSizeUnit ?? "").trim().toLowerCase()];
  const household = (food.householdServingFullText ?? "").trim();
  if (Number.isFinite(size) && size > 0 && unit) {
    return {
      grams: size * unit.factor,
      label: household || `${size} ${unit.shown}`,
      unit: unit.shown === "ml" ? "ml" : "g",
    };
  }

  // Some records put the serving only in the household text — "15 crackers
  // (30 g)" — with servingSize absent or in a unit nothing can scale.
  const fromText = household.match(/([\d.]+)\s*(g|ml|oz)\b/i);
  if (fromText && Number(fromText[1]) > 0) {
    return {
      grams: Number(fromText[1]) * SCALABLE_UNITS[fromText[2].toLowerCase()].factor,
      label: household,
      unit: fromText[2].toLowerCase() === "ml" ? "ml" : "g",
    };
  }

  // Foundation / SR Legacy: the first household measure, which is the one USDA
  // treats as the primary portion ("1 fruit", "1 cup, sections").
  for (const measure of food.foodMeasures ?? []) {
    const grams = Number(measure.gramWeight);
    if (Number.isFinite(grams) && grams > 0) {
      return {
        grams,
        label: (measure.disseminationText ?? "").trim() || `${grams} g`,
        unit: "g",
      };
    }
  }

  return null;
}

/**
 * Undo USDA's shouting.
 *
 * Branded descriptions are stored in caps — "GREAT VALUE, BLACK TEA" — which
 * arrives in the UI as a shouted row. SR Legacy and Foundation descriptions are
 * already sentence case, so only names that are genuinely almost all uppercase
 * are rewritten; anything else is left exactly as USDA wrote it.
 */
export function tidyName(text: string): string {
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3) return text;

  const upper = (text.match(/[A-Z]/g) ?? []).length;
  if (upper / letters.length < 0.8) return text;

  return text.toLowerCase().replace(
    /(^|[\s(\[\/-])([a-z])/g,
    (_, lead: string, c: string) => lead + c.toUpperCase(),
  );
}

export function toDraft(food: UsdaFood) {
  const nutrients = food.foodNutrients ?? [];
  const rawBrand = (food.brandName || food.brandOwner || "").trim();
  const brand = rawBrand ? tidyName(rawBrand) : null;
  const serving = servingOf(food);

  // Nutrients are per 100 g; a serving is `grams` of that.
  const factor = serving ? serving.grams / 100 : 1;
  const per = (key: string): number | null => {
    const value = pick(nutrients, key);
    return value == null ? null : Math.round(value * factor * 10) / 10;
  };

  const draft = {
    external_id: food.fdcId ? String(food.fdcId) : null,
    barcode: food.gtinUpc?.trim() || null,
    name: tidyName((food.description ?? "").trim()) || "Unnamed food",
    brand,
    serving_qty: serving ? 1 : 100,
    serving_unit: serving ? "serving" : "g",
    basis: serving ? serving.label : "per 100 g",
    // What that serving weighs (or holds), so the app can offer grams for it
    // and a batch can count it: plates.foods keeps no basis text.
    serving_size: serving ? Math.round(serving.grams * 10) / 10 : null,
    serving_size_unit: serving ? serving.unit : null,
    // Every nutrient the label prints, scaled onto the serving like the rest.
    // Named individually before, which is exactly how the extra nine went
    // missing from every searched food.
    ...Object.fromEntries(LABEL_NUTRIENTS.map((k) => [k, per(k)])),
    calories: per("calories") ?? kjToKcal(per("energy_kj")),
    source: "usda",
  };

  return {
    draft,
    // Branded vs SR Legacy matters at review time: SR Legacy rows are generic
    // reference foods ("Peanut butter, creamy"), Branded rows are a specific
    // product off a shelf.
    dataType: food.dataType ?? null,
    missing: REQUIRED.filter((k) => draft[k as keyof typeof draft] == null),
  };
}

/**
 * Rank by how well an entry answers the query, not by how many of its words
 * appear somewhere in the text.
 *
 * Counting term hits scored "Milk, reduced fat, 2% milkfat" and "Puddings,
 * chocolate, dry mix, prepared with 2% milk" identically — both contain "milk"
 * and "2%" — and ties fell through to USDA's own order, which is the category
 * noise this function exists to undo. A search for milk returned pudding.
 *
 * Four signals, in rough order of weight:
 *
 *  - The head noun. USDA descriptions name the food first and qualify it after,
 *    so the first word is what the food IS. Milk is milk; pudding *made with*
 *    milk is pudding. This is what separates them.
 *  - Coverage, as a multiplier rather than a bonus. A short description
 *    answering half the query was otherwise beating a long one answering all of
 *    it, which surfaced "Milk Chocolate Candy Bar" for "milk 2%".
 *  - Where the match landed. Description beats brand: "great value" is a brand,
 *    "peanut butter" is the food.
 *  - Padding. Every word not answering the query costs a little, so a tight
 *    description wins over one carrying the terms incidentally.
 */
export function scoreAgainst(terms: string[], food: UsdaFood): number {
  const desc = (food.description ?? "").toLowerCase();
  const brand = [food.brandName, food.brandOwner].filter(Boolean).join(" ").toLowerCase();

  const words = desc.split(/[^a-z0-9%.]+/).filter(Boolean);
  const head = words[0] ?? "";
  const tail = words[words.length - 1] ?? "";

  // Whole words, not substrings. "myprotein".includes("protein") is true, so a
  // substring test classified "protein" as a brand word when searching
  // Myprotein — worth 5 instead of 12, and barred from the head bonus, on a
  // product literally called "Impact Whey Protein".
  const brandWords = brand.split(/[^a-z0-9%.]+/).filter(Boolean);
  const isBrandTerm = (t: string) => brandWords.some((w) => w.startsWith(t));

  // A term found in the brand is a brand term even when the description repeats
  // it. Otherwise "Great Value Black Tea" earns description credit for "great
  // value" while "2% Reduced Fat Milk" earns only brand credit, and a search for
  // the brand ranks by whether the maker restated it in the product name — which
  // is how searching "great value" returned black tea instead of milk.
  let inDesc = 0;
  let inBrand = 0;
  for (const term of terms) {
    if (isBrandTerm(term)) inBrand += 1;
    else if (desc.includes(term)) inDesc += 1;
  }

  const matched = inDesc + inBrand;
  if (!matched) return 0;

  let score = inDesc * 12 + inBrand * 5;

  // Where the head noun sits depends on who wrote the name. Branded names are
  // natural English and put it last ("Great Value Whole Milk"); USDA's own
  // descriptions invert it ("Milk, reduced fat"). Only branded rows get the tail
  // checked — on an SR description the last word is a qualifier, and "Puddings,
  // chocolate, dry mix, prepared with 2% milk" ends in "milk".
  const branded = Boolean(brand) || food.dataType === "Branded";
  const heads = branded ? [head, tail] : [head];

  // Brand words cannot earn the bonus: branded descriptions often lead with the
  // brand, so "great" would hand it to "Great Value Sandwich Cookies".
  const headable = terms.filter((t) => !isBrandTerm(t));
  if (headable.some((t) => heads.some((h) => h && (h.startsWith(t) || (t.length > 3 && t.startsWith(h)))))) {
    score += 45;
  }

  // Padding punishes a long description that carries the query incidentally.
  // That only makes sense for a description match — on a brand match the other
  // words are the product's own name, not noise. Applying it flat meant a
  // brand-only search scored that brand's products at zero: "myprotein" cost
  // more in padding (-8) than it earned in brand credit (+5).
  const padding = Math.min(Math.max(words.length - matched, 0), 14) * 2;
  score -= padding * (inDesc / matched);

  return Math.max(score, 0) * (matched / terms.length) ** 1.5;
}

// Deliberately no bonus for Branded entries. It was tried and it put Great Value
// Lemonade at the top of a peanut butter search: brand words and food words score
// identically, so any thumb on the scale for brand matches promotes the wrong
// product.

/**
 * Rank, cut the noise, and cap.
 *
 * Kept here rather than inline in the handler so the floor and the limit are
 * covered by tests too — they decide what a search returns just as much as the
 * score does.
 */
export function rankFoods(foods: UsdaFood[], terms: string[], limit: number) {
  const scored = foods
    .map((food) => ({ food, score: scoreAgainst(terms, food) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  const best = scored[0]?.score ?? 0;
  return scored.filter((r) => r.score >= best * RELEVANCE_FLOOR).slice(0, limit);
}

/**
 * Query words that matched nothing anywhere.
 *
 * A typo silently degrades the query — "2% great value mlik" quietly becomes a
 * search for "2% great value", and the results look confident rather than wrong.
 */
export function unmatchedTerms(terms: string[], foods: UsdaFood[]): string[] {
  return terms.filter((t) => !foods.some((f) => {
    const hay = [f.description, f.brandName, f.brandOwner].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(t);
  }));
}

/** UPC-A and EAN-13 differ only by a leading zero; compare them as the same code. */
export function normaliseUpc(code: string): string {
  return code.replace(/\D/g, "").replace(/^0+/, "");
}

/**
 * A generic food as an ingredient: its name and every label figure per 100 g,
 * which is how USDA stores them, unscaled. Used for what went into a batch,
 * where the amount is grams worked out from the recipe line, never a serving.
 */
export function per100g(food: UsdaFood) {
  const nutrients = food.foodNutrients ?? [];
  const per100 = Object.fromEntries(LABEL_NUTRIENTS.map((k) => [k, pick(nutrients, k)])) as Record<string, number | null>;
  per100.calories ??= kjToKcal(pick(nutrients, "energy_kj"));
  return {
    fdc_id: food.fdcId ? String(food.fdcId) : null,
    name: tidyName((food.description ?? "").trim()) || "Unnamed food",
    per100,
  };
}

// ---- ingredients ------------------------------------------------------------------
//
// rankFoods is tuned for products ("great value peanut butter"). An ingredient
// is a plain food, and USDA files those as "Chicken, broilers or fryers, breast,
// meat only, raw": the words of the ingredient, in any order, plus a state. Its
// own scorer picked "Chicken breast tenders, breaded" for chicken breast and
// "Corn dogs, frozen" for frozen corn. This one wants every word that says what
// the ingredient is, prefers it raw and plain, and pushes down anything made
// from it, or another part of it, or another kind of it.

/** How a recipe is cut or handled, which USDA doesn't file under. */
const PREPARATION = new Set([
  "diced", "chopped", "minced", "sliced", "shredded", "grated", "crushed", "cubed",
  "fresh", "large", "small", "medium", "boneless", "skinless", "packed",
  "drained", "rinsed", "finely", "roughly", "fire-roasted", "can", "cans",
  "cold", "pitted", "softened", "melted", "crumbled", "heaping",
  // Joining words, which no food is filed under either.
  "in", "of", "and", "or", "the", "a", "with", "for", "to", "taste",
]);

/** Words that are a state worth matching when given, but not required. */
const SOFT = new Set(["frozen", "canned", "dried", "cooked", "raw"]);

/**
 * Words that say which kind, which USDA often leaves out ("ground cumin" is
 * "Spices, cumin seed"): worth a lot when the food has them, never required.
 * Every other word is: a food missing one ("curry" of red curry paste) is no
 * match, and FatSecret, which names foods as people do, is asked instead.
 * Letting such words go was how coconut flakes became onion flakes.
 */
const OPTIONAL = new Set([
  "ground", "whole", "smoked", "organic", "natural", "pure", "plain", "uncooked", "dry",
  "coarse", "fine", "kosher", "sea", "smooth", "creamy", "unsalted", "salted", "unsweetened",
  "sweetened", "low-sodium", "reduced-sodium", "no-salt-added", "extra", "virgin", "extra-virgin",
  "full-fat", "full", "fat", "nonfat", "lowfat", "light", "lean", "ripe", "baby", "rolled",
  "old-fashioned", "quick", "packer", "jumbo", "regular", "reduced-fat", "low-fat", "fat-free",
  // Bone broth is broth, as near as USDA has it.
  "bone",
]);

/** Names USDA doesn't use, as the words it does. */
const ALIASES: Record<string, string> = {
  // Full fat is whole milk's, not "2% fat".
  "full fat": "whole",
  "full-fat": "whole",
  poblano: "pepper hot chili green",
  anaheim: "pepper hot chili green",
  serrano: "pepper hot chili green",
  scallion: "onion spring",
  "green onion": "onion spring",
  cilantro: "coriander leaves",
  "bell pepper": "pepper sweet",
  "chicken broth": "soup chicken broth",
  "chicken stock": "soup chicken broth",
  // USDA files every broth as a soup. Last, so the ones above go first.
  broth: "soup broth",
};

/** Whole names that mean one food in a recipe, as USDA's words for it. */
const EXACT: Record<string, string> = {
  pepper: "pepper black",
  water: "water tap drinking",
  // Plain milk is whole milk, not sheep's; bacon is pork; vanilla is the extract.
  milk: "milk whole",
  bacon: "pork cured bacon",
  vanilla: "vanilla extract",
  // The household buys plain nonfat; full fat still says so and gets whole milk.
  "greek yogurt": "yogurt greek plain nonfat",
  "plain greek yogurt": "yogurt greek plain nonfat",
};

/** Marks of a dish made from the food, or a stand-in for it, rather than the food itself. */
const MADE_WITH = [
  "breaded", "battered", "fried", "with", "roll", "deli", "prepared", "microwaved",
  "sauce", "soup", "dog", "bread", "sandwich", "nugget", "patty", "salad", "cake", "pie",
  "candy", "frankfurter", "babyfood", "flavored", "bun", "cookie", "cracker", "bar", "mix",
  "ready-to-eat", "dessert", "pudding", "drink", "snack", "human", "infant", "formula",
  "supplement", "extender", "loaf", "meatless", "imitation", "substitute", "waffle", "pancake",
  "muffin", "ice",
  // Flavours: fat free milk is not chocolate milk, Greek yogurt not blueberry.
  "chocolate", "strawberry", "vanilla", "blueberry", "raspberry", "blackberry", "apricot",
  "peach", "mango", "pineapple", "cherry", "banana", "fruit",
];

/** Another part of the food, or something made from it: lemon juice is not a lemon. */
const PARTS = [
  "yolk", "peel", "juice", "zest", "bran", "germ", "leave", "leaf", "stalk", "hull", "oil",
  "butter", "buttermilk", "paste", "powder", "flour", "meal", "extract", "syrup", "flake",
  "dehydrated", "concentrate", "nectar", "dry",
];

/** Another kind of it, when no kind was asked: milk is whole milk, rice is white. */
const VARIANTS = [
  "nonfat", "lowfat", "low-fat", "reduced", "skim", "light", "lite", "low-sodium", "free",
  "diet", "brown", "glutinous", "wild", "clarified",
];

/** USDA's groups, filed first: "Spices, cinnamon, ground" is cinnamon. */
const GROUPS = new Set([
  "spice", "nut", "seed", "oil", "sugar", "syrup", "leavening agent", "soup", "sauce",
  "cereal", "beverage", "fish", "candy",
]);

const singular = (w: string) =>
  // Cookies are not a cooky: MADE_WITH's cookie and pie never matched.
  /^(?:cook|p|brown)ies$/.test(w) ? w.slice(0, -1)
    : w.endsWith("ies") ? `${w.slice(0, -3)}y`
    : /(oes|ches|shes|xes)$/.test(w) ? w.slice(0, -2)
    : w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1)
    : w;

const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/chile/g, "chili");

const wordsOf = (text: string) => fold(text).split(/[^a-z0-9%-]+/).filter(Boolean).map(singular);

/**
 * The words to look an ingredient up by, and how each counts: `required` say
 * what it is, `soft` its state, `optional` its kind. "diced green chile" →
 * green chili; "3 poblano peppers" → pepper hot chili green.
 * `usdaWords: false` keeps the name as people say it ("poblano pepper"), for a
 * source like FatSecret that files foods that way.
 */
export function ingredientTerms(
  query: string,
  { usdaWords = true }: { usdaWords?: boolean } = {},
): { required: string[]; soft: string[]; optional: string[]; search: string } {
  let words = wordsOf(query).filter((w) => !PREPARATION.has(w) && !/^\d/.test(w));
  const joined = words.join(" ");
  if (usdaWords && EXACT[joined]) words = EXACT[joined].split(" ");
  for (const [name, usda] of usdaWords && !EXACT[joined] ? Object.entries(ALIASES) : []) {
    const key = wordsOf(name).join(" ");
    if (joined.includes(key)) {
      words = [...joined.replace(key, usda).split(" ").filter(Boolean)];
      break;
    }
  }
  words = [...new Set(words)];
  const optional = words.filter((w) => OPTIONAL.has(w));
  // An ingredient that is only such words still needs one: "light" alone is something.
  const required = words.filter((w) => !SOFT.has(w) && (!OPTIONAL.has(w) || optional.length === words.length));
  const soft = words.filter((w) => SOFT.has(w));
  return { required, soft, optional: optional.filter((w) => !required.includes(w)), search: words.join(" ") };
}

/** Below this an entry is too far from the ingredient to stand for it. */
export const INGREDIENT_FLOOR = 50;

/**
 * A food's words for scoring: "with added vitamin D", "without salt" and
 * "without peel" say what isn't in it, so they don't count as its words, and
 * an oil "for salad or cooking" is plain oil.
 */
function describe(description: string) {
  // Salt said either way is a kind ("salted peanut"), so it stays as one word.
  const text = fold(description).replace(/\bwithout salt\b/g, " unsalted ").replace(/\bwith salt\b/g, " salted ")
    .replace(/\b(?:with added|without)\b[^,(]*/g, " ")
    // USDA's name for plain cooking oil, not a salad.
    .replace(/\bsalad or cooking\b/g, " ");
  const words = wordsOf(text);
  // Words in brackets ("Coriander (cilantro) leaves") can match but aren't padding.
  const outside = wordsOf(text.replace(/\([^)]*\)/g, " "));
  const segments = text.split(",").map((s) => wordsOf(s.replace(/\([^)]*\)/g, " "))).filter((s) => s.length);
  const lead = segments[0] ?? [];
  const grouped = GROUPS.has(lead.join(" "));
  const head = grouped ? (segments[1] ?? []) : lead;
  return { words, outside, head, grouped };
}

/**
 * Score a reference food as an ingredient, or 0 when it is missing a word the
 * ingredient needs.
 */
export function scoreIngredient(
  terms: { required: string[]; soft: string[]; optional?: string[] },
  food: UsdaFood,
): number {
  const { words, outside, head, grouped } = describe(food.description ?? "");
  const has = (t: string) => words.includes(t);
  if (!terms.required.length || !terms.required.every(has)) return 0;

  const optional = terms.optional ?? [];
  const asked = new Set([...terms.required, ...terms.soft, ...optional]);
  let score = 100;
  score -= 3 * outside.filter((w) => !asked.has(w)).length;
  // A state you named counts for a food in it and against one that isn't:
  // without that, "Corn grain, white" won frozen corn on being short. One you
  // didn't name counts a little against: milk isn't dried milk.
  for (const s of terms.soft) score += has(s) ? 8 : -30;
  for (const s of SOFT) if (s !== "raw" && has(s) && !asked.has(s)) score -= 15;
  if (has("raw") && !terms.soft.length) score += 20;
  // The kind asked for: ground beef, not any beef.
  for (const o of optional) if (has(o)) score += 25;
  for (const mark of MADE_WITH) if (has(mark) && !asked.has(mark)) score -= 50;
  for (const part of PARTS) if (has(part) && !asked.has(part)) score -= 30;
  for (const kind of VARIANTS) if (has(kind) && !asked.has(kind)) score -= 15;
  // A blend: "Oil, corn, peanut, and olive".
  if (has("and")) score -= 10;
  // An egg is the whole egg unless its white or yolk was asked for.
  if (words[0] === "egg" && (has("white") || has("yolk")) && !asked.has("white") && !asked.has("yolk")) score -= 40;
  // A recipe's chicken breast is skinless. (Asking for skin matches only
  // entries with it, so they all lose the same and keep their order.)
  if (has("skin")) score -= 25;
  // USDA names the food first: "Beans, great northern…" is beans; "Chili with
  // beans" is chili; "Spices, cinnamon" is cinnamon. "Nuts, coconut milk" is
  // coconut, not milk.
  if (asked.has(head[0])) score += 15;
  // Filed under a group as another food's: "Nuts, coconut milk", "Beverages,
  // rice milk". Without this, being raw won coconut cream for cream.
  else if (grouped && head.some((w) => asked.has(w))) score -= 20;
  return Math.max(score, 1);
}

/**
 * The best reference foods for an ingredient, those close enough to stand for
 * it. Every word that says what it is is needed; with no food having them all,
 * there's no match, and the caller asks FatSecret.
 */
export function rankIngredients(
  foods: UsdaFood[],
  query: string,
  limit: number,
  options: { usdaWords?: boolean } = {},
) {
  const terms = ingredientTerms(query, options);
  return foods
    .map((food) => ({ food, score: scoreIngredient(terms, food) }))
    .filter((r) => r.score >= INGREDIENT_FLOOR)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
