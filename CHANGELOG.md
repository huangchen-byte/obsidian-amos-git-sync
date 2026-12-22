# 1.0.4

增强差异对比视图与冲突对比弹窗的交互体验，支持拖拽调整分栏分割线、划选复制文本内容，并修复反复切换折叠未更改片段失效的问题。

## 变更内容

- **可拖拽分栏分割线**：在差异对比视图（`DiffView`）与冲突对比弹窗（`ConflictDiffModal`）的左右/上下两栏之间新增可拖拽分割线（`15% ~ 85%` 限位），支持双击复位至 `50%`，并在刷新或重渲染时保持当前比例。
- **支持划选复制内容**：为差异内容单元格开启文本选择（自动排除行号与勾选列，互不串选另一侧）；原左键横向拖拽平移改为 `Alt + 左键` 触发，避免与文本划选冲突。
- **修复未更改片段折叠切换**：修复在差异对比视图中展开未更改片段后，再次点击收起按钮因残留 `is-expanded` 状态而不生效的问题。

# 1.0.3

移除设置页 `setControlValue` 中的多余类型断言及未使用的类型导入，完成 Obsidian 官方插件审核源码告警清零。

## 变更内容

- **类型清理**：移除 `src/settings/settings-tab.ts` 中多余的 `as PanelViewMode` 断言及未使用的 `PanelViewMode` 类型导入。

# 1.0.2

全面适配 Obsidian `1.15.1+`，将设置页迁移至官方声明式设置 API，并清零官方插件审核全部代码警告与建议项。

## 变更内容

- **声明式设置页**：`SyncSettingTab` 迁移至 `getSettingDefinitions()`、`getControlValue()` 与 `setControlValue()`，插件设置项可被 Obsidian 全局设置搜索直接索引；重置同步状态按钮改用 `setDestructive()`。
- **最低版本与文档更新**：将 `manifest.json` 的 `minAppVersion`、`versions.json`、中英文 README 以及封面图统一更新为支持 Obsidian `1.15.1+`。

# 1.0.1

修复 Obsidian 官方插件审核报告中的代码规范、跨窗口兼容、CSS 与文档问题，并补充构建溯源证明。

## 变更内容

- **配置目录动态适配**：`.gitignore` 默认忽略规则与预设规则改为通过 `vault.configDir` 动态生成，兼容自定义配置目录。
- **Obsidian DOM 与跨窗口规范**：将 Diff 视图与冲突对比弹窗中的原生 `document.createElement` / `document.createDocumentFragment` 替换为 Obsidian 的 `createEl` / `createSpan` / `createFragment`；适配 `instanceOf(HTMLElement)` 与 `window.requestAnimationFrame()`。
- **异步与类型安全**：将 `SyncSettingTab.display()` 改为同步签名并防止重复渲染竞态；补全 `workspace.revealLeaf()` 的 `await` 与异步事件回调包裹；消除 `any`、多余非空断言、未安全赋值、多余转义符及未使用导入/变量。
- **样式与文档**：移除 `styles.css` 中全部 `!important` 声明并改用更高权重选择器；将根目录 `README.md` 切换为纯英文文档并将中文文档迁移至 `README.zh-CN.md`。
- **发布安全**：在 GitHub Release 工作流中接入 `actions/attest-build-provenance`，为发布产物生成构建溯源证明。

# 1.0.0

Amos Git Sync（`amos-git-sync`）首个正式版本发布，面向 Obsidian 桌面端与移动端（最低版本 `1.11.4`）提供基于 Git 托管平台 REST API 的免本地 Git 双向同步与侧边栏版本控制能力。

## 核心特性

- **四大 Git 平台原生直连**：支持 Gitee、GitHub、GitLab（含自托管实例）与 Gitea（含自托管实例），支持粘贴仓库 URL 一键识别填充，并自动拉取缓存远端分支列表。
- **侧边栏类 IDE Git 面板**：支持目录树 / 扁平双视图切换、本地/远端/冲突分组折叠、状态筛选芯片、面板内即打即搜（TreeSpeedSearch）、文件/文件夹/分组级勾选暂存、历史提交信息复用、一键插入当前笔记链接、拖拽调整提交框高度以及 `Ctrl/Cmd + Enter` 快捷提交。
- **可视化 Diff 与 Hunk 级局部提交**：内置左右分栏 / 上下对比双模式 Diff 视图，支持未变更行折叠与滚动同步；支持逐变更块（Hunk）勾选局部提交或单块还原，外部修改/删除/重命名时自动失效保护。
- **三向合并与可视化冲突解决**：基于设备本地 `localStorage` 按仓库隔离维护三向同步基线，支持较新时间优先 / 远端优先 / 本地优先自动策略，并提供可视化冲突对比与逐行/逐块合并弹窗。
- **提交前 Vault 校验与灵活同步模式**：内置大文件体积阈值检测、Markdown Frontmatter 校验与未完成待办 `- [ ]` 提醒（支持菜单一键跳过）；四平台均支持单次批量提交（`batch`）与逐文件提交（`per-file`），支持启动同步、定时同步与同步计划预览（写入 `_amos-git-sync-log.md`）。
- **`.gitignore` 管理与钥匙串凭证安全**：自动生成并解析根目录 `.gitignore`（设置页内置编辑器与预设恢复）；在 Obsidian `1.11.4+` 优先使用内置 `SecretStorage` 钥匙串管理令牌，写入 `data.json` 时自动置空明文令牌；自动跟随系统语言切换中英文界面。
