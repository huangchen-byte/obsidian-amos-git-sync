import { ItemView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import type CloudSyncPlugin from "../main";
import { createBackend } from "../backends/index";
import { messages } from "../utils/i18n";
import {
	computeDiffRows,
	countDiffChunks,
	normalizeTextLineEndings,
	splitLines,
	type DiffRow,
} from "../utils/diff-patch";
import { decodeText } from "../utils/text";
import { ConfirmModal } from "./components/confirm-modal";
import {
	attachDragScroll as bindDragScroll,
	buildRowSegments,
	buildTextWithChunkReverted,
	computeFirstLocalRowByChunk,
	textsAreEffectivelyEqual,
	type DiffKind,
	type DiffSegment,
} from "./diff/diff-helpers";

export { computeDiffRows, splitLines, type DiffKind, type DiffRow };

export const DIFF_VIEW_TYPE = "amos-git-sync-diff";

/** Render tuning: at or below this many rows we build the DOM synchronously;
 * above it we split the work across animation frames so the UI never blocks. */
const BATCH_THRESHOLD = 800;
/** Show a one-time hint when a diff is larger than this many rows. */
const LARGE_FILE_ROWS = 5000;
/** Per-animation-frame work budget (ms) for batched rendering. */
const FRAME_BUDGET_MS = 12;

let pluginInstance: CloudSyncPlugin | undefined;
/** Hands the plugin instance from main.ts to this view, avoiding the undocumented app.plugins API. */
export function setDiffPluginInstance(p: CloudSyncPlugin): void {
	pluginInstance = p;
}

interface DiffState extends Record<string, unknown> {
	path: string;
	kind: DiffKind;
}

/**
 * Side-by-side diff view for the Git panel.
 *
 * Does not require a local git binary: the "before" side is either the
 * current remote version (downloaded via the backend) or an empty document,
 * and the "after" side is either the current local file or the remote
 * version, depending on the change direction.
 */
export class DiffView extends ItemView {
	private viewState: DiffState | null = null;
	private diffContentEl: HTMLElement | null = null;
	private busy = false;
	private opened = false;
	private currentBeforeText = "";
	private currentAfterText = "";
	private layout: "side-by-side" | "vertical" = "side-by-side";
	// Collapse unchanged fragments by default: keeps the DOM tiny on large
	// files (e.g. 10k-line data.json) so the diff opens instantly and only
	// expands the few lines of context around each change on demand.
	private collapseUnchanged = true;
	private scrollSyncHandler?: () => void;
	private sectionScrollEls: HTMLElement[] = [];
	/** Monotonic token: every renderDiff bumps it so a stale batched render
	 * (from a view switch or re-render) stops touching the DOM. */
	private renderToken = 0;
	/** chunkIndex → rows in that chunk, built once per render so reverting a
	 * chunk is O(1) instead of O(rows). */
	private chunkRowsIndex = new Map<number, DiffRow[]>();
	private lastDiff: {
		path: string;
		beforeText: string;
		afterText: string;
		beforeLabel: string;
		afterLabel: string;
	} | null = null;
	/** Which side of the current diff holds the local version. Used to place
	 * revert buttons only on the local side. */
	private localSide: "before" | "after" = "after";
	/** Aborts listeners attached by the drag-to-scroll helper so repeated
	 * renders don't leak window-level mouse handlers. */
	private dragAbort?: AbortController;

	// Hunk 级局部提交状态
	private currentRemoteHash = "";
	private currentLocalMtime = 0;
	private currentRows: DiffRow[] = [];
	private totalChunks = 0;
	private includedChunks = new Set<number>();
	private chunkCheckboxes = new Map<number, HTMLElement>();
	private chunkRowEls = new Map<number, { before: HTMLElement[]; after: HTMLElement[] }>();
	private partialBarEl: HTMLElement | null = null;
	private partialCountEl: HTMLElement | null = null;
	private partialToggleAllBtn: HTMLButtonElement | null = null;
	private refreshBtn: HTMLButtonElement | null = null;
	private staleBannerEl: HTMLElement | null = null;
	private isStale = false;
	private unsubscribePartial?: () => void;

	constructor(leaf: WorkspaceLeaf) {
		super(leaf);
	}

	private get plugin(): CloudSyncPlugin {
		if (pluginInstance) return pluginInstance;
		// Fallback for rare cases where the singleton isn't set yet.
		const plugins = (this.app as unknown as { plugins?: { getPlugin: (id: string) => unknown } }).plugins;
		const p = plugins?.getPlugin("amos-git-sync") as CloudSyncPlugin | undefined;
		if (!p) throw new Error(messages().diffPluginNotReady);
		return p;
	}

	getViewType(): string {
		return DIFF_VIEW_TYPE;
	}

	getDisplayText(): string {
		const l = messages();
		if (!this.viewState) return l.diffTitle;
		return l.diffTitleFor(this.viewState.path);
	}

	getIcon(): string {
		return "columns-2";
	}

	async setState(state: DiffState, result: any): Promise<void> {
		this.viewState = state;
		await super.setState(state, result);
		// onOpen() may run after setState(); only load once the DOM is ready.
		if (this.opened) {
			void this.loadDiff();
		}
	}

	getState(): DiffState {
		return this.viewState ?? { path: "", kind: "local-mod" };
	}

	async onOpen(): Promise<void> {
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass("amos-git-sync-diff");

		const header = container.createDiv("amos-git-sync-diff-header");
		header.createEl("span", { cls: "amos-git-sync-diff-path" });
		const actions = header.createDiv("amos-git-sync-diff-actions");

		this.partialBarEl = actions.createDiv("amos-git-sync-diff-partial-bar is-hidden");
		this.partialCountEl = this.partialBarEl.createSpan("amos-git-sync-diff-partial-count");
		this.partialToggleAllBtn = this.partialBarEl.createEl("button", {
			cls: "amos-git-sync-diff-partial-toggle-btn",
		});
		this.partialToggleAllBtn.addEventListener("click", () => this.toggleAllChunks());

		this.refreshBtn = actions.createEl("button", {
			cls: "amos-git-sync-diff-action-btn amos-git-sync-diff-refresh-btn",
			title: messages().diffRefresh,
			attr: { "aria-label": messages().diffRefresh },
		});
		setIcon(this.refreshBtn, "refresh-cw");
		this.refreshBtn.addEventListener("click", () => void this.loadDiff());

		const layoutBtn = actions.createEl("button", {
			cls: "amos-git-sync-diff-layout-btn",
			title: messages().diffLayoutToggle,
		});
		layoutBtn.addEventListener("click", () => this.toggleLayout());

		const collapseBtn = actions.createEl("button", {
			cls: "amos-git-sync-diff-action-btn amos-git-sync-diff-collapse-btn",
			title: messages().diffCollapseUnchanged,
		});
		collapseBtn.addEventListener("click", () => this.toggleCollapseUnchanged());

		this.updateLayoutButton();
		this.updateCollapseButton();

		this.staleBannerEl = container.createDiv("amos-git-sync-diff-stale-banner is-hidden");
		this.staleBannerEl.createSpan({
			text: messages().diffStaleBanner,
			cls: "amos-git-sync-diff-stale-text",
		});
		const bannerRefreshBtn = this.staleBannerEl.createEl("button", {
			text: messages().diffRefresh,
			cls: "mod-cta amos-git-sync-diff-stale-btn",
		});
		bannerRefreshBtn.addEventListener("click", () => void this.loadDiff());

		this.diffContentEl = container.createDiv("amos-git-sync-diff-content");

		this.unsubscribePartial?.();
		this.unsubscribePartial = this.plugin.partialStage.subscribe((evt) => {
			const curPath = this.viewState?.path;
			if (!curPath) return;
			if (evt.type === "file-selection-change" && evt.path === curPath) {
				if (!this.isPartialSupported() || this.isStale) return;
				this.includedChunks.clear();
				if (evt.checked) {
					for (let k = 0; k < this.totalChunks; k++) this.includedChunks.add(k);
				}
				this.syncChunkUiState();
				return;
			}
			if (evt.type === "invalidated" && (!evt.path || evt.path === curPath)) {
				if (evt.reason === "stale") {
					this.markStale();
				} else if (!this.busy && this.opened) {
					void this.loadDiff();
				}
			}
		});

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (
					file instanceof TFile &&
					this.viewState?.kind === "local-mod" &&
					file.path === this.viewState.path &&
					this.currentLocalMtime > 0 &&
					file.stat.mtime !== this.currentLocalMtime
				) {
					this.markStale();
				}
			})
		);

		this.opened = true;
		if (this.viewState) {
			void this.loadDiff();
		}
	}

	async onClose(): Promise<void> {
		this.opened = false;
		this.unsubscribePartial?.();
		this.unsubscribePartial = undefined;
		this.dragAbort?.abort();
		this.dragAbort = undefined;
		this.detachScrollSync();
	}

	private toggleLayout(): void {
		this.layout = this.layout === "side-by-side" ? "vertical" : "side-by-side";
		this.updateLayoutButton();
		// DOM structure differs between layouts, so re-render instead of just swapping a class.
		if (this.lastDiff) {
			void this.renderDiff(
				this.lastDiff.path,
				this.lastDiff.beforeText,
				this.lastDiff.afterText,
				this.lastDiff.beforeLabel,
				this.lastDiff.afterLabel,
				this.localSide,
				true
			);
		} else if (this.diffContentEl) {
			this.diffContentEl.removeClass("layout-side-by-side", "layout-vertical");
			this.diffContentEl.addClass(`layout-${this.layout}`);
		}
	}

	private updateLayoutButton(): void {
		const btn = this.containerEl.querySelector(".amos-git-sync-diff-layout-btn");
		if (!btn) return;
		const l = messages();
		const title = this.layout === "side-by-side" ? l.diffLayoutVertical : l.diffLayoutSideBySide;
		btn.setAttribute("aria-label", title);
		btn.setAttribute("title", title);
		btn.setText(this.layout === "side-by-side" ? "⇅" : "⇄");
	}

	private toggleCollapseUnchanged(): void {
		this.collapseUnchanged = !this.collapseUnchanged;
		this.updateCollapseButton();
		if (this.diffContentEl) {
			this.diffContentEl.toggleClass("collapse-unchanged", this.collapseUnchanged);
			// When expanding, lazy-load any collapsed runs so their hidden
			// middle lines actually appear (placeholder click does the work).
			if (!this.collapseUnchanged) {
				this.diffContentEl
					.querySelectorAll(".amos-git-sync-diff-collapsed-placeholder")
					.forEach((el) => {
						if (el instanceof HTMLElement) el.click();
					});
			}
		}
	}

	private updateCollapseButton(): void {
		const btn = this.containerEl.querySelector(".amos-git-sync-diff-collapse-btn");
		if (!btn) return;
		const l = messages();
		const title = this.collapseUnchanged ? l.diffExpandUnchanged : l.diffCollapseUnchanged;
		btn.setAttribute("aria-label", title);
		btn.setAttribute("title", title);
		btn.setText(this.collapseUnchanged ? "≣" : "≡");
		btn.toggleClass("is-active", this.collapseUnchanged);
	}

	private attachScrollSync(): void {
		this.detachScrollSync();
		if (this.sectionScrollEls.length !== 2) return;
		const [left, right] = this.sectionScrollEls;
		let active: HTMLElement | null = null;
		let timeout: number | undefined;
		const onScroll = (source: HTMLElement) => {
			if (active && active !== source) return;
			active = source;
			const target = source === left ? right : left;
			const maxSource = source.scrollHeight - source.clientHeight;
			const maxTarget = target.scrollHeight - target.clientHeight;
			if (maxSource <= 0 || maxTarget <= 0) return;
			const ratio = source.scrollTop / maxSource;
			target.scrollTop = ratio * maxTarget;
			if (timeout) window.clearTimeout(timeout);
			timeout = window.setTimeout(() => {
				active = null;
			}, 100);
		};
		this.scrollSyncHandler = () => {
			if (document.activeElement === left || left.matches(":hover")) onScroll(left);
			else onScroll(right);
		};
		left.addEventListener("scroll", this.scrollSyncHandler);
		right.addEventListener("scroll", this.scrollSyncHandler);
	}

	private detachScrollSync(): void {
		if (!this.scrollSyncHandler || this.sectionScrollEls.length !== 2) return;
		const [left, right] = this.sectionScrollEls;
		left.removeEventListener("scroll", this.scrollSyncHandler);
		right.removeEventListener("scroll", this.scrollSyncHandler);
		this.scrollSyncHandler = undefined;
	}

	/**
	 * Enables click-and-drag horizontal panning on a diff scroll container
	 * (drag-to-scroll), so a long line that overflows the pane can be revealed
	 * without hunting for the thin scrollbar. Vertical scrolling stays native.
	 * A small movement threshold keeps normal clicks / inline buttons working.
	 * Listeners are tied to this.dragAbort so re-renders don't leak them.
	 */
	private attachDragScroll(scroller: HTMLElement): void {
		if (!this.dragAbort) this.dragAbort = new AbortController();
		bindDragScroll(scroller, this.dragAbort.signal);
	}

	private updateTitle(): void {
		const header = this.containerEl.querySelector(".amos-git-sync-diff-path");
		if (header) header.setText(this.getDisplayText());
		// Ask Obsidian to refresh the tab label; ignore if the API is unavailable.
		try {
			(this.leaf as unknown as { updateDisplayText?: () => void }).updateDisplayText?.();
		} catch {
			/* ignore */
		}
	}

	private async loadDiff(): Promise<void> {
		if (this.busy || !this.viewState || !this.diffContentEl) return;
		this.busy = true;
		this.isStale = false;
		this.staleBannerEl?.addClass("is-hidden");
		const l = messages();
		this.diffContentEl.empty();
		this.diffContentEl.setText(l.diffLoading);
		this.updateTitle();

		try {
			const { path, kind } = this.viewState;
			const backend = createBackend(this.plugin.settings);

			let beforeText = "";
			let afterText = "";
			let beforeLabel = l.diffLeftLocal;
			let afterLabel = l.diffRightRemote;
			let localSide: "before" | "after" = "after";
			this.currentLocalMtime = 0;
			this.currentRemoteHash = "";

			switch (kind) {
			case "local-mod": {
				const [{ data, hash: remoteHash }, stat] = await Promise.all([
					backend.download(path),
					this.app.vault.adapter.stat(path),
				]);
				beforeText = decodeText(data);
				afterText = await this.readLocalText(path);
				beforeLabel = l.diffLeftRemote;
				afterLabel = l.diffRightLocal;
				localSide = "after";
				this.currentRemoteHash = remoteHash;
				this.currentLocalMtime = stat?.mtime ?? 0;
				if (textsAreEffectivelyEqual(beforeText, afterText)) {
					this.totalChunks = 0;
					this.includedChunks.clear();
					this.updatePartialHeader();
					this.renderIdenticalDiff(path, remoteHash, beforeText, afterText, beforeLabel, afterLabel);
					return;
				}
				break;
			}
				case "local-add": {
					afterText = await this.readLocalText(path);
					beforeLabel = l.diffLeftEmpty;
					afterLabel = l.diffRightLocal;
					localSide = "after";
					break;
				}
				case "local-del": {
					const { data } = await backend.download(path);
					beforeText = decodeText(data);
					beforeLabel = l.diffLeftRemote;
					afterLabel = l.diffRightEmpty;
					localSide = "after";
					break;
				}
			case "remote-mod": {
				beforeText = await this.readLocalText(path);
				const { data, hash: remoteHash } = await backend.download(path);
				afterText = decodeText(data);
				beforeLabel = l.diffLeftLocal;
				afterLabel = l.diffRightRemote;
				localSide = "before";
				if (textsAreEffectivelyEqual(beforeText, afterText)) {
					this.renderIdenticalDiff(path, remoteHash, beforeText, afterText, beforeLabel, afterLabel);
					return;
				}
				break;
			}
				case "remote-del": {
					beforeText = await this.readLocalText(path);
					beforeLabel = l.diffLeftLocal;
					afterLabel = l.diffRightEmpty;
					localSide = "before";
					break;
				}
			}

			await this.renderDiff(path, beforeText, afterText, beforeLabel, afterLabel, localSide);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			console.error("[amos-git-sync] diff load failed", e);
			this.diffContentEl?.empty();
			this.diffContentEl?.createEl("p", {
				text: l.diffError(msg),
				cls: "amos-git-sync-diff-error",
			});
		} finally {
			this.busy = false;
		}
	}

	private async readLocalText(path: string): Promise<string> {
		// The local copy may legitimately be missing (remote-added file, or a
		// conflict where the local side was deleted). Treat that as empty
		// instead of failing the whole diff.
		if (!(await this.app.vault.adapter.exists(path))) return "";
		const data = await this.app.vault.adapter.readBinary(path);
		return decodeText(data);
	}

	private async renderDiff(
		path: string,
		beforeText: string,
		afterText: string,
		beforeLabel: string,
		afterLabel: string,
		localSide: "before" | "after" = "after",
		preserveChunks = false
	): Promise<void> {
		if (!this.diffContentEl) return;
		this.diffContentEl.empty();
		const l = messages();

		const header = this.containerEl.querySelector(".amos-git-sync-diff-path");
		if (header) header.setText(`${path} — ${l.diffTitle}`);

		const beforeLines = splitLines(beforeText);
		const afterLines = splitLines(afterText);
		const rows = computeDiffRows(beforeLines, afterLines);
		this.currentRows = rows;
		this.totalChunks = countDiffChunks(rows);
		this.rebuildChunkIndex(rows);
		this.chunkCheckboxes.clear();
		this.chunkRowEls.clear();
		this.currentBeforeText = beforeText;
		this.currentAfterText = afterText;
		this.lastDiff = { path, beforeText, afterText, beforeLabel, afterLabel };
		this.localSide = localSide;

		if (!preserveChunks) {
			this.initIncludedChunks(path);
		}
		this.updatePartialHeader();

		// Drop any drag-scroll listeners from the previous render before the
		// scroll containers are recreated.
		this.dragAbort?.abort();
		this.dragAbort = new AbortController();

		this.diffContentEl.removeClass("layout-side-by-side", "layout-vertical");
		this.diffContentEl.addClass(`layout-${this.layout}`);
		this.updateLayoutButton();

		this.sectionScrollEls = [];
		this.detachScrollSync();

		const wrapper = this.diffContentEl.createDiv("amos-git-sync-diff-files");

		// Invalidate any in-flight batched render from a previous call.
		const token = ++this.renderToken;

		// Both layouts share the same two-pane DOM (independent local/remote
		// sections, each with its own label + scroll container); the
		// layout-side-by-side / layout-vertical class only flips the flex
		// direction. This guarantees each version pane is fully visible and
		// has its own horizontal scrollbar / drag-to-scroll.
		await this.renderSplitPanes(wrapper, rows, beforeLabel, afterLabel, token);
		if (token !== this.renderToken || !this.diffContentEl) return;

		this.diffContentEl.toggleClass("collapse-unchanged", this.collapseUnchanged);
		this.updateCollapseButton();
		// Sync scroll is always enabled for both side-by-side and vertical layouts.
		this.attachScrollSync();

		// Warn once for very large files so the user isn't surprised by a
		// slower (but still responsive) render.
		if (rows.length > LARGE_FILE_ROWS) {
			new Notice(messages().diffLargeFileHint(rows.length));
		}
	}

	/**
	 * True when the two texts differ only by line endings (CRLF vs LF) or are
	 * exactly equal. The sync engine normalizes CRLF before hashing on the local
	 * side, but the remote manifest stores the raw git blob SHA; a file uploaded
	 * with CRLF therefore has a different remote hash while being textually
	 * identical. Without this guard the diff view would show two identical panes
	 * for a file the panel lists as changed.
	 */
	private isPartialSupported(): boolean {
		return this.viewState?.kind === "local-mod" && this.totalChunks > 0;
	}

	private initIncludedChunks(path: string): void {
		this.includedChunks.clear();
		if (!this.isPartialSupported()) return;

		const stored = this.plugin.partialStage.get(path);
		if (stored) {
			const mtimeMatch = this.currentLocalMtime > 0 && stored.localMtime === this.currentLocalMtime;
			const hashMatch = !!this.currentRemoteHash && stored.remoteHash === this.currentRemoteHash;
			if (mtimeMatch && hashMatch && stored.totalChunks === this.totalChunks) {
				for (const idx of stored.includedChunks) {
					if (idx >= 0 && idx < this.totalChunks) this.includedChunks.add(idx);
				}
				return;
			}
			this.plugin.partialStage.invalidate(path, "stale");
		}

		const panelSelected = this.plugin.getPanelFileSelected(path);
		if (panelSelected !== false) {
			for (let k = 0; k < this.totalChunks; k++) this.includedChunks.add(k);
		}
	}

	private updatePartialHeader(): void {
		if (!this.partialBarEl || !this.partialCountEl || !this.partialToggleAllBtn) return;
		const supported = this.isPartialSupported();
		this.partialBarEl.toggleClass("is-hidden", !supported);
		if (!supported) return;
		const l = messages();
		const selectedCount = this.includedChunks.size;
		this.partialCountEl.setText(l.diffChunkCount(selectedCount, this.totalChunks));
		const allSelected = selectedCount === this.totalChunks;
		const btnTitle = allSelected ? l.diffDeselectAllChunks : l.diffSelectAllChunks;
		this.partialToggleAllBtn.setText(btnTitle);
		this.partialToggleAllBtn.setAttribute("aria-label", btnTitle);
		this.partialToggleAllBtn.disabled = this.isStale;
	}

	private syncChunkUiState(): void {
		for (let k = 0; k < this.totalChunks; k++) {
			const checked = this.includedChunks.has(k);
			const cb = this.chunkCheckboxes.get(k);
			if (cb) {
				cb.toggleClass("is-checked", checked);
				cb.toggleClass("is-disabled", this.isStale);
				cb.setAttribute("aria-checked", checked ? "true" : "false");
				cb.empty();
				if (checked) setIcon(cb, "check");
			}
			const pair = this.chunkRowEls.get(k);
			if (pair) {
				for (const tr of pair.before) tr.toggleClass("is-excluded", !checked);
				for (const tr of pair.after) tr.toggleClass("is-excluded", !checked);
			}
		}
		this.updatePartialHeader();
	}

	private toggleChunk(chunkIndex: number): void {
		if (this.isStale || !this.viewState || !this.isPartialSupported()) return;
		if (this.includedChunks.has(chunkIndex)) this.includedChunks.delete(chunkIndex);
		else this.includedChunks.add(chunkIndex);
		this.syncChunkUiState();
		this.plugin.partialStage.setHunkSelection({
			path: this.viewState.path,
			localMtime: this.currentLocalMtime,
			remoteHash: this.currentRemoteHash,
			totalChunks: this.totalChunks,
			includedChunks: new Set(this.includedChunks),
			baseText: this.currentBeforeText,
			localText: this.currentAfterText,
			rows: this.currentRows,
		});
	}

	private toggleAllChunks(): void {
		if (this.isStale || !this.viewState || !this.isPartialSupported()) return;
		const selectAll = this.includedChunks.size < this.totalChunks;
		this.includedChunks.clear();
		if (selectAll) {
			for (let k = 0; k < this.totalChunks; k++) this.includedChunks.add(k);
		}
		this.syncChunkUiState();
		this.plugin.partialStage.setHunkSelection({
			path: this.viewState.path,
			localMtime: this.currentLocalMtime,
			remoteHash: this.currentRemoteHash,
			totalChunks: this.totalChunks,
			includedChunks: new Set(this.includedChunks),
			baseText: this.currentBeforeText,
			localText: this.currentAfterText,
			rows: this.currentRows,
		});
	}

	private markStale(): void {
		if (this.isStale || !this.isPartialSupported()) return;
		this.isStale = true;
		this.staleBannerEl?.removeClass("is-hidden");
		this.syncChunkUiState();
	}

	/**
	 * Renders a friendly placeholder when the local and remote contents are
	 * textually identical but the sync state says the file changed. Offers a
	 * one-click way to realign the local sync state with the remote hash.
	 */
	private renderIdenticalDiff(
		path: string,
		remoteHash: string,
		beforeText: string,
		afterText: string,
		beforeLabel: string,
		afterLabel: string
	): void {
		if (!this.diffContentEl) return;
		this.diffContentEl.empty();
		const l = messages();

		const container = this.diffContentEl.createDiv("amos-git-sync-diff-identical");
		container.createEl("p", {
			text: l.diffIdenticalHint,
			cls: "amos-git-sync-diff-identical-hint",
		});

		const actions = container.createDiv("amos-git-sync-diff-identical-actions");
		const syncBtn = actions.createEl("button", {
			text: l.diffMarkSynced,
			cls: "mod-cta",
		});
		const localText = this.localSide === "before" ? beforeText : afterText;
		syncBtn.addEventListener("click", () => void this.markAsSynced(path, localText));

		const showBtn = actions.createEl("button", {
			text: l.diffShowAnyway,
			cls: "amos-git-sync-diff-identical-secondary",
		});
		showBtn.addEventListener("click", () =>
			void this.renderDiff(path, beforeText, afterText, beforeLabel, afterLabel)
		);
	}

	private async markAsSynced(path: string, localText: string): Promise<void> {
		const l = messages();
		try {
			const backend = createBackend(this.plugin.settings);
			const normalized = new TextEncoder().encode(normalizeTextLineEndings(localText)).buffer;
			const localHash = await backend.hashData(normalized);
			this.plugin.markBaseline(path, localHash);
			this.plugin.partialStage.invalidate(path, "discarded");
			await this.plugin.savePluginData();
			new Notice(l.diffMarkedAsSynced(path));
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(l.diffMarkSyncedFailed(msg), 8000);
		}
	}

	/**
	 * Renders the diff as two independent panes — one for the "before"
	 * version, one for the "after" version. Each pane owns its own label,
	 * scroll container and [num + content] table, so:
	 *  - both version labels are always fully visible (never squeezed by
	 *    an over-wide shared table);
	 *  - each pane gets its own horizontal scrollbar and drag-to-scroll,
	 *    so long lines can be revealed per version (see reference:
	 *    ConflictDiffModal uses the same structure);
	 *  - vertical scrolling stays ratio-synced via attachScrollSync().
	 *
	 * Side-by-side vs vertical is purely a CSS flex-direction switch on
	 * .amos-git-sync-diff-files, driven by the layout-* class set in
	 * renderDiff().
	 */
	private renderSplitPanes(
		wrapper: HTMLElement,
		rows: DiffRow[],
		beforeLabel: string,
		afterLabel: string,
		token: number
	): Promise<void> {
		const beforeSection = wrapper.createDiv("amos-git-sync-diff-section amos-git-sync-diff-section-before");
		beforeSection.createDiv("amos-git-sync-diff-section-label").setText(beforeLabel);
		const beforeScroll = beforeSection.createDiv("amos-git-sync-diff-section-scroll");
		const beforeTable = beforeScroll.createEl("table", { cls: "amos-git-sync-diff-section-table" });
		this.sectionScrollEls.push(beforeScroll);
		this.attachDragScroll(beforeScroll);

		const afterSection = wrapper.createDiv("amos-git-sync-diff-section amos-git-sync-diff-section-after");
		afterSection.createDiv("amos-git-sync-diff-section-label").setText(afterLabel);
		const afterScroll = afterSection.createDiv("amos-git-sync-diff-section-scroll");
		const partialSupported = this.isPartialSupported();
		const afterTable = afterScroll.createEl("table", {
			cls: partialSupported
				? "amos-git-sync-diff-section-table has-chunk-select"
				: "amos-git-sync-diff-section-table",
		});
		this.sectionScrollEls.push(afterScroll);
		this.attachDragScroll(afterScroll);

		const firstLocalRowByChunk = computeFirstLocalRowByChunk(rows, this.localSide);
		const segments = buildRowSegments(rows);
		if (rows.length <= BATCH_THRESHOLD) {
			for (const seg of segments) {
				if (token !== this.renderToken) return Promise.resolve();
				this.renderSplitSegment(beforeTable, afterTable, seg, rows, firstLocalRowByChunk, partialSupported);
			}
			return Promise.resolve();
		}
		return this.renderSegmentsBatched(
			token,
			segments,
			(seg) => this.renderSplitSegment(beforeTable, afterTable, seg, rows, firstLocalRowByChunk, partialSupported)
		);
	}

	private renderSplitSegment(
		beforeTable: HTMLElement,
		afterTable: HTMLElement,
		seg: DiffSegment,
		rows: DiffRow[],
		firstLocalRowByChunk: Map<number, number>,
		partialSupported: boolean
	): void {
		const l = messages();
		const CONTEXT_LINES = 2;
		const len = seg.end - seg.start + 1;

		if (seg.type === "diff" || len <= CONTEXT_LINES * 2) {
			const beforeBody = beforeTable.createEl("tbody");
			const afterBody = afterTable.createEl("tbody");
			for (let i = seg.start; i <= seg.end; i++) {
				const row = rows[i];
				const chunkIndex = row.chunkIndex >= 0 ? row.chunkIndex : undefined;
				const isChunkFirst = chunkIndex !== undefined && (i === 0 || rows[i - 1].chunkIndex !== chunkIndex);
				const showRevert =
					chunkIndex !== undefined &&
					(partialSupported ? firstLocalRowByChunk.get(chunkIndex) === i : true);
				this.renderSplitRows(beforeBody, afterBody, row, chunkIndex, {
					collapsible: false,
					isChunkFirst,
					showRevert,
					partialSupported,
				});
			}
			return;
		}

		const beforeGroup = beforeTable.createEl("tbody", { cls: "amos-git-sync-diff-collapsed-body" });
		const afterGroup = afterTable.createEl("tbody", { cls: "amos-git-sync-diff-collapsed-body" });

		for (let i = seg.start; i < seg.start + CONTEXT_LINES; i++) {
			this.renderSplitRows(beforeGroup, afterGroup, rows[i], undefined, {
				collapsible: false,
				isChunkFirst: false,
				showRevert: false,
				partialSupported,
			});
		}

		const hiddenCount = len - CONTEXT_LINES * 2;
		const beforePlaceholder = beforeGroup.createEl("tr", {
			cls: "amos-git-sync-diff-row amos-git-sync-diff-collapsed-placeholder",
		});
		beforePlaceholder.createEl("td", { cls: "amos-git-sync-diff-num" }).setText("⋯");
		beforePlaceholder.createEl("td", { cls: "amos-git-sync-diff-cell" });

		const afterPlaceholder = afterGroup.createEl("tr", {
			cls: "amos-git-sync-diff-row amos-git-sync-diff-collapsed-placeholder",
		});
		if (partialSupported) {
			afterPlaceholder.createEl("td", { cls: "amos-git-sync-diff-check-col" });
		}
		afterPlaceholder.createEl("td", { cls: "amos-git-sync-diff-num" }).setText("⋯");
		afterPlaceholder.createEl("td", { cls: "amos-git-sync-diff-cell" }).setText(l.diffUnchangedLines(hiddenCount));

		// Lazy-load the hidden middle lines on first expand (one fragment per
		// side so the two panes stay in sync).
		const expand = () => {
			if (!beforeGroup.hasAttribute("data-expanded")) {
				beforeGroup.setAttribute("data-expanded", "1");
				const beforeFrag = document.createDocumentFragment();
				const afterFrag = document.createDocumentFragment();
				for (let i = seg.start + CONTEXT_LINES; i <= seg.end - CONTEXT_LINES; i++) {
					const { before, after } = this.buildSplitRows(rows[i], undefined, {
						collapsible: true,
						isChunkFirst: false,
						showRevert: false,
						partialSupported,
					});
					beforeFrag.appendChild(before);
					afterFrag.appendChild(after);
				}
				beforePlaceholder.after(beforeFrag);
				afterPlaceholder.after(afterFrag);
			}
			beforeGroup.toggleClass("is-expanded", true);
			afterGroup.toggleClass("is-expanded", true);
		};
		beforePlaceholder.addEventListener("click", expand);
		afterPlaceholder.addEventListener("click", expand);

		for (let i = seg.end - CONTEXT_LINES + 1; i <= seg.end; i++) {
			this.renderSplitRows(beforeGroup, afterGroup, rows[i], undefined, {
				collapsible: false,
				isChunkFirst: false,
				showRevert: false,
				partialSupported,
			});
		}
	}

	private renderSplitRows(
		beforeBody: HTMLElement,
		afterBody: HTMLElement,
		row: DiffRow,
		chunkIndex: number | undefined,
		opts: {
			collapsible: boolean;
			isChunkFirst: boolean;
			showRevert: boolean;
			partialSupported: boolean;
		}
	): void {
		const { before, after } = this.buildSplitRows(row, chunkIndex, opts);
		beforeBody.appendChild(before);
		afterBody.appendChild(after);
	}

	/** Builds the before/after row pair (one row per pane table). Native DOM
	 * so the rows can be appended into a tbody or a DocumentFragment (lazy
	 * expand). Both panes render one single-line row per DiffRow, so the two
	 * tables stay vertically aligned. */
	private buildSplitRows(
		row: DiffRow,
		chunkIndex: number | undefined,
		opts: {
			collapsible: boolean;
			isChunkFirst: boolean;
			showRevert: boolean;
			partialSupported: boolean;
		}
	): { before: HTMLTableRowElement; after: HTMLTableRowElement } {
		const l = messages();
		const { collapsible, isChunkFirst, showRevert, partialSupported } = opts;
		const excluded = chunkIndex !== undefined && partialSupported && !this.includedChunks.has(chunkIndex);

		const beforeTr = document.createElement("tr");
		beforeTr.className = collapsible
			? `amos-git-sync-diff-row amos-git-sync-diff-collapsible ${row.oldLine > 0 ? `state-${row.state}` : "state-placeholder"}`
			: `amos-git-sync-diff-row ${row.oldLine > 0 ? `state-${row.state}` : "state-placeholder"}`;
		if (excluded) beforeTr.classList.add("is-excluded");
		const beforeNum = document.createElement("td");
		beforeNum.className = "amos-git-sync-diff-num";
		beforeNum.textContent = row.oldLine > 0 ? String(row.oldLine) : "";
		const beforeCell = document.createElement("td");
		beforeCell.className = `amos-git-sync-diff-cell ${row.oldLine === 0 ? "amos-git-sync-diff-empty" : ""}`;
		const beforeText = document.createElement("span");
		beforeText.className = "amos-git-sync-diff-cell-text";
		beforeText.textContent = row.oldLine > 0 ? row.oldText : "";
		beforeCell.appendChild(beforeText);

		const afterTr = document.createElement("tr");
		afterTr.className = collapsible
			? `amos-git-sync-diff-row amos-git-sync-diff-collapsible ${row.newLine > 0 ? `state-${row.state}` : "state-placeholder"}`
			: `amos-git-sync-diff-row ${row.newLine > 0 ? `state-${row.state}` : "state-placeholder"}`;
		if (excluded) afterTr.classList.add("is-excluded");

		let afterCheckCell: HTMLTableCellElement | null = null;
		if (partialSupported) {
			afterCheckCell = document.createElement("td");
			afterCheckCell.className = "amos-git-sync-diff-check-col";
			if (chunkIndex !== undefined && isChunkFirst) {
				const cb = document.createElement("span");
				const checked = this.includedChunks.has(chunkIndex);
				cb.className = checked
					? "amos-git-sync-diff-chunk-cb is-checked"
					: "amos-git-sync-diff-chunk-cb";
				if (this.isStale) cb.classList.add("is-disabled");
				cb.setAttribute("role", "checkbox");
				cb.setAttribute("tabindex", "0");
				cb.setAttribute("aria-checked", checked ? "true" : "false");
				cb.setAttribute("aria-label", l.diffIncludeChunk);
				cb.title = l.diffIncludeChunk;
				if (checked) setIcon(cb, "check");
				cb.addEventListener("click", (evt) => {
					evt.stopPropagation();
					this.toggleChunk(chunkIndex);
				});
				cb.addEventListener("keydown", (evt) => {
					if (evt.key === " " || evt.key === "Enter") {
						evt.preventDefault();
						evt.stopPropagation();
						this.toggleChunk(chunkIndex);
					}
				});
				afterCheckCell.appendChild(cb);
				this.chunkCheckboxes.set(chunkIndex, cb);
			}
		}

		const afterNum = document.createElement("td");
		afterNum.className = "amos-git-sync-diff-num";
		afterNum.textContent = row.newLine > 0 ? String(row.newLine) : "";
		const afterCell = document.createElement("td");
		afterCell.className = `amos-git-sync-diff-cell ${row.newLine === 0 ? "amos-git-sync-diff-empty" : ""}`;
		const afterText = document.createElement("span");
		afterText.className = "amos-git-sync-diff-cell-text";
		afterText.textContent = row.newLine > 0 ? row.newText : "";
		afterCell.appendChild(afterText);

		beforeTr.append(beforeNum, beforeCell);
		if (afterCheckCell) afterTr.append(afterCheckCell, afterNum, afterCell);
		else afterTr.append(afterNum, afterCell);

		if (chunkIndex !== undefined) {
			let list = this.chunkRowEls.get(chunkIndex);
			if (!list) {
				list = { before: [], after: [] };
				this.chunkRowEls.set(chunkIndex, list);
			}
			list.before.push(beforeTr);
			list.after.push(afterTr);
		}

		if (chunkIndex !== undefined && showRevert) {
			const attach = (numCell: HTMLElement) => {
				const revertBtn = document.createElement("button");
				revertBtn.textContent = "↩";
				revertBtn.title = l.diffRevertChunk;
				revertBtn.className = "amos-git-sync-diff-revert-btn";
				revertBtn.addEventListener("click", (evt) => {
					evt.stopPropagation();
					void this.onRevertChunk(chunkIndex);
				});
				numCell.appendChild(revertBtn);
			};
			if (this.localSide === "before" && row.oldLine > 0) attach(beforeNum);
			if (this.localSide === "after" && row.newLine > 0) attach(afterNum);
		}

		return { before: beforeTr, after: afterTr };
	}

	private async onRevertChunk(chunkIndex: number): Promise<void> {
		if (!this.viewState) return;
		const l = messages();
		new ConfirmModal(
			this.app,
			"",
			l.diffRevertChunkConfirm(this.viewState.path),
			l.diffRevertChunk,
			() => void this.revertChunk(chunkIndex)
		).open();
	}

	private async revertChunk(chunkIndex: number): Promise<void> {
		if (!this.viewState || !this.diffContentEl) return;
		const { path, kind } = this.viewState;
		const l = messages();
		this.diffContentEl.setText(l.diffLoading);

		try {
			// Use the prebuilt chunk index instead of a full O(rows) scan.
			const chunkRows = this.chunkRowsIndex.get(chunkIndex) ?? [];
			if (chunkRows.length === 0) return;

			const newText = buildTextWithChunkReverted(
			kind,
			this.currentBeforeText,
			this.currentAfterText,
			chunkRows
		);
			await this.writeLocalText(path, newText);
			this.plugin.partialStage.invalidate(path, "discarded");
			new Notice(l.diffReverted);
			void this.loadDiff();
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			console.error("[amos-git-sync] revert chunk failed", e);
			new Notice(l.diffRevertFailed(msg));
		}
	}

	private async writeLocalText(path: string, text: string): Promise<void> {
		const encoder = new TextEncoder();
		await this.app.vault.adapter.writeBinary(path, encoder.encode(text).buffer);
	}

	/** Rebuilds the chunkIndex → rows map so reverting a chunk is O(1). */
	private rebuildChunkIndex(rows: DiffRow[]): void {
		this.chunkRowsIndex.clear();
		for (const row of rows) {
			if (row.chunkIndex < 0) continue;
			const list = this.chunkRowsIndex.get(row.chunkIndex);
			if (list) list.push(row);
			else this.chunkRowsIndex.set(row.chunkIndex, [row]);
		}
	}

	/** Renders segments one at a time, yielding to the browser between frames
	 * so the main thread stays responsive on very large diffs. A stale `token`
	 * (from a newer render or view switch) aborts the work cleanly. */
	private renderSegmentsBatched(
		token: number,
		segments: Array<{ type: "equal" | "diff"; start: number; end: number }>,
		render: (seg: { type: "equal" | "diff"; start: number; end: number }) => void
	): Promise<void> {
		return new Promise((resolve) => {
			let idx = 0;
			const step = () => {
				if (token !== this.renderToken) {
					resolve();
					return;
				}
				const start = performance.now();
				while (idx < segments.length) {
					render(segments[idx++]);
					// Stop the frame once the budget is used; resume next tick.
					if (performance.now() - start > FRAME_BUDGET_MS) break;
				}
				if (idx < segments.length) requestAnimationFrame(step);
				else resolve();
			};
			requestAnimationFrame(step);
		});
	}
}

/** Opens a diff view for the given path and change kind. */
export async function openDiffView(
	plugin: CloudSyncPlugin,
	path: string,
	kind: DiffKind
): Promise<void> {
	const { workspace } = plugin.app;
	const leaf = workspace.getLeaf("tab");
	await leaf.setViewState({
		type: DIFF_VIEW_TYPE,
		active: true,
		state: { path, kind },
	});
	workspace.revealLeaf(leaf);
}
