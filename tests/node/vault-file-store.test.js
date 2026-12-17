import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import sharp from 'sharp';

import { createImageBuffer, createOrientedJpegBuffer } from './helpers/image-fixtures.js';
import { VaultFileStore } from '../../src/server/infrastructure/persistence/vault-file-store.js';
import { createWorkspaceTree } from '../../src/server/domain/workspace-state.js';

async function createVaultStore() {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-vault-'));

  // Seed some files
  await mkdir(join(vaultDir, 'notes'), { recursive: true });
  await writeFile(join(vaultDir, 'README.md'), '# Readme\n', 'utf-8');
  await writeFile(join(vaultDir, 'notes/daily.md'), '# Daily\n', 'utf-8');

  return {
    cleanup: () => rm(vaultDir, { force: true, recursive: true }),
    store: new VaultFileStore({ vaultDir }),
    vaultDir,
  };
}

async function pathExists(pathValue) {
  try {
    await access(pathValue);
    return true;
  } catch {
    return false;
  }
}

test('concurrent creates preserve the winning content and reject every duplicate', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);
  const contents = Array.from({ length: 10 }, (_, index) => `upload ${index}`);
  const results = await Promise.all(contents.map((content) => store.createFile('same.md', content)));
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(await store.readMarkdownFile('same.md'), contents[results.findIndex((result) => result.ok)]);
  assert.ok(results.filter((result) => !result.ok).every((result) => result.error === 'File already exists'));
});

test('VaultFileStore protects reserved paths across public file and directory operations', async (t) => {
  const { store, vaultDir, cleanup } = await createVaultStore();
  t.after(cleanup);
  for (const reserved of ['.git', '.collabmd', '.GIT', '.COLLABMD', 'notes/.git', 'notes\\.collabmd', 'NODE_MODULES']) {
    assert.equal((await store.createDirectory(reserved)).ok, false, reserved);
    assert.equal((await store.createFile(`${reserved}/config.md`, 'bad')).ok, false, reserved);
    assert.equal((await store.renameDirectory('notes', reserved)).ok, false, reserved);
    assert.equal((await store.renameDirectory(reserved, 'moved')).ok, false, reserved);
    assert.equal((await store.deleteDirectory(reserved, { recursive: true })).ok, false, reserved);
    assert.equal((await store.resolveDirectoryDownloadRoot(reserved)).ok, false, reserved);
    assert.equal((await store.renameFile('README.md', `${reserved}/config.md`)).ok, false, reserved);
  }
  assert.equal((await store.renameDirectory('README.md', 'config')).ok, false);
  await mkdir(join(vaultDir, 'folder.md'));
  assert.equal((await store.renameFile('folder.md', 'renamed.md')).ok, false);
  assert.equal(await store.readMarkdownFile('README.md'), '# Readme\n');
});

test('competing renames preserve the losing note and both sets of comments', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);
  const paths = ['README.md', 'notes/daily.md'];
  const contents = await Promise.all(paths.map((path) => store.readMarkdownFile(path)));
  for (const path of paths) await store.writeCommentThreads(path, [{ id: path }]);
  const results = await Promise.all(paths.map((path) => store.renameFile(path, 'result.md')));
  const winner = results.findIndex((result) => result.ok);
  assert.notEqual(winner, -1);
  const loser = 1 - winner;
  assert.equal(results[loser].statusCode, 409);
  assert.equal(await store.readMarkdownFile(paths[winner]), null);
  assert.equal(await store.readMarkdownFile('result.md'), contents[winner]);
  assert.equal(await store.readMarkdownFile(paths[loser]), contents[loser]);
  assert.deepEqual(await store.readCommentThreads('result.md'), [{ id: paths[winner] }]);
  assert.deepEqual(await store.readCommentThreads(paths[loser]), [{ id: paths[loser] }]);
});

test('collaborative save preserves the existing permission bits', async (t) => {
  const { store, vaultDir, cleanup } = await createVaultStore();
  t.after(cleanup);
  const path = join(vaultDir, 'README.md');
  for (const mode of [0o600, 0o770]) {
    await chmod(path, mode);
    assert.equal((await store.persistCollaborationState('README.md', {
      commentThreads: [{ id: 'first' }], content: 'updated', snapshot: Uint8Array.of(1),
    })).ok, true);
    assert.equal((await stat(path)).mode & 0o777, mode);
    for (const sidecar of ['comments/README.md.json', 'yjs/README.md.bin']) {
      assert.equal((await stat(join(vaultDir, '.collabmd', sidecar))).mode & 0o077, 0);
    }
  }
});

test('saving against a stale text baseline preserves disk content and rolls back sidecars', async (t) => {
  const { store, vaultDir, cleanup } = await createVaultStore();
  t.after(cleanup);
  const path = join(vaultDir, 'README.md');
  await writeFile(path, 'original\r\n');
  const saved = await store.persistCollaborationState('README.md', {
    commentThreads: [{ id: 'first' }], content: 'updated', expectedText: 'original\n', snapshot: Uint8Array.of(1),
  });
  assert.equal(saved.ok, true);
  for (const external of ['external\r\n', null]) {
    if (external === null) await rm(path);
    else await writeFile(path, external);
    const result = await store.persistCollaborationState('README.md', {
      commentThreads: [], content: 'pending edit', expectedText: 'updated', snapshot: Uint8Array.of(2),
    });
    assert.deepEqual(result, { ok: false, diskChanged: true, currentContent: external });
    assert.equal(await store.readMarkdownFile('README.md'), external);
    assert.deepEqual(await store.readCommentThreads('README.md'), [{ id: 'first' }]);
    assert.deepEqual(await store.readCollaborationSnapshot('README.md'), Uint8Array.of(1));
  }
});

test('VaultFileStore rejects leaf, parent and dangling symlinks for reads and mutations', async (t) => {
  const { store, vaultDir, cleanup } = await createVaultStore();
  const outside = await mkdtemp(join(tmpdir(), 'collabmd-outside-'));
  t.after(async () => { await cleanup(); await rm(outside, { force: true, recursive: true }); });
  await writeFile(join(outside, 'secret.md'), 'outside');
  await symlink(outside, join(vaultDir, 'linked'));
  await symlink(join(outside, 'secret.md'), join(vaultDir, 'leaf.md'));
  await symlink(join(outside, 'missing.md'), join(vaultDir, 'dangling.md'));
  for (const path of ['linked/secret.md', 'leaf.md', 'dangling.md', 'linked/new/deep.md']) {
    assert.equal(await store.readMarkdownFile(path), null, path);
    assert.equal(await store.openDownloadFileStream(path), null, path);
    assert.equal((await store.createFile(path, 'bad')).ok, false, path);
    assert.equal((await store.writeEditableVaultContent(path, 'bad')).ok, false, path);
    assert.equal((await store.deleteFile(path)).ok, false, path);
    assert.equal((await store.renameFile('README.md', path)).ok, false, path);
    assert.equal((await store.renameFile(path, 'new.md')).ok, false, path);
  }
  assert.equal((await store.resolveDirectoryDownloadRoot('linked')).ok, false);
  assert.equal((await store.renameDirectory('linked', 'moved')).ok, false);
  assert.equal((await store.deleteDirectory('linked', { recursive: true })).ok, false);
  assert.equal((await store.createDirectory('linked/new')).ok, false);
  const tree = createWorkspaceTree((await store.scanWorkspaceState()).entries);
  assert.equal(tree.some((entry) => ['leaf.md', 'dangling.md', 'linked'].includes(entry.name)), false);
  assert.equal(await readFile(join(outside, 'secret.md'), 'utf8'), 'outside');
  assert.equal(await pathExists(join(outside, 'missing.md')), false);
  assert.equal(await pathExists(join(outside, 'new')), false);
});

test('VaultFileStore rejects symlinked sidecars while preserving configured root symlinks', async (t) => {
  const { vaultDir, cleanup } = await createVaultStore();
  const outside = await mkdtemp(join(tmpdir(), 'collabmd-sidecar-outside-'));
  t.after(async () => { await cleanup(); await rm(outside, { force: true, recursive: true }); });
  await symlink(vaultDir, join(outside, 'vault'));
  const store = new VaultFileStore({ vaultDir: join(outside, 'vault') });
  assert.equal((await store.writeEditableVaultContent('README.md', 'safe')).ok, true);
  await rm(join(vaultDir, '.collabmd'), { force: true, recursive: true });
  await symlink(outside, join(vaultDir, '.collabmd'));
  assert.equal((await store.writeCommentThreads('README.md', [{ id: 'unsafe' }])).ok, false);
  assert.equal((await store.writeCollaborationSnapshot('README.md', Uint8Array.of(1))).ok, false);
  assert.equal((await store.persistCollaborationState('README.md', { content: 'bad' })).ok, false);
  assert.equal(await store.readMarkdownFile('README.md'), 'safe');
  assert.equal(await pathExists(join(outside, 'comments')), false);
  assert.equal(await pathExists(join(outside, 'yjs')), false);
});

function createGifBuffer() {
  return Buffer.from('R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
}

test('VaultFileStore reads file tree with directories and markdown files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const tree = createWorkspaceTree((await store.scanWorkspaceState()).entries);
  assert.ok(Array.isArray(tree));

  const dir = tree.find((n) => n.name === 'notes');
  assert.ok(dir);
  assert.equal(dir.type, 'directory');
  assert.ok(dir.children.some((c) => c.name === 'daily.md'));

  const readme = tree.find((n) => n.name === 'README.md');
  assert.ok(readme);
  assert.equal(readme.type, 'file');
});

test('VaultFileStore reads and writes markdown files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const content = await store.readMarkdownFile('README.md');
  assert.equal(content, '# Readme\n');

  await store.writeEditableVaultContent('README.md', '# Updated\n');
  const updated = await store.readMarkdownFile('README.md');
  assert.equal(updated, '# Updated\n');
});

test('VaultFileStore reads and writes base files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const createResult = await store.createFile('views/tasks.base', [
    'filters: file.ext == "md"',
    'views:',
    '  - type: table',
  ].join('\n'));
  assert.equal(createResult.ok, true);

  const content = await store.readBaseFile('views/tasks.base');
  assert.match(content ?? '', /filters: file\.ext == "md"/);

  const writeResult = await store.writeEditableVaultContent('views/tasks.base', [
    'filters: file.ext == "md"',
    'views:',
    '  - type: list',
  ].join('\n'));
  assert.equal(writeResult.ok, true);

  const updated = await store.readBaseFile('views/tasks.base');
  assert.match(updated ?? '', /type: list/);
});

test('VaultFileStore can preserve the current collaboration snapshot during room-owned file persists', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const snapshot = Uint8Array.from([1, 2, 3, 4]);
  const snapshotWrite = await store.writeCollaborationSnapshot('README.md', snapshot);
  assert.equal(snapshotWrite.ok, true);

  const writeResult = await store.writeEditableVaultContent('README.md', '# Updated via room\n', {
    invalidateCollaborationSnapshot: false,
  });
  assert.equal(writeResult.ok, true);

  const preservedSnapshot = await store.readCollaborationSnapshot('README.md');
  assert.deepEqual(Array.from(preservedSnapshot ?? []), Array.from(snapshot));

  const invalidatingWrite = await store.writeEditableVaultContent('README.md', '# Updated via API\n');
  assert.equal(invalidatingWrite.ok, true);
  assert.equal(await store.readCollaborationSnapshot('README.md'), null);
});

test('VaultFileStore keeps collaboration snapshots complete during replacement', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);
  const size = 262_144;
  assert.equal((await store.writeCollaborationSnapshot('README.md', new Uint8Array(size).fill(1))).ok, true);
  let finished = false;
  let incompleteSnapshot = false;
  const writer = (async () => {
    try {
      for (let value = 2; value < 14; value += 1) {
        assert.equal((await store.writeCollaborationSnapshot('README.md', new Uint8Array(size).fill(value))).ok, true);
      }
    } finally {
      finished = true;
    }
  })();
  const reader = (async () => {
    while (!finished) {
      const snapshot = await store.readCollaborationSnapshot('README.md');
      incompleteSnapshot ||= snapshot?.length !== size || !snapshot.every((value) => value === snapshot[0]);
    }
  })();
  await Promise.all([writer, reader]);
  assert.equal(incompleteSnapshot, false, 'Readers must see a complete old or new snapshot');
});

test('VaultFileStore persists content, comments, and snapshot as one staged collaboration update', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const threads = [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 1,
    anchorKind: 'line',
    anchorQuote: '# Updated atomically',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 1,
    createdAt: 1,
    createdByColor: '#0f172a',
    createdByName: 'Reviewer',
    createdByPeerId: 'peer-1',
    id: 'thread-atomic',
    messages: [{
      body: 'Atomic persist keeps metadata aligned.',
      createdAt: 1,
      id: 'message-atomic',
      peerId: 'peer-1',
      reactions: [{
        emoji: '🎉',
        users: [{
          reactedAt: 1,
          userColor: '#0f172a',
          userId: 'user-1',
          userName: 'Reviewer',
        }],
      }],
      userColor: '#0f172a',
      userName: 'Reviewer',
    }],
    resolvedAt: null,
    resolvedByColor: '',
    resolvedByName: '',
    resolvedByPeerId: '',
  }];
  const snapshot = Uint8Array.from([9, 8, 7, 6]);

  const result = await store.persistCollaborationState('README.md', {
    commentThreads: threads,
    content: '# Updated atomically\n',
    snapshot,
  });

  assert.equal(result.ok, true);
  assert.equal(await store.readMarkdownFile('README.md'), '# Updated atomically\n');
  assert.deepEqual(await store.readCommentThreads('README.md'), threads);
  assert.deepEqual(Array.from(await store.readCollaborationSnapshot('README.md') ?? []), Array.from(snapshot));
  assert.deepEqual(await readdir(join(store.vaultDir, '.collabmd/.tmp')), []);
});

test('VaultFileStore keeps live content readable while collaboration state is replaced', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  let keepReading = true;
  let missingReads = 0;
  const reader = (async () => {
    while (keepReading) {
      if (await store.readMarkdownFile('README.md') === null) {
        missingReads += 1;
      }
    }
  })();

  for (let index = 0; index < 100; index += 1) {
    const result = await store.persistCollaborationState('README.md', {
      content: `# Updated ${index}\n`,
      snapshot: Uint8Array.from([index]),
    });
    assert.equal(result.ok, true);
  }

  keepReading = false;
  await reader;
  assert.equal(missingReads, 0);
});

test('VaultFileStore persists collaboration sidecars without touching vault content', async (t) => {
  const { store, cleanup, vaultDir } = await createVaultStore();
  t.after(cleanup);

  await writeFile(join(vaultDir, 'README.md'), '# Readme\r\n', 'utf-8');
  const beforeStat = await stat(join(vaultDir, 'README.md'));
  const snapshot = Uint8Array.from([4, 5, 6]);

  const result = await store.persistCollaborationState('README.md', {
    commentThreads: [],
    includeContent: false,
    snapshot,
  });

  const afterStat = await stat(join(vaultDir, 'README.md'));
  assert.equal(result.ok, true);
  assert.equal(await readFile(join(vaultDir, 'README.md'), 'utf-8'), '# Readme\r\n');
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
  assert.deepEqual(Array.from(await store.readCollaborationSnapshot('README.md') ?? []), Array.from(snapshot));
});

test('VaultFileStore reads comment overview from comment sidecars for supported files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  await store.writeCommentThreads('README.md', [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 1,
    anchorKind: 'line',
    anchorQuote: '# Readme',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 1,
    createdAt: 1,
    createdByName: 'Reviewer',
    id: 'thread-readme',
    messages: [{ body: 'Please update this.', createdAt: 2, id: 'message-readme', userName: 'Reviewer' }],
  }]);
  await store.createFile('diagram.drawio', '<mxfile></mxfile>');
  await store.writeCommentThreads('diagram.drawio', [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 1,
    anchorKind: 'line',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 1,
    id: 'thread-unsupported',
    messages: [{ body: 'Unsupported.', createdAt: 3, id: 'message-unsupported', userName: 'Reviewer' }],
  }]);
  await store.createFile('diagram.excalidraw', '{"type":"excalidraw","elements":[]}');
  await store.writeCommentThreads('diagram.excalidraw', [{
    anchorKind: 'diagram-element',
    anchorPoint: { x: 40, y: 60 },
    anchorSnapshot: { height: 20, type: 'rectangle', width: 40, x: 20, y: 50 },
    createdAt: 3,
    elementId: 'element-1',
    id: 'thread-excalidraw',
    messages: [{ body: 'Please label this.', createdAt: 4, id: 'message-excalidraw', userName: 'Reviewer' }],
  }]);

  store.scanWorkspaceState = async () => {
    throw new Error('Comment overview should reuse Workspace State');
  };
  const overview = await store.readCommentOverview({
    filePaths: ['README.md', 'diagram.drawio', 'diagram.excalidraw'],
  });

  assert.equal(overview.totalThreadCount, 2);
  assert.deepEqual(overview.files.map((file) => file.filePath), ['diagram.excalidraw', 'README.md']);
  assert.equal(overview.files[0].threads[0].id, 'thread-excalidraw');
  assert.equal(overview.files[1].threads[0].id, 'thread-readme');
  assert.equal(overview.files[1].threads[0].latestMessage.bodyPreview, 'Please update this.');
});

test('VaultFileStore leaves live content untouched when staged collaboration snapshot preparation fails', async (t) => {
  const { store, cleanup, vaultDir } = await createVaultStore();
  t.after(cleanup);

  await mkdir(join(vaultDir, '.collabmd'), { recursive: true });
  await writeFile(join(vaultDir, '.collabmd', 'yjs'), 'blocked', 'utf-8');

  const result = await store.persistCollaborationState('README.md', {
    commentThreads: [{
      anchorEnd: { assoc: 0, type: null },
      anchorEndLine: 1,
      anchorKind: 'line',
      anchorQuote: '# Broken update',
      anchorStart: { assoc: 0, type: null },
      anchorStartLine: 1,
      createdAt: 1,
      createdByColor: '#ef4444',
      createdByName: 'Reviewer',
      createdByPeerId: 'peer-2',
      id: 'thread-failed',
      messages: [{
        body: 'This should not commit partially.',
        createdAt: 1,
        id: 'message-failed',
        peerId: 'peer-2',
        userColor: '#ef4444',
        userName: 'Reviewer',
      }],
      resolvedAt: null,
      resolvedByColor: '',
      resolvedByName: '',
      resolvedByPeerId: '',
    }],
    content: '# Broken update\n',
    snapshot: Uint8Array.from([1, 2, 3]),
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'Invalid collaboration state path');
  assert.equal(await store.readMarkdownFile('README.md'), '# Readme\n');
  assert.deepEqual(await store.readCommentThreads('README.md'), []);
  assert.equal(await pathExists(join(vaultDir, '.collabmd/comments/README.md.json')), false);
  assert.equal(await pathExists(join(vaultDir, '.collabmd/yjs/README.md.bin')), false);
});

test('VaultFileStore persists hidden comment sidecars alongside vault files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const threads = [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 3,
    anchorKind: 'line',
    anchorQuote: 'Hello from test vault.',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 3,
    createdAt: 1,
    createdByColor: '#4f46e5',
    createdByName: 'Andes',
    createdByPeerId: 'peer-1',
    id: 'thread-1',
    messages: [{
      body: 'Please clarify this line.',
      createdAt: 1,
      id: 'comment-1',
      peerId: 'peer-1',
      reactions: [{
        emoji: '👍',
        users: [{
          reactedAt: 1,
          userColor: '#4f46e5',
          userId: 'user-1',
          userName: 'Andes',
        }],
      }],
      userColor: '#4f46e5',
      userName: 'Andes',
    }],
    resolvedAt: null,
    resolvedByColor: '',
    resolvedByName: '',
    resolvedByPeerId: '',
  }];

  const writeResult = await store.writeCommentThreads('README.md', threads);
  assert.equal(writeResult.ok, true);
  assert.deepEqual(await store.readCommentThreads('README.md'), threads);

  const tree = createWorkspaceTree((await store.scanWorkspaceState()).entries);
  assert.equal(tree.some((node) => node.name === '.collabmd'), false);

  const renameResult = await store.renameFile('README.md', 'renamed.md');
  assert.equal(renameResult.ok, true);
  assert.deepEqual(await store.readCommentThreads('README.md'), []);
  assert.deepEqual(await store.readCommentThreads('renamed.md'), threads);

  const deleteResult = await store.deleteFile('renamed.md');
  assert.equal(deleteResult.ok, true);
  assert.deepEqual(await store.readCommentThreads('renamed.md'), []);
});

test('VaultFileStore reads and writes PlantUML files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const createResult = await store.createFile('diagram.puml', '@startuml\nAlice -> Bob: Hi\n@enduml\n');
  assert.equal(createResult.ok, true);

  const content = await store.readEditableVaultContent('diagram.puml');
  assert.equal(content, '@startuml\nAlice -> Bob: Hi\n@enduml\n');

  const writeResult = await store.writeEditableVaultContent('diagram.puml', '@startuml\nBob -> Alice: Ack\n@enduml\n');
  assert.equal(writeResult.ok, true);

  const updated = await store.readEditableVaultContent('diagram.puml');
  assert.equal(updated, '@startuml\nBob -> Alice: Ack\n@enduml\n');
});

test('VaultFileStore reads and writes Mermaid files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const createResult = await store.createFile('diagram.mmd', 'flowchart TD\n  A --> B\n');
  assert.equal(createResult.ok, true);

  const content = await store.readEditableVaultContent('diagram.mmd');
  assert.equal(content, 'flowchart TD\n  A --> B\n');

  const writeResult = await store.writeEditableVaultContent('diagram.mmd', 'flowchart TD\n  B --> C\n');
  assert.equal(writeResult.ok, true);

  const updated = await store.readEditableVaultContent('diagram.mmd');
  assert.equal(updated, 'flowchart TD\n  B --> C\n');
});

test('VaultFileStore reads and writes editable vault content by path kind', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  await store.createFile('views/tasks.base', 'views:\n  - type: table\n');
  await store.createFile('reports/status.html', '<h1>Status</h1>');
  await store.createFile('diagrams/flow.mmd', 'flowchart TD\n  A --> B\n');
  await store.createFile('diagrams/sequence.plantuml', '@startuml\nAlice -> Bob: Hi\n@enduml\n');

  assert.equal(
    await store.readEditableVaultContent('views/tasks.base'),
    'views:\n  - type: table\n',
  );
  assert.equal(
    await store.readEditableVaultContent('reports/status.html'),
    '<h1>Status</h1>',
  );
  assert.equal(
    await store.readEditableVaultContent('diagrams/flow.mmd'),
    'flowchart TD\n  A --> B\n',
  );
  assert.equal(
    await store.readEditableVaultContent('diagrams/sequence.plantuml'),
    '@startuml\nAlice -> Bob: Hi\n@enduml\n',
  );

  const writeResult = await store.writeEditableVaultContent('reports/status.html', '<h1>Updated</h1>');
  assert.equal(writeResult.ok, true);
  assert.equal(await store.readEditableVaultContent('reports/status.html'), '<h1>Updated</h1>');
});

test('VaultFileStore editable vault content preserves read and write validation behavior', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  assert.equal(await store.readEditableVaultContent('missing.md'), null);
  assert.equal(await store.readEditableVaultContent('secret.txt'), null);
  assert.equal(await store.readEditableVaultContent('../outside.base'), null);

  const unsupportedWrite = await store.writeEditableVaultContent('secret.txt', 'plain text');
  assert.equal(unsupportedWrite.ok, false);
  assert.match(unsupportedWrite.error, /must end in \.md, .*\.png, .*\.svg/i);

  const invalidBaseWrite = await store.writeEditableVaultContent('../outside.base', 'views:\n');
  assert.equal(invalidBaseWrite.ok, false);
  assert.equal(invalidBaseWrite.error, 'Invalid file path — must end in .base');
});

test('VaultFileStore reads and writes .plantuml files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const createResult = await store.createFile('architecture.plantuml', '@startuml\nAlice -> Bob: Hi\n@enduml\n');
  assert.equal(createResult.ok, true);

  const content = await store.readEditableVaultContent('architecture.plantuml');
  assert.equal(content, '@startuml\nAlice -> Bob: Hi\n@enduml\n');

  const writeResult = await store.writeEditableVaultContent('architecture.plantuml', '@startuml\nBob -> Alice: Ack\n@enduml\n');
  assert.equal(writeResult.ok, true);

  const updated = await store.readEditableVaultContent('architecture.plantuml');
  assert.equal(updated, '@startuml\nBob -> Alice: Ack\n@enduml\n');
});

test('VaultFileStore creates and deletes files', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.createFile('new.md', '# New\n');
  assert.ok(result.ok);

  const content = await store.readMarkdownFile('new.md');
  assert.equal(content, '# New\n');

  // Can't create duplicate
  const duplicate = await store.createFile('new.md');
  assert.equal(duplicate.ok, false);

  const deleteResult = await store.deleteFile('new.md');
  assert.ok(deleteResult.ok);

  const deleted = await store.readMarkdownFile('new.md');
  assert.equal(deleted, null);
});

test('VaultFileStore includes empty directories in the file tree', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.createDirectory('drafts');
  assert.equal(result.ok, true);

  const tree = createWorkspaceTree((await store.scanWorkspaceState()).entries);
  const drafts = tree.find((node) => node.name === 'drafts');
  assert.ok(drafts);
  assert.equal(drafts.type, 'directory');
  assert.deepEqual(drafts.children, []);
});

test('VaultFileStore renames directories and preserves nested sidecars', async (t) => {
  const { store, cleanup, vaultDir } = await createVaultStore();
  t.after(cleanup);

  await store.writeCommentThreads('notes/daily.md', [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 1,
    anchorKind: 'line',
    anchorQuote: '# Daily',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 1,
    createdAt: 1,
    createdByColor: '#111827',
    createdByName: 'Tester',
    createdByPeerId: 'peer-1',
    id: 'thread-1',
    messages: [{
      body: 'hello',
      createdAt: 1,
      id: 'message-1',
      peerId: 'peer-1',
      userColor: '#111827',
      userName: 'Tester',
    }],
    resolvedAt: null,
    resolvedByColor: '',
    resolvedByName: '',
    resolvedByPeerId: '',
  }]);
  await store.writeCollaborationSnapshot('notes/daily.md', Uint8Array.from([1, 2, 3]));

  const result = await store.renameDirectory('notes', 'archive/notes');
  assert.equal(result.ok, true);
  assert.equal(await pathExists(join(vaultDir, 'notes')), false);
  assert.equal(await pathExists(join(vaultDir, 'archive/notes/daily.md')), true);
  assert.deepEqual(await store.readCommentThreads('archive/notes/daily.md'), [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 1,
    anchorKind: 'line',
    anchorQuote: '# Daily',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 1,
    createdAt: 1,
    createdByColor: '#111827',
    createdByName: 'Tester',
    createdByPeerId: 'peer-1',
    id: 'thread-1',
    messages: [{
      body: 'hello',
      createdAt: 1,
      id: 'message-1',
      peerId: 'peer-1',
      userColor: '#111827',
      userName: 'Tester',
    }],
    resolvedAt: null,
    resolvedByColor: '',
    resolvedByName: '',
    resolvedByPeerId: '',
  }]);
  assert.deepEqual(Array.from(await store.readCollaborationSnapshot('archive/notes/daily.md') ?? []), [1, 2, 3]);
});

test('VaultFileStore rejects deleting non-empty directories unless recursive and removes nested content recursively', async (t) => {
  const { store, cleanup, vaultDir } = await createVaultStore();
  t.after(cleanup);

  await store.writeCommentThreads('notes/daily.md', [{
    anchorEnd: { assoc: 0, type: null },
    anchorEndLine: 1,
    anchorKind: 'line',
    anchorQuote: '# Daily',
    anchorStart: { assoc: 0, type: null },
    anchorStartLine: 1,
    createdAt: 1,
    createdByColor: '#111827',
    createdByName: 'Tester',
    createdByPeerId: 'peer-1',
    id: 'thread-delete',
    messages: [{
      body: 'remove',
      createdAt: 1,
      id: 'message-delete',
      peerId: 'peer-1',
      userColor: '#111827',
      userName: 'Tester',
    }],
    resolvedAt: null,
    resolvedByColor: '',
    resolvedByName: '',
    resolvedByPeerId: '',
  }]);
  await store.writeCollaborationSnapshot('notes/daily.md', Uint8Array.from([4, 5, 6]));

  const rejected = await store.deleteDirectory('notes');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'Directory is not empty');

  const deleted = await store.deleteDirectory('notes', { recursive: true });
  assert.equal(deleted.ok, true);
  assert.equal(await pathExists(join(vaultDir, 'notes')), false);
  assert.deepEqual(await store.readCommentThreads('notes/daily.md'), []);
  assert.equal(await store.readCollaborationSnapshot('notes/daily.md'), null);
});

test('VaultFileStore converts PNG attachments to WebP next to their source markdown document', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: await createImageBuffer('png'),
    mimeType: 'image/png',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'Product Screenshot.png',
  });

  assert.equal(result.ok, true);
  assert.equal(result.altText, 'Product Screenshot');
  assert.equal(result.path, 'assets/product-screenshot-20260316-153012.webp');
  assert.equal(result.markdownSnippet, '![Product Screenshot](assets/product-screenshot-20260316-153012.webp)');

  const attachment = await store.readImageAttachmentFile(result.path);
  assert.equal(attachment?.mimeType, 'image/webp');
  assert.equal((await sharp(attachment?.content).metadata()).format, 'webp');

  const tree = createWorkspaceTree((await store.scanWorkspaceState()).entries);
  const assetsDirectory = tree.find((node) => node.name === 'assets');
  assert.ok(assetsDirectory);
  assert.equal(assetsDirectory.type, 'directory');
  assert.deepEqual(
    assetsDirectory.children.map((node) => ({ name: node.name, type: node.type })),
    [{ name: 'product-screenshot-20260316-153012.webp', type: 'image' }],
  );
});

test('VaultFileStore gives concurrent uploads distinct filenames', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);
  const options = {
    content: await createImageBuffer('png'),
    mimeType: 'image/png',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'Image.png',
  };
  const results = await Promise.all([
    store.writeImageAttachmentForDocument('README.md', options),
    store.writeImageAttachmentForDocument('README.md', options),
  ]);
  assert.ok(results.every(({ ok }) => ok));
  assert.deepEqual(results.map(({ path }) => path).sort(), [
    'assets/image-20260316-153012-2.webp',
    'assets/image-20260316-153012.webp',
  ]);
});

test('VaultFileStore converts JPEG attachments to WebP', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: await createImageBuffer('jpeg'),
    mimeType: 'image/jpeg',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'Photo.jpg',
  });

  assert.equal(result.ok, true);
  assert.equal(result.path, 'assets/photo-20260316-153012.webp');
  assert.equal((await sharp((await store.readImageAttachmentFile(result.path))?.content).metadata()).format, 'webp');
});

test('VaultFileStore auto-orients rotated JPEG attachments before WebP conversion', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: await createOrientedJpegBuffer(),
    mimeType: 'image/jpeg',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'portrait.jpg',
  });

  assert.equal(result.ok, true);

  const outputMetadata = await sharp((await store.readImageAttachmentFile(result.path))?.content).metadata();
  assert.equal(outputMetadata.format, 'webp');
  assert.equal(outputMetadata.width, 3);
  assert.equal(outputMetadata.height, 2);
  assert.equal(outputMetadata.orientation, undefined);
});

test('VaultFileStore keeps existing WebP attachments as WebP', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: await createImageBuffer('webp'),
    mimeType: 'image/webp',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'diagram.webp',
  });

  assert.equal(result.ok, true);
  assert.equal(result.path, 'assets/diagram-20260316-153012.webp');
  assert.equal((await sharp((await store.readImageAttachmentFile(result.path))?.content).metadata()).format, 'webp');
});

test('VaultFileStore keeps SVG attachments as SVG', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2" fill="#0f172a"/></svg>'),
    mimeType: 'image/svg+xml',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'diagram.svg',
  });

  assert.equal(result.ok, true);
  assert.equal(result.path, 'assets/diagram-20260316-153012.svg');
  assert.equal((await store.readImageAttachmentFile(result.path))?.mimeType, 'image/svg+xml');
});

test('VaultFileStore keeps GIF attachments as GIF', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const gifContent = createGifBuffer();
  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: gifContent,
    mimeType: 'image/gif',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'animation.gif',
  });

  assert.equal(result.ok, true);
  assert.equal(result.path, 'assets/animation-20260316-153012.gif');
  assert.deepEqual(Array.from((await store.readImageAttachmentFile(result.path))?.content ?? []), Array.from(gifContent));
});

test('VaultFileStore rejects corrupt raster uploads when WebP conversion fails', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    mimeType: 'image/png',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'broken.png',
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'Failed to convert image to WebP');
});

test('VaultFileStore rejects raster uploads whose dimensions exceed the configured limit', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const oversizedPng = await sharp({
    create: {
      background: { alpha: 1, b: 42, g: 23, r: 15 },
      channels: 4,
      height: 7000,
      width: 7000,
    },
  }).png().toBuffer();

  const result = await store.writeImageAttachmentForDocument('README.md', {
    content: oversizedPng,
    mimeType: 'image/png',
    now: new Date(2026, 2, 16, 15, 30, 12),
    originalFileName: 'huge.png',
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'Image dimensions exceed limit');
});

test('VaultFileStore streams downloads and counts directory archive entries', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  await store.createDirectory('notes/empty');
  await store.createFile('notes/reference.base', 'views:\n  - type: table\n');

  const fileDownload = await store.openDownloadFileStream('notes/reference.base');
  assert.equal(fileDownload?.mimeType, 'text/yaml; charset=utf-8');
  assert.equal(Buffer.concat(await fileDownload.stream.toArray()).toString('utf8'), 'views:\n  - type: table\n');

  const directoryRoot = await store.resolveDirectoryDownloadRoot('notes');
  assert.deepEqual(directoryRoot, {
    absolute: join(store.vaultDir, 'notes'),
    ok: true,
    rootName: 'notes',
  });
  assert.deepEqual(await store.collectDirectoryDownloadEntries(directoryRoot.absolute), {
    entries: [
      { kind: 'directory', relativePath: 'empty' },
      {
        absolutePath: join(store.vaultDir, 'notes/daily.md'),
        kind: 'file',
        relativePath: 'daily.md',
      },
      {
        absolutePath: join(store.vaultDir, 'notes/reference.base'),
        kind: 'file',
        relativePath: 'reference.base',
      },
    ],
    withinLimit: true,
  });
  assert.deepEqual(await store.collectDirectoryDownloadEntries(directoryRoot.absolute, { maxEntries: 1 }), {
    entries: [{ kind: 'directory', relativePath: 'empty' }],
    withinLimit: false,
  });
});

test('VaultFileStore rejects non-markdown delete and rename source paths', async (t) => {
  const { store, cleanup, vaultDir } = await createVaultStore();
  t.after(cleanup);

  await writeFile(join(vaultDir, 'secret.txt'), 'plain text', 'utf-8');

  const deleteResult = await store.deleteFile('secret.txt');
  assert.equal(deleteResult.ok, false);
  assert.match(deleteResult.error, /must end in \.md, .*\.png, .*\.svg/i);

  const renameResult = await store.renameFile('secret.txt', 'secret.md');
  assert.equal(renameResult.ok, false);
  assert.match(renameResult.error, /Old path must be a vault file \(\.md, .*\.png, .*\.svg\)/i);
});

test('VaultFileStore rejects path traversal', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const result = await store.readMarkdownFile('../../etc/passwd');
  assert.equal(result, null);
});

test('VaultFileStore rejects path traversal even when the target uses a vault extension', async (t) => {
  const { store, cleanup, vaultDir } = await createVaultStore();
  t.after(cleanup);

  await writeFile(join(vaultDir, 'escape.md'), '# Escape\n', 'utf-8');

  assert.equal(await store.readMarkdownFile('../escape.md'), null);
  assert.equal(await store.readMarkdownFile('notes/../escape.md'), null);

  const createResult = await store.createFile('../created-outside.md', '# Nope\n');
  assert.equal(createResult.ok, false);
  assert.match(createResult.error, /must end in \.md, .*\.png, .*\.svg/i);

  const normalizedTraversalResult = await store.createFile('notes/../created-inside.md', '# Nope\n');
  assert.equal(normalizedTraversalResult.ok, false);

  const renameResult = await store.renameFile('README.md', '../escape.md');
  assert.equal(renameResult.ok, false);
  assert.equal(renameResult.error, 'Invalid file path');

  const deleteResult = await store.deleteFile('../escape.md');
  assert.equal(deleteResult.ok, false);
  assert.match(deleteResult.error, /must end in \.md, .*\.png, .*\.svg/i);

  const directoryResult = await store.createDirectory('../outside-dir');
  assert.equal(directoryResult.ok, false);
  assert.equal(directoryResult.error, 'Invalid directory path');
});

test('VaultFileStore includes the file count in workspace state scans', async (t) => {
  const { store, cleanup } = await createVaultStore();
  t.after(cleanup);

  const snapshot = await store.scanWorkspaceState();
  assert.equal(snapshot.vaultFileCount, 2);
});

test('recursive deletion leaves a mixed folder intact', async (t) => {
  const { store, vaultDir, cleanup } = await createVaultStore();
  t.after(cleanup);
  await writeFile(join(vaultDir, 'notes/original.csv'), 'original');
  await store.writeCommentThreads('notes/daily.md', [{ id: 'retained' }]);

  assert.equal((await store.deleteDirectory('notes', { recursive: true })).statusCode, 409);
  assert.equal(await readFile(join(vaultDir, 'notes/original.csv'), 'utf8'), 'original');
  assert.equal(await store.readMarkdownFile('notes/daily.md'), '# Daily\n');
  assert.deepEqual(await store.readCommentThreads('notes/daily.md'), [{ id: 'retained' }]);
});

test('conditional file writes preserve an intervening external save', async (t) => {
  const { store, vaultDir, cleanup } = await createVaultStore();
  t.after(cleanup);
  const expectedContent = await store.readMarkdownFile('README.md');
  await writeFile(join(vaultDir, 'README.md'), 'External save');

  assert.equal((await store.writeEditableVaultContent('README.md', 'Agent edit', { expectedContent })).diskChanged, true);
  assert.equal(await store.readMarkdownFile('README.md'), 'External save');
  assert.equal((await store.writeEditableVaultContent('README.md', 'Agent edit', { expectedContent: 'External save' })).ok, true);
  assert.equal(await store.readMarkdownFile('README.md'), 'Agent edit');
});

test('ordinary writes replace the file atomically and preserve permissions', async (t) => {
  const { cleanup, store, vaultDir } = await createVaultStore();
  t.after(cleanup);
  const path = join(vaultDir, 'README.md');
  await chmod(path, 0o600);
  const before = await stat(path);
  async function* interruptedWrite() {
    yield 'partial';
    throw new Error('interrupted write');
  }
  assert.equal((await store.writeEditableVaultContent('README.md', interruptedWrite())).ok, false);
  assert.equal(await readFile(path, 'utf8'), '# Readme\n');
  assert.equal((await readdir(vaultDir)).some((name) => name.startsWith('.collabmd-tmp-')), false);
  assert.equal((await store.writeEditableVaultContent('README.md', 'updated')).ok, true);
  const after = await stat(path);
  assert.notEqual(after.ino, before.ino);
  assert.equal(after.mode & 0o777, 0o600);
  assert.equal(await readFile(path, 'utf8'), 'updated');
  assert.equal((await store.writeEditableVaultContent('new/note.md', 'created')).ok, true);
});
