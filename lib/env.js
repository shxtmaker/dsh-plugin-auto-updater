/**
 * DeepSeek Harness runtime environment detector & safe subprocess executor.
 *
 * Read-only detection of:
 *   - Running platform: Electron Desktop (`desktop`) vs Web/CLI (`cli`)
 *   - Authoritative running DSH core version (used to detect when DSH core itself
 *     was upgraded, triggering forced plugin updates — never mutates DSH core)
 *   - Active profile directory & name (supports both hoisted and pnpm isolated layouts)
 *   - Available bundled package-manager tooling (DSH CLI / bundled pnpm) for plugin installs
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { isValidSemver } from './semver.js';
import { redactSecrets, resolveDshHome } from './state.js';

const IS_WIN = process.platform === 'win32';
const OUTPUT_CAP = 65536;
const VERSION_RE = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/;

/** Quote one argument for Windows cmd.exe when spawning `.cmd` shims. */
export function quoteWinArg(arg) {
  const s = String(arg);
  if (!/[\s"&()^|<>%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (IS_WIN && child.pid) {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {});
      killer.unref?.();
    } else {
      child.kill('SIGKILL');
    }
  } catch {}
}

/**
 * Run a command under a hard timeout without throwing.
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {{ timeoutMs?: number, cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<{ ok: boolean, code: number | null, stdout: string, stderr: string, timedOut: boolean }>}
 */
export function runCommand(cmd, args = [], { timeoutMs = 120000, cwd, env } = {}) {
  return new Promise((resolvePromise) => {
    let child;
    try {
      if (IS_WIN && !/\.exe$/i.test(cmd)) {
        const line = [cmd, ...args].map(quoteWinArg).join(' ');
        child = spawn(line, {
          shell: true,
          cwd,
          env: env ?? process.env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        child = spawn(cmd, args, {
          shell: false,
          cwd,
          env: env ?? process.env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } catch (error) {
      resolvePromise({
        ok: false,
        code: null,
        stdout: '',
        stderr: redactSecrets(`spawn failed: ${error?.message ?? error}`),
        timedOut: false,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish({
        ok: false,
        code: null,
        stdout,
        stderr: redactSecrets((stderr || `timed out after ${timeoutMs}ms`).slice(0, 2000)),
        timedOut: true,
      });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < OUTPUT_CAP) stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < OUTPUT_CAP) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      finish({
        ok: false,
        code: null,
        stdout,
        stderr: redactSecrets(`${stderr}\n${error?.message ?? error}`.trim()),
        timedOut: false,
      });
    });
    child.on('close', (code) => {
      finish({ ok: code === 0, code, stdout, stderr, timedOut: false });
    });
  });
}

export function readPackageJson(dir) {
  try {
    const file = join(dir, 'package.json');
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Resolve the running `@deepseek-ai/dsh` CLI package manifest from `process.argv[1]`.
 */
export function resolveRunningCliDsh(entry = process.argv[1]) {
  try {
    if (!entry) return null;
    const resolved = realpathSync(resolve(entry));
    let dir = dirname(resolved);
    for (;;) {
      const candidate = readPackageJson(dir);
      if (candidate && candidate.name === '@deepseek-ai/dsh') {
        return {
          packageDir: dir,
          version: typeof candidate.version === 'string' && isValidSemver(candidate.version) ? candidate.version : null,
        };
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    return null;
  }
}

/**
 * Locate the Electron Desktop `resources` directory, if running inside (or configured for) DSH Desktop.
 */
export function findDesktopResourcesDir({
  env = process.env,
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
} = {}) {
  const candidates = [];
  if (env.DSH_SMART_UPDATER_RESOURCES_DIR) candidates.push(env.DSH_SMART_UPDATER_RESOURCES_DIR);
  if (typeof resourcesPath === 'string' && resourcesPath) candidates.push(resourcesPath);
  if (execPath) {
    const execDir = dirname(execPath);
    candidates.push(join(execDir, 'resources'));
    candidates.push(join(execDir, '..', 'Resources'));
  }
  if (IS_WIN && env.LOCALAPPDATA) {
    candidates.push(join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources'));
  }
  for (const dir of candidates) {
    if (!dir) continue;
    if (existsSync(join(dir, 'app.asar')) || existsSync(join(dir, 'runtime'))) {
      return dir;
    }
  }
  return null;
}

/**
 * Detect whether the current host is DSH Desktop (Electron) or DSH Web/CLI.
 */
export function detectPlatform({
  env = process.env,
  versions = process.versions,
  argv = process.argv,
  resourcesPath = process.resourcesPath,
  execPath = process.execPath,
} = {}) {
  const forced = String(env.DSH_SMART_UPDATER_FORCE_PLATFORM || '').trim().toLowerCase();
  if (forced === 'desktop' || forced === 'cli') return forced;
  if (versions?.electron) return 'desktop';
  if (typeof resourcesPath === 'string' && resourcesPath && existsSync(join(resourcesPath, 'app.asar'))) {
    return 'desktop';
  }
  if (Array.isArray(argv) && argv.some((a) => typeof a === 'string' && /dsh-desktop-host/i.test(a))) {
    return 'desktop';
  }
  if (execPath && /DeepSeek Harness/i.test(execPath)) return 'desktop';
  return 'cli';
}

/**
 * Resolve the active profile directory and name, handling pnpm `isolated` layouts gracefully.
 */
export function detectActiveProfile({
  env = process.env,
  dshHome = resolveDshHome(),
  pluginFileUrl = import.meta.url,
  platform = 'cli',
} = {}) {
  const explicitDir = typeof env.DSH_PROFILE_DIR === 'string' ? env.DSH_PROFILE_DIR.trim() : '';
  if (explicitDir && existsSync(join(explicitDir, 'package.json'))) {
    return {
      profileDir: explicitDir,
      profileName: (env.DSH_PROFILE || basename(explicitDir)).trim(),
      via: 'DSH_PROFILE_DIR',
    };
  }

  const profilesRoot = join(dshHome, 'profiles');
  const preferredName = typeof env.DSH_PROFILE === 'string' ? env.DSH_PROFILE.trim() : '';
  if (preferredName) {
    const dir = join(profilesRoot, preferredName);
    if (existsSync(join(dir, 'package.json'))) {
      return { profileDir: dir, profileName: preferredName, via: 'DSH_PROFILE' };
    }
  }

  // Derive from plugin's own install path (escaping `.pnpm` store in isolated mode)
  try {
    const selfPath = pluginFileUrl.startsWith('file:') ? new URL(pluginFileUrl).pathname : pluginFileUrl;
    const normalizedSelf = IS_WIN && selfPath.startsWith('/') ? selfPath.slice(1) : selfPath;
    const normProfiles = profilesRoot.replace(/\\/g, '/').toLowerCase();
    const normCurrent = normalizedSelf.replace(/\\/g, '/');
    const idx = normCurrent.toLowerCase().indexOf(`${normProfiles}/`);
    if (idx >= 0) {
      const rest = normCurrent.slice(idx + normProfiles.length + 1);
      const firstSeg = rest.split('/')[0];
      if (firstSeg && firstSeg !== 'node_modules') {
        const dir = join(profilesRoot, firstSeg);
        if (existsSync(join(dir, 'package.json'))) {
          return { profileDir: dir, profileName: firstSeg, via: 'self-path' };
        }
      }
    }
  } catch {}

  const order = platform === 'desktop' ? ['desktop', 'web', 'default'] : ['web', 'desktop', 'default'];
  for (const name of order) {
    const dir = join(profilesRoot, name);
    if (existsSync(join(dir, 'package.json'))) {
      return { profileDir: dir, profileName: name, via: 'fallback-scan' };
    }
  }

  const fallbackName = platform === 'desktop' ? 'desktop' : 'web';
  return {
    profileDir: join(profilesRoot, fallbackName),
    profileName: fallbackName,
    via: 'default',
  };
}

/**
 * Determine the currently running DeepSeek Harness core version via read-only layered fallbacks.
 */
export async function detectCurrentCoreVersion({
  platform = detectPlatform(),
  dshHome = resolveDshHome(),
  resourcesDir = null,
  dshCommand = 'dsh',
  timeoutMs = 15000,
  env = process.env,
} = {}) {
  // 0. Explicit env override or DSH_CLIENT_VERSION (set by DSH Desktop host)
  const envVer = String(env.DSH_SMART_UPDATER_CORE_VERSION || env.DSH_CLIENT_VERSION || '').trim();
  if (isValidSemver(envVer)) {
    return {
      version: envVer.replace(/^v/, ''),
      via: env.DSH_SMART_UPDATER_CORE_VERSION ? 'env-override' : 'DSH_CLIENT_VERSION',
    };
  }

  // 1. Running CLI `@deepseek-ai/dsh` manifest
  const runningCli = resolveRunningCliDsh();
  if (runningCli?.version) {
    return { version: runningCli.version, via: 'running-cli-manifest' };
  }

  // 2. Desktop app.asar manifest or primary runtime.json
  if (platform === 'desktop') {
    const resDir = resourcesDir ?? findDesktopResourcesDir({ env });
    if (resDir) {
      for (const rel of [join('app.asar', 'package.json'), join('app.asar', 'dsh', 'package.json')]) {
        try {
          const full = join(resDir, rel);
          if (existsSync(full)) {
            const manifest = JSON.parse(readFileSync(full, 'utf8'));
            if (isValidSemver(manifest?.version)) {
              return { version: manifest.version, via: 'desktop-asar' };
            }
          }
        } catch {}
      }
    }
    try {
      const runtimeJson = join(dshHome, 'dsh-runtimes', 'dsh-primary-runtime', 'runtime.json');
      if (existsSync(runtimeJson)) {
        const parsed = JSON.parse(readFileSync(runtimeJson, 'utf8'));
        if (isValidSemver(parsed?.desktopVersion)) {
          return { version: parsed.desktopVersion, via: 'desktop-runtime-json' };
        }
      }
    } catch {}
  }

  // 3. Resolve `@deepseek-ai/dsh` or `@deepseek-ai/dsh-app-boot` from current module tree
  try {
    const req = createRequire(import.meta.url);
    for (const pkg of ['@deepseek-ai/dsh/package.json', '@deepseek-ai/dsh-app-boot/package.json']) {
      try {
        const resolved = req.resolve(pkg);
        const manifest = JSON.parse(readFileSync(resolved, 'utf8'));
        if (isValidSemver(manifest?.version)) {
          return { version: manifest.version, via: `require:${pkg}` };
        }
      } catch {}
    }
  } catch {}

  // 4. `dsh --version`
  const verRes = await runCommand(dshCommand, ['--version'], { timeoutMs });
  const m = verRes.stdout.match(VERSION_RE);
  if (verRes.ok && m && isValidSemver(m[0])) {
    return { version: m[0], via: 'dsh-cli' };
  }

  // 5. Fallback: Desktop runtime.json even when platform was inferred as cli (e.g. standalone smoke script)
  try {
    const runtimeJson = join(dshHome, 'dsh-runtimes', 'dsh-primary-runtime', 'runtime.json');
    if (existsSync(runtimeJson)) {
      const parsed = JSON.parse(readFileSync(runtimeJson, 'utf8'));
      if (isValidSemver(parsed?.desktopVersion)) {
        return { version: parsed.desktopVersion, via: 'desktop-runtime-json' };
      }
    }
  } catch {}

  return { version: null, via: 'none' };
}

/**
 * Find the bundled Desktop CLI (`dsh-desktop-host/lib/cli.js`) or bundled `pnpm.mjs` for plugin installs.
 */
export function findBundledTooling({ dshHome = resolveDshHome(), resourcesDir = null, env = process.env } = {}) {
  const resDir = resourcesDir ?? findDesktopResourcesDir({ env });
  const cliCandidates = [];
  if (env.DSH_CLI_JS) cliCandidates.push(env.DSH_CLI_JS);
  if (resDir) {
    cliCandidates.push(join(resDir, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'));
  }

  const pnpmCandidates = [];
  if (env.DSH_PNPM_JS) pnpmCandidates.push(env.DSH_PNPM_JS);
  if (resDir) {
    pnpmCandidates.push(join(resDir, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'));
    pnpmCandidates.push(join(resDir, 'runtime', 'pnpm', 'bin', 'pnpm.mjs'));
  }
  pnpmCandidates.push(join(dshHome, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'));

  const cliJs = cliCandidates.find((p) => p && existsSync(p)) ?? null;
  const pnpmJs = pnpmCandidates.find((p) => p && existsSync(p)) ?? null;
  return { cliJs, pnpmJs };
}

/**
 * Full read-only runtime environment snapshot.
 */
export async function detectEnvironment(options = {}) {
  const dshHome = options.dshHome ?? resolveDshHome();
  const platform = detectPlatform(options);
  const resourcesDir = platform === 'desktop' ? findDesktopResourcesDir(options) : null;
  const profile = detectActiveProfile({ dshHome, platform, env: options.env ?? process.env });
  const core = await detectCurrentCoreVersion({
    platform,
    dshHome,
    resourcesDir,
    dshCommand: options.dshCommand,
    timeoutMs: options.timeoutMs,
    env: options.env ?? process.env,
  });
  const tooling = findBundledTooling({ dshHome, resourcesDir, env: options.env ?? process.env });

  return {
    dshHome,
    platform,
    resourcesDir,
    profileDir: profile.profileDir,
    profileName: profile.profileName,
    profileVia: profile.via,
    coreVersion: core.version,
    coreVersionVia: core.via,
    tooling,
  };
}
