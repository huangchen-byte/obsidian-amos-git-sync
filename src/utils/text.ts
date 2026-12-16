import { messages } from "./i18n";

/** Extract the file name from a vault-relative path for compact display. */
export function fileBasename(path: string): string {
	const normalized = path.replace(/\\/g, "/");
	const parts = normalized.split("/");
	return parts[parts.length - 1] || path;
}

/** Decode UTF-8 text from an ArrayBuffer, rejecting binary content containing null bytes. */
export function decodeText(data: ArrayBuffer): string {
	const sample = new Uint8Array(data.slice(0, 1024));
	for (let i = 0; i < sample.length; i++) {
		if (sample[i] === 0) throw new Error(messages().diffBinaryFile);
	}
	return new TextDecoder("utf-8", { fatal: true }).decode(data);
}

/**
 * Normalizes CRLF to LF in text files so that hash comparison is
 * line-ending-agnostic on Windows. Binary files (containing \0 bytes)
 * are returned unchanged.
 */
export function normalizeLineEndings(data: ArrayBuffer): ArrayBuffer {
	const bytes = new Uint8Array(data);
	let hasCR = false;
	for (let i = 0; i < bytes.length; i++) {
		if (bytes[i] === 0x0d) {
			hasCR = true;
			break;
		}
	}
	if (!hasCR) return data;
	const sampleLen = Math.min(bytes.length, 1024);
	for (let i = 0; i < sampleLen; i++) {
		if (bytes[i] === 0) return data;
	}
	const result: number[] = [];
	for (let i = 0; i < bytes.length; i++) {
		if (bytes[i] === 0x0d && i + 1 < bytes.length && bytes[i + 1] === 0x0a) continue;
		result.push(bytes[i]);
	}
	return new Uint8Array(result).buffer;
}

/** Encodes text to an LF-normalized UTF-8 ArrayBuffer. */
export function encodeText(text: string): ArrayBuffer {
	return new TextEncoder().encode(text.replace(/\r\n/g, "\n")).buffer;
}
