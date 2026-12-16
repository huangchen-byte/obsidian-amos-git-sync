import type { DiffRow } from "../utils/diff-patch";

export type { DiffRow };

/**
 * 单个文件在内存中保存的 Hunk 级局部提交选块快照。
 */
export interface PartialFileSelection {
	/** 文件路径 */
	path: string;
	/** 计算选块时对应的本地磁盘文件 mtime（用于检测外部编辑失效） */
	localMtime: number;
	/** 计算选块时对应的远端文本哈希 */
	remoteHash: string;
	/** 本次 Diff 识别出的变更块总数 */
	totalChunks: number;
	/** 用户勾选纳入本次提交的 chunkIndex 集合 */
	includedChunks: Set<number>;
	/** 拼装部分提交所需的远端基准文本（before） */
	baseText: string;
	/** 拼装部分提交所需的本地最新文本（after） */
	localText: string;
	/** 行级 Diff 对齐结果 */
	rows: DiffRow[];
}

/**
 * 提交前拼装好的单文件部分提交载荷。
 */
export interface PartialCommitPayload {
	/** 经 LF 归一化编码后的待上传字节 */
	data: ArrayBuffer;
	/** 经 LF 归一化后的部分提交文本 */
	text: string;
	/** 选块快照记录的本地 mtime，提交前需与磁盘核对 */
	expectedMtime: number;
	/** 选块快照记录的远端哈希，提交前需与远端清单核对 */
	expectedRemoteHash: string;
}

/**
 * SyncEngine.pushLocal 的扩展参数。
 */
export interface PushLocalOptions {
	message?: string;
	staged?: Set<string>;
	partialContents?: Map<string, PartialCommitPayload>;
}
