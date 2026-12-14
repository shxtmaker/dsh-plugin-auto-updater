import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NPMMIRROR_REGISTRY,
  OFFICIAL_NPM_REGISTRY,
  buildGithubInstallSpec,
  checkDshCompatibility,
  fetchGithubPackageInfo,
  fetchNpmPackageInfo,
  parseGithubSpec,
  resolveRegistryPlan,
} from '../lib/registry.js';

test('parseGithubSpec handles shorthand, refs, pinned commits, subpaths, and git URLs', () => {
  assert.deepEqual(parseGithubSpec('github:omdsh-dev/DSH-better-sidebar'), {
    owner: 'omdsh-dev',
    repo: 'DSH-better-sidebar',
  });

  const sha = 'a'.repeat(40);
  assert.deepEqual(parseGithubSpec(`github:foo/bar#${sha}&path:packages/my-plugin`), {
    owner: 'foo',
    repo: 'bar',
    pinnedCommit: sha,
    subpath: 'packages/my-plugin',
  });

  assert.deepEqual(parseGithubSpec('git+https://github.com/foo/bar.git#main&path:sub/dir'), {
    owner: 'foo',
    repo: 'bar',
    ref: 'main',
    subpath: 'sub/dir',
  });

  const unlocked = buildGithubInstallSpec({ owner: 'foo', repo: 'bar', pinnedCommit: sha, subpath: 'packages/my-plugin' });
  assert.equal(unlocked, 'github:foo/bar#path:packages/my-plugin');
  assert.equal(buildGithubInstallSpec({ owner: 'foo', repo: 'bar', ref: 'dev' }), 'github:foo/bar#dev');
});

test('fetchNpmPackageInfo falls back to secondary registry when primary fails', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.startsWith(OFFICIAL_NPM_REGISTRY)) {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        'dist-tags': { latest: '1.4.2' },
        time: { '1.4.2': '2026-12-01T00:00:00Z' },
        versions: {
          '1.4.2': { engines: { dsh: '>=0.2.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
        },
      }),
    };
  };

  const plan = resolveRegistryPlan({ registry: 'npmjs', fallbackToOfficial: true });
  const info = await fetchNpmPackageInfo('example-plugin', { registryPlan: plan, fetchImpl: mockFetch });
  assert.equal(calls.length, 2);
  assert.equal(info.version, '1.4.2');
  assert.equal(info.registry, NPMMIRROR_REGISTRY);
  assert.equal(info.enginesDsh, '>=0.2.1');
  assert.equal(info.isBundle, true);
});

test('fetchGithubPackageInfo races jsDelivr and raw.githubusercontent.com', async () => {
  const mockFetch = async (url) => {
    if (url.includes('cdn.jsdelivr.net')) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ name: 'dsh-better-sidebar', version: '2.1.0', engines: { dsh: '>=0.2.0' } }),
    };
  };

  const info = await fetchGithubPackageInfo({ owner: 'omdsh-dev', repo: 'DSH-better-sidebar' }, { fetchImpl: mockFetch });
  assert.equal(info.sourceType, 'github');
  assert.equal(info.version, '2.1.0');
  assert.equal(info.enginesDsh, '>=0.2.0');
});

test('checkDshCompatibility evaluates engines.dsh against running core version', () => {
  assert.deepEqual(checkDshCompatibility('0.3.0-rc.1', '>=0.2.1'), { compatible: true, requirement: '>=0.2.1' });
  assert.deepEqual(checkDshCompatibility('0.2.0', '>=0.2.1'), { compatible: false, requirement: '>=0.2.1' });
  assert.deepEqual(checkDshCompatibility('0.3.0-rc.1', undefined), { compatible: true, requirement: null });
});
