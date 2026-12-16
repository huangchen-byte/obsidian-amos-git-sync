import { App, setIcon, setTooltip } from "obsidian";
import type CloudSyncPlugin from "../../main";
import { messages } from "../../utils/i18n";
import { openDiffView } from "../diff-view";
import { collectFilePaths, type TreeFile, type TreeFolder, type TreeNode } from "../file-tree";
import {
	checkboxState,
	createCheckbox,
	diffKindForSection,
	fileIconName,
	flattenTreeFiles,
	folderLabel,
	openVaultFile,
	statusLetter,
	statusStyleClass,
	type CheckState,
	type RenderedSection,
	type SectionDef,
	type SectionKey,
} from "./helpers";

export interface TreeRenderHost {
	app: App;
	plugin: CloudSyncPlugin;
	listEl: HTMLElement;
	busy: boolean;
	activeDiffPath: string | null;
	collapsedSections: Set<SectionKey>;
	collapsedNodes: Set<string>;
	rendered: RenderedSection[];
	fileRows: Map<string, HTMLElement>;
	fileCbs: Map<string, HTMLElement>;
	fileBadges: Map<string, HTMLElement>;
	nodeKey(section: SectionKey, path: string): string;
	fileCheckState(path: string): CheckState;
	updateFileBadge(path: string): void;
	toggleSectionCollapse(key: SectionKey): void;
	toggleNodeCollapse(section: SectionKey, path: string): void;
	setSectionSelected(key: SectionKey, checked: boolean): void;
	setFolderSelected(node: TreeFolder, checked: boolean): void;
	toggleFile(path: string, checked: boolean): void;
	setActiveDiffPath(path: string): void;
	onPull(): void;
	onDiscard(path: string): void;
	onDiscardPaths(paths: string[]): void;
	showFileMenu(evt: MouseEvent, node: TreeFile, section: RenderedSection): void;
	showFolderMenu(evt: MouseEvent, node: TreeFolder, selectable: boolean): void;
}

export function renderPanelSection(host: TreeRenderHost, section: SectionDef, tree: TreeFolder): void {
	const l = messages();
	const collapsed = host.collapsedSections.has(section.key);
	const wrap = host.listEl.createDiv("amos-git-sync-panel-section");

	const header = wrap.createDiv("amos-git-sync-panel-section-header");
	const chevron = header.createEl("button", {
		cls: "clickable-icon amos-git-sync-panel-icon-btn amos-git-sync-panel-chevron",
	});
	setIcon(chevron, collapsed ? "chevron-right" : "chevron-down");
	chevron.addEventListener("click", (e) => {
		e.stopPropagation();
		host.toggleSectionCollapse(section.key);
	});

	let sectionCb: HTMLElement | undefined;
	if (section.selectable) {
		sectionCb = createCheckbox(header, "no");
		sectionCb.addEventListener("click", (e) => {
			e.stopPropagation();
			host.setSectionSelected(section.key, checkboxState(sectionCb!) !== "yes");
		});
	} else {
		header.createSpan({ cls: "amos-git-sync-panel-cb-spacer" });
	}

	header.createSpan({ text: section.title, cls: "amos-git-sync-panel-section-title" });
	header.createSpan({
		text: String(tree.counts.total),
		cls: "amos-git-sync-panel-section-count",
	});
	header.createDiv("amos-git-sync-panel-spacer");

	if (section.selectable && section.items.length > 0) {
		const discardAll = header.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-icon-btn amos-git-sync-panel-row-action",
			attr: { "aria-label": l.panelDiscardAll },
		});
		setIcon(discardAll, "rotate-ccw");
		setTooltip(discardAll, l.panelDiscardAll, { placement: "top" });
		discardAll.addEventListener("click", (e) => {
			e.stopPropagation();
			host.onDiscardPaths(section.items.map((i) => i.path));
		});
	}

	header.addEventListener("click", (e) => {
		if ((e.target as HTMLElement).closest("button, .amos-git-sync-panel-cb")) return;
		host.toggleSectionCollapse(section.key);
	});

	const record: RenderedSection = {
		key: section.key,
		tree,
		selectable: section.selectable,
		sectionCb,
		folderCbs: new Map(),
	};
	host.rendered.push(record);

	if (collapsed) return;

	if (host.plugin.settings.panelViewMode === "flat") {
		const files = flattenTreeFiles(tree);
		for (const file of files) {
			renderFileRow(host, wrap, file, 1, record, true);
		}
		return;
	}

	for (const child of tree.children) {
		renderTreeNode(host, wrap, child, 1, record);
	}
}

function renderTreeNode(
	host: TreeRenderHost,
	parent: HTMLElement,
	node: TreeNode,
	depth: number,
	section: RenderedSection
): void {
	if (node.type === "file") {
		renderFileRow(host, parent, node, depth, section, false);
		return;
	}
	renderFolderRow(host, parent, node, depth, section);
	if (host.collapsedNodes.has(host.nodeKey(section.key, node.path))) return;
	for (const child of node.children) {
		renderTreeNode(host, parent, child, depth + 1, section);
	}
}

function renderFolderRow(
	host: TreeRenderHost,
	parent: HTMLElement,
	node: TreeFolder,
	depth: number,
	section: RenderedSection
): void {
	const l = messages();
	const collapsed = host.collapsedNodes.has(host.nodeKey(section.key, node.path));
	const row = parent.createDiv("amos-git-sync-panel-row is-folder");
	row.style.paddingLeft = `${2 + depth * 12}px`;

	const chevron = row.createEl("button", {
		cls: "clickable-icon amos-git-sync-panel-icon-btn amos-git-sync-panel-chevron",
	});
	setIcon(chevron, collapsed ? "chevron-right" : "chevron-down");
	chevron.addEventListener("click", (e) => {
		e.stopPropagation();
		host.toggleNodeCollapse(section.key, node.path);
	});

	let cb: HTMLElement | undefined;
	if (section.selectable) {
		cb = createCheckbox(row, "no");
		section.folderCbs.set(node.path, cb);
		cb.addEventListener("click", (e) => {
			e.stopPropagation();
			host.setFolderSelected(node, checkboxState(cb!) !== "yes");
		});
	} else {
		row.createSpan({ cls: "amos-git-sync-panel-cb-spacer" });
	}

	const folderIcon = row.createSpan({ cls: "amos-git-sync-panel-file-icon is-folder" });
	setIcon(folderIcon, collapsed ? "folder" : "folder-open");

	const folderName = row.createSpan({
		text: folderLabel(node.name),
		cls: "amos-git-sync-panel-folder-name",
	});
	setTooltip(folderName, node.path, { placement: "top" });

	row.createSpan({
		text: String(node.counts.total),
		cls: "amos-git-sync-panel-folder-count",
	});

	if (section.selectable) {
		const actions = row.createDiv("amos-git-sync-panel-row-actions");
		const discardBtn = actions.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-icon-btn",
			attr: { "aria-label": l.panelMenuDiscardFolder, "data-mutating": "true" },
		});
		setIcon(discardBtn, "rotate-ccw");
		setTooltip(discardBtn, l.panelMenuDiscardFolder, { placement: "top" });
		discardBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			host.onDiscardPaths(collectFilePaths(node));
		});
	}

	row.addEventListener("click", (e) => {
		if ((e.target as HTMLElement).closest(".amos-git-sync-panel-cb, button")) return;
		host.toggleNodeCollapse(section.key, node.path);
	});
	row.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		host.showFolderMenu(e, node, section.selectable);
	});
}

function renderFileRow(
	host: TreeRenderHost,
	parent: HTMLElement,
	node: TreeFile,
	depth: number,
	section: RenderedSection,
	showRelPath: boolean
): void {
	const l = messages();
	const statusCls = statusStyleClass(node.kind, section.key);
	const row = parent.createDiv("amos-git-sync-panel-row is-file");
	row.style.paddingLeft = `${2 + depth * 12}px`;
	if (node.kind === "conflict") row.addClass("is-conflict");
	if (host.activeDiffPath === node.path) row.addClass("is-selected");
	host.fileRows.set(node.path, row);

	row.createSpan({ cls: "amos-git-sync-panel-chevron-spacer" });

	if (section.selectable) {
		const initialState = host.fileCheckState(node.path);
		const cb = createCheckbox(row, initialState);
		host.fileCbs.set(node.path, cb);
		cb.addEventListener("click", (e) => {
			e.stopPropagation();
			const cur = host.fileCheckState(node.path);
			host.toggleFile(node.path, cur !== "yes");
		});
	} else {
		row.createSpan({ cls: "amos-git-sync-panel-cb-spacer" });
	}

	const iconEl = row.createSpan({ cls: `amos-git-sync-panel-file-icon ${statusCls}` });
	setIcon(iconEl, fileIconName(node.path));

	const labelWrap = row.createDiv("amos-git-sync-panel-label-wrap");
	labelWrap.createSpan({
		text: node.name,
		cls: `amos-git-sync-panel-name ${statusCls}`,
	});
	setTooltip(row, node.path, { placement: "top" });

	if (showRelPath) {
		const slashIdx = node.path.lastIndexOf("/");
		if (slashIdx > 0) {
			const dirPart = folderLabel(node.path.slice(0, slashIdx));
			labelWrap.createSpan({
				text: dirPart,
				cls: "amos-git-sync-panel-relpath",
			});
		}
	}

	if (section.selectable) {
		const partialBadge = row.createSpan({
			cls: "amos-git-sync-panel-partial-badge is-hidden",
		});
		host.fileBadges.set(node.path, partialBadge);
		host.updateFileBadge(node.path);
	}

	if (host.plugin.settings.panelShowStatusBadge) {
		row.createSpan({
			text: statusLetter(node.kind, section.key),
			cls: `amos-git-sync-panel-letter ${statusCls}`,
		});
	}

	const actions = row.createDiv("amos-git-sync-panel-row-actions");
	if (node.kind !== "deleted") {
		const openBtn = actions.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-icon-btn",
			attr: { "aria-label": l.panelOpenFile },
		});
		setIcon(openBtn, "file");
		setTooltip(openBtn, l.panelOpenFile, { placement: "top" });
		openBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			void openVaultFile(host.app, node.path);
		});
	}

	if (node.kind === "conflict") {
		const resolveBtn = actions.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-icon-btn",
			attr: { "aria-label": l.panelConflictResolveBtn, "data-mutating": "true" },
		});
		setIcon(resolveBtn, "git-merge");
		setTooltip(resolveBtn, l.panelConflictResolveBtn, { placement: "top" });
		resolveBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			host.onPull();
		});
	} else if (section.selectable) {
		const discardBtn = actions.createEl("button", {
			cls: "clickable-icon amos-git-sync-panel-icon-btn",
			attr: { "aria-label": l.panelDiscard, "data-mutating": "true" },
		});
		setIcon(discardBtn, "rotate-ccw");
		setTooltip(discardBtn, l.panelDiscard, { placement: "top" });
		discardBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			host.onDiscard(node.path);
		});
	}

	row.addEventListener("click", (e) => {
		if ((e.target as HTMLElement).closest(".amos-git-sync-panel-cb, button")) return;
		host.setActiveDiffPath(node.path);
		if (node.kind === "conflict") {
			if (!host.busy) {
				host.onPull();
			} else {
				void openDiffView(host.plugin, node.path, diffKindForSection(node.kind, section.key));
			}
			return;
		}
		void openDiffView(host.plugin, node.path, diffKindForSection(node.kind, section.key));
	});
	row.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		host.showFileMenu(e, node, section);
	});
}
