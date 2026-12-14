/**
 * dsh-smart-updater — Cordis Host Entry Point.
 *
 * Capabilities:
 *  1. Automatically checks installed third-party plugins (npm + GitHub) on DSH launch,
 *     compares versions, and asks the user via an in-UI prompt before updating.
 *  2. Read-only monitors the running DeepSeek Harness core version against the last
 *     recorded core version. Whenever DSH core itself has been updated to a newer version,
 *     immediately force-pulls & updates all installed compatible plugins (never modifies DSH core).
 */
import { detectEnvironment } from './env.js';
import { PluginUpdater } from './plugin-updater.js';
import { registerRoutes } from './routes.js';
import { gt, isValidSemver } from './semver.js';
import {
  CONFIG_DEFAULTS,
  PLUGIN_NAME,
  RollingLog,
  StateStore,
  normalizeConfig,
  resolveDataDir,
} from './state.js';

export const name = PLUGIN_NAME;

let Config;
try {
  const mod = await import('@deepseek-ai/schemastery');
  const z = mod.default ?? mod;
  if (z && typeof z.object === 'function') {
    Config = z.object({
      enabled: z.boolean().default(CONFIG_DEFAULTS.enabled),
      checkPluginsOnStartup: z.boolean().default(CONFIG_DEFAULTS.checkPluginsOnStartup),
      askBeforePluginUpdate: z.boolean().default(CONFIG_DEFAULTS.askBeforePluginUpdate),
      forceUpdatePluginsOnCoreUpgrade: z.boolean().default(CONFIG_DEFAULTS.forceUpdatePluginsOnCoreUpgrade),
      forcePullGithubHeadOnCoreUpgrade: z.boolean().default(CONFIG_DEFAULTS.forcePullGithubHeadOnCoreUpgrade),
      startupDelayMs: z.number().default(CONFIG_DEFAULTS.startupDelayMs),
      checkIntervalMs: z.number().default(CONFIG_DEFAULTS.checkIntervalMs),
      registry: z.string().default(CONFIG_DEFAULTS.registry),
      customRegistry: z.string().default(CONFIG_DEFAULTS.customRegistry),
      fallbackToOfficial: z.boolean().default(CONFIG_DEFAULTS.fallbackToOfficial),
      includePrereleasePlugins: z.boolean().default(CONFIG_DEFAULTS.includePrereleasePlugins),
      cooldownMs: z.number().default(CONFIG_DEFAULTS.cooldownMs),
      requestTimeoutMs: z.number().default(CONFIG_DEFAULTS.requestTimeoutMs),
      installTimeoutMs: z.number().default(CONFIG_DEFAULTS.installTimeoutMs),
      dshCommand: z.string().default(CONFIG_DEFAULTS.dshCommand),
      logToConsole: z.boolean().default(CONFIG_DEFAULTS.logToConsole),
    });
  }
} catch {
  Config = undefined;
}

export { Config };

const EDITABLE_SETTING_KEYS = new Set([
  'enabled',
  'checkPluginsOnStartup',
  'askBeforePluginUpdate',
  'forceUpdatePluginsOnCoreUpgrade',
  'forcePullGithubHeadOnCoreUpgrade',
  'startupDelayMs',
  'checkIntervalMs',
  'registry',
  'customRegistry',
  'fallbackToOfficial',
  'includePrereleasePlugins',
]);

export class SmartUpdaterOrchestrator {
  constructor(ctx, rawConfig = {}, options = {}) {
    this.ctx = ctx;
    this.rawConfig = rawConfig;
    this.dataDir = resolveDataDir(options.dataDir);
    this.state = new StateStore(this.dataDir);
    this.state.load();

    this.envDetector = options.detectEnvironment ?? detectEnvironment;
    this._cachedEnv = null;
    this.timers = new Set();
    this.stopped = false;
    this._coreSyncActive = false;
    this.coreUpgradeDetected = null; // { from, to, detectedAt }

    const consoleLogger = ctx?.logger && typeof ctx.logger.info === 'function' ? ctx.logger : null;
    this.log = new RollingLog(this.dataDir, consoleLogger, this.getConfig().logToConsole);

    this.pluginUpdater = new PluginUpdater({
      ctx,
      getConfig: () => this.getConfig(),
      getEnv: () => this.getEnv(),
      state: this.state,
      log: this.log,
      fetchImpl: options.fetchImpl,
      runCommandImpl: options.runCommandImpl,
    });
  }

  getConfig() {
    return normalizeConfig(this.rawConfig, this.state.data.userOverrides);
  }

  async getEnv(refresh = false) {
    if (!this._cachedEnv || refresh) {
      const cfg = this.getConfig();
      this._cachedEnv = await this.envDetector({
        dshCommand: cfg.dshCommand,
        timeoutMs: cfg.requestTimeoutMs,
      });
    }
    return this._cachedEnv;
  }

  async getStatus() {
    const env = await this.getEnv();
    return {
      pluginVersion: '1.0.0',
      config: this.getConfig(),
      env: {
        platform: env.platform,
        profileName: env.profileName,
        coreVersion: env.coreVersion,
        coreVersionVia: env.coreVersionVia,
      },
      coreObserver: {
        currentVersion: env.coreVersion,
        lastKnownCoreVersion: this.state.data.lastKnownCoreVersion,
        coreUpgradeDetected: this.coreUpgradeDetected,
        lastCoreUpgrade: this.state.data.lastCoreUpgrade,
      },
      plugins: this.pluginUpdater.getSnapshot(),
      history: this.state.data.history.slice(-15).reverse(),
    };
  }

  /**
   * Read-only comparison of the running DSH core version vs `lastKnownCoreVersion`.
   */
  _evaluateCoreVersionChange(currentCoreVersion) {
    const prev = this.state.data.lastKnownCoreVersion;
    if (!currentCoreVersion || !isValidSemver(currentCoreVersion)) {
      return { upgraded: false, from: prev, to: null };
    }
    if (prev && isValidSemver(prev) && gt(currentCoreVersion, prev)) {
      this.coreUpgradeDetected = { from: prev, to: currentCoreVersion, detectedAt: Date.now() };
      this.log.info(`detected DSH core version upgrade: ${prev} -> ${currentCoreVersion}`);
      return { upgraded: true, from: prev, to: currentCoreVersion };
    }
    if (!prev) {
      this.state.mutate((d) => {
        d.lastKnownCoreVersion = currentCoreVersion;
      });
    }
    return { upgraded: false, from: prev, to: currentCoreVersion };
  }

  async start() {
    const cfg = this.getConfig();
    this.log.logToConsole = cfg.logToConsole;
    this.log.info(`starting ${PLUGIN_NAME} (enabled=${cfg.enabled})`);

    const env = await this.getEnv(true);
    const coreChange = this._evaluateCoreVersionChange(env.coreVersion);

    if (!cfg.enabled) {
      this.log.info('disabled by configuration; timers not scheduled');
      return;
    }

    // DSH core has been upgraded -> force-pull & update installed plugins automatically!
    const willRunCoreUpgradeSync = Boolean(coreChange.upgraded && cfg.forceUpdatePluginsOnCoreUpgrade);
    if (willRunCoreUpgradeSync) {
      this._coreSyncActive = true;
      const syncDelay = Math.min(cfg.startupDelayMs, 1500);
      this._scheduleTimeout(syncDelay, async () => {
        try {
          const res = await this.pluginUpdater.forceSyncAfterCoreUpgrade(coreChange.from, coreChange.to);
          if (res.shouldCommitCoreVersion) {
            this.state.mutate((d) => {
              d.lastKnownCoreVersion = coreChange.to;
              d.lastCoreUpgrade = {
                from: coreChange.from,
                to: coreChange.to,
                syncedAt: Date.now(),
                updatedCount: res.synced ?? 0,
                failedCount: res.failed ?? 0,
              };
            });
          } else {
            this.log.warn(
              `post-core-upgrade forced plugin sync could not reach upstream; keeping lastKnownCoreVersion=${coreChange.from} to retry next launch`,
            );
          }
        } finally {
          this._coreSyncActive = false;
        }
      });
    } else if (coreChange.upgraded && !cfg.forceUpdatePluginsOnCoreUpgrade) {
      // User disabled auto force sync on core upgrade; advance baseline version and fall through to normal prompt check.
      this.state.mutate((d) => {
        d.lastKnownCoreVersion = coreChange.to;
      });
    }

    // Normal startup check: detect installed plugins, compare versions, ask user before updating
    if (cfg.checkPluginsOnStartup && !willRunCoreUpgradeSync) {
      this._scheduleTimeout(cfg.startupDelayMs, async () => {
        if (this.stopped || this._coreSyncActive) return;
        const latestCfg = this.getConfig();
        if (!latestCfg.enabled || !latestCfg.checkPluginsOnStartup) return;

        const res = await this.pluginUpdater.checkUpdates({ reason: 'startup' });
        if (!latestCfg.askBeforePluginUpdate && Array.isArray(res.updates) && res.updates.length > 0) {
          await this.pluginUpdater.applyUpdates({ mode: 'confirmed' });
        }
      });
    }

    // Periodic background check
    this._armPeriodicTimer();
    this.log.info(
      `initialized on ${env.platform} (core=${env.coreVersion ?? 'unknown'}, profile=${env.profileName}, delay=${cfg.startupDelayMs}ms)`,
    );
  }

  _armPeriodicTimer() {
    this._clearTimers('interval');
    const cfg = this.getConfig();
    if (!cfg.enabled || this.stopped) return;
    const handle = setInterval(() => {
      if (this.stopped || this._coreSyncActive) return;
      const currentCfg = this.getConfig();
      if (!currentCfg.enabled || !currentCfg.checkPluginsOnStartup) return;
      void (async () => {
        const res = await this.pluginUpdater.checkUpdates({ reason: 'interval' });
        if (!currentCfg.askBeforePluginUpdate && Array.isArray(res.updates) && res.updates.length > 0) {
          await this.pluginUpdater.applyUpdates({ mode: 'confirmed' });
        }
      })().catch((e) => this.log.warn(`periodic check error: ${e?.message ?? e}`));
    }, cfg.checkIntervalMs);
    handle.unref?.();
    this.timers.add({ kind: 'interval', handle });
  }

  _scheduleTimeout(delayMs, fn) {
    const handle = setTimeout(() => {
      if (this.stopped) return;
      Promise.resolve(fn()).catch((e) => this.log.warn(`scheduled task error: ${e?.message ?? e}`));
    }, Math.max(0, delayMs));
    handle.unref?.();
    this.timers.add({ kind: 'timeout', handle });
  }

  _clearTimers(kind = null) {
    for (const item of [...this.timers]) {
      if (kind && item.kind !== kind) continue;
      if (item.kind === 'interval') clearInterval(item.handle);
      else clearTimeout(item.handle);
      this.timers.delete(item);
    }
  }

  async runManualCheck({ force = true } = {}) {
    await this.pluginUpdater.checkUpdates({
      reason: 'manual',
      force,
      ignoreSkipped: force,
    });
    return this.getStatus();
  }

  async applyPluginUpdates({ names, force = false } = {}) {
    await this.pluginUpdater.applyUpdates({ names, force, mode: 'confirmed' });
    return this.getStatus();
  }

  async triggerForceSyncNow() {
    const env = await this.getEnv();
    const from = this.coreUpgradeDetected?.from ?? this.state.data.lastKnownCoreVersion ?? env.coreVersion ?? 'unknown';
    const to = env.coreVersion ?? from;
    const res = await this.pluginUpdater.forceSyncAfterCoreUpgrade(from, to);
    if (res.shouldCommitCoreVersion && isValidSemver(to)) {
      this.state.mutate((d) => {
        d.lastKnownCoreVersion = to;
      });
    }
    return this.getStatus();
  }

  async updateSettings(patch) {
    const clean = {};
    if (patch && typeof patch === 'object') {
      for (const [k, v] of Object.entries(patch)) {
        if (EDITABLE_SETTING_KEYS.has(k)) clean[k] = v;
      }
    }
    this.state.mutate((d) => {
      d.userOverrides = { ...d.userOverrides, ...clean };
    });
    this.log.logToConsole = this.getConfig().logToConsole;
    this._armPeriodicTimer();
    return this.getStatus();
  }

  dispose() {
    if (this.stopped) return;
    this.stopped = true;
    this._clearTimers();
    this.log.info('disposed');
  }
}

export function apply(ctx, config) {
  try {
    const orchestrator = new SmartUpdaterOrchestrator(ctx, config);
    registerRoutes(ctx, orchestrator, orchestrator.log);

    if (typeof ctx?.effect === 'function') {
      ctx.effect(() => {
        void orchestrator.start().catch((e) => orchestrator.log.error(`start failed: ${e?.message ?? e}`));
        return () => orchestrator.dispose();
      }, `${PLUGIN_NAME}: lifecycle`);
    } else {
      void orchestrator.start().catch((e) => orchestrator.log.error(`start failed: ${e?.message ?? e}`));
      if (typeof ctx?.on === 'function') {
        ctx.on('dispose', () => orchestrator.dispose());
      }
    }
    return orchestrator;
  } catch (error) {
    try {
      ctx?.logger?.warn?.(`[${PLUGIN_NAME}] failed to initialize: ${error?.message ?? error}`);
    } catch {}
    return null;
  }
}
