# Feature parity with JetBrains IDEs

Reference: the Git integration of PhpStorm / IntelliJ IDEA (2024–2025), including the bundled GitHub and GitLab plugins.

**Evidence**

- **U**: unit test (`src/test/unit`)
- **I**: integration test against real temporary git repositories (`src/test/integration`)
- **E**: end-to-end test inside VS Code 1.148 on Windows, macOS and Linux, through commands and the extension API (`src/test/e2e/suite.ts`)
- **V**: end-to-end test that clicks and types in the real VS Code window (webviews, quick picks, trees) through the DevTools protocol and checks the result in the repository (`src/test/e2e/ui.ts`)
- **S**: screenshot of the real VS Code window (`docs/screenshots`)
- **H**: webview checked in the browser preview harness (`test-harness`)
- **M**: API client tested against a mock GitHub / GitLab server
- **L**: API client checked read-only against the real public GitHub and GitLab APIs (`src/test/integration/hostingLive.test.ts`, skipped offline)
- **W**: Windows path logic unit-tested with `path.win32` (`src/test/unit/paths.test.ts`)

## Commit tool window

| JetBrains | Changeline | Evidence |
| --- | --- | --- |
| Local Changes tree, file status colors | *Commit* activity bar → Local Changes | E, S 01 |
| Changelists: new, edit (name + comment), delete, set active (⌃Space); create changelists automatically for Cherry-Pick / Revert Selected Changes (`changeline.changelists.createAutomatically`); the commit message draft is kept per changelist; an empty changelist that becomes inactive is deleted after asking, silently or never (`changeline.changelists.removeEmptyInactive`); highlight files from non-active changelists (`changeline.changelists.highlightInactive`) | Tree context menu, view toolbar; the dialogs open as overlay in the Commit tool window | E, V (new changelist overlay), S 01 |
| Move to Another Changelist (F6) dialog with existing or new changelist, comment and Set active; drag & drop | Context menu, F6, drag between lists | E |
| Partial changelists (chunks of one file in different lists; *Allow putting changes within one file into different changelists*, `changeline.changelists.allowPartial`); new changes in a file of another changelist go to the active changelist, edited chunks keep theirs; Rollback, Shelve, Create Patch and Move to Another Changelist on a split file act on the chunks of the changelist it is selected in | ⇄ per chunk in the diff viewer and in the change popup of the editor; the file shows in each list | E, S 01–02 |
| Changelist conflicts without partial changelists: editing a file of a non-active changelist highlights it and offers Move Changes, Switch Changelist or Ignore (ignored files are remembered until Clear Ignored Changelist Conflicts); Show dialog on attempt to edit file from inactive changelist also offers Shelve Changes | `changeline.changelists.conflictTracking`, `changeline.changelists.highlightConflicts`; notification, Explorer and tab decoration | E |
| Include checkboxes (file, directory, changelist) | Tree checkboxes | E, S 01 |
| Partial commit by chunk and by line (Include Selected Lines into Commit) | Checkbox per chunk and per changed line in the diff viewer; committed through a temporary index | U, I, E |
| Staging area mode (stage / unstage file or chunk; When files are deleted: ask, stage the deletion silently or do nothing, `changeline.removeDeletedFiles`) | `changeline.commit.useStagingArea` | I (index writes), E (stage and commit), H |
| Unversioned files: Add (⌥⌘A), Add to .gitignore (the .gitignore of the folder or a parent folder, or .git/info/exclude), Delete; when files are created: ask, add silently (including files created outside VS Code, `changeline.addNewFilesFromOutside`) or do not add (`changeline.addNewFiles`) | Context menu | E |
| Ignored files node | View menu → Show Ignored Files | E |
| Group by directory / repository | View toolbar → Group By | E (repository), V (directory) |
| Commit message editor (after a commit the message stays as the comment of the changelist unless `changeline.commit.clearInitialMessage`; a changelist without a comment offers its name), Amend, Amend Specific Commit (earlier local commits, through fixup and autosquash), history (⌘M), commit template | Commit Message view | E, V, S 01, H |
| Message inspections (subject length, blank line, body line length) with quick-fixes Add Blank Line and Reformat | Inline warnings | U, V, H |
| Completion in the commit message (⌃Space or while typing): changed file names and class, function and method names (workspace symbols and symbols of the changed files) | Commit Message view | U, V |
| Issue navigation: issue IDs link to the tracker (`changeline.issueNavigation`, #123 for GitHub / GitLab) | Commit message, log details, annotate tooltip, diff header | U, V |
| Right margin with "Wrap when typing reaches right margin" | Commit Message view, `changeline.commit.wrapWhenTypingReachesRightMargin` | U, V |
| Generate commit message (AI Assistant) | Sparkle button, uses VS Code's language model API (e.g. GitHub Copilot) when one is installed | E (prompt, streaming and diff with a stand-in model) |
| Author, Sign-off, Run Git hooks, GPG signing, Run tool after commit (`changeline.commit.afterCommitTask`) | Options (gear) | I (args), V (options panel) |
| Before commit: Reformat code, Optimize imports, Cleanup (fix all), Analyze code, Check TODO (filter `changeline.commit.todoPattern`), Run tests | Options (gear); the formatter, organize-imports action, problems and task of the workspace | E |
| Run advanced checks after a commit is done (tests and code analysis in the background, warning with Show Problems) | Options (gear) | E |
| Detached HEAD and rebase warning (`changeline.commit.warnInDetachedHeadOrRebase`), CRLF warning (on every system unless core.autocrlf is true or input or the file has a text/eol/crlf attribute; Fix sets true on Windows and input elsewhere; Don't Warn Again), warnings for files larger than 50 MB (`changeline.commit.largeFileLimit`) and for file names that cause issues on other systems, Git user name and email asked before the first commit | Modal before commit | E |
| Commit / Commit and Push (⌥⌘K); Edit Commit Message in the notification after a commit; Show Push dialog for Commit and Push, optionally only for protected branches | Buttons, ⌘↩ / ⌥⌘↩, `changeline.commit.showPushDialog` | E, V (Commit button), S 01 |
| Commit during merge / cherry-pick | Real index commit with MERGE_MSG prefill | I |
| Rollback with "Delete local copies of added files" | Rollback dialog | I, H |
| Shelve, Shelve Silently (⇧⌘H), Unshelve (⇧⌘U, merging with local changes, into a changelist with comment and Set active), Unshelve Silently (⌥⌘U), drag and drop between Local Changes and the shelf, Show Diff / Show Diff with Local, Recently Deleted (also with the already unshelved files, to restore them), Show / Hide Recently Deleted, Group by Directory, Import / Create patch, Copy as Patch to Clipboard, Change Shelves Location, stashes and shelves in one tab | Shelf view, `changeline.shelf.combineWithStashes` | E (shelve, shelve silently, unshelve, diff with local, stashes in the shelf), S 07 |
| Stash, Stash Silently, Unstash (pop / reinstate index / as branch), drop, clear; on a stashed file Show Diff with Local, Edit Source, Open Repository Version and Apply Selected Changes; Show Diff with the local version or the parent commit (`changeline.stash.showDiffWith`) | Stash view and dialogs | I, S 08 |
| Create Patch (file or clipboard, reverse patch, base path, encoding of the file (UTF-8/16, ISO-8859, windows-125x, KOI8, Mac Roman, Shift_JIS, EUC-JP, GBK, Big5, EUC-KR); When patch is created: ask, reveal or nothing), Copy as Patch to Clipboard, Apply Patch (file selection, target changelist, strip leading directories, base directory, 3-way, Show Diff of the result, Import to Shelf; message and author of git format-patch go to the commit), Apply Patch from Clipboard, apply patch from clipboard on the fly | Commands, VCS popup | U, E |
| Line status gutter markers; change popup with Rollback Lines, Show Diff, Copy, Move to Another Changelist, Commit this Change, Stage (staging area mode) | Quick diff (on when built-in Git is off) with Changeline's actions in the change peek | U, E, V (Show Diff selects the change) |
| Hollow gutter markers for staged changes (staging area); whitespace-only modifications in a different color (`changeline.gutter.whitespaceOnlyColor`); Highlight files changed in the last N days (`changeline.decorations.recentDays`) | Editor gutter, Explorer | U, E |
| Shelve Changes dialog with the changelist selector, Show Differences, Revert and Group by Directory; Track context of changelists (editors and breakpoints come back with the changelist) | Shelve dialog, New / Edit Changelist | E |
| Before commit: Rearrange code (`changeline.commit.rearrangeCodeAction`); close the Commit tool window after a commit (`changeline.commit.closeToolWindow`) | Options (gear), settings | E |
| Apply Patch from .patch / .diff files (Explorer, editor, drop on Local Changes) with Map File for single files of the patch | Context menus, Apply Patch dialog | U, E |

## Diff and merge

| JetBrains | Changeline | Evidence |
| --- | --- | --- |
| Side-by-side viewer with two editors that scroll together and curved bands in the divider, unified viewer, syntax highlighting; the local side can be edited in place (the diff follows while typing, the file is saved) | Diff viewer | U, V, S 02, H |
| Highlight words / lines / split changes / characters / do not highlight; do not ignore, trim whitespaces, ignore whitespaces (and empty lines), ignore formatting, ignore imports and formatting; collapse unchanged fragments; Swap Sides; settings menu with Synchronize Scrolling, Align Changes, Use Soft Wraps, Show Line Numbers, Show White Spaces, Show Indent Guides, Annotate with Git Blame (side-by-side and unified), Open in New Window; Find (⌘F); Ctrl+Shift+Tab switches between the sides; ⇧⌘D / Ctrl+Shift+D opens the diff settings | Diff toolbar | U, V, H |
| » revert chunk, « take a chunk into the left file (Compare Files), Ctrl/Cmd+click appends instead of replacing, include checkbox, stage / unstage chunk | Diff gutter | V (revert, include), I (stage / unstage index writes), H |
| Next / previous difference (F7), next / previous file; Go to the next file after reaching last change (press F7 again) | Toolbar, keys, Diff Settings | V, H |
| Change markers in the scrollbar, click jumps to the change | Overview bar of the diff viewer | U, V, S 02 |
| Jump to source (F4), open in native diff editor, Show Diff in External Tool (`changeline.externalDiff.command`) | Toolbar, F4 in Local Changes | E |
| Context menu of the editors: Annotate with Git Blame, Accept / Append for the change under the cursor, Compare with Clipboard (side or selection), Switch to Three-Side Viewer (two files; loads a third), Show White Spaces, Show Line Numbers, Show Indent Guides, soft wraps | Right-click in a side of the diff viewer | E (three-side), V (accept, compare with clipboard) |
| Commit details (message, author, date, hash) above diffs from the log and file history (2025.1) | Diff viewer header | E |
| Compare with Clipboard (file or selection; » takes changes from the clipboard into the file; files outside a repository in the VS Code diff editor), Compare Files (two files, or three in the three-side viewer), Compare With... (one file and a file chooser), Compare File with Editor, Open Blank Diff Window | Editor → Git menu, explorer, commands | E |
| Compare Directories (left only, right only, different, equal with size and date columns; compare by contents, text, size, timestamp or size and timestamp; name filter; an action per file (copy to the right / left, delete, do nothing; Space cycles) with Synchronize Selected and Synchronize All; differences of the selected file below the table; Swap Sides; choose the folders; Compare New Files with Each Other) | Explorer → Compare Directories, command | U, V |
| Three-side viewer: Show Changes to Parents of a merge commit, Compare HEAD, Staged and Local Versions | Log changed files of a merge commit, Local Changes in staging area mode | V |
| Several diffs at once: local changes reuse one preview tab, comparisons with branches, revisions, history and the clipboard open their own tab | Diff tabs | V |
| Merge Conflicts node in Local Changes with Merge…, Accept Yours, Accept Theirs; Conflicts dialog (Accept Yours / Theirs, Merge…, Resolve Simple Conflicts without the merge window, resolved files with Revert Resolution, Group by Directory) | Opens on conflicts | E, V, S 11 |
| Three-way merge window with three editors that scroll together and bands to the result (the whole result is editable, also its unchanged lines), »/«/✕, Apply Non-Conflicting Changes, Resolve Simple Conflicts, Accept Left/Right, ignore whitespace, highlight words, soft wraps, collapse unchanged; per change: Resolve using Left / Right / both, Resolve Automatically, Ignore, Reset; Undo / Redo (⌘Z / ⇧⌘Z); Compare Contents (left, base, right, result); Automatically apply non-conflicting changes; Highlight modified lines in gutter; Resolve with AI (VS Code language model); Merge in External Tool (`changeline.externalMerge.command`) | Merge window | U, V, S 12, H |
| All-in-One Diff: the changes of all files one under the other, collapsible, F7 across files | Diff viewer toolbar | V |
| Errors and warnings of the local file in the diff viewer, Next / Previous Problem (F2 / Shift+F2) | Diff viewer | V |
| Annotate with Git Blame in the side panes of the merge window | Merge window toolbar | V |
| Compare Directories: Mirror to Right / Left, Warn When Delete, filter with wildcards and ! & \|, F7 / Shift+F7 and F4 in the table, Compare with External Tool | Folder diff | U, V |

## Git tool window: Log

| JetBrains | Changeline | Evidence |
| --- | --- | --- |
| Commit graph, branch / tag labels (right-click: the branch or tag actions), author, date, hash columns; keys ←/→ parent / child, ⌘F Go to Hash / Branch / Tag, ⌘L search, F2 edit message, ⌘D show diff | Panel *Git* → Log | U, V, S 03 |
| Log of all repositories of the workspace (multi-root) with root colors or root names | Repository selector → All Repositories (default with several repositories) | U, V |
| Branches pane with favorites, groups, incoming/outgoing, Show My Branches, Expand / Collapse All, single-click action (`changeline.log.branchClickAction`), Update / Delete for several selected branches, Edit / Remove Remote; toolbar with Update Selected, Delete Branch, Compare with Current, Mark / Unmark as Favorite, Navigate Log to Selected Branch Head | Log left pane | V (navigate to a branch, favorite from the toolbar), S 03 |
| Filters: text/hash (regex, case), branch (with favorite branches and ranges like main..feature), user, date, paths; Git log indexing (`changeline.log.indexing`): the history is indexed in the background, text, user and date filters run on the index and keep the graph of the matching commits; Search Commits (hash, message, author, branches and tags) | Filter bar, Search Commits... | U, I, V (text with graph, search) |
| View options as in JetBrains: Show (commit timestamp, tag names, compact references view, references on the left, columns), Highlight (my commits, merge commits, current branch, not cherry-picked commits), Graph Options (sort by commit date / topologically, long edges (a click on the arrow of a cut edge jumps to the commit), show first parent, no merges, collapse / expand linear branches) | View options | U, V |
| Commit details (GPG signature, CI checks of GitHub / GitLab, commit hashes in the message link to the commit, the branches containing the commit with Show All), changed files tree with Show Diff, Revert Selected Changes, History Up to Here and Expand / Collapse All, merge commit parent selection; CI status column in the commit list (`changeline.log.showChecks`) | Right pane, commit list | V, H |
| Show Diff Preview next to the changed files | Log toolbar | V |
| Changed files of a merge commit: the merge changes compared to all parents (default), Changes to All Parents (a group per parent) or one parent | Log details | V |
| Commit signature column (GPG, SSH, X.509; `changeline.log.showSignatures`) | Log | V |
| Commit context menu (cherry-pick with the "cherry picked from" suffix for commits on protected branches, revert through the commit with a generated message and mainline choice for merges, reset, rebase the current branch onto the commit, undo with Select Target Changelist, edit message, fixup and squash into (with Commit and Rebase on the commit button), squash commits, drop (Undo in the notification after edit message, squash and drop; commits already pushed to a protected branch cannot be rewritten), interactive rebase from here, push up to here, new branch / tag, checkout revision, show repository at revision (a tree of the files as of the commit, with Compare with Local and Show History), compare with local, create patch, copy revision, Compare Versions of two selected commits, go to parent / child, open in browser, the branches and tags at the commit with their actions, Add Commits to Remote Branch) | Right-click on a commit; dialogs open as overlay in the log | I (operations), E, V (menu context of the rows, edit message overlay, reset quick pick), H, S 14 |
| Changed file context menu for one or several files (show diff, show diff in a new window, compare with local, compare before with local, create patch, extract selected changes to a separate commit, drop selected changes, edit source, open repository version, revert / cherry-pick selected changes, history up to here, Get, annotate revision, open in browser) | Right-click on a file | E |
| New Log tab, Open External Git Repository Log | Log toolbar (+), branch → Show in New Log Tab, command | E |
| Console | *Show Git Console* | E |

## Branches, remotes, history

| JetBrains | Changeline | Evidence |
| --- | --- | --- |
| Branches popup (recent, local, remote by remote, tags, favorites, search, Group by Prefix folders; Fetch, Show Recent Branches and Show Tags buttons; branches with unfetched commits on the remote with `changeline.update.checkIncoming`) | Status bar branch | U, V, S 04 |
| Checkout (smart / force; Checkout Anyway or Open Existing Worktree when the branch is used by another worktree), new branch (prefix suggestions, spaces replaced by `changeline.branches.nameCleanupSymbol`), checkout and rebase, compare (with Get from Branch), diff with working tree, rebase onto, merge into, pull using rebase / merge, update, push, rename (with Unset upstream branch), edit tracking, delete with Restore | Branch actions | I, E, V (actions list, compare, New Branch dialog) |
| Synchronous branch control for several repositories (warning when the branches have diverged, rollback after a partial checkout failure) | Branches popup with several repositories | E |
| Restore workspace on branch switching (editors and breakpoints) | `changeline.branches.restoreWorkspace` | E |
| Delete Branch right away with Restore, View Commits (the discarded unmerged commits) and Delete Tracked Branch in the notification | Branches popup, log | E |
| Branches popup: New Worktree, Submit Review for the checked out pull request, ⌘C / Ctrl+C copies the branch name, Open Worktree (Choose Worktree to Open with several) | Branches popup | E |
| Status bar: incoming arrow when the remote has commits that are not fetched (*Check remote for incoming changes*) | Status bar | E |
| Checkout Tag or Revision, New Tag (at any commit), Reset HEAD (soft / mixed / hard / keep) | Commands, dialogs | I, E |
| Merge… and Rebase… dialogs with all options (Rebase: --onto, --root, --autosquash, another branch to rebase) | Commands | I, E |
| Interactive rebase dialog (pick / edit / reword / squash / fixup / drop, reorder; squashed commits joined in a graph column; changed files open in the diff viewer); also from the Rebase dialog with --interactive, --onto another branch, --root or another branch to rebase | Dialog | I, V, S 09 |
| Continue / Abort / Skip | Status bar, Commit view banner, VCS popup | I, S 13 |
| Update Project (merge / rebase / branch default / reset to the remote branch; submodules on a branch are updated like repositories, detached ones with git submodule update); submodules registered as repositories at any depth; update info for every updated repository, filtered by `changeline.update.filterPaths`, opened right away with `changeline.update.showUpdateInfo` | ⌘T | I (fetch, merge, rebase), E (reset, Update info, submodules) |
| Clean working tree before update / smart checkout / rebase: Using Shelf (default, like JetBrains) or Using Stash | `changeline.saveChanges`, radio in the Update Project dialog | E |
| Pull dialog, Fetch, auto fetch, Fetch tags (auto / sync / always / never) | Commands, `changeline.fetch.tags` | I |
| Push dialog (commits by other authors marked with *, target editing with completion of the remote branches, Define Remote with a URL test and fetch, Edit all targets, new branch, tags, hooks, force with lease, protected branches incl. rules loaded from GitHub / GitLab, rejected push with Rebase / Merge, Update all repositories and Remember the update method) | ⇧⌘K | I, V (push, new branch), S 08 |
| Push dialog: the repository / branch line shows the changes of all commits as one diff; commit details with Ctrl+Q | Push dialog | V |
| Pull dialog remembers remote, branch and options per branch; Create Git Repository asks for the directory | Dialogs | E |
| Manage Remotes, Clone (URL, GitHub or GitLab list, shallow clone, recursive submodules), Unshallow Repository, Create Git Repository, Worktrees, Configure GPG Key | Commands | I |
| Checkout & Update (2026.1): checkout a tracked branch and pull its upstream; Update of a branch that is checked out in another worktree fast-forwards it there (or offers Open Worktree) | Branch actions, log branches pane | E |
| Worktrees (2026.1): Checkout in New Worktree, Worktrees tab in the Git panel (open in a new window, Lock / Unlock, delete several, Prune, New Worktree), worktrees listed in the branches popup and opened in a new window, Lock / Unlock, Prune, files of `.worktreeinclude` copied and the setup script run (`changeline.worktrees.setupScript`), both as options of Create Worktree, which also takes tags and offers Open Existing Worktree or Create Anyway for a branch checked out elsewhere | Branches popup, log branches pane, Worktrees tab, Manage Worktrees | I (worktree add / list), E (.worktreeinclude, Worktrees tab) |
| Worktrees tab: title of the pull request of a branch, Open Review, the current worktree checked, a color per repository; Create Worktree: Create / Edit .worktreeinclude with suggested patterns, setup script with the worktree path as argument (exit code and five-minute timeout reported, worktree kept) | Worktrees tab, Create Worktree dialog | E |
| Commit File / Rollback on files and folders from the explorer and editor | Explorer / editor → Git | E, W |
| Credentials: HTTPS username / password (the token of a GitHub / GitLab account is used for its host; passwords can be remembered in the secret storage; Use Token after a failed authentication), SSH passphrase | VS Code input boxes via askpass | I, E |
| Code Vision *Code author* above classes and functions (`changeline.codeVision.author`) | CodeLens | U |
| Code author on the right of the declaration (`changeline.codeVision.authorPosition`); Load file annotations when a file is opened (`changeline.annotate.onOpen`) | Editor | E |
| Annotate with Git Blame (age / author colors, name format, view of author, date, commit hash and Commit Number, lines of the current revision bold with an asterisk, Annotate Revision, annotate previous revision; per line Show Diff, Show in Git Log, Copy Revision, Open in Browser, Hide Revision / Restore Hidden Revisions; options Ignore Whitespaces, Detect Movements Within File / Across Files, Show Commit Timestamp, date pattern; lines of the annotated revision in bold) | Editor gutter and its context menu, *Annotation Options...* | E, S 06 |
| Show History (file, folder; path column after renames; Show Diff of two selected revisions), History for Selection (selection or current line), Show Current Revision, Compare with Revision / Branch (files and folders) | Editor / explorer → Git | I, V |
| VCS Operations popup (⌥\`; without a repository Create Git Repository, Clone, Share and Manage Accounts; Create Snippet, Unshallow Repository, Manage Accounts) | Command | V, E, S 05 |

## GitHub / GitLab

| JetBrains | Changeline | Evidence |
| --- | --- | --- |
| Pull / merge request list (filters: state, search, mine, author, label, assignee, reviewer, assigned to me, review requested, review state; sort by recently / least recently updated, newest, oldest, most / least commented; marks for unseen updates (`changeline.pullRequests.unreadMarkers`); Load More; context menu with Open in Browser, Copy URL, Checkout, Open in Worktree, Show Branch in Git Log) and details (description, reviewers, checks, timeline with reactions, commits, files) | Panel *Pull Requests* | M, L, E, V, S 10, H |
| Checkout, Open in Worktree (Open Existing Worktree when there is one; Delete the worktree after submitting the review), merge (merge / squash / rebase) with Delete Branch afterwards (also later on a merged request, with Restore), close / reopen | PR details, list | M |
| Review: approve, Revoke Approval, request changes, comment (with @-mention completion), edit and delete own comments (timeline and editor threads), GitLab attachments (Upload File, drop or paste a file), reactions; pending review with Start Review / Add Review Comment, Submit Review, Discard | PR details, diff viewer | M, E (pending review and submit, edit / delete in the editor), V (comment, approve, edit / delete) |
| Review comments in the diff, line comments (one line or a range: shift-click a line number; a selection in the editor) and replies, previous / next comment, Resolve / Unresolve threads (resolved threads collapsed), Apply Suggestion and Commit Suggestion (also in the editor threads, with reactions), Insert Suggestion in a new line comment | Diff viewer of PR files, editor | M, E, H |
| Edit title, description, reviewers, assignees and labels; Ready for Review | PR details | M, V |
| Request Review / Re-request Review (GitLab through GraphQL) | PR details | M, V |
| Badge of the Pull Requests view with the open requests that have unseen updates; Ctrl+F5 refreshes | Pull Requests view | V |
| Viewed checkbox per changed file and a dot for files not viewed yet; context menu with Show Diff, Jump to Source (F4), Mark as Viewed / Not Viewed for several files; Edit Source on hover (opened files marked as viewed with `changeline.pullRequests.markViewedOnOpen`), review comment counter per file, Changes from all commits or one commit (with previous / next commit) | Files tab | M, V, E (files of one commit) |
| GitLab: a viewed file is unmarked when a later commit of the request changes it | PR files | V |
| Review comments in the editor while the branch of the request is checked out: reply, Add Single Comment, Start Review, Resolve; Review Mode marks the changes against the base of the request in the gutter, with the original code on hover (toggle in the status bar and editor title, `changeline.pullRequests.reviewMode`) | Comments in the editor | E |
| Create pull request (base branch, head repository of a fork, title, description from the pull request / merge request template, reviewers, assignees, labels, draft, GitLab squash and delete source branch, commits and files with Show Diff); offered after pushing a new branch | Command, PR toolbar, push notification | M |
| Share Project on GitHub / GitLab (server, organization or namespace from a list, SSH, Add Files for Initial Commit), Create Gist (selection, file, or several files and folders), GitLab Create Snippet (personal or in the project, visibility, file names), Sync Fork (the parent of the fork from the GitHub API), Open in Browser (asks for the remote when there are several) | Commands | M, E (gist, snippet, share on GitHub and GitLab with initial commit against stubbed APIs) |
| GitHub Enterprise and self-managed GitLab (also for clone, share, gist and snippets); accounts: Log In with Token (also for github.com), several accounts per server, Set as Default for the project; Clone using SSH | Settings `changeline.github.enterpriseHosts`, `changeline.gitlab.hosts`, `changeline.github.cloneUsingSsh`, `changeline.gitlab.cloneUsingSsh`; Manage GitHub and GitLab Accounts | M, E (default account) |
| Log In via GitHub (the GitHub account of VS Code, also several github.com accounts), Generate token with the needed scopes, connection timeout (`changeline.hosting.connectionTimeout`) | Accounts, settings | E |
| JetBrains keymap: previous / next review comment (⌥⌘↑ / ⌥⌘↓), next / previous change (⌃⌥⇧↓ / ⌃⌥⇧↑) | Keybindings | – |

## Platforms

All suites run in GitHub Actions on every push (`.github/workflows/ci.yml`): 112 unit and integration tests (including the two checks against the real GitHub and GitLab APIs and the completeness check of the German translation), 73 end-to-end tests through commands, 28 end-to-end tests in the real UI and 2 end-to-end tests with the German display language. The end-to-end tests run with an isolated Git configuration (`GIT_CONFIG_GLOBAL`) and lay VS Code out at a fixed 1280 × 800, so the machine's settings and screen cannot change the results.

- **Windows (windows-latest):** all suites pass (2026-10-26). The SSH passphrase test is skipped there, because it starts `ssh-agent` on a Unix socket. The path logic (drive letter case, backslashes against git's forward slashes, UNC paths, named pipe for askpass, script paths for Git for Windows' `sh`) is additionally unit-tested with `path.win32` on every platform. Day-to-day use on a Windows desktop has not happened yet.
- **macOS (macos-latest and locally):** all suites pass locally (2026-12-02), plus the screenshot run.
- **Linux (ubuntu-latest, Xvfb):** all suites pass (2026-10-26).
