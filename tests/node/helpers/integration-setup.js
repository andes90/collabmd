import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function globalSetup() {
  // Resolve the Apple Git launcher once for the hundreds of test subprocesses.
  // Respect custom Git installations and leave all other tools on the original PATH.
  if (process.platform !== 'darwin') return;
  const which = spawnSync('/usr/bin/which', ['git'], { encoding: 'utf8' });
  if (which.stdout?.trim() !== '/usr/bin/git') return;
  const result = spawnSync('/usr/bin/xcrun', ['--find', 'git'], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout.trim()) return;

  const binDir = mkdtempSync(join(tmpdir(), 'collabmd-test-bin-'));
  // --test-force-exit can end the runner before async teardown completes.
  process.once('exit', () => rmSync(binDir, { recursive: true, force: true }));
  symlinkSync(result.stdout.trim(), join(binDir, 'git'));
  process.env.PATH = `${binDir}:${process.env.PATH}`;
}
