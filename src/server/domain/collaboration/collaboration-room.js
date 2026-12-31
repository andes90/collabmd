import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import {
  MSG_AGENT_FLUSH,
  MSG_AGENT_FLUSH_ACK,
  MSG_AWARENESS,
  MSG_SYNC,
} from '../../../domain/collaboration-protocol.js';
import { getTextConflictBaseline, hasUnresolvedTextConflict, reconcileRoomText } from './text-reconciliation.js';
import { logPerfEvent } from '../../config/perf-logging.js';
import { migrateCommentReactions, populateCommentThreads, serializeCommentThreads } from '../../../domain/comment-threads.js';
import { getVaultFileKind, isCanvasFilePath, isMarkdownFilePath } from '../../../domain/file-kind.js';
import {
  buildCanvasRoomDocument,
  CANVAS_EDGES_KEY,
  CANVAS_EDGE_ORDER_KEY,
  CANVAS_META_KEY,
  CANVAS_NODES_KEY,
  CANVAS_NODE_ORDER_KEY,
  isCanvasRoomDocStructured,
  mergeCanvasDocuments,
  parseCanvasJson,
  replaceCanvasRoomDocument,
  serializeCanvasDocument,
  serializeCanvasRoomDocument,
} from '../../../domain/canvas-room-codec.js';
import {
  applySceneDiffToExcalidrawRoom,
  EXCALIDRAW_APP_STATE_KEY,
  EXCALIDRAW_ELEMENTS_KEY,
  EXCALIDRAW_FILES_KEY,
  EXCALIDRAW_META_KEY,
  isExcalidrawRoomDocStructured,
  migrateLegacyExcalidrawRoomData,
  normalizeExcalidrawRoomScene,
  readLegacyExcalidrawRoomScene,
  replaceExcalidrawRoomScene,
  serializeExcalidrawRoomScene,
  tryParseExcalidrawSceneJson,
} from '../../../domain/excalidraw-room-codec.js';
import { isDrawioLeaseRoom } from '../../../domain/drawio-room.js';
import { normalizeEditableText } from '../../../domain/editable-text.js';
import { normalizeWorkspaceEvent } from '../../../domain/workspace-change.js';
import { WORKSPACE_EVENT_MAX_MESSAGES, WORKSPACE_ROOM_NAME } from '../../../domain/workspace-room.js';

// Coalesce scroll-driven awareness bursts (cursor/viewport) into one broadcast.
// Awareness updates are last-write-wins, so flushing the latest state is safe.
const AWARENESS_BROADCAST_DEBOUNCE_MS = 30;

function closeSlowClient(ws, clientState, { maxBufferedAmountBytes, name }) {
  if (!clientState || clientState.backpressureCloseIssued) {
    return false;
  }

  clientState.backpressureCloseIssued = true;
  console.warn(
    `[room:${name}] Closing slow client after bufferedAmount=${ws.bufferedAmount} bytes exceeded ${maxBufferedAmountBytes} bytes`,
  );

  try {
    ws.close(1013, 'Client too slow');
  } catch {
    try {
      ws.terminate?.();
    } catch {
      // Ignore termination errors while shedding load.
    }
  }

  return false;
}

function isExpectedSocketSendError(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.message || '');

  return code === 'EPIPE'
    || code === 'ECONNRESET'
    || /EPIPE|ECONNRESET|WebSocket is not open|readyState/i.test(message);
}

function cleanupDisconnectedClient(room, ws, clientState) {
  if (clientState?.transportCloseIssued) {
    return false;
  }

  if (clientState) {
    clientState.transportCloseIssued = true;
  }

  room?.removeClient?.(ws);

  try {
    ws.terminate?.();
  } catch {
    // Ignore termination errors while cleaning up disconnected clients.
  }

  return false;
}

function sendMessage(ws, payload, { maxBufferedAmountBytes, name }) {
  const clientState = this?.getClientState?.(ws) ?? null;
  if (ws.readyState !== ws.OPEN) {
    return cleanupDisconnectedClient(this, ws, clientState);
  }

  const bufferedAmountBeforeSend = ws.bufferedAmount;

  if (bufferedAmountBeforeSend > maxBufferedAmountBytes) {
    return closeSlowClient(ws, clientState, { maxBufferedAmountBytes, name });
  }

  ws.send(payload, (error) => {
    if (error) {
      if (isExpectedSocketSendError(error)) {
        cleanupDisconnectedClient(this, ws, clientState);
        return;
      }

      console.error(`[room:${name}] Failed to send websocket frame:`, error.message);
    }
  });

  if (bufferedAmountBeforeSend > 0 && ws.bufferedAmount > maxBufferedAmountBytes) {
    return closeSlowClient(ws, clientState, { maxBufferedAmountBytes, name });
  }

  return true;
}

function readAwarenessEntries(update) {
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  const entries = [];

  for (let index = 0; index < count; index += 1) {
    const clientId = decoding.readVarUint(decoder);
    decoding.readVarUint(decoder);
    const state = JSON.parse(decoding.readVarString(decoder));

    entries.push({ clientId, state });
  }

  return entries;
}

function isExcalidrawRoom(name) {
  return getVaultFileKind(name) === 'excalidraw';
}

function missingVaultFile() {
  return Object.assign(new Error('Vault file is unavailable'), { statusCode: 404 });
}

function isWorkspaceRoom(name) {
  return name === WORKSPACE_ROOM_NAME;
}


function isContentCleanOrigin(origin) {
  return origin === 'hydrate'
    || origin === 'workspace-reconcile'
    || origin === 'excalidraw-history-reset';
}

function assertWriteSucceeded(result, operation, filePath) {
  if (!result || result.ok !== false) {
    return;
  }

  throw new Error(`Failed to ${operation} for "${filePath}": ${result.error || 'Unknown error'}`);
}

export class CollaborationRoom {
  constructor({
    getHydrateDelayMs = null,
    name,
    idleGraceMs = 0,
    maxInitialSyncBytes = 16_777_216,
    maxBufferedAmountBytes,
    perfLoggingEnabled = false,
    vaultFileStore = null,
    backlinkIndex = null,
    onEmpty,
  }) {
    this.name = name;
    this.idleGraceMs = idleGraceMs;
    this.maxInitialSyncBytes = maxInitialSyncBytes;
    this.maxBufferedAmountBytes = maxBufferedAmountBytes;
    this.perfLoggingEnabled = perfLoggingEnabled;
    this.vaultFileStore = vaultFileStore;
    this.backlinkIndex = backlinkIndex;
    this.getHydrateDelayMs = getHydrateDelayMs;
    this.onEmpty = onEmpty;
    this.doc = new Y.Doc({ gc: true });
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.clients = new Set();
    this.clientStates = new WeakMap();
    this.hydrated = false;
    this.hydratePromise = null;
    this.deleted = false;
    this.destroyed = false;
    this.cachedInitialSyncMessage = null;
    this.activePersistPromise = null;
    this.persistencePauseCount = 0;
    this.persistedContentBaseline = null;
    this.contentDirty = false;
    this.debugMetrics = {
      hydrateCount: 0,
      initialSyncCount: 0,
      lastHydrate: null,
      lastInitialSyncAt: 0,
    };
    this.persistTimer = null;
    this.destroyTimer = null;
    this.awarenessBroadcastTimer = null;
    this.pendingAwarenessClientIds = new Set();
    this.finalizePromise = null;
    this.shutdownGeneration = 0;

    this.awareness.setLocalState(null);
    this.registerDocListeners();
    this.registerContentDirtyListeners();
  }

  hasPersistence() {
    return Boolean(this.vaultFileStore);
  }

  async persistState({
    commentThreads = [],
    content = '',
    expectedContent,
    expectedText,
    includeContent = true,
    snapshot = null,
  } = {}) {
    if (!this.vaultFileStore) {
      return;
    }

    const result = await this.vaultFileStore.persistCollaborationState(this.name, {
      commentThreads,
      content,
      ...(expectedContent !== undefined && { expectedContent }),
      ...(expectedText !== undefined && { expectedText }),
      includeContent,
      snapshot,
    });
    if (result?.diskChanged) return result;
    assertWriteSucceeded(result, 'persist collaboration state', this.name);

    if (includeContent && this.backlinkIndex && isMarkdownFilePath(this.name)) {
      this.backlinkIndex.updateFile(this.name, content);
    }
  }

  async writeSnapshot(snapshot) {
    if (!snapshot || !this.vaultFileStore?.writeCollaborationSnapshot) {
      return;
    }

    const result = await this.vaultFileStore.writeCollaborationSnapshot(this.name, snapshot);
    assertWriteSucceeded(result, 'write collaboration snapshot', this.name);
  }

  async hydrate() {
    if (this.hydrated) {
      return;
    }

    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        const startedAt = Date.now();
        let hydrateSource = 'empty';
        let snapshotExists = false;
        let snapshotValid = false;
        let commentThreadCount = 0;
        let snapshotReadDurationMs = 0;
        let contentFallbackDurationMs = 0;
        const hydrateDelayMs = Math.max(0, Number(this.getHydrateDelayMs?.() || 0));

        try {
          if (hydrateDelayMs > 0) {
            await delay(hydrateDelayMs);
          }

          if (this.hasPersistence()) {
            const snapshotReadStartedAt = Date.now();
            const snapshot = await (this.vaultFileStore?.readCollaborationSnapshot?.(this.name) ?? null);
            snapshotReadDurationMs = Date.now() - snapshotReadStartedAt;
            if (snapshot) {
              snapshotExists = true;
              // Disk is authoritative. Keep read failures outside snapshot validation
              // so a retry cannot reuse stale state or a partially hydrated document.
              const content = await (this.vaultFileStore?.readEditableVaultContent(this.name) ?? null);
              if (content === null) {
                throw missingVaultFile();
              }
              const externalScene = isExcalidrawRoom(this.name)
                ? tryParseExcalidrawSceneJson(content)
                : null;
              if (isExcalidrawRoom(this.name)) this.excalidrawDiskContent = content;
              const validationDoc = new Y.Doc({ gc: true });
              let validatedSnapshot = null;
              let invalidExcalidrawDiskContent = isExcalidrawRoom(this.name) && !externalScene;
              try {
                Y.applyUpdate(validationDoc, snapshot, 'hydrate');
                if (isCanvasFilePath(this.name)) {
                  const stored = serializeCanvasRoomDocument(validationDoc);
                  const meta = validationDoc.getMap(CANVAS_META_KEY);
                  if (meta.has('externalConflict')) {
                    let invalid = false;
                    try { parseCanvasJson(content); } catch { invalid = true; }
                    meta.set('externalConflict', { content, invalid });
                  } else {
                    const external = parseCanvasJson(content);
                    if (stored !== serializeCanvasDocument(external)) {
                      replaceCanvasRoomDocument(validationDoc, external);
                    }
                  }
                } else if (isExcalidrawRoom(this.name)) {
                  if (!this.ensureStructuredExcalidrawState(validationDoc)) {
                    throw new Error('snapshot did not contain a valid structured Excalidraw scene');
                  }
                  const storedScene = tryParseExcalidrawSceneJson(serializeExcalidrawRoomScene(validationDoc));
                  const meta = validationDoc.getMap(EXCALIDRAW_META_KEY);
                  if (meta.has('externalConflict')) {
                    invalidExcalidrawDiskContent = false;
                    meta.set('externalConflict', { content, invalid: !externalScene });
                  } else {
                    if (externalScene && !isDeepStrictEqual(storedScene, normalizeExcalidrawRoomScene(externalScene, { includeDeleted: false }))) {
                      replaceExcalidrawRoomScene(validationDoc, externalScene);
                    }
                  }
                } else {
                  reconcileRoomText(validationDoc, normalizeEditableText(content), getTextConflictBaseline(validationDoc), 'hydrate');
                }

                validationDoc.transact(() => migrateCommentReactions(validationDoc.getArray('comments')), 'hydrate');
                validatedSnapshot = Y.encodeStateAsUpdate(validationDoc);
              } catch (error) {
                console.warn(
                  `[room:${this.name}] Ignoring invalid collaboration snapshot until durable content is rehydrated: ${error.message}`,
                );
              } finally {
                validationDoc.destroy();
              }
              if (invalidExcalidrawDiskContent) throw new Error('Invalid Excalidraw file content');
              if (validatedSnapshot) {
                // Persist new Yjs operation IDs before clients can retain them across restarts.
                if (!isDeepStrictEqual(snapshot, validatedSnapshot)) {
                  await this.writeSnapshot(validatedSnapshot);
                }
                Y.applyUpdate(this.doc, validatedSnapshot, 'hydrate');
                snapshotValid = true;
                hydrateSource = 'snapshot';
                this.hydrated = true;
                return;
              }
            }

            const fallbackStartedAt = Date.now();
            const [content, commentThreads] = await Promise.all([
              this.vaultFileStore?.readEditableVaultContent(this.name) ?? null,
              this.vaultFileStore?.readCommentThreads?.(this.name) ?? [],
            ]);
            if (isExcalidrawRoom(this.name)) {
              // An offline editor can still send its entire scene after deletion.
              // Only the file API may create a drawing.
              if (content === null) throw missingVaultFile();
              this.excalidrawDiskContent = content;
            }
            contentFallbackDurationMs = Date.now() - fallbackStartedAt;
            commentThreadCount = commentThreads.length;
            if (content !== null || commentThreads.length > 0) {
              hydrateSource = 'content';
              const contentDoc = new Y.Doc({ gc: true });
              try {
                const ytext = contentDoc.getText('codemirror');
                const comments = contentDoc.getArray('comments');
                contentDoc.transact(() => {
                  if (isCanvasFilePath(this.name)) {
                    try {
                      replaceCanvasRoomDocument(contentDoc, parseCanvasJson(content));
                    } catch {
                      contentDoc.getMap(CANVAS_META_KEY).set('invalidContent', true);
                    }
                  } else if (isExcalidrawRoom(this.name)) {
                    const parsedScene = tryParseExcalidrawSceneJson(content);
                    if (parsedScene) {
                      migrateLegacyExcalidrawRoomData(contentDoc, parsedScene);
                    } else if (content !== null) {
                      ytext.insert(0, content);
                    }
                  } else if (content !== null) {
                    ytext.insert(0, normalizeEditableText(content));
                  }
                  populateCommentThreads(comments, commentThreads);
                }, 'hydrate');

                const replacementSnapshot = Y.encodeStateAsUpdate(contentDoc);
                // Clients must only see operation IDs that survive a server restart.
                for (let attempt = 0; attempt < 3; attempt += 1) {
                  try {
                    await this.writeSnapshot(replacementSnapshot);
                    break;
                  } catch (error) {
                    if (attempt === 2) throw error;
                    await delay(100 * (attempt + 1));
                  }
                }
                Y.applyUpdate(this.doc, replacementSnapshot, 'hydrate');
              } finally {
                contentDoc.destroy();
              }
            }
          }

          this.hydrated = true;
        } finally {
          if (this.hydrated) {
            this.resetContentBaseline();
            this.debugMetrics.hydrateCount += 1;
            this.debugMetrics.lastHydrate = {
              commentThreadCount,
              contentFallbackDurationMs,
              durationMs: Date.now() - startedAt,
              snapshotReadDurationMs,
              snapshotExists,
              snapshotValid,
              source: hydrateSource,
            };
            logPerfEvent(this.perfLoggingEnabled, `room:${this.name}`, {
              commentThreads: this.debugMetrics.lastHydrate.commentThreadCount,
              contentFallbackDurationMs: this.debugMetrics.lastHydrate.contentFallbackDurationMs,
              durationMs: this.debugMetrics.lastHydrate.durationMs,
              event: 'hydrate',
              snapshotExists: this.debugMetrics.lastHydrate.snapshotExists,
              snapshotReadDurationMs: this.debugMetrics.lastHydrate.snapshotReadDurationMs,
              snapshotValid: this.debugMetrics.lastHydrate.snapshotValid,
              source: this.debugMetrics.lastHydrate.source,
            });
          }
        }
      })().catch((error) => {
        this.hydratePromise = null;
        // All joiners share this failed load. Release the registered room without saving it.
        if (this.onEmpty && this.clients.size === 0) {
          this.onEmpty(this.name);
          void this.destroy();
        }
        console.error(`[room:${this.name}] Failed to hydrate from disk: ${error.message}`);
        throw error;
      });
    }

    await this.hydratePromise;
  }

  registerDocListeners() {
    this.doc.on('update', (update, origin) => {
      this.cachedInitialSyncMessage = null;

      if (origin !== 'hydrate' && origin !== 'workspace-reconcile') {
        this.schedulePersist();
      }

      if (this.clients.size === 0) {
        return;
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const message = encoding.toUint8Array(encoder);

      this.broadcastToClients(message, { excludeClient: origin, failureLabel: 'sync update' });
    });

    this.awareness.on('update', ({ added, updated, removed }) => {
      for (const clientId of added.concat(updated, removed)) {
        this.pendingAwarenessClientIds.add(clientId);
      }

      if (this.pendingAwarenessClientIds.size === 0 || this.awarenessBroadcastTimer) {
        return;
      }

      this.awarenessBroadcastTimer = setTimeout(() => {
        this.flushAwarenessBroadcast();
      }, AWARENESS_BROADCAST_DEBOUNCE_MS);
      this.awarenessBroadcastTimer.unref?.();
    });
  }

  flushAwarenessBroadcast() {
    clearTimeout(this.awarenessBroadcastTimer);
    this.awarenessBroadcastTimer = null;

    if (this.pendingAwarenessClientIds.size === 0 || this.destroyed || this.clients.size === 0) {
      this.pendingAwarenessClientIds.clear();
      return;
    }

    const changedClientIds = Array.from(this.pendingAwarenessClientIds);
    this.pendingAwarenessClientIds.clear();

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClientIds),
    );

    this.broadcastToClients(encoding.toUint8Array(encoder), { failureLabel: 'awareness update' });
  }

  registerContentDirtyListeners() {
    const markFromTransaction = (transaction) => {
      if (isContentCleanOrigin(transaction?.origin)) {
        return;
      }

      // Fast path: observed content changed, so mark dirty without
      // re-serializing the whole document per keystroke. persist() still
      // compares against the baseline, so edit-then-undo stays clean.
      this.contentDirty = true;
    };

    if (isCanvasFilePath(this.name)) {
      for (const key of [CANVAS_NODES_KEY, CANVAS_EDGES_KEY, CANVAS_NODE_ORDER_KEY, CANVAS_EDGE_ORDER_KEY, CANVAS_META_KEY]) {
        this.doc.getMap(key).observeDeep((_events, transaction) => markFromTransaction(transaction));
      }
      return;
    }

    if (isExcalidrawRoom(this.name)) {
      this.doc.getMap(EXCALIDRAW_META_KEY).observe((event, transaction) => {
        if (event.keysChanged.has('externalConflict')) markFromTransaction(transaction);
      });
      this.doc.getMap(EXCALIDRAW_ELEMENTS_KEY).observeDeep((_events, transaction) => {
        markFromTransaction(transaction);
      });
      this.doc.getMap(EXCALIDRAW_FILES_KEY).observe((_event, transaction) => {
        markFromTransaction(transaction);
      });
      this.doc.getMap(EXCALIDRAW_APP_STATE_KEY).observe((_event, transaction) => {
        markFromTransaction(transaction);
      });
      return;
    }

    this.doc.getText('codemirror').observe((_event, transaction) => {
      markFromTransaction(transaction);
    });
  }

  resetContentBaseline() {
    this.persistedContentBaseline = this.getPersistedContent();
    if (isCanvasFilePath(this.name)) {
      const conflict = this.doc.getMap(CANVAS_META_KEY).get('externalConflict');
      if (conflict) {
        this.persistedContentBaseline = conflict.invalid ? null : serializeCanvasDocument(parseCanvasJson(conflict.content));
      }
    } else if (isExcalidrawRoom(this.name)) {
      const conflict = this.doc.getMap(EXCALIDRAW_META_KEY).get('externalConflict');
      if (conflict) this.persistedContentBaseline = this.getExcalidrawDiskBaseline();
    } else {
      this.persistedContentBaseline = getTextConflictBaseline(this.doc) ?? this.persistedContentBaseline;
    }
    this.contentDirty = false;
  }

  getExcalidrawDiskBaseline() {
    const scene = tryParseExcalidrawSceneJson(this.excalidrawDiskContent);
    return scene ? JSON.stringify(normalizeExcalidrawRoomScene(scene, { includeDeleted: false })) : null;
  }

  refreshContentDirty() {
    const content = this.getPersistedContent();
    this.contentDirty = content !== null && content !== this.persistedContentBaseline;
    return this.contentDirty;
  }

  getClientState(ws) {
    return this.clientStates.get(ws) ?? null;
  }

  ensureClientState(ws) {
    const existingState = this.getClientState(ws);
    if (existingState) {
      existingState.backpressureCloseIssued = false;
      existingState.transportCloseIssued = false;
      return existingState;
    }

    const state = {
      backpressureCloseIssued: false,
      controlledClientIds: new Set(),
      initialSyncSent: false,
      transportCloseIssued: false,
    };
    this.clientStates.set(ws, state);
    return state;
  }

  deleteClientState(ws) {
    this.clientStates.delete(ws);
  }

  broadcastToClients(message, { excludeClient = null, failureLabel = 'frame' } = {}) {
    for (const client of this.clients) {
      if (client === excludeClient) {
        continue;
      }

      try {
        sendMessage.call(this, client, message, this);
      } catch (error) {
        console.error(`[room:${this.name}] Failed to broadcast ${failureLabel}:`, error.message);
      }
    }
  }

  schedulePersist() {
    if (!this.hasPersistence() || this.persistencePauseCount > 0) {
      return;
    }

    clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persist().catch((error) => {
        console.error(`[room:${this.name}] Failed to persist document:`, error.message);
      });
    }, 500);
  }

  async persist() {
    if (!this.hasPersistence() || this.deleted || this.persistencePauseCount > 0) {
      return;
    }

    const previousPersistPromise = this.activePersistPromise;
    const persistPromise = (async () => {
      await previousPersistPromise?.catch(() => {});
      if (!this.hasPersistence() || this.deleted || this.persistencePauseCount > 0) {
        return;
      }

      // Rebuild the snapshot after a concurrent disk edit. A continuously
      // changing file gets another chance on the next scheduled save.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const diskChanged = await this.persistCurrentState();
        if (!diskChanged || this.deleted || this.persistencePauseCount > 0 || this.destroyed) return;
      }
      throw new Error('Vault file kept changing during save');
    })();

    const trackedPromise = persistPromise.finally(() => {
      if (this.activePersistPromise === trackedPromise) {
        this.activePersistPromise = null;
      }
    });
    this.activePersistPromise = trackedPromise;
    await trackedPromise;
  }

  async persistCurrentState() {
    let content = this.getPersistedContent();
    if (content === null) {
      console.warn(`[room:${this.name}] Skipping persist because the document is invalid`);
      return;
    }
    let canvasDiskContent;
    if (isCanvasFilePath(this.name) && content !== this.persistedContentBaseline && !this.doc.getMap(CANVAS_META_KEY).has('externalConflict')) {
      const externalContent = await (this.vaultFileStore?.readEditableVaultContent(this.name) ?? null);
      if (this.deleted || this.destroyed) return;
      if (externalContent === null) {
        this.markDeleted();
        return;
      }
      canvasDiskContent = externalContent;
      let externalBaseline = null;
      let invalid = false;
      try { externalBaseline = serializeCanvasDocument(parseCanvasJson(externalContent)); } catch { invalid = true; }
      content = this.getPersistedContent();
      if (content === null) return;
      // A filesystem observation may still be queued when the save timer fires.
      if (externalBaseline !== this.persistedContentBaseline) {
        this.persistedContentBaseline = externalBaseline;
        if (externalBaseline !== content) {
          this.doc.transact(() => {
            this.doc.getMap(CANVAS_META_KEY).set('externalConflict', { content: externalContent, invalid });
          }, 'workspace-reconcile');
        }
      }
    }
    // Compare inline: refreshContentDirty() would serialize the document
    // a second time for the same check.
    const isExcalidraw = isExcalidrawRoom(this.name);
    const isTextRoom = !isCanvasFilePath(this.name) && !isExcalidraw;
    const conflict = isTextRoom
      ? hasUnresolvedTextConflict(this.doc, content)
      : this.doc.getMap(isExcalidraw ? EXCALIDRAW_META_KEY : CANVAS_META_KEY).has('externalConflict');
    this.contentDirty = content !== this.persistedContentBaseline;
    const includeContent = this.contentDirty && !conflict;
    const commentThreads = serializeCommentThreads(this.doc.getArray('comments'));
    const result = await this.persistState({
      commentThreads,
      content,
      expectedContent: includeContent ? (isExcalidraw ? this.excalidrawDiskContent : canvasDiskContent) : undefined,
      expectedText: includeContent && isTextRoom ? this.persistedContentBaseline : undefined,
      includeContent,
      snapshot: Y.encodeStateAsUpdate(this.doc),
    });
    if (result?.diskChanged) {
      if (result.currentContent === null) {
        this.markDeleted();
        return;
      }
      // Canvas rechecks disk on the next attempt. Its reload path would await this save.
      if (!isCanvasFilePath(this.name)) await this.applyExternalContent(result.currentContent);
      return true;
    }
    if (includeContent) {
      if (isExcalidraw) this.excalidrawDiskContent = content;
      this.persistedContentBaseline = content;
      this.contentDirty = false;
    }
  }

  async pausePersistence() {
    this.persistencePauseCount += 1;
    this.shutdownGeneration += 1;
    clearTimeout(this.persistTimer);
    clearTimeout(this.destroyTimer);
    this.persistTimer = null;
    this.destroyTimer = null;
    await Promise.all([this.hydratePromise, this.activePersistPromise, this.finalizePromise]);
  }

  resumePersistence() {
    this.persistencePauseCount -= 1;
    if (this.persistencePauseCount === 0 && !this.deleted && !this.destroyed) {
      if (this.clients.size === 0) this.finalizeIfIdle();
      else this.schedulePersist();
    }
  }

  async reloadFromDisk() {
    if (!this.hasPersistence() || this.deleted || this.destroyed) {
      return false;
    }

    await this.hydrate();
    await this.activePersistPromise;
    if (this.deleted || this.destroyed) return false;
    const content = await this.vaultFileStore.readEditableVaultContent(this.name);
    if (content === null) {
      this.markDeleted();
      await this.destroy();
      return false;
    }

    return this.applyExternalContent(content);
  }

  async applyExternalContent(content) {
    if (this.deleted || this.destroyed) {
      return { ok: false, reason: 'room-unavailable' };
    }

    if (isCanvasFilePath(this.name)) {
      let external;
      try {
        external = parseCanvasJson(content);
      } catch {
        this.doc.transact(() => {
          this.doc.getMap(CANVAS_META_KEY).set('externalConflict', { content, invalid: true });
        }, 'workspace-reconcile');
        this.persistedContentBaseline = null;
        // Preserve the pending document in a sidecar while the invalid file remains untouched.
        await this.persist();
        return { ok: false, reason: 'invalid-canvas' };
      }

      const meta = this.doc.getMap(CANVAS_META_KEY);
      const current = this.getPersistedContent();
      const hasPendingChanges = current !== null && current !== this.persistedContentBaseline;
      const reconciliation = hasPendingChanges && this.persistedContentBaseline !== null
        ? mergeCanvasDocuments(parseCanvasJson(this.persistedContentBaseline), buildCanvasRoomDocument(this.doc), external)
        : { conflict: hasPendingChanges, document: external };
      const hadConflict = meta.has('externalConflict');
      this.doc.transact(() => {
        if (reconciliation.conflict || hadConflict) {
          meta.set('externalConflict', { content, invalid: false });
        } else {
          replaceCanvasRoomDocument(this.doc, reconciliation.document);
          meta.delete('invalidContent');
        }
      }, 'workspace-reconcile');
      this.persistedContentBaseline = serializeCanvasDocument(external);
      this.refreshContentDirty();
      if (this.contentDirty && !meta.has('externalConflict')) this.schedulePersist();
      else await this.persist();
      return { ok: true, highlightRange: null, conflict: meta.has('externalConflict') };
    }

    if (isExcalidrawRoom(this.name)) {
      const scene = tryParseExcalidrawSceneJson(content);
      const meta = this.doc.getMap(EXCALIDRAW_META_KEY);
      const localContent = this.getPersistedContent();
      const localDirty = localContent !== null && localContent !== this.persistedContentBaseline;
      this.excalidrawDiskContent = content;
      const externalScene = scene && normalizeExcalidrawRoomScene(scene, { includeDeleted: false });
      const unchanged = isDeepStrictEqual(externalScene, tryParseExcalidrawSceneJson(this.persistedContentBaseline));
      const matchesLocal = isDeepStrictEqual(externalScene, tryParseExcalidrawSceneJson(localContent));
      if (!scene || meta.has('externalConflict') || (localDirty && !unchanged && !matchesLocal)) {
        this.doc.transact(() => {
          meta.set('externalConflict', { content, invalid: !scene });
        }, 'workspace-reconcile');
        this.persistedContentBaseline = externalScene ? JSON.stringify(externalScene) : null;
        this.schedulePersist();
        return { ok: true, highlightRange: null, conflict: true };
      }
      if (unchanged) return { ok: true, skipped: true };
      if (matchesLocal) {
        this.resetContentBaseline();
        return { ok: true, skipped: true };
      }

      this.doc.transact(() => {
        replaceExcalidrawRoomScene(this.doc, scene);
      }, 'workspace-reconcile');
      this.resetContentBaseline();
      return { ok: true, highlightRange: null };
    }

    const normalizedContent = normalizeEditableText(content);
    const { replacement, preservesPendingChanges } = reconcileRoomText(
      this.doc, normalizedContent, this.persistedContentBaseline, 'workspace-reconcile',
    );
    if (preservesPendingChanges) {
      this.persistedContentBaseline = normalizedContent;
      this.refreshContentDirty();
      this.schedulePersist();
    } else {
      this.resetContentBaseline();
    }
    return {
      highlightRange: replacement
        ? {
          from: replacement.start,
          to: replacement.start + replacement.insertText.length,
        }
        : null,
      ok: true,
      ...(!replacement && { skipped: true }),
    };
  }

  applyExternalDeletion() {
    this.markDeleted();
    return this.destroy();
  }

  rename(nextName) {
    if (!nextName || nextName === this.name) {
      return;
    }

    this.name = nextName;
  }

  cancelPersistenceTimers() {
    this.shutdownGeneration += 1;
    clearTimeout(this.persistTimer);
    clearTimeout(this.destroyTimer);
    clearTimeout(this.awarenessBroadcastTimer);
    this.persistTimer = null;
    this.destroyTimer = null;
    this.awarenessBroadcastTimer = null;
  }

  markDeleted() {
    this.deleted = true;
    this.cancelPersistenceTimers();
    if (this.clients.size === 0) {
      this.finalizeIfIdle();
    }
  }

  isDeleted() {
    return this.deleted;
  }

  getInitialSyncMessage() {
    if (this.cachedInitialSyncMessage) {
      return this.cachedInitialSyncMessage;
    }

    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MSG_SYNC);
    encoding.writeVarUint(syncEncoder, syncProtocol.messageYjsSyncStep2);
    encoding.writeVarUint8Array(syncEncoder, Y.encodeStateAsUpdate(this.doc));
    this.cachedInitialSyncMessage = encoding.toUint8Array(syncEncoder);
    return this.cachedInitialSyncMessage;
  }

  recordInitialSync(initialSyncBytes) {
    this.debugMetrics.initialSyncCount += 1;
    this.debugMetrics.lastInitialSyncAt = Date.now();
    if (initialSyncBytes > this.maxInitialSyncBytes) {
      console.warn(
        `[room:${this.name}] Initial sync payload is ${initialSyncBytes} bytes, exceeding ${this.maxInitialSyncBytes} bytes`,
      );
    }
    logPerfEvent(this.perfLoggingEnabled, `room:${this.name}`, {
      bytes: initialSyncBytes,
      count: this.debugMetrics.initialSyncCount,
      event: 'initial-sync',
      exceedsLimit: initialSyncBytes > this.maxInitialSyncBytes,
    });
  }

  requestClientSync(ws) {
    // Only workspace reconciliation writes the file tree and event history.
    // Asking returning clients for their state can restore deleted paths.
    if (isWorkspaceRoom(this.name)) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    sendMessage.call(this, ws, encoding.toUint8Array(encoder), this);
  }

  replyToClientSync(ws, decoder, encoder) {
    decoding.readVarUint(decoder);
    const stateVector = decoding.readVarUint8Array(decoder);
    let reply;
    if (stateVector.length === 1 && stateVector[0] === 0) {
      reply = this.getInitialSyncMessage();
    } else {
      syncProtocol.writeSyncStep2(encoder, this.doc, stateVector);
      reply = encoding.toUint8Array(encoder);
    }

    const clientState = this.getClientState(ws);
    if (clientState && !clientState.initialSyncSent) {
      clientState.initialSyncSent = true;
      this.recordInitialSync(reply.byteLength);
    }
    sendMessage.call(this, ws, reply, this);
  }

  async addClient(ws) {
    this.shutdownGeneration += 1;
    clearTimeout(this.destroyTimer);
    this.destroyTimer = null;
    await this.hydrate();

    this.ensureClientState(ws);
    this.clients.add(ws);

    const awarenessStates = this.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, Array.from(awarenessStates.keys())),
      );
      sendMessage.call(this, ws, encoding.toUint8Array(awarenessEncoder), this);
    }
  }

  removeClient(ws) {
    if (this.destroyed) {
      this.clients.delete(ws);
      this.deleteClientState(ws);
      return;
    }

    const clientState = this.getClientState(ws);
    if (clientState?.controlledClientIds.size) {
      awarenessProtocol.removeAwarenessStates(this.awareness, Array.from(clientState.controlledClientIds), ws);
      clientState.controlledClientIds.clear();
    }

    this.clients.delete(ws);
    this.deleteClientState(ws);

    if (this.clients.size > 0) {
      return;
    }

    this.clearEphemeralExcalidrawHistory();
    this.finalizeIfIdle();
  }

  async destroy() {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.cancelPersistenceTimers();
    await Promise.allSettled([
      this.finalizePromise,
      this.activePersistPromise,
    ]);

    for (const client of this.clients) {
      try {
        client.close(1001, 'Room reset');
      } catch {
        try {
          client.terminate?.();
        } catch {
          // Ignore shutdown errors while force-resetting rooms.
        }
      }
    }

    this.clients.clear();
    this.awareness.destroy();
    this.doc.destroy();
  }

  finalizeIfIdle(retryDelayMs = 500) {
    if (this.clients.size > 0 || this.finalizePromise || this.persistencePauseCount > 0) {
      return;
    }

    const generation = ++this.shutdownGeneration;
    this.finalizePromise = (async () => {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;

      try {
        await this.persist();
      } catch (error) {
        console.error(`[room:${this.name}] Failed to persist final room state:`, error.message);
        if (this.clients.size === 0 && generation === this.shutdownGeneration) {
          this.destroyTimer = setTimeout(() => this.finalizeIfIdle(Math.min(retryDelayMs * 2, 60_000)), retryDelayMs);
          this.destroyTimer.unref?.();
        }
        return;
      }

      if (this.clients.size > 0 || generation !== this.shutdownGeneration) {
        return;
      }

      this.destroyTimer = setTimeout(() => {
        if (this.clients.size > 0 || generation !== this.shutdownGeneration) {
          return;
        }

        this.awareness.destroy();
        this.doc.destroy();
        this.onEmpty?.(this.name);
      }, this.idleGraceMs);
      this.destroyTimer.unref?.();
    })().finally(() => {
      this.finalizePromise = null;
      // A reconnect and disconnect can both finish while the final save is
      // still running. The new idle period needs its own save/eviction.
      if (!this.destroyed && generation !== this.shutdownGeneration && this.clients.size === 0) {
        this.finalizeIfIdle();
      }
    });

    return this.finalizePromise;
  }

  clearEphemeralExcalidrawHistory() {
    if (!isExcalidrawRoom(this.name)) {
      return;
    }

    const historyEntries = this.doc.getArray('excalidraw-history');
    const historyState = this.doc.getMap('excalidraw-history-state');
    const hasHistoryEntries = historyEntries.length > 0;
    const hasHistoryState = historyState.size > 0;

    if (!hasHistoryEntries && !hasHistoryState) {
      return;
    }

    this.doc.transact(() => {
      if (historyEntries.length > 0) {
        historyEntries.delete(0, historyEntries.length);
      }

      Array.from(historyState.keys()).forEach((key) => {
        historyState.delete(key);
      });
    }, 'excalidraw-history-reset');
  }

  ensureStructuredExcalidrawState(doc = this.doc) {
    if (!isExcalidrawRoom(this.name)) {
      return true;
    }

    if (isExcalidrawRoomDocStructured(doc)) {
      return true;
    }

    const legacyScene = readLegacyExcalidrawRoomScene(doc);
    if (!legacyScene) {
      return false;
    }

    doc.transact(() => {
      migrateLegacyExcalidrawRoomData(doc, legacyScene);
    }, 'hydrate');
    return true;
  }

  isHydrated() {
    return this.hydrated;
  }

  readEditableContent() {
    if (!this.hydrated || this.deleted || this.destroyed || isExcalidrawRoom(this.name) || isCanvasFilePath(this.name)) {
      return null;
    }
    return this.doc.getText('codemirror').toString();
  }

  applyExactTextChanges(changes, { origin = 'agent' } = {}) {
    if (!this.hydrated || this.deleted || this.destroyed || isExcalidrawRoom(this.name) || isCanvasFilePath(this.name)) {
      throw new Error('The collaborative document is unavailable');
    }
    const ytext = this.doc.getText('codemirror');
    this.doc.transact(() => {
      for (let index = changes.length - 1; index >= 0; index -= 1) {
        const change = changes[index];
        if (change.to > change.from) {
          ytext.delete(change.from, change.to - change.from);
        }
        if (change.insert) {
          ytext.insert(change.from, change.insert);
        }
      }
    }, origin);
    return changes.length;
  }

  applyExcalidrawScene(scene, { origin = 'agent' } = {}) {
    if (!this.hydrated || this.deleted || this.destroyed || !isExcalidrawRoom(this.name)) {
      throw new Error('The collaborative Excalidraw document is unavailable');
    }
    let changed = false;
    this.doc.transact(() => {
      changed = applySceneDiffToExcalidrawRoom(this.doc, scene);
    }, origin);
    return changed;
  }

  getPersistedContent() {
    if (isWorkspaceRoom(this.name)) {
      return null;
    }

    if (isDrawioLeaseRoom(this.name)) {
      return null;
    }

    if (isCanvasFilePath(this.name)) {
      try {
        return isCanvasRoomDocStructured(this.doc) ? serializeCanvasRoomDocument(this.doc) : null;
      } catch {
        return null;
      }
    }

    if (!isExcalidrawRoom(this.name)) {
      return this.doc.getText('codemirror').toString();
    }

    if (isExcalidrawRoomDocStructured(this.doc)) {
      return serializeExcalidrawRoomScene(this.doc);
    }

    const legacyScene = readLegacyExcalidrawRoomScene(this.doc);
    if (!legacyScene) {
      return null;
    }

    return JSON.stringify(legacyScene);
  }

  handleMessage(ws, rawData) {
    if (this.destroyed) {
      return;
    }

    const message = new Uint8Array(rawData);

    try {
      const decoder = decoding.createDecoder(message);
      const messageType = decoding.readVarUint(decoder);

      switch (messageType) {
        case MSG_SYNC: {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG_SYNC);
          if (decoding.peekVarUint(decoder) === syncProtocol.messageYjsSyncStep1) {
            this.replyToClientSync(ws, decoder, encoder);
          } else if (!isWorkspaceRoom(this.name)) {
            syncProtocol.readSyncMessage(decoder, encoder, this.doc, ws);
          }
          break;
        }

        case MSG_AWARENESS: {
          const update = decoding.readVarUint8Array(decoder);
          const entries = readAwarenessEntries(update);
          const clientState = this.ensureClientState(ws);

          for (const entry of entries) {
            if (entry.state === null) {
              clientState.controlledClientIds.delete(entry.clientId);
            } else {
              clientState.controlledClientIds.add(entry.clientId);
            }
          }

          awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ws);
          break;
        }

        case MSG_AGENT_FLUSH: {
          const requestId = decoding.readVarString(decoder);
          if (!requestId || requestId.length > 128) {
            break;
          }

          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG_AGENT_FLUSH_ACK);
          encoding.writeVarString(encoder, requestId);
          const acknowledge = () => sendMessage.call(this, ws, encoding.toUint8Array(encoder), this);
          if (isCanvasFilePath(this.name)) {
            const available = () => this.hydrated && !this.deleted && !this.destroyed
              && this.hasPersistence() && this.getPersistedContent() !== null;
            if (available()) {
              void this.persist().then(() => {
                if (available()) acknowledge();
              }).catch((error) => {
                console.error(`[room:${this.name}] Failed to persist canvas before flush acknowledgement:`, error.message);
              });
            }
          } else {
            acknowledge();
          }
          break;
        }

        default:
          console.warn(`[room:${this.name}] Unsupported message type: ${messageType}`);
      }
    } catch (error) {
      console.error(`[room:${this.name}] Failed to handle message:`, error.message);
    }
  }

  replaceWorkspaceEntries(entries = new Map(), {
    generatedAt = Date.now(),
  } = {}) {
    if (!isWorkspaceRoom(this.name)) {
      return false;
    }

    const normalizedEntries = entries instanceof Map ? entries : new Map(entries);
    const entriesMap = this.doc.getMap('entries');
    const metaMap = this.doc.getMap('meta');

    this.doc.transact(() => {
      Array.from(entriesMap.keys()).forEach((key) => {
        if (!normalizedEntries.has(key)) {
          entriesMap.delete(key);
        }
      });

      normalizedEntries.forEach((entry, pathValue) => {
        entriesMap.set(pathValue, entry);
      });

      metaMap.set('documentId', this.doc.guid);
      metaMap.set('lastSnapshotAt', generatedAt);
      metaMap.set('revision', Number(metaMap.get('revision') || 0) + 1);
    }, 'workspace-room-entries');

    return true;
  }

  applyWorkspaceEntryPatch({
    deletes = [],
    upserts = new Map(),
  } = {}, {
    generatedAt = Date.now(),
  } = {}) {
    if (!isWorkspaceRoom(this.name)) {
      return false;
    }

    const normalizedUpserts = upserts instanceof Map ? upserts : new Map(upserts);
    const normalizedDeletes = Array.from(new Set((deletes ?? []).filter(Boolean)));
    if (normalizedUpserts.size === 0 && normalizedDeletes.length === 0) {
      return false;
    }

    const entriesMap = this.doc.getMap('entries');
    const metaMap = this.doc.getMap('meta');

    this.doc.transact(() => {
      normalizedDeletes.forEach((pathValue) => {
        entriesMap.delete(pathValue);
      });

      normalizedUpserts.forEach((entry, pathValue) => {
        entriesMap.set(pathValue, entry);
      });

      metaMap.set('lastSnapshotAt', generatedAt);
      metaMap.set('revision', Number(metaMap.get('revision') || 0) + 1);
    }, 'workspace-room-entry-patch');

    return true;
  }

  publishWorkspaceEvent(event) {
    if (!isWorkspaceRoom(this.name)) {
      return null;
    }

    const normalizedEvent = normalizeWorkspaceEvent(event);
    if (!normalizedEvent) {
      return null;
    }

    const events = this.doc.getArray('events');
    const metaMap = this.doc.getMap('meta');
    this.doc.transact(() => {
      events.push([normalizedEvent]);
      const overflow = events.length - WORKSPACE_EVENT_MAX_MESSAGES;
      if (overflow > 0) {
        events.delete(0, overflow);
      }
      metaMap.set('lastEventAt', normalizedEvent.createdAt);
      metaMap.set('revision', Number(metaMap.get('revision') || 0) + 1);
    }, 'workspace-room-event');

    return normalizedEvent;
  }
}
