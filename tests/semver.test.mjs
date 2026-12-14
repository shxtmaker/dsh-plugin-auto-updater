import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  gt,
  gte,
  isPrerelease,
  isValidSemver,
  parseSemver,
  prereleaseChannel,
  satisfiesRange,
} from '../lib/semver.js';

test('parseSemver parses stable, prerelease, and build metadata', () => {
  const p = parseSemver('v0.3.0-rc.1+build.42');
  assert.deepEqual(p, {
    raw: '0.3.0-rc.1+build.42',
    major: 0,
    minor: 3,
    patch: 0,
    prerelease: ['rc', 1],
    build: ['build', '42'],
  });
  assert.equal(isValidSemver('0.2.2-rc.5'), true);
  assert.equal(isValidSemver('not-a-version'), false);
  assert.equal(isPrerelease('0.3.0-rc.1'), true);
  assert.equal(isPrerelease('0.3.0'), false);
  assert.equal(prereleaseChannel('0.3.0-rc.1'), 'rc');
  assert.equal(prereleaseChannel('0.3.0'), 'stable');
});

test('compareSemver orders DSH prerelease and stable versions accurately', () => {
  const ordered = [
    '0.2.1-rc.3',
    '0.2.1',
    '0.2.2-rc.1',
    '0.2.2-rc.5',
    '0.2.2-rc.10',
    '0.2.2',
    '0.3.0-alpha.1',
    '0.3.0-beta.1',
    '0.3.0-rc.1',
    '0.3.0',
    '1.0.0',
  ];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    assert.equal(compareSemver(ordered[i], ordered[i + 1]), -1, `${ordered[i]} < ${ordered[i + 1]}`);
    assert.equal(gt(ordered[i + 1], ordered[i]), true);
    assert.equal(gt(ordered[i], ordered[i + 1]), false);
    assert.equal(gte(ordered[i], ordered[i]), true);
  }
  assert.equal(compareSemver('1.0.0+abc', '1.0.0+xyz'), 0);
});

test('satisfiesRange evaluates engines.dsh expressions', () => {
  assert.equal(satisfiesRange('0.3.0-rc.1', '>=0.2.1'), true);
  assert.equal(satisfiesRange('0.2.0', '>=0.2.1'), false);
  assert.equal(satisfiesRange('0.2.2-rc.5', '>=0.2.1 <0.3.0'), true);
  assert.equal(satisfiesRange('0.3.0-rc.1', '>=0.2.1 <0.3.0-0'), false);
  assert.equal(satisfiesRange('0.3.0-rc.1', '^0.3.0-rc.1'), true);
  assert.equal(satisfiesRange('0.4.0', '^0.3.0-rc.1'), false);
  assert.equal(satisfiesRange('0.2.5', '~0.2.1'), true);
  assert.equal(satisfiesRange('0.3.0', '~0.2.1'), false);
  assert.equal(satisfiesRange('0.2.9', '0.2.x'), true);
  assert.equal(satisfiesRange('0.3.0-rc.1', '>=0.2.1 || >=0.3.0-alpha.1'), true);
  assert.equal(satisfiesRange('0.3.0-rc.1', 'workspace:^'), false);
  assert.equal(satisfiesRange('0.3.0-rc.1', undefined), true);
});
