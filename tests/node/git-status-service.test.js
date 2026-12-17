import test from 'node:test';
import assert from 'node:assert/strict';

import { GitService, GitStatusService } from '../../src/server/infrastructure/git/git-service.js';
import { GitDiffService } from '../../src/server/infrastructure/git/diff-service.js';

function createDeferredDiff() {
  let resolveDiff = null;
  let diffResolved = false;
  const state = {
    diffPendingWhenCounted: false,
    get diffResolved() {
      return diffResolved;
    },
    resolveDiff() {
      diffResolved = true;
      resolveDiff?.();
    },
  };
  const commandRunner = {
    async isGitRepo() {
      return true;
    },
    execGit() {
      return new Promise((resolve) => {
        resolveDiff = () => resolve('');
      });
    },
  };
  const untrackedFileService = {
    async countAdditions() {
      state.diffPendingWhenCounted = !diffResolved;
      return 0;
    },
  };
  return { commandRunner, state, untrackedFileService };
}

test('GitStatusService overlaps the diff spawn with the untracked scan', async () => {
  const { commandRunner, state, untrackedFileService } = createDeferredDiff();
  const service = new GitStatusService({ commandRunner, untrackedFileService });

  const summaryPromise = service.getLocalChangeSummary({
    hasHeadCommit: true,
    untrackedFiles: [{ path: 'new.md' }],
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  state.resolveDiff();

  assert.deepEqual(await summaryPromise, { additions: 0, deletions: 0 });
  assert.equal(state.diffPendingWhenCounted, true);
});

test('GitDiffService overlaps the diff spawn with the untracked scan', async () => {
  const { commandRunner, state, untrackedFileService } = createDeferredDiff();
  const service = new GitDiffService({ commandRunner, untrackedFileService });

  const summaryPromise = service.getScopeSummary({
    files: [
      { path: 'tracked.md', status: 'modified' },
      { path: 'new.md', status: 'untracked' },
    ],
    hasHeadCommit: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  state.resolveDiff();

  assert.deepEqual(await summaryPromise, { additions: 0, deletions: 0, filesChanged: 2 });
  assert.equal(state.diffPendingWhenCounted, true);
});

test('a failed Git lookup aborts reset before any destructive command', async () => {
  const commands = [];
  const service = new GitService({
    vaultDir: '.',
    execFileImpl: async (_git, args) => {
      commands.push(args[2]);
      throw new Error('Git timed out');
    },
  });
  await assert.rejects(service.resetFileToHead('tracked.md'), /Git timed out/);
  assert.deepEqual(commands, ['ls-tree']);
});

test('a stale status request cannot replace newer cached staging information', async () => {
  const started = Promise.withResolvers();
  const first = Promise.withResolvers();
  let requests = 0;
  const service = new GitStatusService({
    commandRunner: {
      isGitRepo: async () => true,
      async execGit([command]) {
        if (command !== 'status') return '';
        if (++requests > 1) return '## main\0M  file.md\0';
        started.resolve();
        return first.promise;
      },
    },
    untrackedFileService: { countAdditions: async () => 0 },
  });
  const stale = service.getStatus();
  await started.promise;
  service.invalidate();
  const current = await service.getStatus();
  first.resolve('## main\0 M file.md\0');
  await stale;
  assert.equal(await service.getStatus(), current);
});

test('pull backups limit concurrent patch commands and keep every entry', async () => {
  let active = 0;
  let peak = 0;
  const service = new GitService({
    vaultDir: '.',
    execFileImpl: async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return { stdout: 'patch' };
    },
  });
  service.pullBackupStore.createBackup = async ({ entries }) => entries;
  service.restorePathToHead = async () => {};
  const entries = Array.from({ length: 12 }, (_, i) => ({ hasStagedChanges: true, touchPaths: [i + '.md'] }));
  const backup = await service.backupAndClearOverlappingEntries({ entries });
  assert.equal(peak, 4);
  assert.equal(backup.length, entries.length);
  assert.ok(backup.every((entry) => entry.stagedPatchContent === 'patch'));
});
