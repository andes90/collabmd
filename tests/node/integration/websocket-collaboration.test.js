import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import WebSocket from 'ws';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import { WebsocketProvider } from 'y-websocket';

import {
  applySceneDiffToExcalidrawRoom,
  buildExcalidrawRoomScene,
  replaceExcalidrawRoomScene,
} from '../../../src/domain/excalidraw-room-codec.js';
import { createAppServer } from '../../../src/server/create-app-server.js';
import {
  MSG_AGENT_FLUSH,
  MSG_AGENT_FLUSH_ACK,
  MSG_AWARENESS,
  MSG_SYNC,
} from '../../../src/domain/collaboration-protocol.js';
import { startTestServer, waitForCondition } from '../helpers/test-server.js';
import {
  applySyncMessageToDoc,
  encodeAwarenessMessage,
  encodeSyncStep1Message,
  encodeSyncUpdateMessage,
  getMessageType,
  syncClientDocWithRoom,
  waitForClose,
  waitForMessage,
  waitForOpen,
  waitForProviderSync,
  waitForUnexpectedResponse,
} from '../helpers/collaboration-protocol.js';

async function fileExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function loginForCookie(app, password) {
  const response = await fetch(`${app.baseUrl}/api/auth/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ password }),
  });

  assert.equal(response.status, 200);
  const cookieHeader = response.headers.get('set-cookie') || '';
  return cookieHeader.split(';')[0];
}

async function waitForRoomRelease(app, filePath) {
  await waitForCondition(() => app.server.roomRegistry.get(filePath) === undefined);
}

function encodeRoomFlushRequest(requestId) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_AGENT_FLUSH);
  encoding.writeVarString(encoder, requestId);
  return Buffer.from(encoding.toUint8Array(encoder));
}

test('WebSocket collaboration does not rewrite CRLF markdown on open-only sessions', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const filePath = 'test.md';
  const absolutePath = join(app.vaultDir, filePath);
  await writeFile(absolutePath, '# Test\r\n\r\nHello from CRLF.\r\n', 'utf-8');
  const beforeStat = await stat(absolutePath);

  const serverUrl = `ws://127.0.0.1:${app.port}${app.server.config.wsBasePath}`;
  const sharedDoc = new Y.Doc();
  const provider = new WebsocketProvider(serverUrl, filePath, sharedDoc, {
    WebSocketPolyfill: WebSocket,
    disableBc: true,
  });
  t.after(() => {
    provider.destroy();
    sharedDoc.destroy();
  });

  await waitForProviderSync(provider);
  assert.equal(sharedDoc.getText('codemirror').toString(), '# Test\n\nHello from CRLF.\n');

  provider.destroy();
  await waitForRoomRelease(app, filePath);

  const afterStat = await stat(absolutePath);
  assert.equal(await readFile(absolutePath, 'utf-8'), '# Test\r\n\r\nHello from CRLF.\r\n');
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
});

for (const filePath of ['test.md', 'drawing.excalidraw']) {
  test(`WebSocket restart reconciles offline changes to ${filePath} before a returning client edits`, async (t) => {
    const app = await startTestServer();
    const doc = new Y.Doc();
    let server = app.server;
    let provider;
    t.after(async () => {
      provider?.destroy();
      doc.destroy();
      await server.close();
      await app.close();
    });
    const isExcalidraw = filePath.endsWith('.excalidraw');
    const absolutePath = join(app.vaultDir, filePath);
    if (isExcalidraw) {
      await writeFile(absolutePath, JSON.stringify({
        elements: [{ id: 'shape', type: 'rectangle', x: 10, version: 10, versionNonce: 10 }],
      }));
    }
    const connect = (port) => new WebsocketProvider(
      `ws://127.0.0.1:${port}${server.config.wsBasePath}`,
      filePath,
      doc,
      { WebSocketPolyfill: WebSocket, disableBc: true },
    );
    provider = connect(app.port);
    await waitForProviderSync(provider);
    provider.destroy();
    await waitForRoomRelease(app, filePath);
    assert.ok(await server.vaultFileStore.readCollaborationSnapshot(filePath));
    await server.close();

    const externalContent = isExcalidraw
      ? JSON.stringify({ elements: [{ id: 'shape', type: 'rectangle', x: 20, version: 1, versionNonce: 1 }] }, null, 2)
      : '# Offline change\r\n\r\nPreserve this edit.\r\n';
    await writeFile(absolutePath, externalContent);
    const beforeStat = await stat(absolutePath);
    for (let restart = 0; restart < 2; restart += 1) {
      server = createAppServer({ ...app.server.config, port: 0, fileWatcherEnabled: true });
      const { port } = await server.listen();
      provider = connect(port);
      await waitForProviderSync(provider);
      if (isExcalidraw) assert.equal(buildExcalidrawRoomScene(doc).elements[0].x, 20);
      else assert.equal(doc.getText('codemirror').toString(), externalContent.replaceAll('\r\n', '\n'));
      assert.equal(await readFile(absolutePath, 'utf8'), externalContent);
      assert.equal((await stat(absolutePath)).mtimeMs, beforeStat.mtimeMs);
      if (restart === 0) {
        // Discard live rooms without a final save, as after a process interruption.
        await server.roomRegistry.reset();
        provider.destroy();
        await server.close();
      }
    }

    if (isExcalidraw) {
      const scene = buildExcalidrawRoomScene(doc);
      doc.transact(() => {
        applySceneDiffToExcalidrawRoom(doc, {
          ...scene,
          elements: [{ ...scene.elements[0], x: 30, version: 2 }],
        });
      });
    } else {
      doc.getText('codemirror').insert(doc.getText('codemirror').length, 'Client edit\n');
    }
    await waitForCondition(async () => {
      const content = await readFile(absolutePath, 'utf8');
      return isExcalidraw
        ? JSON.parse(content).elements[0].x === 30
        : content === '# Offline change\n\nPreserve this edit.\nClient edit\n';
    });
  });
}

test('WebSocket collaboration retries initial snapshot failures before syncing durable state', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const filePath = 'test.md';
  const absolutePath = join(app.vaultDir, filePath);
  const content = '# Initial snapshot\r\n';
  await writeFile(absolutePath, content, 'utf8');
  const beforeStat = await stat(absolutePath);
  const store = app.server.vaultFileStore;
  const writeSnapshot = store.writeCollaborationSnapshot.bind(store);
  let attempts = 0;
  store.writeCollaborationSnapshot = async (...args) => {
    attempts += 1;
    if (attempts < 3) return { ok: false, error: 'Temporary snapshot failure' };
    return writeSnapshot(...args);
  };

  const doc = new Y.Doc();
  const restored = new Y.Doc();
  const provider = new WebsocketProvider(
    `ws://127.0.0.1:${app.port}${app.server.config.wsBasePath}`,
    filePath,
    doc,
    { WebSocketPolyfill: WebSocket, disableBc: true },
  );
  t.after(() => { provider.destroy(); doc.destroy(); restored.destroy(); });
  await waitForProviderSync(provider);
  assert.equal(attempts, 3);
  const snapshot = await store.readCollaborationSnapshot(filePath);
  assert.ok(snapshot);
  Y.applyUpdate(restored, snapshot);
  assert.equal(doc.getText('codemirror').toString(), '# Initial snapshot\n');
  assert.equal(restored.getText('codemirror').toString(), doc.getText('codemirror').toString());
  assert.deepEqual(Y.encodeStateVector(restored), Y.encodeStateVector(doc));
  assert.equal(await readFile(absolutePath, 'utf8'), content);
  assert.equal((await stat(absolutePath)).mtimeMs, beforeStat.mtimeMs);
});

test('WebSocket collaboration broadcasts awareness and persists vault file', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  // Connect two clients to the seeded test.md file
  const filePath = 'test.md';
  const ws1 = new WebSocket(app.wsUrl(filePath));
  const ws2 = new WebSocket(app.wsUrl(filePath));
  t.after(async () => {
    ws1.close();
    ws2.close();
    await Promise.allSettled([waitForClose(ws1), waitForClose(ws2)]);
  });

  await Promise.all([waitForOpen(ws1), waitForOpen(ws2)]);
  await Promise.all([
    waitForMessage(ws1, (data) => getMessageType(data) === MSG_SYNC),
    waitForMessage(ws2, (data) => getMessageType(data) === MSG_SYNC),
  ]);

  // Client 1 sends awareness state
  const awarenessDoc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(awarenessDoc);
  t.after(() => {
    awareness.destroy();
    awarenessDoc.destroy();
  });
  awareness.setLocalStateField('user', {
    color: '#0ea5e9',
    colorLight: '#0ea5e933',
    name: 'Integration User',
  });
  ws1.send(encodeAwarenessMessage(
    awarenessProtocol.encodeAwarenessUpdate(awareness, [awareness.clientID]),
  ));

  // Client 2 should receive the awareness broadcast
  const awarenessMessage = await waitForMessage(ws2, (data) => getMessageType(data) === MSG_AWARENESS);
  const awarenessDecoder = decoding.createDecoder(awarenessMessage);
  decoding.readVarUint(awarenessDecoder);
  const remoteAwarenessDoc = new Y.Doc();
  const remoteAwareness = new awarenessProtocol.Awareness(remoteAwarenessDoc);
  t.after(() => {
    remoteAwareness.destroy();
    remoteAwarenessDoc.destroy();
  });
  awarenessProtocol.applyAwarenessUpdate(
    remoteAwareness,
    decoding.readVarUint8Array(awarenessDecoder),
    'test',
  );
  assert.equal(remoteAwareness.getStates().get(awareness.clientID)?.user?.name, 'Integration User');

  // Client 1 sends a document update
  const clientDoc = new Y.Doc();
  clientDoc.getText('codemirror').insert(0, '# Persisted from test');
  ws1.send(encodeSyncUpdateMessage(Y.encodeStateAsUpdate(clientDoc)));

  // Client 2 should receive the sync update
  await waitForMessage(ws2, (data) => getMessageType(data) === MSG_SYNC);

  // Close both clients
  ws1.close();
  ws2.close();
  await Promise.all([waitForClose(ws1), waitForClose(ws2)]);

  // Wait for the room to drain
  await waitForRoomRelease(app, filePath);

  // The vault file store persists plain text to disk — verify it
  const diskContent = await waitForCondition(async () => {
    const content = await readFile(join(app.vaultDir, filePath), 'utf-8');
    return content.includes('Persisted from test') ? content : null;
  });

  assert.ok(diskContent.includes('# Persisted from test'));
});

test('WebSocket collaboration acknowledges after applying ordered room writes', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const filePath = 'test.md';
  const ws = new WebSocket(app.wsUrl(filePath));
  t.after(async () => {
    ws.close();
    await Promise.allSettled([waitForClose(ws)]);
  });

  await waitForOpen(ws);
  await waitForMessage(ws, (data) => getMessageType(data) === MSG_SYNC);

  const updateDoc = new Y.Doc();
  t.after(() => updateDoc.destroy());
  updateDoc.getText('codemirror').insert(0, '# Ordered room update');
  const requestId = 'ordered-flush-test';
  const ackPromise = waitForMessage(
    ws,
    (data) => getMessageType(data) === MSG_AGENT_FLUSH_ACK,
    1000,
  );

  ws.send(encodeSyncUpdateMessage(Y.encodeStateAsUpdate(updateDoc)));
  ws.send(encodeRoomFlushRequest(requestId));

  const ack = await ackPromise;
  const ackDecoder = decoding.createDecoder(ack);
  assert.equal(decoding.readVarUint(ackDecoder), MSG_AGENT_FLUSH_ACK);
  assert.equal(decoding.readVarString(ackDecoder), requestId);
  assert.match(app.server.roomRegistry.get(filePath)?.getPersistedContent() || '', /Ordered room update/);
});

test('WebSocket collaboration rejects unauthorized clients when password auth is enabled', async (t) => {
  const app = await startTestServer({
    auth: {
      password: 'ws-secret-password',
      strategy: 'password',
    },
  });
  t.after(() => app.close());

  const unauthorizedSocket = new WebSocket(app.wsUrl('test.md'));
  const unauthorizedResponse = await waitForUnexpectedResponse(unauthorizedSocket);
  assert.equal(unauthorizedResponse.statusCode, 401);
  unauthorizedSocket.terminate();

  const cookieHeader = await loginForCookie(app, 'ws-secret-password');
  const authorizedSocket = new WebSocket(app.wsUrl('test.md'), {
    headers: {
      Cookie: cookieHeader,
    },
  });
  t.after(async () => {
    authorizedSocket.close();
    await Promise.allSettled([waitForClose(authorizedSocket)]);
  });

  await waitForOpen(authorizedSocket);
  const firstMessage = await waitForMessage(authorizedSocket, () => true);
  assert.equal(getMessageType(firstMessage), MSG_SYNC);
});

test('WebSocket server rejects oversized payloads', async (t) => {
  const app = await startTestServer({
    wsMaxPayloadBytes: 128,
  });
  t.after(() => app.close());

  const ws = new WebSocket(app.wsUrl('test.md'));
  t.after(async () => {
    ws.close();
    await Promise.allSettled([waitForClose(ws)]);
  });

  await waitForOpen(ws);
  await waitForMessage(ws, (data) => getMessageType(data) === MSG_SYNC);

  ws.send(Buffer.alloc(1024, 1));

  const closeEvent = await waitForClose(ws);
  assert.equal(closeEvent.code, 1009);
});

test('WebSocket collaboration preserves Yjs history across short reconnect gaps', async (t) => {
  const app = await startTestServer({
    wsRoomIdleGraceMs: 1_000,
  });
  t.after(() => app.close());

  const serverUrl = `ws://127.0.0.1:${app.port}${app.server.config.wsBasePath}`;
  const filePath = 'test.md';
  const sharedDoc = new Y.Doc();

  const providerA = new WebsocketProvider(serverUrl, filePath, sharedDoc, {
    WebSocketPolyfill: WebSocket,
    disableBc: true,
  });
  t.after(() => providerA.destroy());

  await waitForProviderSync(providerA);
  assert.equal(sharedDoc.getText('codemirror').toString(), '# Test\n\nHello from test vault.\n');

  providerA.destroy();
  await waitForCondition(() => app.server.roomRegistry.get(filePath), { timeoutMs: 2_000 });
  const warmRoom = app.server.roomRegistry.get(filePath);
  assert.equal(warmRoom?.debugMetrics?.hydrateCount, 1);

  const providerB = new WebsocketProvider(serverUrl, filePath, sharedDoc, {
    WebSocketPolyfill: WebSocket,
    disableBc: true,
  });
  t.after(() => providerB.destroy());

  await waitForProviderSync(providerB);
  sharedDoc.transact(() => {
    const ytext = sharedDoc.getText('codemirror');
    ytext.insert(ytext.length, '\nReconnect-safe edit.\n');
  }, 'test-reconnect-edit');

  const diskContent = await waitForCondition(async () => {
    const content = await readFile(join(app.vaultDir, filePath), 'utf-8');
    return content.includes('Reconnect-safe edit.') ? content : null;
  }, { timeoutMs: 5_000 });

  providerB.destroy();
  sharedDoc.destroy();

  assert.equal(app.server.roomRegistry.get(filePath)?.debugMetrics?.hydrateCount, 1);
  assert.equal(diskContent, '# Test\n\nHello from test vault.\n\nReconnect-safe edit.\n');
});

for (const waitForServerSync of [false, true]) {
  test(`WebSocket sends one sync response when the client requests sync ${waitForServerSync ? 'after the server request' : 'on open'}`, async (t) => {
    const app = await startTestServer();
    t.after(() => app.close());

    const clientDoc = new Y.Doc();
    t.after(() => clientDoc.destroy());
    const receivedSyncTypes = [];
    const ws = new WebSocket(app.wsUrl('test.md'));
    ws.on('message', (data) => {
      if (getMessageType(data) === MSG_SYNC) {
        const decoder = decoding.createDecoder(data);
        decoding.readVarUint(decoder);
        receivedSyncTypes.push(decoding.readVarUint(decoder));
        const reply = applySyncMessageToDoc(data, clientDoc, ws);
        if (reply) ws.send(reply);
      }
    });
    t.after(async () => {
      ws.close();
      await waitForClose(ws);
    });

    await waitForOpen(ws);
    if (waitForServerSync) {
      await waitForCondition(() => receivedSyncTypes.includes(syncProtocol.messageYjsSyncStep1));
      assert.deepEqual(receivedSyncTypes, [syncProtocol.messageYjsSyncStep1]);
    }
    const ackPromise = waitForMessage(ws, (data) => getMessageType(data) === MSG_AGENT_FLUSH_ACK);
    ws.send(encodeSyncStep1Message(clientDoc));
    ws.send(encodeRoomFlushRequest('initial-sync'));
    await ackPromise;
    await waitForCondition(() => receivedSyncTypes.includes(syncProtocol.messageYjsSyncStep1));

    assert.deepEqual(receivedSyncTypes.sort(), [syncProtocol.messageYjsSyncStep1, syncProtocol.messageYjsSyncStep2]);
    assert.equal(app.server.roomRegistry.get('test.md').debugMetrics.initialSyncCount, 1);
    assert.equal(clientDoc.getText('codemirror').toString(), '# Test\n\nHello from test vault.\n');
  });
}

test('WebSocket waits for the secondary vault before upgrading and accepts the first client frame', async (t) => {
  const app = await startTestServer({ vaults: [{ id: 'primary' }, { id: 'secondary' }] });
  t.after(() => app.close());
  const registry = app.server.vaultRegistry;
  const getContext = registry.getOrCreateContextAsync.bind(registry);
  const entered = Promise.withResolvers();
  const ready = Promise.withResolvers();
  registry.getOrCreateContextAsync = async (vaultId) => {
    assert.equal(vaultId, 'secondary');
    entered.resolve();
    await ready.promise;
    return getContext(vaultId);
  };

  const ws = new WebSocket(`ws://127.0.0.1:${app.port}${app.server.config.wsBasePath}/v/secondary/test.md`);
  const open = waitForOpen(ws);
  t.after(() => ws.terminate());
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const synced = waitForMessage(ws, (data) => {
    const decoder = decoding.createDecoder(data);
    return decoding.readVarUint(decoder) === MSG_SYNC
      && decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep2;
  });
  ws.once('open', () => ws.send(encodeSyncStep1Message(doc)));

  await entered.promise;
  assert.equal(ws.readyState, WebSocket.CONNECTING);
  ready.resolve();
  await open;
  applySyncMessageToDoc(await synced, doc);
  assert.equal(doc.getText('codemirror').toString(), '# secondary\n');
});

test('Renaming an active room keeps persistence on the new path', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const ws = new WebSocket(app.wsUrl('test.md'));
  t.after(async () => {
    ws.close();
    await Promise.allSettled([waitForClose(ws)]);
  });

  await waitForOpen(ws);
  await waitForMessage(ws, (data) => getMessageType(data) === MSG_SYNC);

  const renameResponse = await fetch(`${app.baseUrl}/api/file`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPath: 'test.md', newPath: 'renamed.md' }),
  });
  const renameData = await renameResponse.json();
  assert.equal(renameResponse.status, 200);
  assert.equal(renameData.ok, true);

  ws.close();
  await waitForClose(ws);
  await waitForRoomRelease(app, 'renamed.md');

  await waitForCondition(async () => {
    const exists = await fileExists(join(app.vaultDir, 'renamed.md'));
    return exists ? true : null;
  });

  assert.equal(await fileExists(join(app.vaultDir, 'test.md')), false);
  assert.equal(await fileExists(join(app.vaultDir, 'renamed.md')), true);
});

test('Deleting an active room does not recreate file on disconnect', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const ws = new WebSocket(app.wsUrl('test.md'));
  t.after(async () => {
    ws.close();
    await Promise.allSettled([waitForClose(ws)]);
  });

  await waitForOpen(ws);
  await waitForMessage(ws, (data) => getMessageType(data) === MSG_SYNC);

  const deleteResponse = await fetch(`${app.baseUrl}/api/file?path=${encodeURIComponent('test.md')}`, {
    method: 'DELETE',
  });
  const deleteData = await deleteResponse.json();
  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteData.ok, true);

  ws.close();
  await waitForClose(ws);
  await waitForRoomRelease(app, 'test.md');

  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(await fileExists(join(app.vaultDir, 'test.md')), false);
});

test('an offline Excalidraw client cannot recreate a deleted drawing on reconnect', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const path = 'offline.excalidraw';
  const absolute = join(app.vaultDir, path);
  await writeFile(absolute, JSON.stringify({ elements: [{ id: 'shape', type: 'rectangle' }] }));
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://127.0.0.1:${app.port}/ws`, path, doc, {
    WebSocketPolyfill: WebSocket, disableBc: true,
  });
  t.after(() => { provider.destroy(); doc.destroy(); });
  await waitForProviderSync(provider);
  assert.equal(buildExcalidrawRoomScene(doc).elements[0].id, 'shape');
  provider.disconnect();
  await waitForRoomRelease(app, path);
  assert.equal((await fetch(`${app.baseUrl}/api/file?path=${path}`, { method: 'DELETE' })).status, 200);

  provider.connect();
  await waitForCondition(() => provider.synced || !provider.shouldConnect);
  provider.disconnect();
  await waitForRoomRelease(app, path);
  assert.equal(await fileExists(absolute), false);
  assert.equal(await app.server.vaultFileStore.readCollaborationSnapshot(path), null);
});

test('Recreating a deleted file does not reuse the stale deleted room state', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const filePath = 'test.md';
  const ws1 = new WebSocket(app.wsUrl(filePath));
  let ws2 = null;
  t.after(async () => {
    ws1.close();
    ws2?.close();
    await Promise.allSettled([waitForClose(ws1), ws2 ? waitForClose(ws2) : Promise.resolve()]);
  });

  await waitForOpen(ws1);
  const originalDoc = new Y.Doc();
  await syncClientDocWithRoom(ws1, originalDoc);
  assert.match(originalDoc.getText('codemirror').toString(), /Hello from test vault/);

  const deleteResponse = await fetch(`${app.baseUrl}/api/file?path=${encodeURIComponent(filePath)}`, {
    method: 'DELETE',
  });
  assert.equal(deleteResponse.status, 200);

  const recreateResponse = await fetch(`${app.baseUrl}/api/file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: '# Recreated\n\nFresh file.\n',
      path: filePath,
    }),
  });
  assert.equal(recreateResponse.status, 201);

  ws2 = new WebSocket(app.wsUrl(filePath));
  await waitForOpen(ws2);
  const recreatedDoc = new Y.Doc();
  await syncClientDocWithRoom(ws2, recreatedDoc);

  assert.equal(recreatedDoc.getText('codemirror').toString(), '# Recreated\n\nFresh file.\n');
});

test('WebSocket collaboration persists excalidraw room content to .excalidraw files', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const scenePath = 'diagram.excalidraw';
  const createResponse = await fetch(`${app.baseUrl}/api/file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: JSON.stringify({
        appState: { gridSize: null, viewBackgroundColor: '#ffffff' },
        elements: [],
        files: {},
        source: 'collabmd',
        type: 'excalidraw',
        version: 2,
      }),
      path: scenePath,
    }),
  });
  assert.ok(createResponse.status === 201 || createResponse.status === 409);

  const ws = new WebSocket(app.wsUrl(scenePath));
  t.after(async () => {
    ws.close();
    await Promise.allSettled([waitForClose(ws)]);
  });

  await waitForOpen(ws);
  const syncedSceneJson = JSON.stringify({
    appState: { gridSize: null, viewBackgroundColor: '#ffffff' },
    elements: [{ id: 'shape-1', type: 'rectangle' }],
    files: {},
    source: 'collabmd',
    type: 'excalidraw',
    version: 2,
  });

  const clientDoc = new Y.Doc();
  t.after(() => clientDoc.destroy());
  await syncClientDocWithRoom(ws, clientDoc);

  clientDoc.transact(() => {
    replaceExcalidrawRoomScene(clientDoc, JSON.parse(syncedSceneJson));
  }, 'test-replace-scene');
  ws.send(encodeSyncUpdateMessage(Y.encodeStateAsUpdate(clientDoc)));

  ws.close();
  await waitForClose(ws);
  await waitForRoomRelease(app, scenePath);

  const diskContent = await waitForCondition(async () => {
    const content = await readFile(join(app.vaultDir, scenePath), 'utf-8');
    return content.includes('"shape-1"') ? content : null;
  });

  assert.ok(diskContent.includes('"shape-1"'));
});

test('WebSocket room rehydration does not duplicate markdown content on reconnect with the same Yjs doc', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());

  const filePath = 'test.md';
  const diskPath = join(app.vaultDir, filePath);
  const originalContent = await readFile(diskPath, 'utf-8');
  const clientDoc = new Y.Doc();

  const ws1 = new WebSocket(app.wsUrl(filePath));
  await waitForOpen(ws1);
  await syncClientDocWithRoom(ws1, clientDoc);
  ws1.close();
  await waitForClose(ws1);
  await waitForRoomRelease(app, filePath);

  const ws2 = new WebSocket(app.wsUrl(filePath));
  await waitForOpen(ws2);
  await syncClientDocWithRoom(ws2, clientDoc);
  ws2.close();
  await waitForClose(ws2);
  await waitForRoomRelease(app, filePath);

  const diskContent = await waitForCondition(async () => {
    const content = await readFile(diskPath, 'utf-8');
    return content.length === originalContent.length ? content : null;
  });

  assert.equal(diskContent, originalContent);
});
