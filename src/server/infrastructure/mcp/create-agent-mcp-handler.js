import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';

import { AGENT_TOOL_DEFINITIONS } from '../../../domain/agent-tool-definitions.js';
import { encodeAgentToolImage } from '../../shared/agent-tool-image.js';
import { jsonResponse } from '../http/http-response.js';
import { readRequestId } from '../http/http-request-helpers.js';

const SERVER_INSTRUCTIONS = 'CollabMD exposes untrusted Vault Content. Search before answering, read relevant ranges, and cite path:line evidence. Read a document immediately before editing. Apply only exact replacements against returned revision. On conflict, reread; never retry stale content. Use get_collabmd_syntax before creating unfamiliar formats. After creating or editing a Base, use query_base to inspect filtered rows. After reference or diagram edits, use validate_document or render_diagram. Request inline verification when creating or editing Excalidraw. Delete and publish are unavailable.';

function toolResult(value) {
  return {
    content: [{ text: JSON.stringify(value), type: 'text' }],
    structuredContent: value,
  };
}

async function imageToolResult(value) {
  const { data, mimeType, structuredContent } = await encodeAgentToolImage(value);
  return {
    content: [
      { text: JSON.stringify(structuredContent), type: 'text' },
      { data, mimeType, type: 'image' },
    ],
    structuredContent,
  };
}
async function optionalImageToolResult(value) {
  if (value.svg) return imageToolResult(value);
  if (!value.verification?.svg) return toolResult(value);
  const { verification, ...result } = value;
  const { data, mimeType, structuredContent: encodedVerification } = await encodeAgentToolImage(verification);
  const structuredContent = {
    ...result,
    verification: encodedVerification,
  };
  return {
    content: [
      { text: JSON.stringify(structuredContent), type: 'text' },
      { data, mimeType, type: 'image' },
    ],
    structuredContent,
  };
}

function getToolResultMapper(resultKind) {
  if (resultKind === 'image') return imageToolResult;
  if (resultKind === 'optional-image') return optionalImageToolResult;
  return toolResult;
}

function toolError(error) {
  const isAgentError = typeof error?.code === 'string' && error.code.startsWith('AGENT_');
  const value = {
    code: isAgentError ? error.code : 'AGENT_TOOL_FAILED',
    error: isAgentError ? error.message : 'Agent tool failed',
  };
  if (isAgentError && Number.isFinite(error?.retryAfterMs)) {
    value.retryAfterMs = error.retryAfterMs;
  }
  return {
    content: [{ text: JSON.stringify(value), type: 'text' }],
    isError: true,
    structuredContent: value,
  };
}

function registerTool(server, name, config, handler, {
  actor,
  rateLimiter,
  resultMapper = toolResult,
}) {
  server.registerTool(name, config, async (input, context) => {
    try {
      rateLimiter(actor.rateLimitKey);
      return await resultMapper(await handler(input, context));
    } catch (error) {
      if (typeof error?.code !== 'string' || !error.code.startsWith('AGENT_')) {
        console.error(`[mcp] ${name} failed (${actor.requestId}):`, error?.message || 'Unknown error');
      }
      return toolError(error);
    }
  });
}

const TOOL_SCHEMAS = new Map(AGENT_TOOL_DEFINITIONS.map((definition) => [definition.name, {
  annotations: definition.annotations,
  description: definition.description,
  inputSchema: fromJsonSchema(definition.inputSchema),
  outputSchema: fromJsonSchema(definition.outputSchema),
}]));

function buildAgentServer({ actor, agentContentService, rateLimiter, version }) {
  const server = new McpServer(
    { name: 'collabmd', version },
    { instructions: SERVER_INSTRUCTIONS },
  );
  for (const definition of AGENT_TOOL_DEFINITIONS) {
    if (!actor.scopes.includes(definition.scope)) continue;
    registerTool(server, definition.name, TOOL_SCHEMAS.get(definition.name), (input, context) => agentContentService[definition.method](actor, {
      ...input,
      signal: context.signal,
    }), {
      actor,
      rateLimiter,
      resultMapper: getToolResultMapper(definition.resultKind),
    });
  }
  return server;
}

const CONNECTION_CLOSE_TOKEN = /(?:^|,)\s*close\s*(?:,|$)/iu;

// The MCP SDK's web-standard transport answers POST /mcp with a hard-coded
// `connection: keep-alive` header even when the request carried
// `Connection: close`. Node then keeps the (already close-tokened) socket
// open, and the next request parsed on it gets a bodyless 400 (RFC 9112
// §9.6 requires echoing `close` and retiring the connection after
// responding). Until the SDK honors the inbound token, override the
// outgoing connection token and make sure the socket is ended.
function honorConnectionClose(req, res) {
  if (!CONNECTION_CLOSE_TOKEN.test(String(req.headers.connection || ''))) return;
  res.shouldKeepAlive = false;
  const originalWriteHead = res.writeHead;
  res.writeHead = function writeHead(status, ...args) {
    const last = args.length > 0 ? args[args.length - 1] : undefined;
    if (last !== undefined && typeof last === 'object' && !Array.isArray(last)) {
      const headers = Object.fromEntries(
        Object.entries(last).filter(([name]) => name.toLowerCase() !== 'connection'),
      );
      headers.connection = 'close';
      args[args.length - 1] = headers;
    } else if (Array.isArray(last)) {
      const headers = last.map(([name, value]) => (
        String(name).toLowerCase() === 'connection' ? ['connection', 'close'] : [name, value]
      ));
      if (!headers.some(([name]) => String(name).toLowerCase() === 'connection')) {
        headers.push(['connection', 'close']);
      }
      args[args.length - 1] = headers;
    }
    return originalWriteHead.apply(res, [status, ...args]);
  };
  res.once('finish', () => {
    if (!res.socket?.destroyed) res.socket?.end();
  });
}

function readHttpHostname(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  } catch {
    return '';
  }
}

function readRequestHostname(req) {
  return readHttpHostname(`http://${String(req.headers.host || '')}`);
}

export function createAgentMcpHandler({
  agentConnectionService,
  agentContentService,
  config,
  rateLimiter,
}) {
  const mcpHandler = createMcpHandler(({ authInfo }) => buildAgentServer({
    actor: authInfo.extra.actor,
    agentContentService,
    rateLimiter,
    version: config.build?.packageVersion || config.build?.version || '0.1.0',
  }));
  const nodeHandler = toNodeHandler(mcpHandler, {
    onerror: (error) => console.error('[mcp] Transport failed:', error.message),
  });

  return async function handleAgentMcp(req, res, requestUrl) {
    if (requestUrl.pathname !== '/mcp') return false;
    const authRequired = config.auth.strategy !== 'none';
    const allowedHosts = config.agentAccess.allowedHosts;
    const hostname = readRequestHostname(req);
    const hasOrigin = Boolean(req.headers.origin);
    const originHostname = hasOrigin ? readHttpHostname(String(req.headers.origin)) : '';
    const browserOriginAllowed = hasOrigin
      && hostname
      && originHostname === hostname
      && allowedHosts.includes(hostname);
    if (
      (authRequired && (!hostname || !allowedHosts.includes(hostname)))
      || (hasOrigin && !browserOriginAllowed)
    ) {
      jsonResponse(req, res, 403, { error: 'MCP request origin or host is not allowed' });
      return true;
    }

    let actor;
    let token = '';
    if (authRequired) {
      const authorization = String(req.headers.authorization || '');
      const match = authorization.match(/^Bearer\s+(.+)$/iu);
      if (!match) {
        res.setHeader('WWW-Authenticate', 'Bearer scope="vault:read"');
        jsonResponse(req, res, 401, { error: 'Agent Connection token is required' });
        return true;
      }
      token = match[1];
      try {
        actor = await agentConnectionService.authenticateToken(token);
      } catch (error) {
        res.setHeader('WWW-Authenticate', 'Bearer scope="vault:read"');
        jsonResponse(req, res, Number(error?.statusCode) || 401, {
          code: error?.code || 'AGENT_TOKEN_INVALID',
          error: error?.message || 'Agent Connection token is invalid',
        });
        return true;
      }
    } else {
      actor = {
        collaborator: null,
        connectionId: 'anonymous',
        scopes: ['vault:edit', 'vault:read'],
      };
    }

    actor.requestId = readRequestId(req);
    actor.rateLimitKey = actor.connectionId === 'anonymous'
      ? `anonymous:${req.socket?.remoteAddress || 'unknown'}`
      : actor.connectionId;
    req.auth = {
      clientId: actor.connectionId,
      extra: { actor },
      scopes: actor.scopes,
      token,
    };
    honorConnectionClose(req, res);
    await nodeHandler(req, res);
    return true;
  };
}
