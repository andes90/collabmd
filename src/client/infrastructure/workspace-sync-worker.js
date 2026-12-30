import { WorkspaceSyncClient } from './workspace-sync-client.js';

self.onmessage = ({ data: wsBaseUrl }) => {
  const client = new WorkspaceSyncClient({
    onEntriesChange(entries, changes) {
      // Send only fields used by the explorer, never the Yjs document or its history.
      const rows = [];
      for (const path of (changes ?? entries).keys()) {
        const entry = entries.get(path);
        rows.push(entry ? [path, entry.name, entry.type, entry.mtimeMs] : [path]);
      }
      self.postMessage({ reset: !changes, rows });
    },
    onWorkspaceEvent: (event) => self.postMessage({ event }),
  });
  client.connect(wsBaseUrl);
};
