import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

import { normalizeWorkspaceEvent } from '../../domain/workspace-change.js';
import { WORKSPACE_REPLACED_CLOSE_CODE, WORKSPACE_ROOM_NAME } from '../../domain/workspace-room.js';
import { resolveWsBaseUrl } from '../domain/runtime-paths.js';
import { guardProviderConnection } from './yjs-provider-reset-guard.js';

function normalizeWorkspacePath(pathValue = '') {
  return String(pathValue ?? '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .join('/');
}

function getParentDirectoryPath(pathValue = '') {
  const normalizedPath = normalizeWorkspacePath(pathValue);
  if (!normalizedPath) {
    return '';
  }

  const separatorIndex = normalizedPath.lastIndexOf('/');
  return separatorIndex >= 0 ? normalizedPath.slice(0, separatorIndex) : '';
}

function getEntryParentPath(entry = {}) {
  return getParentDirectoryPath(entry?.path ?? '');
}

function isDirectoryEntry(entry) {
  return entry?.nodeType === 'directory' || entry?.type === 'directory';
}

function createNode(entry) {
  if (!entry?.path || !entry?.type) {
    return null;
  }

  if (isDirectoryEntry(entry)) {
    return {
      children: [],
      name: entry.name,
      path: entry.path,
      type: 'directory',
    };
  }

  const node = {
    name: entry.name,
    path: entry.path,
    type: entry.type,
  };

  const mtimeMs = Number(entry.mtimeMs);
  if (Number.isFinite(mtimeMs)) {
    node.mtimeMs = mtimeMs;
  }

  return node;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

function sortNodes(nodes = []) {
  nodes.sort((left, right) => {
    if (left.type === 'directory' && right.type !== 'directory') return -1;
    if (left.type !== 'directory' && right.type === 'directory') return 1;
    return collator.compare(left.name, right.name);
  });

  nodes.forEach((node) => {
    if (Array.isArray(node.children)) {
      sortNodes(node.children);
    }
  });

  return nodes;
}

function toEntryMap(value) {
  if (value instanceof Map) {
    return value;
  }

  return new Map(Object.entries(value ?? {}));
}

function sortPathsByDepth(values = [], direction = 'asc') {
  const factor = direction === 'desc' ? -1 : 1;
  return [...values].sort((left, right) => {
    const depthDelta = left.split('/').length - right.split('/').length;
    if (depthDelta !== 0) {
      return depthDelta * factor;
    }

    return collator.compare(left, right) * factor;
  });
}

export class WorkspaceTreeModel {
  constructor() {
    this.entriesByPath = new Map();
    this.nodesByPath = new Map();
    this.nodeParentPathByPath = new Map();
    this.roots = [];
  }

  reset(rawEntries) {
    this.entriesByPath = toEntryMap(rawEntries);
    this.nodesByPath = new Map();
    this.nodeParentPathByPath = new Map();
    this.roots = [];

    this.entriesByPath.forEach((entry) => {
      const node = createNode(entry);
      if (node) {
        this.nodesByPath.set(entry.path, node);
      }
    });

    // Every node already exists, so a child can attach before its parent.
    this.nodesByPath.forEach((node, pathValue) => {
      this.attachNode(pathValue, node, getParentDirectoryPath(node.path));
    });

    sortNodes(this.roots);
    return this.roots;
  }

  getTree() {
    return this.roots;
  }

  applyMapChanges(changes, entriesMap) {
    const deletePaths = [];
    const upsertPaths = [];
    const childrenByDirectory = new Map();

    changes.forEach((change, pathValue) => {
      if (change.action === 'delete') {
        deletePaths.push(pathValue);
      } else {
        upsertPaths.push(pathValue);
        const entry = entriesMap.get(pathValue);
        if (entry?.path && entry.type && isDirectoryEntry(entry)) {
          childrenByDirectory.set(pathValue, []);
        }
      }
    });

    sortPathsByDepth(deletePaths, 'desc').forEach((pathValue) => {
      this.removeEntry(pathValue);
    });

    // Rehome existing children before new siblings to preserve order on collation ties.
    if (childrenByDirectory.size) {
      this.entriesByPath.forEach((entry, pathValue) => {
        childrenByDirectory.get(getEntryParentPath(entry))?.push(pathValue);
      });
    }

    // File metadata updates do not affect sibling order. A missing parent can
    // still move an otherwise unchanged file back to the root.
    let needsSort = deletePaths.length > 0 || childrenByDirectory.size > 0;
    sortPathsByDepth(upsertPaths).forEach((pathValue) => {
      const entry = entriesMap.get(pathValue);
      const node = this.nodesByPath.get(pathValue);
      const parent = this.nodeParentPathByPath.get(pathValue);
      needsSort ||= !entry || !node || node.path !== entry.path || node.type !== entry.type || node.name !== entry.name;
      this.upsertEntry(pathValue, entry);
      needsSort ||= parent !== this.nodeParentPathByPath.get(pathValue);
      childrenByDirectory.get(pathValue)?.forEach((childPath) => {
        const child = this.nodesByPath.get(childPath);
        if (child) this.attachNode(childPath, child, pathValue);
      });
    });

    if (needsSort) sortNodes(this.roots);
    return { tree: this.roots, metadataOnly: !needsSort };
  }

  removeEntry(pathValue) {
    const node = this.nodesByPath.get(pathValue);
    if (!node) {
      this.entriesByPath.delete(pathValue);
      this.nodeParentPathByPath.delete(pathValue);
      return;
    }

    this.detachNode(pathValue, node);
    this.nodesByPath.delete(pathValue);
    this.entriesByPath.delete(pathValue);
    this.nodeParentPathByPath.delete(pathValue);
  }

  upsertEntry(pathValue, entry) {
    if (!entry?.path || !entry?.type) {
      this.removeEntry(pathValue);
      return;
    }

    const nextNode = createNode(entry);
    if (!nextNode) {
      this.removeEntry(pathValue);
      return;
    }

    const existingNode = this.nodesByPath.get(pathValue);
    let node = existingNode;
    if (!node || (node.type === 'directory') !== (nextNode.type === 'directory')) {
      if (node) {
        this.detachNode(pathValue, node);
      }
      node = nextNode;
      this.nodesByPath.set(pathValue, node);
    } else {
      node.name = nextNode.name;
      node.path = nextNode.path;
      node.type = nextNode.type;
      if (nextNode.mtimeMs === undefined) {
        delete node.mtimeMs;
      } else {
        node.mtimeMs = nextNode.mtimeMs;
      }
      if (node.type === 'directory' && !Array.isArray(node.children)) {
        node.children = [];
      }
      if (node.type !== 'directory' && Array.isArray(node.children)) {
        delete node.children;
      }
    }

    this.entriesByPath.set(pathValue, entry);
    this.attachNode(pathValue, node, getEntryParentPath(entry));
  }

  detachNode(pathValue, node) {
    const currentParentPath = this.nodeParentPathByPath.get(pathValue) || '';
    const siblings = currentParentPath
      ? this.nodesByPath.get(currentParentPath)?.children
      : this.roots;
    const index = siblings?.indexOf?.(node) ?? -1;
    if (index >= 0) {
      siblings.splice(index, 1);
    }
    this.nodeParentPathByPath.delete(pathValue);
  }

  attachNode(pathValue, node, requestedParentPath = '') {
    const parentPath = this.nodesByPath.get(requestedParentPath)?.type === 'directory'
      ? requestedParentPath
      : '';
    const currentParentPath = this.nodeParentPathByPath.get(pathValue);

    if (currentParentPath === parentPath) {
      return;
    }

    if (currentParentPath !== undefined) {
      this.detachNode(pathValue, node);
    }

    const siblings = parentPath
      ? this.nodesByPath.get(parentPath)?.children
      : this.roots;
    // nodeParentPathByPath already guards against duplicate membership.
    siblings.push(node);
    this.nodeParentPathByPath.set(pathValue, parentPath);
  }
}

export class WorkspaceSyncClient {
  constructor({
    onTreeChange = () => {},
    onEntriesChange = null,
    onWorkspaceEvent = () => {},
  } = {}) {
    this.onTreeChange = onTreeChange;
    this.onEntriesChange = onEntriesChange;
    this.onWorkspaceEvent = onWorkspaceEvent;
    this.resetDocument();
    this.provider = null;
    this._didInitialSync = false;
    this.reconnecting = false;
    this.seenEventIds = new Set();
    this.treeModel = new WorkspaceTreeModel();

    this.handleEntriesChange = (event) => {
      if (!this._didInitialSync || !event) {
        return;
      }

      if (this.onEntriesChange) {
        this.onEntriesChange(this.entries, event.changes.keys);
        return;
      }
      const { tree, metadataOnly } = this.treeModel.applyMapChanges(event.changes.keys, this.entries);
      this.onTreeChange(tree, {
        changedPaths: Array.from(event.changes.keys.keys()),
        metadataOnly,
        reset: false,
      });
    };
    this.handleEventsChange = () => {
      if (!this._didInitialSync && !this.reconnecting) {
        this.primeEventCache();
        return;
      }

      this.events.toArray().forEach((event) => {
        // The retained history can include folder moves with thousands of paths.
        if (this.seenEventIds.has(event?.id)) return;
        const normalized = normalizeWorkspaceEvent(event);
        if (!normalized) {
          return;
        }

        this.seenEventIds.add(normalized.id);
        this.onWorkspaceEvent(normalized);
      });
    };
  }

  resetDocument() {
    this.ydoc?.destroy();
    this.ydoc = new Y.Doc();
    this.entries = this.ydoc.getMap('entries');
    this.events = this.ydoc.getArray('events');
  }

  connect(wsBaseUrl = resolveWsBaseUrl()) {
    if (this.provider) {
      return;
    }

    this._didInitialSync = false;
    const meta = this.ydoc.getMap('meta');
    const provider = new WebsocketProvider(wsBaseUrl, WORKSPACE_ROOM_NAME, this.ydoc, {
      disableBc: true,
      maxBackoffTime: 5000,
      params: meta.has('documentId') ? { workspaceDocument: meta.get('documentId') } : {},
    });
    this.provider = provider;
    guardProviderConnection(provider);

    this.entries.observe(this.handleEntriesChange);
    this.events.observe(this.handleEventsChange);
    provider.on('closed', ({ code }) => {
      if (this.provider !== provider || code !== WORKSPACE_REPLACED_CLOSE_CODE) return;
      this.disconnect({ reconnecting: true });
      this.resetDocument();
      this.connect(wsBaseUrl);
    });
    provider.on('sync', (isSynced) => {
      if (!isSynced || this._didInitialSync) {
        return;
      }

      // Let y-websocket resume with its state vector while this room survives.
      const documentId = meta.get('documentId');
      if (documentId) provider.params.workspaceDocument = documentId;
      this._didInitialSync = true;
      this.reconnecting = false;
      this.primeEventCache();
      if (this.onEntriesChange) {
        this.onEntriesChange(this.entries, null);
        return;
      }
      this.onTreeChange(this.treeModel.reset(this.entries.toJSON()), {
        changedPaths: [],
        reset: true,
      });
    });
  }

  primeEventCache() {
    this.events.toArray().forEach((event) => {
      if (typeof event?.id === 'string') this.seenEventIds.add(event.id);
    });
  }

  disconnect({ reconnecting = false } = {}) {
    if (this.provider) {
      this.entries.unobserve(this.handleEntriesChange);
      this.events.unobserve(this.handleEventsChange);
      this.provider.disconnect();
      this.provider.destroy();
    }
    this.provider = null;
    this._didInitialSync = false;
    this.reconnecting = reconnecting;
    if (!reconnecting) this.seenEventIds.clear();
    this.treeModel.reset(new Map());
  }

  destroy() {
    this.disconnect();
    this.ydoc.destroy();
  }
}
