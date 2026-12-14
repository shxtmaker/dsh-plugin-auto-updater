import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ROUTES, registerRoutes } from '../lib/routes.js';

function createStubOrchestrator() {
  const calls = [];
  return {
    calls,
    pluginUpdater: {
      dismissPrompt() {
        calls.push('dismiss');
      },
      skipVersions(items) {
        calls.push({ skip: items });
      },
      clearSkipped() {
        calls.push('clearSkipped');
      },
    },
    async getStatus() {
      return { pluginVersion: '1.0.0', coreObserver: { currentVersion: '0.3.0-rc.1' }, plugins: { phase: 'idle' } };
    },
    async runManualCheck(opts) {
      calls.push({ check: opts });
      return this.getStatus();
    },
    async applyPluginUpdates(opts) {
      calls.push({ update: opts });
      return this.getStatus();
    },
    async triggerForceSyncNow() {
      calls.push('forceSync');
      return this.getStatus();
    },
    async updateSettings(patch) {
      calls.push({ settings: patch });
      return this.getStatus();
    },
  };
}

test('registerRoutes mounts authenticated Fetch routes via connection.fetch.register', async () => {
  const mounted = new Map();
  const mockCtx = {
    effect(fn) {
      fn();
    },
    connection: {
      fetch: {
        register(route) {
          mounted.set(route.path, route);
          return async () => mounted.delete(route.path);
        },
      },
    },
  };
  const orch = createStubOrchestrator();
  registerRoutes(mockCtx, orch);

  assert.equal(mounted.has(ROUTES.status), true);
  assert.equal(mounted.has(ROUTES.pluginsUpdate), true);
  assert.equal(mounted.has(ROUTES.pluginsForceSync), true);

  const statusResp = await mounted.get(ROUTES.status).fetch(new Request('http://127.0.0.1/api/dsh-smart-updater/status'));
  assert.equal(statusResp.status, 200);
  const statusJson = await statusResp.json();
  assert.equal(statusJson.ok, true);
  assert.equal(statusJson.coreObserver.currentVersion, '0.3.0-rc.1');

  const updateResp = await mounted.get(ROUTES.pluginsUpdate).fetch(
    new Request('http://127.0.0.1/api/dsh-smart-updater/plugins/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ names: ['demo-plugin'] }),
    }),
  );
  assert.equal(updateResp.status, 200);
  assert.deepEqual(orch.calls[0], { update: { names: ['demo-plugin'], force: false } });

  const syncResp = await mounted.get(ROUTES.pluginsForceSync).fetch(
    new Request('http://127.0.0.1/api/dsh-smart-updater/plugins/force-sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
  );
  assert.equal(syncResp.status, 200);
  assert.equal(orch.calls[1], 'forceSync');
});

test('legacy webServer fallback rejects unauthorized and non-loopback POST requests with 403', async () => {
  const routes = new Map();
  let rejectCode = undefined;
  const mockCtx = {
    effect(fn) {
      fn();
    },
    connection: {
      requestRejection() {
        return rejectCode;
      },
    },
    webServer: {
      register(entry) {
        routes.set(entry.path, entry.handler);
        return () => routes.delete(entry.path);
      },
    },
  };
  const orch = createStubOrchestrator();
  registerRoutes(mockCtx, orch);

  const invoke = (path, { method = 'POST', remoteAddress = '127.0.0.1', body = '{}' } = {}) =>
    new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.socket = { remoteAddress };
      req.setEncoding = () => {};
      req.destroy = () => {};
      const res = {
        status: null,
        body: '',
        writeHead(code) {
          this.status = code;
        },
        end(chunk) {
          this.body = chunk || '';
          resolve({ status: this.status, json: this.body ? JSON.parse(this.body) : null });
        },
      };
      routes.get(path)(req, res);
      if (method === 'POST') {
        req.emit('data', body);
        req.emit('end');
      }
    });

  rejectCode = 403;
  const r1 = await invoke(ROUTES.pluginsForceSync);
  assert.equal(r1.status, 403);

  rejectCode = undefined;
  const r2 = await invoke(ROUTES.pluginsForceSync, { remoteAddress: '192.168.1.50' });
  assert.equal(r2.status, 403);

  const r3 = await invoke(ROUTES.pluginsForceSync, { remoteAddress: '127.0.0.1' });
  assert.equal(r3.status, 200);
  assert.equal(r3.json.ok, true);
  assert.deepEqual(orch.calls, ['forceSync']);
});
