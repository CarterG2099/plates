/**
 * The household's ingredient reference data (picked matches, learned weights,
 * Walmart products), shared by Plates and the recipes app: members read every
 * row, recipes editors read them through lookup-usda's reference mode.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { householdReference, REFERENCE_TABLES } = await import('../supabase/functions/lookup-usda/reference.ts');
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('the reference is the three tables, the columns the arithmetic needs, and nobody\'s email', async () => {
  const asked = [];
  const r = await householdReference(async (table, columns) => {
    asked.push([table, columns]);
    return [{ table }];
  });
  assert.deepEqual(r, {
    nutrition: [{ table: 'ingredient_nutrition' }],
    measures: [{ table: 'ingredient_measures' }],
    products: [{ table: 'walmart_products' }],
  });
  assert.deepEqual(asked.map(([t]) => t), ['ingredient_nutrition', 'ingredient_measures', 'walmart_products']);
  for (const columns of Object.values(REFERENCE_TABLES)) {
    assert.doesNotMatch(columns, /owner_email|\bid\b/, 'no owners, no row ids');
    assert.match(columns, /updated_at/, 'the newest wins, so it has to travel');
  }
  assert.match(REFERENCE_TABLES.ingredient_nutrition, /ingredient_key.*per100.*source/);
  assert.match(REFERENCE_TABLES.ingredient_measures, /ingredient_key, unit, grams/);
});

test('a table that fails fails the whole reference, rather than a recipe adding up from part of it', async () => {
  await assert.rejects(householdReference(async (table) => {
    if (table === 'ingredient_measures') throw new Error('down');
    return [];
  }), /down/);
});

test('lookup-usda gives the reference to members and recipes editors, read with the service role', async () => {
  const src = await read('../supabase/functions/lookup-usda/index.ts');
  assert.match(src, /const editorMode = mode === "ingredient" \|\| mode === "reference";/);
  assert.match(src, /editorMode \? await supabase\.rpc\("is_editor"\) : \{ data: false \}/);
  const gate = src.indexOf('if (!isEditor) return json({ error: "Not a Plates member." }, 403);');
  const ref = src.indexOf('if (mode === "reference") {');
  assert.ok(gate > 0 && ref > gate, 'after the member and editor check');
  assert.ok(ref < src.indexOf('const apiKey = Deno.env.get("USDA_API_KEY");'), 'needs no USDA key');
  assert.match(src.slice(ref, ref + 700), /SUPABASE_SERVICE_ROLE_KEY[\s\S]*\.select\(columns\)\.is\("deleted_at", null\)/);
});

test('members read every row of the reference tables; writing is unchanged, and no policy asks the recipes allowlist', async () => {
  const schema = await read('../supabase/schema.sql');
  const start = schema.indexOf('-- ---- shared ingredient reference');
  const end = schema.indexOf('\n-- ---- ', start + 1);
  const block = schema.slice(start, end === -1 ? undefined : end);
  assert.match(block, /array\['ingredient_nutrition', 'ingredient_measures', 'walmart_products'\]/);
  assert.match(block, /create policy %1\$s_read on plates\.%1\$I for select using \(plates\.is_member\(\)\)/);
  assert.doesNotMatch(block, /_write|_update|allowed_emails|is_editor/);
});
