import { App, Menu, Platform } from "obsidian";
import type CloudSyncPlugin from "../../main";
import { messages } from "../../utils/i18n";
import { openDiffView } from "../diff-view";
import { collectFilePaths, type TreeFile, type TreeFolder } from "../file-tree";
import {
	copyTextToClipboard,
	diffKindForSection,
	openVaultFile,
	revealInSystemFolder,
	type RenderedSection,
} from "./helpers";

export interface OverflowMenuCallbacks {
	isTree: boolean;
	busy: boolean;
	conflictCount: number;
	pluginId: string;
	onExpandAll: () => void;
	onCollapseAll: () => void;
	onSelectAllLocal: (checked: boolean) => void;
	onPull: () => void;
}

export function showOverflowMenu(
	app: App,
	evt: MouseEvent,
	anchor: HTMLElement,
	cb: OverflowMenuCallbacks
): void {
	const l = messages();
	const menu = new Menu();

	menu.addItem((item) =>
		item
			.setTitle(l.panelMenuExpandAll)
			.setIcon("chevrons-up-down")
			.setDisabled(!cb.isTree)
			.onClick(() => cb.onExpandAll())
	);
	menu.addItem((item) =>
		item
			.setTitle(l.panelMenuCollapseAll)
			.setIcon("chevrons-down-up")
			.setDisabled(!cb.isTree)
			.onClick(() => cb.onCollapseAll())
	);
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle(l.panelMenuSelectAllLocal)
			.setIcon("check-square")
			.setDisabled(cb.busy)
			.onClick(() => cb.onSelectAllLocal(true))
	);
	menu.addItem((item) =>
		item
			.setTitle(l.panelMenuDeselectAllLocal)
			.setIcon("square")
			.setDisabled(cb.busy)
			.onClick(() => cb.onSelectAllLocal(false))
	);
	if (cb.conflictCount > 0) {
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(l.panelMenuResolveConflicts(cb.conflictCount))
				.setIcon("git-merge")
				.setDisabled(cb.busy)
				.onClick(() => cb.onPull())
		);
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle(l.panelMenuOpenSettings)
			.setIcon("sliders-horizontal")
			.onClick(() => {
				const appAny = app as unknown as {
					setting?: { open: () => void; openTabById: (id: string) => void };
				};
				appAny.setting?.open();
				appAny.setting?.openTabById(cb.pluginId);
			})
	);

	const rect = anchor.getBoundingClientRect();
	if (rect.width > 0) {
		menu.showAtPosition({ x: rect.right, y: rect.bottom + 4 });
	} else {
		menu.showAtMouseEvent(evt);
	}
}

export interface SplitCommitMenuCallbacks {
	remoteCount: number;
	selectedCount: number;
	onPull: () => void;
	onCommitSkipChecks: () => void;
	onRefresh: () => void;
}

export function showSplitCommitMenu(
	evt: MouseEvent,
	anchor: HTMLElement,
	cb: SplitCommitMenuCallbacks
): void {
	const l = messages();
	const menu = new Menu();
	menu.addItem((item) =>
		item
			.setTitle(cb.remoteCount > 0 ? `${l.panelPull} (${cb.remoteCount})` : l.panelPull)
			.setIcon("arrow-down-to-line")
			.onClick(() => cb.onPull())
	);
	if (cb.selectedCount > 0) {
		menu.addItem((item) =>
			item
				.setTitle(l.panelMenuCommitSkipChecks)
				.setIcon("zap")
				.onClick(() => cb.onCommitSkipChecks())
		);
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle(l.panelRefresh)
			.setIcon("refresh-cw")
			.onClick(() => cb.onRefresh())
	);
	const rect = anchor.getBoundingClientRect();
	if (rect.width > 0) {
		menu.showAtPosition({ x: rect.left, y: rect.top - 4 });
	} else {
		menu.showAtMouseEvent(evt);
	}
}

export interface FileMenuCallbacks {
	app: App;
	plugin: CloudSyncPlugin;
	busy: boolean;
	onSetActiveDiff: (path: string) => void;
	onPull: () => void;
	onAddToGitignore: (path: string) => void;
	onDiscard: (path: string) => void;
}

export function showFileMenu(
	evt: MouseEvent,
	node: TreeFile,
	section: RenderedSection,
	cb: FileMenuCallbacks
): void {
	const l = messages();
	const menu = new Menu();
	if (node.kind === "conflict") {
		menu.addItem((item) =>
			item
				.setTitle(l.panelConflictResolveBtn)
				.setIcon("git-merge")
				.setDisabled(cb.busy)
				.onClick(() => cb.onPull())
		);
	}
	menu.addItem((item) =>
		item
			.setTitle(l.panelViewDiff)
			.setIcon("file-text")
			.onClick(() => {
				cb.onSetActiveDiff(node.path);
				void openDiffView(cb.plugin, node.path, diffKindForSection(node.kind, section.key));
			})
	);
	if (node.kind !== "deleted") {
		menu.addItem((item) =>
			item
				.setTitle(l.panelOpenFile)
				.setIcon("file")
				.onClick(() => void openVaultFile(cb.app, node.path))
		);
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle(l.panelCopyPath)
			.setIcon("copy")
			.onClick(() => void copyTextToClipboard(node.path))
	);
	if (Platform.isDesktopApp) {
		menu.addItem((item) =>
			item
				.setTitle(l.panelRevealInFolder)
				.setIcon("folder-open")
				.onClick(() => revealInSystemFolder(cb.app, node.path))
		);
	}
	if (section.selectable) {
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(l.panelMenuAddToGitignore)
				.setIcon("eye-off")
				.setDisabled(cb.busy)
				.onClick(() => cb.onAddToGitignore(node.path))
		);
		menu.addItem((item) =>
			item
				.setTitle(l.panelDiscard)
				.setIcon("rotate-ccw")
				.setDisabled(cb.busy)
				.onClick(() => cb.onDiscard(node.path))
		);
	}
	menu.showAtMouseEvent(evt);
}

export interface FolderMenuCallbacks {
	busy: boolean;
	onSetFolderSelected: (node: TreeFolder, checked: boolean) => void;
	onDiscardPaths: (paths: string[]) => void;
}

export function showFolderMenu(
	evt: MouseEvent,
	node: TreeFolder,
	selectable: boolean,
	cb: FolderMenuCallbacks
): void {
	const l = messages();
	const menu = new Menu();
	if (selectable) {
		menu.addItem((item) =>
			item
				.setTitle(l.panelSelectAll)
				.setIcon("check")
				.setDisabled(cb.busy)
				.onClick(() => cb.onSetFolderSelected(node, true))
		);
		menu.addItem((item) =>
			item
				.setTitle(l.panelDeselectAll)
				.setIcon("x")
				.setDisabled(cb.busy)
				.onClick(() => cb.onSetFolderSelected(node, false))
		);
		menu.addSeparator();
	}
	menu.addItem((item) =>
		item
			.setTitle(l.panelCopyPath)
			.setIcon("copy")
			.onClick(() => void copyTextToClipboard(node.path))
	);
	if (selectable) {
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(l.panelMenuDiscardFolder)
				.setIcon("rotate-ccw")
				.setDisabled(cb.busy)
				.onClick(() => cb.onDiscardPaths(collectFilePaths(node)))
		);
	}
	menu.showAtMouseEvent(evt);
}
