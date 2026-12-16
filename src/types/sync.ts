import type { RemoteEntry } from "./backend";

export interface SyncSummary {
	pushed: number;
	pulled: number;
	deletedLocal: number;
	deletedRemote: number;
	conflicts: number;
}

export interface LocalEntry {
	path: string;
	hash: string;
	mtime: number;
}

/** How a conflicting file should be resolved during a pull. */
export type ConflictResolution =
	| { action: "local" }
	| { action: "remote" }
	| { action: "merge"; content: string };

/** A file that was modified on both sides since the last successful sync. */
export interface ConflictEntry {
	path: string;
	/** Local version, if the file still exists locally. */
	loc?: LocalEntry;
	/** Remote version, if the file still exists remotely. */
	rem?: RemoteEntry;
	reason: string;
	/** The mtime-based default winner, used when no manual resolution is given. */
	preferred: "local" | "remote";
}

/**
 * Classification of a single planned change, used by the Git panel to colour
 * and count entries without having to re-derive the meaning from `rem`/`loc`.
 */
export type ChangeKind = "added" | "modified" | "deleted" | "conflict";

export interface SyncPlan {
	localCount: number;
	remoteCount: number;
	baseCount: number;
	unchanged: number;
	conflicts: number;
	pulls: { path: string; rem: RemoteEntry; reason: string; isConflict?: boolean; kind: ChangeKind }[];
	localDeletes: {
		path: string;
		loc: LocalEntry;
		reason: string;
		isConflict?: boolean;
		kind: ChangeKind;
	}[];
	pushes: {
		path: string;
		loc: LocalEntry;
		rem?: RemoteEntry;
		reason: string;
		isConflict?: boolean;
		kind: ChangeKind;
	}[];
	remoteDeletes: {
		path: string;
		rem: RemoteEntry;
		reason: string;
		isConflict?: boolean;
		kind: ChangeKind;
	}[];
	/** Files changed on both sides since the last sync, surfaced for manual resolution. */
	conflictEntries: ConflictEntry[];
	/** Baseline entries for paths already identical on both sides. */
	nextState: Record<string, string>;
}
