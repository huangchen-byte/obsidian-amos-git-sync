# 实机断言片段库

全部在 vault 目录下执行：`obsidian eval code='<片段>'`（PowerShell 直接可用，双引号 JS 实测无损，见坑 12）。

约定：

- 片段统一 `(() => { ... })()` IIFE 包裹；JS 内只用双引号，避免和 shell 的单引号打架
- `PLUGIN_ID` = 目标插件 id（读源码仓或 vault 内 `manifest.json`）
- `<占位符>` 由探测结果（`references/probe.md`）填空，**先探测、再断言**
- 判定一律落到数字上：坐标相等、行数、单调性；`count` 为 0 的断言是空过，不算验证

---

## L1 通用基线（任何插件直接用，零适配）

### 1.0 实例存活

首次调用前先确认 `Obsidian.exe` 进程已在运行，避免冷状态下 `obsidian eval` 拉起 GUI 子进程挂起管道：

```powershell
Get-Process -Name Obsidian -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, MainWindowTitle
```

确认进程存在后，再执行 IPC 存活探针（脚本封装务必带 `timeout=15` 与 `stdin=DEVNULL`）：

```powershell
obsidian eval code='(() => "alive:" + !!window.app)()'
```

### 1.1 插件加载确认（id / 名称 / 版本回读）

```powershell
obsidian eval code='(() => { const p = window.app.plugins.plugins["PLUGIN_ID"]; return p ? p.manifest.name + " / " + p.manifest.version : "not-loaded"; })()'
```

判定：返回的 name/version 与 `manifest.json` 一致。版本不对说明改了 manifest 却没跑 `app:reload`（manifest 缓存，见坑 18）。

### 1.2 目标页定位（新插件第一步先跑这个）

执行 `references/probe.md` 第 0 节的 tab 全表探测命令，按以下规则确定目标页：

- 插件自有设置 tab → 目标 tab id 就是 `PLUGIN_ID`（在 `pluginTabs` 里）
- 插件增强原生第三方插件页（注入序号/分组/筛选那类）→ 目标 tab id 是 `community-plugins`
- 都不在 → 自定义视图，跳到 `references/probe.md` 第 4 节探测

### 1.3 打开目标页

```powershell
obsidian eval code='(() => { const app = window.app; app.setting.open(); app.setting.openTabById("TARGET_TAB_ID"); return "opened"; })()'
```

设置页是延迟渲染，等 1–3 秒再断言。TARGET_TAB_ID 取自 1.2 的结论。

### 1.4 console.error 三段式现场钩子（主窗口 + popout 设置窗双通道）

同时挂钩主窗口 `window.console.error` 与已打开的 popout 设置窗口 `app.setting.win.console.error`，并保留前 10 条报错摘要（单条截断 160 字符）。

装钩子（幂等）：

```powershell
obsidian eval code='(() => { if (!window.__errHook) { window.__errHook = true; window.__errCount = 0; window.__errMsgs = []; window.__errHooks = []; const wrap = (w) => { if (!w || !w.console || typeof w.console.error !== "function") return; const orig = w.console.error; window.__errHooks.push({ win: w, orig }); w.console.error = function() { window.__errCount++; if (window.__errMsgs.length < 10) window.__errMsgs.push(Array.from(arguments).map(a => String(a)).join(" ").slice(0, 160)); return orig.apply(w.console, arguments); }; }; wrap(window); const sw = window.app && window.app.setting && window.app.setting.win; if (sw && sw !== window) wrap(sw); } return JSON.stringify({ hooked: true, targets: (window.__errHooks || []).length }); })()'
```

触发要测的操作后读数：

```powershell
obsidian eval code='(() => JSON.stringify({ errors: window.__errCount || 0, messages: window.__errMsgs || [] }))()'
```

判定：`errors` 为 0。测完拆钩子（必做，别把钩子留给用户）：

```powershell
obsidian eval code='(() => { if (window.__errHooks) { window.__errHooks.forEach(h => { try { h.win.console.error = h.orig; } catch (e) {} }); delete window.__errHook; delete window.__errCount; delete window.__errMsgs; delete window.__errHooks; } return JSON.stringify({ unhooked: true }); })()'
```

### 1.5 弹窗检测与安全关闭

检测（覆盖设置窗口、主窗口与独立 popout 弹窗 `activeDocument`）：

```powershell
obsidian eval code='(() => { const docs = [...new Set([window.app && window.app.setting && window.app.setting.win && window.app.setting.win.document, typeof activeDocument !== "undefined" ? activeDocument : null, document].filter(Boolean))]; const hits = docs.map(d => { const m = d.querySelector(".modal-container .modal"); return m ? { title: d.title, text: m.textContent.trim().slice(0, 60) } : null; }).filter(Boolean); return JSON.stringify({ found: hits.length > 0, hits }); })()'
```

安全关闭——**必须作用域限定**（坑 4：设置窗口是 popout 时，无作用域的 `.modal-header-button` 第一个命中的是设置窗口自己的关闭按钮，会误关整个设置窗口；若弹窗被弹成独立窗口 `activeDocument`，则直接关闭该独立弹窗 `defaultView`）：

```powershell
obsidian eval code='(() => { const sw = window.app && window.app.setting && window.app.setting.win; const ad = typeof activeDocument !== "undefined" ? activeDocument : null; if (ad && ad !== document && (!sw || ad !== sw.document) && ad.querySelector(".modal-container .modal")) { ad.defaultView.close(); return "closed-popout-modal"; } const docs = [...new Set([sw && sw.document, document].filter(Boolean))]; for (const d of docs) { const btn = d.querySelector(".modal-container .modal-close-button, .modal-container .modal-header-button"); if (btn) { btn.click(); return "closed"; } } return "no-modal-close-btn"; })()'
```

### 1.6 基线汇总（一条跑完核心五项）

```powershell
obsidian eval code='(() => { const app = window.app; const p = app.plugins.plugins["PLUGIN_ID"]; return JSON.stringify({ alive: !!app, plugin: p ? { name: p.manifest.name, version: p.manifest.version } : null, settingOpen: app.setting.isOpen, hasWin: !!app.setting.win }); })()'
```

---

## L2 参数化断言模板（探测后填空）

约定：`<ROW_SELECTOR>` 行元素、`<CONTAINER_SELECTOR>` 容器、`<CONTROL_SELECTOR>` 控件。所有几何断言已按坑 2/3 修订（按 top 分组、视觉最左基准、过滤不可见元素）。

如需验证窄屏与宽屏响应式布局，先用 `cua-driver` 的 `set_window_frame` 切换到目标宽度，再复跑 L2.1–L2.3，最后还原原始窗口尺寸。

### 2.1 同排等高（按 top 分组——修正版）

**不要按 DOM 相邻两两配对**：`style.order` / grid 重排后 DOM 序 ≠ 视觉序，相邻配对会误报。

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const rows = [...doc.querySelectorAll("<ROW_SELECTOR>")].map(r => { const b = r.getBoundingClientRect(); return { id: r.dataset.pluginId || r.textContent.trim().slice(0, 12), top: Math.round(b.top), bottom: Math.round(b.bottom) }; }); const groups = {}; rows.forEach(r => { (groups[r.top] = groups[r.top] || []).push(r); }); const checks = Object.keys(groups).map(t => { const g = groups[t]; return { top: Number(t), count: g.length, equalHeights: g.every(r => r.bottom === g[0].bottom) }; }); return JSON.stringify({ total: rows.length, groups: checks.length, badGroups: checks.filter(c => !c.equalHeights).length }); })()'
```

判定：`badGroups` 为 0（单元素组自动通过）；`total` 为 0 说明选择器错了或目标页不对，先回 probe 重查。

### 2.2 容器左右内距（视觉最左基准——修正版）

**不要取 DOM 第一个子元素当基准**：grid 双列下它可能在右列，测出 `left: 501` 这类假异常。

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const list = doc.querySelector("<CONTAINER_SELECTOR>"); const cards = [...doc.querySelectorAll("<ROW_SELECTOR>")].map(e => ({ e, b: e.getBoundingClientRect() })).filter(x => x.b.width > 0).sort((a, b) => a.b.left - b.b.left); const a = list.getBoundingClientRect(), b = cards[0].b; const rightEdge = Math.max(...cards.map(c => c.b.right)); return JSON.stringify({ left: Math.round(b.left - a.left), right: Math.round(a.right - rightEdge) }); })()'
```

判定：left/right 与 CSS 设定一致。过滤条件 `width > 0` 排除 `display:none` 元素（坑 3）。

### 2.3 控件垂直居中

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const row = doc.querySelector("<ROW_SELECTOR>"); const pick = (sel) => { const e = row.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); if (!b.width && !b.height) return "hidden"; return Math.round((b.top + b.bottom) / 2 * 10) / 10; }; return JSON.stringify({ a: pick("<SEL_A>"), b: pick("<SEL_B>") }); })()'
```

判定：两值相差 0（或 ≤ 0.5）；返回 `"hidden"` 表示该元素当前不可见（rect 全 0，坑 3），先确认这是不是预期。

### 2.4 筛选（改值 → 计数 → 交叉核对 → 还原）

先记录控件原值再改（JS 里顺手带上 `orig`）：

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const sel = doc.querySelector("<CONTROL_SELECTOR>"); const orig = sel.value; sel.value = "<TARGET_VALUE>"; sel.dispatchEvent(new Event("change")); const rows = [...doc.querySelectorAll("<ROW_SELECTOR>")]; const visible = rows.filter(r => getComputedStyle(r).display !== "none"); return JSON.stringify({ orig: orig, now: sel.value, total: rows.length, visible: visible.length }); })()'
```

交叉核对可见数与预期（如 `data.json` 里对应分类的数量）。**还原**：把 `orig` 填回 `<TARGET_VALUE>` 再跑一次，用界面 `change` 事件改回，不手改 `data.json`（坑 8）。

### 2.5 排序单调性

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const rows = [...doc.querySelectorAll("<ROW_SELECTOR>")].filter(r => getComputedStyle(r).display !== "none").sort((a, b) => (Number(a.style.order) || 0) - (Number(b.style.order) || 0)); const parse = (r) => { const t = (r.querySelector("<TIME_TEXT_SELECTOR>") || {}).textContent || ""; const m = t.match(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?/); return m ? (Date.parse(m[0]) || 0) : 0; }; const times = rows.map(parse); const parsedCount = times.filter(t => t > 0).length; const bad = times.filter((t, i) => i && t > times[i - 1]).length; return JSON.stringify({ count: times.length, parsedCount, violations: bad, first: rows[0] ? (rows[0].dataset.pluginId || rows[0].textContent.trim().slice(0, 12)) : null }); })()'
```

判定：`count > 0`、`parsedCount > 0` 且 `violations` 为 0（若 `parsedCount` 为 0 说明日期文本未解析成功，不能把全 0 的 `violations: 0` 当成通过）。「最新优先」用 `t > times[i-1]` 查升序违规，「最早优先」反过来。

### 2.6 控件值 / 状态回读

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const e = doc.querySelector("<CONTROL_SELECTOR>"); return JSON.stringify({ tag: e ? e.tagName : null, value: e ? e.value : null, checked: e ? e.checked : null }); })()'
```

---

## L3 实战样例（plugin-zh-notes 0.8.0，踩坑修订版）

写新插件断言时按这个格式抄。该插件的目标页是**原生 `community-plugins` 页**（它把序号/分组/筛选注入原生第三方插件列表，坑 1 的典型案例），不是它自己的设置 tab。

| 断言 | 填空值 | 备注 |
| --- | --- | --- |
| 等高 L2.1 | `<ROW_SELECTOR>` = `.pzn-plugin-list > .setting-item.pzn-numbered-row` | 修正版按 top 分组，16 排全部等高 |
| 内距 L2.2 | `<CONTAINER_SELECTOR>` = `.pzn-plugin-list` | grid 双列，视觉最左基准 |
| 筛选 L2.4 | `<CONTROL_SELECTOR>` = `.pzn-filter-label select`（第一个是状态筛选） | 29 可见/3 隐藏，与 data.json 交叉核对一致 |
| 排序 L2.5 | `<TIME_TEXT_SELECTOR>` = `.pzn-card-dates span:first-child` | 文本前缀「更新时间：」，正则提取日期后校验 `parsedCount > 0` 与 `violations=0` |
| 偏好核对 | `.obsidian/plugins/plugin-zh-notes/data.json` 的 `management.statusFilter` / `listSort` / `groupFilter` | 用 node 读，测完用 change 事件还原 |

**注意**：`.pzn-manager` 在该版本是 `display:none` 的无障碍序号 `<span aria-label="列表序号">`，不是可见控件——对它做居中断言会得到 rect 全 0，这是正常的（坑 3）。
