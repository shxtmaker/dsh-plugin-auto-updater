/**
 * Dual-source remote version lookup for DeepSeek Harness third-party plugins:
 *   1. npm registries (official npmjs / npmmirror / custom with automatic fallback)
 *   2. GitHub repositories (`github:owner/repo#ref&path:subdir`, HTTPS/SSH, commit SHA unlocking)
 *      via concurrent jsDelivr + raw.githubusercontent.com race
 */
import { gt, isValidSemver, satisfiesRange } from './semver.js';
import { PLUGIN_NAME, redactSecrets } from './state.js';

export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org/';
export const NPMMIRROR_REGISTRY = 'https://registry.npmmirror.com/';

/** Normalize a registry preset or URL into a trailing-slash http(s) URL. */
export function normalizeRegistryUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === 'npmjs' || trimmed === 'official') return OFFICIAL_NPM_REGISTRY;
  if (trimmed === 'npmmirror' || trimmed === 'china') return NPMMIRROR_REGISTRY;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url.href;
  } catch {
    return null;
  }
}

/** Build the ordered list of npm registries to query. */
export function resolveRegistryPlan({ registry = 'npmjs', customRegistry = '', fallbackToOfficial = true } = {}) {
  const primary = registry === 'custom'
    ? normalizeRegistryUrl(customRegistry) || OFFICIAL_NPM_REGISTRY
    : normalizeRegistryUrl(registry) || OFFICIAL_NPM_REGISTRY;

  const list = [primary];
  if (primary === OFFICIAL_NPM_REGISTRY) {
    list.push(NPMMIRROR_REGISTRY);
  } else if (fallbackToOfficial) {
    list.push(OFFICIAL_NPM_REGISTRY);
  }
  return [...new Set(list)];
}

export function encodeNpmPackageName(name) {
  return encodeURIComponent(name).replace(/^%40/i, '@');
}

/**
 * Fetch JSON with timeout and optional AbortSignal, moving any URL credentials into Basic Auth.
 */
export async function fetchJson(url, {
  timeoutMs = 12000,
  signal,
  accept = 'application/json',
  fetchImpl = globalThis.fetch,
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  timer.unref?.();
  const combinedSignal = signal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([controller.signal, signal])
    : controller.signal;

  try {
    const parsed = new URL(url);
    const headers = {
      accept,
      'user-agent': PLUGIN_NAME,
    };
    if (parsed.username || parsed.password) {
      const creds = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
      headers.authorization = `Basic ${Buffer.from(creds).toString('base64')}`;
      parsed.username = '';
      parsed.password = '';
    }
    const response = await fetchImpl(parsed.href, { headers, signal: combinedSignal });
    if (!response.ok) {
      const err = new Error(`HTTP ${response.status} from ${parsed.host}`);
      err.status = response.status;
      throw err;
    }
    return await response.json();
  } catch (error) {
    if (controller.signal.aborted) {
      const err = new Error(`Request timeout (${timeoutMs}ms)`);
      err.code = 'ETIMEDOUT';
      throw err;
    }
    throw new Error(redactSecrets(error?.message ?? String(error)));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch npm packument metadata for a plugin across the registry plan.
 * Extracts `dist-tags`, latest version, `engines.dsh`, and whether it declares `dsh.bundle`.
 */
export async function fetchNpmPackageInfo(packageName, {
  registryPlan,
  includePrerelease = false,
  timeoutMs = 12000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const plan = Array.isArray(registryPlan) && registryPlan.length > 0 ? registryPlan : [OFFICIAL_NPM_REGISTRY, NPMMIRROR_REGISTRY];
  const encoded = encodeNpmPackageName(packageName);
  const errors = [];

  for (const reg of plan) {
    try {
      const url = `${reg}${encoded}`;
      const data = await fetchJson(url, {
        timeoutMs,
        fetchImpl,
        accept: 'application/json',
      });
      const distTags = data?.['dist-tags'] && typeof data['dist-tags'] === 'object' ? data['dist-tags'] : {};
      let targetVersion = typeof distTags.latest === 'string' && isValidSemver(distTags.latest)
        ? distTags.latest
        : null;

      if (includePrerelease) {
        for (const tagName of ['next', 'rc', 'beta', 'alpha']) {
          const candidate = distTags[tagName];
          if (typeof candidate === 'string' && isValidSemver(candidate)) {
            if (!targetVersion || gt(candidate, targetVersion)) {
              targetVersion = candidate;
            }
          }
        }
      }

      if (!targetVersion) {
        throw new Error('registry response missing valid dist-tags.latest');
      }

      const verManifest = data?.versions?.[targetVersion] ?? {};
      const enginesDsh = typeof verManifest?.engines?.dsh === 'string' ? verManifest.engines.dsh : undefined;
      const isBundle = verManifest?.dsh?.bundle !== undefined ? Boolean(verManifest.dsh.bundle) : null;
      const publishedAt = typeof data?.time?.[targetVersion] === 'string' ? data.time[targetVersion] : undefined;

      return {
        sourceType: 'npm',
        version: targetVersion,
        distTags,
        registry: reg,
        enginesDsh,
        isBundle,
        publishedAt,
      };
    } catch (error) {
      errors.push(`${reg}: ${redactSecrets(error?.message ?? error)}`);
    }
  }

  throw new Error(`npm lookup failed for ${packageName}: ${errors.join(' | ')}`);
}

/**
 * Parse a GitHub plugin source specification into `{ owner, repo, ref, subpath, pinnedCommit }`.
 */
export function parseGithubSpec(spec) {
  if (typeof spec !== 'string') return null;
  const trimmed = spec.trim();
  if (!trimmed) return null;

  const hashIdx = trimmed.indexOf('#');
  const rawBase = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawFragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : '';

  const cleaned = rawBase
    .trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');

  const match = /(?:^github:|^https?:\/\/github\.com\/|^git@github\.com:|^git:\/\/github\.com\/|^ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/i.exec(cleaned);
  if (!match) return null;

  const owner = match[1];
  const repo = match[2];
  let ref;
  let subpath;
  let pinnedCommit;

  if (rawFragment) {
    const parts = rawFragment.split('&').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.startsWith('path:')) {
        const cleanSub = part
          .slice(5)
          .trim()
          .replace(/\\/g, '/')
          .split('/')
          .filter((seg) => seg && seg !== '.' && seg !== '..')
          .join('/');
        if (cleanSub) subpath = cleanSub;
      } else if (/^[0-9a-f]{40}$/i.test(part)) {
        pinnedCommit = part.toLowerCase();
      } else if (!part.includes(':') && !part.includes('..') && /^[A-Za-z0-9._/-]+$/.test(part)) {
        ref = part;
      }
    }
  }

  return {
    owner,
    repo,
    ...(ref ? { ref } : {}),
    ...(subpath ? { subpath } : {}),
    ...(pinnedCommit ? { pinnedCommit } : {}),
  };
}

/** Build a clean installable `github:` spec for updating (unlocking pinned commits while preserving ref & subpath). */
export function buildGithubInstallSpec(github, commitSha = null) {
  const parts = [];
  if (commitSha && /^[0-9a-f]{40}$/i.test(commitSha)) {
    parts.push(commitSha.toLowerCase());
  } else if (github.ref) {
    parts.push(github.ref);
  }
  if (github.subpath) {
    parts.push(`path:${github.subpath}`);
  }
  const fragment = parts.length > 0 ? `#${parts.join('&')}` : '';
  return `github:${github.owner}/${github.repo}${fragment}`;
}

function encodeRefSegments(ref) {
  return ref.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

/**
 * Race jsDelivr CDN and raw.githubusercontent.com to read upstream `package.json` for a GitHub plugin.
 */
export async function fetchGithubPackageInfo(github, {
  timeoutMs = 12000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const targetRef = encodeRefSegments(github.ref || 'HEAD');
  const pkgPath = github.subpath ? `${encodeRefSegments(github.subpath)}/package.json` : 'package.json';
  const urls = [
    `https://cdn.jsdelivr.net/gh/${github.owner}/${github.repo}@${targetRef}/${pkgPath}`,
    `https://raw.githubusercontent.com/${github.owner}/${github.repo}/${targetRef}/${pkgPath}`,
  ];

  const controller = new AbortController();
  const attempts = urls.map(async (url) => {
    const data = await fetchJson(url, { timeoutMs, signal: controller.signal, fetchImpl });
    if (typeof data?.version !== 'string' || !isValidSemver(data.version)) {
      throw new Error('GitHub package.json missing valid version');
    }
    return {
      sourceType: 'github',
      version: data.version.trim(),
      enginesDsh: typeof data?.engines?.dsh === 'string' ? data.engines.dsh : undefined,
      isBundle: data?.dsh?.bundle !== undefined ? Boolean(data.dsh.bundle) : null,
      manifestUrl: url,
      github,
    };
  });

  try {
    return await Promise.any(attempts);
  } catch (error) {
    const detail = Array.isArray(error?.errors)
      ? error.errors.map((e) => e?.message ?? String(e)).join(' | ')
      : String(error?.message ?? error);
    throw new Error(`GitHub lookup failed for ${github.owner}/${github.repo}: ${redactSecrets(detail)}`);
  } finally {
    controller.abort();
  }
}

/**
 * Check whether an upstream plugin manifest is compatible with the running DSH core version.
 */
export function checkDshCompatibility(coreVersion, enginesDsh) {
  if (!coreVersion || !enginesDsh) return { compatible: true, requirement: enginesDsh ?? null };
  const ok = satisfiesRange(coreVersion, enginesDsh);
  return { compatible: ok, requirement: enginesDsh };
}
