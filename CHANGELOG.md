# Changelog

## 0.5.0

Usability pass over all webviews: no control is clipped, covered or too small, also in narrow windows and with the secondary side bar open.

- Toolbars: items that do not fit move into a More Actions menu (⋯) instead of being cut off; drop-down lists keep their width and appear in the menu with check marks
- Log: the Branches pane has its search field on its own row and its view options (Show Tags, Group by Directory) under Branches Pane Settings; the commit list keeps a minimum width, the diff preview on the right moves below the commits when there is no room, and the log scrolls sideways when even the minimum widths do not fit
- Log details: the commit message uses the full width and height of its area and shrinks in short panels
- Commit message view: the commit buttons always stay visible, the commit options scroll with the view
- Menus stay inside the window and scroll when they are taller; dialogs shown as overlay keep their buttons visible and scroll their fields
- Diff viewer: the actions between the two sides no longer overlap; truncated file and branch names show the full name as tooltip
- Fixed hosting accounts that could be missing right after they were added

## 0.4.0

Parity with the Git workflow of JetBrains IDEs, checked against every page of the version control help and against PhpStorm 2025.3 (see `docs/jetbrains-parity-audit.md`).

- Commit: amend a specific earlier commit (the "last commit" link next to Amend), commit options grouped as in JetBrains with the gear next to the commit buttons, Run Commit Checks, commit checks for copyright, malicious dependencies and TODOs, severity per commit message inspection, Commit All when Nothing Is Staged, line-level partial commits
- Changelists: changelist conflicts with tracking dialog, colors for inactive changelists and conflicts, changelists created for reverts and cherry-picks, Move Lines to Another Changelist and Rollback Lines at the caret, Select Opened File in Changes View, Remove from VCS, Close Unmodified Tabs
- Diff and merge: folder diff with synchronize actions and an embedded diff viewer, three-side viewer, blank diff with Switch to a File / Blank Editor / Recent, all-in-one diff, editing in the diff viewer, context menu, command-line diff and merge launchers for Git (`changeline-diff`, `changeline-merge`, also on Windows), external tools
- Log and history: commit search, hidden revisions in annotations, repository at revision, Show Only Affected Changes, Compare with Latest Repository Version
- Branches, update and push: worktrees tab and worktree setup, directory mappings with automatic detection, Update Project dialog with Reset to the Remote Branch, Ask for confirmation to drop commits, protected branches with rules from GitHub and GitLab, push dialog file toolbar and remote editing
- Shelf and patches: Unshelve and Remove, shelve dialog with diff pane, patch dialog with Strip Directory and Set Base Directory, legacy encodings
- Pull and merge requests: review mode, editing and deleting review comments, suggestions, re-request reviews, worktrees for reviews, GitLab login through the browser for self-managed servers (`changeline.gitlab.oauthApplications`)
- Windows: fixed file names in titles and dialogs, changelist conflicts, the launchers and finding `code.cmd` in versioned VS Code installs
- Fixed settings of the diff and merge viewers and the pending review state that could be lost when VS Code stored two values in quick succession

## 0.3.0

- Diff viewer: two side-by-side editors that scroll together with curved bands between the changes, Synchronize Scrolling, highlight words / lines / split changes / characters / none, ignore whitespace and empty lines or formatting, soft wraps, line numbers and white spaces on demand, Annotate with Git Blame, Open in New Window, commit details for history diffs, a Diff Settings menu
- Three-way merge window rebuilt with three linked panes and bands to the result, ignore whitespace, highlight modes and soft wraps
- Change popup in the editor gutter: Rollback Lines, Show Diff, Copy and Move to Another Changelist
- Partial changelists follow edits: new changes go to the active changelist, edited chunks keep theirs
- Git log: all repositories in one log with root names, diff preview, view options grouped as in JetBrains (Show, Highlight, Graph Options), long edges with arrows, first parent, no merges, sort by date or topologically, highlight of not cherry-picked commits
- Branches popup: Group by Prefix folders, worktrees, Checkout and Update, Checkout in New Worktree
- Restore workspace on branch switching (`changeline.branches.restoreWorkspace`)
- Clean working tree before update, smart checkout and rebase using stash or shelf (`changeline.saveChanges`)
- Commit message: completion of words and symbols from the changed files, issue links (`changeline.issueNavigation`), wrap when typing reaches the right margin, Generate Commit Message with a VS Code language model
- Commit options: Cleanup (fix all and optimize imports) before commit, Run advanced checks after a commit is done
- Pull and merge requests: pending reviews (Start Review, Submit Review), resolve threads, apply suggestions, mark files as viewed, edit title, description, reviewers, assignees and labels, Ready for Review, review comments in the editor while the branch is checked out

## 0.2.0

- Diff viewer: change markers in the scrollbar (green added, blue modified, gray deleted); clicking a marker jumps to the change
- Fixed line status markers on ignored files such as `.env.local`, which showed every line as added; markers now only appear for files git has in HEAD (or in the index in staging area mode)

## 0.1.1

- Fixed the merge window title on Windows, which showed the full path instead of the file name
- Dialogs from the Commit tool window now open as overlay at the default sidebar width instead of falling back to an editor tab

## 0.1.0

First release.

- Commit tool window: changelists, include checkboxes, partial commits per chunk, staging area mode, amend, message history and inspections, commit options, Commit and Push
- Git log with commit graph, branches pane, filters, details, full commit / file / branch context menus
- Branches popup with favorites, recent branches and all branch actions; smart checkout / merge
- Update Project, Pull, Fetch, Push dialog (force with lease, protected branches, rejected push handling)
- JetBrains-style diff viewer with chunk rollback, partial commit checkboxes and stage/unstage per chunk
- Conflicts dialog and three-way merge window
- Interactive rebase dialog, reword, fixup, squash, drop, undo commit
- Shelf with three-way unshelve, stash view and dialogs
- Annotate with Git Blame, file history, history for selection, compare with revision / branch
- Status bar branch widget, VCS operations popup, Git console, credential prompts
- Dialogs as modal overlay in the Git log and the Commit tool window; single-field dialogs as quick input
- English and German user interface
