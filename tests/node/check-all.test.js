import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('check:all runs both suites and fails if either suite fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'collabmd-check-all-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const npm = join(root, 'npm.mjs');
  await writeFile(npm, `
    const [, , command, script] = process.argv;
    console.log(command, script);
    if (script === process.env.FAIL_SCRIPT) process.exitCode = 2;
  `);

  for (const failedScript of ['', 'check', 'test:e2e']) {
    const result = spawnSync(process.execPath, [resolve(import.meta.dirname, '../../scripts/check-all.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, npm_execpath: npm, FAIL_SCRIPT: failedScript },
    });
    assert.equal(result.status, failedScript ? 1 : 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/u).sort(), ['run check', 'run test:e2e']);
  }
});
