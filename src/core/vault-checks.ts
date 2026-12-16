import { App, TFile } from "obsidian";
import type { SyncSettings } from "../types/settings";
import { messages } from "../utils/i18n";

export type VaultCheckKind = "large-file" | "frontmatter" | "todo";

export interface VaultCheckIssue {
	path: string;
	kind: VaultCheckKind;
	detail: string;
}

const TODO_PATTERN = /^\s*[-*+]\s+\[\s\]\s+/gm;

/**
 * Inspects YAML frontmatter at the top of a Markdown document.
 * Returns null if valid, or a localized error message if missing or malformed.
 */
function inspectFrontmatter(text: string): string | null {
	const l = messages();
	if (!/^---[ \t]*\r?\n/.test(text)) {
		return l.vaultCheckFrontmatterMissing;
	}
	const rest = text.replace(/^---[ \t]*\r?\n/, "");
	const endMatch = rest.match(/\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
	if (!endMatch || endMatch.index === undefined) {
		return l.vaultCheckFrontmatterInvalid;
	}
	const body = rest.slice(0, endMatch.index);
	const lines = body.split(/\r?\n/);
	for (const line of lines) {
		if (!line.trim() || /^\s*#/.test(line)) continue;
		if (/^\t/.test(line)) {
			return l.vaultCheckFrontmatterInvalid;
		}
		if (!/^\s/.test(line) && !/^\s*-/.test(line) && !line.includes(":")) {
			return l.vaultCheckFrontmatterInvalid;
		}
	}
	return null;
}

/**
 * Runs lightweight, cross-platform pre-commit Vault checks on the selected paths.
 */
export async function runVaultChecks(
	app: App,
	paths: Iterable<string>,
	settings: SyncSettings,
	contentOverrides?: Map<string, string>
): Promise<VaultCheckIssue[]> {
	const l = messages();
	const issues: VaultCheckIssue[] = [];
	const maxBytes = settings.checkLargeFileMB > 0 ? settings.checkLargeFileMB * 1024 * 1024 : 0;

	for (const path of paths) {
		const abstract = app.vault.getAbstractFileByPath(path);
		if (!(abstract instanceof TFile)) continue;

		const overrideText = contentOverrides?.get(path);
		const fileSize =
			overrideText !== undefined
				? new TextEncoder().encode(overrideText).byteLength
				: abstract.stat.size;

		if (maxBytes > 0 && fileSize > maxBytes) {
			const mb = (fileSize / (1024 * 1024)).toFixed(1);
			issues.push({
				path,
				kind: "large-file",
				detail: l.vaultCheckLargeFileDetail(mb),
			});
		}

		const isMd = abstract.extension.toLowerCase() === "md";
		if (!isMd || (!settings.checkFrontmatter && !settings.checkUnfinishedTodo)) {
			continue;
		}

		const content = overrideText ?? (await app.vault.cachedRead(abstract));
		if (settings.checkFrontmatter) {
			const fmError = inspectFrontmatter(content);
			if (fmError) {
				issues.push({
					path,
					kind: "frontmatter",
					detail: fmError,
				});
			}
		}

		if (settings.checkUnfinishedTodo) {
			const matches = content.match(TODO_PATTERN);
			if (matches && matches.length > 0) {
				issues.push({
					path,
					kind: "todo",
					detail: l.vaultCheckTodoDetail(matches.length),
				});
			}
		}
	}

	return issues;
}
