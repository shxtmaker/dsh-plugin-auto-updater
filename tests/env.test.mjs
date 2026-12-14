import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectActiveProfile, detectCurrentCoreVersion, detectPlatform } from '../lib/env.js';

test('detectPlatform distinguishes desktop Electron vs CLI and supports override', () => {
  assert.equal(detectPlatform({ env: { DSH_SMART_UPDATER_FORCE_PLATFORM: 'desktop' }, versions: {} }), 'desktop');
  assert.equal(detectPlatform({ env: { DSH_SMART_UPDATER_FORCE_PLATFORM: 'cli' }, versions: { electron: '44.0.0' } }), 'cli');
  assert.equal(detectPlatform({ env: {}, versions: { electron: '44.11.5' } }), 'desktop');
  assert.equal(detectPlatform({ env: {}, versions: {}, argv: ['node', 'bin.js'], execPath: 'node.exe' }), 'cli');
});

test('detectActiveProfile resolves DSH_PROFILE_DIR, DSH_PROFILE, and pnpm isolated self-path', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-env-test-'));
  try {
    const desktopDir = join(root, 'profiles', 'desktop');
    const webDir = join(root, 'profiles', 'web');
    mkdirSync(desktopDir, { recursive: true });
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(desktopDir, 'package.json'), '{"name":"dsh-profile-desktop"}');
    writeFileSync(join(webDir, 'package.json'), '{"name":"dsh-profile-web"}');

    const byEnvDir = detectActiveProfile({ env: { DSH_PROFILE_DIR: webDir }, dshHome: root });
    assert.equal(byEnvDir.profileDir, webDir);
    assert.equal(byEnvDir.profileName, 'web');

    const byEnvName = detectActiveProfile({ env: { DSH_PROFILE: 'desktop' }, dshHome: root });
    assert.equal(byEnvName.profileDir, desktopDir);
    assert.equal(byEnvName.profileName, 'desktop');

    const isolatedSelf = join(
      desktopDir,
      'node_modules',
      '.pnpm',
      'dsh-smart-updater@1.0.0',
      'node_modules',
      'dsh-smart-updater',
      'lib',
      'env.js',
    );
    const bySelf = detectActiveProfile({ env: {}, dshHome: root, pluginFileUrl: isolatedSelf, platform: 'cli' });
    assert.equal(bySelf.profileName, 'desktop');
    assert.equal(bySelf.via, 'self-path');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detectCurrentCoreVersion reads env override and desktop runtime.json', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ver-test-'));
  try {
    const runtimeDir = join(root, 'dsh-runtimes', 'dsh-primary-runtime');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(runtimeDir, 'runtime.json'), JSON.stringify({ desktopVersion: '0.2.1-rc.3' }));

    const fromRuntime = await detectCurrentCoreVersion({
      platform: 'desktop',
      dshHome: root,
      resourcesDir: join(root, 'missing-resources'),
      env: {},
    });
    assert.equal(fromRuntime.version, '0.2.1-rc.3');
    assert.equal(fromRuntime.via, 'desktop-runtime-json');

    const fromEnv = await detectCurrentCoreVersion({
      platform: 'desktop',
      dshHome: root,
      env: { DSH_SMART_UPDATER_CORE_VERSION: '0.3.0-rc.1' },
    });
    assert.equal(fromEnv.version, '0.3.0-rc.1');
    assert.equal(fromEnv.via, 'env-override');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
