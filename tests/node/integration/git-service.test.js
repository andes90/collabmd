import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { GitService } from '../../../src/server/infrastructure/git/git-service.js';
import { ensureCollabMetadataGitExclude } from '../../../src/server/infrastructure/git/local-exclude.js';

import { gitFixture } from '../helpers/git-fixture.js';

const execFile = promisify(execFileCallback);

test('GitService does not expose outside content through an untracked symlink diff', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'collabmd-git-link-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const vaultDir = join(root, 'vault');
  await mkdir(vaultDir);
  await runGit(vaultDir, ['init']);
  await writeFile(join(root, 'secret'), 'OUTSIDE_SENTINEL\n');
  await symlink(join(root, 'secret'), join(vaultDir, 'link.md'));
  const service = new GitService({ vaultDir });
  const diff = await service.getDiff({ path: 'link.md' });
  assert.equal(diff.files[0].stats.additions, 0);
  assert.deepEqual(diff.files[0].hunks, []);
  assert.equal(JSON.stringify(diff).includes('OUTSIDE_SENTINEL'), false);
});

test('GitService guards the bytes of single-line untracked files and still permits explicit full diffs', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-git-untracked-large-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  await runGit(vaultDir, ['init']);
  await writeFile(join(vaultDir, 'large.html'), `<p>${'text'.repeat(1000)}</p>`);
  const service = new GitService({ vaultDir, maxInitialPatchBytes: 1000 });
  const guarded = (await service.getDiff({ path: 'large.html' })).files[0];
  assert.equal(guarded.tooLarge, true);
  assert.equal(guarded.canLoadFullPatch, true);
  assert.deepEqual(guarded.hunks, []);
  assert.equal(guarded.byteLength, 4007);
  const full = (await service.getDiff({ path: 'large.html', allowLargePatch: true })).files[0];
  assert.equal(full.tooLarge, false);
  assert.equal(full.hunks[0].lines[0].content.length, 4007);
});

async function runGit(cwd, args) {
  await execFile('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: 'tests@example.com',
      GIT_AUTHOR_NAME: 'CollabMD Tests',
      GIT_COMMITTER_EMAIL: 'tests@example.com',
      GIT_COMMITTER_NAME: 'CollabMD Tests',
    },
  });
}

async function runGitOutput(cwd, args) {
  const result = await execFile('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: 'tests@example.com',
      GIT_AUTHOR_NAME: 'CollabMD Tests',
      GIT_COMMITTER_EMAIL: 'tests@example.com',
      GIT_COMMITTER_NAME: 'CollabMD Tests',
    },
  });

  return String(result.stdout ?? '').trim();
}

const createFixtureRepository = gitFixture('collabmd-git-service-', async (repoDir) => {
  await runGit(repoDir, ['init']);
  await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
  await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);

  await writeFile(join(repoDir, 'tracked.md'), '# Tracked\n\nbase\n', 'utf8');
  await runGit(repoDir, ['add', 'tracked.md']);
  await runGit(repoDir, ['commit', '-m', 'Initial commit']);

  await writeFile(join(repoDir, 'tracked.md'), '# Tracked\n\nbase\nupdated\n', 'utf8');
  await writeFile(join(repoDir, 'staged.md'), '# Staged\n\nready\n', 'utf8');
  await runGit(repoDir, ['add', 'staged.md']);
  await writeFile(join(repoDir, 'untracked.md'), '# Untracked\n\nscratch\n', 'utf8');
});

const copyPullFixture = gitFixture('collabmd-git-pull-', async (root) => {
  const remoteDir = join(root, 'remote');
  const peerDir = join(root, 'peer');
  const localDir = join(root, 'local');

  await runGit(root, ['init', '--bare', remoteDir]);
  await runGit(root, ['clone', remoteDir, peerDir]);
  await writeFile(join(peerDir, 'tracked.md'), '# Seed\n', 'utf8');
  await runGit(peerDir, ['add', 'tracked.md']);
  await runGit(peerDir, ['commit', '-m', 'Initial commit']);
  await runGit(peerDir, ['push', '-u', 'origin', 'HEAD']);

  await runGit(root, [
    'clone',
    '--config', 'user.email=tests@example.com',
    '--config', 'user.name=CollabMD Tests',
    remoteDir, localDir,
  ]);
  // Both clones must fetch and push within the test's own copy.
  await runGit(peerDir, ['remote', 'set-url', 'origin', '../remote']);
  await runGit(localDir, ['remote', 'set-url', 'origin', '../remote']);
});

async function createRemotePullFixture(t) {
  const root = await copyPullFixture(t);
  return { localDir: join(root, 'local'), peerDir: join(root, 'peer'), remoteDir: join(root, 'remote') };
}

function createCountingExecFileImpl({ delayStatusMs = 0 } = {}) {
  const calls = [];

  return {
    calls,
    execFileImpl: async (...args) => {
      const [, gitArgs = []] = args;
      calls.push(gitArgs);
      if (delayStatusMs > 0 && gitArgs[0] === '-c' && gitArgs[2] === 'status') {
        await new Promise((resolve) => setTimeout(resolve, delayStatusMs));
      }
      return execFile(...args);
    },
  };
}

describe('Diffs and file paths', { concurrency: 4 }, () => {
  test('GitService reports sections and diffs for staged, unstaged, and untracked files', async (t) => {
    const repoDir = await createFixtureRepository(t);

    const gitService = new GitService({ vaultDir: repoDir });
    const status = await gitService.getStatus({ force: true });

    assert.equal(status.isGitRepo, true);
    assert.equal(status.summary.staged, 1);
    assert.equal(status.summary.workingTree, 1);
    assert.equal(status.summary.untracked, 1);
    assert.equal(status.summary.additions > 0, true);

    const stagedFile = status.sections.find((section) => section.key === 'staged')?.files[0];
    const workingTreeFile = status.sections.find((section) => section.key === 'working-tree')?.files[0];
    const untrackedFile = status.sections.find((section) => section.key === 'untracked')?.files[0];

    assert.equal(stagedFile?.path, 'staged.md');
    assert.equal(stagedFile?.status, 'added');
    assert.equal(workingTreeFile?.path, 'tracked.md');
    assert.equal(workingTreeFile?.status, 'modified');
    assert.equal(untrackedFile?.path, 'untracked.md');
    assert.equal(untrackedFile?.status, 'untracked');

    const workingTreeDiff = await gitService.getDiff({ scope: 'working-tree' });
    assert.deepEqual(
      workingTreeDiff.files.map((file) => file.path).sort(),
      ['tracked.md', 'untracked.md'],
    );

    const stagedDiff = await gitService.getDiff({ scope: 'staged' });
    assert.deepEqual(stagedDiff.files.map((file) => file.path), ['staged.md']);
    assert.equal(stagedDiff.files[0].status, 'added');

    const fullDiff = await gitService.getDiff({ scope: 'all' });
    assert.deepEqual(
      fullDiff.files.map((file) => file.path).sort(),
      ['staged.md', 'tracked.md', 'untracked.md'],
    );
    assert.equal(fullDiff.summary.filesChanged, 3);

    const metaDiff = await gitService.getDiff({ metaOnly: true, scope: 'all' });
    assert.equal(metaDiff.metaOnly, true);
    assert.deepEqual(
      metaDiff.files.map((file) => file.path).sort(),
      ['staged.md', 'tracked.md', 'untracked.md'],
    );
    assert.equal(metaDiff.files.every((file) => !('hunks' in file)), true);
  });

  test('GitService preserves both scopes and ordering for partially staged files', async (t) => {
    const repoDir = await createFixtureRepository(t);
    await runGit(repoDir, ['add', 'tracked.md']);
    await writeFile(join(repoDir, 'tracked.md'), '# Tracked\n\nbase\nupdated\nunstaged\n');
    const service = new GitService({ vaultDir: repoDir });

    for (const metaOnly of [true, false]) {
      const diff = await service.getDiff({ metaOnly, scope: 'all' });
      assert.deepEqual(diff.files.map((file) => file.path), ['staged.md', 'tracked.md', 'untracked.md']);
      const tracked = diff.files.find((file) => file.path === 'tracked.md');
      assert.equal(tracked.hasStagedChanges, true);
      assert.equal(tracked.hasWorkingTreeChanges, true);
      assert.equal(tracked.hasUntrackedChanges, false);
    }
  });

  test('GitService keeps untracked images binary and serves historical image blobs', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-images-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);

    const imageBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zt9kAAAAASUVORK5CYII=',
      'base64',
    );
    await writeFile(join(repoDir, 'diagram.png'), imageBytes);
    await runGit(repoDir, ['add', 'diagram.png']);
    await runGit(repoDir, ['commit', '-m', 'Add diagram']);
    const headHash = await runGitOutput(repoDir, ['rev-parse', 'HEAD']);

    const gitService = new GitService({ vaultDir: repoDir });
    await writeFile(join(repoDir, 'untracked.png'), imageBytes);

    const diff = await gitService.getDiff({ path: 'untracked.png', scope: 'working-tree' });
    assert.equal(diff.files[0].fileKind, 'image');
    assert.equal(diff.files[0].isBinary, true);
    assert.equal(diff.files[0].hunks.length, 0);
    assert.equal(diff.files[0].stats.additions, 0);
    assert.equal(diff.files[0].byteLength, imageBytes.byteLength);

    const historicalAttachment = await gitService.getFileAttachment({
      hash: headHash,
      path: 'diagram.png',
    });
    assert.equal(historicalAttachment.mimeType, 'image/png');
    assert.deepEqual(historicalAttachment.content, imageBytes);

    const headAttachment = await gitService.getFileAttachment({
      hash: 'HEAD',
      path: 'diagram.png',
    });
    assert.deepEqual(headAttachment.content, imageBytes);
  });

  test('single-file Git operations treat bracketed filenames literally', async (t) => {
    const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-git-literal-'));
    t.after(() => rm(vaultDir, { force: true, recursive: true }));
    await runGit(vaultDir, ['init']);
    const target = 'draft[1].md';
    const sibling = 'draft1.md';
    for (const name of [target, sibling]) await writeFile(join(vaultDir, name), 'original');
    await runGit(vaultDir, ['add', '-A']);
    await runGit(vaultDir, ['commit', '-m', 'Initial']);
    for (const name of [target, sibling]) await writeFile(join(vaultDir, name), 'edited');

    const service = new GitService({ vaultDir });
    await service.stageFile(target);
    assert.equal(await runGitOutput(vaultDir, ['diff', '--cached', '--name-only']), target);
    await service.resetFileToHead(target);
    assert.equal(await readFile(join(vaultDir, target), 'utf8'), 'original');
    assert.equal(await readFile(join(vaultDir, sibling), 'utf8'), 'edited');
  });

  test('untracked PDFs get binary diffs with no added lines', async (t) => {
    const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-git-pdf-'));
    t.after(() => rm(vaultDir, { force: true, recursive: true }));
    await runGit(vaultDir, ['init']);
    await writeFile(join(vaultDir, 'guide.pdf'), '%PDF-1.7\nPDF stream data\n');
    const service = new GitService({ vaultDir, maxInitialPatchBytes: 4 });
    assert.equal((await service.getStatus()).summary.additions, 0);
    const { files: [pdf] } = await service.getDiff({ path: 'guide.pdf' });
    assert.equal(pdf.fileKind, 'pdf');
    assert.equal(pdf.isBinary, true);
    assert.equal(pdf.tooLarge, false);
    assert.deepEqual(pdf.hunks, []);
  });

  test('historical images support the upload limit and distinguish oversized and missing blobs', async (t) => {
    const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-git-history-image-'));
    t.after(() => rm(vaultDir, { force: true, recursive: true }));
    await runGit(vaultDir, ['init']);
    const limit = 8 * 1024 * 1024;
    await writeFile(join(vaultDir, 'supported.png'), Buffer.alloc(limit));
    await writeFile(join(vaultDir, 'larger.png'), Buffer.alloc(limit + 1));
    await runGit(vaultDir, ['add', '-A']);
    await runGit(vaultDir, ['commit', '-m', 'Images']);
    const service = new GitService({ vaultDir });
    const getImage = (path) => service.getFileAttachment({ hash: 'HEAD', path });
    assert.equal((await getImage('supported.png')).content.byteLength, limit);
    await assert.rejects(getImage('larger.png'), { statusCode: 413 });
    await assert.rejects(getImage('missing.png'), { statusCode: 404 });
  });

  test('GitService normalizes git paths that include spaces', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-paths-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);

    const filePath = 'BFI - Biller/sample flow.puml';
    await mkdir(join(repoDir, 'BFI - Biller'), { recursive: true });
    await writeFile(join(repoDir, filePath), '@startuml\nAlice -> Bob\n@enduml\n', 'utf8');
    await runGit(repoDir, ['add', filePath]);
    await runGit(repoDir, ['commit', '-m', 'Add flow']);
    await writeFile(join(repoDir, filePath), '@startuml\nAlice -> Bob : updated\n@enduml\n', 'utf8');

    const gitService = new GitService({ vaultDir: repoDir });
    const status = await gitService.getStatus({ force: true });
    const changedFile = status.sections.find((section) => section.key === 'working-tree')?.files[0];

    assert.equal(changedFile?.path, filePath);

    const diff = await gitService.getDiff({ path: filePath, scope: 'working-tree' });
    assert.equal(diff.files.length, 1);
    assert.equal(diff.files[0].path, filePath);
  });

  test('GitService guards large file patches until explicitly requested', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-large-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);

    const largeContent = Array.from({ length: 80 }, (_, index) => `line ${index + 1}`).join('\n');
    await writeFile(join(repoDir, 'large.md'), `${largeContent}\n`, 'utf8');
    await runGit(repoDir, ['add', 'large.md']);
    await runGit(repoDir, ['commit', '-m', 'Add large file']);
    await writeFile(
      join(repoDir, 'large.md'),
      `${largeContent}\n${Array.from({ length: 80 }, (_, index) => `new line ${index + 1}`).join('\n')}\n`,
      'utf8',
    );

    const guardedCounter = createCountingExecFileImpl();
    const gitService = new GitService({
      execFileImpl: guardedCounter.execFileImpl,
      maxInitialPatchLines: 20,
      vaultDir: repoDir,
    });

    const guardedDiff = await gitService.getDiff({ path: 'large.md', scope: 'working-tree' });
    assert.equal(guardedDiff.files.length, 1);
    assert.equal(guardedDiff.files[0].tooLarge, true);
    assert.equal(guardedDiff.files[0].canLoadFullPatch, true);
    assert.deepEqual(guardedDiff.files[0].hunks, []);
    assert.equal(guardedCounter.calls.length, 3);
    assert.equal(
      guardedCounter.calls.some((args) => args[2] === 'diff' && !args.includes('--numstat')),
      false,
    );

    const fullCounter = createCountingExecFileImpl();
    const fullDiffService = new GitService({
      execFileImpl: fullCounter.execFileImpl,
      maxInitialPatchLines: 20,
      vaultDir: repoDir,
    });

    const fullDiff = await fullDiffService.getDiff({
      allowLargePatch: true,
      path: 'large.md',
      scope: 'working-tree',
    });
    assert.equal(fullDiff.files[0].tooLarge, false);
    assert.equal(fullDiff.files[0].hunks.length > 0, true);
    assert.equal(
      fullCounter.calls.some((args) => args[2] === 'diff' && !args.includes('--numstat')),
      true,
    );
  });
});

describe('Status, staging and commits', { concurrency: 4 }, () => {
  test('GitService avoids redundant subprocesses for status and meta diff requests', async (t) => {
    const repoDir = await createFixtureRepository(t);

    const statusCounter = createCountingExecFileImpl();
    const statusService = new GitService({
      execFileImpl: statusCounter.execFileImpl,
      statusCacheTtlMs: 0,
      vaultDir: repoDir,
    });
    await statusService.getStatus({ force: true });
    assert.equal(statusCounter.calls.length, 2);
    assert.equal(statusCounter.calls.some((args) => args.includes('rev-parse')), false);

    const diffCounter = createCountingExecFileImpl();
    const diffService = new GitService({
      execFileImpl: diffCounter.execFileImpl,
      statusCacheTtlMs: 0,
      vaultDir: repoDir,
    });
    const metaDiff = await diffService.getDiff({ metaOnly: true, scope: 'all' });
    assert.equal(metaDiff.summary.filesChanged, 3);
    assert.equal(diffCounter.calls.length, 3);
    assert.equal(diffCounter.calls.some((args) => args.includes('rev-parse')), false);
  });

  test('GitService coalesces concurrent status and diff requests', async (t) => {
    const repoDir = await createFixtureRepository(t);

    const statusCounter = createCountingExecFileImpl({ delayStatusMs: 50 });
    const statusService = new GitService({
      execFileImpl: statusCounter.execFileImpl,
      statusCacheTtlMs: 0,
      vaultDir: repoDir,
    });
    const [firstStatus, secondStatus] = await Promise.all([
      statusService.getStatus({ force: true }),
      statusService.getStatus({ force: true }),
    ]);
    assert.equal(firstStatus.summary.changedFiles, secondStatus.summary.changedFiles);
    assert.equal(statusCounter.calls.length, 2);

    const diffCounter = createCountingExecFileImpl({ delayStatusMs: 50 });
    const diffService = new GitService({
      execFileImpl: diffCounter.execFileImpl,
      statusCacheTtlMs: 0,
      vaultDir: repoDir,
    });
    const [firstDiff, secondDiff] = await Promise.all([
      diffService.getDiff({ metaOnly: true, scope: 'all' }),
      diffService.getDiff({ metaOnly: true, scope: 'all' }),
    ]);
    assert.equal(firstDiff.summary.filesChanged, secondDiff.summary.filesChanged);
    assert.equal(diffCounter.calls.length, 3);
  });

  test('GitService stages, unstages, and commits all staged changes', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-actions-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'a.md'), '# A\n', 'utf8');
    await writeFile(join(repoDir, 'b.md'), '# B\n', 'utf8');
    await runGit(repoDir, ['add', 'a.md', 'b.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);

    await writeFile(join(repoDir, 'a.md'), '# A\nupdated\n', 'utf8');
    await writeFile(join(repoDir, 'b.md'), '# B\nstaged elsewhere\n', 'utf8');

    const gitService = new GitService({ vaultDir: repoDir });
    await gitService.stageFile('b.md');
    await gitService.stageFile('a.md');

    let status = await gitService.getStatus({ force: true });
    assert.equal(status.sections.find((section) => section.key === 'staged')?.files.length, 2);

    await gitService.unstageFile('a.md');
    status = await gitService.getStatus({ force: true });
    assert.equal(status.sections.find((section) => section.key === 'staged')?.files.map((file) => file.path).join(','), 'b.md');
    assert.equal(status.sections.find((section) => section.key === 'working-tree')?.files.map((file) => file.path).join(','), 'a.md');

    await gitService.stageFile('a.md');
    const commitResult = await gitService.commitStaged({
      message: 'Commit staged changes',
    });
    assert.equal(commitResult.commit.message, 'Commit staged changes');
    assert.equal(commitResult.commit.shortHash.length > 0, true);

    const headMessage = await execFile('git', ['log', '-1', '--pretty=%s'], { cwd: repoDir });
    assert.equal(String(headMessage.stdout).trim(), 'Commit staged changes');

    status = await gitService.getStatus({ force: true });
    assert.equal((status.sections.find((section) => section.key === 'staged')?.files ?? []).length, 0);
    assert.equal((status.sections.find((section) => section.key === 'working-tree')?.files ?? []).length, 0);
  });

  test('GitService stages and unstages all local changes', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-stage-all-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await writeFile(join(repoDir, 'a.md'), '# A\n', 'utf8');
    await writeFile(join(repoDir, 'deleted.md'), '# Deleted\n', 'utf8');
    await runGit(repoDir, ['add', '-A']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);

    await writeFile(join(repoDir, 'a.md'), '# A\nupdated\n', 'utf8');
    await rm(join(repoDir, 'deleted.md'));
    await writeFile(join(repoDir, 'new.md'), '# New\n', 'utf8');
    await mkdir(join(repoDir, '.collabmd/comments'), { recursive: true });
    await writeFile(join(repoDir, '.collabmd/comments/a.md.json'), '{}\n', 'utf8');

    const gitService = new GitService({ vaultDir: repoDir });
    await ensureCollabMetadataGitExclude(repoDir);
    await gitService.stageAll();

    let status = await gitService.getStatus({ force: true });
    assert.deepEqual(
      status.sections.find((section) => section.key === 'staged')?.files.map((file) => file.path).sort(),
      ['a.md', 'deleted.md', 'new.md'],
    );

    await gitService.unstageAll();
    status = await gitService.getStatus({ force: true });
    assert.equal(status.summary.staged, 0);
    assert.equal(status.summary.workingTree, 2);
    assert.equal(status.summary.untracked, 1);
  });

  test('ensureCollabMetadataGitExclude supports linked worktrees', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-exclude-repo-'));
    const worktreeDir = await mkdtemp(join(tmpdir(), 'collabmd-git-exclude-worktree-'));
    await rm(worktreeDir, { recursive: true });
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
      await rm(worktreeDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await writeFile(join(repoDir, 'README.md'), '# Repo\n', 'utf8');
    await runGit(repoDir, ['add', 'README.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await runGit(repoDir, ['worktree', 'add', '-b', 'linked-worktree', worktreeDir]);

    await ensureCollabMetadataGitExclude(worktreeDir);

    const excludePath = await runGitOutput(worktreeDir, ['rev-parse', '--git-path', 'info/exclude']);
    assert.match(await readFile(excludePath, 'utf8'), /^\.collabmd\/$/mu);
  });

  test('GitService can commit staged changes when identity is provided through command env', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-identity-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await writeFile(join(repoDir, 'a.md'), '# A\n', 'utf8');
    await runGit(repoDir, ['add', 'a.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await runGit(repoDir, ['config', '--unset-all', 'user.name']).catch(() => undefined);
    await runGit(repoDir, ['config', '--unset-all', 'user.email']).catch(() => undefined);

    await writeFile(join(repoDir, 'a.md'), '# A\nidentity env\n', 'utf8');

    const gitService = new GitService({
      commandEnv: {
        GIT_AUTHOR_EMAIL: 'bot@example.com',
        GIT_AUTHOR_NAME: 'CollabMD Bot',
        GIT_COMMITTER_EMAIL: 'bot@example.com',
        GIT_COMMITTER_NAME: 'CollabMD Bot',
      },
      vaultDir: repoDir,
    });

    await gitService.stageFile('a.md');
    const commitResult = await gitService.commitStaged({
      message: 'Commit with env identity',
    });

    assert.equal(commitResult.commit.message, 'Commit with env identity');
  });

  test('GitService can override commit identity per request author', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-author-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await writeFile(join(repoDir, 'a.md'), '# A\n', 'utf8');
    await runGit(repoDir, ['add', 'a.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await runGit(repoDir, ['config', '--unset-all', 'user.name']).catch(() => undefined);
    await runGit(repoDir, ['config', '--unset-all', 'user.email']).catch(() => undefined);

    await writeFile(join(repoDir, 'a.md'), '# A\nauthor override\n', 'utf8');

    const gitService = new GitService({
      commandEnv: {
        GIT_AUTHOR_EMAIL: 'bot@example.com',
        GIT_AUTHOR_NAME: 'CollabMD Bot',
        GIT_COMMITTER_EMAIL: 'bot@example.com',
        GIT_COMMITTER_NAME: 'CollabMD Bot',
      },
      vaultDir: repoDir,
    });

    await gitService.stageFile('a.md');
    await gitService.commitStaged({
      author: {
        email: 'google@example.com',
        name: 'Google User',
      },
      message: 'Commit with request author',
    });

    const headAuthor = await execFile('git', ['log', '-1', '--pretty=%an <%ae>'], { cwd: repoDir });
    assert.equal(String(headAuthor.stdout).trim(), 'Google User <google@example.com>');
  });

  test('GitService uses a typed user name as git author when enabled, keeping the configured email', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-service-user-name-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await writeFile(join(repoDir, 'a.md'), '# A\n', 'utf8');
    await runGit(repoDir, ['add', 'a.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await runGit(repoDir, ['config', '--unset-all', 'user.name']).catch(() => undefined);
    await runGit(repoDir, ['config', '--unset-all', 'user.email']).catch(() => undefined);

    const commandEnv = {
      GIT_AUTHOR_EMAIL: 'bot@example.com',
      GIT_AUTHOR_NAME: 'CollabMD Bot',
      GIT_COMMITTER_EMAIL: 'bot@example.com',
      GIT_COMMITTER_NAME: 'CollabMD Bot',
    };

    const commitWith = async (gitService, userName) => {
      await writeFile(join(repoDir, 'a.md'), `# A\n${userName ?? 'none'}\n`, 'utf8');
      await gitService.stageFile('a.md');
      await gitService.commitStaged({ message: 'User name commit', userName });
      const { stdout } = await execFile('git', ['log', '-1', '--pretty=%an <%ae>'], { cwd: repoDir });
      return String(stdout).trim();
    };

    const enabledService = new GitService({
      authorNameFromUser: true,
      commandEnv,
      vaultDir: repoDir,
    });
    assert.equal(await commitWith(enabledService, 'Andes Setiawan'), 'Andes Setiawan <bot@example.com>');
    // Autogenerated guest names must not become the git identity.
    assert.equal(await commitWith(enabledService, 'Leo'), 'CollabMD Bot <bot@example.com>');
    assert.equal(await commitWith(enabledService, null), 'CollabMD Bot <bot@example.com>');

    const disabledService = new GitService({ commandEnv, vaultDir: repoDir });
    assert.equal(await commitWith(disabledService, 'Andes Setiawan'), 'CollabMD Bot <bot@example.com>');

    // A request-provided OIDC author still wins over the client-supplied name.
    await writeFile(join(repoDir, 'a.md'), '# A\noidc\n', 'utf8');
    await disabledService.stageFile('a.md');
    await enabledService.commitStaged({
      author: { email: 'google@example.com', name: 'Google User' },
      message: 'OIDC wins',
      userName: 'Andes Setiawan',
    });
    const headAuthor = await execFile('git', ['log', '-1', '--pretty=%an <%ae>'], { cwd: repoDir });
    assert.equal(String(headAuthor.stdout).trim(), 'Google User <google@example.com>');
  });
});

describe('Push and pull', { concurrency: 4 }, () => {
  test('GitService pushes and pulls against an upstream branch', async (t) => {
    const { localDir, peerDir, remoteDir } = await createRemotePullFixture(t);
    const gitService = new GitService({ vaultDir: localDir });

    await writeFile(join(localDir, 'tracked.md'), '# Seed\nlocal change\n', 'utf8');
    await runGit(localDir, ['add', 'tracked.md']);
    await runGit(localDir, ['commit', '-m', 'Local commit']);
    await gitService.pushBranch();

    const remoteLog = await execFile('git', ['--git-dir', remoteDir, 'log', '-1', '--pretty=%s']);
    assert.equal(String(remoteLog.stdout).trim(), 'Local commit');

    await runGit(peerDir, ['pull', '--ff-only']);
    await writeFile(join(peerDir, 'tracked.md'), '# Seed\nlocal change\npeer change\n', 'utf8');
    await runGit(peerDir, ['add', 'tracked.md']);
    await runGit(peerDir, ['commit', '-m', 'Peer commit']);
    await runGit(peerDir, ['push']);

    await gitService.pullBranch();

    const localContent = await execFile('git', ['show', 'HEAD:tracked.md'], { cwd: localDir });
    assert.match(String(localContent.stdout), /peer change/);
  });

  test('GitService pull reports workspace changes from the fetched ref update', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);
    await writeFile(join(peerDir, 'tracked.md'), '# Seed\nupdated remotely\n', 'utf8');
    await writeFile(join(peerDir, 'new.md'), '# New\n', 'utf8');
    await runGit(peerDir, ['add', 'tracked.md', 'new.md']);
    await runGit(peerDir, ['commit', '-m', 'Remote update']);
    await runGit(peerDir, ['push']);

    const gitService = new GitService({ vaultDir: localDir });
    const pullResult = await gitService.pullBranch();

    assert.deepEqual(pullResult.workspaceChange.changedPaths.sort(), ['new.md', 'tracked.md']);
    assert.deepEqual(pullResult.workspaceChange.deletedPaths, []);
    assert.deepEqual(pullResult.workspaceChange.renamedPaths, []);
  });

  test('GitService pull uses autostash for non-overlapping dirty files without creating a backup', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);

    await writeFile(join(localDir, 'tracked.md'), '# Seed\nlocal dirty change\n', 'utf8');
    await writeFile(join(peerDir, 'remote.md'), '# Remote\nnew file\n', 'utf8');
    await runGit(peerDir, ['add', 'remote.md']);
    await runGit(peerDir, ['commit', '-m', 'Remote update']);
    await runGit(peerDir, ['push']);

    const gitService = new GitService({ vaultDir: localDir });
    const pullResult = await gitService.pullBranch();

    assert.equal(pullResult.pullBackup, null);
    assert.equal(await readFile(join(localDir, 'tracked.md'), 'utf8'), '# Seed\nlocal dirty change\n');
    assert.equal(await readFile(join(localDir, 'remote.md'), 'utf8'), '# Remote\nnew file\n');
    assert.equal((await execFile('git', ['status', '--porcelain=v1'], { cwd: localDir })).stdout.trim(), 'M tracked.md');
  });

  test('GitService pull creates a backup bundle when tracked local edits overlap upstream changes', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);

    await writeFile(join(peerDir, 'tracked.md'), '# Seed\nupdated remotely\n', 'utf8');
    await runGit(peerDir, ['add', 'tracked.md']);
    await runGit(peerDir, ['commit', '-m', 'Remote update']);
    await runGit(peerDir, ['push']);

    await writeFile(join(localDir, 'tracked.md'), '# Seed\nlocal overlap\n', 'utf8');

    const gitService = new GitService({ vaultDir: localDir });
    const pullResult = await gitService.pullBranch();
    const pullBackups = await gitService.listPullBackups();

    assert.equal(pullResult.pullBackup?.fileCount, 1);
    assert.equal(await readFile(join(localDir, 'tracked.md'), 'utf8'), '# Seed\nupdated remotely\n');
    assert.equal(
      await readFile(join(localDir, pullResult.pullBackup.summaryPath.replace('/summary.md', '/files/tracked.md')), 'utf8'),
      '# Seed\nlocal overlap\n',
    );
    assert.equal(
      await readFile(join(localDir, pullResult.pullBackup.summaryPath), 'utf8'),
      await readFile(join(localDir, pullBackups[0].summaryPath), 'utf8'),
    );
    assert.equal((await execFile('git', ['status', '--porcelain=v1'], { cwd: localDir })).stdout.trim(), '');
  });

  test('GitService pull backup preserves staged and unstaged patch artifacts for partially staged overlaps', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);

    await writeFile(join(localDir, 'tracked.md'), '# Seed\nstaged only\n', 'utf8');
    await runGit(localDir, ['add', 'tracked.md']);
    await writeFile(join(localDir, 'tracked.md'), '# Seed\nstaged only\nunstaged only\n', 'utf8');

    await writeFile(join(peerDir, 'tracked.md'), '# Seed\nupdated remotely\n', 'utf8');
    await runGit(peerDir, ['add', 'tracked.md']);
    await runGit(peerDir, ['commit', '-m', 'Remote overlap']);
    await runGit(peerDir, ['push']);

    const gitService = new GitService({ vaultDir: localDir });
    const pullResult = await gitService.pullBranch();
    const backupRoot = join(localDir, pullResult.pullBackup.summaryPath.replace('/summary.md', ''));
    const stagedPatch = await readFile(join(backupRoot, 'patches/tracked.md.staged.patch'), 'utf8');
    const worktreePatch = await readFile(join(backupRoot, 'patches/tracked.md.worktree.patch'), 'utf8');
    const summary = await readFile(join(localDir, pullResult.pullBackup.summaryPath), 'utf8');

    assert.match(stagedPatch, /\+staged only/);
    assert.doesNotMatch(stagedPatch, /\+unstaged only/);
    assert.match(worktreePatch, /\+unstaged only/);
    assert.match(summary, /Staged patch:/);
    assert.match(summary, /Worktree patch:/);
  });

  test('GitService pull creates a backup bundle when an untracked local file overlaps a new upstream file', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);

    await writeFile(join(peerDir, 'clash.md'), '# Remote\nincoming\n', 'utf8');
    await runGit(peerDir, ['add', 'clash.md']);
    await runGit(peerDir, ['commit', '-m', 'Add clash file']);
    await runGit(peerDir, ['push']);

    await writeFile(join(localDir, 'clash.md'), '# Local\nscratch\n', 'utf8');

    const gitService = new GitService({ vaultDir: localDir });
    const pullResult = await gitService.pullBranch();

    assert.equal(pullResult.pullBackup?.fileCount, 1);
    assert.equal(await readFile(join(localDir, 'clash.md'), 'utf8'), '# Remote\nincoming\n');
    assert.equal(
      await readFile(join(localDir, pullResult.pullBackup.summaryPath.replace('/summary.md', '/files/clash.md')), 'utf8'),
      '# Local\nscratch\n',
    );
    assert.equal((await execFile('git', ['status', '--porcelain=v1'], { cwd: localDir })).stdout.trim(), '');
  });

  test('GitService pull handles ahead-only and non-conflicting diverged history without losing dirty changes', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);

    await writeFile(join(localDir, 'local.md'), '# Local commit\n', 'utf8');
    await runGit(localDir, ['add', 'local.md']);
    await runGit(localDir, ['commit', '-m', 'Local commit']);

    const gitService = new GitService({ vaultDir: localDir });
    await gitService.pullBranch();
    await writeFile(join(localDir, 'local.md'), '# Local commit\nlocal dirty change\n', 'utf8');

    await writeFile(join(peerDir, 'remote.md'), '# Remote commit\n', 'utf8');
    await runGit(peerDir, ['add', 'remote.md']);
    await runGit(peerDir, ['commit', '-m', 'Remote commit']);
    await runGit(peerDir, ['push']);

    await gitService.pullBranch({
      author: {
        email: 'puller@example.com',
        name: 'Pulling User',
      },
    });
    await gitService.pushBranch();

    assert.equal(await runGitOutput(localDir, ['show', '-s', '--format=%an <%ae>', 'HEAD']), 'Pulling User <puller@example.com>');
    assert.equal(await readFile(join(localDir, 'local.md'), 'utf8'), '# Local commit\nlocal dirty change\n');
    assert.equal(await readFile(join(localDir, 'remote.md'), 'utf8'), '# Remote commit\n');
    assert.equal(await runGitOutput(localDir, ['rev-list', '--count', '@{upstream}..HEAD']), '0');
  });

  test('GitService pull rejects conflicting commits before mutating the worktree', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);

    await writeFile(join(localDir, 'tracked.md'), '# Seed\nlocal commit\n', 'utf8');
    await runGit(localDir, ['add', 'tracked.md']);
    await runGit(localDir, ['commit', '-m', 'Local commit']);

    await writeFile(join(peerDir, 'tracked.md'), '# Seed\nremote commit\n', 'utf8');
    await runGit(peerDir, ['add', 'tracked.md']);
    await runGit(peerDir, ['commit', '-m', 'Remote commit']);
    await runGit(peerDir, ['push']);

    const gitService = new GitService({ vaultDir: localDir });

    await assert.rejects(
      gitService.pullBranch(),
      (error) => error?.statusCode === 409 && error?.requestCode === 'pull_conflicted_commits',
    );

    assert.equal(String((await execFile('git', ['log', '-1', '--pretty=%s'], { cwd: localDir })).stdout).trim(), 'Local commit');
    assert.equal(await readFile(join(localDir, 'tracked.md'), 'utf8'), '# Seed\nlocal commit\n');
    assert.equal((await execFile('git', ['status', '--porcelain=v1'], { cwd: localDir })).stdout.trim(), '');
    assert.deepEqual(await gitService.listPullBackups(), []);
  });
});

describe('Reset and history', { concurrency: 4 }, () => {
  test('GitService resets a file to the current branch content', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-local-reset-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'tracked.md'), '# Base\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await writeFile(join(repoDir, 'tracked.md'), '# Local change\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);

    const gitService = new GitService({ vaultDir: repoDir });
    const resetResult = await gitService.resetFileToHead('tracked.md');

    const restored = await execFile('git', ['show', 'HEAD:tracked.md'], { cwd: repoDir });
    assert.equal((await execFile('git', ['status', '--porcelain=v1'], { cwd: repoDir })).stdout.trim(), '');
    assert.equal(String(restored.stdout), '# Base\n');
    assert.equal(resetResult.sourceRef, 'HEAD');
    assert.deepEqual(resetResult.workspaceChange.changedPaths, ['tracked.md']);
  });

  test('GitService reset deletes files that do not exist on the current branch HEAD', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-local-reset-delete-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'tracked.md'), '# Base\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await writeFile(join(repoDir, 'local-only.md'), '# Remove me\n', 'utf8');
    await runGit(repoDir, ['add', 'local-only.md']);

    const gitService = new GitService({ vaultDir: repoDir });
    const resetResult = await gitService.resetFileToHead('local-only.md');

    await assert.rejects(stat(join(repoDir, 'local-only.md')));
    assert.deepEqual(resetResult.workspaceChange.deletedPaths, ['local-only.md']);
  });

  test('GitService lists current-branch history summaries without patch payloads', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-history-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'tracked.md'), '# One\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    await writeFile(join(repoDir, 'tracked.md'), '# Two\nupdated\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await runGit(repoDir, ['commit', '-m', 'Second commit']);

    const gitService = new GitService({ vaultDir: repoDir });
    const history = await gitService.getHistory({ limit: 10, offset: 0 });

    assert.equal(history.isGitRepo, true);
    assert.equal(history.commits.length, 2);
    assert.equal(history.commits[0].subject, 'Second commit');
    assert.equal(history.commits[0].filesChanged, 1);
    assert.equal('hunks' in history.commits[0], false);
  });

  test('GitService returns file history entries that follow renames', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-file-history-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'before.md'), '# Before\nbase\n', 'utf8');
    await runGit(repoDir, ['add', 'before.md']);
    await runGit(repoDir, ['commit', '-m', 'Add before']);
    await runGit(repoDir, ['mv', 'before.md', 'after.md']);
    await writeFile(join(repoDir, 'after.md'), '# Before\nbase\nupdated\n', 'utf8');
    await runGit(repoDir, ['add', 'after.md']);
    await runGit(repoDir, ['commit', '-m', 'Rename file']);

    const gitService = new GitService({ vaultDir: repoDir });
    const history = await gitService.getFileHistory({ limit: 10, offset: 0, path: 'after.md' });

    assert.equal(history.isGitRepo, true);
    assert.equal(history.commits.length, 2);
    assert.equal(history.commits[0].status, 'renamed');
    assert.equal(history.commits[0].oldPath, 'before.md');
    assert.equal(history.commits[0].pathAtCommit, 'after.md');
    assert.equal(history.commits[1].pathAtCommit, 'before.md');
  });

  test('GitService does not include a low-similarity deleted file in another file history', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-file-history-unrelated-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'other.md'), 'common one\ncommon two\nold alpha\nold beta\nold gamma\nold delta\n', 'utf8');
    await runGit(repoDir, ['add', 'other.md']);
    await runGit(repoDir, ['commit', '-m', 'Add other file']);
    await runGit(repoDir, ['rm', 'other.md']);
    await writeFile(join(repoDir, 'opened.md'), 'common one\ncommon two\nnew alpha\nnew beta\nnew gamma\nnew delta\n', 'utf8');
    await runGit(repoDir, ['add', 'opened.md']);
    await runGit(repoDir, ['commit', '-m', 'Replace with opened file']);

    const gitService = new GitService({ vaultDir: repoDir });
    const history = await gitService.getFileHistory({ limit: 10, offset: 0, path: 'opened.md' });

    assert.deepEqual(history.commits.map((commit) => commit.subject), ['Replace with opened file']);
    assert.equal(history.commits[0].pathAtCommit, 'opened.md');
    assert.equal(history.commits[0].status, 'added');
  });

  test('GitService returns root commit metadata and file-scoped commit diffs', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-commit-detail-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'tracked.md'), '# Root\n\nhello\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    const rootHash = await runGitOutput(repoDir, ['rev-parse', 'HEAD']);

    const gitService = new GitService({ vaultDir: repoDir });
    const metadata = await gitService.getCommit({ hash: rootHash, metaOnly: true });
    assert.equal(metadata.source, 'commit');
    assert.equal(metadata.commit.hash, rootHash);
    assert.equal(metadata.files.length, 1);
    assert.equal(metadata.files[0].path, 'tracked.md');
    assert.equal(Array.isArray(metadata.files[0].hunks), false);

    const detail = await gitService.getCommit({ hash: rootHash, path: 'tracked.md' });
    assert.equal(detail.files.length, 1);
    assert.equal(detail.files[0].path, 'tracked.md');
    assert.equal(detail.files[0].status, 'added');
    assert.equal(detail.files[0].hunks.length > 0, true);
  });

  test('GitService returns historical file snapshots for text vault files', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-file-snapshot-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);
    await writeFile(join(repoDir, 'tracked.md'), '# Root\n\nhello\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    const rootHash = await runGitOutput(repoDir, ['rev-parse', 'HEAD']);

    const gitService = new GitService({ vaultDir: repoDir });
    const snapshot = await gitService.getFileSnapshot({ hash: rootHash, path: 'tracked.md' });

    assert.equal(snapshot.hash, rootHash);
    assert.equal(snapshot.path, 'tracked.md');
    assert.equal(snapshot.fileKind, 'markdown');
    assert.equal(snapshot.content, '# Root\n\nhello\n');

    await assert.rejects(
      gitService.getFileSnapshot({ hash: rootHash, path: 'missing.md' }),
      (error) => error?.statusCode === 404,
    );

    await assert.rejects(
      gitService.getFileSnapshot({ hash: 'HEAD', path: 'tracked.md' }),
      (error) => error?.statusCode === 400,
    );

    await writeFile(join(repoDir, 'tracked.md'), '# Staged\n', 'utf8');
    await runGit(repoDir, ['add', 'tracked.md']);
    await writeFile(join(repoDir, 'tracked.md'), '# Unstaged\n', 'utf8');
    assert.equal((await gitService.getFileSnapshot({ path: 'tracked.md', ref: 'HEAD' })).content, snapshot.content);
    assert.equal((await gitService.getFileSnapshot({ path: 'tracked.md', ref: 'INDEX' })).content, '# Staged\n');
    await runGit(repoDir, ['add', 'tracked.md']);
    assert.equal((await gitService.getFileSnapshot({ path: 'tracked.md', ref: 'INDEX' })).content, '# Unstaged\n');
  });

  test('GitService guards large commit file diffs and deduplicates repeated identical requests', async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), 'collabmd-git-commit-guarded-'));
    t.after(async () => {
      await rm(repoDir, { force: true, recursive: true });
    });

    await runGit(repoDir, ['init']);
    await runGit(repoDir, ['config', 'user.email', 'tests@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'CollabMD Tests']);

    const largeContent = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`).join('\n');
    await writeFile(join(repoDir, 'large.md'), `${largeContent}\n`, 'utf8');
    await runGit(repoDir, ['add', 'large.md']);
    await runGit(repoDir, ['commit', '-m', 'Add large file']);
    const headHash = await runGitOutput(repoDir, ['rev-parse', 'HEAD']);

    const counter = createCountingExecFileImpl();
    const gitService = new GitService({
      execFileImpl: counter.execFileImpl,
      maxInitialPatchLines: 20,
      vaultDir: repoDir,
    });

    const [first, second] = await Promise.all([
      gitService.getCommit({ hash: headHash, path: 'large.md' }),
      gitService.getCommit({ hash: headHash, path: 'large.md' }),
    ]);

    assert.equal(first.files[0].tooLarge, true);
    assert.equal(first.files[0].canLoadFullPatch, true);
    assert.deepEqual(first, second);
    assert.equal(counter.calls.some((args) => args.includes(headHash)), true);
  });

  test('GitService passes configured command env to subprocesses', async (t) => {
    const repoDir = await createFixtureRepository(t);
    const observedEnvs = [];
    const gitService = new GitService({
      commandEnv: {
        COLLABMD_TEST_GIT_ENV: 'expected-value',
      },
      execFileImpl: async (...args) => {
        const options = args[2] ?? {};
        observedEnvs.push(options.env);
        return execFile(...args);
      },
      vaultDir: repoDir,
    });

    await gitService.getStatus({ force: true });

    assert.equal(observedEnvs.length > 0, true);
    assert.equal(
      observedEnvs.every((env) => env?.COLLABMD_TEST_GIT_ENV === 'expected-value'),
      true,
    );
  });

  test('GitService pull backs up a staged rename before applying an upstream edit to its source', async (t) => {
    const { localDir, peerDir } = await createRemotePullFixture(t);
    await runGit(localDir, ['mv', 'tracked.md', 'renamed.md']);
    await writeFile(join(peerDir, 'tracked.md'), 'Remote text', 'utf8');
    await runGit(peerDir, ['commit', '-am', 'Update rename source']);
    await runGit(peerDir, ['push']);

    const service = new GitService({ vaultDir: localDir });
    const result = await service.pullBranch();
    assert.ok(result.pullBackup);
    assert.equal(await readFile(join(localDir, 'tracked.md'), 'utf8'), 'Remote text');
    assert.equal((await execFile('git', ['ls-files', '--unmerged'], { cwd: localDir })).stdout, '');
    assert.equal((await execFile('git', ['stash', 'list'], { cwd: localDir })).stdout, '');
  });

  test('GitService stages the exact file when two names differ only by a leading space', async (t) => {
    const repoDir = await createFixtureRepository(t);
    await writeFile(join(repoDir, ' plan.md'), 'leading space');
    await writeFile(join(repoDir, 'plan.md'), 'no leading space');
    const service = new GitService({ vaultDir: repoDir });
    await service.stageFile(' plan.md');
    const status = await service.getStatus();
    assert.ok(status.sections.find(({ key }) => key === 'staged').files.some(({ path }) => path === ' plan.md'));
    assert.ok(status.sections.find(({ key }) => key === 'untracked').files.some(({ path }) => path === 'plan.md'));
  });
});
