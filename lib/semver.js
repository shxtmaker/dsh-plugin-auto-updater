/**
 * Zero-dependency SemVer 2.0.0 parser, comparator, and range evaluator.
 * Handles prerelease versions (e.g. 0.2.2-rc.5 < 0.3.0-alpha.1 < 0.3.0-rc.1 < 0.3.0)
 * and evaluates `engines.dsh` ranges without external packages.
 */

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

/**
 * Parse a SemVer string into structured components, or return null if invalid.
 * @param {unknown} raw
 * @returns {{ raw: string, major: number, minor: number, patch: number, prerelease: (number|string)[], build: string[] } | null}
 */
export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  const build = match[5] ? match[5].split('.') : [];
  return {
    raw: trimmed.replace(/^v/, ''),
    major,
    minor,
    patch,
    prerelease,
    build,
  };
}

/** @param {unknown} raw */
export function isValidSemver(raw) {
  return parseSemver(raw) !== null;
}

/** @param {unknown} raw */
export function isPrerelease(raw) {
  const parsed = parseSemver(raw);
  return parsed !== null && parsed.prerelease.length > 0;
}

/**
 * Extract the prerelease stream tag (e.g. 'rc', 'alpha', 'beta') or 'stable'.
 * @param {unknown} raw
 */
export function prereleaseChannel(raw) {
  const parsed = parseSemver(raw);
  if (!parsed || parsed.prerelease.length === 0) return 'stable';
  const first = parsed.prerelease[0];
  return typeof first === 'string' ? first.toLowerCase() : 'prerelease';
}

/**
 * Compare two SemVer strings according to SemVer 2.0.0 precedence.
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 * Throws if either version is invalid.
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1}
 */
export function compareSemver(a, b) {
  const left = typeof a === 'object' && a !== null ? a : parseSemver(a);
  const right = typeof b === 'object' && b !== null ? b : parseSemver(b);
  if (!left || !right) {
    throw new Error(`Invalid semver comparison: ${String(a)} vs ${String(b)}`);
  }
  if (left.major !== right.major) return left.major > right.major ? 1 : -1;
  if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
  if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;

  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;

  const maxLen = Math.max(lp.length, rp.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i >= lp.length) return -1;
    if (i >= rp.length) return 1;
    const x = lp[i];
    const y = rp[i];
    if (x === y) continue;
    const xNum = typeof x === 'number';
    const yNum = typeof y === 'number';
    if (xNum && yNum) return x > y ? 1 : -1;
    if (xNum !== yNum) return xNum ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

/** Safe strictly-greater-than check (returns false if invalid). */
export function gt(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return false;
  return compareSemver(left, right) > 0;
}

/** Safe greater-than-or-equal check (returns false if invalid). */
export function gte(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return false;
  return compareSemver(left, right) >= 0;
}

/**
 * Evaluate a single SemVer comparator token against a parsed version.
 * Supports: >=, <=, >, <, =, ^, ~, *, x/X wildcards, and exact versions.
 * Prereleases participate in ranges (matching DSH's `evaluatePluginCompatibility` behavior).
 */
function matchComparator(ver, token) {
  const trimmed = token.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'x' || trimmed === 'X') return true;

  const opMatch = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(trimmed);
  if (!opMatch) return false;
  const op = opMatch[1] || '=';
  const rawTarget = opMatch[2].trim().replace(/^v/, '');

  // Handle partial/wildcard versions like 0.2 or 0.2.x
  const parts = rawTarget.split('.');
  const isWildcard = (s) => s === undefined || s === '*' || s === 'x' || s === 'X';
  if (parts.length <= 3 && !rawTarget.includes('-') && parts.some((p) => p === '*' || p === 'x' || p === 'X')) {
    const major = isWildcard(parts[0]) ? null : Number(parts[0]);
    const minor = isWildcard(parts[1]) ? null : Number(parts[1]);
    if (major !== null && Number.isNaN(major)) return false;
    if (minor !== null && Number.isNaN(minor)) return false;
    if (major === null) return true;
    if (minor === null) return ver.major === major;
    return ver.major === major && ver.minor === minor;
  }

  let target = parseSemver(rawTarget);
  if (!target) {
    // Allow partial forms like >=0.2 or ^0.3
    const partial = /^(\d+)(?:\.(\d+))?$/.exec(rawTarget);
    if (!partial) return false;
    target = {
      raw: rawTarget,
      major: Number(partial[1]),
      minor: partial[2] !== undefined ? Number(partial[2]) : 0,
      patch: 0,
      prerelease: [],
      build: [],
    };
  }

  const cmp = compareSemver(ver, target);
  switch (op) {
    case '=':
      return cmp === 0;
    case '>':
      return cmp > 0;
    case '>=':
      return cmp >= 0;
    case '<':
      return cmp < 0;
    case '<=':
      return cmp <= 0;
    case '^': {
      if (cmp < 0) return false;
      let upper;
      if (target.major > 0) {
        upper = { major: target.major + 1, minor: 0, patch: 0, prerelease: [] };
      } else if (target.minor > 0) {
        upper = { major: 0, minor: target.minor + 1, patch: 0, prerelease: [] };
      } else {
        upper = { major: 0, minor: 0, patch: target.patch + 1, prerelease: [] };
      }
      return compareSemver(ver, upper) < 0;
    }
    case '~': {
      if (cmp < 0) return false;
      const upper = { major: target.major, minor: target.minor + 1, patch: 0, prerelease: [] };
      return compareSemver(ver, upper) < 0;
    }
    default:
      return false;
  }
}

/**
 * Test whether `version` satisfies a SemVer range expression (`||` unions, whitespace intersections, hyphen ranges).
 * Returns `true` when `range` is empty/undefined (no constraint declared).
 * @param {string} version
 * @param {string | undefined | null} range
 * @returns {boolean}
 */
export function satisfiesRange(version, range) {
  if (range === undefined || range === null || String(range).trim() === '') return true;
  const ver = parseSemver(version);
  if (!ver) return false;
  const rangeStr = String(range).trim();
  if (rangeStr === '*' || rangeStr === 'latest') return true;
  if (rangeStr.startsWith('workspace:')) return false;

  const alternatives = rangeStr.split(/\s*\|\|\s*/);
  for (const alt of alternatives) {
    const trimmedAlt = alt.trim();
    if (!trimmedAlt) continue;

    // Hyphen range: A - B
    const hyphen = /^([^\s]+)\s+-\s+([^\s]+)$/.exec(trimmedAlt);
    if (hyphen) {
      if (matchComparator(ver, `>=${hyphen[1]}`) && matchComparator(ver, `<=${hyphen[2]}`)) {
        return true;
      }
      continue;
    }

    // Normalize space between operator and version (e.g. ">= 0.2.1" -> ">=0.2.1")
    const normalized = trimmedAlt.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
    const comparators = normalized.split(/\s+/).filter(Boolean);
    if (comparators.length > 0 && comparators.every((c) => matchComparator(ver, c))) {
      return true;
    }
  }
  return false;
}
