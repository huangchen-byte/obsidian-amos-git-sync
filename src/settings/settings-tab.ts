import {
	App,
	DropdownComponent,
	Notice,
	PluginSettingTab,
	Setting,
	type SettingDefinitionItem,
	type SettingGroupItem,
} from "obsidian";
import { messages } from "../utils/i18n";
import type CloudSyncPlugin from "../main";
import type { TokenManager } from "../core/token-manager";
import {
	DEFAULT_GITEA_URL,
	DEFAULT_GITLAB_URL,
	DEFAULT_SETTINGS,
	type BackendType,
	type PanelViewMode,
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

	getControlValue(key: string): unknown {
		const s = this.plugin.settings;
		switch (key) {
			case "backend":
				return s.backend;
			case "syncOnStart":
				return s.syncOnStart;
			case "autoSyncMinutes":
				return s.autoSyncMinutes;
			case "mergeStrategy":
				return s.mergeStrategy;
			case "commitMode":
				return s.commitMode;
			case "showSyncRibbon":
				return s.showSyncRibbon;
			case "showPanelRibbon":
				return s.showPanelRibbon;
			case "panelViewMode":
				return s.panelViewMode;
			case "panelShowStatusBadge":
				return s.panelShowStatusBadge;
			case "checkLargeFileMB":
				return s.checkLargeFileMB;
			case "debugLog":
				return s.debugLog;
			default:
				return undefined;
		}
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const s = this.plugin.settings;
		const saveUi = () => this.plugin.savePluginData({ notifyPanels: true, refreshRemote: false });

		switch (key) {
			case "backend":
				if (value === "gitee" || value === "github" || value === "gitlab" || value === "gitea") {
					s.backend = value;
					await this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
					this.update();
				}
				break;
			case "syncOnStart":
				if (typeof value === "boolean") {
					s.syncOnStart = value;
					await saveUi();
				}
				break;
			case "autoSyncMinutes": {
				const n = Number(value);
				s.autoSyncMinutes = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
				await saveUi();
				this.plugin.setupAutoSync();
				break;
			}
			case "mergeStrategy":
				if (value === "mtime" || value === "remote" || value === "local") {
					s.mergeStrategy = value;
					await saveUi();
				}
				break;
			case "commitMode":
				if (value === "batch" || value === "per-file") {
					s.commitMode = value;
					await saveUi();
				}
				break;
			case "showSyncRibbon":
				if (typeof value === "boolean") {
					s.showSyncRibbon = value;
					await saveUi();
					this.plugin.updateRibbonIcons();
				}
				break;
			case "showPanelRibbon":
				if (typeof value === "boolean") {
					s.showPanelRibbon = value;
					await saveUi();
					this.plugin.updateRibbonIcons();
				}
				break;
			case "panelViewMode":
				if (value === "tree" || value === "flat") {
					s.panelViewMode = value as PanelViewMode;
					await saveUi();
				}
				break;
			case "panelShowStatusBadge":
				if (typeof value === "boolean") {
					s.panelShowStatusBadge = value;
					await saveUi();
				}
				break;
			case "checkLargeFileMB": {
				const n = Number(value);
				s.checkLargeFileMB = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 10;
				await saveUi();
				break;
			}
			case "debugLog":
				if (typeof value === "boolean") {
					s.debugLog = value;
					await saveUi();
				}
				break;
		}
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		this.branchWidgets.clear();
		this.targetSummaryEl = null;
		void this.plugin.migrateTokensToKeychain();

		const l = messages();
		const s = this.plugin.settings;
		const host: Host = s.backend;
		const cfg = hostCfg(host);
		const hasKeychain = !!this.app.secretStorage;

		const tokenMeta = this.getTokenMeta(host, l);
		const repoItems: SettingGroupItem[] = [
			{
				name: "",
				searchable: false,
				render: (setting) => {
					setting.settingEl.empty();
					setting.settingEl.addClass("amos-git-sync-target-summary-row");
					this.targetSummaryEl = setting.settingEl.createDiv("amos-git-sync-target-summary");
					this.updateTargetSummary();
				},
			},
			{
				name: l.settingsBackend,
				desc: l.settingsBackendDesc,
				control: {
					type: "dropdown",
					key: "backend",
					options: {
						gitee: l.optionGitee,
						github: l.optionGithub,
						gitlab: l.optionGitlab,
						gitea: l.optionGitea,
					},
				},
			},
			{
				name: l.settingsQuickUrl,
				desc: l.settingsQuickUrlDesc,
				render: (setting) => {
					this.renderQuickUrlParser(setting);
				},
			},
		];

		if (host === "gitlab") {
			repoItems.push({
				name: l.settingsGitlabUrl,
				desc: l.settingsGitlabUrlDesc,
				render: (setting) => {
					this.renderInstanceUrlSetting(setting, "gitlab", DEFAULT_GITLAB_URL);
				},
			});
		} else if (host === "gitea") {
			repoItems.push({
				name: l.settingsGiteaUrl,
				desc: l.settingsGiteaUrlDesc,
				render: (setting) => {
					this.renderInstanceUrlSetting(setting, "gitea", DEFAULT_GITEA_URL);
				},
			});
		}

		repoItems.push(
			{
				name: tokenMeta.name,
				desc: tokenMeta.desc,
				render: (setting) => {
					this.renderTokenSetting(setting, host, hasKeychain);
				},
			},
			{
				name: l[cfg.ownerLabel] as string,
				desc: l.settingsOwnerDesc,
				render: (setting) => {
					setting.addText((t) =>
						t.setPlaceholder("your-name").setValue(s[cfg.ownerKey]).onChange((v) => {
							s[cfg.ownerKey] = v.trim();
							this.updateTargetSummary();
							this.scheduleBranchRefresh(host);
						})
					);
				},
			},
			{
				name: l.settingsRepo,
				desc: l.settingsRepoDesc,
				render: (setting) => {
					setting.addText((t) =>
						t.setPlaceholder("obsidian-vault").setValue(s[cfg.repoKey]).onChange((v) => {
							s[cfg.repoKey] = v.trim();
							this.updateTargetSummary();
							this.scheduleBranchRefresh(host);
						})
					);
				},
			},
			{
				name: l.settingsBranch,
				render: (setting) => {
					this.renderBranchSetting(setting, host, (v) => {
						s[cfg.branchKey] = v;
					});
				},
			}
		);

		return [
			{
				type: "group",
				heading: l.sectionRepo,
				items: repoItems,
			},
			{
				type: "group",
				heading: l.sectionAutoSync,
				items: [
					{
						name: l.settingsSyncOnStart,
						desc: l.settingsSyncOnStartDesc,
						control: {
							type: "toggle",
							key: "syncOnStart",
						},
					},
					{
						name: l.settingsAutoSync,
						desc: l.settingsAutoSyncDesc,
						control: {
							type: "number",
							key: "autoSyncMinutes",
							min: 0,
							step: 1,
						},
					},
					{
						name: l.settingsMergeStrategy,
						desc: l.settingsMergeStrategyDesc,
						control: {
							type: "dropdown",
							key: "mergeStrategy",
							options: {
								mtime: l.optionMergeMtime,
								remote: l.optionMergeRemote,
								local: l.optionMergeLocal,
							},
						},
					},
					{
						name: l.settingsCommitMode,
						desc: l.settingsCommitModeDesc,
						control: {
							type: "dropdown",
							key: "commitMode",
							options: {
								batch: l.optionBatch,
								"per-file": l.optionPerFile,
							},
						},
					},
				],
			},
			{
				type: "group",
				heading: l.sectionUiPanel,
				items: [
					{
						name: l.settingsShowSyncRibbon,
						desc: l.settingsShowSyncRibbonDesc,
						control: {
							type: "toggle",
							key: "showSyncRibbon",
						},
					},
					{
						name: l.settingsShowPanelRibbon,
						desc: l.settingsShowPanelRibbonDesc,
						control: {
							type: "toggle",
							key: "showPanelRibbon",
						},
					},
					{
						name: l.settingsPanelViewMode,
						desc: l.settingsPanelViewModeDesc,
						control: {
							type: "dropdown",
							key: "panelViewMode",
							options: {
								tree: l.optionPanelTree,
								flat: l.optionPanelFlat,
							},
						},
					},
					{
						name: l.settingsPanelShowBadge,
						desc: l.settingsPanelShowBadgeDesc,
						control: {
							type: "toggle",
							key: "panelShowStatusBadge",
						},
					},
					{
						name: l.settingsCheckLargeFile,
						desc: l.settingsCheckLargeFileDesc,
						control: {
							type: "number",
							key: "checkLargeFileMB",
							min: 0,
							step: 1,
						},
					},
				],
			},
			{
				type: "group",
				heading: l.sectionIgnoreAndLog,
				items: [
					{
						name: l.settingsExcludeFolders,
						desc: l.settingsExcludeFoldersDesc,
						render: (setting) => {
							this.renderGitIgnoreSetting(setting);
						},
					},
					{
						name: l.settingsDebugLog,
						desc: l.settingsDebugLogDesc,
						control: {
							type: "toggle",
							key: "debugLog",
						},
					},
				],
			},
			{
				type: "group",
				heading: l.sectionDanger,
				items: [
					{
						name: l.settingsResetSyncState,
						desc: l.settingsResetSyncStateDesc,
						render: (setting) => {
							setting.addButton((b) =>
								b.setButtonText(l.buttonReset).setDestructive().onClick(() => {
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
						},
					},
				],
			},
		];
	}

	private getTokenMeta(
		host: BackendType,
		l: ReturnType<typeof messages>
	): { name: string; desc: string } {
		switch (host) {
			case "gitee":
				return { name: l.settingsGiteeToken, desc: l.settingsGiteeTokenDesc };
			case "github":
				return { name: l.settingsGithubToken, desc: l.settingsGithubTokenDesc };
			case "gitlab":
				return { name: l.settingsGitlabToken, desc: l.settingsGitlabTokenDesc };
			case "gitea":
				return { name: l.settingsGiteaToken, desc: l.settingsGiteaTokenDesc };
		}
	}

	private renderQuickUrlParser(setting: Setting): void {
		const l = messages();
		let urlDraft = "";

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
			this.update();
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
			b.setButtonText(l.settingsQuickUrlBtn).onClick(() => {
				void apply();
			})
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
		setting: Setting,
		host: "gitlab" | "gitea",
		defaultUrl: string
	): void {
		const s = this.plugin.settings;
		setting.addText((t) =>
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

	private renderTokenSetting(setting: Setting, host: Host, hasKeychain: boolean): void {
		const l = messages();
		const cfg = hostCfg(host);
		const s = this.plugin.settings;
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
							this.update();
							void this.refreshBranchDropdown(host);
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
				.onClick(() => {
					void (async () => {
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
					})();
				})
		);
	}

	private renderGitIgnoreSetting(setting: Setting): void {
		const l = messages();
		setting.settingEl.addClass("amos-git-sync-gitignore-setting");

		const metaRow = setting.infoEl.createDiv("amos-git-sync-gitignore-meta");
		const saveBadge = metaRow.createSpan({ cls: "amos-git-sync-gitignore-badge" });
		const presetBtn = metaRow.createEl("button", {
			text: l.gitignoreAddPreset,
			cls: "amos-git-sync-gitignore-preset-btn",
		});

		let editorRef!: HTMLTextAreaElement;
		let dirty = false;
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
			t.inputEl.rows = 10;
			t.inputEl.addClass("amos-git-sync-gitignore-editor");
			t.onChange((val) => {
				dirty = true;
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

		void this.plugin.gitIgnoreManager.readFullContent().then((content) => {
			if (!dirty && editorRef.isConnected) {
				editorRef.value = content;
			}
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

	private renderBranchSetting(
		setting: Setting,
		host: Host,
		setBranch: (v: string) => void
	): void {
		const l = messages();
		const cfg = hostCfg(host);
		const s = this.plugin.settings;
		const currentBranch = s[cfg.branchKey];
		const value = currentBranch || cfg.defaultBranch;

		let dropdownComponent!: DropdownComponent;
		let isLoading = false;

		setting.addDropdown((d) => {
			dropdownComponent = d;
			d.addOption(value, value);
			d.setValue(value);
			d.onChange((v) => {
				setBranch(v);
				this.updateTargetSummary();
				void this.plugin.savePluginData({ notifyPanels: true, refreshRemote: true });
			});
		});

		this.branchWidgets.set(host, { setting, dropdown: dropdownComponent, host });

		setting.addButton((b) =>
			b
				.setIcon("refresh-cw")
				.setTooltip(l.refreshBranches)
				.onClick(() => {
					void (async () => {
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
					})();
				})
		);

		void (async () => {
			const initOwner = s[cfg.ownerKey];
			const initRepo = s[cfg.repoKey];
			const initToken = await this.resolveLiveToken(host);
			const initBaseUrl = this.getBaseUrl(host);
			if (initOwner && initRepo && initToken) {
				const cached = getCachedBranches(host, initBaseUrl, initOwner, initRepo);
				if (cached && dropdownComponent.selectEl.isConnected) {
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
			} else if (setting.settingEl.isConnected) {
				setting.setDesc(l.settingsBranchNeedInfo);
			}
		})();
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
