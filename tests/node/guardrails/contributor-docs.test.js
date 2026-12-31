import assert from 'node:assert/strict';
import { access, glob, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

test('agent and contributor guides point to existing local files and npm scripts', async () => {
  const { scripts } = JSON.parse(await readFile('package.json', 'utf8'));
  const missing = [];
  for await (const file of glob(['AGENTS.md', 'docs/dev/**/*.md'])) {
    const source = await readFile(file, 'utf8');
    for (const [, path] of source.matchAll(/\]\((?![a-z]+:)([^#)\s]+)(?:#[^)]*)?\)/giu)) {
      await access(resolve(dirname(file), path)).catch(() => missing.push(`${file} -> ${path}`));
    }
    for (const [, command] of source.matchAll(/\bnpm run ([\w:.-]+)/gu)) {
      if (!Object.hasOwn(scripts, command)) missing.push(`${file} -> npm run ${command}`);
    }
  }
  assert.deepEqual(missing, []);
});
