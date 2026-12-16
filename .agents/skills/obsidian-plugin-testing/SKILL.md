---
name: obsidian-plugin-testing
description: 验证本机任意 Obsidian 第三方插件的界面与功能是否真的生效——参数自动发现、沙箱单测、构建产物验证、obsidian eval 实机 DOM/CSS 断言、cua-driver MCP 窗口定位/无损截图/响应式尺寸切换与真实 UI 交互，以及部署与热重载/重启。开发或修改任何 OB 插件后要复测、排查布局不等高或筛选排序不对、确认弹窗与响应式渲染、或换版本后验证界面状态时使用。
agent_created: true
---

# Obsidian 插件测试（通用）

按「能测量出来的就不靠眼睛」的顺序验证**任意**插件，避免把「看起来没问题」当成「验证过」。

本 skill 不预置任何插件的 DOM 类名：**先探测目标页结构，再按模板写断言**。目标插件的唯一必需输入是源码仓路径。

## 三层分工原则

| 层级 | 工具 | 负责范围 | 原则 |
| --- | --- | --- | --- |
| Layer 1 构建与单测 | `scripts/deploy.ps1` / `npm test` | 参数发现、构建打包、纯函数契约单测、安全部署三件套 | 绝不覆盖 `data.json` |
| Layer 2 内部精确断言（主力） | `obsidian eval`（官方 CLI） | DOM 类名与控件探测、亚像素几何、CSS 计算样式、manifest 校验、双窗口 `console.error` 计数 | 判定一律落到数字上 |
| Layer 3 窗口操控与视觉取证 | `cua-driver` MCP（主路径）；`scripts/win_shot.py`（兜底） | `list_windows` 多窗口区分、`get_window_state` 原生分辨率截图落盘、`zoom` 局部核查、`set_window_frame` 响应式宽度测试、真实快捷键/UIA 交互 | 默认优先 MCP；仅无 MCP 或需超 500px 无 padding 放大时降级 `win_shot.py` |

## 适用场景

- 开发/修改完任意 OB 插件，跑一遍自动复测基线（部署 → 加载 → 渲染 → 零报错 → 视觉取证）
- 排查布局问题（同行不等高、间距不对、控件换行、序号没居中、窄/宽窗口响应式错位）
- 排查筛选/排序/搜索结果不对，或需要验证快捷键/焦点/原生菜单等真实用户态交互
- 部署到 vault 后确认版本、名称、设置页与 popout 窗口状态
- 需要给 README 拍新截图

## 环境常量与参数发现

| 项 | 值 |
| --- | --- |
| Vault | 优先读环境变量 `OBSIDIAN_VAULT`，未设置时默认 `D:/Sync/AmosNote` |
| 目标插件 id / name / version | 运行时读 `<源码仓>/manifest.json` |
| 插件目录 | `<vault>/.obsidian/plugins/<id>`（由 id 推得） |
| 源码仓路径 | 调用时给定，唯一必需输入 |

**部署只覆盖 `main.js`、`manifest.json`、`styles.css`，绝不覆盖 `data.json`**——个人备注、配置、偏好都在里面。

## 通用复测工作流

### Step 0 参数发现与改动定位

从 `<源码仓>/manifest.json` 读 id / name / version；按改动类型预先确定 Step 4 的重载方式（见下方重载决策表）。插件无源码仓、只测已安装状态时，id 直接取自 vault 内 `<插件目录>/manifest.json`。

### Step 1 部署

Windows 一条命令（推荐）：

```powershell
scripts/deploy.ps1 -Repo <源码仓> [-Vault <vault>] [-SkipTest] [-Restart]
```

或手动等效：

```powershell
cd <源码仓>; npm run build
Copy-Item main.js,manifest.json,styles.css "<vault>/.obsidian/plugins/<id>/" -Force
```

不同插件仓库脚本不一：`package.json` 有 `build` / `test` script 才跑对应步骤，没有就跳过，别硬套。

### Step 2 沙箱单测

```powershell
npm test    # 有 test script 才跑
```

测纯函数契约（排序、筛选、解析、迁移）。**布局类问题这层测不出来**：假 DOM 没有排版引擎，`getBoundingClientRect()` 恒为 0。

### Step 3 产物一致性

区分两个检查目的：

- **开发期验证产物与源码同步**：如果改动了 `src/`，确保 Step 1 已重新跑过 `npm run build`（或运行项目自带的构建一致性测试）。改了源码却不 rebuild，会让「构建一致」类测试报 `RangeError: Array buffer allocation failed`——这不是内存问题，是产物落后于源码。
- **提交 / 发布前防漏检**：检查构建产物是否有未提交改动：

```powershell
git diff --exit-code -- main.js styles.css
```

### Step 4 实机 DOM / 像素断言（主力）

在 vault 目录下执行官方 CLI（不是 MCP）：

```powershell
cd <vault>
obsidian eval code='(() => { /* IIFE */ })()'
```

要点：

- 必须 IIFE 包一层，否则拿不到返回值
- 设置窗口（含 popout）的 document 取 `app.setting.win.document`，`activeDocument` 是主窗口
- **先探测、再断言**：探测片段见 `references/probe.md`（tab 枚举 / 类名统计 / 控件清单 / 几何采集）
- 断言片段见 `references/assertions.md`：L1 通用基线（任何插件直接用）+ L2 参数化模板（探测后填空）
- 新插件第一步先跑 probe 0 定位界面挂哪：插件自有设置 tab？注入原生 `community-plugins` 页？还是自定义视图？定位错了断言必然空集
- 收尾检查 `console.error` 计数为 0（用 L1.4 双窗口现场钩子，覆盖主窗口与 popout 设置窗口）

### Step 5 窗口操控、响应式测试与视觉取证（`cua-driver` MCP 主路径）

详细参数模板见 `references/cua-workflows.md`。主路径直接调用已连接的 `cua-driver` MCP 工具（**不要在 `run_command` 隔离桌面下跑 `cua-driver` CLI**，见坑 20）：

1. **预检与多窗口定位**：调用 `health_report({})` 确认驱动可用，再调用 `list_windows({ app: "Obsidian", session: "ob-test" })` 枚举主窗口与 popout 窗口的 `pid` 与 `window_id`（HWND）；需要精确初始 `bounds` 供后续还原时，用 `run_script({ script: "return await cua.listWindows({ pid });", session: "ob-test" })` 获取。
2. **原生分辨率整窗截图落盘**：调用 `get_window_state({ pid, window_id, include_accessibility_tree: false, max_image_dimension: 0, screenshot_out_file: "<输出.png>", session: "ob-test" })` 直接保存高清 PNG 到磁盘，跳过 UIA 扫描，也不向对话历史塞入大尺寸 base64 图片。
3. **局部细节放大核查**：先在会话内调一次 `get_window_state(..., include_accessibility_tree: false)`，再调 `zoom({ pid, window_id, x1, y1, x2, y2, session })` 放大查看小字号或边框对齐，无需再手动计算 40–50px chrome 偏移。
4. **响应式窗口宽度测试（按需）**：用 `run_script` 保存初始 `bounds` → `set_window_frame` 切换窄/宽尺寸 → 用 `obsidian eval` 重跑 L2.1–L2.3 几何断言 → Step 6 还原窗口尺寸。
5. **真实用户态交互（按需）**：在 Electron（`Chrome_WidgetWin_1`）上，窗口截图、`zoom`、调尺寸、有界 UIA 读、后台 `launch_app`、`verify_state` 与录屏均可后台运行；而 `hotkey`、`press_key` 与无 `InvokePattern` 的点击在后台会返回 `background_unavailable` 或无响应（见坑 21）。DOM 操作优先用 `obsidian eval`，仅在确需真实键鼠且获授权时单步传 `delivery_mode: "foreground"`。读取 Electron UIA 树必须带 `query` 或 `max_elements`/`max_depth` 上界。

**降级兜底**：仅当 `cua-driver` MCP 不可用，或需要超过 500px 宽且无 padding 的整数倍像素放大时，才退回 `scripts/win_shot.py --hwnd <window_id> "<输出.png>" [x y w h [factor]]`（或传现查窗口标题）。

抓完图让视觉模型回答**具体问题**（旧文案残留、密钥/域名泄露、遮挡空白），不要问「好不好看」。长会话或批量多图核查建议交由子代理读盘返回纯文字结论。

### Step 6 收尾卫生

- 如果调用过 `set_window_frame` 调整窗口尺寸/位置，用 Step 5 开头记录的初始 `bounds` 原样恢复
- 如果启用过 `cua-driver` 会话或录屏，调用 `stop_recording` / `end_session` 清理
- 测试动过的排序/筛选等偏好：用界面上同样的 `change` 事件改回原值，**不手改 `data.json`**
- 关掉测试打开的弹窗（作用域限定 `.modal-container .modal-header-button`，见坑 4）
- 设置窗口恢复测试前状态（原来关着就关掉）
- 报告给数字证据（坐标相等、行数、单调性），不给「看起来没问题」

## 重启与热重载

按代价从小到大选：

| 场景 | 做法 | 代价 |
| --- | --- | --- |
| 只换了 `main.js`，插件已加载 | `app.plugins.disablePlugin(id)` 后 `enablePlugin(id)` | 1–2 秒，设置窗不关 |
| 改了 `manifest.json`（名称、版本） | `obsidian command id=app:reload` | 重载渲染进程，设置窗会关 |
| 想用官方命令重启 App | `obsidian restart` | 窗口全关再起，约 8–15 秒 |
| 只重载 vault 内容 | `obsidian reload` | 不动插件实例 |
| Obsidian 没在运行 | 优先调用 `cua-driver` `launch_app({ name: "Obsidian" })` 后台启动（或 `Obsidian.exe <vault 路径>`） | 冷启动，起来前 `eval` 只回空 |

要点：

- `obsidian` 命令必须在 vault 目录下执行，否则找不到目标实例
- **首次执行 `obsidian eval` 前必须先查进程**（`Get-Process -Name Obsidian -ErrorAction SilentlyContinue`）：当 Obsidian 未运行时直接调用 `obsidian eval`，Windows CLI 会把 `Obsidian.exe` GUI 作为直接子进程冷启动并继承管道句柄，导致命令无限挂起（见坑 24）。确认未运行后再用 `cua-driver` `launch_app` 或 `safe-launch` 分离启动。
- 用 Python `subprocess.run` 封装 `obsidian eval` 时必须带硬超时（如 `timeout=15`）与 `stdin=subprocess.DEVNULL`，`run_command` 调用建议配 `NotificationTimeoutSeconds`。
- manifest 缓存只有 `app:reload` 之后才刷新；只 `disable/enable` 时改名称或版本不会生效（内存里还是旧 manifest）
- 重启后先跑 `obsidian eval code='(() => "alive:" + !!window.app)()'` 确认活着，再继续断言

## 常见坑

完整清单见 `references/pitfalls.md`（断言侧 / 环境工具侧 / 开发侧三类，实测沉淀）。高频四条：

1. 断言前先定位界面挂哪，否则空集白测（count=0 的断言是空过，不算验证）
2. DOM 序 ≠ 视觉序（`style.order` / grid 重排），等高断言按 top 分组
3. `display:none` 的无障碍元素 rect 全 0 是正常，先查 computed style 再下结论
4. 关弹窗按钮必须作用域限定 `.modal-container .modal-header-button`——设置窗口是 popout 时，无作用域点击会误关整个设置窗口

## 资源

- `references/cua-workflows.md`：`cua-driver` MCP 实操配方（多窗口定位、无损截图落盘、`zoom`、响应式尺寸切换、Electron 交互边界）
- `references/probe.md`：DOM 结构探测片段（先探测再断言）
- `references/assertions.md`：分层断言库（L1 通用基线 / L2 参数化模板 / L3 实战样例）
- `references/pitfalls.md`：常见坑清单（24 条，含 `cua-driver` + Electron 实测经验）
- `scripts/deploy.ps1`：Windows 原生一键部署（manifest 参数发现 → build → 可选单测 → 复制三件套）
- `scripts/deploy.sh`：Unix / Git Bash 部署脚本
- `scripts/win_shot.py`：Fallback 截图脚本（仅在无 `cua-driver` MCP 或需超 500px 无 padding 整数倍放大时使用，支持 `--hwnd`）
