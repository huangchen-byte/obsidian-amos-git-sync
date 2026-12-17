export type BackendType = "gitee" | "github" | "gitlab" | "gitea";
export type CommitMode = "per-file" | "batch";
export type MergeStrategy = "mtime" | "remote" | "local";
export type PanelViewMode = "tree" | "flat";

export const DEFAULT_GITLAB_URL = "https://gitlab.com";
export const DEFAULT_GITEA_URL = "https://gitea.com";

/**
 * Plugin settings interface.
 * The GitLab fields (gitlab*) are read/written by the GitLab backend;
 * gitlabUrl defaults to https://gitlab.com.
 */
export interface SyncSettings {
	backend: BackendType;
	/* Gitee */
	giteeOwner: string;
	giteeRepo: string;
	giteeBranch: string;
	giteeToken: string;
	giteeTokenProfile: string;
	/* GitHub */
	githubOwner: string;
	githubRepo: string;
	githubBranch: string;
	githubToken: string;
	githubTokenProfile: string;
	/* GitLab */
	gitlabOwner: string;
	gitlabRepo: string;
	gitlabBranch: string;
	gitlabToken: string;
	gitlabTokenProfile: string;
	gitlabUrl: string;
	/* Gitea */
	giteaOwner: string;
	giteaRepo: string;
	giteaBranch: string;
	giteaToken: string;
	giteaTokenProfile: string;
	giteaUrl: string;
	/* common */
	autoSyncMinutes: number;
	syncOnStart: boolean;
	/** Legacy field migrated to the plugin-managed section of .gitignore. */
	excludeFolders?: string;
	debugLog: boolean;
	commitMode: CommitMode;
	mergeStrategy: MergeStrategy;
	showSyncRibbon: boolean;
	showPanelRibbon: boolean;
	/* panel & pre-commit vault checks */
	panelViewMode: PanelViewMode;
	panelShowStatusBadge: boolean;
	panelMessageHeight: number;
	checkLargeFileMB: number;
	checkFrontmatter: boolean;
	checkUnfinishedTodo: boolean;
}

export const DEFAULT_SETTINGS: SyncSettings = {
	backend: "gitee",
	giteeOwner: "",
	giteeRepo: "",
	giteeBranch: "master",
	giteeToken: "",
	giteeTokenProfile: "",
	githubOwner: "",
	githubRepo: "",
	githubBranch: "main",
	githubToken: "",
	githubTokenProfile: "",
	gitlabOwner: "",
	gitlabRepo: "",
	gitlabBranch: "main",
	gitlabToken: "",
	gitlabTokenProfile: "",
	gitlabUrl: DEFAULT_GITLAB_URL,
	giteaOwner: "",
	giteaRepo: "",
	giteaBranch: "main",
	giteaToken: "",
	giteaTokenProfile: "",
	giteaUrl: DEFAULT_GITEA_URL,
	autoSyncMinutes: 0,
	syncOnStart: false,
	debugLog: false,
	commitMode: "batch",
	mergeStrategy: "mtime",
	showSyncRibbon: true,
	showPanelRibbon: false,
	panelViewMode: "tree",
	panelShowStatusBadge: true,
	panelMessageHeight: 68,
	checkLargeFileMB: 10,
	checkFrontmatter: false,
	checkUnfinishedTodo: false,
};
