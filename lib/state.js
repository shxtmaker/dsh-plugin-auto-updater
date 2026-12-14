/**
 * Atomic JSON state persistence and rolling log file under:
 *   $DSH_HOME/plugins-data/dsh-smart-updater/
 *
 * Tracks the last known DeepSeek Harness core version (read-only observation) so the
 * plugin can detect whenever DSH core has been upgraded and immediately force-pull
 * updates for all installed third-party plugins.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const PLUGIN_NAME = 'dsh-smart-updater';
export const STATE_FILE = 'state.json';
export const LOG_FILE = 'updater.log';

const MAX_LOG_BYTES = 512 * 1024;
const MAX_HISTORY_ENTRIES = 30;

export const CONFIG_DEFAULTS = Object.freeze({
  enabled: true,
  checkPluginsOnStartup: true,
  askBeforePluginUpdate: true,
  forceUpdatePluginsOnCoreUpgrade: true,
  forcePullGithubHeadOnCoreUpgrade: true,
  startupDelayMs: 4000,
  checkIntervalMs: 4 * 60 * 60 * 1000,
  registry: 'npmjs',
  customRegistry: '',
  fallbackToOfficial: true,
  includePrereleasePlugins: false,
  cooldownMs: 12 * 60 * 60 * 1000,
  requestTimeoutMs: 12000,
  installTimeoutMs: 240000,
  dshCommand: 'dsh',
  logToConsole: true,
});

export function resolveDshHome() {
  const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
  return fromEnv || join(homedir(), '.dsh');
}

export function resolveDataDir(overrideDir) {
  if (typeof overrideDir === 'string' && overrideDir.trim()) return overrideDir.trim();
  const fromEnv = typeof process.env.DSH_SMART_UPDATER_DATA_DIR === 'string'
    ? process.env.DSH_SMART_UPDATER_DATA_DIR.trim()
    : '';
  if (fromEnv) return fromEnv;
  return join(resolveDshHome(), 'plugins-data', PLUGIN_NAME);
}

/**
 * Merge raw config values over defaults with safe bounds.
 * @param {Record<string, unknown>} [raw]
 * @param {Record<string, unknown>} [overrides]
 */
export function normalizeConfig(raw = {}, overrides = {}) {
  const merged = { ...CONFIG_DEFAULTS };
  for (const source of [raw, overrides]) {
    if (!source || typeof source !== 'object') continue;
    for (const key of Object.keys(CONFIG_DEFAULTS)) {
      let val = source[key];
      if (val && typeof val === 'object' && typeof val.get === 'function') {
        try {
          val = val.get();
        } catch {
          val = undefined;
        }
      }
      if (val !== undefined && val !== null) {
        merged[key] = val;
      }
    }
  }

  merged.enabled = Boolean(merged.enabled);
  merged.checkPluginsOnStartup = Boolean(merged.checkPluginsOnStartup);
  merged.askBeforePluginUpdate = Boolean(merged.askBeforePluginUpdate);
  merged.forceUpdatePluginsOnCoreUpgrade = Boolean(merged.forceUpdatePluginsOnCoreUpgrade);
  merged.forcePullGithubHeadOnCoreUpgrade = Boolean(merged.forcePullGithubHeadOnCoreUpgrade);
  merged.fallbackToOfficial = Boolean(merged.fallbackToOfficial);
  merged.includePrereleasePlugins = Boolean(merged.includePrereleasePlugins);
  merged.logToConsole = Boolean(merged.logToConsole);

  merged.startupDelayMs = Math.min(600000, Math.max(0, Math.round(Number(merged.startupDelayMs) || 4000)));
  merged.checkIntervalMs = Math.min(7 * 24 * 3600 * 1000, Math.max(5 * 60 * 1000, Math.round(Number(merged.checkIntervalMs) || 14400000)));
  merged.cooldownMs = Math.min(7 * 24 * 3600 * 1000, Math.max(0, Math.round(Number(merged.cooldownMs) || 43200000)));
  merged.requestTimeoutMs = Math.min(60000, Math.max(2000, Math.round(Number(merged.requestTimeoutMs) || 12000)));
  merged.installTimeoutMs = Math.min(900000, Math.max(15000, Math.round(Number(merged.installTimeoutMs) || 240000)));

  merged.registry = typeof merged.registry === 'string' && merged.registry.trim()
    ? merged.registry.trim()
    : 'npmjs';
  merged.customRegistry = typeof merged.customRegistry === 'string' ? merged.customRegistry.trim() : '';
  merged.dshCommand = typeof merged.dshCommand === 'string' && merged.dshCommand.trim() ? merged.dshCommand.trim() : 'dsh';

  return merged;
}

export function createDefaultState() {
  return {
    schemaVersion: 2,
    lastKnownCoreVersion: null,
    lastCoreUpgrade: null,
    plugins: {
      lastCheckAt: null,
      checkedCount: 0,
      skippedVersions: {},
      failures: {},
      lastReport: [],
      lastSyncReason: null,
    },
    userOverrides: {},
    history: [],
  };
}

export function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    renameSync(tmpPath, filePath);
  } catch {
    writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      unlinkSync(tmpPath);
    } catch {}
  }
}

export function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export class StateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = join(dataDir, STATE_FILE);
    this.data = createDefaultState();
  }

  load() {
    const raw = readJsonSafe(this.filePath);
    const base = createDefaultState();
    if (raw && typeof raw === 'object') {
      base.lastKnownCoreVersion = typeof raw.lastKnownCoreVersion === 'string' ? raw.lastKnownCoreVersion : null;
      base.lastCoreUpgrade = raw.lastCoreUpgrade && typeof raw.lastCoreUpgrade === 'object' ? raw.lastCoreUpgrade : null;
      if (raw.plugins && typeof raw.plugins === 'object') {
        base.plugins = {
          ...base.plugins,
          ...raw.plugins,
          skippedVersions: raw.plugins.skippedVersions && typeof raw.plugins.skippedVersions === 'object'
            ? raw.plugins.skippedVersions
            : {},
          failures: raw.plugins.failures && typeof raw.plugins.failures === 'object' ? raw.plugins.failures : {},
          lastReport: Array.isArray(raw.plugins.lastReport) ? raw.plugins.lastReport : [],
        };
      }
      if (raw.userOverrides && typeof raw.userOverrides === 'object') {
        base.userOverrides = { ...raw.userOverrides };
      }
      if (Array.isArray(raw.history)) {
        base.history = raw.history.slice(-MAX_HISTORY_ENTRIES);
      }
    }
    this.data = base;
    return this.data;
  }

  save() {
    try {
      writeJsonAtomic(this.filePath, this.data);
      return true;
    } catch {
      return false;
    }
  }

  mutate(fn) {
    fn(this.data);
    this.save();
    return this.data;
  }

  addHistory(entry) {
    this.mutate((d) => {
      d.history.push({ at: Date.now(), ...entry });
      if (d.history.length > MAX_HISTORY_ENTRIES) {
        d.history = d.history.slice(-MAX_HISTORY_ENTRIES);
      }
    });
  }
}

export class RollingLog {
  constructor(dataDir, consoleLogger = null, logToConsole = true) {
    this.filePath = join(dataDir, LOG_FILE);
    this.consoleLogger = consoleLogger;
    this.logToConsole = logToConsole;
  }

  _write(level, message) {
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${redactSecrets(String(message))}\n`;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      if (existsSync(this.filePath)) {
        const size = statSync(this.filePath).size;
        if (size > MAX_LOG_BYTES) {
          const prev = `${this.filePath}.1`;
          try {
            if (existsSync(prev)) unlinkSync(prev);
            renameSync(this.filePath, prev);
          } catch {}
        }
      }
      appendFileSync(this.filePath, line, 'utf8');
    } catch {}

    if (this.logToConsole && this.consoleLogger) {
      try {
        const fn = this.consoleLogger[level] ?? this.consoleLogger.info;
        if (typeof fn === 'function') {
          fn.call(this.consoleLogger, `[${PLUGIN_NAME}] ${redactSecrets(String(message))}`);
        }
      } catch {}
    }
  }

  info(msg) {
    this._write('info', msg);
  }

  warn(msg) {
    this._write('warn', msg);
  }

  error(msg) {
    this._write('error', msg);
  }
}

/** Redact basic-auth credentials or tokens from strings before logging or returning to UI. */
export function redactSecrets(input) {
  return String(input ?? '')
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//***:***@')
    .replace(/(token|password|secret|authorization)=([^&\s]+)/gi, '$1=***');
}
