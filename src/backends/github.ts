import { requestUrl, RequestUrlResponse } from "obsidian";
import type { BatchDelete, BatchFileChange } from "../types/backend";
import { messages } from "../utils/i18n";
import {
	BackendError,
	extractApiErrorDetail,
	fetchSimpleBranches,
	GitContentsBackend,
} from "./base";

export interface GithubConfig {
	owner: string;
	repo: string;
	branch: string;
	token: string;
}

/**
 * GitHub REST API backend:
 *   auth   — Authorization: Bearer header
 *   create — PUT (sha only for update; 422 on stale create)
 *   delete — JSON body
 *   batch  — Git Data API (ref -> tree -> blobs -> tree -> commit -> ref)
 */
export class GitHubBackend extends GitContentsBackend {
	constructor(private readonly cfg: GithubConfig) {
		super();
	}

	protected get branch(): string {
		return this.cfg.branch;
	}

	protected get repoBase(): string {
		const owner = encodeURIComponent(this.cfg.owner);
		const repo = encodeURIComponent(this.cfg.repo);
		return `https://api.github.com/repos/${owner}/${repo}`;
	}

	private authHeaders(): Record<string, string> {
		return {
			Authorization: `Bearer ${this.cfg.token}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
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
			throw new GithubError(resp.status, messages().apiFailed("github", method, resp.status, detail));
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
			(e) => e instanceof GithubError && e.status === 422 && /"sha".*suppl|already exist/i.test(e.message)
		);
	}

	async remove(path: string, remoteHash?: string): Promise<void> {
		await this.removeContentsBody(path, remoteHash);
	}

	async batchCommit(files: BatchFileChange[], deletes: BatchDelete[], message?: string): Promise<void> {
		await this.batchCommitGitData(files, deletes, message);
	}
}

/** Verify that a token can access the given GitHub repository by fetching its branches. */
export async function testGithubToken(owner: string, repo: string, token: string): Promise<void> {
	await fetchGithubBranches(owner, repo, token);
}

/** Fetch branch list from a GitHub repository. */
export async function fetchGithubBranches(owner: string, repo: string, token: string): Promise<string[]> {
	const ownerEnc = encodeURIComponent(owner);
	const repoEnc = encodeURIComponent(repo);
	return fetchSimpleBranches(
		`https://api.github.com/repos/${ownerEnc}/${repoEnc}/branches?per_page=100`,
		{
			Authorization: `Bearer ${token}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
		},
		"github",
		(status, msg) => new GithubError(status, msg)
	);
}

export class GithubError extends BackendError {}
