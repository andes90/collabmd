import { resolveWsBaseUrl } from '../domain/runtime-paths.js';
import { WorkspaceSyncClient, WorkspaceTreeModel } from './workspace-sync-client.js';

export class BrowserWorkspaceSync {
  constructor(options) {
    this.options = options;
    this.provider = null;
  }

  connect() {
    if (this.provider) return;
    try {
      const worker = new Worker(new URL('./workspace-sync-worker.js', import.meta.url), { type: 'module' });
      this.provider = worker;
      const model = new WorkspaceTreeModel();
      worker.onmessage = ({ data }) => {
        if (this.provider !== worker) return;
        if (data.event) {
          this.options.onWorkspaceEvent(data.event);
          return;
        }

        const entries = new Map();
        const changes = new Map();
        for (const [path, name, type, mtimeMs] of data.rows) {
          if (type) entries.set(path, { path, name, type, mtimeMs });
          if (!data.reset) changes.set(path, { action: type ? 'update' : 'delete' });
        }
        if (data.reset) {
          this.options.onTreeChange(model.reset(entries), { changedPaths: [], reset: true });
        } else {
          const { tree, metadataOnly } = model.applyMapChanges(changes, entries);
          this.options.onTreeChange(tree, { changedPaths: [...changes.keys()], metadataOnly, reset: false });
        }
      };
      worker.onerror = () => {
        if (this.provider === worker) this.connectFallback();
      };
      worker.postMessage(resolveWsBaseUrl());
    } catch {
      this.connectFallback();
    }
  }

  connectFallback() {
    this.disconnect();
    const client = new WorkspaceSyncClient(this.options);
    this.provider = client;
    client.connect();
  }

  disconnect() {
    this.provider?.terminate?.();
    this.provider?.destroy?.();
    this.provider = null;
  }

  destroy() {
    this.disconnect();
  }
}
