import { requestUrl, RequestUrlResponse } from "obsidian";
import type { BatchDelete, BatchFileChange } from "../types/backend";
import { DEFAULT_GITEA_URL } from "../types/settings";
import { messages } from "../utils/i18n";
import {
	BackendError,
	extractApiErrorDetail,
	fetchSimpleBranches,
	GitContentsBackend,
} from "./base";

export { DEFAULT_GITEA_URL };

export interface GiteaConfig {
	owner: string;
	repo: string;
	branch: string;
	token: string;
	/** Base URL of the Gitea instance. Defaults to https://gitea.com. */
	giteaUrl: string;
}

/**
 * Gitea REST API backend (mirrors GitHub's Git Data & Contents APIs):
 *   base     — ${giteaUrl}/api/v1/repos/${owner}/${repo}
 *   auth     — Authorization: token <token>
 *   conflict — 409 "already exists" on stale create
 */
export class GiteaBackend extends GitContentsBackend {
	constructor(private readonly cfg: GiteaConfig) {
		super();
	}

	protected get branch(): string {
		return this.cfg.branch;
	}

	protected get repoBase(): string {
		const url = (this.cfg.giteaUrl || DEFAULT_GITEA_URL).replace(/\/+$/, "");
		const owner = encodeURIComponent(this.cfg.owner);
		const repo = encodeURIComponent(this.cfg.repo);
		return `${url}/api/v1/repos/${owner}/${repo}`;
	}

	private authHeaders(): Record<string, string> {
		return {
			Authorization: `token ${this.cfg.token}`,
			Accept: "application/json",
		};
	}

	protected async request(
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
			const detail = extractApiErrorDetail(resp);
			throw new GiteaError(resp.status, messages().apiFailed("gitea", method, resp.status, detail));
		}
		return resp;
	}

	async upload(
		path: string,
		data: ArrayBuffer,
		opts: { hash: string; mtime: number; remoteHash?: string; message?: string }
	): Promise<void> {
		await this.uploadContents(
			path,
			data,
			opts,
			"PUT",
			(e) => e instanceof GiteaError && e.status === 409 && /already exist/i.test(e.message)
		);
	}

	async remove(path: string, remoteHash?: string): Promise<void> {
		await this.removeContentsBody(path, remoteHash);
	}

	async batchCommit(files: BatchFileChange[], deletes: BatchDelete[], message?: string): Promise<void> {
		await this.batchCommitGitData(files, deletes, message);
	}
}

/** Verify that a token can access the given Gitea repository by fetching its branches. */
export async function testGiteaToken(
	owner: string,
	repo: string,
	token: string,
	giteaUrl = DEFAULT_GITEA_URL
): Promise<void> {
	await fetchGiteaBranches(owner, repo, token, giteaUrl);
}

/** Fetch branch list from a Gitea repository. */
export async function fetchGiteaBranches(
	owner: string,
	repo: string,
	token: string,
	giteaUrl = DEFAULT_GITEA_URL
): Promise<string[]> {
	const url = (giteaUrl || DEFAULT_GITEA_URL).replace(/\/+$/, "");
	const ownerEnc = encodeURIComponent(owner);
	const repoEnc = encodeURIComponent(repo);
	return fetchSimpleBranches(
		`${url}/api/v1/repos/${ownerEnc}/${repoEnc}/branches?per_page=100`,
		{
			Authorization: `token ${token}`,
			Accept: "application/json",
		},
		"gitea",
		(status, msg) => new GiteaError(status, msg)
	);
}

export class GiteaError extends BackendError {}
