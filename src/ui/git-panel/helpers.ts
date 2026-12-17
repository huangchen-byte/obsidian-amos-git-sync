import { App, Notice, Platform, TFile, setIcon } from "obsidian";
import type { ChangeKind, TreeFile, TreeFolder } from "../file-tree";
import type { DiffKind } from "../diff-view";
import { messages } from "../../utils/i18n";

export const COMMIT_HISTORY_KEY = "amos-git-sync-commit-history-v1";
export const MAX_COMMIT_HISTORY = 10;

export type PanelFilter = "all" | "local" | "remote" | "conflict";
export type SectionKey = "tracked" | "untracked" | "remote";
export type CheckState = "yes" | "no" | "mixed";
export type BusyAction = "commit" | "pull" | "refresh" | "discard" | null;

export interface PanelItem {
	path: string;
	kind: ChangeKind;
}

export interface SectionDef {
	key: SectionKey;
	title: string;
	items: PanelItem[];
	selectable: boolean;
}

export interface RenderedSection {
	key: SectionKey;
	tree: TreeFolder;
	selectable: boolean;
	sectionCb?: HTMLElement;
	folderCbs: Map<string, HTMLElement>;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);

export function flattenTreeFiles(folder: TreeFolder): TreeFile[] {
	const out: TreeFile[] = [];
	const walk = (node: TreeFolder) => {
		for (const child of node.children) {
			if (child.type === "file") out.push(child);
			else walk(child);
		}
	};
	walk(folder);
	return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function fileIconName(path: string): string {
	const dot = path.lastIndexOf(".");
	const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
	if (ext === "md" || ext === "markdown") return "file-text";
	if (IMAGE_EXTS.has(ext)) return "image";
	return "file";
}

export function statusStyleClass(kind: ChangeKind, sectionKey: SectionKey): string {
	if (sectionKey === "untracked") return "k-untracked";
	return `k-${kind}`;
}

export function statusLetter(kind: ChangeKind, sectionKey: SectionKey): string {
	if (sectionKey === "untracked") return "U";
	if (kind === "added") return "A";
	if (kind === "deleted") return "D";
	if (kind === "conflict") return "C";
	return "M";
}

export function folderLabel(name: string): string {
	return Platform.isWin ? name.replace(/\//g, "\\") : name;
}

export function diffKindForSection(kind: ChangeKind, sectionKey: SectionKey): DiffKind {
	if (sectionKey === "remote") {
		return kind === "deleted" ? "remote-del" : "remote-mod";
	}
	if (kind === "added") return "local-add";
	if (kind === "deleted") return "local-del";
	return "local-mod";
}

export function setCheckboxState(cb: HTMLElement, state: CheckState): void {
	cb.toggleClass("is-checked", state === "yes");
	cb.toggleClass("is-mixed", state === "mixed");
	cb.setAttribute(
		"aria-checked",
		state === "yes" ? "true" : state === "mixed" ? "mixed" : "false"
	);
	cb.empty();
	if (state === "yes") setIcon(cb, "check");
	else if (state === "mixed") setIcon(cb, "minus");
}

export function createCheckbox(parent: HTMLElement, state: CheckState): HTMLElement {
	const cb = parent.createSpan({ cls: "amos-git-sync-panel-cb" });
	cb.setAttribute("role", "checkbox");
	cb.setAttribute("tabindex", "0");
	setCheckboxState(cb, state);
	return cb;
}

export function checkboxState(cb: HTMLElement): CheckState {
	if (cb.hasClass("is-mixed")) return "mixed";
	if (cb.hasClass("is-checked")) return "yes";
	return "no";
}

export function loadCommitHistory(app: App): string[] {
	try {
		const raw: unknown = app.loadLocalStorage(COMMIT_HISTORY_KEY);
		if (Array.isArray(raw)) {
			return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
		}
	} catch {
		/* ignore */
	}
	return [];
}

export function saveCommitHistory(app: App, msg: string): void {
	const trimmed = msg.trim();
	if (!trimmed) return;
	const list = loadCommitHistory(app).filter((item) => item !== trimmed);
	list.unshift(trimmed);
	if (list.length > MAX_COMMIT_HISTORY) list.length = MAX_COMMIT_HISTORY;
	try {
		app.saveLocalStorage(COMMIT_HISTORY_KEY, list);
	} catch {
		/* ignore */
	}
}

export async function openVaultFile(app: App, path: string): Promise<void> {
	const file = app.vault.getAbstractFileByPath(path);
	if (file instanceof TFile) {
		await app.workspace.getLeaf("tab").openFile(file);
		return;
	}
	await app.workspace.openLinkText(path, "", true);
}

export async function copyTextToClipboard(text: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		new Notice(messages().panelCopied);
	} catch {
		new Notice(messages().panelCopyFailed);
	}
}

export function revealInSystemFolder(app: App, path: string): void {
	try {
		const adapter = app.vault.adapter as unknown as {
			getFullPath?: (p: string) => string;
		};
		const full = adapter.getFullPath?.(path);
		if (!full) throw new Error("full path unavailable");
		const req = (window as unknown as { require?: (m: string) => unknown }).require;
		const electron = req?.("electron") as
			| { shell?: { showItemInFolder: (p: string) => void } }
			| undefined;
		if (!electron?.shell) throw new Error("electron unavailable");
		electron.shell.showItemInFolder(full);
	} catch {
		new Notice(messages().panelRevealFailed);
	}
}
