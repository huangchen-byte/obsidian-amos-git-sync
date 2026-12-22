# AGENTS.md — 架构说明与维护规范

本文档定义 **Amos Git Sync** (`amos-git-sync`) 的模块职责划分、状态与官方审核约束及构建发布规范。所有后续维护、重构与新功能开发均须遵守。

---

## 1. 模块分层与职责

源码位于 `src/`，按单向职责划分为四层，下层模块引用入口类 `CloudSyncPlugin` 时统一使用 `import type` 以避免运行时循环依赖：

* **类型与通用工具层**：`src/types/`（`StorageBackend`、同步计划、Hunk 局部提交与 `SyncSettings` 类型定义）、`src/utils/`（`gitBlobSha1` 哈希、行级 Diff/Hunk 构造、UTF-8 换行规范化与 `i18n.ts` 中英文词表，仅依赖 `obsidian` 与内置 Web API）。
* **托管平台后端层**：`src/backends/`（`base.ts` Git Data REST 公共基类，`gitee.ts`、`github.ts`、`gitlab.ts`、`gitea.ts` 四平台实现及 `index.ts` 的 `createBackend` 工厂）。
* **核心同步领域层**：`src/core/`（`engine.ts` 三向同步与 `batch` / `per-file` 提交引擎、`sync-planner.ts` 变更规划、`remote-guard.ts` 远端快照合成与防陈旧覆盖、`partial-stage.ts` Hunk 级局部暂存与外部变更失效保护、`gitignore.ts`、`vault-checks.ts` 大文件/Frontmatter/待办预检、`token-manager.ts` `SecretStorage` 钥匙串管理）。
* **界面、设置与入口层**：`src/ui/`（侧边栏 `GitPanelView` 及 `git-panel/` 子模块、双模式 `DiffView` 及 `diff/diff-helpers.ts`、可视化冲突解决与对比弹窗 `ConflictDiffModal` 及 `components/` 公共弹窗）、`src/settings/`（适配 Obsidian `1.15.1+` 声明式设置 API 的 `SyncSettingTab`、平台配置与钥匙串选择弹窗）、`src/main.ts`（`CloudSyncPlugin` 入口、状态持久化、视图/命令/自动同步生命周期管理）。

---

## 2. 维护红线（架构与审核约束）

1. **状态与凭证隔离持久化**：
   * **三向基线仅存设备本地**：`syncState` 按 `remoteKeyOf(settings)` 隔离读写于 `app.loadLocalStorage("amos-git-sync-sync-state-v1")`，**严禁写入 `data.json`**（避免 Vault 被 iCloud 等工具跨设备同步时污染其他设备的合并基线）。
   * **钥匙串优先与明文脱敏**：访问令牌优先通过 `TokenManager` 托管于 `app.secretStorage`；当 `secretStorage` 可用时，`savePluginData()` 写入 `data.json` 必须将 `giteeToken`、`githubToken`、`gitlabToken`、`giteaToken` 置空，仅落盘钥匙串键名（`*TokenProfile`）。
2. **Obsidian `1.15.1+` 与官方插件审核规范**：
   * **声明式设置页**：新增或修改设置项须接入 `SyncSettingTab` 的 `getSettingDefinitions()`、`getControlValue()` 与 `setControlValue()` 以支持全局设置搜索；高危操作按钮使用 `setDestructive()`。
   * **跨平台与跨窗口安全**：保持 `isDesktopOnly: false`，禁止引入 Node 专有运行时模块或原生 `fetch`，HTTP 请求统一使用 `requestUrl`；配置目录统一通过 `vault.configDir` 动态获取（禁止硬编码 `.obsidian`）；DOM 操作使用 Obsidian 的 `createEl` / `createDiv` / `createSpan` / `createFragment` 与 `el.instanceOf(HTMLElement)`，定时器与 `requestAnimationFrame` 显式通过 `window.` 调用。
   * **类型与多语言**：禁止 `any`、冗余类型断言与未处理的悬空 Promise；所有界面与通知文案须同步补齐 `src/utils/i18n.ts` 的中英文词条。
3. **样式、交互复用与双语文档规范**：
   * 根目录 `styles.css` 直接作为唯一 CSS 源文件维护（无 `src/styles/` 拼接步骤），**禁止使用 `!important`**，一律通过选择器权重控制样式优先级。
   * Diff 视图（`DiffView`）与冲突对比弹窗（`ConflictDiffModal`）共用 `.amos-git-sync-diff-*` 样式体系，拖拽分栏（`attachDiffSplitter`）与 `Alt + 左键` 横向平移（`attachDragScroll`）等交互逻辑统一复用 `src/ui/diff/diff-helpers.ts`，保持普通左键用于原生文本划选复制。
   * 根目录 `README.md` 保持纯英文（供 Obsidian 官方插件市场检索展示），中文说明同步更新至 `README.zh-CN.md`。

## 3. 常用命令、发版与本机部署

* **类型检查与构建**：修改源码后执行 `npm run typecheck` 与 `npm run build`（即 CI `.github/workflows/ci.yml` 的完整校验链路；注：`package.json` 中的 `npm run test` 指向未纳入版本控制的 `scripts/run-tests.mjs`）。根目录 `main.js` 为 esbuild 构建产物且已被 `.gitignore` 忽略，禁止直接手工编辑 `main.js`，也无需将其提交至 Git。
* **版本发布约定**：发版时同步更新 `manifest.json`、`package.json`、`versions.json`，并在 `CHANGELOG.md` 顶部补充 `# <版本号>` 章节（纯版本号，**不带 `v` 前缀**）；推送形如 `1.0.4` 的纯数字 Git Tag 后，`.github/workflows/release.yml` 会自动调用 `scripts/release-notes.cjs` 提取变更说明、重现构建并上传 `main.js`、`manifest.json`、`styles.css` 三个产物及构建溯源证明。
* **打包后同步部署至本机 Obsidian**：执行 `npm run build` 后，若目标目录 `D:\Sync\AmosNote\.obsidian\plugins\amos-git-sync\` 存在，直接将根目录生成的 `main.js`、`manifest.json`、`styles.css` 复制更新到该目录（禁止覆盖或删除其中的 `data.json`）。
