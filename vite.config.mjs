import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const clientAppRoot = resolve(projectRoot, 'src/client/app');
const clientDistRoot = resolve(projectRoot, 'dist/client');
const backendProxyTarget = process.env.COLLABMD_DEV_PROXY_TARGET || 'http://127.0.0.1:1234';

// Fetch the drawing runtime alongside the room client, without making its
// evaluation a prerequisite for connecting. Excalidraw also awaits English
// translations on first mount, so discover that tiny import here too.
const preloadExcalidraw = {
  name: 'preload-excalidraw',
  apply: 'build',
  transformIndexHtml(_html, { bundle, chunk }) {
    if (chunk?.name !== 'excalidrawEditor') return;
    const files = new Set();
    function visit(file) {
      if (files.has(file) || chunk.imports.includes(file)) return;
      files.add(file);
      const dependency = bundle[file];
      dependency.imports.forEach(visit);
      dependency.dynamicImports.filter((path) => /\/en-/.test(path)).forEach(visit);
    }
    chunk.dynamicImports.filter((path) => path.includes('excalidraw-runtime-')).forEach(visit);
    return [...files].map((file) => ({
      tag: 'link',
      injectTo: 'head',
      attrs: { rel: 'modulepreload', crossorigin: true, href: `./${file}` },
    }));
  },
};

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
  plugins: [preloadExcalidraw],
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
