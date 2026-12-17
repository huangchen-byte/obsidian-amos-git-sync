import { App, DropdownComponent, Notice, PluginSettingTab, Setting } from "obsidian";
import { messages } from "../utils/i18n";
import type CloudSyncPlugin from "../main";
import type { TokenManager } from "../core/token-manager";
import {
	DEFAULT_GITEA_URL,
	DEFAULT_GITLAB_URL,
	DEFAULT_SETTINGS,
	type BackendType,
	type PanelViewMode,
	type SyncSettings,
} from "../types/settings";
import {
	clearBranchCache,
	getDefaultGitignoreRules,
	getCachedBranches,
	hostCfg,
	setCachedBranches,
	type Host,
} from "./host-config";
import { TokenSelectModal } from "./token-select-modal";
import { ConfirmModal } from "../ui/components/confirm-modal";

export { DEFAULT_SETTINGS };

export class SyncSettingTab extends PluginSettingTab {
	private branchWidgets = new Map<
		Host,
		{ setting: Setting; dropdown: DropdownComponent; host: Host }
	>();
	private tokenManager: TokenManager;
	private branchRefreshTimer: number | null = null;
	private branchFetchSeq = 0;
	private gitignoreSaveTimer: number | null = null;
	private targetSummaryEl: HTMLElement | null = null;
	private displaySeq = 0;

	constructor(app: App, private plugin: CloudSyncPlugin) {
		super(app, plugin);
		this.tokenManager = plugin.tokenManager;
	}

	hide(): void {
		if (this.branchRefreshTimer !== null) {
			window.clearTimeout(this.branchRefreshTimer);
			this.branchRefreshTimer = null;
		}
		if (this.gitignoreSaveTimer !== null) {
			window.clearTimeout(this.gitignoreSaveTimer);
			this.gitignoreSaveTimer = null;
		}
		super.hide();
	}

	display(): void {
		void this.renderDisplay();
	}

	private async renderDisplay(): Promise<void> {
		const seq = ++this.displaySeq;
		const { containerEl } = this;
		containerEl.empty();
		this.branchWidgets.clear();
		const l = messages();
		const s = this.plugin.settings;
		const saveUi = () => this.plugin.savePluginData({ notifyPanels: true, refreshRemote: false });
		const gitignoreContent = await this.plugin.gitIgnoreManager.readFullContent();
		if (seq !== this.displaySeq) return;

		await this.plugin.migrateTokensToKeychain();
		if (seq !== this.displaySeq) return;
		const hasKeychain = !!this.app.secretStorage;

		// ── 1. 仓库设置 ──────────────────────────────────────
		this.createSectionHeader(containerEl, l.sectionRepo);
		this.targetSummaryEl = containerEl.createDiv("amos-git-sync-target-summary");
		this.updateTargetSummary();

		new Setting(containerEl)
			.setName(l.settingsBackend)
			.setDesc(l.settingsBackendDesc)
			.addDropdown((d) =>
				d
					.addOption("gitee", l.optionGitee)
					.addOption("github", l.optionGithub)
					.addOption("gitlab", l.optionGitlab)
					.addOption("gitea", l.optionGitea)
					.setValue(s.backend)
					.onChange(async (v) => {
						s.backend = v as BackendType;
						await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
						await this.renderDisplay();
					})
			);

		this.renderQuickUrlParser();

		if (s.backend === "gitee") {
			await this.renderRepoSection("gitee", l.settingsGiteeToken, l.settingsGiteeTokenDesc, hasKeychain);
		} else if (s.backend === "github") {
			await this.renderRepoSection("github", l.settingsGithubToken, l.settingsGithubTokenDesc, hasKeychain);
		} else if (s.backend === "gitlab") {
			this.renderInstanceUrlSetting("gitlab", l.settingsGitlabUrl, l.settingsGitlabUrlDesc, DEFAULT_GITLAB_URL);
			await this.renderRepoSection("gitlab", l.settingsGitlabToken, l.settingsGitlabTokenDesc, hasKeychain);
		} else {
			this.renderInstanceUrlSetting("gitea", l.settingsGiteaUrl, l.settingsGiteaUrlDesc, DEFAULT_GITEA_URL);
			await this.renderRepoSection("gitea", l.settingsGiteaToken, l.settingsGiteaTokenDesc, hasKeychain);
		}

		// ── 2. 同步设置 ──────────────────────────────────────
		this.createSectionHeader(containerEl, l.sectionAutoSync);

		new Setting(containerEl)
			.setName(l.settingsSyncOnStart)
			.setDesc(l.settingsSyncOnStartDesc)
			.addToggle((t) =>
				t.setValue(s.syncOnStart).onChange(async (v) => {
					s.syncOnStart = v;
					await saveUi();
				})
			);

		new Setting(containerEl)
			.setName(l.settingsAutoSync)
			.setDesc(l.settingsAutoSyncDesc)
			.addText((t) => {
				t.setValue(String(s.autoSyncMinutes)).onChange(async (v) => {
					const n = Number(v);
					s.autoSyncMinutes = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
					await saveUi();
					this.plugin.setupAutoSync();
				});
				t.inputEl.type = "number";
				t.inputEl.min = "0";
				t.inputEl.step = "1";
				t.inputEl.inputMode = "numeric";
			});

		new Setting(containerEl)
			.setName(l.settingsMergeStrategy)
			.setDesc(l.settingsMergeStrategyDesc)
			.addDropdown((d) =>
				d
					.addOption("mtime", l.optionMergeMtime)
					.addOption("remote", l.optionMergeRemote)
					.addOption("local", l.optionMergeLocal)
					.setValue(s.mergeStrategy)
					.onChange(async (v) => {
						s.mergeStrategy = v as SyncSettings["mergeStrategy"];
						await saveUi();
					})
			);

		new Setting(containerEl)
			.setName(l.settingsCommitMode)
			.setDesc(l.settingsCommitModeDesc)
			.addDropdown((d) =>
				d
					.addOption("batch", l.optionBatch)
					.addOption("per-file", l.optionPerFile)
					.setValue(s.commitMode)
					.onChange(async (v) => {
						s.commitMode = v as SyncSettings["commitMode"];
						await saveUi();
					})
			);

		// ── 3. 界面与面板 ────────────────────────────────────
		this.createSectionHeader(containerEl, l.sectionUiPanel);

		new Setting(containerEl)
			.setName(l.settingsShowSyncRibbon)
			.setDesc(l.settingsShowSyncRibbonDesc)
			.addToggle((t) =>
				t.setValue(s.showSyncRibbon).onChange(async (v) => {
					s.showSyncRibbon = v;
					await saveUi();
					this.plugin.updateRibbonIcons();
				})
			);

		new Setting(containerEl)
			.setName(l.settingsShowPanelRibbon)
			.setDesc(l.settingsShowPanelRibbonDesc)
			.addToggle((t) =>
				t.setValue(s.showPanelRibbon).onChange(async (v) => {
					s.showPanelRibbon = v;
					await saveUi();
					this.plugin.updateRibbonIcons();
				})
			);

		new Setting(containerEl)
			.setName(l.settingsPanelViewMode)
			.setDesc(l.settingsPanelViewModeDesc)
			.addDropdown((d) =>
				d
					.addOption("tree", l.optionPanelTree)
					.addOption("flat", l.optionPanelFlat)
					.setValue(s.panelViewMode)
					.onChange(async (v) => {
						s.panelViewMode = v as PanelViewMode;
						await saveUi();
					})
			);

		new Setting(containerEl)
			.setName(l.settingsPanelShowBadge)
			.setDesc(l.settingsPanelShowBadgeDesc)
			.addToggle((t) =>
				t.setValue(s.panelShowStatusBadge).onChange(async (v) => {
					s.panelShowStatusBadge = v;
					await saveUi();
				})
			);

		new Setting(containerEl)
			.setName(l.settingsCheckLargeFile)
			.setDesc(l.settingsCheckLargeFileDesc)
			.addText((t) => {
				t.setValue(String(s.checkLargeFileMB)).onChange(async (v) => {
					const n = Number(v);
					s.checkLargeFileMB = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 10;
					await saveUi();
				});
				t.inputEl.type = "number";
				t.inputEl.min = "0";
				t.inputEl.step = "1";
				t.inputEl.inputMode = "numeric";
			});

		// ── 4. 忽略规则与日志 ─────────────────────────────────
		this.createSectionHeader(containerEl, l.sectionIgnoreAndLog);

		this.renderGitIgnoreSetting(gitignoreContent);

		new Setting(containerEl)
			.setName(l.settingsDebugLog)
			.setDesc(l.settingsDebugLogDesc)
			.addToggle((t) =>
				t.setValue(s.debugLog).onChange(async (v) => {
					s.debugLog = v;
					await saveUi();
				})
			);

		// ── 5. 危险操作 ──────────────────────────────────────
		this.createSectionHeader(containerEl, l.sectionDanger);

		new Setting(containerEl)
			.setName(l.settingsResetSyncState)
			.setDesc(l.settingsResetSyncStateDesc)
			.addButton((b) =>
				b.setButtonText(l.buttonReset).setWarning().onClick(() => {
					new ConfirmModal(
						this.app,
						l.resetConfirmTitle,
						l.resetConfirmDesc,
						l.buttonReset,
						() => {
							void this.plugin.resetSyncState();
						}
					).open();
				})
			);
	}

	private renderQuickUrlParser(): void {
		const l = messages();
		let urlDraft = "";
		const setting = new Setting(this.containerEl)
			.setName(l.settingsQuickUrl)
			.setDesc(l.settingsQuickUrlDesc);

		const apply = async () => {
			const parsed = this.parseRepoUrl(urlDraft, this.plugin.settings.backend);
			if (!parsed) {
				new Notice(l.settingsQuickUrlInvalid, 4000);
				return;
			}
			const s = this.plugin.settings;
			s.backend = parsed.host;
			const cfg = hostCfg(parsed.host);
			s[cfg.ownerKey] = parsed.owner;
			s[cfg.repoKey] = parsed.repo;
			if (parsed.host === "gitlab" && parsed.baseUrl) {
				s.gitlabUrl = parsed.baseUrl;
			} else if (parsed.host === "gitea" && parsed.baseUrl) {
				s.giteaUrl = parsed.baseUrl;
			}
			await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
			new Notice(l.settingsQuickUrlSuccess(parsed.host, parsed.owner, parsed.repo));
			await this.renderDisplay();
			void this.refreshBranchDropdown(parsed.host);
		};

		setting.addText((t) => {
			t.setPlaceholder(l.settingsQuickUrlPlaceholder);
			t.inputEl.addClass("amos-git-sync-quick-url-input");
			t.onChange((v) => {
				urlDraft = v.trim();
			});
			t.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					void apply();
				}
			});
		});

		setting.addButton((b) =>
			b.setButtonText(l.settingsQuickUrlBtn).onClick(() => void apply())
		);
	}

	private parseRepoUrl(
		raw: string,
		fallbackHost: Host
	): { host: Host; baseUrl?: string; owner: string; repo: string } | null {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		let url: URL;
		try {
			url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
		} catch {
			return null;
		}
		const parts = url.pathname
			.replace(/^\/+|\/+$/g, "")
			.replace(/\.git$/i, "")
			.split("/")
			.filter(Boolean);
		if (parts.length < 2) return null;

		const cleanParts: string[] = [];
		for (const p of parts) {
			if (p === "-" || p === "tree" || p === "blob" || p === "src") break;
			cleanParts.push(p);
		}
		if (cleanParts.length < 2) return null;

		const hostname = url.hostname.toLowerCase();
		let host: Host = fallbackHost;
		if (hostname === "gitee.com" || hostname.endsWith(".gitee.com")) host = "gitee";
		else if (hostname === "github.com" || hostname.endsWith(".github.com")) host = "github";
		else if (hostname === "gitlab.com" || hostname.includes("gitlab")) host = "gitlab";
		else if (hostname === "gitea.com" || hostname.includes("gitea")) host = "gitea";

		const repo = cleanParts[cleanParts.length - 1];
		const owner =
			host === "gitlab" ? cleanParts.slice(0, -1).join("/") : cleanParts[cleanParts.length - 2];
		if (!owner || !repo) return null;

		return {
			host,
			baseUrl: host === "gitlab" || host === "gitea" ? url.origin : undefined,
			owner,
			repo,
		};
	}

	private renderInstanceUrlSetting(
		host: "gitlab" | "gitea",
		name: string,
		desc: string,
		defaultUrl: string
	): void {
		const s = this.plugin.settings;
		new Setting(this.containerEl)
			.setName(name)
			.setDesc(desc)
			.addText((t) =>
				t
					.setPlaceholder(defaultUrl)
					.setValue(host === "gitlab" ? s.gitlabUrl : s.giteaUrl)
					.onChange((v) => {
						const next = v.trim() || defaultUrl;
						if (host === "gitlab") s.gitlabUrl = next;
						else s.giteaUrl = next;
						this.updateTargetSummary();
						this.scheduleBranchRefresh(host);
					})
			);
	}

	private async renderRepoSection(
		host: Host,
		tokenName: string,
		tokenDesc: string,
		hasKeychain: boolean
	): Promise<void> {
		const l = messages();
		const cfg = hostCfg(host);
		const s = this.plugin.settings;

		this.renderTokenSetting(host, tokenName, tokenDesc, hasKeychain);

		new Setting(this.containerEl)
			.setName(l[cfg.ownerLabel] as string)
			.setDesc(l.settingsOwnerDesc)
			.addText((t) =>
				t.setPlaceholder("your-name").setValue(s[cfg.ownerKey]).onChange((v) => {
					s[cfg.ownerKey] = v.trim();
					this.updateTargetSummary();
					this.scheduleBranchRefresh(host);
				})
			);

		new Setting(this.containerEl)
			.setName(l.settingsRepo)
			.setDesc(l.settingsRepoDesc)
			.addText((t) =>
				t.setPlaceholder("obsidian-vault").setValue(s[cfg.repoKey]).onChange((v) => {
					s[cfg.repoKey] = v.trim();
					this.updateTargetSummary();
					this.scheduleBranchRefresh(host);
				})
			);

		await this.renderBranchSetting(host, (v) => {
			s[cfg.branchKey] = v;
		});
	}

	private updateTargetSummary(): void {
		if (!this.targetSummaryEl) return;
		const l = messages();
		const s = this.plugin.settings;
		const cfg = hostCfg(s.backend);
		const owner = s[cfg.ownerKey].trim();
		const repo = s[cfg.repoKey].trim();
		const branch = (s[cfg.branchKey] || cfg.defaultBranch).trim();

		if (!owner || !repo) {
			this.targetSummaryEl.addClass("is-incomplete");
			this.targetSummaryEl.setText(l.settingsCurrentTargetIncomplete);
			return;
		}
		this.targetSummaryEl.removeClass("is-incomplete");
		const hostPrefix =
			s.backend === "gitlab" || s.backend === "gitea"
				? `${s.backend} (${this.getBaseUrl(s.backend)})`
				: s.backend;
		this.targetSummaryEl.setText(l.settingsCurrentTarget(`${hostPrefix}: ${owner}/${repo}@${branch}`));
	}

	private getBaseUrl(host: Host): string {
		const s = this.plugin.settings;
		if (host === "gitlab") return s.gitlabUrl || DEFAULT_GITLAB_URL;
		if (host === "gitea") return s.giteaUrl || DEFAULT_GITEA_URL;
		return "";
	}

	private async resolveLiveToken(host: Host): Promise<string> {
		const cfg = hostCfg(host);
		if (this.app.secretStorage) {
			const key = this.tokenManager.getActiveKey(host);
			if (!key) return "";
			return (await this.tokenManager.getToken(key)) ?? "";
		}
		return this.plugin.settings[cfg.tokenKey] ?? "";
	}

	private renderTokenSetting(
		host: Host,
		name: string,
		desc: string,
		hasKeychain: boolean
	): void {
		const l = messages();
		const cfg = hostCfg(host);
		const s = this.plugin.settings;
		const setting = new Setting(this.containerEl).setName(name).setDesc(desc);
		const activeKey = this.tokenManager.getActiveKey(host);

		// 内联状态反馈（当前密钥或连接测试结果）
		const statusRow = setting.descEl.createDiv("amos-git-sync-setting-status");
		const keyPill = statusRow.createSpan({
			cls: "amos-git-sync-token-status-pill",
			text: hasKeychain
				? activeKey
					? l.tokenCurrentSelected(activeKey)
					: l.tokenNoneSelected
				: "",
		});
		if (hasKeychain && !activeKey) {
			keyPill.addClass("is-missing");
		}
		const testResultEl = statusRow.createSpan({ cls: "amos-git-sync-test-status" });

		if (hasKeychain) {
			setting.addButton((b) =>
				b
					.setButtonText(l.selectToken)
					.setTooltip(activeKey || l.selectToken)
					.onClick(() => {
						new TokenSelectModal(this.app, this.plugin, host, () => {
							void this.renderDisplay().then(() => this.refreshBranchDropdown(host));
						}).open();
					})
			);
		} else {
			let revealed = false;
			let tokenInputEl!: HTMLInputElement;
			setting.addText((t) => {
				tokenInputEl = t.inputEl;
				t.inputEl.type = "password";
				t.setPlaceholder(l.tokenFallbackPlaceholder).setValue(s[cfg.tokenKey]);
				t.onChange((v) => {
					s[cfg.tokenKey] = v.trim();
					this.scheduleBranchRefresh(host);
				});
			});
			setting.addExtraButton((eb) => {
				eb.setIcon("eye").setTooltip(l.tokenShowHide).onClick(() => {
					revealed = !revealed;
					tokenInputEl.type = revealed ? "text" : "password";
					eb.setIcon(revealed ? "eye-off" : "eye");
				});
			});
		}

		setting.addButton((b) =>
			b
				.setButtonText(l.testToken)
				.setCta()
				.onClick(async () => {
					const token = await this.resolveLiveToken(host);
					if (!token) {
						new Notice(l.tokenNoTokenSelected);
						return;
					}
					const owner = s[cfg.ownerKey];
					const repo = s[cfg.repoKey];
					const baseUrl = host === "gitlab" || host === "gitea" ? this.getBaseUrl(host) : undefined;
					const branch = s[cfg.branchKey];
					if (!owner || !repo) {
						new Notice(l[cfg.missingSettings] as string);
						return;
					}
					b.setDisabled(true);
					testResultEl.removeClass("is-ok", "is-err");
					testResultEl.setText("");
					try {
						await cfg.testToken(owner, repo, token, baseUrl, branch);
						const okText = branch ? l.tokenTestSuccessBranch(branch) : l.tokenTestSuccess;
						testResultEl.addClass("is-ok");
						testResultEl.setText(okText);
						new Notice(okText);
					} catch (e: unknown) {
						const msg = e instanceof Error ? e.message : String(e);
						testResultEl.addClass("is-err");
						testResultEl.setText(l.tokenTestFailed(msg));
						new Notice(l.tokenTestFailed(msg), 8000);
					} finally {
						b.setDisabled(false);
					}
				})
		);
	}

	private renderGitIgnoreSetting(initialContent: string): void {
		const l = messages();
		const setting = new Setting(this.containerEl)
			.setName(l.settingsExcludeFolders)
			.setDesc(l.settingsExcludeFoldersDesc);
		setting.settingEl.addClass("amos-git-sync-gitignore-setting");

		const metaRow = setting.infoEl.createDiv("amos-git-sync-gitignore-meta");
		const saveBadge = metaRow.createSpan({ cls: "amos-git-sync-gitignore-badge" });
		const presetBtn = metaRow.createEl("button", {
			text: l.gitignoreAddPreset,
			cls: "amos-git-sync-gitignore-preset-btn",
		});

		let editorRef!: HTMLTextAreaElement;
		const flushSave = async (text: string) => {
			saveBadge.setText(l.gitignoreSaving);
			saveBadge.removeClass("is-saved");
			await this.plugin.gitIgnoreManager.writeFullContent(text);
			await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
			saveBadge.setText(l.gitignoreSaved);
			saveBadge.addClass("is-saved");
		};

		setting.addTextArea((t) => {
			editorRef = t.inputEl;
			t.setValue(initialContent);
			t.inputEl.rows = 10;
			t.inputEl.addClass("amos-git-sync-gitignore-editor");
			t.onChange((val) => {
				saveBadge.setText(l.gitignoreSaving);
				saveBadge.removeClass("is-saved");
				if (this.gitignoreSaveTimer !== null) window.clearTimeout(this.gitignoreSaveTimer);
				this.gitignoreSaveTimer = window.setTimeout(() => {
					this.gitignoreSaveTimer = null;
					void flushSave(val);
				}, 600);
			});
			t.inputEl.addEventListener("blur", () => {
				if (this.gitignoreSaveTimer !== null) {
					window.clearTimeout(this.gitignoreSaveTimer);
					this.gitignoreSaveTimer = null;
					void flushSave(t.getValue());
				}
			});
		});

		presetBtn.addEventListener("click", () => {
			void (async () => {
				let added = 0;
				for (const rule of getDefaultGitignoreRules(this.app.vault.configDir)) {
					if (await this.plugin.gitIgnoreManager.appendRule(rule)) {
						added++;
					}
				}
				if (added > 0) {
					const updated = await this.plugin.gitIgnoreManager.readFullContent();
					editorRef.value = updated;
					saveBadge.setText(l.gitignoreSaved);
					saveBadge.addClass("is-saved");
					await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
					new Notice(l.gitignorePresetAdded(added));
				} else {
					new Notice(l.gitignorePresetNone);
				}
			})();
		});
	}

	private createSectionHeader(containerEl: HTMLElement, title: string): void {
		const header = containerEl.createDiv({ cls: "setting-item" });
		header.addClass("amos-git-sync-section-header");
		const nameEl = header.createDiv({ cls: "setting-item-name" });
		nameEl.setText(title);
		header.createDiv({ cls: "setting-item-description" });
	}

	private scheduleBranchRefresh(host: Host): void {
		if (this.branchRefreshTimer !== null) {
			window.clearTimeout(this.branchRefreshTimer);
		}
		this.branchRefreshTimer = window.setTimeout(() => {
			this.branchRefreshTimer = null;
			void this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
			void this.refreshBranchDropdown(host);
		}, 500);
	}

	private async renderBranchSetting(host: Host, setBranch: (v: string) => void): Promise<void> {
		const l = messages();
		const cfg = hostCfg(host);
		const s = this.plugin.settings;
		const currentBranch = s[cfg.branchKey];
		const value = currentBranch || cfg.defaultBranch;

		let dropdownComponent!: DropdownComponent;
		let isLoading = false;

		const setting = new Setting(this.containerEl).setName(l.settingsBranch);

		setting.addDropdown((d) => {
			dropdownComponent = d;
			d.addOption(value, value);
			d.setValue(value);
			d.onChange(async (v) => {
				setBranch(v);
				this.updateTargetSummary();
				await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
			});
		});

		this.branchWidgets.set(host, { setting, dropdown: dropdownComponent, host });

		setting.addButton((b) =>
			b
				.setIcon("refresh-cw")
				.setTooltip(l.refreshBranches)
				.onClick(async () => {
					if (isLoading) return;
					// 实时读取最新配置，避免闭包读到旧值
					const liveOwner = s[cfg.ownerKey];
					const liveRepo = s[cfg.repoKey];
					const liveToken = await this.resolveLiveToken(host);
					const baseUrl = this.getBaseUrl(host);

					if (!liveOwner || !liveRepo || !liveToken) {
						setting.setDesc(l.settingsBranchNeedInfo);
						new Notice(l.settingsBranchNeedInfo);
						return;
					}

					isLoading = true;
					b.setDisabled(true);
					const seq = ++this.branchFetchSeq;
					try {
						clearBranchCache(host, baseUrl, liveOwner, liveRepo);
						const apiBase = host === "gitlab" || host === "gitea" ? baseUrl : undefined;
						const branches = await cfg.fetchBranches(liveOwner, liveRepo, liveToken, apiBase);
						if (seq !== this.branchFetchSeq) return;
						setCachedBranches(host, baseUrl, liveOwner, liveRepo, branches);
						const currentVal = dropdownComponent.getValue();
						dropdownComponent.selectEl.empty();
						for (const branch of branches) {
							dropdownComponent.addOption(branch, branch);
						}
						if (branches.includes(currentVal)) {
							dropdownComponent.setValue(currentVal);
						} else if (branches.length > 0) {
							dropdownComponent.setValue(branches[0]);
							setBranch(branches[0]);
							this.updateTargetSummary();
							await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
						}
						setting.setDesc("");
					} catch {
						if (seq === this.branchFetchSeq) {
							setting.setDesc(l.settingsBranchLoadFailed);
						}
					} finally {
						isLoading = false;
						b.setDisabled(false);
					}
				})
		);

		const initOwner = s[cfg.ownerKey];
		const initRepo = s[cfg.repoKey];
		const initToken = await this.resolveLiveToken(host);
		const initBaseUrl = this.getBaseUrl(host);
		if (initOwner && initRepo && initToken) {
			const cached = getCachedBranches(host, initBaseUrl, initOwner, initRepo);
			if (cached) {
				const currentVal = dropdownComponent.getValue();
				dropdownComponent.selectEl.empty();
				for (const branch of cached) {
					dropdownComponent.addOption(branch, branch);
				}
				if (cached.includes(currentVal)) {
					dropdownComponent.setValue(currentVal);
				} else if (cached.length > 0) {
					dropdownComponent.setValue(cached[0]);
					setBranch(cached[0]);
					await this.plugin.savePluginData({ notifyPanels: false });
				}
			}
		} else {
			setting.setDesc(l.settingsBranchNeedInfo);
		}
	}

	private async refreshBranchDropdown(host: Host): Promise<void> {
		const widget = this.branchWidgets.get(host);
		if (!widget) return;
		const cfg = hostCfg(host);
		const s = this.plugin.settings;
		const owner = s[cfg.ownerKey];
		const repo = s[cfg.repoKey];
		const token = await this.resolveLiveToken(host);
		const baseUrl = this.getBaseUrl(host);
		if (!owner || !repo || !token) {
			widget.setting.setDesc(messages().settingsBranchNeedInfo);
			return;
		}

		const seq = ++this.branchFetchSeq;
		try {
			const apiBase = host === "gitlab" || host === "gitea" ? baseUrl : undefined;
			clearBranchCache(host, baseUrl, owner, repo);
			const branches = await cfg.fetchBranches(owner, repo, token, apiBase);
			if (seq !== this.branchFetchSeq) return;
			setCachedBranches(host, baseUrl, owner, repo, branches);
			const currentVal = widget.dropdown.getValue();
			widget.dropdown.selectEl.empty();
			for (const branch of branches) {
				widget.dropdown.addOption(branch, branch);
			}
			if (branches.includes(currentVal)) {
				widget.dropdown.setValue(currentVal);
			} else if (branches.length > 0) {
				widget.dropdown.setValue(branches[0]);
				s[cfg.branchKey] = branches[0];
				this.updateTargetSummary();
				await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
			}
			widget.setting.setDesc("");
		} catch {
			if (seq === this.branchFetchSeq) {
				widget.setting.setDesc(messages().settingsBranchLoadFailed);
			}
		}
	}
}
