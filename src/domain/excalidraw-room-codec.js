import * as Y from 'yjs';

import { createEmptyScene, normalizeScene, tryParseSceneJson } from './excalidraw-scene.js';

import { equalJsonValues } from './equal-json-values.js';

export { tryParseSceneJson as tryParseExcalidrawSceneJson } from './excalidraw-scene.js';

export const EXCALIDRAW_APP_STATE_KEY = 'excalidraw-app-state';
export const EXCALIDRAW_ELEMENTS_KEY = 'excalidraw-elements';
export const EXCALIDRAW_FILES_KEY = 'excalidraw-files';
export const EXCALIDRAW_META_KEY = 'excalidraw-meta';
export const EXCALIDRAW_ROOM_SCHEMA_VERSION = 1;
export const EXCALIDRAW_ROOM_TEXT_KEY = 'codemirror';
export const EXCALIDRAW_SCHEMA_VERSION_KEY = 'schemaVersion';
export const EXCALIDRAW_REPLACE_GENERATION_KEY = 'replaceGeneration';

function cloneJsonValue(value) {
  return structuredClone(value);
}

function compareElementVersions(left, right) {
  const leftVersion = Number(left?.version) || 0;
  const rightVersion = Number(right?.version) || 0;
  if (leftVersion !== rightVersion) {
    return leftVersion - rightVersion;
  }

  const leftVersionNonce = Number(left?.versionNonce) || 0;
  const rightVersionNonce = Number(right?.versionNonce) || 0;
  if (leftVersionNonce !== rightVersionNonce) {
    return rightVersionNonce - leftVersionNonce;
  }

  const leftUpdated = Number(left?.updated) || 0;
  const rightUpdated = Number(right?.updated) || 0;
  if (leftUpdated !== rightUpdated) {
    return leftUpdated - rightUpdated;
  }

  return String(left?.id || '').localeCompare(String(right?.id || ''));
}

function compareElementIndex(left, right) {
  const leftIndex = String(left?.index ?? '');
  const rightIndex = String(right?.index ?? '');
  if (leftIndex !== rightIndex) {
    return leftIndex < rightIndex ? -1 : 1;
  }

  const leftId = String(left?.id || '');
  const rightId = String(right?.id || '');
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}

function getNestedMapValue(map, key, { create = false } = {}) {
  const existing = map.get(key);
  if (existing instanceof Y.Map) {
    return existing;
  }

  if (!create) {
    return null;
  }

  const nested = new Y.Map();
  map.set(key, nested);
  return nested;
}

function readRevisionEntry(entryValue, readValue = cloneJsonValue) {
  if (typeof entryValue === 'string') {
    try {
      return JSON.parse(entryValue);
    } catch {
      return null;
    }
  }

  if (!entryValue || typeof entryValue !== 'object') {
    return null;
  }

  return readValue(entryValue);
}

function selectWinningElementFromSlot(slot, readValue) {
  if (!(slot instanceof Y.Map) || slot.size === 0) {
    return null;
  }

  let winningElement = null;
  let winningKey = '';
  slot.forEach((value, key) => {
    const candidate = readRevisionEntry(value, readValue);
    if (!candidate || !candidate.id) {
      return;
    }

    // Y.Map iteration order can differ across replicas; equal revisions need a stable tie-break.
    const comparison = winningElement ? compareElementVersions(candidate, winningElement) : 1;
    if (comparison > 0 || (comparison === 0 && key > winningKey)) {
      winningElement = candidate;
      winningKey = key;
    }
  });

  return winningElement;
}

function writeElementSlot(slot, element, {
  maxRevisions = 2,
} = {}) {
  // Each writer keeps its own candidate so concurrent version/nonce winners survive.
  // ponytail: metadata grows with writers, not edits; authoritative replace compacts
  // legacy keys. Never replace a live slot while reconnecting peers can edit it.
  const revisionKey = `writer:${slot.doc.clientID}`;
  const previous = readRevisionEntry(slot.get(revisionKey));
  if (previous && compareElementVersions(element, previous) < 0) {
    return false;
  }
  const serialized = cloneJsonValue(element);
  if (equalJsonValues(previous, serialized)) {
    return false;
  }

  slot.set(revisionKey, serialized);
  pruneElementSlot(slot, maxRevisions);
  return true;
}

function pruneElementSlot(slot, maxRevisions = 2) {
  if (!(slot instanceof Y.Map) || slot.size <= maxRevisions) {
    return;
  }

  const revisions = [];
  slot.forEach((value, key) => {
    const element = readRevisionEntry(value);
    if (!element) {
      revisions.push({ element: null, key });
      return;
    }

    revisions.push({ element, key });
  });

  revisions.sort((left, right) => {
    if (!left.element) {
      return -1;
    }
    if (!right.element) {
      return 1;
    }
    return compareElementVersions(left.element, right.element)
      || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  });

  while (revisions.length > maxRevisions) {
    const entry = revisions.shift();
    if (entry?.key) {
      slot.delete(entry.key);
    }
  }
}

function sortSceneElements(elements) {
  return [...elements].sort(compareElementIndex);
}

export function normalizeExcalidrawRoomScene(rawScene, { includeDeleted = true } = {}) {
  const scene = normalizeScene(rawScene);
  scene.elements = sortSceneElements(scene.elements.filter((element) => (
    element?.id && (includeDeleted || !element.isDeleted)
  )));
  return scene;
}

export function isExcalidrawRoomDocStructured(ydoc) {
  if (!ydoc) {
    return false;
  }

  const meta = ydoc.getMap(EXCALIDRAW_META_KEY);
  return Number(meta.get(EXCALIDRAW_SCHEMA_VERSION_KEY)) === EXCALIDRAW_ROOM_SCHEMA_VERSION;
}

export function readExcalidrawReplaceGeneration(ydoc) {
  if (!ydoc) {
    return 0;
  }

  const value = Number(ydoc.getMap(EXCALIDRAW_META_KEY).get(EXCALIDRAW_REPLACE_GENERATION_KEY));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function ensureExcalidrawRoomSchema(ydoc) {
  const meta = ydoc.getMap(EXCALIDRAW_META_KEY);
  if (Number(meta.get(EXCALIDRAW_SCHEMA_VERSION_KEY)) !== EXCALIDRAW_ROOM_SCHEMA_VERSION) {
    meta.set(EXCALIDRAW_SCHEMA_VERSION_KEY, EXCALIDRAW_ROOM_SCHEMA_VERSION);
  }

  return meta;
}

function readRoomScene(ydoc, includeDeleted, readValue) {
  if (!ydoc) {
    return createEmptyScene();
  }

  const elementsMap = ydoc.getMap(EXCALIDRAW_ELEMENTS_KEY);
  const filesMap = ydoc.getMap(EXCALIDRAW_FILES_KEY);
  const appStateMap = ydoc.getMap(EXCALIDRAW_APP_STATE_KEY);

  const elements = [];
  elementsMap.forEach((value) => {
    const winningElement = selectWinningElementFromSlot(value, readValue);
    if (!winningElement) {
      return;
    }

    elements.push(winningElement);
  });

  const files = {};
  filesMap.forEach((value, key) => {
    if (!value || typeof value !== 'object') {
      return;
    }

    files[key] = readValue(value);
  });

  const scene = normalizeExcalidrawRoomScene({
    appState: {
      gridSize: appStateMap.get('gridSize'),
      viewBackgroundColor: appStateMap.get('viewBackgroundColor'),
    },
    elements,
    files,
  }, { includeDeleted });

  return scene;
}

export function buildExcalidrawRoomScene(ydoc, {
  includeDeleted = true,
} = {}) {
  return readRoomScene(ydoc, includeDeleted, cloneJsonValue);
}

// Synchronous JSON serialization never exposes the room's plain records to callers.
// Keep the existing clone behavior for non-record values such as nested Yjs types.
function readForSerialization(value) {
  return Object.getPrototypeOf(value) === Object.prototype && typeof value.toJSON !== 'function'
    ? value
    : cloneJsonValue(value);
}

export function serializeExcalidrawRoomScene(ydoc, {
  includeDeleted = false,
} = {}) {
  const scene = readRoomScene(ydoc, includeDeleted, readForSerialization);
  return JSON.stringify(scene);
}

export function replaceExcalidrawRoomScene(ydoc, rawScene, {
  maxRevisionsPerElement = 2,
} = {}) {
  if (!ydoc) {
    return createEmptyScene();
  }

  const scene = normalizeScene(rawScene);
  const meta = ensureExcalidrawRoomSchema(ydoc);

  const elementsMap = ydoc.getMap(EXCALIDRAW_ELEMENTS_KEY);
  const filesMap = ydoc.getMap(EXCALIDRAW_FILES_KEY);
  const appStateMap = ydoc.getMap(EXCALIDRAW_APP_STATE_KEY);

  Array.from(elementsMap.keys()).forEach((key) => elementsMap.delete(key));
  Array.from(filesMap.keys()).forEach((key) => filesMap.delete(key));
  Array.from(appStateMap.keys()).forEach((key) => appStateMap.delete(key));

  scene.elements.forEach((element) => {
    if (!element?.id) {
      return;
    }

    const slot = getNestedMapValue(elementsMap, element.id, { create: true });
    writeElementSlot(slot, element, { maxRevisions: maxRevisionsPerElement });
  });

  Object.entries(scene.files || {}).forEach(([key, value]) => {
    filesMap.set(key, cloneJsonValue(value));
  });

  const nextAppState = scene.appState;
  appStateMap.set('gridSize', nextAppState.gridSize);
  appStateMap.set('viewBackgroundColor', nextAppState.viewBackgroundColor);
  meta.set(EXCALIDRAW_REPLACE_GENERATION_KEY, readExcalidrawReplaceGeneration(ydoc) + 1);

  return scene;
}

export function resolveExcalidrawExternalConflict(doc, choice) {
  const meta = doc.getMap(EXCALIDRAW_META_KEY);
  const conflict = meta.get('externalConflict');
  if (!conflict || !['local', 'external'].includes(choice)) return false;
  const external = choice === 'external' ? tryParseSceneJson(conflict.content) : null;
  if (choice === 'external' && !external) return false;
  doc.transact(() => {
    if (external) replaceExcalidrawRoomScene(doc, external);
    meta.delete('externalConflict');
  }, 'external-conflict-resolution');
  return true;
}

export function applySceneDiffToExcalidrawRoom(ydoc, rawScene, {
  maxRevisionsPerElement = 2,
} = {}) {
  if (!ydoc) {
    return false;
  }

  const scene = normalizeScene(rawScene);
  ensureExcalidrawRoomSchema(ydoc);

  const elementsMap = ydoc.getMap(EXCALIDRAW_ELEMENTS_KEY);
  const filesMap = ydoc.getMap(EXCALIDRAW_FILES_KEY);
  const appStateMap = ydoc.getMap(EXCALIDRAW_APP_STATE_KEY);
  let changed = false;

  scene.elements.forEach((element) => {
    if (!element?.id) {
      return;
    }

    const slot = getNestedMapValue(elementsMap, element.id, { create: true });
    changed = writeElementSlot(slot, element, { maxRevisions: maxRevisionsPerElement }) || changed;
  });

  const nextFiles = scene.files || {};
  Object.entries(nextFiles).forEach(([key, value]) => {
    const nextValue = cloneJsonValue(value);
    const currentValue = filesMap.get(key);
    if (equalJsonValues(currentValue, nextValue)) {
      return;
    }

    filesMap.set(key, nextValue);
    changed = true;
  });

  const nextAppState = scene.appState;
  Object.entries(nextAppState).forEach(([key, value]) => {
    if (appStateMap.get(key) === value) {
      return;
    }

    appStateMap.set(key, value);
    changed = true;
  });

  Array.from(appStateMap.keys()).forEach((key) => {
    if (!(key in nextAppState)) {
      appStateMap.delete(key);
      changed = true;
    }
  });

  return changed;
}

export function readLegacyExcalidrawRoomScene(ydoc) {
  if (!ydoc) {
    return null;
  }

  const rawJson = ydoc.getText(EXCALIDRAW_ROOM_TEXT_KEY).toString();
  return tryParseSceneJson(rawJson);
}

export function migrateLegacyExcalidrawRoomData(ydoc, rawScene, options = {}) {
  const scene = normalizeScene(rawScene);
  replaceExcalidrawRoomScene(ydoc, scene, options);
  return scene;
}
