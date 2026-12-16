# 常见坑（实测沉淀）

三类：断言侧 / 环境与工具侧（Windows）/ 开发侧。均来自 2026-11 对 plugin-zh-notes 0.8.0、amos-toolkit 0.2.0 + Obsidian 1.15.1 的实机验证，SKILL.md 与断言模板已内置修复，本清单是原理与教训。

## 断言侧

1. **断言目标页定位**。插件界面可能挂三处：自有设置 tab（`openTabById(插件id)`）、原生 `community-plugins` 页（注入序号/分组/筛选的增强型插件）、自定义视图。定位错了断言空集白测；`count` 为 0 的断言是空过，不算验证（例：排序断言在空列表上 `violations:0` 毫无意义）。先跑 probe 0。
2. **DOM 序 ≠ 视觉序**。`style.order` / grid 重排后，DOM 相邻 ≠ 视觉同排。等高断言按 top 分组（L2.1），间距断言取视觉最左（L2.2）。实测教训：按 DOM 相邻配对会把不同排的卡片配成一对，误报不等高。
3. **`display:none` 元素 rect 全 0 是正常**。无障碍辅助元素（如 `aria-label` 序号 span）不参与渲染，rect 全 0 不是布局 bug；先查 `getComputedStyle().display` 再下结论。几何断言用 `width > 0` 过滤不可见元素。
4. **弹窗关闭按钮必须作用域限定**。设置窗口是 popout 时，无作用域的 `doc.querySelector(".modal-header-button")` 第一个命中的是设置窗口**自己的关闭按钮**，点击会把整个设置窗口关掉（实测踩中，`app.setting.win` 直接变 null）。正确写法：`.modal-container .modal-header-button`。
5. **视口坐标 → 窗口坐标偏移（仅 `win_shot.py` 兜底路径需注意）**。采用 `cua-driver` 主路径时直接用 `zoom` 放大切块，无需手动算偏移；若降级用 `win_shot.py`，裁剪坐标是窗口坐标，比 DOM 视口坐标多约 40–50px chrome（标题栏+边框）；`x y w h` 超窗会自动收敛**且不报错**——裁出来偏小（如传 h=380 实得 70px）就说明偏移算多了，减 chrome 重裁。
6. **像素断言绑定当前主题与窗口宽度**。换主题、拖窄窗口后旧坐标全部失效，必须重测；响应式多宽度测试可用 `cua-driver` 的 `set_window_frame` 显式切宽后重跑 L2 断言，并在收尾时复原。
7. **断言落到数字上**。坐标相等、行数、单调性；不要用「看起来没问题」替代，也不要让视觉模型回答「好不好看」。
8. **测试卫生**。测试动过的排序/筛选/开关偏好，用界面上同样的 `change` 事件改回原值，不手改 `data.json`；测试弹窗要关掉；设置窗口恢复测试前状态；报告给数字证据。
9. **探测/断言作用域污染**。多插件注入共存于同一个设置窗口 document（实测打开 A 插件 tab，类名统计混入 B 插件注入的 29 个侧栏节点），类名统计与控件枚举必须限定在 `activeTab` 容器子树（probe 2/3 已内置），否则私有前缀归属误判。
10. **SVG 元素的 `className` 是对象不是字符串**。`e.className.toString().split()` 会拆出 `[object` / `SVGAnimatedString]` 垃圾类名统计（实测混入 102 条）。取类名一律用 `e.getAttribute("class")`。

## 环境与工具侧（Windows）

11. **本机 bash 是 Git Bash（MINGW64），不是 WSL——别误判环境**。实测：`python` / `npm` 都在 Git Bash 的 PATH 里，`win_shot.py` 与 `deploy.sh` 从 bash 直接能跑（2026-11-20 实测截图成功）。真正的限制是**从 bash 内部调 `powershell` 可能被 agent 沙箱拦截**（报 "Invoking PowerShell from Bash bypasses PowerShell security checks"）：此时用 PowerShell 工具单独查窗口标题，再回 bash 跑 `python scripts/win_shot.py "<标题>" <输出>`。若环境真是 WSL（`uname -r` 含 `microsoft`），`win_shot.py` 依赖 `ctypes.windll` 才会不可用，走 PowerShell 直调路线。
12. **PowerShell 5.1 传 `obsidian eval` 与原生 stderr 陷阱（实测修正）**。在 PowerShell 5.1 中直接跑 `obsidian eval code='(() => "alive:" + !!window.app)()' ` 会把内层双引号剥离，导致报 `Error: Unexpected token ':'`；因此单行存活检查在 `.ps1` 中改用无双引号写法 `obsidian eval code='(() => !!window.app)()'`, 而包含 JSON 或双引号的探测/断言一律用 Python `subprocess` 传参数数组执行（不要用带 `\"` 的单行 `python -c`）。此外 `obsidian eval` 返回值自带 `=> ` 前缀（解析 JSON 前需先剥离），连续调用可能因进程单例锁（`Lock file can not be created! Error code: 32`）偶发空输出（脚本应做 1–3 次重试），且在 `$ErrorActionPreference = "Stop"` 的 `.ps1` 中调用 `git` / `obsidian` 前必须临时切为 `Continue`，否则 stderr 警告会直接抛出 `NativeCommandError`。**.ps1 文件必须带 UTF-8 BOM**：无 BOM 时 PS 5.1 按 ANSI/GBK 读，中文注释乱码后其中的字节序列会解码成引号/花括号，整个脚本语法崩掉（deploy.ps1 实测踩中，解析报 4 个假语法错误）。
13. **窗口标题动态变化，必须现查（兜底路径）**。使用 `cua-driver` 主路径时请用 `list_windows({ app: "Obsidian" })` 直接拿 `window_id`（HWND），无需依赖标题；若降级用 `win_shot.py`，优先传 `--hwnd <window_id>`，仅按标题匹配时才需注意标题 = `<当前文件或设置页> - <vault 名> - Obsidian <版本>` 且 `FindWindowW` 为精确匹配。设置窗口是 popout 时 `Get-Process` 的 `MainWindowTitle` 依然返回设置窗口标题（实测有效）。
14. **超长单行文件 grep 漏报**。打包型源码单行可达数十万字符，grep 工具因行截断匹配不到（实测 87 万字符单行 grep 全空但内容存在）。改用 PowerShell 正则统计（`[regex]::Matches($content, "pattern").Count`）。
15. **`obsidian` 命令必须在 vault 目录下执行**，否则找不到目标实例；冷启动期间 `eval` 只回空，先跑存活检查（L1.0）再继续。

## 开发侧（测试时连带容易踩到）

16. **OB 1.13+ `PluginSettingTab.display()` 无参**。容器挂在 `this.containerEl`，老写法 `display(containerEl)` 拿到 undefined 导致设置界面空白。双兼容写法：`const el = containerEl ?? this.containerEl`。
17. **popout 窗口不继承主窗口 CSS 变量**（Style Settings 场景）。设置弹成 popout 后新窗口读不到注入的变量，样式「不生效」多半是这条——需要 `window-open` 监听逐窗口注入。测 popout 界面前先想到它。
18. **manifest 缓存**。改名称/版本后 `disablePlugin/enablePlugin` 不刷新内存里的 manifest（会继续显示旧值），必须 `obsidian command id=app:reload` 重载渲染进程。
19. **document 通道**。设置窗口（含 popout）取 `app.setting.win.document`；`activeDocument` 只是主窗口。断言取错通道必然空集。

## `cua-driver` 与 Electron 侧（Windows 实测）

20. **`run_command` 隔离桌面下跑 `cua-driver` CLI 会失败**。Antigravity 终端工具的隔离线程桌面（`exebox-*`）看不到用户真实输入桌面，直接跑 `cua-driver doctor` / 截图会得到 `EnumWindows visible: 0 windows` 与 `BitBlt failed: 句柄无效`（实测踩中）。实机操作必须优先调用 Antigravity 已连接的 **`cua-driver` MCP 工具**，并用 `health_report` 确认 `overall: ok`。
21. **Electron 键盘与像素点击的后台限制（实测修正）**。Obsidian 窗口类名为 `Chrome_WidgetWin_1`，在 `cua-driver 0.72.0` 实测中，后台 `hotkey`（`key_combo`）、后台 `press_key`（`keystroke`）与后台像素点击均会返回 `background_unavailable`，而没有 `InvokePattern` 的 Chromium `Group` 元素走 `PostMessage` 点击后可能静默无反应。DOM 交互优先走 `obsidian eval`；仅在确需真实系统键鼠且获授权时，才对该单步操作显式传 `delivery_mode: "foreground"`。
22. **Electron UIA 树极深且节点数上万**。只为取截图时务必传 `include_accessibility_tree: false`，避免无谓 COM 遍历；确实要查控件树时务必传 `query` 或限制 `max_elements` / `max_depth`（且注意 `list_windows` 文本摘要不含 `bounds`，需用 `run_script` 调 `cua.listWindows` 读取精确坐标）。
23. **长会话截图上下文膨胀**。连续往主对话内联多张 base64 截图会明显拉慢推理首字延迟并破坏提示缓存。常规截图优先用 `screenshot_out_file` 写盘，按需只读关键单张，批量多图审查交给子代理并返回纯文字结论。
24. **Obsidian 未运行时严禁直接跑 `obsidian eval` 测存活**（实测踩中，挂起 8 分钟以上）。Windows 下无运行实例时 `obsidian eval` 会把 `Obsidian.exe`（含 GPU/Renderer 子进程）作为当前 `python`/`powershell` 的直接子进程冷启动并继承 stdout/stderr 管道，若 `subprocess.run(..., capture_output=True)` 未设 `timeout`，任务会一直阻塞到用户手动关闭 Obsidian。正确顺序：先用 `Get-Process -Name Obsidian` 判活 → 未运行则用 `cua-driver` `launch_app` 或 `safe-launch` 分离启动 → 等待进程与窗口就绪后，再用带 `timeout=15` + `stdin=subprocess.DEVNULL` 的封装调用 `obsidian eval`。
