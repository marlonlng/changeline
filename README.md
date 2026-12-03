# Changeline – Changelists, Shelf & Git Log for VS Code

Changeline brings the Git workflow known from JetBrains IDEs (PhpStorm, IntelliJ IDEA, WebStorm, …) to VS Code: the **Commit tool window** with changelists and partial commits, the **Git tool window** with the log and its commit graph, the **branches popup**, the **three-way merge dialog**, **shelf**, **interactive rebase**, **annotate** and the many small dialogs in between.

It talks to the `git` executable directly and works next to (or instead of) VS Code's built-in Git support.

![Commit tool window with changelists next to the diff viewer with a checkbox per change for partial commits](docs/screenshots/02-diff-viewer.png)

## Screenshots

### Git log

![Git log with branches pane, commit graph, branch and tag labels and the changed files of the selected commit](docs/screenshots/03-git-log.png)

### Branches popup

![Branches popup with actions, recent, local and remote branches and tags](docs/screenshots/04-branches-popup.png)

### Three-way merge

![Three-way merge window with your version, the result and the incoming changes](docs/screenshots/12-merge-window.png)

### Interactive rebase

![Interactive rebase dialog with pick, edit, reword, squash, fixup and drop](docs/screenshots/09-interactive-rebase.png)

### Push dialog

![Push dialog with the commits to push, the target branch and the changed files](docs/screenshots/08-push-dialog.png)

## Where to find what

| JetBrains | Changeline |
| --- | --- |
| Commit tool window (⌘0) | Activity bar **Commit**: *Local Changes*, *Commit Message*, *Shelf*, *Stash* |
| Changelists, "Move to Another Changelist" (F6), active changelist | Local Changes tree: changelist nodes, drag & drop between them, context menu |
| Checkboxes to include files into the commit | Tree checkboxes (per file, directory, changelist) |
| Partial commit (chunk checkboxes in the diff) | Checkbox next to each change in the diff viewer; the file shows "partially included" |
| Staging area mode | Setting `changeline.commit.useStagingArea` (Staged / Changes / Unversioned, stage and unstage per file or per chunk) |
| Amend, commit message history (⌘M), Sign-off, Author, Run Git hooks | Commit Message view: *Amend* checkbox, history and options buttons |
| Commit inspections (subject length, blank line), "Analyze code", "Check TODO" | Inline warnings in the message box, options under the gear button |
| Commit message completion, issue navigation, right margin | ⌃Space completes changed file names and class, function and method names; issue IDs link to the tracker (`changeline.issueNavigation`, `#123` for GitHub / GitLab); *Wrap when typing reaches right margin* |
| Generate commit message (AI Assistant) | Sparkle button in the Commit Message view, using VS Code's language model API (for example GitHub Copilot) |
| Commit / Commit and Push… | Buttons in the Commit Message view (⌘↩ / ⌥⌘↩) |
| Rollback (⌥⌘Z) with "Delete local copies of added files" | *Rollback…* in the tree, editor and explorer menus |
| Diff viewer: side-by-side with two editors that scroll together and curved bands between the changes (optionally aligned), include checkboxes per chunk and per line, unified, highlight words / lines / split changes / characters, ignore whitespace (and empty lines) or formatting, collapse unchanged, soft wraps, Swap Sides, find, »-revert arrows, change markers in the scrollbar, commit details for history diffs, F7 navigation, file navigation | JetBrains-style diff viewer (setting `changeline.diff.viewer`, VS Code diff editor is one click away) |
| Compare Directories, Compare Files, three-side viewer | Explorer context menu, log changed files of merge commits, staging area *Compare HEAD, Staged and Local Versions* |
| Line status markers with the change popup | Editor gutter: *Rollback Lines*, *Show Diff*, *Copy*, *Move to Another Changelist* in the change peek (with the built-in Git support turned off) |
| Git tool window → Log (⌘9) | Panel **Git → Log**: all repositories in one log (or one at a time), branches pane, filters (text/hash with regex and case, Branch, User, Date, Paths), commit graph with labels, changed files, commit details and diff preview; view options as in JetBrains (Show, Highlight, Graph Options) |
| Log context menu | Copy Revision, Create Patch, Cherry-Pick, Checkout Revision, Show Repository at Revision, Compare with Local, Reset Current Branch to Here, Revert, Undo Commit, Edit Commit Message, Fixup, Squash Into, Squash Commits, Drop Commits, Interactively Rebase from Here, Push All up to Here, New Branch, New Tag, Go to Parent/Child, Open in Browser |
| Changed files context menu in the log | Show Diff, Compare with Local, Compare Before with Local, Edit Source, Open Repository Version, Revert / Cherry-Pick Selected Changes, Show History up to Here, Annotate Revision |
| Branches popup (status bar widget) | Status bar branch item or *Branches…*: Recent / Local / Remote / Tags, Group by Prefix folders, favorites (★), incoming/outgoing markers, worktrees, all branch actions (Checkout, Checkout and Update, Checkout in New Worktree, New Branch from…, Checkout and Rebase onto, Compare with, Show Diff with Working Tree, Rebase onto, Merge into, Pull using Rebase/Merge, Update, Push, Rename, Edit Tracking, Delete with *Restore*) |
| Smart Checkout / Smart Merge | Offered automatically when local changes would be overwritten; local changes are stashed or shelved (setting `changeline.saveChanges`, as in JetBrains) |
| Update Project (⌘T) with merge or rebase | *Update Project…* with "Clean working tree before update: Using Stash / Using Shelf", summary with *View Commits* / *Show Files* |
| Push dialog (⇧⌘K) | Commits per repository, editable target branch, *New* marker, push tags, run hooks, Force Push (with lease, protected branches), rejected-push handling (Rebase / Merge) |
| Pull, Fetch, Manage Remotes, Clone, Create Git Repository | Commands of the same name |
| Merge / Rebase / Reset HEAD / New Tag / Stash / Unstash dialogs | JetBrains-style dialogs |
| Conflicts dialog (Accept Yours / Accept Theirs / Merge… / Resolve Simple Conflicts) | Opens automatically when an operation stops with conflicts; resolved files can be reverted to the conflict |
| Three-way merge window | Left / Result / Right that scroll together with bands to the result, »/« and ✕ per change, "Apply Non-Conflicting Changes" (left / all / right), Resolve using Left / Right per change (right-click), Undo / Redo, Compare Contents, Accept Left/Right, ignore whitespace, highlight words, F7 navigation, editable result |
| Interactive rebase dialog | Pick / Edit / Reword / Squash / Fixup / Drop, reordering, message editing for reword and squash groups |
| Continue / Abort / Skip rebase, merge, cherry-pick | Status bar indicator, Commit Message banner, VCS Operations popup |
| Shelf (shelve, unshelve with merge, recently deleted, patches) | Shelf view; unshelving merges with local changes (three-way) and opens the merge window on conflicts |
| Annotate with Git Blame | Editor gutter context menu or *Git → Annotate with Git Blame*; age colors, hover and gutter context menu with *Show in Git Log*, *Show Diff*, *Annotate Previous Revision*, *Open in Browser*, *Hide Revision*; *Annotation Options...* for view, names, options (detect movements) and colors |
| Show History / History for Selection / Compare with Revision / Compare with Branch / Show Current Revision | Editor and explorer context menu → **Git** |
| VCS Operations popup (⌥\`) | *VCS Operations Popup…* (⌥\`) |
| Git console | *Show Git Console* (all commands Changeline runs) |
| File status colors | Local Changes, Shelf and Stash use JetBrains colors; optional for the Explorer (`changeline.decorations.explorer`, with folders that contain changes: `changeline.decorations.highlightDirectories`) and for files from non-active changelists (`changeline.changelists.highlightInactive`) |
| Partial changelists | ⇄ next to a change in the diff viewer or in the change popup moves just that chunk to another changelist; new changes in a file of another changelist go to the active changelist |
| Restore workspace on branch switching | `changeline.branches.restoreWorkspace` |
| Synchronous branch control | With several repositories the branches popup works on all of them (`changeline.branches.syncControl`) |
| GitHub / GitLab pull requests | Panel **Pull Requests**: list, details, review with pending comments (*Start Review*, *Submit Review*), comments in the diff and in the editor, resolve threads, apply suggestions, viewed files, edit title / description / reviewers / assignees / labels, *Ready for Review*, merge, checkout; *Create Pull Request…* |
| Share Project on GitHub, Create Gist, Sync Fork | Commands of the same name |

## Keyboard shortcuts

Always available:

| Shortcut | Action |
| --- | --- |
| ⌥\` (Alt+\`) | VCS Operations popup |
| ⌘D / Ctrl+D in Local Changes | Show Diff |
| F4 in Local Changes | Jump to Source |
| ⌥⌘Z / Ctrl+Alt+Z in Local Changes | Rollback |
| F6 in Local Changes | Move to Another Changelist |
| ⌃Space in Local Changes | Set Active Changelist |
| ⇧⌘H / Ctrl+Shift+H in Local Changes | Shelve Silently |
| ⌥⌘A / Ctrl+Alt+A in Local Changes | Add to VCS |
| ⇧⌘U / ⌥⌘U in the Shelf | Unshelve / Unshelve Silently |
| ⌘↩ / ⌥⌘↩ in the commit message | Commit / Commit and Push |
| F7 / ⇧F7 in diff and merge windows | Next / previous change |
| ⌥← / ⌥→ in the diff window | Previous / next file |

Enable `changeline.jetbrainsKeymap` for the JetBrains defaults: ⌘K commit, ⌥⌘K commit and push, ⇧⌘K push, ⌥⌘A add to VCS in the editor, ⌘T update project, ⌘D diff, ⌥⌘Z rollback, ⌘9 log, ⌘0 commit tool window, ⌃V VCS popup (macOS), Ctrl+Shift+\` branches, ⌃⌥⇧↓/↑ next/previous change, ⌥⌘↓/↑ next/previous review comment while Review Mode is on. Note that ⌘K replaces VS Code's ⌘K chord prefix while this is on.

## Settings

All settings live under `changeline.*` (open the Settings UI and search for "Changeline"). The most important ones:

- `changeline.commit.useStagingArea` – staging area instead of changelists
- `changeline.diff.viewer` – `jetbrains` (default) or `native`
- `changeline.update.method` – `ask`, `merge` or `rebase`
- `changeline.push.protectedBranches` – branches that cannot be force-pushed
- `changeline.autoFetch.interval` – background fetch in minutes
- `changeline.annotate.*` – what annotations show and how they are colored

## Diff and merge from the command line

Like `idea diff` and `idea merge`, Changeline comes with two command-line launchers. Run **Changeline: Install Command-line Launcher** once; it writes `changeline-diff` and `changeline-merge` (on Windows `.cmd` files) to the extension's storage and shows the folder to add to `PATH`.

```bash
changeline-diff <path1> <path2> [<path3>]   # two files, two folders, or three files; no arguments: blank diff
changeline-merge <local> <remote> [<base>] <output>
```

Without `<base>` the current content of `<output>` is the base. The launchers wait until the diff is closed or the merge window is applied (exit code 0) or cancelled (exit code 1), so Git can trust the exit code.

**Changeline: Use as Git Diff and Merge Tool...** sets the Git configuration after asking. By hand (with the folder shown by the install command):

```bash
git config --global diff.tool changeline
git config --global merge.tool changeline
git config --global difftool.changeline.cmd '"<folder>/changeline-diff" "$LOCAL" "$REMOTE"'
git config --global mergetool.changeline.cmd '"<folder>/changeline-merge" "$LOCAL" "$REMOTE" "$BASE" "$MERGED"'
git config --global mergetool.changeline.trustExitCode true
```

`git difftool` and `git mergetool` then open Changeline without `--tool changeline`. The launchers call `code --open-url` with a `vscode://marlonlange.changeline/diff?…` or `…/merge?…` link whose values are encoded twice (VS Code decodes a link once), so paths with spaces, `+`, `&`, `%` or `#` work.

## How partial commits work

Changelist mode never touches your real index when committing. Changeline builds the commit in a temporary index (`GIT_INDEX_FILE`) from HEAD plus the included files; for files with excluded chunks it writes a blob containing only the included chunks. Afterwards the index entries of the committed paths are synchronized with the new HEAD, so the rest of your staged work stays as it was.

## Differences to JetBrains IDEs

- VS Code has no modal dialogs for extensions. Dialogs started from the Git log or the Commit tool window open as a modal overlay inside that view, dialogs with a single text or choice field (e.g. the reset type) use VS Code's quick input, and the remaining dialogs, or overlays that do not fit into a small view, open as an editor tab. Escape cancels, Enter confirms.
- The diff viewer is read-only apart from its chunk actions; *Jump to Source* (F4) opens the editable file, *Open in VS Code Diff Editor* edits in place. The merge window's result is editable per change block.
- VS Code does not let extensions react to clicks on gutter icons, so the include checkboxes for partial commits are in the diff viewer, not in the editor gutter. The change popup of the editor offers Rollback, Show Diff, Copy and Move to Another Changelist.
- The branches popup is a VS Code quick pick: branch actions open as a second step instead of a submenu on hover, and prefix folders (*Group by Prefix*) expand on Enter instead of with a tree arrow. The branch widget lives in the status bar, not in the main toolbar.
- The Commit tool window shows Local Changes, Commit Message, Shelf and Stash as views of one sidebar container instead of tabs.
- Changelists are stored per workspace (`workspaceState`), the shelf in the extension's workspace storage.
- Local History is an IDE feature, not part of Git, and is not included.
- Changelist conflicts are not tracked: as in JetBrains IDEs with partial changelists, editing a file of another changelist puts the new change into the active changelist as a chunk of its own.
- The CI status of a commit is shown in the commit details of the log, not as a column, because every commit needs its own request to GitHub or GitLab.
- The three-side viewer is the merge window in read-only mode.

[FEATURES.md](FEATURES.md) lists every JetBrains Git feature with where to find it in Changeline and how it is tested. Screenshots of the real VS Code window are in [docs/screenshots](docs/screenshots).

## Languages

The user interface is available in English and German and follows VS Code's display language (*Configure Display Language*). In German, commands, settings, views, messages and dialogs are translated; Git terms such as commit, push, stash, shelf and changelist stay as they are.

## Platforms

Every push runs all test suites (unit, integration and end-to-end inside VS Code) on Windows, macOS and Linux in GitHub Actions. Day-to-day use has so far been on macOS; please report problems on other systems as [issues](https://github.com/marlonlng/changeline/issues).

## Privacy

Changeline sends no telemetry. It runs your `git` executable locally; git itself contacts your remotes when you fetch, pull or push. Changeline calls the GitHub or GitLab API only for its hosting features (pull / merge requests, Share Project, Create Gist, Sync Fork, cloning from your repository list). GitHub sign-in uses VS Code's accounts; GitLab and other tokens are kept in VS Code's secret storage.

## Licenses

Changeline is released under the [MIT License](LICENSE). The licenses of the bundled third-party libraries (highlight.js, markdown-it, Preact, the Codicons font and others) are in `dist/ThirdPartyNotices.txt` inside the extension.

Changeline is an independent project and is not affiliated with or endorsed by JetBrains. JetBrains, IntelliJ IDEA, PhpStorm and WebStorm are trademarks of JetBrains s.r.o.; they are named here only to describe the workflow Changeline follows.

## Development

```bash
npm install
npm run build          # bundles extension and webviews into dist/
npm run test:unit      # parsers, diff, merge, graph, Windows paths + integration tests against real repositories, askpass,
                       # mock GitHub/GitLab APIs and read-only checks of the real public APIs (CHANGELINE_OFFLINE=1 skips them)
npm run test:e2e       # runs the extension inside a downloaded VS Code with an isolated Git configuration:
                       # suite.js through commands, ui.js clicks the webviews and quick picks via the DevTools protocol,
                       # locale.js checks the German texts with the display language set to German
node out/test/e2e/runShots.js docs/screenshots   # screenshots of the real UI via the DevTools protocol
npm run package        # creates changeline-<version>.vsix
```

Pushing a tag `vX.Y.Z` that matches the version in `package.json` builds and tests the extension and attaches the VSIX to a GitHub release (`.github/workflows/release.yml`).

`test-harness/index.html?view=log|diff|merge|commitMessage|dialog|push|rebase|conflicts|compare` renders every webview with mock data in a normal browser (serve the repository root with any static file server).
