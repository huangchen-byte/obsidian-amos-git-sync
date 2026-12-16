import {
	ItemView,
	Notice,
	TFile,
	WorkspaceLeaf,
	setIcon,
	setTooltip,
} from "obsidian";
import type CloudSyncPlugin from "../main";
import type { PartialCommitPayload } from "../types/partial-commit";
import { buildPartialCommitText, encodeNormalizedText } from "../utils/diff-patch";
import { messages } from "../utils/i18n";
import { SyncEngine, type SyncPlan, type ConflictResolution } from "../core/engine";
import { runVaultChecks } from "../core/vault-checks";
import { ConfirmModal } from "./components/confirm-modal";
import { VaultCheckModal } from "./components/vault-check-modal";
import { ConflictResolverModal } from "./conflict-resolver";
import {
	buildTree,
	collectFilePaths,
	filterTree,
	type TreeFile,
	type TreeFolder,
} from "./file-tree";
import {
	saveCommitHistory,
	setCheckboxState,
	type BusyAction,
	type CheckState,
	type PanelFilter,
	type PanelItem,
	type RenderedSection,
	type SectionDef,
	type SectionKey,
} from "./git-panel/helpers";
import {
	showFileMenu,
	showFolderMenu,
	showOverflowMenu,
	showSplitCommitMenu,
} from "./git-panel/menus";
import { renderGearPopover, renderHistoryPopover } from "./git-panel/popovers";
import { renderPanelSection, type TreeRenderHost } from "./git-panel/tree-renderer";

export const GIT_PANEL_VIEW_TYPE = "amos-git-sync-git-panel";

export { ConfirmModal };

/**
 * IDEA-style non-modal Git panel over the plugin's three-way API sync engine.
 */
export class GitPanelView extends ItemView {
	private readonly plugin: CloudSyncPlugin;
	private readonly engine: SyncEngine;
	private plan: SyncPlan | null = null;

	private rootEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private busyEl!: HTMLElement;
	private toolbarDrawerEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private searchDotEl!: HTMLElement;
	private refreshBtn!: HTMLButtonElement;
	private pullToolBtn!: HTMLButtonElement;
	private viewModeBtn!: HTMLButtonElement;
	private pullBadgeEl!: HTMLElement;
	private conflictBannerEl!: HTMLElement;
	private conflictBannerTextEl!: HTMLElement;
	private conflictResolveBtn!: HTMLButtonElement;
	private listEl!: HTMLElement;
	private summaryEl!: HTMLElement;
	private charCounterEl!: HTMLElement;
	private messageEl!: HTMLTextAreaElement;
	private commitBtn!: HTMLButtonElement;
	private pullBtn!: HTMLButtonElement;
	private splitMenuBtn!: HTMLButtonElement;
	private gearBtn!: HTMLButtonElement;
	private historyBtn!: HTMLButtonElement;
	private insertNoteBtn!: HTMLButtonElement;
	private gearPopoverEl: HTMLElement | null = null;
	private historyPopoverEl: HTMLElement | null = null;

	private readonly filterEls = new Map<PanelFilter, HTMLElement>();
	private readonly fileRows = new Map<string, HTMLElement>();
	private readonly fileCbs = new Map<string, HTMLElement>();
	private readonly fileBadges = new Map<string, HTMLElement>();
	private unsubscribePartial?: () => void;

	private busy = false;
	private busyAction: BusyAction = null;
	private pendingRefresh = false;
	private pendingRefreshForce = false;
	private refreshTimer: number | null = null;
	private searchTimer: number | null = null;

	private selected = new Set<string>();
	private known = new Set<string>();
	private collapsedSections = new Set<SectionKey>();
	private collapsedNodes = new Set<string>();
	private filter: PanelFilter = "all";
	private query = "";
	private searchOpen = false;
	private activeDiffPath: string | null = null;
	private rendered: RenderedSection[] = [];
	private sectionTrees = new Map<SectionKey, TreeFolder>();
	private conflictCount = 0;
	private remoteCount = 0;
	private lastLargeFileThresholdMB = 10;

	private boundDocPointerDown: ((e: PointerEvent) => void) | null = null;
	private boundDocKeyDown: ((e: KeyboardEvent) => void) | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: CloudSyncPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.engine = new SyncEngine(plugin);
		if (plugin.settings.checkLargeFileMB > 0) {
			this.lastLargeFileThresholdMB = plugin.settings.checkLargeFileMB;
		}
	}

	getViewType(): string {
		return GIT_PANEL_VIEW_TYPE;
	}

	getDisplayText(): string {
		return messages().panelTitle;
	}

	getIcon(): string {
		return "git-pull-request";
	}

	async onOpen(): Promise<void> {
		const l = messages();
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass("amos-git-sync-panel");
		container.setAttribute("tabindex", "0");
		this.rootEl = container;

		// 1. 紧凑标题栏 + 状态（不展示私有仓库地址，防止截屏泄露）
		const header = container.createDiv("amos-git-sync-panel-header");
		const titleWrap = header.createDiv("amos-git-sync-panel-title-wrap");
		titleWrap.createSpan({ text: l.panelTitle, cls: "amos-git-sync-panel-title" });

		const statusWrap = header.createDiv("amos-git-sync-panel-status-wrap");
		this.busyEl = statusWrap.createSpan({ cls: "amos-git-sync-panel-busy is-hidden" });
		setIcon(this.busyEl, "loader-2");
		this.statusEl = statusWrap.createSpan({ cls: "amos-git-sync-panel-status" });

		// 2. IDEA 风格单行紧凑图标工具栏
		const iconBar = container.createDiv("amos-git-sync-panel-iconbar");
		const leftTools = iconBar.createDiv("amos-git-sync-panel-iconbar-group");

		this.refreshBtn = this.createToolIconButton(leftTools, "refresh-cw", l.panelTooltipRefresh);
		this.refreshBtn.addEventListener("click", () => void this.refresh(true));

		this.pullToolBtn = this.createToolIconButton(leftTools, "arrow-down-to-line", l.panelTooltipPull);
		this.pullBadgeEl = this.pullToolBtn.createSpan({ cls: "amos-git-sync-panel-icon-badge is-hidden" });
		this.pullToolBtn.addEventListener("click", () => void this.onPull());

		this.viewModeBtn = this.createToolIconButton(
			leftTools,
			this.plugin.settings.panelViewMode === "tree" ? "folder-tree" : "list",
			l.panelTooltipToggleTree
		);
		this.updateViewModeButtonUi();
		this.viewModeBtn.addEventListener("click", () => void this.toggleViewMode());

		const searchToggleBtn = this.createToolIconButton(leftTools, "search", l.panelTooltipToggleSearch);
		this.searchDotEl = searchToggleBtn.createSpan({ cls: "amos-git-sync-panel-filter-dot is-hidden" });
		searchToggleBtn.addEventListener("click", () => this.toggleSearchDrawer());

		const rightTools = iconBar.createDiv("amos-git-sync-panel-iconbar-group");
		const moreBtn = this.createToolIconButton(rightTools, "more-vertical", l.panelTooltipMore);
		moreBtn.addEventListener("click", (e) => this.showOverflowMenu(e, moreBtn));

		// 3. 可折叠搜索与快速筛选栏
		this.toolbarDrawerEl = container.createDiv("amos-git-sync-panel-toolbar is-collapsed");
		this.searchEl = this.toolbarDrawerEl.createEl("input", {
			cls: "amos-git-sync-panel-search",
			attr: {
				type: "search",
				placeholder: l.panelSearchPlaceholder,
				spellcheck: "false",
			},
		});
		this.searchEl.addEventListener("input", () => this.scheduleSearch());
		this.searchEl.addEventListener("keydown", (e) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				if (this.searchEl.value) {
					this.searchEl.value = "";
					this.query = "";
					this.updateSearchIndicator();
					this.renderList(true);
				} else {
					this.toggleSearchDrawer(false);
				}
			}
		});

		const chips = this.toolbarDrawerEl.createDiv("amos-git-sync-panel-filters");
		const filters: { key: PanelFilter; label: string }[] = [
			{ key: "all", label: l.panelFilterAll },
			{ key: "local", label: l.panelFilterLocal },
			{ key: "remote", label: l.panelFilterRemote },
			{ key: "conflict", label: l.panelFilterConflict },
		];
		for (const f of filters) {
			const chip = chips.createEl("button", {
				text: f.label,
				cls: "amos-git-sync-panel-chip",
			});
			if (f.key === this.filter) chip.addClass("is-active");
			chip.addEventListener("click", () => this.setFilter(f.key));
			this.filterEls.set(f.key, chip);
		}

		// 4. 冲突快捷条（仅存在冲突时显示）
		this.conflictBannerEl = container.createDiv("amos-git-sync-panel-conflict-bar is-hidden");
		const conflictIcon = this.conflictBannerEl.createSpan({ cls: "amos-git-sync-panel-conflict-icon" });
		setIcon(conflictIcon, "alert-triangle");
		this.conflictBannerTextEl = this.conflictBannerEl.createSpan({
			cls: "amos-git-sync-panel-conflict-text",
		});
		this.conflictResolveBtn = this.conflictBannerEl.createEl("button", {
			text: l.panelConflictResolveBtn,
			cls: "amos-git-sync-panel-conflict-btn",
		});
		this.conflictResolveBtn.addEventListener("click", () => void this.onPull());

		// 5. 变更文件树区
		this.listEl = container.createDiv("amos-git-sync-panel-list");

		// TreeSpeedSearch：面板聚焦时直接打字唤起过滤
		container.addEventListener("keydown", (e) => {
			const activeTag = document.activeElement?.tagName;
			if (activeTag === "TEXTAREA" || activeTag === "INPUT") return;
			if (e.ctrlKey || e.metaKey || e.altKey) return;
			if (e.key.length === 1 && !/^\s$/.test(e.key)) {
				this.toggleSearchDrawer(true);
				this.searchEl.value += e.key;
				this.searchEl.focus();
				this.scheduleSearch();
				e.preventDefault();
			}
		});

		// 6. 可拖拽水平分割线
		const splitter = container.createDiv("amos-git-sync-panel-splitter");
		this.attachSplitterDrag(splitter);

		// 7. 底部提交信息编写与操作区
		const footer = container.createDiv("amos-git-sync-panel-footer");

		const microBar = footer.createDiv("amos-git-sync-panel-microbar");
		this.summaryEl = microBar.createDiv("amos-git-sync-panel-summary");
		const microRight = microBar.createDiv("amos-git-sync-panel-micro-actions");

		this.historyBtn = this.createToolIconButton(microRight, "history", l.panelTooltipHistory);
		this.historyBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.toggleHistoryPopover(footer);
		});

		this.insertNoteBtn = this.createToolIconButton(microRight, "link", l.panelTooltipInsertNote);
		this.insertNoteBtn.addEventListener("click", () => this.insertNoteReference());

		this.charCounterEl = microRight.createSpan({
			text: "0/50",
			cls: "amos-git-sync-panel-char-counter",
		});

		const msgWrap = footer.createDiv("amos-git-sync-panel-message");
		this.messageEl = msgWrap.createEl("textarea", {
			cls: "amos-git-sync-panel-textarea",
		});
		const savedH = this.plugin.settings.panelMessageHeight;
		if (savedH >= 64 && savedH <= 220) {
			this.messageEl.style.height = `${savedH}px`;
		}
		this.updateMessagePlaceholder();
		this.messageEl.addEventListener("input", () => this.updateCharCounter());
		this.messageEl.addEventListener("keydown", (e) => {
			if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
				e.preventDefault();
				if (!this.busy) void this.onCommit();
			}
		});

		// 响应式动作栏（宽栏双按钮；<310px 自动收折为 Split Button）
		const actionsBar = footer.createDiv("amos-git-sync-panel-actions");
		const primaryGroup = actionsBar.createDiv("amos-git-sync-panel-split-group");
		this.commitBtn = primaryGroup.createEl("button", {
			cls: "mod-cta amos-git-sync-panel-btn amos-git-sync-panel-commit-btn",
		});
		this.commitBtn.addEventListener("click", () => void this.onCommit());

		this.splitMenuBtn = primaryGroup.createEl("button", {
			cls: "mod-cta amos-git-sync-panel-split-chevron",
			attr: { "aria-label": l.panelSplitMoreActions },
		});
		setIcon(this.splitMenuBtn, "chevron-down");
		setTooltip(this.splitMenuBtn, l.panelSplitMoreActions, { placement: "top" });
		this.splitMenuBtn.addEventListener("click", (e) => this.showSplitCommitMenu(e));

		this.pullBtn = actionsBar.createEl("button", {
			text: l.panelPull,
			cls: "amos-git-sync-panel-btn amos-git-sync-panel-pull-btn",
		});
		this.pullBtn.addEventListener("click", () => void this.onPull());

		this.gearBtn = actionsBar.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-gear-btn",
			attr: { "aria-label": l.panelTooltipGear },
		});
		setIcon(this.gearBtn, "settings");
		setTooltip(this.gearBtn, l.panelTooltipGear, { placement: "top" });
		this.gearBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.toggleGearPopover(footer);
		});

		// 全局点击/Esc 关闭浮层
		this.boundDocPointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (
				this.gearPopoverEl &&
				!this.gearPopoverEl.contains(target) &&
				!this.gearBtn.contains(target)
			) {
				this.closePopovers();
			}
			if (
				this.historyPopoverEl &&
				!this.historyPopoverEl.contains(target) &&
				!this.historyBtn.contains(target)
			) {
				this.closePopovers();
			}
		};
		this.boundDocKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") this.closePopovers();
		};
		document.addEventListener("pointerdown", this.boundDocPointerDown);
		document.addEventListener("keydown", this.boundDocKeyDown);

		this.updateCommitButton();
		this.updateCharCounter();

		// Vault 变更自动防抖刷新
		this.registerEvent(this.app.vault.on("modify", () => this.scheduleRefresh()));
		this.registerEvent(this.app.vault.on("create", () => this.scheduleRefresh()));
		this.registerEvent(this.app.vault.on("delete", () => this.scheduleRefresh()));
		this.registerEvent(this.app.vault.on("rename", () => this.scheduleRefresh()));

		this.unsubscribePartial?.();
		this.unsubscribePartial = this.plugin.partialStage.subscribe((evt) => {
			if (evt.type === "hunk-change") {
				if (evt.mode === "none") this.selected.delete(evt.path);
				else this.selected.add(evt.path);
				this.syncFileRowVisual(evt.path);
				this.refreshSelectionUi();
				this.updateCommitButton();
				return;
			}
			if (evt.type === "invalidated") {
				if (evt.path) {
					this.syncFileRowVisual(evt.path);
				} else {
					for (const p of this.fileCbs.keys()) this.syncFileRowVisual(p);
				}
				this.refreshSelectionUi();
				this.updateCommitButton();
			}
		});

		await this.refresh(true);
	}

	async onClose(): Promise<void> {
		this.unsubscribePartial?.();
		this.unsubscribePartial = undefined;
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
		this.refreshTimer = null;
		this.searchTimer = null;
		if (this.boundDocPointerDown) {
			document.removeEventListener("pointerdown", this.boundDocPointerDown);
			this.boundDocPointerDown = null;
		}
		if (this.boundDocKeyDown) {
			document.removeEventListener("keydown", this.boundDocKeyDown);
			this.boundDocKeyDown = null;
		}
		this.closePopovers();
	}

	private createToolIconButton(parent: HTMLElement, icon: string, tip: string): HTMLButtonElement {
		const btn = parent.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-tool-btn",
			attr: { "aria-label": tip },
		});
		setIcon(btn, icon);
		setTooltip(btn, tip, { placement: "bottom" });
		return btn;
	}

	/** Called by the plugin when settings change. */
	onSettingsChanged(refreshRemote = true): void {
		this.updateViewModeButtonUi();
		this.updateMessagePlaceholder();
		if (refreshRemote) {
			void this.refresh(true);
		} else {
			this.renderList();
			this.updateCommitButton();
		}
	}

	private setStatus(text: string): void {
		if (this.statusEl) this.statusEl.setText(text);
	}

	private setBusyAction(action: BusyAction): void {
		this.busyAction = action;
		this.busy = action !== null;
		this.rootEl?.toggleClass("is-busy", this.busy);
		this.setBusyUi(this.busy);
		if (this.busy) this.closePopovers();
		this.syncBusyControls();
	}

	private syncBusyControls(): void {
		const b = this.busy;
		if (this.refreshBtn) this.refreshBtn.disabled = b;
		if (this.pullToolBtn) this.pullToolBtn.disabled = b;
		if (this.conflictResolveBtn) this.conflictResolveBtn.disabled = b;
		if (this.gearBtn) this.gearBtn.disabled = b;
		if (this.historyBtn) this.historyBtn.disabled = b;
		if (this.insertNoteBtn) this.insertNoteBtn.disabled = b;
		if (this.messageEl) this.messageEl.disabled = b;
		if (this.splitMenuBtn) this.splitMenuBtn.disabled = b;
		this.updateCommitButton();
		this.updatePullIndicators();
	}

	private renderButtonContent(btn: HTMLButtonElement, label: string, spinning: boolean): void {
		btn.empty();
		if (spinning) {
			const spinEl = btn.createSpan({ cls: "amos-git-sync-btn-spinner" });
			setIcon(spinEl, "loader-2");
		}
		btn.createSpan({ text: label });
	}

	private setBusyUi(active: boolean): void {
		if (this.busyEl) {
			this.busyEl.toggleClass("is-hidden", !active);
			this.busyEl.toggleClass("is-spinning", active);
		}
	}

	private scheduleRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			void this.refresh();
		}, 3000);
	}

	private scheduleSearch(): void {
		if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
		this.searchTimer = window.setTimeout(() => {
			this.searchTimer = null;
			const next = this.searchEl.value.trim();
			if (next === this.query) return;
			this.query = next;
			this.collapsedNodes.clear();
			this.collapsedSections.clear();
			this.updateSearchIndicator();
			this.renderList(true);
		}, 150);
	}

	private toggleSearchDrawer(forceState?: boolean): void {
		this.searchOpen = forceState ?? !this.searchOpen;
		this.toolbarDrawerEl.toggleClass("is-collapsed", !this.searchOpen);
		if (this.searchOpen) {
			this.searchEl.focus();
		}
	}

	private updateSearchIndicator(): void {
		const active = this.query.trim().length > 0 || this.filter !== "all";
		this.searchDotEl?.toggleClass("is-hidden", !active);
	}

	private setFilter(filter: PanelFilter): void {
		if (this.filter === filter) return;
		this.filter = filter;
		for (const [key, el] of this.filterEls) el.toggleClass("is-active", key === filter);
		this.updateSearchIndicator();
		this.renderList(true);
	}

	private async toggleViewMode(): Promise<void> {
		const s = this.plugin.settings;
		s.panelViewMode = s.panelViewMode === "tree" ? "flat" : "tree";
		this.updateViewModeButtonUi();
		await this.plugin.savePluginData({ notifyPanels: false });
		this.renderList();
	}

	private updateViewModeButtonUi(): void {
		if (!this.viewModeBtn) return;
		const isTree = this.plugin.settings.panelViewMode === "tree";
		setIcon(this.viewModeBtn, isTree ? "folder-tree" : "list");
		this.viewModeBtn.toggleClass("is-active", isTree);
	}

	async refresh(force = false): Promise<void> {
		if (this.busy) {
			this.pendingRefresh = true;
			if (force) this.pendingRefreshForce = true;
			return;
		}
		if (!force && !this.containerEl.isShown()) return;
		this.setBusyAction("refresh");
		const l = messages();
		try {
			if (force) this.engine.invalidateCaches();
			this.setStatus(l.panelStatusComputing);
			this.plan = await this.engine.computePlan({ forPanel: true });
			this.renderList();
			this.setStatus(l.panelStatusChanges(this.changeCount()));
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			this.setStatus(l.panelStatusError(msg));
		} finally {
			this.setBusyAction(null);
			if (this.pendingRefresh) {
				const nextForce = this.pendingRefreshForce;
				this.pendingRefresh = false;
				this.pendingRefreshForce = false;
				window.setTimeout(() => void this.refresh(nextForce), 0);
			}
		}
	}

	private changeCount(): number {
		const p = this.plan;
		if (!p) return 0;
		const conflicts = p.conflictEntries.length;
		const cp = new Set(p.conflictEntries.map((e) => e.path));
		const local =
			p.pushes.filter((x) => !cp.has(x.path)).length +
			p.remoteDeletes.filter((x) => !cp.has(x.path)).length;
		const remote =
			p.pulls.filter((x) => !cp.has(x.path)).length +
			p.localDeletes.filter((x) => !cp.has(x.path)).length;
		return local + remote + conflicts;
	}

	// ---------------------------------------------------------------- rendering

	private renderList(resetScroll = false): void {
		if (!this.listEl) return;
		const l = messages();
		const p = this.plan;
		const previousScroll = resetScroll ? 0 : this.listEl.scrollTop;
		this.listEl.empty();
		this.fileCbs.clear();
		this.fileBadges.clear();
		this.fileRows.clear();
		this.rendered = [];
		this.sectionTrees.clear();

		if (!p) return;

		const conflictPaths = new Set(p.conflictEntries.map((e) => e.path));
		const localItems: PanelItem[] = [];
		for (const x of p.pushes) {
			if (conflictPaths.has(x.path)) continue;
			localItems.push({ path: x.path, kind: x.kind });
		}
		for (const x of p.remoteDeletes) {
			if (conflictPaths.has(x.path)) continue;
			localItems.push({ path: x.path, kind: "deleted" });
		}
		const remoteItems: PanelItem[] = [];
		for (const x of p.pulls) {
			if (conflictPaths.has(x.path)) continue;
			remoteItems.push({ path: x.path, kind: x.kind });
		}
		for (const x of p.localDeletes) {
			if (conflictPaths.has(x.path)) continue;
			remoteItems.push({ path: x.path, kind: "deleted" });
		}
		for (const x of p.conflictEntries) {
			remoteItems.push({ path: x.path, kind: "conflict" });
		}

		const localPaths = new Set(localItems.map((i) => i.path));
		for (const path of Array.from(this.known)) {
			if (!localPaths.has(path)) {
				this.known.delete(path);
				this.selected.delete(path);
			}
		}
		for (const path of localPaths) {
			if (!this.known.has(path)) {
				this.known.add(path);
				this.selected.add(path);
			}
		}

		this.conflictCount = p.conflictEntries.length;
		this.remoteCount = remoteItems.length;
		this.updatePullIndicators();
		this.updateConflictBanner();

		const sections: SectionDef[] = [
			{
				key: "tracked",
				title: l.panelGroupTracked,
				selectable: true,
				items: localItems.filter((i) => i.kind !== "added"),
			},
			{
				key: "untracked",
				title: l.panelGroupUntracked,
				selectable: true,
				items: localItems.filter((i) => i.kind === "added"),
			},
			{
				key: "remote",
				title: l.panelGroupRemote,
				selectable: false,
				items:
					this.filter === "conflict"
						? remoteItems.filter((i) => i.kind === "conflict")
						: remoteItems,
			},
		];

		const query = this.query.trim().toLowerCase();
		let renderedAny = false;
		for (const section of sections) {
			if (!this.sectionVisible(section.key)) continue;
			if (section.items.length === 0) continue;
			let tree = buildTree(section.items);
			if (query) tree = filterTree(tree, (file) => file.path.toLowerCase().includes(query));
			if (tree.counts.total === 0) continue;
			this.sectionTrees.set(section.key, tree);
			this.renderSection(section, tree);
			renderedAny = true;
		}

		const conflictChip = this.filterEls.get("conflict");
		conflictChip?.toggleClass("is-hidden", this.conflictCount === 0);

		if (!renderedAny) {
			const el = this.listEl.createDiv("amos-git-sync-panel-empty");
			el.setText(query || this.filter !== "all" ? l.panelNoMatch : l.panelNoChanges);
		}

		this.refreshSelectionUi();
		this.updateCommitButton();
		this.listEl.scrollTop = previousScroll;
	}

	private updatePullIndicators(): void {
		const l = messages();
		if (this.pullBadgeEl) {
			this.pullBadgeEl.setText(this.remoteCount > 99 ? "99+" : String(this.remoteCount));
			this.pullBadgeEl.toggleClass("is-hidden", this.remoteCount === 0);
		}
		if (this.pullBtn) {
			if (this.busyAction === "pull") {
				this.renderButtonContent(this.pullBtn, l.panelPulling, true);
				this.pullBtn.disabled = true;
			} else {
				const label = this.remoteCount > 0 ? `${l.panelPull} (${this.remoteCount})` : l.panelPull;
				this.renderButtonContent(this.pullBtn, label, false);
				this.pullBtn.disabled = this.busy;
			}
		}
	}

	private updateConflictBanner(): void {
		if (!this.conflictBannerEl) return;
		this.conflictBannerEl.toggleClass("is-hidden", this.conflictCount === 0);
		if (this.conflictCount > 0) {
			this.conflictBannerTextEl.setText(messages().panelConflictBanner(this.conflictCount));
		}
	}

	private sectionVisible(key: SectionKey): boolean {
		switch (this.filter) {
			case "local":
				return key !== "remote";
			case "remote":
			case "conflict":
				return key === "remote";
			default:
				return true;
		}
	}

	private renderSection(section: SectionDef, tree: TreeFolder): void {
		const host: TreeRenderHost = {
			app: this.app,
			plugin: this.plugin,
			listEl: this.listEl,
			busy: this.busy,
			activeDiffPath: this.activeDiffPath,
			collapsedSections: this.collapsedSections,
			collapsedNodes: this.collapsedNodes,
			rendered: this.rendered,
			fileRows: this.fileRows,
			fileCbs: this.fileCbs,
			fileBadges: this.fileBadges,
			nodeKey: (sec, path) => this.nodeKey(sec, path),
			fileCheckState: (path) => this.fileCheckState(path),
			updateFileBadge: (path) => this.updateFileBadge(path),
			toggleSectionCollapse: (key) => this.toggleSectionCollapse(key),
			toggleNodeCollapse: (sec, path) => this.toggleNodeCollapse(sec, path),
			setSectionSelected: (key, checked) => this.setSectionSelected(key, checked),
			setFolderSelected: (node, checked) => this.setFolderSelected(node, checked),
			toggleFile: (path, checked) => this.toggleFile(path, checked),
			setActiveDiffPath: (path) => this.setActiveDiffPath(path),
			onPull: () => void this.onPull(),
			onDiscard: (path) => this.onDiscard(path),
			onDiscardPaths: (paths) => this.onDiscardPaths(paths),
			showFileMenu: (evt, node, sec) => this.showFileMenu(evt, node, sec),
			showFolderMenu: (evt, node, selectable) => this.showFolderMenu(evt, node, selectable),
		};
		renderPanelSection(host, section, tree);
	}

	private nodeKey(section: SectionKey, path: string): string {
		return `${section}:${path}`;
	}

	private setActiveDiffPath(path: string): void {
		if (this.activeDiffPath && this.activeDiffPath !== path) {
			this.fileRows.get(this.activeDiffPath)?.removeClass("is-selected");
		}
		this.activeDiffPath = path;
		this.fileRows.get(path)?.addClass("is-selected");
	}

	private selectedCounts(): { added: number; modified: number; deleted: number; total: number } {
		const counts = { added: 0, modified: 0, deleted: 0, total: 0 };
		const p = this.plan;
		if (!p) return counts;
		const conflicts = new Set(p.conflictEntries.map((e) => e.path));
		for (const x of p.pushes) {
			if (!this.selected.has(x.path) || conflicts.has(x.path)) continue;
			if (x.kind === "added") counts.added++;
			else counts.modified++;
			counts.total++;
		}
		for (const x of p.remoteDeletes) {
			if (!this.selected.has(x.path) || conflicts.has(x.path)) continue;
			counts.deleted++;
			counts.total++;
		}
		return counts;
	}

	private updateSummary(): void {
		if (!this.summaryEl) return;
		const l = messages();
		const c = this.selectedCounts();
		let partialCount = 0;
		for (const path of this.selected) {
			if (this.plugin.partialStage.isPartial(path)) partialCount++;
		}
		this.summaryEl.empty();
		const summaryText =
			c.total === 0
				? l.panelSummaryNone
				: partialCount > 0
					? l.panelSummarySelectedPartial(c.total, partialCount)
					: l.panelSummarySelected(c.total);
		const left = this.summaryEl.createSpan({
			text: summaryText,
			cls: "amos-git-sync-panel-summary-left",
		});
		left.toggleClass("is-empty", c.total === 0);
		const right = this.summaryEl.createDiv("amos-git-sync-panel-summary-right");
		const items: [string, number, string][] = [
			["untracked", c.added, `+${c.added}`],
			["modified", c.modified, `~${c.modified}`],
			["deleted", c.deleted, `-${c.deleted}`],
		];
		for (const [kind, n, text] of items) {
			if (!n) continue;
			right.createSpan({ text, cls: `amos-git-sync-panel-summary-item k-${kind}` });
		}
	}

	/** 供外部视图（如 DiffView）查询文件在 Git 面板中的当前勾选态。 */
	isPathSelected(path: string): boolean {
		return this.selected.has(path);
	}

	private fileCheckState(path: string): CheckState {
		if (!this.selected.has(path)) return "no";
		if (this.plugin.partialStage.isPartial(path)) return "mixed";
		return "yes";
	}

	private updateFileBadge(path: string): void {
		const badge = this.fileBadges.get(path);
		if (!badge) return;
		const counts = this.selected.has(path) ? this.plugin.partialStage.getCounts(path) : null;
		if (!counts) {
			badge.addClass("is-hidden");
			badge.setText("");
			badge.removeAttribute("aria-label");
			return;
		}
		badge.removeClass("is-hidden");
		badge.setText(`${counts.included}/${counts.total}`);
		const tip = messages().panelPartialBadgeTooltip(counts.included, counts.total);
		badge.setAttribute("aria-label", tip);
		setTooltip(badge, tip, { placement: "top" });
	}

	private syncFileRowVisual(path: string): void {
		const cb = this.fileCbs.get(path);
		if (cb) setCheckboxState(cb, this.fileCheckState(path));
		this.updateFileBadge(path);
	}

	private toggleFile(path: string, checked: boolean): void {
		if (this.busy) return;
		if (checked) this.selected.add(path);
		else this.selected.delete(path);
		this.plugin.partialStage.notifyFileSelectionChange(path, checked);
		this.syncFileRowVisual(path);
		this.refreshSelectionUi();
		this.updateCommitButton();
	}

	private setFolderSelected(node: TreeFolder, checked: boolean): void {
		if (this.busy) return;
		for (const path of collectFilePaths(node)) {
			if (checked) this.selected.add(path);
			else this.selected.delete(path);
			this.plugin.partialStage.notifyFileSelectionChange(path, checked);
			this.syncFileRowVisual(path);
		}
		this.refreshSelectionUi();
		this.updateCommitButton();
	}

	private setSectionSelected(key: SectionKey, checked: boolean): void {
		if (this.busy) return;
		const tree = this.sectionTrees.get(key);
		if (tree) this.setFolderSelected(tree, checked);
	}

	private setAllLocalSelected(checked: boolean): void {
		for (const key of ["tracked", "untracked"] as SectionKey[]) {
			this.setSectionSelected(key, checked);
		}
	}

	private refreshSelectionUi(): void {
		const stateOf = (full: number, partial: number, total: number): CheckState => {
			if (total === 0 || (full === 0 && partial === 0)) return "no";
			if (full === total && partial === 0) return "yes";
			return "mixed";
		};
		for (const section of this.rendered) {
			const walk = (folder: TreeFolder): { full: number; partial: number; total: number } => {
				let full = 0;
				let partial = 0;
				let total = 0;
				for (const child of folder.children) {
					if (child.type === "file") {
						total++;
						const st = this.fileCheckState(child.path);
						if (st === "yes") full++;
						else if (st === "mixed") partial++;
					} else {
						const sub = walk(child);
						full += sub.full;
						partial += sub.partial;
						total += sub.total;
					}
				}
				const cb = section.folderCbs.get(folder.path);
				if (cb) setCheckboxState(cb, stateOf(full, partial, total));
				return { full, partial, total };
			};
			const root = walk(section.tree);
			if (section.sectionCb) {
				setCheckboxState(section.sectionCb, stateOf(root.full, root.partial, root.total));
			}
		}
	}

	private updateCommitButton(): void {
		if (!this.commitBtn) return;
		const l = messages();
		const n = this.selected.size;
		if (this.busyAction === "commit") {
			this.renderButtonContent(this.commitBtn, l.panelCommitting, true);
			this.commitBtn.disabled = true;
		} else {
			this.renderButtonContent(this.commitBtn, l.panelCommitWithCount(n), false);
			this.commitBtn.disabled = this.busy || n === 0;
		}
		if (this.splitMenuBtn) this.splitMenuBtn.disabled = this.busy;
		this.updateSummary();
	}

	private updateMessagePlaceholder(): void {
		if (!this.messageEl) return;
		const l = messages();
		const isBatch = this.plugin.settings.commitMode === "batch";
		this.messageEl.placeholder = isBatch
			? l.panelMessagePlaceholderBatch
			: l.panelMessagePlaceholderPerFile;
	}

	private updateCharCounter(): void {
		if (!this.charCounterEl || !this.messageEl) return;
		const firstLine = this.messageEl.value.split("\n")[0] ?? "";
		const len = firstLine.length;
		this.charCounterEl.setText(`${len}/50`);
		this.charCounterEl.toggleClass("is-over", len > 50);
	}

	private toggleSectionCollapse(key: SectionKey): void {
		if (this.collapsedSections.has(key)) this.collapsedSections.delete(key);
		else this.collapsedSections.add(key);
		this.renderList();
	}

	private toggleNodeCollapse(section: SectionKey, path: string): void {
		const key = this.nodeKey(section, path);
		if (this.collapsedNodes.has(key)) this.collapsedNodes.delete(key);
		else this.collapsedNodes.add(key);
		this.renderList();
	}

	private expandAllFolders(): void {
		this.collapsedSections.clear();
		this.collapsedNodes.clear();
		this.renderList();
	}

	private collapseAllFolders(): void {
		for (const section of this.rendered) {
			for (const path of section.folderCbs.keys()) {
				this.collapsedNodes.add(this.nodeKey(section.key, path));
			}
			const walk = (node: TreeFolder) => {
				for (const child of node.children) {
					if (child.type === "folder") {
						this.collapsedNodes.add(this.nodeKey(section.key, child.path));
						walk(child);
					}
				}
			};
			walk(section.tree);
		}
		this.renderList();
	}

	// ------------------------------------------------------- splitter & popovers

	private attachSplitterDrag(splitter: HTMLElement): void {
		splitter.addEventListener("pointerdown", (startEvt: PointerEvent) => {
			startEvt.preventDefault();
			const startY = startEvt.clientY;
			const startHeight = this.messageEl.getBoundingClientRect().height || 68;
			splitter.addClass("is-dragging");

			const onMove = (moveEvt: PointerEvent) => {
				const delta = startY - moveEvt.clientY;
				const next = Math.max(64, Math.min(220, Math.round(startHeight + delta)));
				this.messageEl.style.height = `${next}px`;
			};

			const onUp = () => {
				splitter.removeClass("is-dragging");
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				const finalH = Math.round(this.messageEl.getBoundingClientRect().height);
				if (finalH >= 64 && finalH <= 220) {
					this.plugin.settings.panelMessageHeight = finalH;
					void this.plugin.savePluginData({ notifyPanels: false });
				}
			};

			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
		});
	}

	private closePopovers(): void {
		if (this.gearPopoverEl) {
			this.gearPopoverEl.remove();
			this.gearPopoverEl = null;
			this.gearBtn?.removeClass("is-active");
		}
		if (this.historyPopoverEl) {
			this.historyPopoverEl.remove();
			this.historyPopoverEl = null;
			this.historyBtn?.removeClass("is-active");
		}
	}

	private toggleHistoryPopover(footer: HTMLElement): void {
		if (this.busy) return;
		if (this.historyPopoverEl) {
			this.closePopovers();
			return;
		}
		this.closePopovers();
		this.historyBtn.addClass("is-active");
		this.historyPopoverEl = renderHistoryPopover(this.app, footer, (msg) => {
			this.messageEl.value = msg;
			this.updateCharCounter();
			this.closePopovers();
			this.messageEl.focus();
		});
	}

	private toggleGearPopover(footer: HTMLElement): void {
		if (this.busy) return;
		if (this.gearPopoverEl) {
			this.closePopovers();
			return;
		}
		this.closePopovers();
		this.gearBtn.addClass("is-active");
		this.gearPopoverEl = renderGearPopover(footer, {
			plugin: this.plugin,
			getLastLargeFileThresholdMB: () => this.lastLargeFileThresholdMB,
			setLastLargeFileThresholdMB: (mb) => {
				this.lastLargeFileThresholdMB = mb;
			},
			onUpdatePlaceholder: () => this.updateMessagePlaceholder(),
			onRenderList: () => this.renderList(),
		});
	}

	private insertNoteReference(): void {
		if (this.busy) return;
		const activeFile = this.app.workspace.getActiveFile();
		const targetPath =
			(this.activeDiffPath && this.activeDiffPath.endsWith(".md") ? this.activeDiffPath : null) ??
			Array.from(this.selected).find((p) => p.endsWith(".md")) ??
			activeFile?.path;
		if (!targetPath) return;
		const base = targetPath.split("/").pop() ?? targetPath;
		const noteName = base.replace(/\.md$/i, "");
		const cur = this.messageEl.value;
		const sep = cur.length > 0 && !/\s$/.test(cur) ? " " : "";
		this.messageEl.value = `${cur}${sep}[[${noteName}]]`;
		this.updateCharCounter();
		this.messageEl.focus();
	}

	// ---------------------------------------------------------------- menus

	private showOverflowMenu(evt: MouseEvent, anchor: HTMLElement): void {
		showOverflowMenu(this.app, evt, anchor, {
			isTree: this.plugin.settings.panelViewMode === "tree",
			busy: this.busy,
			conflictCount: this.conflictCount,
			pluginId: this.plugin.manifest.id,
			onExpandAll: () => this.expandAllFolders(),
			onCollapseAll: () => this.collapseAllFolders(),
			onSelectAllLocal: (checked) => this.setAllLocalSelected(checked),
			onPull: () => void this.onPull(),
		});
	}

	private showSplitCommitMenu(evt: MouseEvent): void {
		showSplitCommitMenu(evt, this.splitMenuBtn, {
			remoteCount: this.remoteCount,
			selectedCount: this.selected.size,
			onPull: () => void this.onPull(),
			onCommitSkipChecks: () => void this.onCommit(true),
			onRefresh: () => void this.refresh(true),
		});
	}

	private showFileMenu(evt: MouseEvent, node: TreeFile, section: RenderedSection): void {
		showFileMenu(evt, node, section, {
			app: this.app,
			plugin: this.plugin,
			busy: this.busy,
			onSetActiveDiff: (path) => this.setActiveDiffPath(path),
			onPull: () => void this.onPull(),
			onAddToGitignore: (path) => void this.addToGitignore(path),
			onDiscard: (path) => this.onDiscard(path),
		});
	}

	private showFolderMenu(evt: MouseEvent, node: TreeFolder, selectable: boolean): void {
		showFolderMenu(evt, node, selectable, {
			busy: this.busy,
			onSetFolderSelected: (folder, checked) => this.setFolderSelected(folder, checked),
			onDiscardPaths: (paths) => this.onDiscardPaths(paths),
		});
	}

	private async addToGitignore(path: string): Promise<void> {
		const l = messages();
		const added = await this.plugin.gitIgnoreManager.appendRule(path);
		if (added) {
			this.selected.delete(path);
			new Notice(l.panelAddedToGitignore(path));
			await this.refresh(false);
		} else {
			new Notice(l.panelAlreadyInGitignore(path));
		}
	}

	// ---------------------------------------------------------------- actions

	private onDiscard(path: string): void {
		if (this.busy) return;
		const l = messages();
		new ConfirmModal(
			this.app,
			l.panelDiscardConfirmTitle,
			l.panelDiscardConfirm(path),
			l.panelDiscard,
			() => void this.doDiscard([path])
		).open();
	}

	private onDiscardPaths(paths: string[]): void {
		if (this.busy || paths.length === 0) return;
		const l = messages();
		new ConfirmModal(
			this.app,
			l.panelDiscardConfirmTitle,
			l.panelDiscardAllConfirm(paths.length),
			l.panelDiscard,
			() => void this.doDiscard(paths)
		).open();
	}

	private async doDiscard(paths: string[]): Promise<void> {
		if (this.busy || !this.plan) return;
		this.setBusyAction("discard");
		try {
			const n = await this.engine.discardChanges(this.plan, paths);
			new Notice(messages().panelDiscarded(n));
			for (const path of paths) {
				this.selected.delete(path);
				this.plugin.partialStage.invalidate(path, "discarded");
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(messages().panelDiscardFailed(msg), 8000);
		} finally {
			this.setBusyAction(null);
		}
		await this.refresh();
	}

	private async onCommit(skipChecks = false): Promise<void> {
		if (this.busy) return;
		const l = messages();
		if (this.selected.size === 0) {
			new Notice(l.panelNothingStaged, 4000);
			return;
		}

		// 拼装部分提交文本并做提交前本地 mtime 与远端哈希防竞态校验
		const partialContents = new Map<string, PartialCommitPayload>();
		const vaultCheckOverrides = new Map<string, string>();
		for (const path of this.selected) {
			const sel = this.plugin.partialStage.get(path);
			if (!sel) continue;
			const stat = await this.app.vault.adapter.stat(path);
			if (!stat || stat.mtime !== sel.localMtime) {
				this.plugin.partialStage.invalidate(path, "stale");
				new Notice(l.partialCommitStaleLocal(path), 8000);
				return;
			}
			const plannedRemoteHash = this.plan?.pushes.find((p) => p.path === path)?.rem?.hash;
			if (plannedRemoteHash && plannedRemoteHash !== sel.remoteHash) {
				this.plugin.partialStage.invalidate(path, "stale");
				new Notice(l.partialCommitStaleRemote(path), 8000);
				return;
			}
			const text = buildPartialCommitText(sel.baseText, sel.rows, sel.includedChunks);
			const data = encodeNormalizedText(text);
			partialContents.set(path, {
				data,
				text,
				expectedMtime: sel.localMtime,
				expectedRemoteHash: sel.remoteHash,
			});
			vaultCheckOverrides.set(path, text);
		}

		if (!skipChecks) {
			const issues = await runVaultChecks(
				this.app,
				this.selected,
				this.plugin.settings,
				vaultCheckOverrides
			);
			if (issues.length > 0) {
				new VaultCheckModal(this.app, issues, () => void this.onCommit(true)).open();
				return;
			}
		}

		this.setBusyAction("commit");
		this.setStatus(l.panelStatusWorking);
		try {
			const rawMsg = this.messageEl.value.trim();
			const msg = rawMsg || undefined;
			const summary = await this.engine.pushLocal({
				message: msg,
				staged: new Set(this.selected),
				partialContents: partialContents.size > 0 ? partialContents : undefined,
			});
			if (rawMsg) saveCommitHistory(this.app, rawMsg);
			this.messageEl.value = "";
			this.updateCharCounter();
			this.plugin.announceSummary(summary);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			this.setStatus(l.panelStatusError(msg));
			new Notice(l.syncFailed(msg), 8000);
		} finally {
			this.setBusyAction(null);
		}
		await this.refresh();
	}

	private async onPull(): Promise<void> {
		if (this.busy) return;
		this.setBusyAction("pull");
		const l = messages();
		this.setStatus(l.panelStatusWorking);
		try {
			const plan = await this.engine.computePlan();
			if (plan.conflictEntries.length > 0) {
				new ConflictResolverModal(
					this.app,
					this.plugin,
					plan.conflictEntries,
					(resolutions) => void this.runPullWithResolutions(resolutions),
					() => void this.endPullBusy()
				).open();
				return;
			}
			await this.runPullWithResolutions(undefined);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			this.setStatus(l.panelStatusError(msg));
			new Notice(l.syncFailed(msg), 8000);
			void this.endPullBusy();
		}
	}

	private async runPullWithResolutions(
		resolutions: Map<string, ConflictResolution> | undefined
	): Promise<void> {
		const l = messages();
		try {
			const summary = await this.engine.pullRemote(resolutions);
			this.plugin.announceSummary(summary);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			this.setStatus(l.panelStatusError(msg));
			new Notice(l.syncFailed(msg), 8000);
		} finally {
			await this.endPullBusy();
		}
	}

	private async endPullBusy(): Promise<void> {
		this.setBusyAction(null);
		await this.refresh();
	}
}
