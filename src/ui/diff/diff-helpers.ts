import { normalizeTextLineEndings, splitLines, type DiffRow } from "../../utils/diff-patch";

export type DiffKind = "local-mod" | "local-add" | "local-del" | "remote-mod" | "remote-del";

export interface DiffSegment {
	type: "equal" | "diff";
	start: number;
	end: number;
}

/** True when two texts differ only in CRLF vs LF line endings. */
export function textsAreEffectivelyEqual(a: string, b: string): boolean {
	return normalizeTextLineEndings(a) === normalizeTextLineEndings(b);
}

/** Groups consecutive equal and non-equal diff rows into collapsible segments. */
export function buildRowSegments(rows: readonly DiffRow[]): DiffSegment[] {
	const segments: DiffSegment[] = [];
	let i = 0;
	while (i < rows.length) {
		const start = i;
		if (rows[i].state === "equal") {
			while (i < rows.length && rows[i].state === "equal") i++;
			segments.push({ type: "equal", start, end: i - 1 });
		} else {
			while (i < rows.length && rows[i].state !== "equal") i++;
			segments.push({ type: "diff", start, end: i - 1 });
		}
	}
	return segments;
}

/** Maps each chunk index to the first row index containing a line on the local side. */
export function computeFirstLocalRowByChunk(
	rows: readonly DiffRow[],
	localSide: "before" | "after"
): Map<number, number> {
	const first = new Map<number, number>();
	for (let i = 0; i < rows.length; i++) {
		const r = rows[i];
		if (r.chunkIndex < 0 || first.has(r.chunkIndex)) continue;
		const hasLocalLine = localSide === "before" ? r.oldLine > 0 : r.newLine > 0;
		if (hasLocalLine) first.set(r.chunkIndex, i);
	}
	return first;
}

/** Reconstructs the local file text with a single diff chunk reverted back to the remote version. */
export function buildTextWithChunkReverted(
	kind: DiffKind,
	beforeText: string,
	afterText: string,
	chunkRows: readonly DiffRow[]
): string {
	const localIsAfter = kind.startsWith("local");
	const targetLines = splitLines(localIsAfter ? afterText : beforeText);
	const sourceLines = splitLines(localIsAfter ? beforeText : afterText);

	const first = chunkRows[0];
	const last = chunkRows[chunkRows.length - 1];

	const targetStartLine = localIsAfter ? first.newLine : first.oldLine;
	const targetEndLine = localIsAfter ? last.newLine : last.oldLine;
	const sourceStartLine = localIsAfter ? first.oldLine : first.newLine;
	const sourceEndLine = localIsAfter ? last.oldLine : last.newLine;

	const targetStartIdx = targetStartLine > 0 ? targetStartLine - 1 : -1;
	const targetEndIdx = targetEndLine > 0 ? targetEndLine - 1 : -1;
	const sourceStartIdx = sourceStartLine > 0 ? sourceStartLine - 1 : -1;
	const sourceEndIdx = sourceEndLine > 0 ? sourceEndLine - 1 : -1;

	let newLines: string[];
	if (targetStartIdx === -1 && targetLines.length === 0) {
		newLines =
			sourceStartIdx === -1 ? [] : sourceLines.slice(sourceStartIdx, sourceEndIdx + 1);
	} else {
		const beforeChunk = targetStartIdx >= 0 ? targetLines.slice(0, targetStartIdx) : [];
		const replacement =
			sourceStartIdx === -1 ? [] : sourceLines.slice(sourceStartIdx, sourceEndIdx + 1);
		const afterChunk =
			targetEndIdx >= 0 ? targetLines.slice(targetEndIdx + 1) : targetLines.slice();
		newLines = beforeChunk.concat(replacement).concat(afterChunk);
	}

	return newLines.join("\n");
}

/** Enables click-and-drag horizontal scrolling on a diff scroller element. */
export function attachDragScroll(scroller: HTMLElement, signal: AbortSignal): void {
	const DRAG_THRESHOLD = 4;
	let isDown = false;
	let startX = 0;
	let startScrollLeft = 0;
	let hasDragged = false;

	scroller.addEventListener(
		"mousedown",
		(e: MouseEvent) => {
			if (e.button !== 0) return;
			if ((e.target as HTMLElement | null)?.closest(".amos-git-sync-diff-chunk-cb, button")) {
				return;
			}
			isDown = true;
			hasDragged = false;
			startX = e.clientX;
			startScrollLeft = scroller.scrollLeft;
			scroller.classList.add("is-dragging");
		},
		{ signal }
	);

	window.addEventListener(
		"mousemove",
		(e: MouseEvent) => {
			if (!isDown) return;
			const dx = e.clientX - startX;
			if (Math.abs(dx) > DRAG_THRESHOLD) hasDragged = true;
			scroller.scrollLeft = startScrollLeft - dx;
		},
		{ signal }
	);

	window.addEventListener(
		"mouseup",
		() => {
			if (!isDown) return;
			isDown = false;
			scroller.classList.remove("is-dragging");
		},
		{ signal }
	);

	scroller.addEventListener(
		"click",
		(e: MouseEvent) => {
			if (hasDragged) {
				e.stopPropagation();
				e.preventDefault();
				hasDragged = false;
			}
		},
		{ capture: true, signal }
	);
}
