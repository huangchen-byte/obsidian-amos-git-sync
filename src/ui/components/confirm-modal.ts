import { App, Modal } from "obsidian";
import { messages } from "../../utils/i18n";

/** Unified destructive-action confirmation modal (discard / revert / delete secret / reset). */
export class ConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly title: string,
		private readonly message: string,
		private readonly confirmLabel: string,
		private readonly onConfirm: () => void
	) {
		super(app);
	}

	onOpen(): void {
		const l = messages();
		const { contentEl } = this;
		contentEl.empty();
		if (this.title) {
			contentEl.createEl("h3", { text: this.title });
		}
		contentEl.createEl("p", { text: this.message });
		const row = contentEl.createDiv("modal-button-row");
		row
			.createEl("button", { text: l.cancel, cls: "mod-cancel" })
			.addEventListener("click", () => this.close());
		const ok = row.createEl("button", { text: this.confirmLabel, cls: "mod-warning" });
		ok.addEventListener("click", () => {
			this.close();
			this.onConfirm();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
