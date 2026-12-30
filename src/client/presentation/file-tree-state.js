import { isImageAttachmentFilePath } from '../../domain/file-kind.js';
import { replacePathPrefix } from '../../domain/vault-paths.js';
import { normalizeVaultPathInput } from '../domain/vault-paths.js';

export function flattenTree(nodes, files = [], searchEntries = [], fileEntries = []) {
  return collectIndexes(nodes, { files, searchEntries, fileEntries });
}

function collectIndexes(nodes, indexes) {
  const { files, searchEntries, fileEntries } = indexes;
  for (const node of nodes) {
    if (!node?.path || !node?.type) {
      continue;
    }

    searchEntries?.push({
      lowerPath: String(node.path).toLowerCase(),
      name: node.name,
      path: node.path,
      type: node.type,
    });

    if (node.type !== 'directory') {
      files?.push(node.path);
      fileEntries?.push({
        mtimeMs: node.mtimeMs,
        path: node.path,
      });
      continue;
    }

    if (node.type === 'directory' && Array.isArray(node.children)) {
      collectIndexes(node.children, indexes);
    }
  }

  return indexes;
}

function findNodeByPath(nodes, pathValue) {
  for (const node of nodes ?? []) {
    if (node?.path === pathValue) {
      return node;
    }

    if (node?.type === 'directory' && Array.isArray(node.children)) {
      const nested = findNodeByPath(node.children, pathValue);
      if (nested) {
        return nested;
      }
    }
  }

  return null;
}

function countDirectoryDescendants(node) {
  let directoryCount = 0;
  let fileCount = 0;

  for (const child of node?.children ?? []) {
    if (child?.type === 'directory') {
      directoryCount += 1;
      const nestedCounts = countDirectoryDescendants(child);
      directoryCount += nestedCounts.directoryCount;
      fileCount += nestedCounts.fileCount;
      continue;
    }

    fileCount += 1;
  }

  return { directoryCount, fileCount };
}

export class FileTreeState {
  constructor() {
    this.tree = [];
    this.flatFiles = [];
    this.activeFilePath = null;
    this.expandedDirs = new Set();
    this.searchQuery = '';
  }

  setTree(tree, { metadataOnly = false } = {}) {
    // Timestamp changes only affect quick-switcher ranking.
    this.fileEntries = null;
    if (metadataOnly && tree === this.tree) return;
    this.tree = Array.isArray(tree) ? tree : [];
    this.flatFiles = collectIndexes(this.tree, { files: [] }).files;
    this.documentFiles = null;
    this.searchEntries = null;
  }

  get flatDocumentFiles() {
    this.documentFiles ??= this.flatFiles.filter((path) => !isImageAttachmentFilePath(path));
    return this.documentFiles;
  }

  get flatFileEntries() {
    this.fileEntries ??= collectIndexes(this.tree, { fileEntries: [] }).fileEntries;
    return this.fileEntries;
  }

  get flatSearchEntries() {
    this.searchEntries ??= collectIndexes(this.tree, { searchEntries: [] }).searchEntries;
    return this.searchEntries;
  }

  setSearchQuery(value) {
    this.searchQuery = String(value ?? '');
  }

  getSearchMatches() {
    const normalizedQuery = this.searchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
      return [];
    }

    return this.flatSearchEntries
      .filter((entry) => entry.type !== 'directory' && entry.lowerPath.includes(normalizedQuery))
      .map((entry) => ({
        name: entry.name,
        path: entry.path,
        type: entry.type,
      }));
  }

  getNode(pathValue) {
    return findNodeByPath(this.tree, pathValue);
  }

  getDirectoryDescendantSummary(pathValue) {
    const node = this.getNode(pathValue);
    if (!node || node.type !== 'directory') {
      return { directoryCount: 0, fileCount: 0 };
    }

    return countDirectoryDescendants(node);
  }

  setActiveFile(filePath) {
    this.activeFilePath = filePath || null;

    if (filePath) {
      this.expandDirectoryPath(filePath, { includeLeaf: false });
    }
  }

  toggleDirectory(pathValue) {
    if (this.expandedDirs.has(pathValue)) {
      this.expandedDirs.delete(pathValue);
      return false;
    }

    this.expandedDirs.add(pathValue);
    return true;
  }

  expandDirectoryPath(pathValue, { includeLeaf = true } = {}) {
    const normalized = normalizeVaultPathInput(pathValue);
    if (!normalized) {
      return;
    }

    const segments = normalized.split('/');
    const segmentCount = includeLeaf ? segments.length : Math.max(segments.length - 1, 0);
    let currentPath = '';

    for (let index = 0; index < segmentCount; index += 1) {
      currentPath = currentPath ? `${currentPath}/${segments[index]}` : segments[index];
      this.expandedDirs.add(currentPath);
    }
  }

  replaceExpandedDirectoryPrefix(oldPath, newPath) {
    const nextExpandedDirs = new Set();
    this.expandedDirs.forEach((pathValue) => {
      if (pathValue === oldPath || pathValue.startsWith(`${oldPath}/`)) {
        nextExpandedDirs.add(replacePathPrefix(pathValue, oldPath, newPath));
        return;
      }

      nextExpandedDirs.add(pathValue);
    });
    this.expandedDirs = nextExpandedDirs;
  }

  removeExpandedDirectoryPrefix(pathValue) {
    const nextExpandedDirs = new Set();
    this.expandedDirs.forEach((expandedPath) => {
      if (expandedPath === pathValue || expandedPath.startsWith(`${pathValue}/`)) {
        return;
      }

      nextExpandedDirs.add(expandedPath);
    });
    this.expandedDirs = nextExpandedDirs;
  }
}
