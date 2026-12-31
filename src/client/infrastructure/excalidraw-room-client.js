import { Doc } from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import {
  EXCALIDRAW_APP_STATE_KEY,
  EXCALIDRAW_ELEMENTS_KEY,
  EXCALIDRAW_FILES_KEY,
  EXCALIDRAW_META_KEY,
  applySceneDiffToExcalidrawRoom,
  ensureExcalidrawRoomSchema,
  isExcalidrawRoomDocStructured,
  readExcalidrawReplaceGeneration,
  resolveExcalidrawExternalConflict,
  readLegacyExcalidrawRoomScene,
  replaceExcalidrawRoomScene,
  serializeExcalidrawRoomScene,
} from '../../domain/excalidraw-room-codec.js';
import { encodeRoomPath } from '../domain/runtime-paths.js';
import { attachRoomFlushTransport } from './room-flush-transport.js';

import {
  buildCollaboratorsMap,
  mergeAwarenessUserPatch,
  normalizeCollaboratorViewport,
} from '../domain/excalidraw-collaboration.js';
import {
  buildLiveCollaborationScene,
  createEmptyScene,
  parseSceneJson,
  tryParseSceneJson,
} from '../domain/excalidraw-scene.js';
import { resolveWsBaseUrl } from '../domain/runtime-paths.js';
import {
  normalizeCommentQuote,
} from '../../domain/comment-threads.js';
import { CommentThreadStore } from './comment-thread-store.js';
import { guardProviderConnection } from './yjs-provider-reset-guard.js';

const DEFAULT_SAVE_THROTTLE_MS = 48;
// Give healthy live rooms a head start before requesting a read-only copy.
const DEFAULT_SYNC_TIMEOUT_MS = 300;
const SYNC_ERROR_GRACE_MS = 4000;
const DEFAULT_AGENT_FLUSH_TIMEOUT_MS = 1000;

export const EXCALIDRAW_ROOM_CONNECTION_STATE = Object.freeze({
  AUTHORITATIVE: 'authoritative',
  CLOSED: 'closed',
  CONNECTING: 'connecting',
  DISCONNECTING: 'disconnecting',
  FALLBACK_READONLY: 'fallback-readonly',
  RECONNECTING_READONLY: 'reconnecting-readonly',
});

function areExcalidrawFilesEqual(left, right) {
  if (left === right) {
    return true;
  }

  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }

  return left.id === right.id
    && left.mimeType === right.mimeType
    && left.dataURL === right.dataURL
    && left.created === right.created
    && left.lastRetrieved === right.lastRetrieved
    && left.version === right.version;
}

function normalizeElementVersion(value) {
  const version = Number(value);
  return Number.isFinite(version) ? version : 0;
}

function normalizeElementVersionNonce(value) {
  const versionNonce = Number(value);
  return Number.isFinite(versionNonce) ? versionNonce : 0;
}

function shouldSyncElementToRoom(localElement, roomElement) {
  if (!localElement?.id) {
    return false;
  }

  if (!roomElement) {
    return true;
  }

  const localVersion = normalizeElementVersion(localElement.version);
  const roomVersion = normalizeElementVersion(roomElement.version);
  if (localVersion !== roomVersion) {
    return localVersion > roomVersion;
  }

  const localVersionNonce = normalizeElementVersionNonce(localElement.versionNonce);
  const roomVersionNonce = normalizeElementVersionNonce(roomElement.versionNonce);
  return localVersionNonce < roomVersionNonce;
}

function createDiagramCommentAnchor(element) {
  const elementId = typeof element?.id === 'string' ? element.id.trim() : '';
  const x = Number(element?.x);
  const y = Number(element?.y);
  const width = Number(element?.width);
  const height = Number(element?.height);
  if (!elementId || ![x, y, width, height].every(Number.isFinite)) {
    return null;
  }

  return {
    anchorKind: 'diagram-element',
    anchorPoint: {
      x: x + (width / 2),
      y: y + (height / 2),
    },
    anchorQuote: normalizeCommentQuote(element.text),
    anchorSnapshot: {
      height,
      text: normalizeCommentQuote(element.text),
      type: typeof element.type === 'string' ? element.type : 'element',
      width,
      x,
      y,
    },
    elementId,
  };
}

export class ExcalidrawRoomClient {
  constructor({
    cancelAnimationFrameFn = (frameId) => cancelAnimationFrame(frameId),
    clearTimeoutFn = (timeoutId) => clearTimeout(timeoutId),
    filePath = '',
    now = () => Date.now(),
    onCollaboratorsChange = () => {},
    onCommentThreadsChange = () => {},
    onConnectionStateChange = () => {},
    onExternalConflictChange = () => {},
    onRemoteSceneJson = () => {},
    requestAnimationFrameFn = (callback) => requestAnimationFrame(callback),
    resolveWsBaseUrlFn = resolveWsBaseUrl,
    saveThrottleMs = DEFAULT_SAVE_THROTTLE_MS,
    setTimeoutFn = (callback, delay) => window.setTimeout(callback, delay),
    syncTimeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
    vaultClient,
    websocketProviderFactory = (wsUrl, path, ydoc, options) => new WebsocketProvider(wsUrl, path, ydoc, options),
    ydocFactory = () => new Doc(),
  }) {
    this.cancelAnimationFrameFn = cancelAnimationFrameFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.filePath = filePath;
    this.now = now;
    this.onCollaboratorsChange = onCollaboratorsChange;
    this.onCommentThreadsChange = onCommentThreadsChange;
    this.onConnectionStateChange = onConnectionStateChange;
    this.onExternalConflictChange = onExternalConflictChange;
    this.onRemoteSceneJson = onRemoteSceneJson;
    this.requestAnimationFrameFn = requestAnimationFrameFn;
    this.resolveWsBaseUrlFn = resolveWsBaseUrlFn;
    this.saveThrottleMs = saveThrottleMs;
    this.setTimeoutFn = setTimeoutFn;
    this.syncTimeoutMs = syncTimeoutMs;
    this.vaultClient = vaultClient;
    this.websocketProviderFactory = websocketProviderFactory;
    this.ydocFactory = ydocFactory;
    this.ydoc = null;
    this.roomMeta = null;
    this.roomElements = null;
    this.roomFiles = null;
    this.roomAppState = null;
    this.provider = null;
    this.awareness = null;
    this.localUser = null;
    this.handleProviderSync = null;
    this.handleProviderStatus = null;
    this.lastSceneJson = '';
    this.hydratedScene = null;
    this.lastReplaceGeneration = null;
    this.sceneSyncTimer = null;
    this.sceneSyncDueAt = 0;
    this.lastSceneSyncAt = 0;
    this.pendingSceneSyncPayload = null;
    this.pointerAwarenessFrame = 0;
    this.pendingPointerPayload = null;
    this.viewportAwarenessFrame = 0;
    this.pendingViewportPayload = null;
    this.lastViewportSignature = '';
    this.lastSelectedIdsSignature = '';
    this.flushTransport = null;
    this.pendingLocalFlushWaiters = new Set();
    this.structuredObserversAttached = false;
    this.canWriteToRoom = false;
    this.waitingForAuthoritativeSync = false;
    this.connectionState = EXCALIDRAW_ROOM_CONNECTION_STATE.CLOSED;
    this.hasAuthoritativeSync = false;
    this.hasLocalUpdates = false;
    this.applyingSharedSnapshotDepth = 0;
    this.suppressStructuredSceneUpdateDepth = 0;
    this.commentThreadStore = new CommentThreadStore({
      canWrite: () => this.canWriteToRoom,
      createAnchor: createDiagramCommentAnchor,
      getDoc: () => this.ydoc,
      getEditorState: () => null,
      getLocalUser: () => this.getLocalUser(),
      onCommentsChange: (threads) => this.onCommentThreadsChange(threads),
      resolveThread: (thread) => thread,
    });

    this.handleAwarenessChange = () => {
      this.onCollaboratorsChange(buildCollaboratorsMap(this.awareness));
    };

    this.handleStructuredSceneUpdate = () => {
      if (!this.ydoc) {
        return;
      }

      if (this.suppressStructuredSceneUpdateDepth > 0) {
        return;
      }

      const prevReplaceGeneration = this.lastReplaceGeneration;
      this.lastReplaceGeneration = readExcalidrawReplaceGeneration(this.ydoc);
      const authoritative = prevReplaceGeneration !== null
        && this.lastReplaceGeneration > prevReplaceGeneration;

      const remoteJson = this.getStructuredSceneJson();
      if (!remoteJson || remoteJson === this.lastSceneJson) {
        return;
      }

      this.lastSceneJson = remoteJson;
      this.onRemoteSceneJson(this.lastSceneJson, { authoritative });
    };
  }

  resolveExternalConflict(choice) {
    if (!this.canWriteToRoom) return false;
    this.flushSceneSync();
    return resolveExcalidrawExternalConflict(this.ydoc, choice);
  }

  getLastSceneJson() {
    return this.lastSceneJson;
  }

  getLocalUser() {
    return this.localUser;
  }

  getCommentThreads() {
    return this.commentThreadStore.getCommentThreads();
  }

  createCommentThread({ body, element } = {}) {
    return this.commentThreadStore.createCommentThread({
      anchor: element,
      body,
    });
  }

  replyToCommentThread(threadId, body) {
    return this.commentThreadStore.replyToCommentThread(threadId, body);
  }

  deleteCommentThread(threadId) {
    return this.commentThreadStore.deleteCommentThread(threadId);
  }

  getConnectionState() {
    return this.connectionState;
  }

  waitForServerFlush({ timeoutMs = DEFAULT_AGENT_FLUSH_TIMEOUT_MS } = {}) {
    if (!this.canWriteToRoom || !this.flushTransport) return Promise.resolve({ status: 'unavailable' });
    return this.flushTransport.flush(timeoutMs);
  }

  async waitForPendingWrites({ maxWaitMs = DEFAULT_AGENT_FLUSH_TIMEOUT_MS } = {}) {
    if (!this.canWriteToRoom) return { status: 'unavailable' };

    const deadline = this.now() + maxWaitMs;
    this.flushSceneSync();
    if (this.hasPendingWrites()) {
      const status = await new Promise((resolve) => {
        let timer;
        const finish = (result) => {
          this.pendingLocalFlushWaiters.delete(finish);
          this.clearTimeoutFn(timer);
          resolve(result);
        };
        this.pendingLocalFlushWaiters.add(finish);
        timer = this.setTimeoutFn(() => finish('timeout'), Math.max(0, deadline - this.now()));
      });
      if (status !== 'flushed') return { status };
    }

    const remaining = deadline - this.now();
    return remaining > 0 ? this.waitForServerFlush({ timeoutMs: remaining }) : { status: 'timeout' };
  }

  settleLocalFlushWaiters(status) {
    this.pendingLocalFlushWaiters.forEach((finish) => finish(status));
  }

  hasPendingWrites() {
    return Boolean(this.pendingSceneSyncPayload);
  }

  needsDisconnectFlush() {
    // Keep the acknowledgement barrier for reconnects and for any local
    // change, including comments and edits already handed to the socket.
    return this.hasAuthoritativeSync && (
      !this.canWriteToRoom || this.hasLocalUpdates || this.hasPendingWrites()
    );
  }

  setConnectionState(nextState) {
    if (!Object.values(EXCALIDRAW_ROOM_CONNECTION_STATE).includes(nextState)) {
      throw new Error(`Unsupported Excalidraw room connection state: ${nextState}`);
    }

    const previousState = this.connectionState;
    this.connectionState = nextState;
    this.canWriteToRoom = nextState === EXCALIDRAW_ROOM_CONNECTION_STATE.AUTHORITATIVE;
    this.waitingForAuthoritativeSync = (
      nextState === EXCALIDRAW_ROOM_CONNECTION_STATE.CONNECTING
      || nextState === EXCALIDRAW_ROOM_CONNECTION_STATE.FALLBACK_READONLY
      || nextState === EXCALIDRAW_ROOM_CONNECTION_STATE.RECONNECTING_READONLY
    );

    if (!this.canWriteToRoom) this.settleLocalFlushWaiters('unavailable');
    if (!this.canWriteToRoom && this.sceneSyncTimer !== null) {
      this.clearTimeoutFn(this.sceneSyncTimer);
      this.sceneSyncTimer = null;
      this.sceneSyncDueAt = 0;
    }

    if (previousState === nextState) {
      return;
    }

    this.onConnectionStateChange({
      canWrite: this.canWriteToRoom,
      hasPendingWrites: this.hasPendingWrites(),
      previousState,
      state: nextState,
    });
  }

  isApplyingSharedSnapshot() {
    return this.applyingSharedSnapshotDepth > 0;
  }

  beginApplyingSharedSnapshot() {
    this.applyingSharedSnapshotDepth += 1;
  }

  endApplyingSharedSnapshot() {
    this.applyingSharedSnapshotDepth = Math.max(0, this.applyingSharedSnapshotDepth - 1);
  }

  setLocalUser(nextUser = {}) {
    this.localUser = mergeAwarenessUserPatch({
      currentUser: this.localUser,
      nextUser,
    });

    if (this.awareness) {
      this.awareness.setLocalStateField('user', this.localUser);
    }

    this.handleAwarenessChange();
    return this.localUser;
  }

  async connect(options = {}) {
    try {
      return await this.connectInternal(options);
    } catch (error) {
      this.disconnect();
      throw error;
    }
  }

  async connectInternal({ initialUser = null } = {}) {
    this.localUser = initialUser;
    this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.CONNECTING);

    if (!this.filePath) {
      const scene = createEmptyScene();
      this.lastSceneJson = JSON.stringify(scene);
      this.hasAuthoritativeSync = true;
      this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.AUTHORITATIVE);
      this.onCommentThreadsChange([]);
      return scene;
    }

    this.ydoc = this.ydocFactory();
    this.roomMeta = this.ydoc.getMap(EXCALIDRAW_META_KEY);
    this.roomElements = this.ydoc.getMap(EXCALIDRAW_ELEMENTS_KEY);
    this.roomFiles = this.ydoc.getMap(EXCALIDRAW_FILES_KEY);
    this.roomAppState = this.ydoc.getMap(EXCALIDRAW_APP_STATE_KEY);
    this.provider = this.websocketProviderFactory(this.resolveWsBaseUrlFn(), encodeRoomPath(this.filePath), this.ydoc, {
      disableBc: true,
      maxBackoffTime: 5000,
    });
    // Match y-websocket's outbound update filter. Remote sync and cursor
    // movement alone leave nothing for the server to acknowledge on exit.
    this.ydoc.on('update', (_update, origin) => {
      if (origin !== this.provider) this.hasLocalUpdates = true;
    });
    this.flushTransport = attachRoomFlushTransport(this.provider, {
      clientId: this.ydoc.clientID,
      clearTimeoutFn: this.clearTimeoutFn,
      setTimeoutFn: this.setTimeoutFn,
    });
    guardProviderConnection(this.provider);

    this.awareness = this.provider.awareness;
    if (this.localUser) {
      this.awareness.setLocalStateField('user', this.localUser);
    }
    this.awareness.setLocalStateField('pointerButton', 'up');
    this.awareness.setLocalStateField('selectedElementIds', {});
    this.awareness.on('change', this.handleAwarenessChange);

    this.handleProviderSync = (isSynced) => {
      // connectInternal consumes the first snapshot. Only subsequent syncs
      // need to replay a remote change into an existing editor.
      if (!this.structuredObserversAttached) return;
      if (!isSynced) {
        this.setConnectionState(
          this.hasAuthoritativeSync
            ? EXCALIDRAW_ROOM_CONNECTION_STATE.RECONNECTING_READONLY
            : EXCALIDRAW_ROOM_CONNECTION_STATE.CONNECTING,
        );
        return;
      }

      this.markAuthoritative();
      this.handleStructuredSceneUpdate();
    };
    this.provider.on('sync', this.handleProviderSync);
    this.handleProviderStatus = ({ status } = {}) => {
      if (status === 'connected') {
        if (this.hasAuthoritativeSync && !this.provider?.synced) {
          this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.RECONNECTING_READONLY);
        }
        return;
      }

      if (status === 'connecting' || status === 'disconnected') {
        this.setConnectionState(
          this.hasAuthoritativeSync
            ? EXCALIDRAW_ROOM_CONNECTION_STATE.RECONNECTING_READONLY
            : this.connectionState === EXCALIDRAW_ROOM_CONNECTION_STATE.FALLBACK_READONLY
              ? EXCALIDRAW_ROOM_CONNECTION_STATE.FALLBACK_READONLY
              : EXCALIDRAW_ROOM_CONNECTION_STATE.CONNECTING,
        );
      }
    };
    this.provider.on('status', this.handleProviderStatus);

    const provider = this.provider;
    let savedScene;
    const readSavedScene = () => (savedScene ??= this.loadSceneFromApi({ createIfMissing: false }));
    await this.waitForInitialScene(provider, readSavedScene);
    if (this.provider !== provider) return null;

    let initialJson = this.getStructuredSceneJson();
    let usedApiFallback = false;
    if (!initialJson) {
      const sceneFromApi = await readSavedScene();
      if (this.provider !== provider) return null;
      const syncedJson = this.getStructuredSceneJson();
      if (syncedJson) {
        initialJson = syncedJson;
      } else {
        initialJson = JSON.stringify(sceneFromApi);
        usedApiFallback = true;
      }
    }

    if (!initialJson) {
      initialJson = JSON.stringify(createEmptyScene());
    }

    // The room codec and API fallback both return normalized scenes.
    const structured = isExcalidrawRoomDocStructured(this.ydoc);
    this.lastSceneJson = initialJson;
    if (provider.synced) {
      this.markAuthoritative();
    } else {
      this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.FALLBACK_READONLY);
    }
    if (!usedApiFallback && this.canWriteToRoom && !structured) {
      this.ydoc.transact(() => {
        this.replaceStructuredSceneWithinTransaction(this.lastSceneJson);
      }, 'excalidraw-legacy-migrate');
    }
    this.roomMeta.observe((event) => {
      if (event.keysChanged.has('externalConflict')) {
        this.onExternalConflictChange(this.roomMeta.get('externalConflict'));
      }
      this.handleStructuredSceneUpdate();
    });
    this.roomElements.observeDeep(this.handleStructuredSceneUpdate);
    this.roomFiles.observeDeep(this.handleStructuredSceneUpdate);
    this.roomAppState.observe(this.handleStructuredSceneUpdate);
    this.structuredObserversAttached = true;
    this.commentThreadStore.bind({
      commentThreads: this.ydoc.getArray('comments'),
      ydoc: this.ydoc,
    });
    if (usedApiFallback && this.canWriteToRoom) {
      this.commitSceneJson(this.lastSceneJson, {
        origin: 'excalidraw-api-fallback',
      });
    }
    if (structured) {
      this.lastReplaceGeneration = readExcalidrawReplaceGeneration(this.ydoc);
    } else {
      // Legacy migration or fallback seeding can change the room representation.
      this.handleStructuredSceneUpdate();
    }
    this.handleAwarenessChange();

    return parseSceneJson(this.lastSceneJson);
  }

  async loadSceneFromApi({ createIfMissing = true } = {}) {
    if (!this.filePath) {
      return createEmptyScene();
    }

    try {
      const data = await this.vaultClient.readFile(this.filePath);
      return parseSceneJson(data.content);
    } catch (readError) {
      if (readError?.status !== 404 || !createIfMissing) {
        if (readError?.status === 404) {
          throw new Error(readError.message || 'Excalidraw file not found', {
            cause: readError,
          });
        }

        throw new Error(readError?.message || 'Failed to load Excalidraw file', {
          cause: readError,
        });
      }
    }

    const emptyScene = createEmptyScene();
    try {
      await this.vaultClient.createFile({
        content: JSON.stringify(emptyScene),
        path: this.filePath,
      });
      return emptyScene;
    } catch (createError) {
      if (createError?.status === 409) {
        try {
          const existingData = await this.vaultClient.readFile(this.filePath);
          return parseSceneJson(existingData.content);
        } catch (conflictReadError) {
          throw new Error(conflictReadError?.message || 'Failed to load existing Excalidraw file after create conflict', {
            cause: conflictReadError,
          });
        }
      }

      throw new Error(createError?.message || 'Failed to create Excalidraw file', {
        cause: createError,
      });
    }
  }

  async waitForInitialScene(provider, readSavedScene) {
    if (provider.synced) return;

    // Keep listening during the HTTP read. A slow fallback must not hold up
    // a live snapshot, and a failed speculative read still gives sync time.
    let timer;
    let handleSync;
    try {
      await new Promise((resolve) => {
        handleSync = (synced) => {
          if (synced) resolve();
        };
        provider.on('sync', handleSync);
        timer = this.setTimeoutFn(() => {
          if (this.provider !== provider || isExcalidrawRoomDocStructured(this.ydoc)) {
            resolve();
            return;
          }
          readSavedScene().then(resolve, () => {
            if (!provider.synced && this.provider === provider) {
              timer = this.setTimeoutFn(resolve, Math.max(0, SYNC_ERROR_GRACE_MS - this.syncTimeoutMs));
            } else {
              resolve();
            }
          });
        }, this.syncTimeoutMs);
      });
    } finally {
      this.clearTimeoutFn(timer);
      provider.off('sync', handleSync);
    }
  }

  markAuthoritative() {
    this.hasAuthoritativeSync = true;
    this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.AUTHORITATIVE);
    if (this.lastSceneJson && !isExcalidrawRoomDocStructured(this.ydoc) && !this.getStructuredSceneJson()) {
      this.commitSceneJson(this.lastSceneJson, {
        origin: 'excalidraw-authoritative-seed',
      });
    }

    if (this.pendingSceneSyncPayload) {
      this.scheduleSceneSyncFlush();
    }
  }

  getStructuredSceneJson() {
    if (!this.ydoc) {
      return '';
    }

    if (isExcalidrawRoomDocStructured(this.ydoc)) {
      return serializeExcalidrawRoomScene(this.ydoc, { includeDeleted: true });
    }

    const legacyScene = readLegacyExcalidrawRoomScene(this.ydoc);
    return legacyScene ? JSON.stringify(legacyScene) : '';
  }

  replaceStructuredSceneWithinTransaction(nextJson) {
    if (!this.ydoc) {
      return;
    }

    const nextScene = tryParseSceneJson(nextJson);
    if (!nextScene) {
      return;
    }

    ensureExcalidrawRoomSchema(this.ydoc);
    replaceExcalidrawRoomScene(this.ydoc, nextScene);
  }

  mergeLocallyChangedAppState(appState, baseSceneJson, roomScene = null) {
    const currentScene = roomScene ?? parseSceneJson(this.lastSceneJson || this.getStructuredSceneJson());
    const baseScene = baseSceneJson && baseSceneJson === this.lastSceneJson
      ? currentScene
      : parseSceneJson(baseSceneJson);
    const nextAppState = {
      ...currentScene.appState,
    };

    ['gridSize', 'viewBackgroundColor'].forEach((key) => {
      if (appState?.[key] === baseScene.appState?.[key]) {
        return;
      }

      nextAppState[key] = appState?.[key];
    });

    return nextAppState;
  }

  buildLiveSceneDelta({
    appState,
    baseSceneJson,
    elements,
    files,
  } = {}) {
    const roomSceneJson = this.lastSceneJson || this.getStructuredSceneJson() || baseSceneJson;
    const roomScene = parseSceneJson(roomSceneJson);
    const nextAppState = this.mergeLocallyChangedAppState(appState, baseSceneJson, roomScene);
    const roomElementsById = new Map(roomScene.elements.map((element) => [element.id, element]));
    const changedElements = (Array.isArray(elements) ? elements : []).filter((element) => (
      shouldSyncElementToRoom(element, roomElementsById.get(element?.id))
    ));
    const nextFiles = files && typeof files === 'object' ? files : {};
    const changedFiles = Object.fromEntries(
      Object.entries(nextFiles).filter(([fileId, file]) => (
        !areExcalidrawFilesEqual(file, roomScene.files?.[fileId])
      )),
    );
    const appStateChanged = (
      nextAppState.gridSize !== roomScene.appState?.gridSize
      || nextAppState.viewBackgroundColor !== roomScene.appState?.viewBackgroundColor
    );

    return {
      hasChanges: changedElements.length > 0 || Object.keys(changedFiles).length > 0 || appStateChanged,
      scene: buildLiveCollaborationScene(
        changedElements,
        nextAppState,
        changedFiles,
      ),
    };
  }

  rememberHydratedScene(elements, appState, files) {
    // Excalidraw fills in missing indexes, repairs bindings and normalizes
    // grid size on mount. Those changes are not edits to the saved diagram.
    this.hydratedScene = {
      versions: elements.map(({ id, version, versionNonce }) => ({ id, version, versionNonce })),
      gridSize: appState.gridSize,
      viewBackgroundColor: appState.viewBackgroundColor,
      files: { ...files },
    };
  }

  matchesHydratedScene(elements, appState, files) {
    const initial = this.hydratedScene;
    return initial
      && initial.gridSize === appState.gridSize
      && initial.viewBackgroundColor === appState.viewBackgroundColor
      && initial.versions.length === elements.length
      && initial.versions.every(({ id, version, versionNonce }, i) => (
        id === elements[i].id && version === elements[i].version && versionNonce === elements[i].versionNonce
      ))
      && Object.keys(initial.files).length === Object.keys(files).length
      && Object.entries(initial.files).every(([id, file]) => areExcalidrawFilesEqual(file, files[id]));
  }

  scheduleSceneSync(elements, appState, files) {
    if (!this.canWriteToRoom || this.isApplyingSharedSnapshot()) {
      return false;
    }

    this.pendingSceneSyncPayload = {
      appState,
      baseSceneJson: this.lastSceneJson,
      elements,
      files,
    };
    this.scheduleSceneSyncFlush();
    return true;
  }

  scheduleSceneSyncFlush() {
    if (!this.canWriteToRoom) {
      return false;
    }

    const elapsed = this.now() - this.lastSceneSyncAt;
    const delay = Math.max(0, this.saveThrottleMs - elapsed);
    const dueAt = this.now() + delay;
    if (this.sceneSyncTimer !== null && this.sceneSyncDueAt <= dueAt) {
      return;
    }

    if (this.sceneSyncTimer !== null) {
      this.clearTimeoutFn(this.sceneSyncTimer);
    }
    this.sceneSyncDueAt = dueAt;
    this.sceneSyncTimer = this.setTimeoutFn(() => {
      this.sceneSyncTimer = null;
      this.sceneSyncDueAt = 0;
      this.flushSceneSync();
    }, delay);
    return true;
  }

  flushSceneSync() {
    if (!this.canWriteToRoom || !this.ydoc || !this.pendingSceneSyncPayload) {
      return false;
    }

    const {
      appState,
      baseSceneJson,
      elements,
      files,
    } = this.pendingSceneSyncPayload;
    this.pendingSceneSyncPayload = null;

    if (this.matchesHydratedScene(elements, appState, files)) {
      this.settleLocalFlushWaiters('flushed');
      return false;
    }
    this.hydratedScene = null;

    const {
      hasChanges,
      scene: sceneData,
    } = this.buildLiveSceneDelta({
      appState,
      baseSceneJson,
      elements,
      files,
    });

    if (!hasChanges) {
      this.settleLocalFlushWaiters('flushed');
      return false;
    }

    this.lastSceneSyncAt = this.now();
    this.commitSceneDelta(sceneData, {
      origin: 'excalidraw-local-change',
    });


    if (this.pendingSceneSyncPayload) {
      this.scheduleSceneSyncFlush();
    } else {
      this.settleLocalFlushWaiters('flushed');
    }
    return true;
  }

  flushPointerAwarenessPayload() {
    this.pointerAwarenessFrame = 0;

    if (!this.awareness || !this.pendingPointerPayload) {
      return;
    }

    this.awareness.setLocalStateField('pointer', this.pendingPointerPayload.pointer);
    this.awareness.setLocalStateField('pointerButton', this.pendingPointerPayload.button);
    this.pendingPointerPayload = null;
  }

  scheduleLocalPointerAwareness(payload) {
    if (!this.awareness || !payload?.pointer) {
      return;
    }

    this.pendingPointerPayload = {
      button: payload.button === 'down' ? 'down' : 'up',
      pointer: {
        x: payload.pointer.x,
        y: payload.pointer.y,
        tool: payload.pointer.tool === 'laser' ? 'laser' : 'pointer',
      },
    };

    if (this.pointerAwarenessFrame) {
      return;
    }

    this.pointerAwarenessFrame = this.requestAnimationFrameFn(() => this.flushPointerAwarenessPayload());
  }

  flushViewportAwarenessPayload() {
    this.viewportAwarenessFrame = 0;

    if (!this.awareness || !this.pendingViewportPayload) {
      return;
    }

    this.awareness.setLocalStateField('viewport', this.pendingViewportPayload);
    this.pendingViewportPayload = null;
  }

  scheduleLocalViewportAwareness(viewport) {
    if (!this.awareness) {
      return;
    }

    const normalizedViewport = normalizeCollaboratorViewport(viewport);
    if (!normalizedViewport) {
      return;
    }

    const signature = `${normalizedViewport.scrollX}:${normalizedViewport.scrollY}:${normalizedViewport.zoom}`;
    if (signature === this.lastViewportSignature) {
      return;
    }

    this.lastViewportSignature = signature;
    this.pendingViewportPayload = normalizedViewport;

    if (this.viewportAwarenessFrame) {
      return;
    }

    this.viewportAwarenessFrame = this.requestAnimationFrameFn(() => this.flushViewportAwarenessPayload());
  }

  syncLocalSelectionAwareness(appState) {
    if (!this.awareness) {
      return;
    }

    const selected = appState?.selectedElementIds || {};
    const signature = Object.keys(selected).sort().join(',');
    if (signature === this.lastSelectedIdsSignature) {
      return;
    }

    this.lastSelectedIdsSignature = signature;
    this.awareness.setLocalStateField('selectedElementIds', selected);
  }

  commitSceneJson(nextJson, {
    origin = 'excalidraw-room-write',
  } = {}) {
    if (!this.canWriteToRoom) {
      return false;
    }

    const scene = parseSceneJson(nextJson);
    const normalizedJson = JSON.stringify(scene);
    if (!this.ydoc) {
      const didChange = normalizedJson !== this.lastSceneJson;
      this.lastSceneJson = normalizedJson;
      return didChange;
    }

    const roomSceneJson = this.getStructuredSceneJson();
    if (normalizedJson === roomSceneJson && normalizedJson === this.lastSceneJson) {
      return false;
    }

    return this.commitSceneDelta(scene, { origin });
  }

  commitSceneDelta(scene, {
    origin = 'excalidraw-room-write',
  } = {}) {
    if (!this.canWriteToRoom || !this.ydoc) {
      return false;
    }

    let didChange = false;
    this.suppressStructuredSceneUpdateDepth += 1;
    try {
      this.ydoc.transact(() => {
        didChange = applySceneDiffToExcalidrawRoom(this.ydoc, scene);
      }, origin);
    } finally {
      this.suppressStructuredSceneUpdateDepth = Math.max(0, this.suppressStructuredSceneUpdateDepth - 1);
    }

    this.lastSceneJson = this.getStructuredSceneJson();
    return didChange;
  }

  disconnect() {
    this.flushSceneSync();
    this.hydratedScene = null;
    this.flushTransport?.dispose();
    this.flushTransport = null;
    this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.DISCONNECTING);
    this.clearTimeoutFn(this.sceneSyncTimer);
    this.sceneSyncTimer = null;
    this.sceneSyncDueAt = 0;
    this.pendingSceneSyncPayload = null;

    if (this.pointerAwarenessFrame) {
      this.cancelAnimationFrameFn(this.pointerAwarenessFrame);
    }
    this.pointerAwarenessFrame = 0;
    this.pendingPointerPayload = null;
    if (this.viewportAwarenessFrame) {
      this.cancelAnimationFrameFn(this.viewportAwarenessFrame);
    }
    this.viewportAwarenessFrame = 0;
    this.pendingViewportPayload = null;
    this.lastViewportSignature = '';
    this.lastSelectedIdsSignature = '';

    if (this.structuredObserversAttached) {
      this.roomMeta?.unobserve(this.handleStructuredSceneUpdate);
      this.roomElements?.unobserveDeep(this.handleStructuredSceneUpdate);
      this.roomFiles?.unobserveDeep(this.handleStructuredSceneUpdate);
      this.roomAppState?.unobserve(this.handleStructuredSceneUpdate);
      this.structuredObserversAttached = false;
    }

    this.commentThreadStore.unbind();

    if (this.awareness) {
      this.awareness.off('change', this.handleAwarenessChange);
      this.awareness.setLocalState(null);
    }
    this.awareness = null;

    if (this.provider && this.handleProviderSync) {
      this.provider.off('sync', this.handleProviderSync);
    }
    if (this.provider && this.handleProviderStatus) {
      this.provider.off('status', this.handleProviderStatus);
    }
    this.handleProviderSync = null;
    this.handleProviderStatus = null;
    this.provider?.disconnect();
    this.provider?.destroy();
    this.provider = null;

    this.ydoc?.destroy();
    this.ydoc = null;
    this.roomMeta = null;
    this.roomElements = null;
    this.roomFiles = null;
    this.roomAppState = null;
    this.localUser = null;
    this.hasAuthoritativeSync = false;
    this.hasLocalUpdates = false;
    this.setConnectionState(EXCALIDRAW_ROOM_CONNECTION_STATE.CLOSED);
    this.applyingSharedSnapshotDepth = 0;
    this.suppressStructuredSceneUpdateDepth = 0;
    this.lastReplaceGeneration = null;
  }
}
