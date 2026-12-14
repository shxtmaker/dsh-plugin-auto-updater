/**
 * Installed plugin discovery, dual-source (npm + GitHub) version comparison,
 * interactive startup confirmation prompt, and forced post-DSH-core-upgrade plugin sync.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { findBundledTooling, readPackageJson, runCommand } from './env.js';
import {
  OFFICIAL_NPM_REGISTRY,
  buildGithubInstallSpec,
  checkDshCompatibility,
  fetchGithubPackageInfo,
  fetchNpmPackageInfo,
  normalizeRegistryUrl,
  parseGithubSpec,
  resolveRegistryPlan,
} from './registry.js';
import { gt, gte, isValidSemver } from './semver.js';
import { PLUGIN_NAME, redactSecrets } from './state.js';

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const LOCAL_SPEC_RE = /^(?:link|file|workspace|portal):/i;
const OFFICIAL_PREFIX = '@deepseek-ai/';

export function isValidPackageName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 214 && PACKAGE_NAME_RE.test(name);
}

export function isOfficialPackage(name) {
  return typeof name === 'string' && name.startsWith(OFFICIAL_PREFIX);
}

function readProfileManifest(profileDir) {
  return readPackageJson(profileDir) ?? {};
}

function readProfileDependencies(profileDir) {
  const manifest = readProfileManifest(profileDir);
  return {
    ...(manifest.optionalDependencies ?? {}),
    ...(manifest.devDependencies ?? {}),
    ...(manifest.dependencies ?? {}),
  };
}

function readInstalledVersion(profileDir, packageName) {
  const pkg = readPackageJson(join(profileDir, 'node_modules', packageName));
  if (typeof pkg?.version === 'string' && isValidSemver(pkg.version)) {
    return pkg.version.trim();
  }
  return null;
}

function captureProfileSnapshot(profileDir) {
  const pkgPath = join(profileDir, 'package.json');
  const lockPath = join(profileDir, 'pnpm-lock.yaml');
  return {
    manifest: existsSync(pkgPath) ? readFileSync(pkgPath, 'utf8') : null,
    lockfile: existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : null,
  };
}

function restoreProfileSnapshot(profileDir, snapshot) {
  try {
    if (snapshot.manifest !== null) {
      writeFileSync(join(profileDir, 'package.json'), snapshot.manifest, 'utf8');
    }
    if (snapshot.lockfile !== null) {
      writeFileSync(join(profileDir, 'pnpm-lock.yaml'), snapshot.lockfile, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

function isSupplyChainAgeError(output) {
  return /ERR_PNPM_NO_MATURE_MATCHING_VERSION|ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION|minimumReleaseAge/i.test(
    String(output ?? ''),
  );
}

function isAppliedResult(result) {
  const app = result?.application;
  return app === 'applied' || app === 'restart-required' || app === 'overridden';
}

function describeManagementResult(result) {
  if (!result || typeof result !== 'object') return '无返回结果';
  if (result.error && typeof result.error === 'object') {
    const code = result.error.code || 'unknown';
    const diag = result.error.diagnostic ? ` (${String(result.error.diagnostic).slice(0, 200)})` : '';
    return `${code}${diag}`;
  }
  const out = result.packageResult?.output;
  if (typeof out === 'string' && out.trim()) {
    return redactSecrets(out.trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 300));
  }
  return `application=${String(result.application ?? 'unknown')}`;
}

function getPluginManager(ctx) {
  if (!ctx) return null;
  if (ctx.pluginManager && typeof ctx.pluginManager.listBundles === 'function') return ctx.pluginManager;
  if (typeof ctx.get === 'function') {
    for (const key of ['pluginManager', 'plugin-manager']) {
      try {
        const svc = ctx.get(key);
        if (svc && typeof svc.listBundles === 'function') return svc;
      } catch {}
    }
  }
  return null;
}

export class PluginUpdater {
  constructor({
    ctx,
    getConfig,
    getEnv,
    state,
    log,
    fetchImpl = globalThis.fetch,
    runCommandImpl = runCommand,
  }) {
    this.ctx = ctx;
    this.getConfig = getConfig;
    this.getEnv = getEnv;
    this.state = state;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.runCommand = runCommandImpl;

    this.phase = 'idle'; // idle | checking | prompt | updating | force-syncing | done | error
    this.dismissed = false;
    this.running = false;
    this.candidates = [];
    this.updates = [];
    this.results = [];
    this.progress = null; // { current, total, activePackage, mode }
    this.syncReason = null; // 'startup' | 'manual' | 'core-upgrade' | 'interval'
    this.coreUpgradeInfo = null; // { from, to, at } when triggered by DSH core version upgrade
    this.lastError = null;
  }

  getSnapshot() {
    const persisted = this.state.data.plugins;
    return {
      phase: this.phase,
      dismissed: this.dismissed,
      running: this.running,
      syncReason: this.syncReason,
      coreUpgradeInfo: this.coreUpgradeInfo,
      lastCheckAt: persisted.lastCheckAt,
      checkedCount: persisted.checkedCount,
      updates: this.updates,
      results: this.results.length > 0 ? this.results : persisted.lastReport,
      progress: this.progress,
      skippedVersions: persisted.skippedVersions,
      lastError: this.lastError,
    };
  }

  /**
   * Discover all installed third-party plugins in the active profile.
   * Combines `ctx.pluginManager.listBundles()` with profile `package.json` for resilience.
   */
  async discoverInstalledPlugins() {
    const env = await this.getEnv();
    const profileDir = env.profileDir;
    const profileManifest = readProfileManifest(profileDir);
    const deps = readProfileDependencies(profileDir);
    const enabledBundles = new Set(
      Array.isArray(profileManifest?.dsh?.profile?.bundles) ? profileManifest.dsh.profile.bundles : [],
    );

    const pm = getPluginManager(this.ctx);
    let bundles = [];
    if (pm) {
      try {
        const listed = await pm.listBundles();
        if (Array.isArray(listed)) bundles = listed;
      } catch (error) {
        this.log.warn(`pluginManager.listBundles() failed, falling back to manifest scan: ${error?.message ?? error}`);
      }
    }

    const bundleMap = new Map();
    for (const b of bundles) {
      if (b && typeof b.name === 'string') bundleMap.set(b.name, b);
    }

    const allNames = new Set([...Object.keys(deps), ...bundleMap.keys()]);
    const discovered = [];

    for (const pkgName of allNames) {
      if (!isValidPackageName(pkgName)) continue;
      if (pkgName === PLUGIN_NAME) continue;
      if (isOfficialPackage(pkgName)) continue;

      const bundle = bundleMap.get(pkgName);
      if (bundle) {
        if (bundle.official === true) continue;
        if (bundle.installed !== true) continue;
        if (bundle.readOnlyReason !== undefined) continue;
      }

      const declaredSpec = typeof deps[pkgName] === 'string'
        ? deps[pkgName]
        : (typeof bundle?.source === 'string' ? bundle.source : '');

      // Never touch local workspace/link/file plugins
      if (LOCAL_SPEC_RE.test(declaredSpec)) continue;
      if (bundle?.source && LOCAL_SPEC_RE.test(bundle.source)) continue;

      const currentVersion = (typeof bundle?.version === 'string' && isValidSemver(bundle.version))
        ? bundle.version
        : readInstalledVersion(profileDir, pkgName);
      if (!currentVersion) continue;

      const github = parseGithubSpec(declaredSpec) || parseGithubSpec(bundle?.source);
      const sourceType = github ? 'github' : 'npm';

      if (!github && declaredSpec && /^(?:git|git\+|https?|gitlab|bitbucket|ssh):/i.test(declaredSpec)) {
        continue;
      }

      const title = this._pickDisplayTitle(bundle, pkgName);
      discovered.push({
        name: pkgName,
        title,
        currentVersion,
        enabled: bundle ? bundle.enabled !== false : enabledBundles.has(pkgName),
        sourceType,
        declaredSpec: declaredSpec || (bundle?.source ?? `${pkgName}@${currentVersion}`),
        github: github ?? undefined,
        nativeUpdateKind: bundle?.update ?? null,
        profileDir,
        profileName: env.profileName,
      });
    }

    return discovered;
  }

  _pickDisplayTitle(bundle, fallback) {
    const t = bundle?.meta?.title;
    if (typeof t === 'string' && t.trim()) return t.trim();
    if (t && typeof t === 'object') {
      return t.zh || t['zh-cn'] || t.en || fallback;
    }
    return fallback;
  }

  /**
   * Check all installed third-party plugins against their upstream sources (npm / GitHub).
   * @param {{ reason?: string, force?: boolean, ignoreSkipped?: boolean, includeSameVersionGithub?: boolean }} [options]
   */
  async checkUpdates({
    reason = 'manual',
    force = false,
    ignoreSkipped = false,
    includeSameVersionGithub = false,
  } = {}) {
    if (this.running) {
      return { busy: true, ...this.getSnapshot() };
    }
    this.running = true;
    this.phase = reason === 'core-upgrade' ? 'force-syncing' : 'checking';
    this.syncReason = reason;
    this.lastError = null;

    try {
      const config = this.getConfig();
      const env = await this.getEnv();
      const registryPlan = resolveRegistryPlan({
        registry: config.registry,
        customRegistry: config.customRegistry,
        fallbackToOfficial: config.fallbackToOfficial,
      });

      const installed = await this.discoverInstalledPlugins();
      this.candidates = installed;

      const skipped = this.state.data.plugins.skippedVersions ?? {};
      const failures = this.state.data.plugins.failures ?? {};
      const updates = [];
      const checkErrors = [];

      const concurrency = 4;
      let cursor = 0;
      const worker = async () => {
        while (cursor < installed.length) {
          const item = installed[cursor++];
          if (!item) break;
          try {
            let remote;
            if (item.sourceType === 'github' && item.github) {
              remote = await fetchGithubPackageInfo(item.github, {
                timeoutMs: config.requestTimeoutMs,
                fetchImpl: this.fetchImpl,
              });
            } else {
              remote = await fetchNpmPackageInfo(item.name, {
                registryPlan,
                includePrerelease: config.includePrereleasePlugins,
                timeoutMs: config.requestTimeoutMs,
                fetchImpl: this.fetchImpl,
              });
            }

            const hasNewerVersion = gt(remote.version, item.currentVersion);
            const forceGithubHead = Boolean(
              includeSameVersionGithub &&
                item.sourceType === 'github' &&
                item.github &&
                !hasNewerVersion &&
                gte(remote.version, item.currentVersion),
            );

            if (!hasNewerVersion && !forceGithubHead) continue;

            if (!force && !ignoreSkipped && skipped[item.name] === remote.version) {
              continue;
            }

            const failRec = failures[item.name];
            if (
              !force &&
              reason !== 'manual' &&
              failRec &&
              failRec.targetVersion === remote.version &&
              Date.now() - Number(failRec.at ?? 0) < config.cooldownMs
            ) {
              continue;
            }

            const compat = checkDshCompatibility(env.coreVersion, remote.enginesDsh);
            updates.push({
              name: item.name,
              title: item.title,
              currentVersion: item.currentVersion,
              latestVersion: remote.version,
              sourceType: item.sourceType,
              declaredSpec: item.declaredSpec,
              github: item.github,
              registry: remote.registry ?? null,
              publishedAt: remote.publishedAt ?? null,
              enabled: item.enabled,
              nativeUpdateKind: item.nativeUpdateKind,
              compatible: compat.compatible,
              enginesDsh: compat.requirement,
              forcePullHead: forceGithubHead,
              profileDir: item.profileDir,
              profileName: item.profileName,
            });
          } catch (error) {
            const msg = redactSecrets(error?.message ?? String(error));
            checkErrors.push({ name: item.name, error: msg });
            this.log.warn(`plugin check failed for ${item.name}: ${msg}`);
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, installed.length)) }, () => worker()));

      updates.sort((a, b) => a.name.localeCompare(b.name));
      this.updates = updates;

      this.state.mutate((d) => {
        d.plugins.lastCheckAt = Date.now();
        d.plugins.checkedCount = installed.length;
        d.plugins.lastSyncReason = reason;
      });

      const allFailedOffline = installed.length > 0 && checkErrors.length === installed.length;
      if (updates.length > 0) {
        this.dismissed = false;
        this.phase = reason === 'core-upgrade' ? 'force-syncing' : 'prompt';
        this.log.info(
          `plugin check (${reason}): found ${updates.length} update(s) out of ${installed.length} installed plugin(s): ` +
            updates.map((u) => `${u.name} ${u.currentVersion}->${u.latestVersion}${u.forcePullHead ? ' (HEAD)' : ''}`).join(', '),
        );
      } else {
        this.phase = allFailedOffline ? 'error' : 'idle';
        if (allFailedOffline) {
          this.lastError = `无法连接上游源检查插件更新（共 ${checkErrors.length} 个失败）`;
        }
        this.log.info(`plugin check (${reason}): ${allFailedOffline ? 'all probes failed' : `all ${installed.length} plugin(s) are up to date`}`);
      }

      return {
        busy: false,
        checked: installed.length,
        updates,
        errors: checkErrors,
        allFailedOffline,
        ...this.getSnapshot(),
      };
    } catch (error) {
      this.lastError = redactSecrets(error?.message ?? String(error));
      this.phase = 'error';
      this.log.error(`plugin check (${reason}) failed: ${this.lastError}`);
      return { busy: false, error: this.lastError, allFailedOffline: true, ...this.getSnapshot() };
    } finally {
      this.running = false;
    }
  }

  /**
   * Apply updates to selected (or all discovered) plugins after user confirmation —
   * OR automatically during a post-DSH-core-upgrade forced plugin sync.
   * @param {{ names?: string[], force?: boolean, mode?: 'confirmed' | 'core-upgrade' }} [options]
   */
  async applyUpdates({ names, force = false, mode = 'confirmed' } = {}) {
    if (this.running) {
      return { busy: true, ...this.getSnapshot() };
    }

    const nameSet = Array.isArray(names) && names.length > 0 ? new Set(names) : null;
    const targets = this.updates.filter((u) => {
      if (nameSet && !nameSet.has(u.name)) return false;
      if (!force && u.compatible === false) return false;
      return true;
    });

    if (targets.length === 0) {
      this.phase = 'idle';
      return { busy: false, results: [], ...this.getSnapshot() };
    }

    this.running = true;
    this.dismissed = false;
    this.phase = mode === 'core-upgrade' ? 'force-syncing' : 'updating';
    this.results = [];
    this.lastError = null;

    try {
      const results = [];
      for (let i = 0; i < targets.length; i += 1) {
        const entry = targets[i];
        this.progress = {
          current: i + 1,
          total: targets.length,
          activePackage: entry.name,
          mode,
        };
        const outcome = await this._updateSinglePlugin(entry);
        results.push(outcome);
        this.results = [...results];

        this.state.mutate((d) => {
          if (outcome.status === 'failed') {
            d.plugins.failures[entry.name] = {
              at: Date.now(),
              targetVersion: entry.latestVersion,
              reason: outcome.reason,
            };
          } else {
            delete d.plugins.failures[entry.name];
            if (d.plugins.skippedVersions[entry.name] === entry.latestVersion) {
              delete d.plugins.skippedVersions[entry.name];
            }
          }
        });
      }

      const succeededNames = new Set(
        results.filter((r) => r.status === 'updated' || r.status === 'restart-required').map((r) => r.name),
      );
      this.updates = this.updates.filter((u) => !succeededNames.has(u.name));

      const anyFailed = results.some((r) => r.status === 'failed');
      this.phase = anyFailed && succeededNames.size === 0 ? 'error' : 'done';
      this.progress = null;

      this.state.mutate((d) => {
        d.plugins.lastReport = results;
        d.plugins.lastSyncReason = mode;
      });
      this.state.addHistory({
        type: mode === 'core-upgrade' ? 'core-upgrade-force-plugin-sync' : 'plugin-update',
        ...(this.coreUpgradeInfo && mode === 'core-upgrade'
          ? { coreFrom: this.coreUpgradeInfo.from, coreTo: this.coreUpgradeInfo.to }
          : {}),
        total: results.length,
        succeeded: succeededNames.size,
        failed: results.filter((r) => r.status === 'failed').length,
        items: results.map((r) => ({
          name: r.name,
          from: r.currentVersion,
          to: r.latestVersion,
          status: r.status,
          method: r.method,
        })),
      });

      this.log.info(`plugin update (${mode}) finished: ${succeededNames.size}/${results.length} succeeded`);
      return {
        busy: false,
        succeeded: succeededNames.size,
        failed: results.filter((r) => r.status === 'failed').length,
        results,
        ...this.getSnapshot(),
      };
    } catch (error) {
      this.lastError = redactSecrets(error?.message ?? String(error));
      this.phase = 'error';
      this.progress = null;
      this.log.error(`plugin update (${mode}) error: ${this.lastError}`);
      return { busy: false, error: this.lastError, ...this.getSnapshot() };
    } finally {
      this.running = false;
    }
  }

  /**
   * Forced plugin sync triggered after detecting that DeepSeek Harness core has updated.
   * Never modifies DSH core itself; bypasses prompt, skipped versions, and cooldowns to
   * force-pull updates for all compatible installed plugins!
   */
  async forceSyncAfterCoreUpgrade(fromCore, toCore) {
    const config = this.getConfig();
    this.coreUpgradeInfo = { from: fromCore, to: toCore, at: Date.now() };
    this.dismissed = false;
    this.log.info(
      `DSH core version upgraded (${fromCore ?? 'unknown'} -> ${toCore}); starting forced plugin pull & update`,
    );

    const checkRes = await this.checkUpdates({
      reason: 'core-upgrade',
      force: true,
      ignoreSkipped: true,
      includeSameVersionGithub: config.forcePullGithubHeadOnCoreUpgrade,
    });

    if (checkRes.busy) return { ...checkRes, shouldCommitCoreVersion: false };
    if (checkRes.allFailedOffline) {
      return { ...checkRes, shouldCommitCoreVersion: false };
    }

    const compatibleUpdates = (checkRes.updates ?? []).filter((u) => u.compatible !== false);
    if (compatibleUpdates.length === 0) {
      this.phase = 'done';
      this.results = [];
      this.log.info(`forced plugin sync after DSH core upgrade (${fromCore} -> ${toCore}): all plugins already up to date`);
      return {
        busy: false,
        synced: 0,
        failed: 0,
        shouldCommitCoreVersion: true,
        ...this.getSnapshot(),
      };
    }

    const applyRes = await this.applyUpdates({
      names: compatibleUpdates.map((u) => u.name),
      force: false,
      mode: 'core-upgrade',
    });

    return {
      ...applyRes,
      synced: applyRes.succeeded ?? 0,
      shouldCommitCoreVersion: true,
    };
  }

  /**
   * Update one plugin using the safest available strategy with automatic rollback:
   *   1. Native `pluginManager.updateBundle` (DSH 0.2.2+ / 0.3.0-rc.1) for registry bundles
   *   2. Native `pluginManager.installBundle` / `removeBundle + installBundle` for npm plugins
   *   3. Snapshot + bundled DSH CLI / pnpm (supports GitHub branch specs & `minimumReleaseAge=0` bypass)
   */
  async _updateSinglePlugin(entry) {
    const config = this.getConfig();
    const pm = getPluginManager(this.ctx);
    const registryUrl = entry.registry || normalizeRegistryUrl(config.registry) || OFFICIAL_NPM_REGISTRY;
    const baseRecord = {
      name: entry.name,
      title: entry.title,
      currentVersion: entry.currentVersion,
      latestVersion: entry.latestVersion,
      sourceType: entry.sourceType,
    };

    // Strategy 1: Native `pluginManager.updateBundle` (DSH 0.2.2+ / 0.3.0-rc.1)
    if (pm && entry.sourceType === 'npm' && typeof pm.updateBundle === 'function' && entry.nativeUpdateKind === 'registry') {
      try {
        const res = await pm.updateBundle(entry.name, entry.latestVersion, {
          registry: registryUrl,
          requestId: randomUUID(),
        });
        if (isAppliedResult(res?.result)) {
          return {
            ...baseRecord,
            status: res.result.application === 'applied' ? 'updated' : 'restart-required',
            method: 'native-updateBundle',
            restartReason: res.result.restartReason ?? null,
          };
        }
        this.log.warn(
          `native updateBundle failed for ${entry.name}: ${describeManagementResult(res?.result)}; trying fallback`,
        );
      } catch (error) {
        this.log.warn(`native updateBundle threw for ${entry.name}: ${error?.message ?? error}`);
      }
    }

    // Strategy 2: Native `installBundle` / `removeBundle + installBundle`
    if (pm && entry.sourceType === 'npm' && typeof pm.installBundle === 'function') {
      const targetSpec = `${entry.name}@${entry.latestVersion}`;
      const attempt = await this._tryNativeInstallOrReinstall(pm, entry, targetSpec, registryUrl);
      if (attempt) return { ...baseRecord, ...attempt };
    }

    // Strategy 3: Transactional snapshot + DSH CLI / pnpm install (supports GitHub branch specs & policy bypass)
    return this._updateViaPackageManager(entry, registryUrl, baseRecord);
  }

  async _tryNativeInstallOrReinstall(pm, entry, targetSpec, registryUrl) {
    try {
      const direct = await pm.installBundle(targetSpec, {
        enabled: entry.enabled,
        saveExact: true,
        registry: registryUrl,
      });
      if (isAppliedResult(direct)) {
        return {
          status: direct.application === 'applied' ? 'updated' : 'restart-required',
          method: 'native-installBundle',
          restartReason: direct.restartReason ?? null,
        };
      }
      if (direct?.error?.code !== 'already-installed' || typeof pm.removeBundle !== 'function') {
        return null;
      }

      const removed = await pm.removeBundle(entry.name);
      if (!isAppliedResult(removed)) return null;

      try {
        const reinstalled = await pm.installBundle(targetSpec, {
          enabled: entry.enabled,
          saveExact: true,
          registry: registryUrl,
        });
        if (isAppliedResult(reinstalled)) {
          return {
            status: reinstalled.application === 'applied' ? 'updated' : 'restart-required',
            method: 'native-reinstall',
            restartReason: reinstalled.restartReason ?? null,
          };
        }
      } catch {}

      let restoreMsg = '';
      try {
        const back = await pm.installBundle(`${entry.name}@${entry.currentVersion}`, {
          enabled: entry.enabled,
          saveExact: true,
          registry: registryUrl,
        });
        restoreMsg = isAppliedResult(back) ? '（已自动恢复旧版本）' : '（旧版本恢复未生效）';
      } catch {
        restoreMsg = '（旧版本恢复失败）';
      }
      return {
        status: 'failed',
        method: 'native-reinstall',
        reason: `重装 ${targetSpec} 失败${restoreMsg}`,
      };
    } catch {
      return null;
    }
  }

  async _updateViaPackageManager(entry, primaryRegistry, baseRecord) {
    const config = this.getConfig();
    const env = await this.getEnv();
    const profileDir = entry.profileDir || env.profileDir;
    const profileName = entry.profileName || env.profileName;

    if (!existsSync(join(profileDir, 'package.json'))) {
      return { ...baseRecord, status: 'failed', method: 'cli', reason: `找不到 profile 清单: ${profileDir}` };
    }

    const spec = entry.sourceType === 'github' && entry.github
      ? buildGithubInstallSpec(entry.github)
      : `${entry.name}@${entry.latestVersion}`;

    const snapshot = captureProfileSnapshot(profileDir);
    const tooling = env.tooling ?? findBundledTooling({ dshHome: env.dshHome, resourcesDir: env.resourcesDir });

    const runInstall = async (reg, bypassAge) => {
      const childEnv = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        npm_config_update_notifier: 'false',
        pnpm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
        npm_config_registry: reg,
      };
      const extraArgs = [
        '--config.update-notifier=false',
        ...(bypassAge ? ['--config.minimum-release-age=0'] : []),
      ];

      if (tooling.cliJs) {
        return this.runCommand(
          process.execPath,
          ['--expose-internals', tooling.cliJs, 'plugin', '--profile', profileName, 'add', spec, `--registry=${reg}`, ...extraArgs],
          { cwd: profileDir, env: childEnv, timeoutMs: config.installTimeoutMs },
        );
      }
      if (tooling.pnpmJs) {
        return this.runCommand(
          process.execPath,
          ['--expose-internals', tooling.pnpmJs, 'add', spec, `--registry=${reg}`, ...extraArgs],
          { cwd: profileDir, env: childEnv, timeoutMs: config.installTimeoutMs },
        );
      }
      return this.runCommand(
        'pnpm',
        ['add', spec, `--registry=${reg}`, ...extraArgs],
        { cwd: profileDir, env: childEnv, timeoutMs: config.installTimeoutMs },
      );
    };

    const runWithPolicyFallback = async (reg) => {
      const first = await runInstall(reg, false);
      if (!first.ok && !first.timedOut && isSupplyChainAgeError(`${first.stdout}\n${first.stderr}`)) {
        this.log.info(`minimumReleaseAge triggered for ${entry.name}; retrying with bypass`);
        return runInstall(reg, true);
      }
      return first;
    };

    let attempt = await runWithPolicyFallback(primaryRegistry);
    if (
      !attempt.ok &&
      !attempt.timedOut &&
      config.fallbackToOfficial &&
      normalizeRegistryUrl(primaryRegistry) !== OFFICIAL_NPM_REGISTRY
    ) {
      this.log.warn(`install from ${primaryRegistry} failed for ${entry.name}; retrying official npm registry`);
      attempt = await runWithPolicyFallback(OFFICIAL_NPM_REGISTRY);
    }

    if (!attempt.ok) {
      const rolledBack = await this._rollbackProfile(profileDir, entry, snapshot, tooling, false);
      const errDetail = redactSecrets((attempt.stderr || attempt.stdout || '安装命令失败').trim().slice(-240));
      return {
        ...baseRecord,
        status: 'failed',
        method: 'cli',
        rolledBack,
        reason: `${attempt.timedOut ? '安装超时' : errDetail}${rolledBack ? '（已回滚）' : ''}`,
      };
    }

    const installedAfter = readInstalledVersion(profileDir, entry.name);
    const minExpected = entry.forcePullHead ? entry.currentVersion : entry.latestVersion;
    if (!installedAfter || !gte(installedAfter, minExpected)) {
      const rolledBack = await this._rollbackProfile(profileDir, entry, snapshot, tooling, true);
      return {
        ...baseRecord,
        status: 'failed',
        method: 'cli',
        rolledBack,
        reason: `版本校验失败：期望 >= ${minExpected}，实际 ${installedAfter ?? '未知'}${rolledBack ? '（已回滚）' : ''}`,
      };
    }

    await this._refreshHostAfterCliInstall();
    return {
      ...baseRecord,
      latestVersion: installedAfter,
      status: 'restart-required',
      method: entry.sourceType === 'github' ? 'github-cli' : 'pnpm-cli',
      restartReason: 'cli-install',
    };
  }

  async _rollbackProfile(profileDir, entry, snapshot, tooling, forceAlign) {
    const restored = restoreProfileSnapshot(profileDir, snapshot);
    if (!restored) return false;
    if (!snapshot.lockfile) return true;
    const afterVer = readInstalledVersion(profileDir, entry.name);
    if (!forceAlign && afterVer === entry.currentVersion) return true;

    const childEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      npm_config_update_notifier: 'false',
      pnpm_config_update_notifier: 'false',
    };
    const alignArgs = [
      'install',
      '--frozen-lockfile',
      '--prefer-offline',
      '--ignore-scripts',
      '--config.update-notifier=false',
      '--config.minimum-release-age=0',
    ];
    const res = tooling?.pnpmJs
      ? await this.runCommand(process.execPath, ['--expose-internals', tooling.pnpmJs, ...alignArgs], {
          cwd: profileDir,
          env: childEnv,
          timeoutMs: 60000,
        })
      : await this.runCommand('pnpm', alignArgs, { cwd: profileDir, env: childEnv, timeoutMs: 60000 });
    return res.ok;
  }

  async _refreshHostAfterCliInstall() {
    let reconciled = false;
    try {
      const hmr = this.ctx?.get?.('hmr');
      if (hmr?.runExclusive && typeof hmr.reconcileProfile === 'function') {
        await hmr.runExclusive(() => hmr.reconcileProfile([]));
        reconciled = true;
      }
    } catch {}
    if (!reconciled) {
      try {
        const packages = this.ctx?.get?.('pluginPackages');
        if (typeof packages?.refresh === 'function') await packages.refresh();
      } catch {}
    }
    try {
      this.ctx?.emit?.('plugin-manager/changed', { reason: 'install' });
      const root = this.ctx?.root;
      if (root && root !== this.ctx && typeof root.emit === 'function') {
        root.emit('plugin-manager/changed', { reason: 'install' });
      }
    } catch {}
  }

  dismissPrompt() {
    this.dismissed = true;
    return this.getSnapshot();
  }

  skipVersions(items) {
    const map = {};
    if (Array.isArray(items)) {
      for (const item of items) {
        if (item && isValidPackageName(item.name) && isValidSemver(item.version)) {
          map[item.name] = item.version;
        }
      }
    }
    this.state.mutate((d) => {
      Object.assign(d.plugins.skippedVersions, map);
    });
    this.updates = this.updates.filter((u) => map[u.name] !== u.latestVersion);
    if (this.updates.length === 0) {
      this.phase = 'idle';
      this.dismissed = true;
    }
    return this.getSnapshot();
  }

  clearSkipped(packageName) {
    this.state.mutate((d) => {
      if (packageName) {
        delete d.plugins.skippedVersions[packageName];
      } else {
        d.plugins.skippedVersions = {};
      }
    });
    return this.getSnapshot();
  }
}
