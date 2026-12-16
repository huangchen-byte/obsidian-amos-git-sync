import { App, Modal, TFile } from "obsidian";
import type { VaultCheckIssue } from "../../core/vault-checks";
import { messages } from "../../utils/i18n";

/** Pre-commit Vault check warning modal allowing users to inspect issues or commit anyway. */
export class VaultCheckModal extends Modal {
	constructor(
		app: App,
		private readonly issues: VaultCheckIssue[],
		private readonly onProceed: () => void
	) {
		super(app);
	}

	onOpen(): void {
		const l = messages();
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("amos-git-sync-vault-check-modal");
		contentEl.createEl("h3", { text: l.vaultCheckModalTitle });
		contentEl.createEl("p", {
			text: l.vaultCheckModalIntro(this.issues.length),
			cls: "amos-git-sync-vault-check-intro",
		});

		const list = contentEl.createDiv("amos-git-sync-vault-check-list");
		for (const issue of this.issues) {
			const row = list.createDiv("amos-git-sync-vault-check-item");
			row.createSpan({ text: issue.path, cls: "amos-git-sync-vault-check-path" });
			row.createSpan({ text: issue.detail, cls: "amos-git-sync-vault-check-detail" });
			row.addEventListener("click", async () => {
				const file = this.app.vault.getAbstractFileByPath(issue.path);
				if (file instanceof TFile) {
					this.close();
					await this.app.workspace.getLeaf("tab").openFile(file);
				}
			});
		}

		const row = contentEl.createDiv("modal-button-row");
		row
			.createEl("button", { text: l.cancel, cls: "mod-cancel" })
			.addEventListener("click", () => this.close());
		const ok = row.createEl("button", { text: l.vaultCheckProceed, cls: "mod-warning" });
		ok.addEventListener("click", () => {
			this.close();
			this.onProceed();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
