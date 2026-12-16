import { arrayBufferToBase64, base64ToArrayBuffer, requestUrl, RequestUrlResponse } from "obsidian";
import type { BatchDelete, BatchFileChange, RemoteEntry, StorageBackend } from "../types/backend";
import { encodePath, gitBlobSha1 } from "../utils/git-hash";
import { messages } from "../utils/i18n";

export const GIT_BLOB_SHA1_LF_ID = "git-blob-sha1-lf";
export const NO_CACHE_HEADERS: Record<string, string> = {
	"Cache-Control": "no-cache",
	Pragma: "no-cache",
};

/** Base HTTP error thrown by all remote Git backends. */
export class BackendError extends Error {
	constructor(
		public readonly status: number,
		message: string
	) {
		super(message);
	}
}

/** Extracts a concise error detail string from a failed Obsidian `requestUrl` response. */
export function extractApiErrorDetail(resp: RequestUrlResponse): string {
	try {
		return (resp.json as { message?: string }).message ?? "";
	} catch {
		return resp.text.slice(0, 200);
	}
}

export function resolveUploadMessage(
	path: string,
	opts: { remoteHash?: string; message?: string }
): string {
	if (opts.message && opts.message.trim()) return opts.message.trim();
	return opts.remoteHash ? messages().commitUpdate(path) : messages().commitAdd(path);
}

export function resolveBatchMessage(
	fileCount: number,
	deleteCount: number,
	message?: string
): string {
	if (message && message.trim()) return message.trim();
	return messages().commitBatch(fileCount, deleteCount);
}

/** Shared helper for simple GET branch list endpoints returning `{ name: string }[]`. */
export async function fetchSimpleBranches(
	url: string,
	headers: Record<string, string>,
	provider: string,
	createError: (status: number, message: string) => BackendError
): Promise<string[]> {
	const resp = await requestUrl({ url, method: "GET", throw: false, headers });
	if (resp.status >= 400) {
		const detail = extractApiErrorDetail(resp);
		throw createError(resp.status, messages().apiFailed(provider, "GET", resp.status, detail));
	}
	const branches = resp.json as { name: string }[];
	return branches.map((b) => b.name);
}

/**
 * Shared base class for GitHub-compatible REST API backends (GitHub, Gitea, Gitee).
 * Provides common `manifest()`, `download()`, `fileSha()`, `statMtime()`, `hashData()`,
 * create-conflict retry on `upload()`, and the 6-step Git Data API `batchCommitGitData()`.
 */
export abstract class GitContentsBackend implements StorageBackend {
	/** Bumped from "git-blob-sha1" to invalidate stale caches after adding LF normalization. */
	readonly id = GIT_BLOB_SHA1_LF_ID;

	protected abstract get branch(): string;
	protected abstract get repoBase(): string;
	protected abstract request(
		method: string,
		url: string,
		body?: Record<string, unknown>,
		extraHeaders?: Record<string, string>
	): Promise<RequestUrlResponse>;

	abstract upload(
		path: string,
		data: ArrayBuffer,
		opts: { hash: string; mtime: number; remoteHash?: string; message?: string }
	): Promise<void>;
	abstract remove(path: string, remoteHash?: string): Promise<void>;
	abstract batchCommit(
		files: BatchFileChange[],
		deletes: BatchDelete[],
		message?: string
	): Promise<void>;

	async manifest(): Promise<RemoteEntry[]> {
		let resp: RequestUrlResponse;
		try {
			resp = await this.request(
				"GET",
				`${this.repoBase}/git/trees/${encodeURIComponent(this.branch)}?recursive=1`,
				undefined,
				NO_CACHE_HEADERS
			);
		} catch (e) {
			// A brand-new repo has no branch yet — treat as empty, first push initializes it.
			if (e instanceof BackendError && (e.status === 404 || e.status === 409)) return [];
			throw e;
		}
		const body = resp.json as {
			truncated?: boolean;
			tree: { path: string; type: string; sha: string; size?: number }[];
		};
		if (body.truncated) {
			// An incomplete manifest would be read as mass remote deletions — refuse to sync.
			throw new Error(messages().remoteTreeTruncated);
		}
		return body.tree
			.filter((t) => t.type === "blob")
			.map((t) => ({ path: t.path, hash: t.sha, mtime: 0, size: t.size ?? 0 }));
	}

	async download(path: string): Promise<{ data: ArrayBuffer; hash: string; mtime: number }> {
		const resp = await this.request(
			"GET",
			`${this.repoBase}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`
		);
		const file = resp.json as { content?: string; sha: string };
		let base64 = (file.content ?? "").replace(/\s/g, "");
		if (!base64 && file.sha) {
			// Contents API omits bodies for large files; fall back to the blobs endpoint.
			const blob = await this.request("GET", `${this.repoBase}/git/blobs/${file.sha}`);
			base64 = ((blob.json as { content?: string }).content ?? "").replace(/\s/g, "");
		}
		return { data: base64ToArrayBuffer(base64), hash: file.sha, mtime: 0 };
	}

	hashData(data: ArrayBuffer): Promise<string> {
		return gitBlobSha1(data);
	}

	/** Last commit time touching the path — only queried on real conflicts. */
	async statMtime(path: string): Promise<number> {
		const resp = await this.request(
			"GET",
			`${this.repoBase}/commits?sha=${encodeURIComponent(this.branch)}` +
				`&path=${encodePath(path)}&page=1&per_page=1`
		);
		const commits = resp.json as { commit?: { committer?: { date?: string } } }[];
		const date = commits[0]?.commit?.committer?.date;
		return date ? Date.parse(date) : 0;
	}

	/** Returns the current blob SHA of a remote file, or null if it does not exist. */
	protected async fileSha(path: string): Promise<string | null> {
		try {
			const resp = await this.request(
				"GET",
				`${this.repoBase}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`
			);
			return (resp.json as { sha?: string }).sha ?? null;
		} catch (e) {
			if (e instanceof BackendError && (e.status === 404 || e.status === 409)) return null;
			throw e;
		}
	}

	/**
	 * Shared contents-API upload with idempotent stale-create recovery:
	 * if a create fails because the file already exists remotely, fetch its SHA
	 * and either skip (identical content) or retry as a PUT update.
	 */
	protected async uploadContents(
		path: string,
		data: ArrayBuffer,
		opts: { hash: string; mtime: number; remoteHash?: string; message?: string },
		createMethod: "PUT" | "POST",
		isCreateConflict: (e: unknown) => boolean
	): Promise<void> {
		const url = `${this.repoBase}/contents/${encodePath(path)}`;
		const body: Record<string, unknown> = {
			content: arrayBufferToBase64(data),
			message: resolveUploadMessage(path, opts),
			branch: this.branch,
		};
		if (opts.remoteHash) body.sha = opts.remoteHash;
		const method = opts.remoteHash ? "PUT" : createMethod;
		try {
			await this.request(method, url, body);
		} catch (e) {
			if (!opts.remoteHash && isCreateConflict(e)) {
				const existingSha = await this.fileSha(path);
				if (existingSha === opts.hash) return;
				if (existingSha) {
					await this.request("PUT", url, { ...body, sha: existingSha });
					return;
				}
			}
			throw e;
		}
	}

	/**
	 * Standard DELETE /contents/:path with JSON body (used by GitHub and Gitea).
	 */
	protected async removeContentsBody(path: string, remoteHash?: string): Promise<void> {
		if (!remoteHash) throw new Error(messages().deleteNeedsSha(path));
		const url = `${this.repoBase}/contents/${encodePath(path)}`;
		await this.request("DELETE", url, {
			message: messages().commitDelete(path),
			sha: remoteHash,
			branch: this.branch,
		});
	}

	/**
	 * Shared Git Data API batch commit (used by GitHub and Gitea):
	 * get ref -> get tree -> create blobs -> create tree -> create commit -> update/create ref.
	 */
	protected async batchCommitGitData(
		files: BatchFileChange[],
		deletes: BatchDelete[],
		message?: string
	): Promise<void> {
		if (files.length === 0 && deletes.length === 0) return;

		let parentSha: string | undefined;
		let baseTreeSha: string | undefined;
		try {
			const refResp = await this.request(
				"GET",
				`${this.repoBase}/git/refs/heads/${encodeURIComponent(this.branch)}`
			);
			parentSha = (refResp.json as { object: { sha: string } }).object.sha;
			const commitResp = await this.request("GET", `${this.repoBase}/git/commits/${parentSha}`);
			baseTreeSha = (commitResp.json as { tree: { sha: string } }).tree.sha;
		} catch (e) {
			if (!(e instanceof BackendError) || (e.status !== 404 && e.status !== 409)) throw e;
		}

		const treeEntries: Record<string, unknown>[] = [];
		for (const f of files) {
			const blobResp = await this.request("POST", `${this.repoBase}/git/blobs`, {
				content: arrayBufferToBase64(f.data),
				encoding: "base64",
			});
			treeEntries.push({
				path: f.path,
				mode: "100644",
				type: "blob",
				sha: (blobResp.json as { sha: string }).sha,
			});
		}
		for (const d of deletes) {
			treeEntries.push({
				path: d.path,
				mode: "100644",
				type: "blob",
				sha: null,
			});
		}

		const treeBody: Record<string, unknown> = { tree: treeEntries };
		if (baseTreeSha) treeBody.base_tree = baseTreeSha;
		const treeResp = await this.request("POST", `${this.repoBase}/git/trees`, treeBody);
		const newTreeSha = (treeResp.json as { sha: string }).sha;

		const commitBody: Record<string, unknown> = {
			message: resolveBatchMessage(files.length, deletes.length, message),
			tree: newTreeSha,
		};
		if (parentSha) commitBody.parents = [parentSha];
		const newCommitResp = await this.request("POST", `${this.repoBase}/git/commits`, commitBody);
		const newCommitSha = (newCommitResp.json as { sha: string }).sha;

		if (parentSha) {
			await this.request(
				"PATCH",
				`${this.repoBase}/git/refs/heads/${encodeURIComponent(this.branch)}`,
				{ sha: newCommitSha, force: false }
			);
		} else {
			await this.request("POST", `${this.repoBase}/git/refs`, {
				ref: `refs/heads/${this.branch}`,
				sha: newCommitSha,
			});
		}
	}
}
