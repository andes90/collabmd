import test from 'node:test';
import assert from 'node:assert/strict';

import { WorkspaceSyncClient } from '../../src/client/infrastructure/workspace-sync-client.js';

function snapshotTree(tree) {
  return JSON.parse(JSON.stringify(tree));
}

test('WorkspaceSyncClient updates timestamps without sorting until a file changes order', (t) => {
  const notifications = [];
  const client = new WorkspaceSyncClient({ onTreeChange: (tree, meta) => notifications.push({ tree, meta }) });
  t.after(() => client.destroy());
  const note = { path: 'a.md', name: 'a.md', type: 'file', mtimeMs: 1 };
  client.entries.set(note.path, note);
  client.entries.set('b.md', { path: 'b.md', name: 'b.md', type: 'file' });
  const tree = client.treeModel.reset(client.entries.toJSON());
  const first = tree[0];
  let reads = 0;
  Object.defineProperty(tree[1], 'name', { get() { reads++; return 'b.md'; } });
  client._didInitialSync = true;
  client.entries.observe(client.handleEntriesChange);

  client.entries.set(note.path, { ...note, mtimeMs: 2 });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].tree, tree);
  assert.deepEqual(notifications[0].meta, { changedPaths: ['a.md'], metadataOnly: true, reset: false });
  assert.equal(tree[0], first);
  assert.equal(first.mtimeMs, 2);
  assert.equal(reads, 0);

  client.entries.set(note.path, { ...note, name: 'z.md' });
  assert.equal(notifications.at(-1).meta.metadataOnly, false);
  assert.equal(tree[1], first);
  assert.equal(tree[1].name, 'z.md');

  client.entries.set('docs', { path: 'docs', name: 'docs', type: 'directory' });
  const child = { path: 'docs/a.md', name: 'a.md', type: 'file' };
  client.entries.set(child.path, child);
  client.entries.delete('docs');
  client.entries.set(child.path, { ...child, mtimeMs: 3 });
  assert.deepEqual(tree.map((node) => node.name), ['a.md', 'b.md', 'z.md']);
  assert.equal(notifications.at(-1).meta.metadataOnly, false);

  client.ydoc.transact(() => {
    client.entries.set(child.path, { ...child, mtimeMs: 4 });
    client.entries.delete('b.md');
  });
  assert.equal(notifications.at(-1).meta.metadataOnly, false);
  client.entries.set(child.path, { ...child, type: 'image' });
  assert.equal(notifications.at(-1).meta.metadataOnly, false);
});

test('WorkspaceSyncClient incrementally applies workspace entry add, rename, and delete changes', () => {
  const treeSnapshots = [];
  const changeMetadata = [];
  const client = new WorkspaceSyncClient({
    onTreeChange(tree, metadata = {}) {
      treeSnapshots.push(snapshotTree(tree));
      changeMetadata.push({
        changedPaths: [...(metadata.changedPaths ?? [])],
        reset: Boolean(metadata.reset),
      });
    },
  });

  client._didInitialSync = true;
  client.entries.observe(client.handleEntriesChange);

  client.ydoc.transact(() => {
    client.entries.set('docs', {
      fileKind: null,
      name: 'docs',
      nodeType: 'directory',
      parentPath: '',
      path: 'docs',
      type: 'directory',
    });
    client.entries.set('docs/guide.md', {
      fileKind: 'file',
      name: 'guide.md',
      nodeType: 'file',
      parentPath: 'docs',
      path: 'docs/guide.md',
      type: 'file',
    });
  });

  assert.deepEqual(treeSnapshots.at(-1), [{
    children: [{
      name: 'guide.md',
      path: 'docs/guide.md',
      type: 'file',
    }],
    name: 'docs',
    path: 'docs',
    type: 'directory',
  }]);
  assert.deepEqual(changeMetadata.at(-1), {
    changedPaths: ['docs', 'docs/guide.md'],
    reset: false,
  });

  client.ydoc.transact(() => {
    client.entries.delete('docs/guide.md');
    client.entries.set('docs/readme.md', {
      fileKind: 'file',
      name: 'readme.md',
      nodeType: 'file',
      parentPath: 'docs',
      path: 'docs/readme.md',
      type: 'file',
    });
  });

  assert.deepEqual(treeSnapshots.at(-1), [{
    children: [{
      name: 'readme.md',
      path: 'docs/readme.md',
      type: 'file',
    }],
    name: 'docs',
    path: 'docs',
    type: 'directory',
  }]);
  assert.deepEqual(changeMetadata.at(-1), {
    changedPaths: ['docs/guide.md', 'docs/readme.md'],
    reset: false,
  });

  client.ydoc.transact(() => {
    client.entries.delete('docs/readme.md');
    client.entries.delete('docs');
  });

  assert.deepEqual(treeSnapshots.at(-1), []);
  assert.deepEqual(changeMetadata.at(-1), {
    changedPaths: ['docs/readme.md', 'docs'],
    reset: false,
  });
  client.entries.unobserve(client.handleEntriesChange);
  client.ydoc.destroy();
});

test('WorkspaceSyncClient nests incrementally updated files by path when parentPath is stale', () => {
  const treeSnapshots = [];
  const client = new WorkspaceSyncClient({
    onTreeChange(tree) {
      treeSnapshots.push(snapshotTree(tree));
    },
  });

  client._didInitialSync = true;
  client.entries.observe(client.handleEntriesChange);

  client.ydoc.transact(() => {
    client.entries.set('assets', {
      fileKind: null,
      name: 'assets',
      nodeType: 'directory',
      parentPath: '',
      path: 'assets',
      type: 'directory',
    });
    client.entries.set('assets/image.webp', {
      fileKind: 'image',
      name: 'image.webp',
      nodeType: 'file',
      parentPath: '',
      path: 'assets/image.webp',
      type: 'image',
    });
  });

  assert.deepEqual(treeSnapshots.at(-1), [{
    children: [{
      name: 'image.webp',
      path: 'assets/image.webp',
      type: 'image',
    }],
    name: 'assets',
    path: 'assets',
    type: 'directory',
  }]);

  client.entries.unobserve(client.handleEntriesChange);
  client.ydoc.destroy();
});

test('WorkspaceSyncClient rebuilds initial tree nesting from path when parentPath is stale', () => {
  const client = new WorkspaceSyncClient();

  const tree = client.treeModel.reset({
    assets: {
      fileKind: null,
      name: 'assets',
      nodeType: 'directory',
      parentPath: '',
      path: 'assets',
      type: 'directory',
    },
    'assets/image.webp': {
      fileKind: 'image',
      name: 'image.webp',
      nodeType: 'file',
      parentPath: 'wrong-parent',
      path: 'assets/image.webp',
      type: 'image',
    },
  });

  assert.deepEqual(snapshotTree(tree), [{
    children: [{
      name: 'image.webp',
      path: 'assets/image.webp',
      type: 'image',
    }],
    name: 'assets',
    path: 'assets',
    type: 'directory',
  }]);

  client.ydoc.destroy();
});

test('WorkspaceSyncClient preserves file modification times in tree nodes', () => {
  const client = new WorkspaceSyncClient();

  const tree = client.treeModel.reset({
    'notes.md': {
      fileKind: 'file',
      mtimeMs: 42,
      name: 'notes.md',
      nodeType: 'file',
      parentPath: '',
      path: 'notes.md',
      type: 'file',
    },
  });

  assert.deepEqual(snapshotTree(tree), [{
    mtimeMs: 42,
    name: 'notes.md',
    path: 'notes.md',
    type: 'file',
  }]);

  client.treeModel.applyMapChanges(
    new Map([['notes.md', { action: 'update' }]]),
    new Map([['notes.md', {
      fileKind: 'file',
      mtimeMs: 84,
      name: 'notes.md',
      nodeType: 'file',
      parentPath: '',
      path: 'notes.md',
      type: 'file',
    }]]),
  );
  assert.equal(client.treeModel.getTree()[0].mtimeMs, 84);

  client.ydoc.destroy();
});

test('WorkspaceSyncClient rehomes existing children in one pass before adding siblings in a batch', () => {
  const client = new WorkspaceSyncClient();
  const model = client.treeModel;
  let reads = 0;
  const tree = model.reset({
    'other.md': {
      name: 'other.md',
      get path() { reads += 1; return 'other.md'; },
      type: 'file',
    },
    'a/note.md': { name: 'note.md', path: 'a/note.md', type: 'file' },
    'b/sub/guide.md': { name: 'guide.md', path: 'b/sub/guide.md', type: 'file' },
  });
  const note = tree.find((node) => node.path === 'a/note.md');
  const guide = tree.find((node) => node.path === 'b/sub/guide.md');
  reads = 0;

  client._didInitialSync = true;
  client.entries.observe(client.handleEntriesChange);
  client.ydoc.transact(() => {
    client.entries.set('a/Note.md', { name: 'Note.md', path: 'a/Note.md', type: 'file' });
    for (const path of ['b/sub', 'b', 'a']) {
      client.entries.set(path, { name: path.split('/').at(-1), path, type: 'directory' });
    }
  });

  assert.deepEqual(tree.map((node) => node.path), ['a', 'b', 'other.md']);
  assert.deepEqual(tree[0].children.map((node) => node.path), ['a/note.md', 'a/Note.md']);
  assert.equal(tree[0].children[0], note);
  assert.equal(tree[1].children[0].children[0], guide);
  assert.ok(reads <= 1, 'unrelated paths should be read at most once per batch');
  client.entries.unobserve(client.handleEntriesChange);
  client.destroy();
});

test('WorkspaceSyncClient disconnect is idempotent', (context) => {
  const client = new WorkspaceSyncClient();
  const consoleError = context.mock.method(console, 'error');
  client.entries.observe(client.handleEntriesChange);
  client.events.observe(client.handleEventsChange);
  client.provider = { destroy() {}, disconnect() {} };

  client.disconnect();
  client.disconnect();
  client.ydoc.destroy();

  assert.equal(consoleError.mock.callCount(), 0);
});

test('WorkspaceSyncClient reads only unseen event payloads and skips history on reconnect', () => {
  const received = [];
  const client = new WorkspaceSyncClient({ onWorkspaceEvent: (event) => received.push(event) });
  let reads = 0;
  const event = (id) => ({
    id,
    get workspaceChange() {
      reads++;
      return { changedPaths: ['daily.md', 'daily.md'] };
    },
  });
  const observe = () => {
    client.provider = { disconnect() {}, destroy() {} };
    client.entries.observe(client.handleEntriesChange);
    client.events.observe(client.handleEventsChange);
  };
  try {
    observe();
    client.events.push([event('history'), { id: 1 }, {}]);
    client._didInitialSync = true;
    client.primeEventCache();
    assert.equal(reads, 0);
    assert.deepEqual(received, []);

    client.events.push([event('a'), event('a'), event('history'), event('b')]);
    assert.deepEqual(received.map(({ id }) => id), ['a', 'b']);
    assert.deepEqual(received[0].workspaceChange.changedPaths, ['daily.md']);
    assert.equal(reads, 2);

    client.disconnect();
    client.events.push([event('offline')]);
    observe();
    client._didInitialSync = true;
    client.primeEventCache();
    client.events.push([event('offline'), event('a'), { id: 1 }, event('1')]);
    assert.deepEqual(received.map(({ id }) => id), ['a', 'b', '1']);
    assert.equal(reads, 3);
  } finally {
    client.destroy();
  }
});
