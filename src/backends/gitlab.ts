import { arrayBufferToBase64, base64ToArrayBuffer, requestUrl, RequestUrlResponse } from "obsidian";
import type { BatchDelete, BatchFileChange, RemoteEntry, StorageBackend } from "../types/backend";
import { DEFAULT_GITLAB_URL } from "../types/settings";
import { gitBlobSha1 } from "../utils/git-hash";
import { messages } from "../utils/i18n";
import {
	BackendError,
	extractApiErrorDetail,
	fetchSimpleBranches,
	GIT_BLOB_SHA1_LF_ID,
	NO_CACHE_HEADERS,
	resolveBatchMessage,
	resolveUploadMessage,
} from "./base";

export { DEFAULT_GITLAB_URL };

export interface GitLabConfig {
	owner: string;
	repo: string;
	branch: string;
	token: string;
	/** Base URL of the GitLab instance. Defaults to https://gitlab.com. */
	gitlabUrl: string;
}

/**
 * GitLab REST v4 API backend:
 *   base     — ${gitlabUrl}/api/v4
 *   project  — encodeURIComponent(`${owner}/${repo}`)
 *   auth     — PRIVATE-TOKEN header
 *   batch    — POST /projects/:id/repository/commits
 */
export class GitLabBackend implements StorageBackend {
	readonly id = GIT_BLOB_SHA1_LF_ID;

	constructor(private readonly cfg: GitLabConfig) {}

	private get baseUrl(): string {
		const url = (this.cfg.gitlabUrl || DEFAULT_GITLAB_URL).replace(/\/+$/, "");
		return `${url}/api/v4`;
	}

	private get projectBase(): string {
		const projectId = encodeURIComponent(`${this.cfg.owner}/${this.cfg.repo}`);
		return `${this.baseUrl}/projects/${projectId}`;
	}

	private authHeaders(): Record<string, string> {
		return { "PRIVATE-TOKEN": this.cfg.token };
	}

	private async request(
		method: string,
		url: string,
		body?: Record<string, unknown>,
		extraHeaders?: Record<string, string>
	): Promise<RequestUrlResponse> {
		const resp = await requestUrl({
			url,
			method,
			throw: false,
			headers: extraHeaders ? { ...this.authHeaders(), ...extraHeaders } : this.authHeaders(),
			contentType: body ? "application/json" : undefined,
			body: body ? JSON.stringify(body) : undefined,
		});
		if (resp.status >= 400) {
			const l = messages();
			const detail = extractApiErrorDetail(resp);
			let message = l.apiFailed("gitlab", method, resp.status, detail);
			if (resp.status === 403) {
				const isWrite = method !== "GET" && method !== "HEAD";
				if (/not allowed to push/i.test(detail)) {
					message += " " + l.gitlabProtectedBranchHint;
				} else if (isWrite) {
					message += " " + l.gitlabWriteForbiddenHint;
				} else {
					message += " " + l.gitlabForbiddenHint;
				}
			}
			throw new GitLabError(resp.status, message);
		}
		return resp;
	}

	async manifest(): Promise<RemoteEntry[]> {
		const entries: RemoteEntry[] = [];
		let page = 1;
		while (true) {
			let resp: RequestUrlResponse;
			try {
				resp = await this.request(
					"GET",
					`${this.projectBase}/repository/tree?ref=${encodeURIComponent(this.cfg.branch)}&recursive=true&per_page=100&page=${page}`,
					undefined,
					NO_CACHE_HEADERS
				);
			} catch (e) {
				if (e instanceof GitLabError && (e.status === 404 || (e.status === 403 && page === 1))) {
					if (e.status === 403) {
						console.warn(
							"[amos-git-sync] GitLab repository/tree returned 403; treating the repository as empty. " +
								"If the repository actually contains files, the access token is missing the read_repository (or api) scope."
						);
					}
					return entries;
				}
				throw e;
			}
			const items = resp.json as { type: string; path: string; id: string }[];
			for (const item of items) {
				if (item.type === "blob") {
					entries.push({ path: item.path, hash: item.id, mtime: 0, size: 0 });
				}
			}
			const next = resp.headers?.["X-Next-Page"];
			if (!next) break;
			const parsed = Number(next);
			if (!Number.isFinite(parsed) || parsed <= page) break;
			page = parsed;
		}
		return entries;
	}

	async download(path: string): Promise<{ data: ArrayBuffer; hash: string; mtime: number }> {
		const fp = encodeURIComponent(path);
		const resp = await this.request(
			"GET",
			`${this.projectBase}/repository/files/${fp}?ref=${encodeURIComponent(this.cfg.branch)}`
		);
		const file = resp.json as { content?: string; blob_id?: string; id?: string };
		const base64 = (file.content ?? "").replace(/\s/g, "");
		return {
			data: base64ToArrayBuffer(base64),
			hash: file.blob_id ?? file.id ?? "",
			mtime: 0,
		};
	}

	async upload(
		path: string,
		data: ArrayBuffer,
		opts: { hash: string; mtime: number; remoteHash?: string; message?: string }
	): Promise<void> {
		const fp = encodeURIComponent(path);
		const url = `${this.projectBase}/repository/files/${fp}?branch=${encodeURIComponent(this.cfg.branch)}`;
		const body: Record<string, unknown> = {
			branch: this.cfg.branch,
			content: arrayBufferToBase64(data),
			encoding: "base64",
			commit_message: resolveUploadMessage(path, opts),
		};
		if (opts.remoteHash) {
			await this.request("PUT", url, body);
			return;
		}
		let exists = false;
		try {
			await this.request(
				"GET",
				`${this.projectBase}/repository/files/${fp}?ref=${encodeURIComponent(this.cfg.branch)}`
			);
			exists = true;
		} catch (e) {
			if (e instanceof GitLabError && e.status === 404) {
				exists = false;
			} else {
				throw e;
			}
		}
		await this.request(exists ? "PUT" : "POST", url, body);
	}

	async remove(path: string, _remoteHash?: string): Promise<void> {
		const fp = encodeURIComponent(path);
		const url = `${this.projectBase}/repository/files/${fp}?branch=${encodeURIComponent(this.cfg.branch)}`;
		await this.request("DELETE", url, {
			branch: this.cfg.branch,
			commit_message: messages().commitDelete(path),
		});
	}

	async batchCommit(files: BatchFileChange[], deletes: BatchDelete[], message?: string): Promise<void> {
		if (files.length === 0 && deletes.length === 0) return;
		const actions: Record<string, unknown>[] = [];
		for (const f of files) {
			actions.push({
				action: f.remoteHash ? "update" : "create",
				file_path: f.path,
				content: arrayBufferToBase64(f.data),
				encoding: "base64",
			});
		}
		for (const d of deletes) {
			actions.push({ action: "delete", file_path: d.path });
		}
		await this.request("POST", `${this.projectBase}/repository/commits`, {
			branch: this.cfg.branch,
			commit_message: resolveBatchMessage(files.length, deletes.length, message),
			actions,
		});
	}

	hashData(data: ArrayBuffer): Promise<string> {
		return gitBlobSha1(data);
	}

	/** Last commit time touching the path — only queried on real conflicts. */
	async statMtime(path: string): Promise<number> {
		const fp = encodeURIComponent(path);
		const resp = await this.request(
			"GET",
			`${this.projectBase}/repository/commits?path=${fp}&ref=${encodeURIComponent(this.cfg.branch)}&per_page=1`
		);
		const commits = resp.json as { committed_date?: string }[];
		const date = commits[0]?.committed_date;
		return date ? Date.parse(date) : 0;
	}
}

/** Verify that a token can actually sync: reach the project, read the repository, and push to the branch. */
export async function testGitLabToken(
	owner: string,
	repo: string,
	token: string,
	gitlabUrl = DEFAULT_GITLAB_URL,
	branch?: string
): Promise<void> {
	const url = (gitlabUrl || DEFAULT_GITLAB_URL).replace(/\/+$/, "");
	const projectId = encodeURIComponent(`${owner}/${repo}`);
	const l = messages();
	const headers = { "PRIVATE-TOKEN": token };

	const project = await requestUrl({
		url: `${url}/api/v4/projects/${projectId}`,
		method: "GET",
		throw: false,
		headers,
	});
	if (project.status >= 400) {
		throw new GitLabError(
			project.status,
			l.apiFailed("gitlab", "GET", project.status, extractApiErrorDetail(project))
		);
	}

	const tree = await requestUrl({
		url: `${url}/api/v4/projects/${projectId}/repository/tree?per_page=1`,
		method: "GET",
		throw: false,
		headers,
	});
	if (tree.status === 403) {
		throw new GitLabError(403, l.gitlabTestScopeError);
	}

	if (!branch) return;
	const branchResp = await requestUrl({
		url: `${url}/api/v4/projects/${projectId}/repository/branches/${encodeURIComponent(branch)}`,
		method: "GET",
		throw: false,
		headers,
	});
	if (branchResp.status !== 200) return;
	if (!(branchResp.json as { protected?: boolean }).protected) return;

	const projectJson = project.json as {
		permissions?: {
			project_access?: { access_level?: number } | null;
			group_access?: { access_level?: number } | null;
		};
	};
	const tokenLevel =
		projectJson.permissions?.project_access?.access_level ??
		projectJson.permissions?.group_access?.access_level ??
		0;
	const protection = await requestUrl({
		url: `${url}/api/v4/projects/${projectId}/protected_branches/${encodeURIComponent(branch)}`,
		method: "GET",
		throw: false,
		headers,
	});
	if (protection.status === 200) {
		const levels = (protection.json as { push_access_levels?: { access_level?: number }[] })
			.push_access_levels;
		if (levels && levels.length > 0) {
			const canPush = levels.some((a) => {
				const lvl = a.access_level ?? 0;
				return lvl > 0 && tokenLevel >= lvl;
			});
			if (!canPush) throw new GitLabError(403, l.gitlabProtectedBranchHint);
			return;
		}
	}
	if (tokenLevel > 0 && tokenLevel < 40) {
		throw new GitLabError(403, l.gitlabProtectedBranchHint);
	}
}

/** Fetch branch list from a GitLab project. */
export async function fetchGitLabBranches(
	owner: string,
	repo: string,
	token: string,
	gitlabUrl = DEFAULT_GITLAB_URL
): Promise<string[]> {
	const url = (gitlabUrl || DEFAULT_GITLAB_URL).replace(/\/+$/, "");
	const projectId = encodeURIComponent(`${owner}/${repo}`);
	return fetchSimpleBranches(
		`${url}/api/v4/projects/${projectId}/repository/branches?per_page=100`,
		{ "PRIVATE-TOKEN": token },
		"gitlab",
		(status, msg) => new GitLabError(status, msg)
	);
}

export class GitLabError extends BackendError {}
