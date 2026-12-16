import type { PartialFileSelection } from "../types/partial-commit";

export type PartialInvalidateReason = "stale" | "committed" | "discarded" | "sync" | "reset";

export type PartialStageEvent =
	| { type: "hunk-change"; path: string; mode: "full" | "partial" | "none" }
	| { type: "file-selection-change"; path: string; checked: boolean }
	| { type: "invalidated"; path?: string; reason: PartialInvalidateReason };

type PartialStageListener = (event: PartialStageEvent) => void;

/**
 * 内存态 Hunk 级局部提交暂存存储。
 * 仅保留真部分勾选（0 < includedChunks < totalChunks）的文件快照；
 * 全选或全不选状态自动归并回 GitPanelView 的整文件勾选集合。
 */
export class PartialStageStore {
	private readonly map = new Map<string, PartialFileSelection>();
	private readonly listeners = new Set<PartialStageListener>();

	get(path: string): PartialFileSelection | undefined {
		return this.map.get(path);
	}

	isPartial(path: string): boolean {
		const entry = this.map.get(path);
		return !!entry && entry.includedChunks.size > 0 && entry.includedChunks.size < entry.totalChunks;
	}

	getCounts(path: string): { included: number; total: number } | null {
		const entry = this.map.get(path);
		if (!entry) return null;
		return { included: entry.includedChunks.size, total: entry.totalChunks };
	}

	/**
	 * 更新指定路径的 Hunk 选块状态并通知订阅者。
	 */
	setHunkSelection(selection: PartialFileSelection): "full" | "partial" | "none" {
		const { path, totalChunks, includedChunks } = selection;
		if (totalChunks <= 0 || includedChunks.size === 0) {
			this.map.delete(path);
			this.emit({ type: "hunk-change", path, mode: "none" });
			return "none";
		}
		if (includedChunks.size >= totalChunks) {
			this.map.delete(path);
			this.emit({ type: "hunk-change", path, mode: "full" });
			return "full";
		}
		this.map.set(path, {
			...selection,
			includedChunks: new Set(includedChunks),
		});
		this.emit({ type: "hunk-change", path, mode: "partial" });
		return "partial";
	}

	/**
	 * 由 GitPanelView 整文件切换勾选态时调用，清除局部选块并同步已打开的 DiffView。
	 */
	notifyFileSelectionChange(path: string, checked: boolean): void {
		this.map.delete(path);
		this.emit({ type: "file-selection-change", path, checked });
	}

	/**
	 * 失效并删除指定路径的部分选块记录。
	 */
	invalidate(path: string, reason: PartialInvalidateReason): boolean {
		const removed = this.map.delete(path);
		if (removed) {
			this.emit({ type: "invalidated", path, reason });
		}
		return removed;
	}

	/**
	 * 当本地 mtime 或远端哈希发生变化时失效该路径的部分选块记录。
	 */
	invalidateIfStale(path: string, currentMtime?: number, currentRemoteHash?: string): boolean {
		const entry = this.map.get(path);
		if (!entry) return false;
		const mtimeMismatch = currentMtime !== undefined && entry.localMtime !== currentMtime;
		const remoteMismatch =
			currentRemoteHash !== undefined && entry.remoteHash !== currentRemoteHash;
		if (!mtimeMismatch && !remoteMismatch) return false;
		return this.invalidate(path, "stale");
	}

	/**
	 * 清空所有内存中的局部选块记录。
	 */
	clear(reason: PartialInvalidateReason): void {
		if (this.map.size === 0) return;
		this.map.clear();
		this.emit({ type: "invalidated", reason });
	}

	subscribe(listener: PartialStageListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	dispose(): void {
		this.map.clear();
		this.listeners.clear();
	}

	private emit(event: PartialStageEvent): void {
		for (const listener of Array.from(this.listeners)) {
			listener(event);
		}
	}
}
