#!/usr/bin/env node
/**
 * Read-only end-to-end smoke diagnostic for `dsh-smart-updater`.
 * Observes local DeepSeek Harness core version and checks installed third-party plugins
 * (npm & GitHub) WITHOUT installing or mutating anything.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectEnvironment } from '../lib/env.js';
import { PluginUpdater } from '../lib/plugin-updater.js';
import { RollingLog, StateStore, normalizeConfig } from '../lib/state.js';

const tmpState = mkdtempSync(join(tmpdir(), 'dsh-smart-updater-smoke-'));
try {
  const config = normalizeConfig({ logToConsole: false });
  const env = await detectEnvironment({ timeoutMs: config.requestTimeoutMs });
  const state = new StateStore(tmpState);
  state.load();
  const log = new RollingLog(tmpState, null, false);

  const pluginUpdater = new PluginUpdater({
    ctx: null,
    getConfig: () => config,
    getEnv: async () => env,
    state,
    log,
  });

  const pluginCheck = await pluginUpdater.checkUpdates({ reason: 'manual', force: true, ignoreSkipped: true });

  console.log(
    JSON.stringify(
      {
        env: {
          platform: env.platform,
          coreVersion: env.coreVersion,
          coreVersionVia: env.coreVersionVia,
          profileName: env.profileName,
          profileDir: env.profileDir,
        },
        plugins: {
          checkedCount: pluginCheck.checked ?? 0,
          discovered: pluginUpdater.candidates.map((c) => ({
            name: c.name,
            version: c.currentVersion,
            sourceType: c.sourceType,
            declaredSpec: c.declaredSpec,
          })),
          updates: (pluginCheck.updates ?? []).map((u) => ({
            name: u.name,
            from: u.currentVersion,
            to: u.latestVersion,
            sourceType: u.sourceType,
            compatible: u.compatible,
          })),
          errors: pluginCheck.errors ?? [],
        },
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(tmpState, { recursive: true, force: true });
}
