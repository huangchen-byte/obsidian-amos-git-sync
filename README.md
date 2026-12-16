![Amos Git Sync Cover](assets/cover.svg)

# Amos Git Sync (`amos-git-sync`)

**简体中文** | [English](README.en.md)

一款基于 Git 托管平台 REST API 的 Obsidian 双向同步与侧边栏版本控制插件。无需在本地安装 `git` 客户端，桌面端与移动端均可直接使用（要求 Obsidian `1.11.4` 及以上版本）。

## 核心特性

### 1. 多托管平台与快速配置
- **支持 4 大平台**：Gitee、GitHub、GitLab（支持自托管实例）、Gitea（支持自托管实例）。
- **URL 一键解析**：在设置页粘贴仓库 URL，即可自动识别平台、实例地址、拥有者（Owner）与仓库名。
- **远端分支自动获取**：自动拉取目标仓库分支列表并缓存 5 分钟，支持快速切换同步分支。
- **多仓库基线隔离**：三向同步基线按远端仓库维度保存在设备本地 `localStorage` 中，切换仓库互不干扰，且不会因 iCloud 等网盘同步 `data.json` 而污染基线。

### 2. 侧边栏 Git 面板
- **双视图切换**：支持目录树视图（Tree）与扁平列表视图（Flat），按「本地变更」「远端变更」「冲突」分组展示并支持折叠。
- **快速过滤与搜索**：支持按全部 / 本地 / 远端 / 冲突筛选；面板聚焦时可直接键入字符唤起搜索框（TreeSpeedSearch），按 `Esc` 清空或收起。
- **精细勾选与提交**：支持按单个文件、整个文件夹或全部分组勾选暂存；底部提交框支持拖拽调整高度、50 字符计数提示、历史提交信息复用、一键插入当前笔记链接以及 `Ctrl/Cmd + Enter` 快捷提交。
- **响应式操作栏与快捷设置**：侧边栏较窄（`< 310px`）时自动将操作按钮折叠为 Split Button；齿轮弹窗可直接切换提交模式、开关提交前检查项与状态徽标。
- **右键上下文菜单**：支持查看 Diff、打开文件、复制相对路径、在系统文件夹中显示（桌面端）、将路径追加到 `.gitignore`、放弃单文件或整个目录的本地修改、打开冲突解决流程。

### 3. Diff 对比与 Hunk 级局部提交
- **双模式 Diff 视图**：支持左右分栏（Split）与上下对比（Vertical）切换，支持折叠未变更行、滚动同步与拖拽滚动。
- **按变更块（Hunk）局部提交**：在 Diff 视图中可逐块勾选本次需要提交的代码/文本片段，未勾选的修改保留在本地工作区，并支持单块一键还原。
- **变更失效保护**：当本地文件被外部编辑、删除或重命名时，插件会自动使该文件已过期的局部选块失效，防止提交错位内容。
- **标记为已同步**：对于内容一致但因换行符或历史原因产生哈希差异的文件，可在 Diff 视图中直接标记为已同步。

### 4. 三向合并与可视化冲突解决
- **自动冲突策略**：支持配置默认冲突处理策略——较新修改时间优先（`mtime`）、远端优先（`remote`）或本地优先（`local`）。
- **交互式冲突解决**：存在双向修改冲突时，面板顶部展示冲突提示条，支持通过可视化对比与合并弹窗逐文件、逐行或逐块选择保留本地、采用远端或手动合并内容。

### 5. 提交前 Vault 校验（Pre-commit Checks）
- **大文件检测**：检测待提交文件是否超过体积阈值（默认 `10 MB`，设为 `0` 关闭）。
- **Frontmatter 校验**：可选检查 Markdown 文件顶部的 YAML Frontmatter 是否缺失或格式异常。
- **未完成待办提醒**：可选统计待提交 Markdown 文件中未勾选的 `- [ ]` 待办事项。
- 如确需直接推送，可通过提交按钮下拉菜单选择「跳过检查并提交」。

### 6. 灵活的同步策略与忽略规则
- **两种提交模式**：支持将多文件增删改合并为单次提交的批量模式（`batch`，四个平台均已支持）以及逐文件提交模式（`per-file`）。
- **自动化同步**：支持「启动时自动同步」与按分钟间隔执行的「定时自动同步」。
- **同步计划预览**：通过命令面板运行同步预览，不修改本地或远端文件，将完整同步计划写入仓库根目录诊断日志 `_amos-git-sync-log.md`。
- **`.gitignore` 管理**：使用标准 `ignore` 语法解析根目录 `.gitignore`，首次运行自动生成默认忽略规则，并在设置页提供在线编辑与预设规则恢复功能。

### 7. 凭证安全与多语言
- **钥匙串优先存储**：在 Obsidian `1.11.4+` 中优先使用内置 `secretStorage` 管理访问令牌，支持在弹窗中搜索、新增、切换和查看已保存的密钥；保存 `data.json` 时自动清空明文令牌。在不支持 `secretStorage` 的旧环境下降级保存至 `data.json`。
- **中英文界面**：自动跟随 Obsidian 语言设置切换简体中文与英文。

---

## 安装方式

### 手动安装
1. 获取构建产物 `main.js`、`manifest.json`、`styles.css`。
2. 在你的 Vault 目录下创建插件目录：`<你的 Vault>/.obsidian/plugins/amos-git-sync/`。
3. 将上述 3 个文件放入该目录。
4. 打开 Obsidian **设置 → 第三方插件**，刷新列表并启用 **Amos Git Sync**。

### 从源码构建
需要 Node.js 与 npm 环境：

```bash
npm install
npm run build
```

构建完成后，将项目根目录下的 `main.js`、`manifest.json`、`styles.css` 复制到 `<你的 Vault>/.obsidian/plugins/amos-git-sync/` 目录即可。

---

## 快速配置

打开 Obsidian **设置 → Amos Git Sync**：

1. 选择目标托管平台（Gitee / GitHub / GitLab / Gitea），或在快捷输入框中直接粘贴仓库 URL 完成自动填充。
2. 配置对应平台的访问令牌（Token），点击测试连接以验证权限：
   - **Gitee**：设置 → 安全设置 → 私人令牌，需勾选 `projects` 权限（默认分支 `master`）。
   - **GitHub**：Settings → Developer settings → Personal access tokens，需勾选 `repo` 权限（默认分支 `main`）。
   - **GitLab**：Settings → Access Tokens，需具备仓库读写权限；支持填写自托管实例 URL（默认 `https://gitlab.com`，默认分支 `main`）。
   - **Gitea**：Settings → Applications → Generate Token，需具备仓库读写权限；支持填写自托管实例 URL（默认 `https://gitea.com`，默认分支 `main`）。
3. 选择同步分支，按需开启自动同步、冲突策略、面板显示方式及提交前校验项。

---

## 命令与快捷键

### 命令面板
| 命令 ID | 中文名称 | 说明 |
| --- | --- | --- |
| `sync-now` | 立即同步 | 按当前配置执行一次完整双向同步 |
| `sync-preview` | 预览同步计划 | 仅计算同步计划并写入 `_amos-git-sync-log.md`，不执行实际改动 |
| `open-git-panel` | 打开 Git 面板 | 在右侧边栏打开或聚焦 Git 变更面板 |
| `reset-sync-state` | 重置同步状态（当前仓库） | 清空当前远端仓库的本地同步基线与局部选块缓存 |

### 面板快捷键
- **面板内直接打字**：唤起并聚焦文件搜索框
- **`Esc`**：清空搜索词或收起搜索框
- **`Ctrl + Enter` / `Cmd + Enter`**（提交信息输入框内）：立即提交当前勾选的变更

---

## 默认 `.gitignore` 规则

当 Vault 根目录不存在 `.gitignore` 时，插件会自动创建并写入以下默认排除规则：

```gitignore
.git
_amos-git-sync-log.md
.trash
.obsidian/workspace.json
.obsidian/workspace-mobile.json
.obsidian/plugins/amos-git-sync/data.json
```

---

## 开发与测试

### 目录结构
```text
src/
├── backends/      # Gitee / GitHub / GitLab / Gitea 后端与批量提交实现
├── core/          # 同步引擎、三向规划器、局部暂存、.gitignore、Token 管理与提交前校验
├── settings/      # 插件设置页、平台配置与密钥选择弹窗
├── types/         # 后端、设置、同步计划与局部提交类型定义
├── ui/            # 侧边栏 Git 面板、Diff 视图、文件树、冲突解决与确认弹窗
├── utils/         # Diff 补丁拼装、Git Blob 哈希、文本处理与中英文 i18n
└── main.ts        # 插件生命周期、命令注册、状态栏与持久化管理
scripts/           # 单元测试运行脚本与局部提交测试套件
```

### 常用脚本
```bash
npm run dev        # 监听模式构建（esbuild）
npm run typecheck  # TypeScript 类型检查（tsc --noEmit）
npm test           # 运行引擎、UI 面板与局部提交测试套件
npm run build      # 执行类型检查并输出生产构建 main.js
```

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
