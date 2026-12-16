import { App, setTooltip } from "obsidian";
import type CloudSyncPlugin from "../../main";
import { messages } from "../../utils/i18n";
import { loadCommitHistory } from "./helpers";

function addPopoverCheckbox(
	parent: HTMLElement,
	labelText: string,
	checked: boolean,
	onChange: (checked: boolean, labelEl: HTMLElement) => Promise<void>
): void {
	const row = parent.createEl("label", { cls: "amos-git-sync-panel-popover-check" });
	const input = row.createEl("input", { type: "checkbox" });
	input.checked = checked;
	const span = row.createSpan({ text: labelText });
	input.addEventListener("change", () => void onChange(input.checked, span));
}

export function renderHistoryPopover(
	app: App,
	footer: HTMLElement,
	onSelectMessage: (msg: string) => void
): HTMLElement {
	const l = messages();
	const pop = footer.createDiv("amos-git-sync-panel-popover is-history");
	pop.createDiv({ text: l.panelHistoryHeader, cls: "amos-git-sync-panel-popover-title" });
	const history = loadCommitHistory(app);
	if (history.length === 0) {
		pop.createDiv({ text: l.panelHistoryEmpty, cls: "amos-git-sync-panel-popover-empty" });
		return pop;
	}
	for (const msg of history) {
		const item = pop.createEl("button", {
			text: msg,
			cls: "amos-git-sync-panel-popover-item",
		});
		setTooltip(item, msg, { placement: "top" });
		item.addEventListener("click", () => onSelectMessage(msg));
	}
	return pop;
}

export interface GearPopoverCallbacks {
	plugin: CloudSyncPlugin;
	getLastLargeFileThresholdMB: () => number;
	setLastLargeFileThresholdMB: (mb: number) => void;
	onUpdatePlaceholder: () => void;
	onRenderList: () => void;
}

export function renderGearPopover(footer: HTMLElement, cb: GearPopoverCallbacks): HTMLElement {
	const l = messages();
	const s = cb.plugin.settings;
	const pop = footer.createDiv("amos-git-sync-panel-popover is-gear");

	pop.createDiv({ text: l.panelOptionsTitle, cls: "amos-git-sync-panel-popover-title" });

	// 1. Commit Mode 切换
	const modeBlock = pop.createDiv("amos-git-sync-panel-popover-section");
	modeBlock.createDiv({ text: l.panelOptionsCommitMode, cls: "amos-git-sync-panel-popover-label" });
	const seg = modeBlock.createDiv("amos-git-sync-panel-seg");
	const batchBtn = seg.createEl("button", { text: l.optionBatch, cls: "amos-git-sync-panel-seg-btn" });
	const perFileBtn = seg.createEl("button", { text: l.optionPerFile, cls: "amos-git-sync-panel-seg-btn" });
	const syncSeg = () => {
		batchBtn.toggleClass("is-active", s.commitMode === "batch");
		perFileBtn.toggleClass("is-active", s.commitMode === "per-file");
	};
	syncSeg();
	batchBtn.addEventListener("click", async () => {
		s.commitMode = "batch";
		syncSeg();
		cb.onUpdatePlaceholder();
		await cb.plugin.savePluginData({ notifyPanels: false });
	});
	perFileBtn.addEventListener("click", async () => {
		s.commitMode = "per-file";
		syncSeg();
		cb.onUpdatePlaceholder();
		await cb.plugin.savePluginData({ notifyPanels: false });
	});

	// 2. Vault 提交前检查
	const checksBlock = pop.createDiv("amos-git-sync-panel-popover-section");
	checksBlock.createDiv({ text: l.panelOptionsVaultChecks, cls: "amos-git-sync-panel-popover-label" });

	const threshold = s.checkLargeFileMB > 0 ? s.checkLargeFileMB : cb.getLastLargeFileThresholdMB();
	addPopoverCheckbox(
		checksBlock,
		s.checkLargeFileMB > 0 ? l.panelCheckLargeFile(s.checkLargeFileMB) : l.panelCheckLargeFileDisabled,
		s.checkLargeFileMB > 0,
		async (checked, labelEl) => {
			if (checked) {
				s.checkLargeFileMB = threshold;
				labelEl.setText(l.panelCheckLargeFile(s.checkLargeFileMB));
			} else {
				if (s.checkLargeFileMB > 0) cb.setLastLargeFileThresholdMB(s.checkLargeFileMB);
				s.checkLargeFileMB = 0;
				labelEl.setText(l.panelCheckLargeFileDisabled);
			}
			await cb.plugin.savePluginData({ notifyPanels: false });
		}
	);

	addPopoverCheckbox(checksBlock, l.panelCheckFrontmatter, s.checkFrontmatter, async (checked) => {
		s.checkFrontmatter = checked;
		await cb.plugin.savePluginData({ notifyPanels: false });
	});

	addPopoverCheckbox(checksBlock, l.panelCheckTodo, s.checkUnfinishedTodo, async (checked) => {
		s.checkUnfinishedTodo = checked;
		await cb.plugin.savePluginData({ notifyPanels: false });
	});

	// 3. 界面显示选项
	const displayBlock = pop.createDiv("amos-git-sync-panel-popover-section");
	displayBlock.createDiv({ text: l.panelOptionsDisplay, cls: "amos-git-sync-panel-popover-label" });
	addPopoverCheckbox(displayBlock, l.settingsPanelShowBadge, s.panelShowStatusBadge, async (checked) => {
		s.panelShowStatusBadge = checked;
		await cb.plugin.savePluginData({ notifyPanels: false });
		cb.onRenderList();
	});

	return pop;
}
