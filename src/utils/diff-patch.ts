export interface DiffRow {
	oldLine: number;
	newLine: number;
	oldText: string;
	newText: string;
	state: "equal" | "delete" | "insert" | "change";
	/** 所属连续变更块索引；未变更行固定为 -1。 */
	chunkIndex: number;
}

/** 将文本按换行符拆分为行数组（不保留换行符）。 */
export function splitLines(text: string): string[] {
	if (text === "") return [];
	return text.split(/\r?\n/);
}

/** 将文本中的 CRLF 统一归一化为 LF。 */
export function normalizeTextLineEndings(text: string): string {
	return text.replace(/\r\n/g, "\n");
}

/** 将字符串按 LF 归一化并编码为 UTF-8 ArrayBuffer。 */
export function encodeNormalizedText(text: string): ArrayBuffer {
	return new TextEncoder().encode(normalizeTextLineEndings(text)).buffer;
}

/**
 * 统计 DiffRow 列表中包含的变更块数量。
 */
export function countDiffChunks(rows: readonly DiffRow[]): number {
	let maxChunk = -1;
	for (const row of rows) {
		if (row.chunkIndex > maxChunk) maxChunk = row.chunkIndex;
	}
	return maxChunk + 1;
}

/**
 * 基于远端基准文本（baseText）与 DiffRow 列表，仅应用 includedChunks 中的改动块；
 * 未勾选的改动块维持 baseText 原样（从而继续保留在本地工作区等待后续提交）。
 */
export function buildPartialCommitText(
	baseText: string,
	rows: readonly DiffRow[],
	includedChunks: ReadonlySet<number>
): string {
	if (rows.length === 0) return normalizeTextLineEndings(baseText);
	const out: string[] = [];
	for (const row of rows) {
		if (row.chunkIndex < 0) {
			out.push(row.oldText);
		} else if (includedChunks.has(row.chunkIndex)) {
			// pushChangeBlock 在不等长替换时也会把多余行标记为 "change"，
			// 故此处以 newLine > 0 作为本地侧有效行的唯一依据，避免输出空行。
			if (row.newLine > 0) out.push(row.newText);
		} else {
			if (row.oldLine > 0) out.push(row.oldText);
		}
	}
	return out.join("\n");
}

/**
 * 贪心行级 Diff：对齐相同行并合并连续变更为带索引的变更块。
 */
export function computeDiffRows(oldLines: string[], newLines: string[]): DiffRow[] {
	const rows: DiffRow[] = [];
	let i = 0;
	let j = 0;
	let oldLine = 1;
	let newLine = 1;
	let chunkIndex = -1;
	let currentChunk = -1;

	const flushChunk = () => {
		currentChunk = -1;
	};

	const pushRow = (row: DiffRow) => {
		if (row.state !== "equal") {
			if (currentChunk === -1) {
				chunkIndex++;
				currentChunk = chunkIndex;
			}
			row.chunkIndex = currentChunk;
		} else {
			flushChunk();
			row.chunkIndex = -1;
		}
		rows.push(row);
	};

	const newIndex = new Map<string, number[]>();
	for (let idx = 0; idx < newLines.length; idx++) {
		const line = newLines[idx];
		const list = newIndex.get(line);
		if (list) list.push(idx);
		else newIndex.set(line, [idx]);
	}
	const oldIndex = new Map<string, number[]>();
	for (let idx = 0; idx < oldLines.length; idx++) {
		const line = oldLines[idx];
		const list = oldIndex.get(line);
		if (list) list.push(idx);
		else oldIndex.set(line, [idx]);
	}

	while (i < oldLines.length || j < newLines.length) {
		if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
			pushRow({
				oldLine,
				newLine,
				oldText: oldLines[i],
				newText: newLines[j],
				state: "equal",
				chunkIndex: -1,
			});
			i++;
			j++;
			oldLine++;
			newLine++;
			continue;
		}

		const candidates = newIndex.get(oldLines[i]);
		let nextMatchNew = -1;
		if (candidates) {
			for (const idx of candidates) {
				if (idx >= j) {
					nextMatchNew = idx;
					break;
				}
			}
		}

		let nextMatchOld = -1;
		if (j < newLines.length) {
			const oldCandidates = oldIndex.get(newLines[j]);
			if (oldCandidates) {
				for (const idx of oldCandidates) {
					if (idx >= i) {
						nextMatchOld = idx;
						break;
					}
				}
			}
		}

		if (nextMatchNew === -1 && nextMatchOld === -1) {
			const oldChunk = oldLines.slice(i);
			const newChunk = newLines.slice(j);
			pushChangeBlock(oldChunk, newChunk, oldLine, newLine, pushRow);
			break;
		}

		if (nextMatchNew !== -1 && (nextMatchOld === -1 || nextMatchNew - j <= nextMatchOld - i)) {
			const inserted = newLines.slice(j, nextMatchNew);
			for (const line of inserted) {
				pushRow({ oldLine: 0, newLine, oldText: "", newText: line, state: "insert", chunkIndex: -1 });
				newLine++;
			}
			j = nextMatchNew;
		} else {
			const deleted = oldLines.slice(i, nextMatchOld);
			for (const line of deleted) {
				pushRow({ oldLine, newLine: 0, oldText: line, newText: "", state: "delete", chunkIndex: -1 });
				oldLine++;
			}
			i = nextMatchOld;
		}
	}

	flushChunk();
	return rows;
}

function pushChangeBlock(
	oldChunk: string[],
	newChunk: string[],
	oldStart: number,
	newStart: number,
	pushRow: (row: DiffRow) => void
): void {
	const len = Math.max(oldChunk.length, newChunk.length);
	for (let k = 0; k < len; k++) {
		const oldText = oldChunk[k] ?? "";
		const newText = newChunk[k] ?? "";
		pushRow({
			oldLine: k < oldChunk.length ? oldStart + k : 0,
			newLine: k < newChunk.length ? newStart + k : 0,
			oldText,
			newText,
			state: oldText === newText ? "equal" : "change",
			chunkIndex: -1,
		});
	}
}
