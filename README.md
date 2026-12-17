![Amos Git Sync Cover](assets/cover.svg)

# Amos Git Sync (`amos-git-sync`)

[简体中文](README.zh-CN.md) | **English**

A two-way sync and sidebar version-control plugin for Obsidian built directly on Git hosting platform REST APIs. No local `git` binary is required, and both desktop and mobile are supported (requires Obsidian `1.11.4` or later).

## Key Features

### 1. Multi-Platform Hosting & Quick Setup
- **4 Supported Platforms**: Gitee, GitHub, GitLab (including self-hosted instances), and Gitea (including self-hosted instances).
- **One-Click URL Parser**: Paste a repository URL in settings to auto-detect the platform, instance URL, owner, and repository name.
- **Automatic Branch Discovery**: Fetches remote branches automatically with a 5-minute cache for quick branch switching.
- **Isolated Per-Remote Baselines**: Three-way sync baselines are stored per remote repository in device-local `localStorage`, preventing cross-repo interference and avoiding baseline corruption when syncing `data.json` via iCloud or similar services.

### 2. Sidebar Git Panel
- **Tree & Flat Views**: Switch between directory tree view and flat list view, with collapsible sections for Local Changes, Remote Changes, and Conflicts.
- **Fast Search & Filtering**: Filter by All / Local / Remote / Conflict. When the panel is focused, start typing directly to open and filter via TreeSpeedSearch; press `Esc` to clear or close the search bar.
- **Granular Selection & Commit Box**: Stage by individual file, folder, or section. The commit message area supports drag-resizing, a 50-character counter, commit message history reuse, one-click insertion of the active note link, and `Ctrl/Cmd + Enter` quick commit.
- **Responsive Action Bar & Quick Options**: Automatically collapses actions into a Split Button on narrow sidebars (`< 310px`). The gear popover provides quick toggles for commit mode, pre-commit vault checks, and status badges.
- **Context Menus**: View diff, open file, copy relative path, reveal in system folder (desktop), append path to `.gitignore`, discard single-file or folder changes, and launch conflict resolution.

### 3. Visual Diff & Hunk-Level Partial Commit
- **Dual Diff Layouts**: Switch between side-by-side Split view and stacked Vertical view, with unchanged-line folding, synchronized scrolling, and drag scrolling.
- **Hunk-Level Partial Commit**: Check or uncheck individual diff hunks to commit only selected edits while keeping unchecked changes in the local workspace, or revert a single hunk in one click.
- **Stale Selection Protection**: Automatically invalidates outdated partial selections if the local file is modified, deleted, or renamed externally.
- **Mark as Synced**: Mark files with identical content but differing hashes (such as line-ending or baseline mismatches) as synced directly from the Diff view.

### 4. Three-Way Merge & Visual Conflict Resolution
- **Automatic Merge Strategies**: Choose a default conflict policy—newer modification time (`mtime`), remote wins (`remote`), or local wins (`local`).
- **Interactive Conflict Modals**: When both sides have changed, a conflict banner appears at the top of the panel, opening visual diff and merge modals to keep local, accept remote, or merge line-by-line / hunk-by-hunk.

### 5. Pre-Commit Vault Checks
- **Large File Warning**: Flags staged files exceeding the configured size threshold (default `10 MB`; set `0` to disable).
- **Frontmatter Validation**: Optional check for missing or malformed YAML frontmatter in Markdown notes.
- **Unfinished To-Do Reminder**: Optional counter for unchecked `- [ ]` tasks in staged Markdown files.
- Use **Commit without checks** from the commit split menu whenever you want to bypass checks.

### 6. Flexible Sync & Ignore Rules
- **Two Commit Modes**: Combine multiple additions, edits, and deletions into a single commit (`batch`, supported across all four platforms) or commit one file at a time (`per-file`).
- **Automated Sync**: Supports sync on startup and scheduled interval sync (in minutes).
- **Dry-Run Sync Preview**: Run the preview command to inspect the full sync plan in `_amos-git-sync-log.md` without modifying local or remote files.
- **`.gitignore` Management**: Parses root `.gitignore` using standard `ignore` rules, generates sensible defaults on first run, and includes an inline editor with preset restoration in settings.

### 7. Credential Security & Localization
- **Keychain-First Storage**: On Obsidian `1.11.4+`, tokens are stored in built-in `secretStorage` with a searchable picker modal for adding, selecting, and viewing secrets; plaintext tokens are cleared when writing `data.json`. Falls back to `data.json` when `secretStorage` is unavailable.
- **Bilingual UI**: Automatically follows Obsidian's language setting (English and Simplified Chinese).

---

## Installation

### Manual Installation
1. Obtain the release files: `main.js`, `manifest.json`, and `styles.css`.
2. Create the plugin folder inside your vault: `<your-vault>/.obsidian/plugins/amos-git-sync/`.
3. Copy those 3 files into the folder.
4. Open Obsidian **Settings → Community plugins**, reload the plugin list, and enable **Amos Git Sync**.

### Build from Source
Requires Node.js and npm:

```bash
npm install
npm run build
```

Copy the generated `main.js`, `manifest.json`, and `styles.css` into `<your-vault>/.obsidian/plugins/amos-git-sync/`.

---

## Quick Configuration

Open Obsidian **Settings → Amos Git Sync**:

1. Select your Git platform (Gitee / GitHub / GitLab / Gitea), or paste a repository URL into the quick parser to fill fields automatically.
2. Configure an access token and run the connection test:
   - **Gitee**: Settings → Security Settings → Personal access tokens, enable `projects` scope (default branch `master`).
   - **GitHub**: Settings → Developer settings → Personal access tokens, enable `repo` scope (default branch `main`).
   - **GitLab**: Settings → Access Tokens with repository read/write access; supports custom instance URL (default `https://gitlab.com`, default branch `main`).
   - **Gitea**: Settings → Applications → Generate Token with repository read/write access; supports custom instance URL (default `https://gitea.com`, default branch `main`).
3. Choose the target branch and adjust auto-sync, merge strategy, panel display, and pre-commit check options as needed.

---

## Commands & Shortcuts

### Command Palette
| Command ID | Name | Description |
| --- | --- | --- |
| `sync-now` | Sync now | Run a full two-way sync with the current configuration |
| `sync-preview` | Preview sync plan | Compute the sync plan and write it to `_amos-git-sync-log.md` without making changes |
| `open-git-panel` | Open Git panel | Open or focus the Git panel in the right sidebar |
| `reset-sync-state` | Reset sync state (current repository) | Clear the local sync baseline and partial stage cache for the active remote |

### Panel Shortcuts
- **Type directly in the panel**: Open and focus the file search filter
- **`Esc`**: Clear the search query or collapse the search bar
- **`Ctrl + Enter` / `Cmd + Enter`** (inside the commit message box): Commit selected changes immediately

---

## Default `.gitignore` Rules

When no `.gitignore` exists at the vault root, the plugin creates one with the following defaults:

```gitignore
.git
_amos-git-sync-log.md
.trash
.obsidian/workspace.json
.obsidian/workspace-mobile.json
.obsidian/plugins/amos-git-sync/data.json
```

---

## Development & Testing

### Directory Layout
```text
src/
├── backends/      # Gitee / GitHub / GitLab / Gitea API backends and batch commit
├── core/          # Sync engine, 3-way planner, partial staging, .gitignore, token & vault checks
├── settings/      # Settings tab, host configuration, and token selector modal
├── types/         # Backend, settings, sync plan, and partial commit types
├── ui/            # Sidebar Git panel, Diff view, file tree, conflict resolver, and modals
├── utils/         # Diff patch builder, Git blob hashing, text utilities, and i18n
└── main.ts        # Plugin lifecycle, commands, status bar, and persistence
scripts/           # Unit test runner and partial commit test suite
```

### Scripts
```bash
npm run dev        # Watch mode build (esbuild)
npm run typecheck  # TypeScript type check (tsc --noEmit)
npm test           # Run engine, UI panel, and partial-commit test suites
npm run build      # Run type check and emit production main.js
```

---

## License

Released under the [MIT License](LICENSE).
