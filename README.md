# dsh-plugin-auto-updater (`dsh-smart-updater`)

<p align="center">
  <img src="icon.svg" width="76" height="76" alt="dsh-smart-updater icon" />
</p>

<p align="center">
  <b>DeepSeek Harness (DSH) 插件智能自动更新器</b><br/>
  打开 DSH 自动检测已安装插件（npm / GitHub）并询问后自动更新 · 检测到 DSH 本体升级后自动强制更新已安装插件（不改动本体）
</p>

<p align="center">
  <a href="https://github.com/shxtmaker/dsh-plugin-auto-updater/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/DSH-%3E%3D0.2.1%20%7C%200.3.0--rc.1-0ea5e9" alt="DeepSeek Harness >=0.2.1" />
  <img src="https://img.shields.io/badge/Node-%3E%3D20-339933" alt="Node >=20" />
  <img src="https://img.shields.io/badge/Dependencies-0-10b981" alt="Zero Runtime Dependencies" />
</p>

---

## 核心特性

- **打开 DeepSeek Harness 自动检测并询问更新**：
  - 启动后延迟后台扫描当前 profile 已安装的第三方插件，不阻塞启动速度；
  - 同时支持 **npm 源**与 **GitHub 源**（`github:owner/repo`、`#branch`、`#40位commit` 自动解锁、`&path:subdir` 子路径、HTTPS/SSH Git URL），通过 `cdn.jsdelivr.net` + `raw.githubusercontent.com` 并发竞速探测；
  - 自动排除 `@deepseek-ai/*` 官方内置包、`link:`/`file:` 本地开发链接插件与只读包；
  - 执行标准 SemVer 2.0.0 版本比对与 `engines.dsh` 兼容性校验，发现新版后在右下角 `shell.overlay` 弹出原生主题风格的确认卡片，支持自由勾选、**确认更新 / 稍后提醒 / 忽略此版本**。
- **检测到 DeepSeek Harness 本体版本升级后，自动强制更新已安装插件（绝不改动本体）**：
  - 持久化记录上次运行时的 DSH 本体版本 `lastKnownCoreVersion`（纯只读监测，不下载、不覆盖、不修改 DSH 本体）；
  - 每次启动对比当前运行中的 DSH 版本，一旦检测到 `currentCoreVersion > lastKnownCoreVersion`（说明本机 DSH 本体已更新），立即跳过确认询问、忽略列表与失败冷却，自动强制拉取并更新全部兼容的已安装插件；
  - 默认开启 `forcePullGithubHeadOnCoreUpgrade`：DSH 本体升级后，即使 GitHub 跟踪分支插件尚未提升 `package.json` 版本号，也会重新拉取该分支最新提交以获取面向新版 DSH 的兼容修复；
  - 离线容错：若本体升级后的首次启动处于离线状态导致上游完全不可达，保留旧版 `lastKnownCoreVersion`，待下次联网启动时自动补做同步。
- **三层安全更新通道与事务回滚**：
  1. 优先调用 DSH `0.2.2+ / 0.3.0-rc.1` 原生 `ctx.pluginManager.updateBundle`；
  2. 兼容回落原生 `installBundle` / `removeBundle + installBundle`（失败自动恢复旧版本）；
  3. 针对 GitHub 分支插件或命令行通道：更新前自动快照 `package.json` 与 `pnpm-lock.yaml`，支持自动绕过 `minimumReleaseAge` 观察期限制与镜像源回退官方源，更新后严格校验版本号，失败自动还原快照并重新对齐 `node_modules`。
- **完整设置面板 & 中英双语**：
  - 在 **设置 → 插件智能更新** 提供只读本体版本监测卡、手动「立即强制拉取同步全部插件」、手动检测、单包/全部更新、忽略版本恢复、镜像源切换（`npmjs` / `npmmirror` / 自定义源）及最近更新历史。
- **零运行时依赖 & 严格鉴权**：
  - Host 端仅使用 Node.js 内置模块，Client 端仅依赖 DSH 模块表中的 `react` 与 `--dsw-*` 设计变量；
  - 优先使用 DSH `0.2.2+ / 0.3.0-rc.1` 的 `ctx.connection.fetch.register` 注册 `/api/dsh-smart-updater/*`（自动继承宿主 owner Peer 鉴权与 Host/Origin 校验），旧版 `0.2.1` 回落 `webServer.register` 时强制校验 `connection.admit` / `requestRejection` 与写操作回环地址（非回环返回 `403`）。

---

## 快速安装

环境要求：**Node.js ≥ 20**，**DeepSeek Harness ≥ 0.2.1**（已适配最新 `0.2.2-rc.5` 与 `0.3.0-rc.1`）。

### 方式一：通过 DSH 图形界面安装（推荐）

打开 DeepSeek Harness → **插件** → **添加插件**，输入以下任一格式并确认：

```text
github:shxtmaker/dsh-plugin-auto-updater
```

### 方式二：通过 DSH CLI 安装

```bash
# Desktop 桌面端 profile
dsh plugin --profile desktop add github:shxtmaker/dsh-plugin-auto-updater

# Web / CLI profile
dsh plugin --profile web add github:shxtmaker/dsh-plugin-auto-updater
```

### 方式三：本地源码目录安装（开发调试）

```bash
git clone https://github.com/shxtmaker/dsh-plugin-auto-updater.git
dsh plugin --profile desktop add link:/absolute/path/to/dsh-plugin-auto-updater
```

安装完成后**重启 DeepSeek Harness**，即可在 **设置 → 插件智能更新** 中查看状态与策略配置。

---

## 工作流程

```text
打开 DeepSeek Harness
  │
  ├─► 读取当前运行中的 DSH 本体版本（只读）并对比上次记录 lastKnownCoreVersion
  │     │
  │     ├─► [本体已升级: current > lastKnown]
  │     │     └─► 自动跳过询问 / 忽略 / 冷却 → 强制拉取并更新全部兼容的 npm & GitHub 插件
  │     │           ├─► 在线完成 → 写入新 lastKnownCoreVersion 并展示同步结果
  │     │           └─► 完全离线 → 保留旧 lastKnownCoreVersion，下次联网启动自动重试
  │     │
  │     └─► [本体未变化]
  │           └─► 启动延时后后台扫描已安装第三方插件（npm + GitHub）
  │                 ├─► 均已最新 → 保持静默，不打扰使用
  │                 └─► 发现新版 → 右下角 shell.overlay 弹出确认卡片
  │                       ├─► 用户点击「确认更新」→ 事务化更新 + 校验 + 失败自动回滚
  │                       ├─► 用户点击「稍后提醒」→ 本次会话隐藏
  │                       └─► 用户点击「忽略此版本」→ 记录忽略，可在设置页随时恢复
```

---

## 配置项说明

所有常用开关可在 **设置 → 插件智能更新** 中即时修改（持久化至 `~/.dsh/plugins-data/dsh-smart-updater/state.json`），也可在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 中按 `id: dsh-smart-updater` 覆盖默认值：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `checkPluginsOnStartup` | `true` | 打开 DSH 时自动检测已安装第三方插件 |
| `askBeforePluginUpdate` | `true` | 发现新版本时先弹窗询问用户，确认后再更新；设为 `false` 则静默直更 |
| `forceUpdatePluginsOnCoreUpgrade` | `true` | 检测到 DSH 本体已更新版本后，自动强制更新全部兼容的已安装插件（不改动本体） |
| `forcePullGithubHeadOnCoreUpgrade` | `true` | 本体升级触发强制更新时，即使 GitHub 插件版本号未变也重新拉取跟踪分支最新提交 |
| `registry` | `"npmjs"` | npm 查询与安装优先源：`npmjs` / `npmmirror` / `custom` |
| `customRegistry` | `""` | 当 `registry` 为 `custom` 时的自定义镜像源 URL |
| `fallbackToOfficial` | `true` | 非官方源查询或安装失败时自动回退 npm 官方源 |
| `includePrereleasePlugins` | `false` | 是否将插件的 `next`/`rc`/`beta`/`alpha` 预发布 tag 纳入更新提示 |
| `startupDelayMs` | `4000` | 启动后延迟检测毫秒数 |
| `checkIntervalMs` | `14400000` | 后台定期复查间隔（默认 4 小时） |
| `cooldownMs` | `43200000` | 单插件更新失败后的后台自动重试冷却期（默认 12 小时） |

---

## 项目结构

```text
dsh-plugin-auto-updater/
├── package.json                # DSH bundle + client 清单（manifestVersion: 1，零运行时依赖）
├── cordis.patch.yml            # Bundle patch：注入 dsh-smart-updater 插件行与默认配置
├── icon.svg                    # 插件矢量图标
├── locale/
│   ├── zh.json                 # 中文展示元数据
│   └── en.json                 # 英文展示元数据
├── lib/
│   ├── index.js                # Cordis Host 入口与编排器（本体版本升级监测 + 定时调度）
│   ├── plugin-updater.js       # 插件发现、双源版本对比、询问状态机、本体升级强制同步与回滚
│   ├── registry.js             # npm 多源回退 + GitHub jsDelivr/raw 并发竞速解析
│   ├── env.js                  # 只读运行态识别（Desktop / CLI、DSH 版本、profile 与内置工具定位）
│   ├── semver.js               # 零依赖 SemVer 2.0.0 解析、排序与 engines.dsh 范围评估
│   ├── state.js                # 原子状态文件持久化与滚动日志
│   ├── routes.js               # /api/dsh-smart-updater/* 鉴权路由（Fetch + Legacy 回落）
│   └── client.js               # 浏览器端 UI（shell.overlay 确认卡片 + settings.section 设置页）
├── scripts/
│   └── smoke-check.mjs         # 只读诊断冒烟脚本（检测本机真实 DSH 环境，零副作用）
└── tests/                      # Node 内置测试套件（node --test tests/*.test.mjs）
```

---

## 开源生态调研与参考

本项目在设计前调研了 DeepSeek Harness 官方 `@deepseek-ai/dsh-plugin-manager@0.3.0-rc.1`、`@deepseek-ai/dsh-client-connection@0.3.0-rc.1` 接口及 `awesome-dsh-plugin` 社区目录中的代表性更新插件：

- `1708994293-hue/dsh-auto-update`：借鉴了启动后在 `shell.overlay` 展示确认卡片的交互模式，并补齐了 GitHub 插件支持与本体升级强制更新机制；
- `wy7779/dsh-plugin-autoupdater`：借鉴了调用原生 `ctx.pluginManager` 与 `already-installed` 卸载重装恢复旧版的路径；
- `fengzhiyushui/dsh-plugins-update`：借鉴了适配 `0.2.2+` 的 `connection.fetch.register` 鉴权路由、GitHub 分支/子路径双 CDN 竞速及 `minimumReleaseAge` 穿透与快照回滚设计；
- `Airmetro/dsh-update-checker`：借鉴了多布局 profile（`hoisted` / pnpm `isolated`）与桌面端运行态识别经验。

---

## 开发与测试

```bash
# 全量语法检查
pnpm run check

# 运行全部单元测试与集成测试（零第三方依赖）
pnpm test

# 只读冒烟测试（检测本机 DSH 版本与已安装插件，不执行任何写操作）
pnpm run smoke

# 验证打包产物
pnpm pack
```

---

## English Summary

**`dsh-plugin-auto-updater`** (`dsh-smart-updater`) is a zero-dependency Cordis plugin for **DeepSeek Harness (`>=0.2.1`, tested with `0.3.0-rc.1`)**:

1. **Startup Plugin Check with Confirmation**: Automatically scans installed third-party plugins (both **npm** and **GitHub** repos/branches/subpaths) on launch, checks SemVer & `engines.dsh` compatibility, and asks for your confirmation in a native-styled overlay before updating (with manifest/lockfile snapshots and automatic rollback).
2. **Forced Plugin Sync After DSH Core Upgrades (Read-Only Core Observer)**: Tracks the last observed DeepSeek Harness version without ever modifying DSH itself. Whenever your local DSH core version increases, it automatically bypasses prompts/skips/cooldowns and force-pulls updates for all compatible installed plugins (including re-pulling tracked GitHub branches).

Install via CLI:
```bash
dsh plugin --profile desktop add github:shxtmaker/dsh-plugin-auto-updater
```

## License

[MIT](./LICENSE)
