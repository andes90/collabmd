import {
  brotliCompress,
  constants as zlibConstants,
  gzip,
} from 'node:zlib';
import { pipeline } from 'node:stream/promises';

const COMPRESSIBLE_CONTENT_TYPE_PATTERN = /^(?:text\/|application\/(?:javascript|json|xml)|image\/svg\+xml)/i;
const MIN_COMPRESSIBLE_BYTES = 1024;

export const SVG_ATTACHMENT_CSP = "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox";

export function encodeContentDispositionFilename(fileName) {
  return encodeURIComponent(String(fileName ?? ''))
    .replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function createSafeAsciiFilename(fileName, fallback = 'attachment') {
  const normalized = String(fileName ?? '')
    .replace(/[^\x20-\x7E]+/g, '_')
    .replace(/["\\]/g, '_')
    .trim();
  return normalized || fallback;
}

export function createDownloadHeaders(fileName, contentType, {
  cacheControl = 'no-store',
  fallback = 'attachment',
  inline = false,
  svgCsp = false,
} = {}) {
  const headers = {
    'Cache-Control': cacheControl,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${createSafeAsciiFilename(fileName, fallback)}"; filename*=UTF-8''${encodeContentDispositionFilename(fileName)}`,
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
  };
  if (svgCsp && contentType === 'image/svg+xml') {
    headers['Content-Security-Policy'] = SVG_ATTACHMENT_CSP;
  }
  return headers;
}

export const SECURITY_HEADERS = {
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
};

export const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function appendVaryHeader(res, token) {
  const normalizedToken = String(token || '').trim();
  if (!normalizedToken) {
    return;
  }

  const existingHeader = String(res.getHeader('Vary') || '');
  const varyTokens = new Set(
    existingHeader
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  varyTokens.add(normalizedToken);
  res.setHeader('Vary', Array.from(varyTokens).join(', '));
}

function resolveCompressionEncoding(acceptEncodingHeader) {
  const weights = new Map();
  for (const item of String(acceptEncodingHeader || '').toLowerCase().split(',')) {
    const [encoding, parameter, ...rest] = item.split(';').map((part) => part.trim());
    if (!encoding) continue;
    const quality = parameter?.match(/^q\s*=\s*([01](?:\.\d{0,3})?)$/);
    const weight = parameter === undefined ? 1 : Number(quality?.[1]);
    weights.set(encoding, !rest.length && weight >= 0 && weight <= 1 ? weight : 0);
  }
  const wildcard = weights.get('*') ?? 0;
  const brotli = weights.get('br') ?? wildcard;
  const gzipWeight = weights.get('gzip') ?? wildcard;
  if (brotli > 0 && brotli >= gzipWeight) return 'br';
  return gzipWeight > 0 ? 'gzip' : null;
}

function prepareBody(req, body, contentType) {
  if (body === undefined || body === null) {
    return { body: null, encoding: null };
  }

  const bodyBuffer = Buffer.isBuffer(body)
    ? body
    : Buffer.from(String(body), 'utf8');

  if (
    bodyBuffer.byteLength < MIN_COMPRESSIBLE_BYTES
    || !COMPRESSIBLE_CONTENT_TYPE_PATTERN.test(String(contentType || ''))
  ) {
    return { body: bodyBuffer, encoding: null };
  }

  const encoding = resolveCompressionEncoding(req.headers['accept-encoding']);
  if (!encoding) {
    return { body: bodyBuffer, encoding: null };
  }

  return { body: bodyBuffer, encoding };
}

function compressBody(bodyBuffer, encoding, callback) {
  if (encoding === 'br') {
    brotliCompress(bodyBuffer, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      },
    }, callback);
    return;
  }

  gzip(bodyBuffer, { level: 6 }, callback);
}

function compressResponse(body, encoding, variants, callback) {
  if (!variants) return compressBody(body, encoding, callback);

  const cached = variants.get(encoding);
  if (Buffer.isBuffer(cached)) return callback(null, cached);
  if (cached) {
    cached.push(callback);
    return;
  }

  // Wait for one compression per variant, independent of the first connection.
  const waiting = [callback];
  variants.set(encoding, waiting);
  compressBody(body, encoding, (error, result) => {
    if (error) {
      variants.delete(encoding);
    } else {
      // Small zlib results can be views into a much larger output buffer.
      if (result.byteLength >= body.byteLength) {
        result = body;
      } else if (result.byteLength < result.buffer.byteLength) {
        const compact = Buffer.alloc(result.byteLength);
        result.copy(compact);
        result = compact;
      }
      variants.set(encoding, result);
    }
    for (const finish of waiting) finish(error, result);
  });
}

function writeResponseHead(res, statusCode, headers, bodyBuffer) {
  const responseHeaders = { ...headers };
  if (bodyBuffer) {
    responseHeaders['Content-Length'] = String(bodyBuffer.byteLength);
  }

  res.writeHead(statusCode, responseHeaders);
}

function writePreparedBody(req, res, statusCode, headers, bodyBuffer) {
  writeResponseHead(res, statusCode, headers, bodyBuffer);

  if (req.method === 'HEAD' || statusCode === 204 || statusCode === 304) {
    res.end();
    return;
  }

  res.end(bodyBuffer ?? undefined);
}

export function setHeaders(res, headers) {
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
}

export function isSameOriginWriteRequest(req, requestUrl) {
  const origin = req.headers.origin;
  if (!origin) {
    return true;
  }

  try {
    const originUrl = new URL(origin);
    return originUrl.host === requestUrl.host;
  } catch {
    return false;
  }
}

export function applyCorsHeaders(res, origin) {
  if (!origin) {
    return;
  }

  appendVaryHeader(res, 'Origin');
  setHeaders(res, {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
}

export function sendResponse(req, res, {
  body = null,
  compressedVariants = null,
  headers = {},
  statusCode = 200,
} = {}) {
  const contentType = headers['Content-Type'] || headers['content-type'] || '';
  const prepared = prepareBody(req, body, contentType);

  if (body !== null) {
    appendVaryHeader(res, 'Accept-Encoding');
  }

  if (!prepared.body || !prepared.encoding || req.method === 'HEAD' || statusCode === 204 || statusCode === 304) {
    writePreparedBody(req, res, statusCode, headers, prepared.body);
    return;
  }

  compressResponse(prepared.body, prepared.encoding, compressedVariants, (error, compressedBody) => {
    if (res.writableEnded || res.destroyed) {
      return;
    }

    if (error) {
      console.error('[http] Failed to compress response body:', error.message);
      if (!res.headersSent) {
        writePreparedBody(req, res, statusCode, headers, prepared.body);
        return;
      }
      res.destroy(error);
      return;
    }

    if (!compressedBody || compressedBody.byteLength >= prepared.body.byteLength) {
      writePreparedBody(req, res, statusCode, headers, prepared.body);
      return;
    }

    writePreparedBody(req, res, statusCode, {
      ...headers,
      'Content-Encoding': prepared.encoding,
    }, compressedBody);
  });
}

export function sendStreamResponse(req, res, {
  headers = {},
  statusCode = 200,
  stream,
} = {}) {
  writeResponseHead(res, statusCode, headers, null);

  if (!stream) {
    res.end();
    return Promise.resolve();
  }

  if (req.method === 'HEAD' || statusCode === 204 || statusCode === 304) {
    stream.destroy?.();
    res.end();
    return Promise.resolve();
  }

  return pipeline(stream, res);
}

export function jsonResponse(req, res, statusCode, data) {
  const body = JSON.stringify(data);
  sendResponse(req, res, {
    body,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
    statusCode,
  });
}

export function textResponse(req, res, statusCode, body, headers = {}) {
  sendResponse(req, res, {
    body,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...headers,
    },
    statusCode,
  });
  return true;
}
