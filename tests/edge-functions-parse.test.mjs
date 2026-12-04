/**
 * Every Edge Function file at least parses.
 *
 * The index.ts files can't be imported here (`jsr:` imports, Deno.serve at the
 * top), so the other suites read them as text, and text checks pass on a file
 * Deno can't load. lookup-usda shipped declaring `fatsecret` twice in one
 * function and every request got BOOT_ERROR. This strips the types the way Node
 * does and asks Node to parse what's left, which catches that class of mistake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../supabase/functions/', import.meta.url);
const files = [];
for (const dir of await readdir(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  for (const name of await readdir(new URL(`${dir.name}/`, root))) {
    if (name.endsWith('.ts')) files.push(`${dir.name}/${name}`);
  }
}

test('there are Edge Function files to check', () => {
  assert.ok(files.includes('lookup-usda/index.ts'));
});

for (const file of files) {
  test(`${file} parses`, async () => {
    const js = stripTypeScriptTypes(await readFile(new URL(file, root), 'utf8'));
    const run = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: js, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr.split('\n').slice(0, 4).join('\n'));
  });
}
