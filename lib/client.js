/**
 * dsh-smart-updater — Browser Client Half.
 *
 * Registers two DSH UI extensions via `window.__ModuleLoader__`:
 *  1. `shell.overlay`:
 *     - Startup plugin update confirmation prompt (selectable checklist, Confirm / Later / Skip)
 *     - Live post-DSH-core-upgrade forced plugin sync progress & completion banner
 *  2. `settings.section` ("插件智能更新" / "Plugin Smart Updater"):
 *     - Read-only DSH core version monitor card (shows current vs last recorded DSH version
 *       and last core-upgrade forced sync; never modifies DSH core) + manual Force Sync button
 *     - Installed plugins version status + manual check / selective update / restore skipped versions
 *     - All behavioral toggles, registry selector, check interval, and recent update history
 */
window.__ModuleLoader__.load({
  id: 'dsh-smart-updater',
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;

    const NS = 'dsh-smart-updater';
    const API_BASE = 'api/dsh-smart-updater';

    const zh = {
      'nav': '插件智能更新',
      'pageTitle': 'DSH 插件智能更新器',
      'pageIntro': '打开 DeepSeek Harness 自动检测已安装插件（支持 npm 与 GitHub 来源），有新版本时询问后自动更新；检测到 DeepSeek Harness 本体已更新版本后，自动强制拉取并更新已安装插件（仅监测本体版本，不会修改或更新本体）。',
      'coreCardTitle': 'DeepSeek Harness 本体版本监测（只读）',
      'coreCardNote': '仅用于感知本体版本变化并在升级后触发插件强制更新，本插件不会修改或更新 DeepSeek Harness 本体。',
      'coreCurrent': '当前本体版本',
      'coreLastKnown': '上次记录版本',
      'corePlatform': '运行形态',
      'coreProfile': '当前 Profile',
      'coreLastUpgrade': '最近一次本体升级同步：{from} → {to}（更新 {updated} 个，失败 {failed} 个）',
      'coreForceSyncNow': '立即强制拉取同步全部插件',
      'pluginsCardTitle': '已安装插件更新',
      'pluginsCheckNow': '立即检测插件',
      'pluginsUpdateAll': '全部更新',
      'pluginsCheckedCount': '已扫描 {count} 个第三方插件',
      'pluginsUpToDate': '所有已安装的第三方插件均为最新版本。',
      'pluginsPromptTitle': '发现 {count} 个插件有新版本',
      'pluginsPromptHint': '勾选需要更新的插件并确认，更新过程中自动备份并在失败时回滚。',
      'pluginsUpdatingTitle': '正在更新插件（{current}/{total}）',
      'pluginsForceSyncTitle': '检测到 DSH 本体已更新（{from} → {to}）',
      'pluginsForceSyncHint': '正在自动强制拉取并更新已安装插件…',
      'pluginsDoneTitle': '插件更新完成',
      'pluginsDoneRestart': '部分插件需要重启 DeepSeek Harness 后完全生效。',
      'pluginsErrorTitle': '插件更新遇到问题',
      'btnConfirmUpdate': '确认更新（{count}）',
      'btnLater': '稍后提醒',
      'btnSkipVersion': '忽略此版本',
      'btnClose': '关闭',
      'btnRetry': '重试检测',
      'btnRestoreSkipped': '恢复全部已忽略版本',
      'compatWarn': '要求 DSH {range}（可能不兼容当前版本）',
      'settingsTitle': '更新策略与配置',
      'cfg.enabled': '启用插件智能更新器',
      'cfg.enabledDesc': '总开关；关闭后不再执行任何启动或定时检查。',
      'cfg.checkPluginsOnStartup': '打开 DSH 自动检测插件更新',
      'cfg.checkPluginsOnStartupDesc': '启动时自动扫描已安装的 npm / GitHub 插件并对比最新版本。',
      'cfg.askBeforePluginUpdate': '插件有新版本时先询问再更新',
      'cfg.askBeforePluginUpdateDesc': '开启时弹窗询问用户确认后更新；关闭时检测到后直接自动更新。',
      'cfg.forceUpdatePluginsOnCoreUpgrade': '检测到 DSH 本体已更新后强制更新已安装插件',
      'cfg.forceUpdatePluginsOnCoreUpgradeDesc': '本机 DSH 版本高于上次记录时，跳过询问、忽略列表与冷却，自动强制拉取并更新全部兼容插件（不更新本体）。',
      'cfg.forcePullGithubHeadOnCoreUpgrade': '本体升级时强制拉取 GitHub 插件最新分支提交',
      'cfg.forcePullGithubHeadOnCoreUpgradeDesc': 'DSH 本体升级后，即使 GitHub 插件未提升版本号，也重新拉取其跟踪分支最新代码以获取兼容修复。',
      'cfg.registry': 'npm 更新源',
      'cfg.registryDesc': '检查和安装 npm 插件时优先使用的镜像源。',
      'cfg.customRegistry': '自定义更新源 URL',
      'cfg.interval': '定期复查间隔',
      'historyTitle': '最近更新记录',
      'historyEmpty': '暂无更新记录。',
      'never': '尚未检查',
      'lastCheck': '上次检查：{time}',
      'status.updated': '已更新',
      'status.restart-required': '已更新（重启 DSH 生效）',
      'status.failed': '失败：{reason}',
      'skippedTitle': '已忽略的版本',
    };

    const en = {
      'nav': 'Plugin Smart Updater',
      'pageTitle': 'DSH Plugin Smart Updater',
      'pageIntro': 'Checks installed npm & GitHub plugins on DeepSeek Harness startup and updates after your confirmation; automatically force-pulls & updates installed plugins whenever DeepSeek Harness core upgrades (read-only core observation; never modifies DSH core).',
      'coreCardTitle': 'DeepSeek Harness Core Observer (Read-Only)',
      'coreCardNote': 'Only monitors local DSH core version upgrades to trigger forced plugin updates. Never modifies or updates DSH core.',
      'coreCurrent': 'Current DSH Version',
      'coreLastKnown': 'Last Recorded Version',
      'corePlatform': 'Runtime',
      'coreProfile': 'Active Profile',
      'coreLastUpgrade': 'Last core-upgrade sync: {from} → {to} ({updated} updated, {failed} failed)',
      'coreForceSyncNow': 'Force-Sync All Plugins Now',
      'pluginsCardTitle': 'Installed Plugins',
      'pluginsCheckNow': 'Check Plugins Now',
      'pluginsUpdateAll': 'Update All',
      'pluginsCheckedCount': 'Scanned {count} third-party plugins',
      'pluginsUpToDate': 'All installed third-party plugins are up to date.',
      'pluginsPromptTitle': '{count} plugin update(s) available',
      'pluginsPromptHint': 'Review and confirm to update automatically with snapshot backup and rollback protection.',
      'pluginsUpdatingTitle': 'Updating plugins ({current}/{total})',
      'pluginsForceSyncTitle': 'DSH Core Upgraded ({from} → {to})',
      'pluginsForceSyncHint': 'Force-pulling and updating installed plugins automatically…',
      'pluginsDoneTitle': 'Plugin updates completed',
      'pluginsDoneRestart': 'Restart DeepSeek Harness for all updated plugins to take full effect.',
      'pluginsErrorTitle': 'Plugin update encountered errors',
      'btnConfirmUpdate': 'Update Selected ({count})',
      'btnLater': 'Later',
      'btnSkipVersion': 'Skip Version',
      'btnClose': 'Close',
      'btnRetry': 'Retry Check',
      'btnRestoreSkipped': 'Restore All Skipped',
      'compatWarn': 'Requires DSH {range} (may be incompatible)',
      'settingsTitle': 'Update Policy & Settings',
      'cfg.enabled': 'Enable Plugin Smart Updater',
      'cfg.enabledDesc': 'Master switch; disables startup and periodic update checks when off.',
      'cfg.checkPluginsOnStartup': 'Check plugins on DSH startup',
      'cfg.checkPluginsOnStartupDesc': 'Scan installed npm & GitHub plugins automatically at launch.',
      'cfg.askBeforePluginUpdate': 'Ask before updating plugins',
      'cfg.askBeforePluginUpdateDesc': 'Show a confirmation prompt before installing plugin updates.',
      'cfg.forceUpdatePluginsOnCoreUpgrade': 'Force-update plugins after DSH core upgrades',
      'cfg.forceUpdatePluginsOnCoreUpgradeDesc': 'When local DSH version increases, bypass prompt/skips/cooldown and force-pull updates for all compatible plugins.',
      'cfg.forcePullGithubHeadOnCoreUpgrade': 'Force-pull GitHub plugin branch HEAD on core upgrade',
      'cfg.forcePullGithubHeadOnCoreUpgradeDesc': 'Re-pull tracked GitHub branches after a DSH core upgrade even when package.json version was not bumped.',
      'cfg.registry': 'npm Registry',
      'cfg.registryDesc': 'Primary registry used for checking and installing npm plugins.',
      'cfg.customRegistry': 'Custom Registry URL',
      'cfg.interval': 'Periodic Check Interval',
      'historyTitle': 'Recent History',
      'historyEmpty': 'No update history yet.',
      'never': 'Never checked',
      'lastCheck': 'Last check: {time}',
      'status.updated': 'Updated',
      'status.restart-required': 'Updated (restart required)',
      'status.failed': 'Failed: {reason}',
      'skippedTitle': 'Skipped Versions',
    };

    const CSS = [
      '.dsu-overlay-stack{position:fixed;right:18px;bottom:18px;z-index:2147482900;display:flex;flex-direction:column;gap:10px;width:396px;max-width:calc(100vw - 36px);pointer-events:none;font-family:var(--dsw-font-family-sans,system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif)}',
      '.dsu-card{pointer-events:auto;box-sizing:border-box;padding:14px 16px;border-radius:14px;background:var(--dsw-alias-bg-layer-2,rgba(26,28,34,0.97));color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));box-shadow:var(--dsw-shadow-lv3,0 12px 36px rgba(0,0,0,0.32));font-size:13px;line-height:1.45}',
      '.dsu-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;font-size:13.5px}',
      '.dsu-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-brand-primary,#2563eb)}',
      '.dsu-dot.ok{background:var(--dsw-alias-state-success-primary,#10b981)}',
      '.dsu-dot.warn{background:var(--dsw-alias-state-warn-primary,#f59e0b)}',
      '.dsu-dot.err{background:var(--dsw-alias-state-error-primary,#ef4444)}',
      '.dsu-sub{margin-top:4px;font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}',
      '.dsu-list{margin-top:10px;max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:6px;padding-right:2px}',
      '.dsu-item{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,0.04));border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))}',
      '.dsu-item-left{display:flex;align-items:flex-start;gap:8px;min-width:0;flex:1}',
      '.dsu-item-name{font-size:12.5px;font-weight:500;word-break:break-word}',
      '.dsu-item-meta{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af);margin-top:2px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
      '.dsu-badge{display:inline-block;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:600;background:rgba(37,99,235,0.15);color:var(--dsw-alias-brand-primary,#60a5fa)}',
      '.dsu-badge.gh{background:rgba(139,92,246,0.16);color:#a78bfa}',
      '.dsu-badge.warn{background:rgba(245,158,11,0.18);color:#f59e0b}',
      '.dsu-ver{font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:11.5px;white-space:nowrap;color:var(--dsw-alias-label-secondary,#9ca3af)}',
      '.dsu-actions{margin-top:12px;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}',
      '.dsu-btn{box-sizing:border-box;height:28px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.28));background:transparent;color:var(--dsw-alias-label-primary,inherit);font-family:inherit;font-size:12px;font-weight:500;cursor:pointer}',
      '.dsu-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.12))}',
      '.dsu-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.dsu-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary,#2563eb);color:var(--dsw-alias-label-primary-foreground,#ffffff)}',
      '.dsu-btn-primary:hover{opacity:.92}',
      '.dsu-bar-track{margin-top:8px;height:6px;border-radius:999px;background:var(--dsw-alias-border-l2,rgba(148,163,184,0.22));overflow:hidden}',
      '.dsu-bar-fill{height:100%;background:var(--dsw-alias-brand-primary,#2563eb);transition:width .25s ease}',
      '.dsu-page{padding:8px 0 24px;display:flex;flex-direction:column;gap:16px}',
      '.dsu-heading{font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary);margin:4px 0 0}',
      '.dsu-intro{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);margin:0}',
      '.dsu-section{border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.2));border-radius:12px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,transparent)}',
      '.dsu-section-title{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dsu-kv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px 14px;margin-bottom:10px}',
      '.dsu-kv-label{font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dsu-kv-val{font-size:12.5px;font-family:var(--dsw-font-family-mono,monospace);color:var(--dsw-alias-label-primary);margin-top:2px}',
      '.dsu-row{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))}',
      '.dsu-row:last-child{border-bottom:none}',
      '.dsu-row-title{font-size:13px;color:var(--dsw-alias-label-primary)}',
      '.dsu-row-desc{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px}',
      '.dsu-select,.dsu-input{height:28px;padding:0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.28));background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary);font-size:12px;font-family:inherit}',
      '.dsu-ok{color:var(--dsw-alias-state-success-primary,#10b981);font-size:12px}',
      '.dsu-err{color:var(--dsw-alias-state-error-primary,#ef4444);font-size:12px}',
      '.dsu-note{color:var(--dsw-alias-label-secondary);font-size:11.5px}',
    ].join('');

    function formatTemplate(template, vars) {
      if (!vars) return template;
      return String(template).replace(/\{(\w+)\}/g, (_, key) => (vars[key] !== undefined ? String(vars[key]) : `{${key}}`));
    }

    function createTranslator(boundT) {
      return function tt(key, vars) {
        try {
          if (typeof boundT === 'function') {
            const val = boundT(key, vars);
            if (typeof val === 'string' && val !== '' && val !== key) return formatTemplate(val, vars);
          }
        } catch {}
        const isZh = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh');
        const dict = isZh ? zh : en;
        const raw = dict[key] ?? zh[key] ?? key;
        return formatTemplate(raw, vars);
      };
    }

    function buildApiUrl(subpath) {
      let base = 'http://dsh.internal/';
      try {
        if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI) {
          const u = new URL(document.baseURI);
          u.search = '';
          u.hash = '';
          if (!u.pathname.endsWith('/')) u.pathname += '/';
          base = u.href;
        }
      } catch {}
      return new URL(`${API_BASE}/${subpath.replace(/^\/+/, '')}`, base).href;
    }

    async function apiRequest(subpath, method = 'GET', payload) {
      const init = {
        method,
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      };
      if (method === 'POST') {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(payload ?? {});
      }
      const res = await fetch(buildApiUrl(subpath), init);
      const data = await res.json().catch(() => null);
      if (!res.ok || (data && data.ok === false)) {
        const msg = (data && typeof data.error === 'string' && data.error) || `HTTP ${res.status}`;
        throw new Error(msg);
      }
      return data;
    }

    function createOverlayComponent(React, tt) {
      const h = React.createElement;
      const { useCallback, useEffect, useRef, useState } = React;

      return function SmartUpdaterOverlay() {
        const [data, setData] = useState(null);
        const [selected, setSelected] = useState({});
        const [busy, setBusy] = useState(false);
        const aliveRef = useRef(true);

        const refresh = useCallback(async () => {
          try {
            const next = await apiRequest('status', 'GET');
            if (!aliveRef.current) return;
            setData(next);
            const updates = next?.plugins?.updates ?? [];
            setSelected((prev) => {
              const map = {};
              for (const u of updates) {
                if (u.name in prev) map[u.name] = prev[u.name];
                else map[u.name] = u.compatible !== false;
              }
              return map;
            });
          } catch {}
        }, []);

        useEffect(() => {
          aliveRef.current = true;
          refresh();
          const id = setInterval(refresh, 3000);
          return () => {
            aliveRef.current = false;
            clearInterval(id);
          };
        }, [refresh]);

        const onConfirmPlugins = useCallback(async () => {
          if (!data) return;
          const names = (data.plugins?.updates ?? []).filter((u) => selected[u.name]).map((u) => u.name);
          if (names.length === 0) return;
          setBusy(true);
          try {
            const next = await apiRequest('plugins/update', 'POST', { names });
            if (aliveRef.current) setData(next);
          } catch {
            await refresh();
          } finally {
            if (aliveRef.current) setBusy(false);
          }
        }, [data, selected, refresh]);

        const onDismissPlugins = useCallback(async () => {
          setData((prev) => (prev ? { ...prev, plugins: { ...prev.plugins, dismissed: true } } : prev));
          try {
            await apiRequest('plugins/dismiss', 'POST', {});
          } catch {}
        }, []);

        const onSkipVersions = useCallback(async () => {
          if (!data) return;
          const items = (data.plugins?.updates ?? []).map((u) => ({ name: u.name, version: u.latestVersion }));
          try {
            const next = await apiRequest('plugins/skip', 'POST', { items });
            if (aliveRef.current) setData(next);
          } catch {}
        }, [data]);

        const onRetryCheck = useCallback(async () => {
          setBusy(true);
          try {
            const next = await apiRequest('check', 'POST', { force: true });
            if (aliveRef.current) setData(next);
          } catch {} finally {
            if (aliveRef.current) setBusy(false);
          }
        }, []);

        if (!data) return null;

        const plugins = data.plugins;
        const pPhase = plugins?.phase;
        const showPluginCard = plugins && !plugins.dismissed && ['prompt', 'updating', 'force-syncing', 'done', 'error'].includes(pPhase);
        if (!showPluginCard) return null;

        const updates = Array.isArray(plugins.updates) ? plugins.updates : [];
        const results = Array.isArray(plugins.results) ? plugins.results : [];
        const selectedCount = updates.filter((u) => selected[u.name]).length;

        let title = '';
        let sub = '';
        let dotCls = '';
        if (pPhase === 'prompt') {
          title = tt('pluginsPromptTitle', { count: updates.length });
          sub = tt('pluginsPromptHint');
        } else if (pPhase === 'force-syncing') {
          title = tt('pluginsForceSyncTitle', {
            from: plugins.coreUpgradeInfo?.from || '?',
            to: plugins.coreUpgradeInfo?.to || '?',
          });
          sub = plugins.progress
            ? `${tt('pluginsForceSyncHint')} (${plugins.progress.current}/${plugins.progress.total}: ${plugins.progress.activePackage})`
            : tt('pluginsForceSyncHint');
        } else if (pPhase === 'updating') {
          title = tt('pluginsUpdatingTitle', {
            current: plugins.progress?.current ?? 1,
            total: plugins.progress?.total ?? 1,
          });
          sub = plugins.progress?.activePackage || '';
        } else if (pPhase === 'done') {
          title = plugins.coreUpgradeInfo
            ? `${tt('pluginsForceSyncTitle', { from: plugins.coreUpgradeInfo.from, to: plugins.coreUpgradeInfo.to })} · ${tt('pluginsDoneTitle')}`
            : tt('pluginsDoneTitle');
          sub = results.some((r) => r.status === 'restart-required') ? tt('pluginsDoneRestart') : '';
          dotCls = 'ok';
        } else {
          title = tt('pluginsErrorTitle');
          sub = plugins.lastError || '';
          dotCls = 'err';
        }

        let bodyNode = null;
        if (pPhase === 'prompt' && updates.length > 0) {
          bodyNode = h(
            'div',
            { className: 'dsu-list' },
            updates.map((u) =>
              h(
                'label',
                { key: u.name, className: 'dsu-item', style: { cursor: 'pointer' } },
                h(
                  'div',
                  { className: 'dsu-item-left' },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(selected[u.name]),
                    onChange: (e) => setSelected((prev) => ({ ...prev, [u.name]: e.target.checked })),
                    style: { marginTop: '3px' },
                  }),
                  h(
                    'div',
                    { style: { minWidth: 0 } },
                    h('div', { className: 'dsu-item-name' }, u.title || u.name),
                    h(
                      'div',
                      { className: 'dsu-item-meta' },
                      h('span', { className: `dsu-badge ${u.sourceType === 'github' ? 'gh' : ''}` }, u.sourceType === 'github' ? 'GitHub' : 'npm'),
                      u.title && u.title !== u.name ? h('span', null, u.name) : null,
                      u.compatible === false ? h('span', { className: 'dsu-badge warn' }, tt('compatWarn', { range: u.enginesDsh || '' })) : null,
                    ),
                  ),
                ),
                h('span', { className: 'dsu-ver' }, `${u.currentVersion} → ${u.latestVersion}`),
              ),
            ),
          );
        } else if ((pPhase === 'updating' || pPhase === 'force-syncing') && plugins.progress) {
          const pct = Math.round((plugins.progress.current / Math.max(1, plugins.progress.total)) * 100);
          bodyNode = h('div', { className: 'dsu-bar-track' }, h('div', { className: 'dsu-bar-fill', style: { width: `${pct}%` } }));
        } else if ((pPhase === 'done' || pPhase === 'error') && results.length > 0) {
          bodyNode = h(
            'div',
            { className: 'dsu-list' },
            results.map((r) =>
              h(
                'div',
                { key: r.name, className: 'dsu-item' },
                h(
                  'div',
                  { style: { minWidth: 0 } },
                  h('div', { className: 'dsu-item-name' }, r.title || r.name),
                  h(
                    'div',
                    { className: r.status === 'failed' ? 'dsu-err' : 'dsu-ok' },
                    r.status === 'failed' ? tt('status.failed', { reason: r.reason || '' }) : tt(`status.${r.status}`),
                  ),
                ),
                h('span', { className: 'dsu-ver' }, `${r.currentVersion} → ${r.latestVersion}`),
              ),
            ),
          );
        }

        const btns = [];
        if (pPhase === 'prompt') {
          btns.push(h('button', { key: 'skip', type: 'button', className: 'dsu-btn', disabled: busy, onClick: onSkipVersions }, tt('btnSkipVersion')));
          btns.push(h('button', { key: 'later', type: 'button', className: 'dsu-btn', disabled: busy, onClick: onDismissPlugins }, tt('btnLater')));
          btns.push(
            h(
              'button',
              {
                key: 'confirm',
                type: 'button',
                className: 'dsu-btn dsu-btn-primary',
                disabled: busy || selectedCount === 0,
                onClick: onConfirmPlugins,
              },
              tt('btnConfirmUpdate', { count: selectedCount }),
            ),
          );
        } else if (pPhase === 'done') {
          btns.push(h('button', { key: 'close', type: 'button', className: 'dsu-btn dsu-btn-primary', onClick: onDismissPlugins }, tt('btnClose')));
        } else if (pPhase === 'error') {
          btns.push(h('button', { key: 'retry', type: 'button', className: 'dsu-btn dsu-btn-primary', disabled: busy, onClick: onRetryCheck }, tt('btnRetry')));
          btns.push(h('button', { key: 'close', type: 'button', className: 'dsu-btn', onClick: onDismissPlugins }, tt('btnClose')));
        }

        return h(
          'div',
          { className: 'dsu-overlay-stack' },
          h(
            'div',
            { className: 'dsu-card', role: 'dialog', 'aria-label': title },
            h(
              'div',
              { className: 'dsu-card-head' },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('span', { className: `dsu-dot ${dotCls}` }),
                h('span', null, title),
              ),
            ),
            sub ? h('div', { className: 'dsu-sub' }, sub) : null,
            bodyNode,
            btns.length > 0 ? h('div', { className: 'dsu-actions' }, btns) : null,
          ),
        );
      };
    }

    function createSettingsComponent(React, tt) {
      const h = React.createElement;
      const { useCallback, useEffect, useState } = React;

      return function SmartUpdaterSettingsPage() {
        const [data, setData] = useState(null);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState(null);

        const load = useCallback(async () => {
          try {
            const next = await apiRequest('status', 'GET');
            setData(next);
            setError(null);
          } catch (e) {
            setError(String(e?.message ?? e));
          }
        }, []);

        useEffect(() => {
          load();
        }, [load]);

        const saveSetting = async (patch) => {
          setError(null);
          try {
            const next = await apiRequest('settings', 'POST', patch);
            setData(next);
          } catch (e) {
            setError(String(e?.message ?? e));
          }
        };

        const runCheck = async () => {
          setBusy(true);
          setError(null);
          try {
            const next = await apiRequest('check', 'POST', { force: true });
            setData(next);
          } catch (e) {
            setError(String(e?.message ?? e));
          } finally {
            setBusy(false);
          }
        };

        const runForceSync = async () => {
          setBusy(true);
          setError(null);
          try {
            const next = await apiRequest('plugins/force-sync', 'POST', {});
            setData(next);
          } catch (e) {
            setError(String(e?.message ?? e));
          } finally {
            setBusy(false);
          }
        };

        const runPluginsUpdate = async (names) => {
          setBusy(true);
          setError(null);
          try {
            const next = await apiRequest('plugins/update', 'POST', { names });
            setData(next);
          } catch (e) {
            setError(String(e?.message ?? e));
          } finally {
            setBusy(false);
          }
        };

        const restoreSkipped = async () => {
          try {
            const next = await apiRequest('plugins/skip', 'POST', { clear: true });
            setData(next);
          } catch (e) {
            setError(String(e?.message ?? e));
          }
        };

        const cfg = data?.config ?? {};
        const observer = data?.coreObserver ?? {};
        const plugins = data?.plugins ?? {};
        const env = data?.env ?? {};
        const skippedEntries = Object.entries(plugins.skippedVersions ?? {});
        const history = Array.isArray(data?.history) ? data.history : [];

        const toggleRow = (key, titleKey, descKey) =>
          h(
            'div',
            { className: 'dsu-row', key },
            h(
              'div',
              null,
              h('div', { className: 'dsu-row-title' }, tt(titleKey)),
              h('div', { className: 'dsu-row-desc' }, tt(descKey)),
            ),
            h('input', {
              type: 'checkbox',
              checked: Boolean(cfg[key]),
              onChange: (e) => saveSetting({ [key]: e.target.checked }),
            }),
          );

        return h(
          'div',
          { className: 'dsu-page' },
          h(
            'div',
            null,
            h('div', { className: 'dsu-heading' }, tt('pageTitle')),
            h('p', { className: 'dsu-intro' }, tt('pageIntro')),
          ),
          error ? h('div', { className: 'dsu-err' }, error) : null,

          // Read-only DSH core version observer card
          h(
            'div',
            { className: 'dsu-section' },
            h(
              'div',
              { className: 'dsu-section-title' },
              h('span', null, tt('coreCardTitle')),
              h('button', { type: 'button', className: 'dsu-btn dsu-btn-primary', disabled: busy, onClick: runForceSync }, tt('coreForceSyncNow')),
            ),
            h(
              'div',
              { className: 'dsu-kv-grid' },
              h('div', null, h('div', { className: 'dsu-kv-label' }, tt('coreCurrent')), h('div', { className: 'dsu-kv-val' }, observer.currentVersion || '—')),
              h('div', null, h('div', { className: 'dsu-kv-label' }, tt('coreLastKnown')), h('div', { className: 'dsu-kv-val' }, observer.lastKnownCoreVersion || '—')),
              h('div', null, h('div', { className: 'dsu-kv-label' }, tt('corePlatform')), h('div', { className: 'dsu-kv-val' }, env.platform || '—')),
              h('div', null, h('div', { className: 'dsu-kv-label' }, tt('coreProfile')), h('div', { className: 'dsu-kv-val' }, env.profileName || '—')),
            ),
            h('div', { className: 'dsu-note' }, tt('coreCardNote')),
            observer.lastCoreUpgrade
              ? h(
                  'div',
                  { className: 'dsu-ok', style: { marginTop: '6px' } },
                  tt('coreLastUpgrade', {
                    from: observer.lastCoreUpgrade.from || '?',
                    to: observer.lastCoreUpgrade.to || '?',
                    updated: observer.lastCoreUpgrade.updatedCount ?? 0,
                    failed: observer.lastCoreUpgrade.failedCount ?? 0,
                  }),
                )
              : null,
          ),

          // Plugins section
          h(
            'div',
            { className: 'dsu-section' },
            h(
              'div',
              { className: 'dsu-section-title' },
              h('span', null, tt('pluginsCardTitle')),
              h(
                'div',
                { style: { display: 'flex', gap: '8px' } },
                h('button', { type: 'button', className: 'dsu-btn', disabled: busy, onClick: runCheck }, tt('pluginsCheckNow')),
                Array.isArray(plugins.updates) && plugins.updates.length > 0
                  ? h('button', { type: 'button', className: 'dsu-btn dsu-btn-primary', disabled: busy, onClick: () => runPluginsUpdate() }, tt('pluginsUpdateAll'))
                  : null,
              ),
            ),
            h(
              'div',
              { className: 'dsu-note', style: { marginBottom: '8px' } },
              `${plugins.lastCheckAt ? tt('lastCheck', { time: new Date(plugins.lastCheckAt).toLocaleString() }) : tt('never')} · ${tt('pluginsCheckedCount', { count: plugins.checkedCount ?? 0 })}`,
            ),
            Array.isArray(plugins.updates) && plugins.updates.length > 0
              ? h(
                  'div',
                  { className: 'dsu-list' },
                  plugins.updates.map((u) =>
                    h(
                      'div',
                      { key: u.name, className: 'dsu-item' },
                      h(
                        'div',
                        null,
                        h('div', { className: 'dsu-item-name' }, u.title || u.name),
                        h(
                          'div',
                          { className: 'dsu-item-meta' },
                          h('span', { className: `dsu-badge ${u.sourceType === 'github' ? 'gh' : ''}` }, u.sourceType === 'github' ? 'GitHub' : 'npm'),
                          h('span', { className: 'dsu-ver' }, `${u.currentVersion} → ${u.latestVersion}`),
                        ),
                      ),
                      h('button', { type: 'button', className: 'dsu-btn dsu-btn-primary', disabled: busy, onClick: () => runPluginsUpdate([u.name]) }, tt('btnConfirmUpdate', { count: 1 })),
                    ),
                  ),
                )
              : h('div', { className: 'dsu-note' }, tt('pluginsUpToDate')),
            skippedEntries.length > 0
              ? h(
                  'div',
                  { style: { marginTop: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
                  h('span', { className: 'dsu-note' }, `${tt('skippedTitle')}：${skippedEntries.map(([k, v]) => `${k}@${v}`).join(', ')}`),
                  h('button', { type: 'button', className: 'dsu-btn', onClick: restoreSkipped }, tt('btnRestoreSkipped')),
                )
              : null,
          ),

          // Settings section
          h(
            'div',
            { className: 'dsu-section' },
            h('div', { className: 'dsu-section-title' }, tt('settingsTitle')),
            toggleRow('enabled', 'cfg.enabled', 'cfg.enabledDesc'),
            toggleRow('checkPluginsOnStartup', 'cfg.checkPluginsOnStartup', 'cfg.checkPluginsOnStartupDesc'),
            toggleRow('askBeforePluginUpdate', 'cfg.askBeforePluginUpdate', 'cfg.askBeforePluginUpdateDesc'),
            toggleRow('forceUpdatePluginsOnCoreUpgrade', 'cfg.forceUpdatePluginsOnCoreUpgrade', 'cfg.forceUpdatePluginsOnCoreUpgradeDesc'),
            toggleRow('forcePullGithubHeadOnCoreUpgrade', 'cfg.forcePullGithubHeadOnCoreUpgrade', 'cfg.forcePullGithubHeadOnCoreUpgradeDesc'),
            h(
              'div',
              { className: 'dsu-row' },
              h('div', null, h('div', { className: 'dsu-row-title' }, tt('cfg.registry')), h('div', { className: 'dsu-row-desc' }, tt('cfg.registryDesc'))),
              h(
                'select',
                {
                  className: 'dsu-select',
                  value: cfg.registry || 'npmjs',
                  onChange: (e) => saveSetting({ registry: e.target.value }),
                },
                h('option', { value: 'npmjs' }, 'npm 官方源 (npmjs.org)'),
                h('option', { value: 'npmmirror' }, '国内镜像 (npmmirror.com)'),
                h('option', { value: 'custom' }, '自定义源'),
              ),
            ),
            cfg.registry === 'custom'
              ? h(
                  'div',
                  { className: 'dsu-row' },
                  h('div', { className: 'dsu-row-title' }, tt('cfg.customRegistry')),
                  h('input', {
                    type: 'text',
                    className: 'dsu-input',
                    style: { width: '240px' },
                    defaultValue: cfg.customRegistry || '',
                    placeholder: 'https://registry.example.com/',
                    onBlur: (e) => saveSetting({ customRegistry: e.target.value.trim() }),
                  }),
                )
              : null,
            h(
              'div',
              { className: 'dsu-row' },
              h('div', { className: 'dsu-row-title' }, tt('cfg.interval')),
              h(
                'select',
                {
                  className: 'dsu-select',
                  value: String(cfg.checkIntervalMs || 14400000),
                  onChange: (e) => saveSetting({ checkIntervalMs: Number(e.target.value) }),
                },
                [
                  [3600000, '1 小时'],
                  [14400000, '4 小时'],
                  [21600000, '6 小时'],
                  [43200000, '12 小时'],
                  [86400000, '24 小时'],
                ].map(([ms, label]) => h('option', { key: ms, value: String(ms) }, label)),
              ),
            ),
          ),

          // History section
          h(
            'div',
            { className: 'dsu-section' },
            h('div', { className: 'dsu-section-title' }, tt('historyTitle')),
            history.length === 0
              ? h('div', { className: 'dsu-note' }, tt('historyEmpty'))
              : h(
                  'div',
                  { className: 'dsu-list' },
                  history.map((item, idx) =>
                    h(
                      'div',
                      { key: `${item.at}-${idx}`, className: 'dsu-item' },
                      h(
                        'div',
                        { className: 'dsu-item-name' },
                        `${item.type}${item.coreFrom && item.coreTo ? ` [DSH ${item.coreFrom} → ${item.coreTo}]` : ''}${item.total !== undefined ? ` (${item.succeeded}/${item.total})` : ''}`,
                      ),
                      h('span', { className: 'dsu-note' }, item.at ? new Date(item.at).toLocaleString() : ''),
                    ),
                  ),
                ),
          ),
        );
      };
    }

    function apply(ctx) {
      try {
        ctx.effect(() => {
          if (typeof document === 'undefined') return () => {};
          let tag = document.querySelector(`style[data-plugin="${NS}"]`);
          if (!tag) {
            tag = document.createElement('style');
            tag.dataset.plugin = NS;
            tag.textContent = CSS;
            document.head.appendChild(tag);
          }
          return () => {
            try {
              tag.remove();
            } catch {}
          };
        }, `${NS}: styles`);
      } catch {}

      let boundT = null;
      try {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${NS}: locale`);
        boundT = ctx.locale.bind(NS);
      } catch {}
      const tt = createTranslator(boundT);

      let React;
      try {
        React = require('react');
      } catch (error) {
        console.warn(`[${NS}] react unavailable in module table; UI disabled:`, error);
        return;
      }

      const Overlay = createOverlayComponent(React, tt);
      const SettingsPage = createSettingsComponent(React, tt);

      try {
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: `${NS}-overlay`,
              order: 90,
            },
            Overlay,
          ),
        );
      } catch (error) {
        console.warn(`[${NS}] shell.overlay registration skipped:`, error);
      }

      try {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: NS,
              order: 85,
              label: () => tt('nav'),
              locale: NS,
            },
            SettingsPage,
          ),
        );
      } catch (error) {
        console.warn(`[${NS}] settings.section registration skipped:`, error);
      }
    }

    exports.name = NS;
    exports.inject = ['slots', 'locale'];
    exports.apply = apply;
    return module.exports;
  },
});
