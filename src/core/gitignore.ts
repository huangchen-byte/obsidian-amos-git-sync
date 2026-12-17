import { Vault } from "obsidian";
import ignore from "ignore";

const GITIGNORE_FILE = ".gitignore";

const MANAGED_START = "# >>> amos-git-sync managed exclusions >>>";
const MANAGED_END = "# <<< amos-git-sync managed exclusions <<<";

/**
 * Default .gitignore created when none exists.
 * These rules live in a user-editable file rather than being hardcoded in the plugin.
 */
function buildDefaultGitignore(configDir: string): string {
	return [
		"# Git internal version control data, must never be synced",
		".git",
		"",
		"# Plugin diagnostic log",
		"_amos-git-sync-log.md",
		"",
		"# Obsidian trash directory",
		".trash",
		"",
		"# Obsidian workspace layout files, stores panel and tab states. Do not sync across different devices",
		`${configDir}/workspace.json`,
		`${configDir}/workspace-mobile.json`,
		`${configDir}/plugins/amos-git-sync/data.json`,
	].join("\n");
}

/**
 * Manages .gitignore-based exclusion for the sync engine.
 *
 * - Reads .gitignore from the vault root and matches paths with the `ignore` library.
 * - Maintains a plugin-managed section inside .gitignore that mirrors the legacy
 *   "Excluded folders" setting.
 * - Creates a default .gitignore if none exists so that sensitive directories
 *   (e.g. .obsidian) are not synced by accident.
 */
export class GitIgnoreManager {
	private ig: ReturnType<typeof ignore>;
	private loaded = false;

	constructor(private vault: Vault) {
		this.ig = ignore();
	}

	/** Creates a default .gitignore only if the vault does not already have one. */
	async ensureExists(): Promise<void> {
		const adapter = this.vault.adapter;
		if (!(await adapter.exists(GITIGNORE_FILE))) {
			await adapter.write(GITIGNORE_FILE, buildDefaultGitignore(this.vault.configDir));
		}
	}

	/** (Re)loads .gitignore from disk. Must be called before using isIgnored(). */
	async load(): Promise<void> {
		const adapter = this.vault.adapter;
		this.ig = ignore();
		if (await adapter.exists(GITIGNORE_FILE)) {
			const content = await adapter.read(GITIGNORE_FILE);
			this.ig.add(content);
		}
		this.loaded = true;
	}

	/** Returns true if the given vault-relative path is ignored by .gitignore. */
	isIgnored(path: string): boolean {
		if (!this.loaded) {
			return false;
		}
		return this.ig.ignores(path);
	}

	/** Reads the raw content of .gitignore from the vault root. */
	async readFullContent(): Promise<string> {
		const adapter = this.vault.adapter;
		if (!(await adapter.exists(GITIGNORE_FILE))) {
			return "";
		}
		return await adapter.read(GITIGNORE_FILE);
	}

	/** Overwrites .gitignore with the given raw content and reloads matcher immediately. */
	async writeFullContent(content: string): Promise<void> {
		const adapter = this.vault.adapter;
		await adapter.write(GITIGNORE_FILE, content);
		await this.load();
	}

	/**
	 * Appends a single rule line to .gitignore if not already present.
	 * Returns true when the file was modified, false when the rule already exists.
	 */
	async appendRule(rule: string): Promise<boolean> {
		const normalized = rule.trim();
		if (!normalized) return false;
		await this.ensureExists();
		const content = await this.readFullContent();
		const exists = content
			.split(/\r?\n/)
			.map((line) => line.trim())
			.some((line) => line.length > 0 && !line.startsWith("#") && line === normalized);
		if (exists) return false;
		const separator = content.length === 0 || content.endsWith("\n") ? "" : "\n";
		await this.writeFullContent(`${content}${separator}${normalized}\n`);
		return true;
	}

	/**
	 * Reads the plugin-managed exclusion list from .gitignore and returns it as a
	 * comma-separated string for the settings UI.
	 */
	async readManagedFolders(): Promise<string> {
		const adapter = this.vault.adapter;
		if (!(await adapter.exists(GITIGNORE_FILE))) {
			return "";
		}
		const content = await adapter.read(GITIGNORE_FILE);
		const block = this.extractManagedBlock(content);
		return block
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length > 0 && !line.startsWith("#"))
			.map((line) => line.replace(/\/+$/, ""))
			.join(", ");
	}

	/**
	 * Writes the plugin-managed exclusion list back to .gitignore.
	 * Existing user entries outside the managed block are preserved.
	 */
	async writeManagedFolders(foldersText: string): Promise<void> {
		const adapter = this.vault.adapter;

		await this.ensureExists();
		let content = (await adapter.exists(GITIGNORE_FILE))
			? await adapter.read(GITIGNORE_FILE)
			: buildDefaultGitignore(this.vault.configDir);

		const folders = foldersText
			.split(",")
			.map((s) => s.trim())
			.filter((s) => s.length > 0)
			.map((s) => s.replace(/\/+$/, ""));

		const managedBlock = [
			MANAGED_START,
			"# The following entries are managed by the Amos Git Sync plugin settings.",
			...folders.map((f) => `${f}/`),
			MANAGED_END,
		].join("\n");

		const start = content.indexOf(MANAGED_START);
		const end = content.indexOf(MANAGED_END);

		if (start !== -1 && end !== -1 && end > start) {
			content =
				content.slice(0, start) +
				managedBlock +
				content.slice(end + MANAGED_END.length);
		} else {
			content = content.trimEnd() + "\n\n" + managedBlock + "\n";
		}

		await adapter.write(GITIGNORE_FILE, content);
	}

	private extractManagedBlock(content: string): string {
		const start = content.indexOf(MANAGED_START);
		const end = content.indexOf(MANAGED_END);
		if (start === -1 || end === -1 || end <= start) {
			return "";
		}
		return content.slice(start + MANAGED_START.length, end);
	}
}
