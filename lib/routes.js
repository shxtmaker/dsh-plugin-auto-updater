/**
 * Authenticated HTTP routes for `dsh-smart-updater`.
 *
 * Primary transport (DSH 0.2.2+ / 0.3.0-rc.1):
 *   `ctx.connection.fetch.register({ path: '/api/dsh-smart-updater/...', ... })`
 *   which automatically enforces DSH's Host/Origin trust & owner-Peer authentication.
 *
 * Legacy fallback (DSH 0.2.1):
 *   `ctx.webServer.register({ kind: 'exact', path, handler })`
 *   strictly guarded by `ctx.connection.admit()` / `ctx.connection.requestRejection()`
 *   AND loopback remote-address verification on all mutating POST routes.
 */
import { redactSecrets } from './state.js';

export const ROUTE_PREFIX = '/api/dsh-smart-updater';

export const ROUTES = Object.freeze({
  status: `${ROUTE_PREFIX}/status`,
  check: `${ROUTE_PREFIX}/check`,
  pluginsUpdate: `${ROUTE_PREFIX}/plugins/update`,
  pluginsForceSync: `${ROUTE_PREFIX}/plugins/force-sync`,
  pluginsDismiss: `${ROUTE_PREFIX}/plugins/dismiss`,
  pluginsSkip: `${ROUTE_PREFIX}/plugins/skip`,
  settings: `${ROUTE_PREFIX}/settings`,
});

const MAX_BODY_BYTES = 64 * 1024;

function isLoopbackAddress(addr) {
  if (!addr || typeof addr !== 'string') return false;
  const normalized = addr.replace(/^::ffff:/i, '');
  return normalized === '127.0.0.1' || normalized === '::1';
}

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

async function readFetchJson(request) {
  try {
    const text = await request.text();
    if (!text.trim()) return {};
    if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
      throw new Error('request body too large');
    }
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    if (error?.message === 'request body too large') throw error;
    return {};
  }
}

function readNodeJson(request) {
  return new Promise((resolve, reject) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      raw += chunk;
      if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('invalid json body'));
      }
    });
    request.on('error', reject);
  });
}

function sendNodeJson(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

/**
 * Pure dispatcher shared by both Fetch routes and legacy node:http routes.
 */
export function createRouteDispatcher(orchestrator) {
  return async function dispatch(routeKey, method, body = {}) {
    try {
      switch (routeKey) {
        case 'status': {
          if (method !== 'GET') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          return { status: 200, data: { ok: true, ...(await orchestrator.getStatus()) } };
        }
        case 'check': {
          if (method !== 'POST') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          const force = body.force !== false;
          const result = await orchestrator.runManualCheck({ force });
          return { status: 200, data: { ok: true, ...result } };
        }
        case 'pluginsUpdate': {
          if (method !== 'POST') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          const names = Array.isArray(body.names) ? body.names.filter((s) => typeof s === 'string') : undefined;
          const force = body.force === true;
          const result = await orchestrator.applyPluginUpdates({ names, force });
          return { status: 200, data: { ok: true, ...result } };
        }
        case 'pluginsForceSync': {
          if (method !== 'POST') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          const result = await orchestrator.triggerForceSyncNow();
          return { status: 200, data: { ok: true, ...result } };
        }
        case 'pluginsDismiss': {
          if (method !== 'POST') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          orchestrator.pluginUpdater.dismissPrompt();
          return { status: 200, data: { ok: true, ...(await orchestrator.getStatus()) } };
        }
        case 'pluginsSkip': {
          if (method !== 'POST') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          if (body.clear === true) {
            orchestrator.pluginUpdater.clearSkipped(typeof body.name === 'string' ? body.name : undefined);
          } else {
            orchestrator.pluginUpdater.skipVersions(body.items);
          }
          return { status: 200, data: { ok: true, ...(await orchestrator.getStatus()) } };
        }
        case 'settings': {
          if (method !== 'POST') return { status: 405, data: { ok: false, error: 'Method Not Allowed' } };
          await orchestrator.updateSettings(body);
          return { status: 200, data: { ok: true, ...(await orchestrator.getStatus()) } };
        }
        default:
          return { status: 404, data: { ok: false, error: 'Not Found' } };
      }
    } catch (error) {
      return {
        status: 400,
        data: { ok: false, error: redactSecrets(error?.message ?? String(error)) },
      };
    }
  };
}

function admitLegacyRequest(ctx, request, response, isWrite) {
  const conn = ctx?.connection ?? ctx?.get?.('connection');
  if (conn) {
    if (typeof conn.admit === 'function') {
      const admission = conn.admit(request);
      if (admission && typeof admission.rejection === 'number') {
        sendNodeJson(response, admission.rejection, { ok: false, error: 'unauthorized' });
        return false;
      }
    } else if (typeof conn.requestRejection === 'function') {
      const rejection = conn.requestRejection(request);
      if (rejection !== undefined) {
        sendNodeJson(response, typeof rejection === 'number' ? rejection : 403, { ok: false, error: 'unauthorized' });
        return false;
      }
    }
  } else if (isWrite) {
    const addr = request?.socket?.remoteAddress;
    if (!isLoopbackAddress(addr)) {
      sendNodeJson(response, 403, { ok: false, error: 'loopback only' });
      return false;
    }
  }

  if (isWrite) {
    const addr = request?.socket?.remoteAddress;
    if (addr && !isLoopbackAddress(addr)) {
      sendNodeJson(response, 403, { ok: false, error: 'write operations require loopback' });
      return false;
    }
  }
  return true;
}

/**
 * Register all HTTP routes on the active DSH host context.
 */
export function registerRoutes(ctx, orchestrator, log) {
  const dispatch = createRouteDispatcher(orchestrator);

  const routeSpecs = [
    ['status', ROUTES.status, ['GET']],
    ['check', ROUTES.check, ['POST']],
    ['pluginsUpdate', ROUTES.pluginsUpdate, ['POST']],
    ['pluginsForceSync', ROUTES.pluginsForceSync, ['POST']],
    ['pluginsDismiss', ROUTES.pluginsDismiss, ['POST']],
    ['pluginsSkip', ROUTES.pluginsSkip, ['POST']],
    ['settings', ROUTES.settings, ['POST']],
  ];

  const mountOnConnectionFetch = (connCtx) => {
    const conn = connCtx?.connection ?? connCtx?.get?.('connection');
    const registerFetch = conn?.fetch?.register?.bind(conn.fetch);
    if (typeof registerFetch !== 'function') return false;

    for (const [key, path, methods] of routeSpecs) {
      connCtx.effect(
        () =>
          registerFetch({
            path,
            methods,
            requestBody: 'buffered',
            fetch: async (request) => {
              const method = String(request.method || 'GET').toUpperCase();
              let body = {};
              if (method === 'POST') {
                try {
                  body = await readFetchJson(request);
                } catch (err) {
                  return jsonResponse({ ok: false, error: redactSecrets(err?.message ?? err) }, 413);
                }
              }
              const { status, data } = await dispatch(key, method, body);
              return jsonResponse(data, status);
            },
          }),
        `dsh-smart-updater: fetch route ${path}`,
      );
    }
    log?.info?.(`registered ${routeSpecs.length} authenticated Fetch routes under ${ROUTE_PREFIX}/*`);
    return true;
  };

  const mountOnLegacyWebServer = (wsCtx) => {
    const webServer = wsCtx?.webServer ?? wsCtx?.get?.('webServer');
    if (!webServer || typeof webServer.register !== 'function') return false;

    for (const [key, path, methods] of routeSpecs) {
      const isWrite = methods.includes('POST');
      wsCtx.effect(
        () =>
          webServer.register({
            kind: 'exact',
            path,
            handler: (request, response) => {
              if (!admitLegacyRequest(wsCtx, request, response, isWrite)) return;
              const method = String(request.method || 'GET').toUpperCase();
              if (!methods.includes(method)) {
                sendNodeJson(response, 405, { ok: false, error: 'Method Not Allowed' });
                return;
              }
              const bodyPromise = method === 'POST' ? readNodeJson(request) : Promise.resolve({});
              bodyPromise
                .then((body) => dispatch(key, method, body))
                .then(({ status, data }) => sendNodeJson(response, status, data))
                .catch((err) => sendNodeJson(response, 400, { ok: false, error: redactSecrets(err?.message ?? err) }));
            },
          }),
        `dsh-smart-updater: legacy route ${path}`,
      );
    }
    log?.info?.(`registered ${routeSpecs.length} legacy WebServer routes under ${ROUTE_PREFIX}/*`);
    return true;
  };

  if (typeof ctx?.inject === 'function') {
    let mounted = false;
    ctx.inject(['connection'], (connCtx) => {
      if (mounted) return;
      mounted = mountOnConnectionFetch(connCtx);
      if (!mounted) {
        try {
          connCtx.inject(['webServer'], (wsCtx) => {
            if (!mounted) mounted = mountOnLegacyWebServer(wsCtx);
          });
        } catch {}
      }
    });
    return true;
  }

  if (mountOnConnectionFetch(ctx)) return true;
  return mountOnLegacyWebServer(ctx);
}
