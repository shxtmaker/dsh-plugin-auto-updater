import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SmartUpdaterOrchestrator } from '../lib/index.js';
import { StateStore } from '../lib/state.js';

function setupWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-orch-test-'));
  const profileDir = join(root, 'profiles', 'desktop');
  const dataDir = join(root, 'data');
  mkdirSync(join(profileDir, 'node_modules', 'demo-npm-plugin'), { recursive: true });
  mkdirSync(join(profileDir, 'node_modules', 'dsh-better-sidebar'), { recursive: true });
  writeFileSync(
    join(profileDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {
        'demo-npm-plugin': '^1.0.0',
        'dsh-better-sidebar': 'github:omdsh-dev/DSH-better-sidebar',
      },
    }),
  );
  writeFileSync(join(profileDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  writeFileSync(join(profileDir, 'node_modules', 'demo-npm-plugin', 'package.json'), JSON.stringify({ name: 'demo-npm-plugin', version: '1.0.0' }));
  writeFileSync(join(profileDir, 'node_modules', 'dsh-better-sidebar', 'package.json'), JSON.stringify({ name: 'dsh-better-sidebar', version: '0.35.1' }));
  return { root, profileDir, dataDir };
}

test('Normal startup (DSH core unchanged) detects plugin updates and prompts without auto-applying', async () => {
  const { root, profileDir, dataDir } = setupWorkspace();
  try {
    const seed = new StateStore(dataDir);
    seed.load();
    seed.mutate((d) => {
      d.lastKnownCoreVersion = '0.3.0-rc.1';
    });

    const applied = [];
    const mockCtx = {
      pluginManager: {
        async listBundles() {
          return [
            { name: 'demo-npm-plugin', official: false, installed: true, enabled: true, version: '1.0.0', source: 'demo-npm-plugin@^1.0.0', update: 'registry' },
          ];
        },
        async updateBundle(pkg, ver) {
          applied.push(`${pkg}@${ver}`);
          return { from: '1.0.0', to: ver, step: 'install', result: { application: 'applied', changed: true } };
        },
      },
    };

    const orch = new SmartUpdaterOrchestrator(
      mockCtx,
      { startupDelayMs: 40, askBeforePluginUpdate: true, logToConsole: false },
      {
        dataDir,
        detectEnvironment: async () => ({
          dshHome: root,
          platform: 'desktop',
          profileDir,
          profileName: 'desktop',
          coreVersion: '0.3.0-rc.1',
          coreVersionVia: 'test',
          tooling: { cliJs: null, pnpmJs: null },
        }),
        fetchImpl: async (url) => {
          if (url.includes('demo-npm-plugin')) {
            return { ok: true, status: 200, json: async () => ({ 'dist-tags': { latest: '1.2.0' }, versions: {} }) };
          }
          return { ok: true, status: 200, json: async () => ({ name: 'dsh-better-sidebar', version: '0.35.1' }) };
        },
      },
    );

    await orch.start();
    await new Promise((r) => setTimeout(r, 180));
    orch.dispose();

    // Must ask user first (phase === 'prompt') and NOT auto-apply
    assert.equal(orch.pluginUpdater.phase, 'prompt');
    assert.equal(orch.pluginUpdater.updates.length, 1);
    assert.equal(applied.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('DSH core version upgraded automatically force-updates npm plugins AND force-pulls GitHub HEAD', async () => {
  const { root, profileDir, dataDir } = setupWorkspace();
  try {
    // Previous launch ran on DSH 0.2.2-rc.5
    const seed = new StateStore(dataDir);
    seed.load();
    seed.mutate((d) => {
      d.lastKnownCoreVersion = '0.2.2-rc.5';
    });

    const nativeUpdated = [];
    const cliPulled = [];
    const mockCtx = {
      pluginManager: {
        async listBundles() {
          return [
            { name: 'demo-npm-plugin', official: false, installed: true, enabled: true, version: '1.0.0', source: 'demo-npm-plugin@^1.0.0', update: 'registry' },
            { name: 'dsh-better-sidebar', official: false, installed: true, enabled: true, version: '0.35.1', source: 'github:omdsh-dev/DSH-better-sidebar' },
          ];
        },
        async updateBundle(pkg, ver) {
          nativeUpdated.push(`${pkg}@${ver}`);
          return { from: '1.0.0', to: ver, step: 'install', result: { application: 'applied', changed: true } };
        },
      },
    };

    const orch = new SmartUpdaterOrchestrator(
      mockCtx,
      {
        startupDelayMs: 40,
        forceUpdatePluginsOnCoreUpgrade: true,
        forcePullGithubHeadOnCoreUpgrade: true,
        logToConsole: false,
      },
      {
        dataDir,
        detectEnvironment: async () => ({
          dshHome: root,
          platform: 'desktop',
          profileDir,
          profileName: 'desktop',
          coreVersion: '0.3.0-rc.1',
          coreVersionVia: 'test',
          tooling: { cliJs: null, pnpmJs: null },
        }),
        fetchImpl: async (url) => {
          if (url.includes('demo-npm-plugin')) {
            return { ok: true, status: 200, json: async () => ({ 'dist-tags': { latest: '2.0.0' }, versions: { '2.0.0': { engines: { dsh: '>=0.3.0-rc.1' } } } }) };
          }
          // Same version on GitHub, but forcePullGithubHeadOnCoreUpgrade pulls latest branch commit!
          return { ok: true, status: 200, json: async () => ({ name: 'dsh-better-sidebar', version: '0.35.1' }) };
        },
        runCommandImpl: async (cmd, args) => {
          cliPulled.push([cmd, ...args].join(' '));
          return { ok: true, code: 0, stdout: 'pulled HEAD', stderr: '', timedOut: false };
        },
      },
    );

    await orch.start();
    await new Promise((r) => setTimeout(r, 250));
    orch.dispose();

    assert.deepEqual(nativeUpdated, ['demo-npm-plugin@2.0.0']);
    assert.equal(cliPulled.length, 1);
    assert.match(cliPulled[0], /github:omdsh-dev\/DSH-better-sidebar/);
    assert.equal(orch.pluginUpdater.phase, 'done');
    assert.equal(orch.state.data.lastKnownCoreVersion, '0.3.0-rc.1');
    assert.equal(orch.state.data.lastCoreUpgrade.from, '0.2.2-rc.5');
    assert.equal(orch.state.data.lastCoreUpgrade.to, '0.3.0-rc.1');
    assert.equal(orch.state.data.lastCoreUpgrade.updatedCount, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Offline failure during post-core-upgrade forced sync retains lastKnownCoreVersion for next-launch retry', async () => {
  const { root, profileDir, dataDir } = setupWorkspace();
  try {
    const seed = new StateStore(dataDir);
    seed.load();
    seed.mutate((d) => {
      d.lastKnownCoreVersion = '0.2.2-rc.5';
    });

    const orch = new SmartUpdaterOrchestrator(
      null,
      { startupDelayMs: 40, forceUpdatePluginsOnCoreUpgrade: true, logToConsole: false },
      {
        dataDir,
        detectEnvironment: async () => ({
          dshHome: root,
          platform: 'desktop',
          profileDir,
          profileName: 'desktop',
          coreVersion: '0.3.0-rc.1',
          coreVersionVia: 'test',
          tooling: { cliJs: null, pnpmJs: null },
        }),
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED offline');
        },
      },
    );

    await orch.start();
    await new Promise((r) => setTimeout(r, 220));
    orch.dispose();

    // Must NOT advance lastKnownCoreVersion while completely offline so next launch retries!
    assert.equal(orch.state.data.lastKnownCoreVersion, '0.2.2-rc.5');
    assert.equal(orch.pluginUpdater.phase, 'error');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
