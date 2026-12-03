# JetBrains parity audit

Changeline aims at the Git workflow of JetBrains IDEs. This audit compared every page of the **Version control** section of the IntelliJ IDEA help (2026.3) with the code of Changeline: the Git, GitHub and GitLab chapters, the version control settings and the Version Control tool window, plus the pages of the Diff Viewer and of the command-line diff and merge tools.

Method: each page was read in full. Every action, menu item, button, dialog field, option, setting, keyboard shortcut and described behavior was listed and looked up in the code (not in this documentation). Each feature was found implemented, impossible because of a limit of VS Code, or out of scope (other version control systems such as SVN and Perforce, IDE-only features, or features VS Code itself provides). Everything found partly or not implemented was then implemented and tested. Audit: 2026-12-03.

## Result

| | Features |
| --- | --- |
| Checked | 1659 |
| Implemented before the audit | 1282 |
| Implemented after the audit | 211 |
| **Implemented** | **1493** |
| Not possible in VS Code | 24 |
| Out of scope | 142 |

Three features first judged impossible got a workaround: Ctrl+Alt+A in the Explorer reads the Explorer selection through its Copy Path command and restores the clipboard; Create Gist from Git Console uses Changeline's own buffer of the console; Ctrl+D in the Explorer reads the selection like Ctrl+Alt+A.

## Pages

### Version control (general)

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [Version control](https://www.jetbrains.com/help/idea/version-control-integration.html) | 4 | 4 |  |  |
| [Version control integration support](https://www.jetbrains.com/help/idea/enabling-version-control.html) | 15 | 11 |  | 4 |
| [Main version control shortcuts](https://www.jetbrains.com/help/idea/main-version-control-shortcuts.html) | 11 | 11 |  |  |

### Git

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [Git (index page)](https://www.jetbrains.com/help/idea/using-git-integration.html) | 15 | 15 |  |  |
| [Tutorial: Getting started with Git](https://www.jetbrains.com/help/idea/working-with-git-tutorial.html) | 53 | 50 |  | 3 |
| [Set up a Git repository](https://www.jetbrains.com/help/idea/set-up-a-git-repository.html) | 36 | 30 | 1 | 5 |
| [Add files to Git and track changes](https://www.jetbrains.com/help/idea/adding-files-to-version-control.html) | 49 | 40 |  | 9 |
| [Sync with a remote Git repository (fetch, pull, update)](https://www.jetbrains.com/help/idea/sync-with-a-remote-repository.html) | 29 | 28 | 1 |  |
| [Commit and push changes to Git repository](https://www.jetbrains.com/help/idea/commit-and-push-changes.html) | 83 | 78 | 2 | 3 |
| [Merge, rebase, or cherry-pick to apply changes](https://www.jetbrains.com/help/idea/apply-changes-from-one-branch-to-another.html) | 58 | 58 |  |  |
| [Manage Git branches](https://www.jetbrains.com/help/idea/manage-branches.html) | 53 | 51 | 2 |  |
| [Use Git worktrees](https://www.jetbrains.com/help/idea/use-git-worktrees.html) | 52 | 46 | 2 | 4 |
| [Sign commits with GPG keys](https://www.jetbrains.com/help/idea/set-up-GPG-commit-signing.html) | 16 | 5 |  | 11 |
| [Compare file and folder versions using Diff viewer](https://www.jetbrains.com/help/idea/comparing-file-versions.html) | 32 | 32 |  |  |
| [Investigate changes in Git repository](https://www.jetbrains.com/help/idea/investigate-changes.html) | 63 | 61 | 2 |  |
| [Resolve Git conflicts](https://www.jetbrains.com/help/idea/resolve-conflicts.html) | 28 | 28 |  |  |
| [Group changes into changelists](https://www.jetbrains.com/help/idea/managing-changelists.html) | 18 | 18 |  |  |
| [Shelve or stash changes](https://www.jetbrains.com/help/idea/shelving-and-unshelving-changes.html) | 60 | 58 | 1 | 1 |
| [Use patches](https://www.jetbrains.com/help/idea/using-patches.html) | 29 | 28 | 1 |  |
| [Undo changes in Git repository](https://www.jetbrains.com/help/idea/undo-changes.html) | 32 | 32 |  |  |
| [Use tags to mark specific Git commits](https://www.jetbrains.com/help/idea/use-tags-to-mark-specific-commits.html) | 32 | 32 |  |  |
| [Edit Git project history](https://www.jetbrains.com/help/idea/edit-project-history.html) | 24 | 24 |  |  |
| [Git integration with issue trackers](https://www.jetbrains.com/help/idea/handling-issues.html) | 9 | 9 |  |  |

### GitHub

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [GitHub](https://www.jetbrains.com/help/idea/github.html) | 6 | 5 |  | 1 |
| [Set up a GitHub account](https://www.jetbrains.com/help/idea/set-up-a-github-account.html) | 16 | 16 |  |  |
| [Manage projects hosted on GitHub](https://www.jetbrains.com/help/idea/manage-projects-hosted-on-github.html) | 24 | 24 |  |  |
| [Create and merge GitHub pull requests](https://www.jetbrains.com/help/idea/create-and-merge-github-pull-requests.html) | 45 | 45 |  |  |
| [Review incoming GitHub pull requests](https://www.jetbrains.com/help/idea/work-with-github-pull-requests.html) | 53 | 51 | 2 |  |
| [Fork GitHub projects](https://www.jetbrains.com/help/idea/fork-github-projects.html) | 12 | 11 |  | 1 |
| [Share code with GitHub gists](https://www.jetbrains.com/help/idea/share-code-with-gists.html) | 7 | 6 | 1 |  |
| [GitHub Actions](https://www.jetbrains.com/help/idea/github-actions.html) | 17 | 2 |  | 15 |

### GitLab

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [GitLab](https://www.jetbrains.com/help/idea/gitlab.html) | 4 | 4 |  |  |
| [Set up a GitLab account](https://www.jetbrains.com/help/idea/set-up-a-gitlab-account.html) | 12 | 11 |  | 1 |
| [Manage projects hosted on GitLab](https://www.jetbrains.com/help/idea/clone-gitlab-project.html) | 19 | 19 |  |  |
| [Create and merge GitLab merge requests](https://www.jetbrains.com/help/idea/create-and-merge-gitlab-merge-requests.html) | 41 | 41 |  |  |
| [Review incoming GitLab merge requests](https://www.jetbrains.com/help/idea/work-with-gitlab-merge-requests.html) | 54 | 52 | 2 |  |
| [Share code with GitLab snippets](https://www.jetbrains.com/help/idea/share-code-with-gitlab-snippets.html) | 19 | 19 |  |  |
| [GitLab CI/CD](https://www.jetbrains.com/help/idea/gitlab-ci-cd.html) | 12 | 0 |  | 12 |

### Version control settings

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [Changelists (settings page)](https://www.jetbrains.com/help/idea/settings-version-control-changelist-conflicts.html) | 13 | 12 | 1 |  |
| [Commit (settings page)](https://www.jetbrains.com/help/idea/commit-dialog.html) | 12 | 12 |  |  |
| [Directory Mappings (settings page)](https://www.jetbrains.com/help/idea/settings-version-control-directory-mappings.html) | 8 | 7 |  | 1 |
| [Confirmation (settings page)](https://www.jetbrains.com/help/idea/settings-version-control-confirmation.html) | 21 | 17 |  | 4 |
| [Log (Settings › Version Control › Git › Log)](https://www.jetbrains.com/help/idea/settings-version-control-log.html) | 18 | 18 |  |  |
| [Git (settings)](https://www.jetbrains.com/help/idea/settings-version-control-git.html) | 22 | 21 |  | 1 |
| [GitHub (settings page)](https://www.jetbrains.com/help/idea/settings-version-control-github.html) | 6 | 6 |  |  |
| [GitLab (settings page)](https://www.jetbrains.com/help/idea/settings-version-control-gitlab.html) | 3 | 3 |  |  |

### Version Control tool window

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [Version Control window](https://www.jetbrains.com/help/idea/version-control-tool-window.html) | 12 | 6 | 1 | 5 |
| [Log tab](https://www.jetbrains.com/help/idea/log-tab.html) | 121 | 121 |  |  |
| [Console tab](https://www.jetbrains.com/help/idea/version-control-tool-window-console-tab.html) | 10 | 4 | 3 | 3 |
| [History tab](https://www.jetbrains.com/help/idea/version-control-tool-window-history-tab.html) | 15 | 15 |  |  |
| [Update Info tab](https://www.jetbrains.com/help/idea/version-control-tool-window-update-info-tab.html) | 51 | 51 |  |  |
| [Repository and Incoming tabs](https://www.jetbrains.com/help/idea/version-control-tool-window-repository-and-incoming-tabs.html) | 41 | 0 |  | 41 |
| [Integrate to branch info view](https://www.jetbrains.com/help/idea/version-control-tool-window-integrate-to-branch-info-view.html) | 10 | 0 |  | 10 |

### Diff and merge

| Page | Features | Implemented | Not possible in VS Code | Out of scope |
| --- | --- | --- | --- | --- |
| [Compare files, folders, and text sources](https://www.jetbrains.com/help/idea/comparing-files-and-folders.html) | 34 | 31 | 1 | 2 |
| [Diff Viewer for files](https://www.jetbrains.com/help/idea/differences-viewer.html) | 44 | 43 | 1 |  |
| [Diff Viewer for folders](https://www.jetbrains.com/help/idea/differences-viewer-for-folders.html) | 43 | 41 |  | 2 |
| [Diff & Merge](https://www.jetbrains.com/help/idea/settings-tools-diff-and-merge.html) | 4 | 4 |  |  |
| [External Diff Tools](https://www.jetbrains.com/help/idea/settings-tools-external-diff-tools.html) | 9 | 9 |  |  |
| [Compare files from the command line](https://www.jetbrains.com/help/idea/command-line-differences-viewer.html) | 5 | 5 |  |  |
| [Merge files from the command line](https://www.jetbrains.com/help/idea/command-line-merge-tool.html) | 5 | 5 |  |  |
| [Use IntelliJ IDEA as default command-line merge tool](https://www.jetbrains.com/help/idea/tutorial-use-idea-as-default-command-line-merge-tool.html) | 10 | 7 |  | 3 |

## Not possible in VS Code

- **KeePass (master password, database location, import)** (Set up a Git repository): VS Code picks the SecretStorage backend. Extensions can't switch it to a KeePass database
- **Update a recent project from the Home screen without opening it** (Sync with a remote Git repository (fetch, pull, update)): No public API reaches the Welcome page or the recently opened list, so a closed folder can't get actions
- **Options › View Mode › Window** (Commit and push changes to Git repository): Views cannot be detached into windows; only editors can (the modal commit dialog tab can be moved to a new window)
- **Options › View Mode › Float** (Commit and push changes to Git repository): Same; no always-on-top floating views
- **Home screen: Version Control popup for a recent project (update, branches, worktrees; trust; spinner; no commit)** (Manage Git branches): No public API reaches the Welcome page or the recently opened list
- **Restore workspace: the current run configuration** (Manage Git branches): VS Code has no API to select a launch configuration without starting a debug session
- **Home screen: New Worktree / Create Worktree without opening the project** (Use Git worktrees): No public API reaches the Welcome page or the recently opened list
- **Double-click the worktree or select it and press Enter** (Use Git worktrees): Enter works. TreeView has no double-click event
- **Click the annotation → commit in the Log tab** (Investigate changes in Git repository): Annotations are before text decorations; the editor API delivers no click events for decorations. Same target via *Show in Git Log* in the hover and the gutter context menu
- **Hide code author via right-click on the hint** (Investigate changes in Git repository): CodeLenses and decorations have no context-menu contribution point
- **Ctrl-drag: copy to Commit tab but keep in the shelf** (Shelve or stash changes): TreeDragAndDropController.handleDrop gets no modifier-key state; removal is governed by changeline.shelf.removeAfterUnshelve instead
- **Drag a file or email attachment to any place in the editor** (Use patches): Files dropped on the editor area are opened as editors; DocumentDropEditProvider only handles Shift-drops into a text editor and inserts text. Changeline accepts drops on Local Changes and offers Apply Patch in the editor/explorer context menu of.patch/.diff files
- **White dot on the Pull Requests tool window icon** (Review incoming GitHub pull requests): Shown as a numeric view badge. vscode.ViewBadge.value accepts only a number; a plain dot or indicator is not possible
- **Clicking the pink markers shows the original code** (Review incoming GitHub pull requests): Shown as a hover on the marked lines. Extensions get no click events for gutter decorations (gutterIconPath only displays)
- **Right-click console output (run, debug, test) › Create Gist** (Share code with GitHub gists): Extensions cannot read the Output panel of other channels, the Debug Console or test output, and those views have no context menu contribution that passes their text. The terminal (terminal/context) has no stable API for its buffer or selection (Terminal.selection is the proposed terminalSelection API). FEATURES.md "Left out" lists this
- **A white dot marks the GitLab tool window when changes need attention** (Review incoming GitLab merge requests): ViewBadge has only a numeric value; Changeline shows the number of unseen open requests (listed in FEATURES.md "Left out")
- **Clicking the pink markers shows a popup with the original code** (Review incoming GitLab merge requests): Extensions get no click events on gutter decorations (TextEditorDecorationType has no command / click handler); the original code is shown as the decoration hover
- **Highlight files with changelist conflicts: yellow stripe on top of the file with Move / Switch / Ignore** (Changelists (settings page)): Extensions cannot add an editor notification bar; a notification with the same three actions is used
- **Title bar context menu: viewing mode (float / window / undock)** (Version Control window): VS Code views cannot float (FEATURES.md *Left out*)
- **Context: Compare with Clipboard** (Console tab): No menu contribution point for the Output view and its selection is not readable by extensions; native workaround: *Open Output in Editor*, then *Compare Active File with Clipboard*
- **Context: Fold Lines Like This** (Console tab): Output folding is not configurable by extensions; the native Output filter box / log level hides lines instead
- **Context: Copy URL** (Console tab): No Output context-menu contribution; the Output view detects links natively
- **Drag files into the blank diff panels** (Compare files, folders, and text sources): Blank diff is VS Code's diff editor; files dropped on the editor area are opened as editors by the workbench, the drop cannot be routed into a diff side (FEATURES.md "Left out")
- **Full editor with code completion, live templates** (Diff Viewer for files): A webview cannot host a VS Code text editor with language services; the inline editor is a textarea overlay. Full editing via *Open in VS Code Diff Editor*

## Out of scope

### Version control integration support

- IDE-level VCS integration through bundled plugins enabled by default: IDE plugin model; in VS Code the extension itself is the integration (enable/disable is native extension management)
- Ask to share project settings files via VCS (Always Add): Concerns JetBrains.idea project files (IDE project model)
- VCS list shows only VCSs whose plugins are enabled: Git is the only VCS
- Change VCS association (click VCS column, pick another VCS): Only Git exists

### Tutorial: Getting started with Git

- New Project wizard (Empty Project, name, location): IDE project model; VS Code opens folders
- New File or Directory (Alt+Insert): VS Code Explorer "New File"
- Local History for projects not under Git: VS Code's built-in Local History (Timeline view)

### Set up a Git repository

- Git from WSL2: search WSL when Git isn't installed on Windows; \\wsl$ projects use WSL Git: VS Code's WSL remote runs the workspace extension inside WSL with WSL's git. findGit has no WSL fallback of its own
- Trust Project / Preview in Safe Mode: VS Code Workspace Trust
- Choose the project configuration (Maven, Gradle, Eclipse): IDE project model
- Share project settings files through VCS (Always Add): .idea project files
- Create.gitignore with New \ | File: VS Code Explorer New File

### Add files to Git and track changes

- Status: Deleted from file system: Locally deleted but unscheduled: an SVN/Perforce state; Git reports such files as deleted
- Status: Hijacked: Perforce, ClearCase, VSS
- Status: Merged: Update status of centralized VCSs; Git changes show as Modified
- Status: Merged with property conflicts: SVN properties
- Status: Merged with text and property conflicts: SVN properties
- Status: Obsolete: CVS/SVN state
- Status: Switched: SVN
- Delete a file in the Project tool window (Delete / context menu): VS Code Explorer delete (native)
- Safe delete option, Usages Detected dialog: IDE refactoring

### Commit and push changes to Git repository

- After Commit: Upload files to (server or group, None, Browse): Deployment
- After Commit: Always use selected server or group of servers: Deployment
- Advanced: Enable Commit tool window (off: Commit becomes a tab of the Git tool window): VS Code natively moves views between containers (drag or View: Move View into the Git panel)

### Use Git worktrees

- Suggestions skip a committed workspace.xml and.iml files: IDE project files. Changeline suggests.env and.vscode files
- Adjust absolute paths in.idea /.run files; remove ProjectId: IDE project files
- Worktree listed in Recent Projects / project widget: VS Code File → Open Recent
- Troubleshooting: duplicated ProjectId: IDE project files

### Sign commits with GPG keys

- Windows: Git for Windows GPG, gpgconf / pinentry checks: OS toolchain setup
- Windows: Gpg4Win, git config gpg.program: OS setup
- macOS: GPGTools or Homebrew gnupg + pinentry-mac: OS setup
- Linux: gnupg2, gnupg-agent, GUI pinentry: OS setup
- Keys on a smartcard (YubiKey): OS / hardware setup
- Import keys (gpg --import): gpg CLI
- Generate keys (gpg --full-generate-key; RSA 4096, 1 year, user ID, passphrase): gpg CLI
- Verify keys (gpg --list-keys): gpg CLI
- Restart the IDE to pick up the environment: IDE process environment
- macOS: "fatal: failed to write commit object" troubleshooting: external troubleshooting article
- Add the public key to GitHub / Space / GitLab / Bitbucket: done on the hosting website (JetBrains only links instructions)

### Shelve or stash changes

- Group By: module: IDE project model (modules)

### GitHub

- Tutorial: Getting started with Git: A documentation tutorial, not a product feature

### Fork GitHub projects

- Create a fork (fork button on GitHub): Done on github.com. The IDE has no action for it either

### GitHub Actions

- Recognizes GitHub YAML files (.github/workflows,.github/actions): A language feature. In VS Code it comes from GitHub's "GitHub Actions" extension (language server) and the YAML extension with SchemaStore
- Enable the GitHub plugin (Settings › Plugins): VS Code's Extensions view enables and disables extensions natively
- Advanced Settings › GitHub actions authoring support: IDE setting for the language support above
- Syntax highlighting (Color Scheme › YAML): VS Code's built-in YAML grammar and themes
- Inspections: cyclic or undefined job dependencies, invalid parameters or library calls, undefined action or file references, undefined parameters; Editor › Inspections › GitHub actions: Language validation (GitHub Actions extension)
- Completion of contexts github.*, env.*, steps.*, inputs.*: Language feature (GitHub Actions extension)
- Job dependency completion for needs and runs-on: Language feature
- YAML structure suggestions: Schema completion (YAML extension or GitHub Actions extension)
- Completion of action parameters, names and versions: Language feature
- CRON validation and completion: Language feature
- Docker image and tag suggestions: Language feature
- JavaScript file path completion: Language feature
- Branding support in action.yml: Language feature
- Code navigation: Language feature
- Quick documentation (Ctrl+Q): Hover documentation of the language server

### Set up a GitLab account

- Define CI/CD jobs in a GitLab configuration file: .gitlab-ci.yml language support, see gitlab-ci-cd section

### GitLab CI/CD

- Recognizes .gitlab-ci.yml and offers coding assistance: Language support for a YAML dialect; in VS Code provided by the YAML language server (Red Hat YAML + SchemaStore gitlab-ci schema) or GitLab's own extension. Changeline contributes nothing here (no yamlValidation / grammar)
- Enable the GitLab plugin (Settings › Plugins): VS Code's Extensions view enables / disables extensions natively
- Syntax highlighting: YAML, CI/CD variable expressions, Shell script injections; color scheme settings: YAML highlighting is built into VS Code; colors via editor.tokenColorCustomizations; expression / shell injection grammars are language features
- Inspections: duplicated job usage, undefined jobs, undefined stages: Language feature (diagnostics)
- Code completion for syntax, keywords and CI/CD variables: Language feature
- Code navigation between stage / job declarations and usages: Language feature
- Quick documentation with links to the GitLab CI reference: Language feature (hover)
- Find usages of stage and job symbols: Language feature
- Rename refactoring of stage and job symbols: Language feature
- Shell script injection in before_script / script / after_script; Switch shell script injection intention: Language injection is an IDE language feature
- Troubleshooting: JSON Schema widget, select gitlab-ci: Schema selection belongs to the YAML language server
- Download the schema and add a custom JSON schema mapping: VS Code: json.schemas (native, JSON) / yaml.schemas (YAML extension)

### Directory Mappings (settings page)

- VCS column (only VCSs with enabled plugins): Git only

### Confirmation (settings page)

- Show options before: Checkout: Subversion only
- Prompt to unlock read-only files: Perforce / Subversion
- Check for conflicts with the server every N minutes: SVN/Perforce server state; the Git counterpart "Check remote for incoming changes" is changeline.update.checkIncoming
- Highlight modified lines in error stripe on the scrollbar: VS Code's scm.diffDecorations (all / gutter / overview) controls the overview ruler of quick diff natively

### Git (settings)

- WSL2 Git fallback and \\wsl$ projects: VS Code's WSL remote runs the extension inside WSL

### Version Control window

- Integrate to branch info view: SVN/Perforce integration only
- Repository and Incoming tabs: Non-distributed VCSs only (not Git, per the Repository/Incoming page)
- Title bar context menu: move to another bar, resize, hide: Native VS Code: drag views between sidebar / panel / secondary sidebar, *Hide* in the view context menu, panel resize / maximize
- Hide tool window (Shift+Escape): Native *View: Close Panel* / *Toggle Panel* (Ctrl/Cmd+J); generic IDE shortcut, not part of the Git keymap
- Hide all tool windows (Ctrl+Shift+F12): Native *View: Toggle Maximized Editor Group* / close sidebar and panel

### Console tab

- Toolbar: Use Soft Wraps: Native *View: Toggle Word Wrap* (Alt+Z) in the Output view
- Toolbar: Scroll to the end: Native Output auto scrolling (*Turn Auto Scrolling On/Off*), Ctrl+End
- Toolbar / context: Clear All: Native *Clear Output* button and context menu

### Repository and Incoming tabs

- Repository tab (history cache of the VCS roots): Non-distributed VCS only
- Incoming tab (others' commits not checked out): Non-distributed VCS only
- Changelists pane: Non-distributed VCS only
- Issue links in committed changelists: Non-distributed VCS only
- Refresh (Ctrl+F5): Non-distributed VCS only
- Show Details (Ctrl+Q): Non-distributed VCS only
- Create Patch: Non-distributed VCS only
- Revert Changes (reverse patch, Select Target Changelist): Non-distributed VCS only
- Clear (history cache): Non-distributed VCS only
- Edit Revision Comment: Non-distributed VCS only
- Update Project (Ctrl+T): Non-distributed VCS only
- Expand All / Collapse All: Non-distributed VCS only
- Copy (Ctrl+C) commit message: Non-distributed VCS only
- Help (F1): IDE-only
- Highlight Integrated: SVN 1.5+ only
- Filter by User / Structure / Client / None: Non-distributed VCS only
- Group by Date / User / Client: Non-distributed VCS only
- Search with saved patterns: Non-distributed VCS only
- Changed Files: Show Diff (Ctrl+D): Non-distributed VCS only
- Changed Files: Show Diff with Local: Non-distributed VCS only
- Changed Files: Edit Source (F4): Non-distributed VCS only
- Changed Files: Open Repository Version: Non-distributed VCS only
- Changed Files: Revert Selected Changes: Non-distributed VCS only
- Changed Files: Integrate to Branch: SVN only
- Changed Files: Compare Subversion Properties: SVN only
- Changed Files: Show History: Non-distributed VCS only
- Changed Files: Group by Directory (Ctrl+Alt+P): Non-distributed VCS only
- Changed Files: Expand All / Collapse All: Non-distributed VCS only
- Merge Info: From (source branch URL): SVN 1.5+ only
- Merge Info: To (Select Branch, Configure Working Copy Paths): SVN 1.5+ only
- Merge Info: several branch pairs: SVN 1.5+ only
- Merge Info: Highlight Integrated: SVN 1.5+ only
- Merge Info: Integrate To Branch: SVN 1.5+ only
- Merge Info: Undo Integrate To Branch: SVN 1.5+ only
- Merge Info: Mark As Merged: SVN 1.5+ only
- Merge Info: Mark As Not Merged: SVN 1.5+ only
- Merge Info: Filter Out Integrated: SVN 1.5+ only
- Merge Info: Filter Out Not Integrated: SVN 1.5+ only
- Merge Info: Filter Out Others: SVN 1.5+ only
- Merge Info: Show Working Copies: SVN 1.5+ only
- Merge Info: Refresh: SVN 1.5+ only

### Integrate to branch info view

- View after an integration with *Run status after update*: SVN/Perforce integration
- Node: Modified: SVN/Perforce integration
- Node: Merged: SVN/Perforce integration
- Node: Not in repository: SVN/Perforce integration
- Node: Locally added: SVN/Perforce integration
- Group by package: SVN/Perforce integration (packages are IDE-only)
- Expand All (Ctrl+NumPad +): SVN/Perforce integration
- Collapse All (Ctrl+NumPad -): SVN/Perforce integration
- Close: SVN/Perforce integration
- Help (F1): IDE-only

### Compare files, folders, and text sources

- Swap sides in the blank diff: native VS Code diff editor (its *Swap Left and Right Editor Side* command)
- Compare database objects: IDE database tooling

### Diff Viewer for folders

- Remote folder and its local version: deployment servers
- Hide excluded files: local-remote (deployment) folders only

### Use IntelliJ IDEA as default command-line merge tool

- Prerequisite: install Git: not an IDE feature
- keepBackup = false (no .orig file): Git's own mergetool option, independent of the tool
- Tutorial steps with the Git CLI (create branches, git merge feature1, cat the result): plain Git / shell
