import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginUpdater } from '../lib/plugin-updater.js';
import { RollingLog, StateStore, normalizeConfig } from '../lib/state.js';

function createTempProfile() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-plugin-updater-test-'));
  const profileDir = join(root, 'profiles', 'desktop');
  const dataDir = join(root, 'data');
  mkdirSync(join(profileDir, 'node_modules', 'demo-npm-plugin'), { recursive: true });
  mkdirSync(join(profileDir, 'node_modules', 'dsh-better-sidebar'), { recursive: true });
  mkdirSync(join(profileDir, 'node_modules', 'local-dev-plugin'), { recursive: true });

  writeFileSync(
    join(profileDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {
        'demo-npm-plugin': '^1.0.0',
        'dsh-better-sidebar': 'github:omdsh-dev/DSH-better-sidebar',
        'local-dev-plugin': 'link:../local-dev-plugin',
      },
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', 'demo-npm-plugin', 'dsh-better-sidebar', 'local-dev-plugin'],
        },
      },
    }, null, 2),
  );
  writeFileSync(join(profileDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  writeFileSync(join(profileDir, 'node_modules', 'demo-npm-plugin', 'package.json'), JSON.stringify({ name: 'demo-npm-plugin', version: '1.0.0' }));
  writeFileSync(join(profileDir, 'node_modules', 'dsh-better-sidebar', 'package.json'), JSON.stringify({ name: 'dsh-better-sidebar', version: '0.4.0' }));
  writeFileSync(join(profileDir, 'node_modules', 'local-dev-plugin', 'package.json'), JSON.stringify({ name: 'local-dev-plugin', version: '0.1.0' }));
  return { root, profileDir, dataDir };
}

test('PluginUpdater discovers npm & GitHub plugins, prompts user, and updates both on confirmation', async () => {
  const { root, profileDir, dataDir } = createTempProfile();
  try {
    const state = new StateStore(dataDir);
    state.load();
    const log = new RollingLog(dataDir, null, false);

    const nativeCalls = [];
    const mockCtx = {
      pluginManager: {
        async listBundles() {
          return [
            { name: '@deepseek-ai/dsh-base', official: true, installed: false, enabled: true, version: '0.3.0-rc.1' },
            { name: 'demo-npm-plugin', official: false, installed: true, enabled: true, version: '1.0.0', source: 'demo-npm-plugin@^1.0.0', update: 'registry' },
            { name: 'dsh-better-sidebar', official: false, installed: true, enabled: true, version: '0.4.0', source: 'github:omdsh-dev/DSH-better-sidebar' },
            { name: 'local-dev-plugin', official: false, installed: true, enabled: true, version: '0.1.0', source: 'link:../local-dev-plugin' },
          ];
        },
        async updateBundle(pkgName, ver) {
          nativeCalls.push({ pkgName, ver });
          writeFileSync(join(profileDir, 'node_modules', pkgName, 'package.json'), JSON.stringify({ name: pkgName, version: ver }));
          return { from: '1.0.0', to: ver, step: 'install', result: { application: 'applied', changed: true } };
        },
      },
      emit() {},
    };

    const mockFetch = async (url) => {
      if (url.includes('demo-npm-plugin')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            'dist-tags': { latest: '1.2.0' },
            versions: { '1.2.0': { engines: { dsh: '>=0.2.1' } } },
          }),
        };
      }
      if (url.includes('DSH-better-sidebar')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: 'dsh-better-sidebar', version: '0.5.0', engines: { dsh: '>=0.2.1' } }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const cliCommands = [];
    const mockRunCommand = async (cmd, args) => {
      cliCommands.push({ cmd, args });
      // Simulate minimumReleaseAge rejection on first try, then success on bypass!
      if (!args.includes('--config.minimum-release-age=0')) {
        return { ok: false, code: 1, stdout: '', stderr: 'ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION', timedOut: false };
      }
      writeFileSync(join(profileDir, 'node_modules', 'dsh-better-sidebar', 'package.json'), JSON.stringify({ name: 'dsh-better-sidebar', version: '0.5.0' }));
      return { ok: true, code: 0, stdout: 'Done', stderr: '', timedOut: false };
    };

    const updater = new PluginUpdater({
      ctx: mockCtx,
      getConfig: () => normalizeConfig({}),
      getEnv: async () => ({
        dshHome: root,
        platform: 'desktop',
        profileDir,
        profileName: 'desktop',
        coreVersion: '0.3.0-rc.1',
        tooling: { cliJs: null, pnpmJs: null },
      }),
      state,
      log,
      fetchImpl: mockFetch,
      runCommandImpl: mockRunCommand,
    });

    // Step 1: Startup check discovers 2 plugins (skips official + link:) and enters 'prompt'
    const check = await updater.checkUpdates({ reason: 'startup' });
    assert.equal(check.checked, 2);
    assert.equal(check.updates.length, 2);
    assert.equal(updater.phase, 'prompt');

    // Step 2: Confirm updating both
    const applied = await updater.applyUpdates({ mode: 'confirmed' });
    assert.equal(updater.phase, 'done');
    assert.equal(applied.results.length, 2);
    assert.equal(nativeCalls.length, 1);
    assert.deepEqual(nativeCalls[0], { pkgName: 'demo-npm-plugin', ver: '1.2.0' });
    // GitHub plugin used CLI with policy bypass retry!
    assert.equal(cliCommands.length, 2);
    assert.ok(cliCommands[1].args.includes('--config.minimum-release-age=0'));
    assert.equal(applied.results.find((r) => r.name === 'demo-npm-plugin').status, 'updated');
    assert.equal(applied.results.find((r) => r.name === 'dsh-better-sidebar').status, 'restart-required');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PluginUpdater rolls back profile manifest & lockfile when CLI install fails verification', async () => {
  const { root, profileDir, dataDir } = createTempProfile();
  try {
    const state = new StateStore(dataDir);
    state.load();
    const log = new RollingLog(dataDir, null, false);
    const originalPkg = readFileSync(join(profileDir, 'package.json'), 'utf8');

    const updater = new PluginUpdater({
      ctx: null,
      getConfig: () => normalizeConfig({ fallbackToOfficial: false }),
      getEnv: async () => ({
        dshHome: root,
        platform: 'cli',
        profileDir,
        profileName: 'desktop',
        coreVersion: '0.3.0-rc.1',
        tooling: { cliJs: null, pnpmJs: null },
      }),
      state,
      log,
      fetchImpl: async (url) => {
        if (url.includes('DSH-better-sidebar')) {
          return { ok: true, status: 200, json: async () => ({ name: 'dsh-better-sidebar', version: '0.6.0' }) };
        }
        return { ok: true, status: 200, json: async () => ({ 'dist-tags': { latest: '1.0.0' }, versions: {} }) };
      },
      runCommandImpl: async (_cmd, args) => {
        if (args[0] === 'add') {
          // Mutate package.json then fail to actually bump node_modules version
          writeFileSync(join(profileDir, 'package.json'), '{"corrupted":true}');
          return { ok: true, code: 0, stdout: 'installed old version', stderr: '', timedOut: false };
        }
        return { ok: true, code: 0, stdout: 'aligned', stderr: '', timedOut: false };
      },
    });

    await updater.checkUpdates({ reason: 'manual' });
    const res = await updater.applyUpdates({ names: ['dsh-better-sidebar'] });
    assert.equal(res.results[0].status, 'failed');
    assert.equal(res.results[0].rolledBack, true);
    assert.equal(readFileSync(join(profileDir, 'package.json'), 'utf8'), originalPkg);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('forceSyncAfterCoreUpgrade bypasses skipped versions & cooldowns and updates immediately', async () => {
  const { root, profileDir, dataDir } = createTempProfile();
  try {
    const state = new StateStore(dataDir);
    state.load();
    state.mutate((d) => {
      d.plugins.skippedVersions['demo-npm-plugin'] = '1.5.0';
      d.plugins.failures['demo-npm-plugin'] = { at: Date.now(), targetVersion: '1.5.0', reason: 'network' };
    });
    const log = new RollingLog(dataDir, null, false);

    const updated = [];
    const mockCtx = {
      pluginManager: {
        async listBundles() {
          return [
            { name: 'demo-npm-plugin', official: false, installed: true, enabled: true, version: '1.0.0', source: 'demo-npm-plugin@^1.0.0', update: 'registry' },
          ];
        },
        async updateBundle(pkgName, ver) {
          updated.push(`${pkgName}@${ver}`);
          return { from: '1.0.0', to: ver, step: 'install', result: { application: 'applied', changed: true } };
        },
      },
    };

    const updater = new PluginUpdater({
      ctx: mockCtx,
      getConfig: () => normalizeConfig({}),
      getEnv: async () => ({
        dshHome: root,
        platform: 'desktop',
        profileDir,
        profileName: 'desktop',
        coreVersion: '0.3.0-rc.1',
        tooling: { cliJs: null, pnpmJs: null },
      }),
      state,
      log,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ 'dist-tags': { latest: '1.5.0' }, versions: { '1.5.0': { engines: { dsh: '>=0.3.0-rc.1' } } } }),
      }),
    });

    // Normal startup check skips demo-npm-plugin because 1.5.0 is in skippedVersions
    const normal = await updater.checkUpdates({ reason: 'startup' });
    assert.equal(normal.updates.length, 0);

    // Core-upgrade forced sync ignores skippedVersions and cooldowns and immediately installs 1.5.0
    const forced = await updater.forceSyncAfterCoreUpgrade('0.2.2-rc.5', '0.3.0-rc.1');
    assert.deepEqual(updated, ['demo-npm-plugin@1.5.0']);
    assert.equal(forced.phase, 'done');
    assert.equal(state.data.plugins.skippedVersions['demo-npm-plugin'], undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PluginUpdater handles already-installed via removeBundle + installBundle and restores old version on failure', async () => {
  const { root, profileDir, dataDir } = createTempProfile();
  try {
    const state = new StateStore(dataDir);
    state.load();
    const log = new RollingLog(dataDir, null, false);

    const ops = [];
    let failReinstall = true;
    const mockCtx = {
      pluginManager: {
        async listBundles() {
          return [
            { name: 'demo-npm-plugin', official: false, installed: true, enabled: true, version: '1.0.0', source: 'demo-npm-plugin@^1.0.0' },
          ];
        },
        async installBundle(spec) {
          ops.push(`install:${spec}`);
          if (spec === 'demo-npm-plugin@1.3.0' && ops.length === 1) {
            return { application: 'failed', error: { code: 'already-installed' } };
          }
          if (spec === 'demo-npm-plugin@1.3.0' && failReinstall) {
            return { application: 'failed', error: { code: 'operation-error', diagnostic: 'network reset' } };
          }
          return { application: 'applied', changed: true };
        },
        async removeBundle(name) {
          ops.push(`remove:${name}`);
          return { application: 'applied', changed: true };
        },
      },
    };

    const updater = new PluginUpdater({
      ctx: mockCtx,
      getConfig: () => normalizeConfig({}),
      getEnv: async () => ({
        dshHome: root,
        platform: 'desktop',
        profileDir,
        profileName: 'desktop',
        coreVersion: '0.3.0-rc.1',
        tooling: { cliJs: null, pnpmJs: null },
      }),
      state,
      log,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ 'dist-tags': { latest: '1.3.0' }, versions: {} }),
      }),
    });

    await updater.checkUpdates({ reason: 'manual' });
    const res = await updater.applyUpdates({ names: ['demo-npm-plugin'] });
    assert.equal(res.results[0].status, 'failed');
    assert.match(res.results[0].reason, /已自动恢复旧版本/);
    assert.deepEqual(ops, [
      'install:demo-npm-plugin@1.3.0',
      'remove:demo-npm-plugin',
      'install:demo-npm-plugin@1.3.0',
      'install:demo-npm-plugin@1.0.0',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
