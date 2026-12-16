import { arrayBufferToBase64, requestUrl, RequestUrlResponse } from "obsidian";
import type { BatchDelete, BatchFileChange } from "../types/backend";
import { encodePath, gitBlobSha1 } from "../utils/git-hash";
import { messages } from "../utils/i18n";
import {
	BackendError,
	extractApiErrorDetail,
	fetchSimpleBranches,
	GitContentsBackend,
	resolveBatchMessage,
} from "./base";

export interface GiteeConfig {
	owner: string;
	repo: string;
	branch: string;
	token: string;
}

/** Gitee's /commits endpoint can gateway-timeout on huge action arrays. Stay well below that. */
const GITEE_BATCH_ACTION_LIMIT = 100;

/**
 * Gitee v5 REST API backend:
 *   auth   — access_token in query/body
 *   create — POST (update is PUT + sha)
 *   delete — params in query
 *   batch  — chunked POST /commits with per-file fallback
 */
export class GiteeBackend extends GitContentsBackend {
	constructor(private readonly cfg: GiteeConfig) {
		super();
	}

	protected get branch(): string {
		return this.cfg.branch;
	}

	protected get repoBase(): string {
		const owner = encodeURIComponent(this.cfg.owner);
		const repo = encodeURIComponent(this.cfg.repo);
		return `https://gitee.com/api/v5/repos/${owner}/${repo}`;
	}

	private withAuth(url: string): string {
		const sep = url.includes("?") ? "&" : "?";
		return `${url}${sep}access_token=${encodeURIComponent(this.cfg.token)}`;
	}

	protected async request(
		method: string,
		url: string,
		body?: Record<string, unknown>,
		extraHeaders?: Record<string, string>
	): Promise<RequestUrlResponse> {
		const payload = body ? { access_token: this.cfg.token, ...body } : undefined;
		const resp = await requestUrl({
			url: this.withAuth(url),
			method,
			throw: false,
			headers: extraHeaders ? { ...extraHeaders } : {},
			contentType: payload ? "application/json" : undefined,
			body: payload ? JSON.stringify(payload) : undefined,
		});
		if (resp.status >= 400) {
			const detail = extractApiErrorDetail(resp);
			throw new GiteeError(resp.status, messages().apiFailed("gitee", method, resp.status, detail));
		}
		return resp;
	}

	async upload(
		path: string,
		data: ArrayBuffer,
		opts: { hash: string; mtime: number; remoteHash?: string; message?: string }
	): Promise<void> {
		await this.uploadContents(path, data, opts, "POST", (e) => this.isCreateConflict(e));
	}

	async remove(path: string, remoteHash?: string): Promise<void> {
		if (!remoteHash) throw new Error(messages().deleteNeedsSha(path));
		const url = `${this.repoBase}/contents/${encodePath(path)}`;
		const message = messages().commitDelete(path);
		await this.request(
			"DELETE",
			`${url}?sha=${encodeURIComponent(remoteHash)}` +
				`&message=${encodeURIComponent(message)}` +
				`&branch=${encodeURIComponent(this.cfg.branch)}`
		);
	}

	async batchCommit(files: BatchFileChange[], deletes: BatchDelete[], message?: string): Promise<void> {
		if (files.length === 0 && deletes.length === 0) return;
		const commitMessage = resolveBatchMessage(files.length, deletes.length, message);
		const changes: (BatchFileChange | BatchDelete)[] = [...files, ...deletes];
		for (let i = 0; i < changes.length; i += GITEE_BATCH_ACTION_LIMIT) {
			const chunk = changes.slice(i, i + GITEE_BATCH_ACTION_LIMIT);
			const chunkFiles = chunk.filter((c): c is BatchFileChange => "data" in c);
			const chunkDeletes = chunk.filter((c): c is BatchDelete => !("data" in c));
			await this.batchCommitChunk(chunkFiles, chunkDeletes, commitMessage);
		}
	}

	private async batchCommitChunk(
		files: BatchFileChange[],
		deletes: BatchDelete[],
		commitMessage: string
	): Promise<void> {
		const actions: Record<string, unknown>[] = [];
		for (const f of files) {
			actions.push({
				action: f.remoteHash ? "update" : "create",
				path: f.path,
				content: arrayBufferToBase64(f.data),
				encoding: "base64",
			});
		}
		for (const d of deletes) {
			actions.push({ action: "delete", path: d.path });
		}
		if (actions.length === 0) return;
		try {
			await this.request("POST", `${this.repoBase}/commits`, {
				branch: this.cfg.branch,
				message: commitMessage,
				actions,
			});
		} catch (e) {
			if (this.isCreateConflict(e) || this.isGatewayError(e) || this.isGiteeBatchCreateFailure(e)) {
				await this.batchCommitFallback(files, deletes, commitMessage);
				return;
			}
			throw e;
		}
	}

	private async batchCommitFallback(
		files: BatchFileChange[],
		deletes: BatchDelete[],
		message: string
	): Promise<void> {
		for (const f of files) {
			await this.upload(f.path, f.data, {
				hash: await gitBlobSha1(f.data),
				mtime: 0,
				remoteHash: f.remoteHash,
				message,
			});
		}
		for (const d of deletes) {
			await this.remove(d.path, d.remoteHash);
		}
	}

	private isCreateConflict(e: unknown): boolean {
		if (!(e instanceof GiteeError)) return false;
		if (/exist|已存在|duplicate|conflict|冲突/i.test(e.message)) return true;
		return e.status === 409;
	}

	private isGatewayError(e: unknown): boolean {
		return e instanceof GiteeError && (e.status === 502 || e.status === 503 || e.status === 504);
	}

	private isGiteeBatchCreateFailure(e: unknown): boolean {
		return e instanceof GiteeError && e.status === 400 && /文件新建失败|新建失败/.test(e.message);
	}
}

/** Verify that a token can access the given Gitee repository by fetching its branches. */
export async function testGiteeToken(owner: string, repo: string, token: string): Promise<void> {
	await fetchGiteeBranches(owner, repo, token);
}

/** Fetch branch list from a Gitee repository. */
export async function fetchGiteeBranches(owner: string, repo: string, token: string): Promise<string[]> {
	const ownerEnc = encodeURIComponent(owner);
	const repoEnc = encodeURIComponent(repo);
	const url = `https://gitee.com/api/v5/repos/${ownerEnc}/${repoEnc}/branches?access_token=${encodeURIComponent(token)}`;
	return fetchSimpleBranches(url, {}, "gitee", (status, msg) => new GiteeError(status, msg));
}

export class GiteeError extends BackendError {}
