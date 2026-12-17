import { fetchGiteeBranches, testGiteeToken } from "../backends/gitee";
import { fetchGithubBranches, testGithubToken } from "../backends/github";
import { fetchGitLabBranches, testGitLabToken } from "../backends/gitlab";
import { fetchGiteaBranches, testGiteaToken } from "../backends/gitea";
import type { BackendType } from "../types/settings";
import type { Messages } from "../utils/i18n";

export type Host = BackendType;

export interface HostCfg {
	ownerKey: "giteeOwner" | "githubOwner" | "gitlabOwner" | "giteaOwner";
	repoKey: "giteeRepo" | "githubRepo" | "gitlabRepo" | "giteaRepo";
	branchKey: "giteeBranch" | "githubBranch" | "gitlabBranch" | "giteaBranch";
	tokenKey: "giteeToken" | "githubToken" | "gitlabToken" | "giteaToken";
	profileKey:
		| "giteeTokenProfile"
		| "githubTokenProfile"
		| "gitlabTokenProfile"
		| "giteaTokenProfile";
	ownerLabel: keyof Messages;
	defaultBranch: string;
	missingSettings: keyof Messages;
	testToken: (
		owner: string,
		repo: string,
		token: string,
		baseUrl?: string,
		branch?: string
	) => Promise<void>;
	fetchBranches: (owner: string, repo: string, token: string, baseUrl?: string) => Promise<string[]>;
}

export function getDefaultGitignoreRules(configDir: string): string[] {
	return [
		".git",
		"_amos-git-sync-log.md",
		".trash",
		`${configDir}/workspace.json`,
		`${configDir}/workspace-mobile.json`,
		`${configDir}/plugins/amos-git-sync/data.json`,
	];
}

export function hostCfg(host: Host): HostCfg {
	switch (host) {
		case "gitee":
			return {
				ownerKey: "giteeOwner",
				repoKey: "giteeRepo",
				branchKey: "giteeBranch",
				tokenKey: "giteeToken",
				profileKey: "giteeTokenProfile",
				ownerLabel: "settingsGiteeOwner",
				defaultBranch: "master",
				missingSettings: "missingGiteeSettings",
				testToken: testGiteeToken,
				fetchBranches: fetchGiteeBranches,
			};
		case "github":
			return {
				ownerKey: "githubOwner",
				repoKey: "githubRepo",
				branchKey: "githubBranch",
				tokenKey: "githubToken",
				profileKey: "githubTokenProfile",
				ownerLabel: "settingsGithubOwner",
				defaultBranch: "main",
				missingSettings: "missingGithubSettings",
				testToken: testGithubToken,
				fetchBranches: fetchGithubBranches,
			};
		case "gitlab":
			return {
				ownerKey: "gitlabOwner",
				repoKey: "gitlabRepo",
				branchKey: "gitlabBranch",
				tokenKey: "gitlabToken",
				profileKey: "gitlabTokenProfile",
				ownerLabel: "settingsGitlabOwner",
				defaultBranch: "main",
				missingSettings: "missingGitlabSettings",
				testToken: testGitLabToken,
				fetchBranches: fetchGitLabBranches,
			};
		case "gitea":
			return {
				ownerKey: "giteaOwner",
				repoKey: "giteaRepo",
				branchKey: "giteaBranch",
				tokenKey: "giteaToken",
				profileKey: "giteaTokenProfile",
				ownerLabel: "settingsGiteaOwner",
				defaultBranch: "main",
				missingSettings: "missingGiteaSettings",
				testToken: testGiteaToken,
				fetchBranches: fetchGiteaBranches,
			};
	}
}

interface BranchCache {
	branches: string[];
	timestamp: number;
}

const branchCache = new Map<string, BranchCache>();
const CACHE_TTL = 5 * 60 * 1000;

function getCacheKey(host: string, baseUrl: string, owner: string, repo: string): string {
	return `${host}:${baseUrl}:${owner}/${repo}`;
}

export function getCachedBranches(
	host: string,
	baseUrl: string,
	owner: string,
	repo: string
): string[] | null {
	const key = getCacheKey(host, baseUrl, owner, repo);
	const cached = branchCache.get(key);
	if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
		return cached.branches;
	}
	return null;
}

export function setCachedBranches(
	host: string,
	baseUrl: string,
	owner: string,
	repo: string,
	branches: string[]
): void {
	const key = getCacheKey(host, baseUrl, owner, repo);
	branchCache.set(key, { branches, timestamp: Date.now() });
}

export function clearBranchCache(
	host: string,
	baseUrl: string,
	owner: string,
	repo: string
): void {
	const key = getCacheKey(host, baseUrl, owner, repo);
	branchCache.delete(key);
}
