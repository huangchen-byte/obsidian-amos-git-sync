import type { SyncSettings } from "../types/settings";
import type { SyncPlan } from "../types/sync";
import { formatDateTime, messages } from "../utils/i18n";

/** Returns a concise human-readable label for the configured remote destination. */
export function formatSyncTarget(s: SyncSettings): string {
	switch (s.backend) {
		case "github":
			return `github ${s.githubOwner}/${s.githubRepo}@${s.githubBranch}`;
		case "gitlab":
			return `gitlab ${s.gitlabOwner}/${s.gitlabRepo}@${s.gitlabBranch}`;
		case "gitea":
			return `gitea ${s.giteaOwner}/${s.giteaRepo}@${s.giteaBranch}`;
		default:
			return `gitee ${s.giteeOwner}/${s.giteeRepo}@${s.giteeBranch}`;
	}
}

/** Formats a SyncPlan into a Markdown diagnostic report block. */
export function formatSyncPlan(plan: SyncPlan, settings: SyncSettings, title: string): string {
	const l = messages();
	const target = formatSyncTarget(settings);
	const lines: string[] = [];
	lines.push(`\n## ${title} ${formatDateTime()}`);
	lines.push(
		l.planBackend(target) +
			"\n" +
			l.planCounts(
				plan.localCount,
				plan.remoteCount,
				plan.baseCount,
				plan.unchanged,
				plan.conflicts
			)
	);
	const total =
		plan.pulls.length + plan.pushes.length + plan.localDeletes.length + plan.remoteDeletes.length;
	if (total === 0) {
		lines.push(l.planNoActions);
	} else {
		lines.push(
			l.planActions(
				plan.pulls.length,
				plan.pushes.length,
				plan.localDeletes.length,
				plan.remoteDeletes.length
			)
		);
		for (const a of plan.pulls)
			lines.push(`- ⬇️ ${l.actionDownload} \`${a.path}\` — ${a.reason}`);
		for (const a of plan.localDeletes)
			lines.push(`- 🗑️ ${l.actionDeleteLocal} \`${a.path}\` — ${a.reason}`);
		for (const a of plan.pushes)
			lines.push(`- ⬆️ ${l.actionUpload} \`${a.path}\` — ${a.reason}`);
		for (const a of plan.remoteDeletes)
			lines.push(`- ❌ ${l.actionDeleteRemote} \`${a.path}\` — ${a.reason}`);
	}
	return lines.join("\n") + "\n";
}
