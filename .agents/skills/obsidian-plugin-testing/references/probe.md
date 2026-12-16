# DOM 结构探测片段

新插件不预知类名——**先探测、再断言**。全部在 vault 目录下 `obsidian eval code='<片段>'`，片段统一 IIFE，JS 内只用双引号。

探测顺序：0 定位目标页 → 1 打开 → 2 看类名 → 3 看控件 → （如需）4 自定义视图 / 5 几何采集 / 6 data.json。

## 0. tab 全表：目标界面挂哪（权威探测入口）

```powershell
obsidian eval code='(() => { const s = window.app.setting; return JSON.stringify({ settingTabs: s.settingTabs.map(t => ({ id: t.id, name: t.name })), pluginTabs: s.pluginTabs.map(t => ({ id: t.id, name: t.name })) }); })()'
```

读法：

- `pluginTabs` 里 id = 目标插件 id → 插件自有设置 tab，`openTabById("<插件id>")`
- 要测「增强原生插件列表页」那类插件 → `openTabById("community-plugins")`
- 两者都不是 → 自定义视图（侧栏/命令面板），跳到 4

## 1. 打开目标页

```powershell
obsidian eval code='(() => { const app = window.app; app.setting.open(); app.setting.openTabById("TARGET_TAB_ID"); return "opened"; })()'
```

设置页延迟渲染，等 1–3 秒再探测。

## 2. 类名统计（限定当前 tab 容器，高频类名即私有前缀来源）

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const tab = window.app.setting.activeTab; const scope = (tab && (tab.containerEl || tab.contentEl)) || doc.body; const stats = {}; [...scope.querySelectorAll("[class]")].forEach(e => { (e.getAttribute("class") || "").split(/\s+/).forEach(c => { if (c) stats[c] = (stats[c] || 0) + 1; }); }); const sorted = Object.entries(stats).sort((a, b) => b[1] - a[1]).slice(0, 40); return JSON.stringify({ totalClasses: Object.keys(stats).length, top: sorted }); })()'
```

两个实测教训（勿改回）：

- **作用域限定在 `activeTab` 容器**：默认统计整个设置窗口 document 时，其他插件注入的侧栏/工具栏会混进来（实测打开 A 插件 tab 混入 B 插件 29 个侧栏节点），前缀归属会误判
- **用 `e.getAttribute("class")` 取类名**：`e.className` 对 SVG 元素返回 `SVGAnimatedString` 对象，`.toString().split()` 会拆出 `[object` / `SVGAnimatedString]` 垃圾统计（实测踩中）

读法：高频类名里找插件私有前缀（形如 `pzn-` / `tk-` / `amos-` 等自定义前缀，或以插件 id 为前缀）——那就是 L2 断言模板里 `<ROW_SELECTOR>` 等占位符的候选来源。

## 3. 控件清单（限定当前 tab 容器；select / input / button 现值）

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const tab = window.app.setting.activeTab; const scope = (tab && (tab.containerEl || tab.contentEl)) || doc.body; const clsOf = e => ((e && e.getAttribute && e.getAttribute("class")) || ""); const selects = [...scope.querySelectorAll("select")].slice(0, 10).map(s => ({ cls: clsOf(s.closest("[class]")).slice(0, 60), value: s.value, options: [...s.options].slice(0, 8).map(o => o.value) })); const inputs = [...scope.querySelectorAll("input")].slice(0, 10).map(i => ({ cls: clsOf(i.closest("[class]")).slice(0, 60), type: i.type, value: i.type === "password" ? "***" : i.value, checked: i.checked })); const buttons = [...scope.querySelectorAll("button")].slice(0, 12).map(b => ({ cls: clsOf(b).slice(0, 50), aria: b.getAttribute("aria-label"), text: b.textContent.trim().slice(0, 16) })); return JSON.stringify({ selectCount: scope.querySelectorAll("select").length, inputCount: scope.querySelectorAll("input").length, buttonCount: scope.querySelectorAll("button").length, selects, inputs, buttons }); })()'
```

作用域限定同坑 9，类名读取统一用 `getAttribute("class")` 避免 SVG 元素污染（坑 10）；密码框一律输出 `***`，探测结果别带走密钥。

## 4. 任意视图探测（非设置页：侧栏 / 自定义视图）

```powershell
obsidian eval code='(() => { const doc = document; const views = [...doc.querySelectorAll(".workspace-leaf-content")].map(v => ({ type: v.dataset.type, cls: (v.getAttribute("class") || "").slice(0, 80) })); return JSON.stringify({ leaves: views.length, views }); })()'
```

主窗口 document 上的 `.workspace-leaf-content` 列出全部打开的视图（`data-type` 是视图类型，可据此定位插件自定义视图容器，再对容器内元素做 2/3 的统计）。

## 5. 几何采集（配合 `cua-driver` `zoom` / `set_window_frame` 或兜底裁剪）

```powershell
obsidian eval code='(() => { const doc = window.app.setting.win.document; const t = doc.querySelector("<TARGET_SELECTOR>"); const b = t ? t.getBoundingClientRect() : null; return JSON.stringify({ target: b ? { left: Math.round(b.left), top: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) } : null, viewport: { w: doc.documentElement.clientWidth, h: doc.documentElement.clientHeight } }); })()'
```

用法：

- **`cua-driver` 主路径**：结合 `list_windows` 的 `bounds` 与上述视口坐标，传给 `zoom({ pid, window_id, x1, y1, x2, y2 })` 放大查看，无需手工估算 40–50px chrome 偏移；需测试不同宽度时先读初始 `bounds` 再调 `set_window_frame`。
- **`win_shot.py` 兜底路径（坑 5）**：`win_shot.py` 的 `x y w h` 是窗口坐标 ≈ 视口坐标 + chrome（标题栏+边框约 40–50px），超窗会自动收敛且不报错；裁出来比预期小就说明偏移算多了，减 chrome 重裁。

## 6. data.json 读取（node 一行）

```powershell
node -e "const d=require('<vault>/.obsidian/plugins/PLUGIN_ID/data.json'); console.log(JSON.stringify(d))"
```

注意：

- 先看结构再决定输出哪些字段；含密钥/令牌的配置别全量打印，只读键名或用 `Object.keys()` 列结构
- 测试中动过的偏好，用界面上同样的 `change` 事件改回原值，**不手改 data.json**（坑 8）
