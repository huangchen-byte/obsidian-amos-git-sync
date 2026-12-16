import type { RemoteEntry } from "../types/backend";
import type { SyncSettings } from "../types/settings";

export const DEFAULT_MANIFEST_CACHE_TTL_MS = 5_000;
export const DEFAULT_RECENT_COMMIT_TTL_MS = 60_000;

/**
 * 唯一标识当前同步目标仓库与分支，用于隔离三方基线、远端快照缓存与陈旧快照保护回执。
 * 故意排除 token，避免切换同一仓库的认证凭证时重置隔离键。
 */
export function remoteKeyOf(s: SyncSettings): string {
	const map = s as unknown as Record<string, string>;
	const owner = map[`${s.backend}Owner`] ?? "";
	const repo = map[`${s.backend}Repo`] ?? "";
	const branch = map[`${s.backend}Branch`] ?? "";
	return `${s.backend}:${owner}/${repo}@${branch}`;
}

export interface AppliedRemoteChange {
	path: string;
	/** 提交前该路径在远端树中的哈希；新建文件时为 undefined。 */
	prevRemoteHash: string | undefined;
	/** 本次成功提交到远端的目标哈希；远端删除时为 undefined。 */
	committedHash: string | undefined;
	/** 本次提交的字节长度；删除时为 0。 */
	size: number;
}

interface ManifestCacheEntry {
	entries: RemoteEntry[];
	ts: number;
}

interface RecentCommitGuard {
	staleRemoteHashes: Set<string | undefined>;
	committedHash: string | undefined;
	size: number;
	ts: number;
}

/**
 * 插件级共享的远端快照缓存与陈旧快照倒退保护器。
 * 1. 提交成功后合成最新远端快照写入短期缓存，使紧随其后的面板刷新零网络延迟归零；
 * 2. 在保护窗口内若远端 API 因缓存或最终一致性延迟返回提交前旧哈希，自动用已提交结果修正，
 *    同时放行第三方设备提交的全新哈希。
 */
export class RemoteSnapshotGuard {
	private readonly manifestTtlMs: number;
	private readonly recentCommitTtlMs: number;
	private readonly now: () => number;

	private manifestCaches = new Map<string, ManifestCacheEntry>();
	private recentCommits = new Map<string, Map<string, RecentCommitGuard>>();

	constructor(opts?: { manifestTtlMs?: number; recentCommitTtlMs?: number; now?: () => number }) {
		this.manifestTtlMs = opts?.manifestTtlMs ?? DEFAULT_MANIFEST_CACHE_TTL_MS;
		this.recentCommitTtlMs = opts?.recentCommitTtlMs ?? DEFAULT_RECENT_COMMIT_TTL_MS;
		this.now = opts?.now ?? Date.now;
	}

	/** 读取未过期的远端快照副本；过期则清除并返回 null。 */
	getCachedManifest(remoteKey: string): RemoteEntry[] | null {
		const cached = this.manifestCaches.get(remoteKey);
		if (!cached) return null;
		if (this.now() - cached.ts >= this.manifestTtlMs) {
			this.manifestCaches.delete(remoteKey);
			return null;
		}
		return cached.entries.map((e) => ({ ...e }));
	}

	/** 写入最新远端快照缓存。 */
	setCachedManifest(remoteKey: string, entries: RemoteEntry[]): void {
		this.manifestCaches.set(remoteKey, {
			entries: entries.map((e) => ({ ...e })),
			ts: this.now(),
		});
	}

	/** 仅清空快照缓存，保留未过期的近期提交回执以保护强制刷新与拉取动作。 */
	invalidateManifestCache(remoteKey?: string): void {
		if (remoteKey === undefined) {
			this.manifestCaches.clear();
		} else {
			this.manifestCaches.delete(remoteKey);
		}
	}

	/** 记录本次成功提交/删除的路径回执；支持同路径连续多次提交及回滚到旧内容。 */
	recordChanges(remoteKey: string, changes: AppliedRemoteChange[]): void {
		if (changes.length === 0) return;
		const ts = this.now();
		let pathMap = this.recentCommits.get(remoteKey);
		if (!pathMap) {
			pathMap = new Map<string, RecentCommitGuard>();
			this.recentCommits.set(remoteKey, pathMap);
		}
		for (const c of changes) {
			const existing = pathMap.get(c.path);
			let staleRemoteHashes: Set<string | undefined>;
			if (existing && ts - existing.ts <= this.recentCommitTtlMs) {
				staleRemoteHashes = new Set(existing.staleRemoteHashes);
				staleRemoteHashes.add(c.prevRemoteHash);
				staleRemoteHashes.add(existing.committedHash);
			} else {
				staleRemoteHashes = new Set([c.prevRemoteHash]);
			}
			// 若改回与早期版本一致的内容（例如 H1 -> H2 -> H1），新目标哈希绝不能被当作陈旧哈希。
			staleRemoteHashes.delete(c.committedHash);
			pathMap.set(c.path, {
				staleRemoteHashes,
				committedHash: c.committedHash,
				size: c.size,
				ts,
			});
		}
	}

	/** 基于提交前远端树与实际提交变更即时合成最新远端快照并写入缓存。 */
	synthesizeAndCache(
		remoteKey: string,
		baseManifest: RemoteEntry[],
		changes: AppliedRemoteChange[]
	): RemoteEntry[] {
		const map = new Map<string, RemoteEntry>();
		for (const e of baseManifest) {
			map.set(e.path, { ...e });
		}
		for (const c of changes) {
			if (c.committedHash !== undefined) {
				map.set(c.path, {
					path: c.path,
					hash: c.committedHash,
					mtime: 0,
					size: c.size,
				});
			} else {
				map.delete(c.path);
			}
		}
		const result = Array.from(map.values());
		this.setCachedManifest(remoteKey, result);
		return result;
	}

	/**
	 * 校验新拉回的远端树：
	 * - 远端已追上本次提交哈希 -> 清除该路径回执；
	 * - 远端仍返回提交前任一陈旧哈希 -> 修正为本次已提交结果，阻止误报拉取或误删；
	 * - 远端出现第三方全新哈希 -> 清除回执，完整放行远端新变动。
	 */
	reconcile(remoteKey: string, rawEntries: RemoteEntry[]): RemoteEntry[] {
		const pathMap = this.recentCommits.get(remoteKey);
		const nowTs = this.now();
		if (pathMap) {
			for (const [path, guard] of Array.from(pathMap.entries())) {
				if (nowTs - guard.ts > this.recentCommitTtlMs) {
					pathMap.delete(path);
				}
			}
			if (pathMap.size === 0) {
				this.recentCommits.delete(remoteKey);
			}
		}
		const activeMap = this.recentCommits.get(remoteKey);
		if (!activeMap || activeMap.size === 0) {
			return rawEntries.map((e) => ({ ...e }));
		}

		const entryMap = new Map<string, RemoteEntry>();
		for (const e of rawEntries) {
			entryMap.set(e.path, { ...e });
		}

		for (const [path, guard] of Array.from(activeMap.entries())) {
			const remHash = entryMap.get(path)?.hash;
			if (remHash === guard.committedHash) {
				activeMap.delete(path);
			} else if (guard.staleRemoteHashes.has(remHash)) {
				if (guard.committedHash !== undefined) {
					entryMap.set(path, {
						path,
						hash: guard.committedHash,
						mtime: 0,
						size: guard.size,
					});
				} else {
					entryMap.delete(path);
				}
			} else {
				activeMap.delete(path);
			}
		}

		if (activeMap.size === 0) {
			this.recentCommits.delete(remoteKey);
		}
		return Array.from(entryMap.values());
	}

	/** 清空指定仓库（或全部仓库）的缓存与保护回执。 */
	clearAll(remoteKey?: string): void {
		if (remoteKey === undefined) {
			this.manifestCaches.clear();
			this.recentCommits.clear();
		} else {
			this.manifestCaches.delete(remoteKey);
			this.recentCommits.delete(remoteKey);
		}
	}
}
