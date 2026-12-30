import { readFile } from 'node:fs/promises';
import { extname, normalize, resolve } from 'node:path';

import { jsonResponse, sendResponse, textResponse } from './http-response.js';

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function isVersionedAssetPath(pathname = '') {
  return /-[A-Za-z0-9_-]{8,}\.(?:css|js|mjs|woff2?|ttf|svg)$/u.test(pathname);
}

function getStaticCacheControl(pathname = '', extension = '') {
  if (pathname === '/' || pathname.endsWith('.html')) {
    return 'no-store';
  }

  if (pathname === '/app-config.js') {
    return 'no-store';
  }

  if (pathname.startsWith('/assets/')) {
    if (
      pathname.startsWith('/assets/vendor/modules/chunks/')
      || pathname.startsWith('/assets/js/chunks/')
      || isVersionedAssetPath(pathname)
    ) {
      return 'public, max-age=31536000, immutable';
    }

    if (extension === '.css' || extension === '.js' || extension === '.mjs') {
      return 'public, max-age=0, must-revalidate';
    }

    return 'public, max-age=300, stale-while-revalidate=3600';
  }

  return 'public, max-age=300';
}

function buildRuntimeConfig({
  agentAccess,
  auth,
  basePath,
  build,
  drawioBaseUrl,
  gitEnabled,
  hosted,
  nodeEnv,
  publicWsBaseUrl,
  search,
  structurizr,
  wikiLinkAutoCreate,
  wsBasePath,
  vaults,
  vaultDashboard,
}) {
  return `window.__COLLABMD_CONFIG__ = ${JSON.stringify({
    activeVault: vaults?.[0]?.id ?? '',
    agentAccess: {
      enabled: Boolean(agentAccess?.enabled),
      endpoint: agentAccess?.endpoint || '',
      managed: Boolean(agentAccess?.enabled && auth?.strategy !== 'none'),
    },
    auth,
    basePath,
    build,
    drawioBaseUrl,
    environment: nodeEnv,
    gitEnabled,
    hosted: {
      enabled: Boolean(hosted?.enabled),
    },
    publicWsBaseUrl,
    search,
    structurizrEnabled: Boolean(structurizr?.enabled ?? structurizr?.serverUrl),
    wikiLinkAutoCreate,
    wsBasePath,
    vaults: (vaults ?? []).map(({ id, name }) => ({ id, name: name || id })),
    vaultDashboard: Boolean(vaultDashboard && !hosted?.enabled),
  })};\n`;
}

function createStaticFileReader({ cacheEnabled = true } = {}) {
  const cache = new Map();

  return async function readStaticFile(filePath) {
    if (!cacheEnabled) {
      return { body: await readFile(filePath) };
    }

    if (!cache.has(filePath)) {
      // Each production file owns at most one Brotli and one gzip variant.
      cache.set(filePath, readFile(filePath).then((body) => ({
        body,
        compressedVariants: new Map(),
      })).catch((error) => {
        cache.delete(filePath);
        throw error;
      }));
    }

    return cache.get(filePath);
  };
}

function resolvePublicFile(publicDir, pathname) {
  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = normalize(requestedPath).replace(/^(\.\.[/\\])+/, '');
  const absolutePath = resolve(publicDir, `.${safePath}`);
  const publicRoot = publicDir.endsWith('/') ? publicDir : `${publicDir}/`;

  if (!absolutePath.startsWith(publicRoot) && absolutePath !== resolve(publicDir, 'index.html')) {
    return null;
  }

  return absolutePath;
}

export function createStaticHandler(config, authService = null, searchService = null) {
  const readStaticFile = createStaticFileReader({
    cacheEnabled: config.nodeEnv === 'production',
  });

  return async function handleStaticRequest(req, res, requestUrl) {
    if (requestUrl.pathname === '/health') {
      textResponse(req, res, 200, 'ok');
      return true;
    }

    if (requestUrl.pathname === '/app-config.js') {
      const body = buildRuntimeConfig({
        ...config,
        auth: authService?.getClientConfig?.() ?? {
          enabled: false,
          implemented: true,
          requiresLogin: false,
          strategy: 'none',
        },
        search: searchService?.getClientConfig?.() ?? config.search ?? {
          available: false,
          backend: 'ripgrep',
          minQueryLength: 2,
          unavailableReason: 'ripgrep search is unavailable',
          version: '',
        },
      });
      sendResponse(req, res, {
        body,
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/javascript; charset=utf-8',
        },
        statusCode: 200,
      });
      return true;
    }

    if (requestUrl.pathname === '/version.json') {
      jsonResponse(req, res, 200, {
        build: config.build ?? { id: '', packageVersion: '' },
      });
      return true;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      textResponse(req, res, 405, 'Method Not Allowed');
      return true;
    }

    let filePath = resolvePublicFile(config.publicDir, requestUrl.pathname);
    if (!filePath && !extname(requestUrl.pathname)) {
      filePath = resolve(config.publicDir, 'index.html');
    }

    if (!filePath) {
      textResponse(req, res, 404, 'Not Found');
      return true;
    }

    try {
      const file = await readStaticFile(filePath);
      const extension = extname(filePath);

      sendResponse(req, res, {
        ...file,
        headers: {
          'Cache-Control': getStaticCacheControl(requestUrl.pathname, extension),
          'Content-Type': CONTENT_TYPES[extension] || 'application/octet-stream',
        },
        statusCode: 200,
      });
    } catch (error) {
      if (error?.code === 'ENOENT') {
        textResponse(req, res, 404, 'Not Found');
        return true;
      }

      console.error(`[http] Failed to serve "${requestUrl.pathname}":`, error.message);
      textResponse(req, res, 500, 'Internal Server Error');
    }

    return true;
  };
}
