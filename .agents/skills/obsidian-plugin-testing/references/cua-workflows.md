# `cua-driver` 实操配方（Windows Obsidian / Electron）

在 Obsidian 插件验证中，DOM 结构与 CSS 几何断言继续由 `obsidian eval` 负责；`cua-driver` MCP 负责**窗口发现、后台无损截图落盘、局部原分辨率放大、响应式窗口宽度切换与真实用户态 UI 交互**。

Obsidian 在 Windows 上属于 Electron 应用（窗口类名 `Chrome_WidgetWin_1`），请严格按以下 6 个配方执行。

---

## 1. 环境预检与多窗口定位

每次实机视觉或窗口操作前，先确认 MCP 驱动处于可用状态，再一次性枚举 Obsidian 全部顶层窗口（主窗口与 popout 设置窗口分别有独立的 `pid`、`window_id` 与 `bounds`）：

1. 调用 `health_report({})`：确认 `overall` 为 `"ok"`，且 `ax_capability` 与 `screen_capture_capability` 均为 `"pass"`。
2. 调用 `list_windows({ "app": "Obsidian", "session": "ob-test" })` 枚举当前全部 Obsidian 顶层窗口（主窗口、popout 设置窗口、popout 弹窗各自有独立 `window_id`）。
3. 由于 `list_windows` 文本摘要不包含 `bounds` 坐标，需用 `run_script` 读取精确的初始 `bounds`（`{x, y, width, height}`）供后续 `set_window_frame` 与 Step 6 恢复：
   ```json
   {
     "script": "return await cua.listWindows({ pid: 12345 });",
     "session": "ob-test"
   }
   ```

> 注意：不要在 `run_command` 沙箱或 `exebox-*` 隔离桌面的终端里调用 `cua-driver` CLI，隔离桌面看不到用户真实窗口（见 `pitfalls.md` 坑 20）。

---

## 2. 主路径截图：原生分辨率无损落盘（替代 `win_shot.py`）

需要留存整窗截图、给 README 供图或做视觉回看时，直接调用 `get_window_state` 把 PNG 写入磁盘，并**跳过 UIA 树遍历与 base64 内联图**：

```json
{
  "pid": 12345,
  "window_id": 67890,
  "include_accessibility_tree": false,
  "max_image_dimension": 0,
  "screenshot_out_file": "D:/path/to/shot.png",
  "session": "ob-test"
}
```

参数要点：

- `include_accessibility_tree: false`：避免遍历 Electron 上万个 UIA 节点。
- `max_image_dimension: 0`：按原生分辨率输出，不缩放。
- `screenshot_out_file`：直接输出 PNG 到磁盘文件，不把大尺寸 base64 图片塞进当前对话上下文。
- 上下文卫生：单张精查可直接读取该 PNG 向视觉模型提问；长会话或批量多张截图审查时，建议交由子代理读图并返回纯文字结论。

---

## 3. 局部高清检查：`zoom`（免手动估算 chrome 偏移）

检查小字号文案、1px 边框对齐或局部遮挡时，用 `zoom` 代替人工加减 40–50px 标题栏偏移：

1. 先调用一次 `get_window_state({ "pid": 12345, "window_id": 67890, "include_accessibility_tree": false, "session": "ob-test" })` 建立当前会话的截图帧（若默认缩放过，记录其坐标比例）。
2. 再调用 `zoom`：
   ```json
   {
     "pid": 12345,
     "window_id": 67890,
     "x1": 240,
     "y1": 120,
     "x2": 680,
     "y2": 420,
     "session": "ob-test"
   }
   ```

限制与兜底：

- `zoom` 请求区域在缩放坐标系下的宽度上限为 500px，且驱动会自动在四边外扩 20% padding。
- 如果需要**大于 500px 宽度的精确裁剪**或**无 padding 的整数倍像素最近邻放大**（例如给 README 做局部特写），可降级调用 `python scripts/win_shot.py --hwnd <window_id> <out.png> x y w h [factor]`。

---

## 4. 响应式布局宽度测试与还原：`set_window_frame`

验证插件在窄窗与宽窗下是否发生换行错位、同行不等高或内距越界：

1. 从第 1 步记录原始 `bounds`（例如 `{"x": 100, "y": 80, "width": 1280, "height": 840}`）。
2. 调用 `set_window_frame` 切换到测试宽度（例如窄窗 `760`、双栏 `1100`）：
   ```json
   {
     "pid": 12345,
     "window_id": 67890,
     "x": 100,
     "y": 80,
     "width": 760,
     "height": 840,
     "session": "ob-test"
   }
   ```
3. 等待渲染稳定后，用 `obsidian eval` 复跑 `references/assertions.md` 的 L2.1–L2.3 几何断言，或配合 `get_window_state` 落盘留证。
4. 测试完成后，在 Step 6 用 `set_window_frame` 把原始 `{x, y, width, height}` 原样还原，并核对工具返回值确认恢复成功。

---

## 5. 真实用户态 GUI 交互与 Electron 边界

原则：**DOM 状态变更与控件值读写优先走 `obsidian eval`**（零焦点抢占、结果确定）；`cua-driver` 的优势在于后台观测与窗口管控，而键盘/鼠标输入在 Windows Electron 上存在明确限制（已实机验证）：

- **查 UIA 控件树必须有界**：不要全量拉取 Obsidian 树；必须传 `query` 过滤关键字（注意传 `query` 时匹配预算独立于 `max_elements`），或在不传 `query` 时限制 `max_elements: 60`、`max_depth: 8`。
- **Electron 键盘与点击的后台边界（实测）**：Obsidian 为 `Chrome_WidgetWin_1`，在 `cua-driver 0.72.0` 下，后台 `hotkey`（`key_combo`）与后台 `press_key`（`keystroke`）均会直接返回 `background_unavailable`，而没有 `InvokePattern` 的 Chromium `Group` 元素在后台 `PostMessage` 点击后可能静默无反应。
- **单步前台升级规则**：遇到 `background_unavailable` 时，DOM 变更优先改用 `obsidian eval`；仅当测试确需真实系统键鼠输入且用户允许短暂激活窗口再还原时，才对该单步动作显式传 `"delivery_mode": "foreground"`。
- **状态断言**：可通过 `verify_state({ "pid": 12345, "window_id": 67890, "expect": [...] })` 在后台快速校验窗口尺寸或 UIA 状态。

---

## 6. 后台冷启动、复现录屏与会话清理

- **后台冷启动 Obsidian**（不抢当前编辑器焦点）：调用 `launch_app({ "name": "Obsidian" })`（若未命中再传明确可执行文件路径），随后轮询 `list_windows` 与 `obsidian eval` 存活检查（L1.0）。
- **复杂交互 Bug 录屏复现**（仅在排查偶现闪屏/动画错位时使用）：调用 `start_recording` → 执行动作序列 → `stop_recording` 获取轨迹与视频。
- **收尾清理**：无论前序步骤是否报错，结束前务必恢复 `set_window_frame` 原始尺寸，并调用 `end_session({ "session": "ob-test" })`。
