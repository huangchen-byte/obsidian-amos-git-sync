/**
 * Pure file-tree helpers for the Git panel.
 *
 * Keeping this module free of DOM/Obsidian imports makes the grouping,
 * chain compression and counting rules easy to reason about (and reusable by
 * any future view). All paths are vault-relative and use "/" separators.
 */

export type ChangeKind = "added" | "modified" | "deleted" | "conflict";

export interface KindCounts {
	added: number;
	modified: number;
	deleted: number;
	conflict: number;
	total: number;
}

export interface TreeFile {
	type: "file";
	path: string;
	name: string;
	kind: ChangeKind;
}

export interface TreeFolder {
	type: "folder";
	/** Full folder path; "" for the synthetic root. */
	path: string;
	/** Display name. May contain "/" when single-child folder chains were merged. */
	name: string;
	children: TreeNode[];
	counts: KindCounts;
}

export type TreeNode = TreeFile | TreeFolder;

export interface TreeItem {
	path: string;
	kind: ChangeKind;
}

export function emptyCounts(): KindCounts {
	return { added: 0, modified: 0, deleted: 0, conflict: 0, total: 0 };
}

function compareNodes(a: TreeNode, b: TreeNode): number {
	if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
	return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

/** Sorts every level: folders first, then files, both natural-order. */
function sortTree(node: TreeFolder): void {
	node.children.sort(compareNodes);
	for (const child of node.children) {
		if (child.type === "folder") sortTree(child);
	}
}

/**
 * Collapses single-child folder chains the way IDEA does, e.g.
 * `src` → `main` → `java` becomes one `src/main/java` row. A folder is only
 * merged when it has exactly one subfolder and no files of its own.
 */
function compressChains(node: TreeFolder): void {
	for (const child of node.children) {
		if (child.type === "folder") compressChains(child);
	}
	for (const child of node.children) {
		if (child.type !== "folder") continue;
		while (child.children.length === 1 && child.children[0].type === "folder") {
			const only = child.children[0];
			child.name = `${child.name}/${only.name}`;
			child.path = only.path;
			child.children = only.children;
		}
	}
	sortTree(node);
}

/** Recomputes aggregate counters bottom-up. */
function recount(node: TreeFolder): KindCounts {
	const counts = emptyCounts();
	for (const child of node.children) {
		if (child.type === "file") {
			counts[child.kind]++;
			counts.total++;
		} else {
			const sub = recount(child);
			counts.added += sub.added;
			counts.modified += sub.modified;
			counts.deleted += sub.deleted;
			counts.conflict += sub.conflict;
			counts.total += sub.total;
		}
	}
	node.counts = counts;
	return counts;
}

/** Builds a nested, sorted and chain-compressed tree from a flat path list. */
export function buildTree(items: TreeItem[]): TreeFolder {
	const root: TreeFolder = {
		type: "folder",
		path: "",
		name: "",
		children: [],
		counts: emptyCounts(),
	};
	const folders = new Map<string, TreeFolder>([["", root]]);

	for (const item of items) {
		const parts = item.path.split("/").filter(Boolean);
		if (parts.length === 0) continue;
		let parent = root;
		let prefix = "";
		for (let i = 0; i < parts.length - 1; i++) {
			prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
			let folder = folders.get(prefix);
			if (!folder) {
				folder = {
					type: "folder",
					path: prefix,
					name: parts[i],
					children: [],
					counts: emptyCounts(),
				};
				folders.set(prefix, folder);
				parent.children.push(folder);
			}
			parent = folder;
		}
		parent.children.push({
			type: "file",
			path: item.path,
			name: parts[parts.length - 1],
			kind: item.kind,
		});
	}

	sortTree(root);
	compressChains(root);
	recount(root);
	return root;
}

/**
 * Returns a copy of the tree that only keeps files accepted by `keep`.
 * Folders left without matches are pruned; counters are recomputed.
 */
export function filterTree(
	root: TreeFolder,
	keep: (file: TreeFile) => boolean
): TreeFolder {
	const clone = (node: TreeFolder): TreeFolder | null => {
		const children: TreeNode[] = [];
		for (const child of node.children) {
			if (child.type === "file") {
				if (keep(child)) children.push({ ...child });
			} else {
				const sub = clone(child);
				if (sub) children.push(sub);
			}
		}
		if (children.length === 0) return null;
		return { ...node, children, counts: emptyCounts() };
	};
	const filtered = clone(root);
	if (!filtered) {
		return { type: "folder", path: "", name: "", children: [], counts: emptyCounts() };
	}
	recount(filtered);
	return filtered;
}

/** Depth-first list of file paths under a node. */
export function collectFilePaths(node: TreeNode, out: string[] = []): string[] {
	if (node.type === "file") {
		out.push(node.path);
		return out;
	}
	for (const child of node.children) collectFilePaths(child, out);
	return out;
}

/** Counts how many descendants of a folder are currently selected. */
export function countSelected(
	node: TreeFolder,
	selected: ReadonlySet<string>
): { selected: number; total: number } {
	let sel = 0;
	let total = 0;
	const walk = (folder: TreeFolder) => {
		for (const child of folder.children) {
			if (child.type === "file") {
				total++;
				if (selected.has(child.path)) sel++;
			} else {
				walk(child);
			}
		}
	};
	walk(node);
	return { selected: sel, total };
}

/** True when the folder (or file) path is a descendant of `folderPath`. */
export function isUnder(path: string, folderPath: string): boolean {
	if (!folderPath) return true;
	return path === folderPath || path.startsWith(`${folderPath}/`);
}
