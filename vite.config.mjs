import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const clientAppRoot = resolve(projectRoot, 'src/client/app');
const clientDistRoot = resolve(projectRoot, 'dist/client');
const backendProxyTarget = process.env.COLLABMD_DEV_PROXY_TARGET || 'http://127.0.0.1:1234';
export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/',
  build: {
    emptyOutDir: true,
    reportCompressedSize: false,
    modulePreload: {
      polyfill: false,
      resolveDependencies: (filename, deps, { hostId }) => {
        // Fetch the shell's static imports alongside its entry script.
        if (hostId === 'index.html') return deps;
        // Discover the editor's static imports together, only when an editor is requested.
        if (filename.includes('editor-session-')) return deps;
        if (!/excalidraw|drawio|export/i.test(filename)) {
          return [];
        }
        return deps.filter((dep) => {
          if (/\/yjs-[^/]+\.js$/.test(dep)) {
            return false;
          }
          if (/lobby-presence|workspace-sync-client|deferred-git|deferred-preview|deferred-collab/.test(dep)) {
            return false;
          }
          if (!filename.includes('excalidraw') && /mermaid|editor-session|quick-switcher|prettier|embedpdf|preview-render-/.test(dep)) {
            return false;
          }
          return true;
        });
      },
    },
    outDir: clientDistRoot,
    rollupOptions: {
      input: {
        canvasEditor: resolve(clientAppRoot, 'canvas-editor.html'),
        drawioEditor: resolve(clientAppRoot, 'drawio-editor.html'),
        excalidrawEditor: resolve(clientAppRoot, 'excalidraw-editor.html'),
        exportDocument: resolve(clientAppRoot, 'export-document.html'),
        index: resolve(clientAppRoot, 'index.html'),
      },
      output: {
        // Avoid queuing dozens of tiny shared files on the workspace's critical path.
        // Keep dependencies shared and let Rolldown cap duplication across entries.
        codeSplitting: {
          inlineChunks: { maxSize: 16 * 1024, exclude: /node_modules/ },
        },
        assetFileNames: 'assets/[name]-[hash][extname]',
        chunkFileNames: 'assets/[name]-[hash].js',
        entryFileNames: 'assets/[name]-[hash].js',
      },
    },
  },
  publicDir: resolve(projectRoot, 'landing/assets/brand'),
  root: clientAppRoot,
  server: {
    fs: {
      allow: [projectRoot],
    },
    proxy: {
      '/api': {
        changeOrigin: true,
        target: backendProxyTarget,
      },
      '/app-config.js': {
        changeOrigin: true,
        target: backendProxyTarget,
      },
      '/health': {
        changeOrigin: true,
        target: backendProxyTarget,
      },
      '/version.json': {
        changeOrigin: true,
        target: backendProxyTarget,
      },
      '/ws': {
        changeOrigin: false,
        target: backendProxyTarget,
        ws: true,
      },
    },
  },
}));
