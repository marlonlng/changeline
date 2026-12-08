# JetBrains parity audit

Changeline aims at the Git workflow of JetBrains IDEs. This audit compared every page of the **Version control** section of the IntelliJ IDEA help (2026.3) with the code of Changeline: the Git, GitHub and GitLab chapters, the version control settings and the Version Control tool window, plus the pages of the Diff Viewer and of the command-line diff and merge tools.

Method: each page was read in full. Every action, menu item, button, dialog field, option, setting, keyboard shortcut and described behavior was listed and looked up in the code (not in this documentation). Each feature was found implemented, impossible because of a limit of VS Code, or out of scope (other version control systems such as SVN and Perforce, IDE-only features, or features VS Code itself provides). Everything found partly or not implemented was then implemented and tested; a second pass checked each of these features again in the final code and named the test that covers it (see the evidence at the end). Audit: 2026-12-03, verification: 2026-12-07.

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

## Fixed during the verification

The second pass also found behavior that the feature list did not show; it was fixed and tested as well:

| Finding | Test |
| --- | --- |
| Key presses in a webview also reach VS Code's own keybindings: Ctrl+Tab opened the editor switcher, F1 the Command Palette, F4 the next search result, Cmd/Ctrl+F the Find widget, Ctrl+F5 Run Without Debugging. Changeline now consumes these keys while its window is active (also Shift+Cmd/Ctrl+D, Alt+Left/Right, Ctrl+Q, Ctrl+O, Ctrl+M). | ui (real key and mouse events): 'real keys: Ctrl+Tab in the folder diff and Ctrl+Shift+Tab in the diff viewer switch panes without the editor switcher of VS Code', 'real keys: F1 and Shift+Cmd/Ctrl+D in the diff viewer, Cmd/Ctrl+F and Ctrl+F5 in a log tab stay in Changeline'; both fail without the bindings |
| The three-side viewer of the blank diff was read-only; every side can now be typed into and the comparison follows | ui 'blank diff in the three-side viewer: every side can be typed into and the comparison follows' |
| A command-line merge with an empty output file made the whole file one conflict; it is now a two-way merge | unit 'two-way merge without a base: only the lines that differ are a conflict'; suite 'command line: …' |
| The Windows launchers (.cmd wrapper and PowerShell script) were only checked as generated text | unit 'Windows launchers run: …' runs them on Windows (CI job windows-latest) and wherever PowerShell is installed; it is skipped on a Mac without PowerShell |
| A chunk moved to another changelist went back to the active changelist when the file watcher brought an older chunk layout afterwards (seen on Windows, where watcher events come late); an explicit move now wins | suite 'partial changelists: a chunk moved to another changelist stays there when a late refresh brings an older chunk layout' |
| The PowerShell launcher passed the link to code.cmd without quotes, so cmd.exe cut it at the first & and only the done file reached VS Code; it now calls cmd.exe with the link in quotes | unit 'Windows launchers run: …' (CI job windows-latest) |
| Two diff settings changed in quick succession could lose the newer one: VS Code sends every stored value back to the extension host and replaces its copy, so the echo of the earlier write undid the newer value (seen on the macOS runner, where all later diffs then ignored formatting); the newest value is now kept and written again until the store returns it | suite 'global state: a newer value of the diff settings survives the echo of an earlier write'; ui 'diff viewer: Show Diff in the change popup …' |
| Review Mode could throw when the request ended while the markers of an editor were computed | Review Mode tests in suite |

## Evidence for the features implemented after the audit

After the implementation was merged, each of these 208 features was looked up again in the final code, and the test that exercises it was named: unit and integration tests in `src/test/unit` and `src/test/integration`, end-to-end tests through commands in `src/test/e2e/suite.ts` (suite) and in the real UI in `src/test/e2e/ui.ts` (ui).

### Version control integration support

| Feature | Test |
| --- | --- |
| Settings › Version Control › Directory Mappings: list of directories and their VCS | suite directory mappings: unregistered root notification, Add, Remove, None and invalid roots; configurable VCS operations popup; unit directory mappings: entries relative to the first workspace folder or absolute |
| Add → Add VCS Directory Mapping dialog (Directory path or Browse, VCS, OK) | suite directory mappings: unregistered root notification, … (Add maps the chosen folder) |
| Scan for Git repositories not controlled by the IDE and notify | suite directory mappings: unregistered root notification, … |
| Add roots link in the notification | suite directory mappings: unregistered root notification, … (repository at mapdeep/a/b/repo registered, setting = ['mapdeep/a/b/repo']) |
| Unregistered roots shown grey in the settings page, added from there | suite directory mappings: unregistered root notification, … checks that the root is listed. The "Add Root" action on that row is not clicked in the test; it calls the same addRoots that the notification test runs |
| Ignore link (no more notifications, notified again for new repositories) | suite directory mappings: unregistered root notification, … ("Ignore remembers the root", "an ignored root is not offered again") |
| Select None to disable VCS integration for a directory | suite directory mappings: unregistered root notification, … (None / Use Git Again) |

### Main version control shortcuts

| Feature | Test |
| --- | --- |
| List of VCS Operations popup commands is configurable (Menus and Toolbars) | suite directory mappings: unregistered root notification, Add, Remove, None and invalid roots; configurable VCS operations popup |
| Rollback Ctrl+Alt+Z (in the editor: changed lines at the caret, else the file) | suite parity: Commit this Change asks for the message inline with Amend; Move Lines to Another Changelist and Rollback Lines at the caret; unit chunksAtLines: the changes touching the caret or the selection; deletions touch the lines next to them |

### Add files to Git and track changes

| Feature | Test |
| --- | --- |
| Customize line status colors (whitespace-only and staged markers) | suite parity: gutter colors from the color customizations, added and modified files of inactive changelists, ignored files in the Explorer; unit customizedColor: the block of the active theme wins over the entry for all themes |
| Status: Added in not active changelist | suite parity: gutter colors from the color customizations, … |
| Status: Ignored (Explorer decorations) | suite parity: gutter colors from the color customizations, … |
| Status: Modified in not active changelist | suite parity: gutter colors from the color customizations, … |

### Commit and push changes to Git repository

| Feature | Test |
| --- | --- |
| Commit message rules on the Version Control › Commit page | unit messageProblems: each inspection can be turned off on its own; ui parity: commit options with Configure for Check TODO, Choose task, Run tool from the tasks; inspections one by one |
| Commit check: Update copyright | suite parity: Update copyright, Check malicious dependencies, Check TODO after the commit, TODO filter, test task and Run tool; unit updateCopyright: adds a notice in the comment syntax of the file, keeps shebang and <?php first, updateCopyright: replaces an existing notice, keeps the first year with $years, leaves other comments alone, inScope: globs with , *, ? and braces; names without a slash match in every folder |
| Commit check: Check malicious dependencies (NPM, PyPI) | suite parity: Update copyright, Check malicious dependencies, …; unit parseDependencies: package.json, requirements*.txt and pyproject.toml, changedDependencies: only new and changed dependencies are checked; integration findMaliciousPackages: one batch query, only MAL advisories count, findMaliciousPackages: fails when the service does not answer properly, so the check can be skipped |
| Run advanced checks after a commit is done (incl. Check TODO; Commit and Push checks first) | suite parity: Update copyright, Check malicious dependencies, Check TODO after the commit, … ("Check TODO does not block…", "1 new TODO item was committed") |
| Advanced check: Check TODO (Configure filter) | suite parity: Update copyright, … TODO filter, …; ui parity: commit options with Configure for Check TODO, Choose task, Run tool from the tasks; inspections one by one |
| Advanced check: Run Configuration (Choose configuration) | same suite and ui tests |
| Move to Another Changelist… from the context menu of a chunk | ui diff viewer parity: commit link, append chevrons with Ctrl, highlighting level, code lens toggle, Disable Editing, context menu, help, F4 at the clicked place (entry in the context menu of a changed line); the move itself runs through moveChunksToChangelist, exercised in suite parity: Commit this Change asks for the message inline with Amend; … |
| Move Lines to Another Changelist… (assignable in Keymap) | suite parity: Commit this Change asks for the message inline with Amend; Move Lines to Another Changelist and Rollback Lines at the caret |
| Split Chunks and Include Selected Lines into Commit (right-click a line) | suite diff viewer parity: HEAD commit above the left pane, caret for F4, read-only files, Disable editing, line separators, selected lines, help; ui diff viewer parity: commit link, …, context menu, … |
| Commit selected changes from the editor: gutter marker → message field → Commit this change | suite parity: Commit this Change asks for the message inline with Amend; … |
| Amend in the inline commit field | suite parity: Commit this Change asks for the message inline with Amend; … |
| Diff Viewer Settings › Show Diff in Separate Window | suite Show Diff in Separate Window moves new diffs into a window of their own |
| Advanced: Open Diff as Editor Tab (clear → separate window) | suite Show Diff in Separate Window moves new diffs into a window of their own |
| Click the repository/remote to change it, or Define remote for a new one | ui push dialog: file toolbar, Show Diff with Ctrl+D and the context menu, Edit Source, Edit and Define Remote |
| Select a commit: its changes on the right; toolbar buttons to examine the commit | ui push dialog: file toolbar, Show Diff with Ctrl+D and the context menu, … |
| Enter on a file switches to editing mode | ui: 'push dialog: file toolbar, Show Diff with Ctrl+D and the context menu, Edit Source, Edit and Define Remote' |

### Commit (settings page)

| Feature | Test |
| --- | --- |
| Commit message inspections (select the inspections to apply) | unit messageProblems: each inspection can be turned off on its own; ui parity: commit options with Configure for Check TODO, Choose task, Run tool from the tasks; inspections one by one |
| Commit check: Update copyright | same as above |
| Commit check: Check malicious dependencies | same as above |
| Advanced check: Check TODO (<filter name>), Configure | ui parity: commit options with Configure for Check TODO, … (asserts "Check TODO (HACK)"); suite parity: Update copyright, … TODO filter, … |
| Advanced check: Run tool (pick an external tool) | ui parity: commit options with Configure for Check TODO, Choose task, Run tool from the tasks; …; suite parity: Update copyright, … test task and Run tool |
| Run advanced checks after a commit is done | suite parity: Update copyright, Check malicious dependencies, Check TODO after the commit, … |

### Changelists (settings page)

| Feature | Test |
| --- | --- |
| Create changelists automatically (Cherry-pick and Revert commit, also a conflicted cherry-pick) | suite parity: changelists created automatically for Revert Commit and a conflicted cherry-pick; Revert Selected Changes asks for the changelist and prepares a commit |
| Unshelve…, Apply patch… and Revert… dialogs offer a target changelist | suite parity: changelists created automatically for Revert Commit and a conflicted cherry-pick; Revert Selected Changes asks for the changelist … |

### Group changes into changelists

| Feature | Test |
| --- | --- |
| New Changelist from the context menu of a file | suite New Changelist moves the selected changes with changelists.moveChangesOnCreate (asserts the menu entry) |
| Selected unversioned files are moved and added if the selection contains a modified file | suite New Changelist moves the selected changes with changelists.moveChangesOnCreate |

### Confirmation (settings page)

| Feature | Test |
| --- | --- |
| Limit history to N rows | ui file history: diff preview on by default and shared by History tabs, All branches, history limit, commits of HEAD rewritable |

### Directory Mappings (settings page)

| Feature | Test |
| --- | --- |
| Directory column: project directories / roots and their mapping | suite directory mappings: unregistered root notification, Add, Remove, None and invalid roots; … |
| Unregistered roots listed grey, added with Add | same suite test (listing checked; the Add Root action calls the tested addRoots) |
| Registered roots without a valid repository marked red | invalid: …) |
| Add button: Add VCS Directory Mapping dialog | suite directory mappings: … |
| Edit button: Edit VCS Directory Mapping | suite directory mappings: … ("Edit changes the directory of a mapping") |
| Remove button | suite directory mappings: … ("Remove deletes the mapping") |

### Shelve or stash changes

| Feature | Test |
| --- | --- |
| Show Differences (Ctrl+D) | ui parity: Shelve Changes dialog shows the diff of the clicked file in its diff pane, Ctrl+D shows the differences; suite parity: Shelve Silently per changelist, Save to Shelf, Unshelve Silently, Restore single files, Stash from Local Changes, diff pane and Ctrl+D of the Shelve dialog |
| Diff pane inside the Shelve dialog | same ui and suite tests |
| Disable editing (editing off by default, enable for last-minute changes) | suite diff viewer parity: HEAD commit above the left pane, caret for F4, read-only files, Disable editing, line separators, selected lines, help; ui diff viewer parity: commit link, …, Disable Editing, … |
| Help (F1) | suite diff viewer parity: HEAD commit above …, help; ui diff viewer parity: commit link, …, help, F4 at the clicked place |
| Shelve Silently (toolbar, Ctrl+Shift+H; changelist name used as shelf name) | suite parity: Shelve Silently per changelist, Save to Shelf, … |
| Save to Shelf (copy to shelf without reverting; Find Action) | suite parity: Shelve Silently per changelist, Save to Shelf, … |
| Unshelve Silently (toolbar, Ctrl+Alt+U) into the active changelist | suite parity: Shelve Silently per changelist, Save to Shelf, Unshelve Silently, … |
| Restore selected files or the shelf | suite parity: Shelve Silently per changelist, …, Restore single files, … |
| Git › Stash Changes in the Commit tool window context menu | suite parity: Shelve Silently per changelist, …, Stash from Local Changes, … (menu entries checked, Stash Silently run from a node) |

### Use patches

| Feature | Test |
| --- | --- |
| Dialog: check the selected changes, enter commit comment (= patch file name), Create Patch | suite parity: Create Patch from Local Changes with files and commit message; Apply Patch with Remove All and Restore Leading Directory, Ctrl+D |
| Right-click a revision in History › Create Patch (only the file) | suite log tabs: another tab keeps the range, the title and all repositories; history of several folders; Create Patch of the history file |
| Show Diff (Ctrl+D) in Apply Patch | suite parity: Create Patch from Local Changes …; Apply Patch …, Ctrl+D |
| Remove All Leading Directories | same suite test |
| Restore Leading Directory (undo the last removal, repeatable) | same suite test |

### Undo changes in Git repository

| Feature | Test |
| --- | --- |
| Branch protected on GitHub is automatically marked protected | suite Git settings: Download Git, forget remembered passwords, protected branches as regular expressions and from GitLab; integration GitHub client: list page with review decisions, create with assignees and labels, checks, protection, reactions, revoke approval, multi-line comment (GitHub protectedBranches()); unit protected branches: regular expressions for the whole name |
| Revert Selected Changes: new commit reversing the chosen changes | suite parity: changelists created automatically for Revert Commit and a conflicted cherry-pick; Revert Selected Changes asks for the changelist and prepares a commit |

### Edit Git project history

| Feature | Test |
| --- | --- |
| Branch protected on GitHub automatically marked protected | suite Git settings: Download Git, …, protected branches as regular expressions and from GitLab |
| Fixup / Squash Into from the History tab | ui file history: diff preview on by default and shared by History tabs, All branches, history limit, commits of HEAD rewritable |

### Use tags to mark specific Git commits

| Feature | Test |
| --- | --- |
| Go To Hash/Branch/Tag icon on the toolbar or Ctrl+F (with completion) | ui log tab: date pattern, current branch, collapse one linear branch, commit details, diff preview at the bottom, Go to, user filter, issue preview, branches pane keys |

### Git integration with issue trackers

| Feature | Test |
| --- | --- |
| Issue Navigation: list of patterns with Issue and Link columns | suite parity: Configure Issue Navigation lists the links, adds JIRA and YouTrack patterns, adds, edits and removes a link with a preview |
| Add JIRA Pattern | same suite test; unit JIRA and YouTrack patterns and the preview of an issue navigation link |
| Add YouTrack Pattern | same suite and unit tests |
| Add Issue Navigation Link dialog (regex and replacement) | suite parity: Configure Issue Navigation …; ui parity: Add Issue Navigation Link dialog previews the links of the example while typing |
| Edit an existing entry | suite parity: Configure Issue Navigation … adds, edits and removes a link … |

### Tutorial: Getting started with Git

| Feature | Test |
| --- | --- |
| Git executable detected; offers to download Git when missing | suite Git settings: Download Git, forget remembered passwords, protected branches as regular expressions and from GitLab |
| Share dialog: Share by (account) | suite: 'GitHub login choice without an account, account choice of Share Project, GitLab project pages and Share on GitLab account (network stubbed)' |
| Push dialog: right-click file › Show Diff or Ctrl+D | ui push dialog: file toolbar, Show Diff with Ctrl+D and the context menu, Edit Source, Edit and Define Remote |

### Set up a Git repository

| Feature | Test |
| --- | --- |
| Offer to download Git when no executable is found | suite: 'Git settings: Download Git, forget remembered passwords, protected branches as regular expressions and from GitLab' |
| Project tool window: Git / Add / Ctrl+Alt+A (Explorer) | suite: 'parity: Add asks to force-add ignored files (Cancel skips only them), from the Explorer and Local Changes; Ctrl+Alt+A in the Explorer' |
| Adding a file listed in .gitignore offers force-add (Cancel skips only the ignored files) | suite: 'parity: Add asks to force-add ignored files (Cancel skips only them), from the Explorer and Local Changes; Ctrl+Alt+A in the Explorer' |
| Edit a remote by clicking its name in the Push dialog (and Define Remote with existing remotes) | ui: 'push dialog: file toolbar, Show Diff with Ctrl+D and the context menu, Edit Source, Edit and Define Remote' |
| Clear stored passwords | suite: 'Git settings: Download Git, forget remembered passwords, protected branches as regular expressions and from GitLab' |

### Sync with a remote Git repository (fetch, pull, update)

| Feature | Test |
| --- | --- |
| Branch checked out in other worktrees: fetch and fast-forward there, in each worktree | suite: 'pull and update: Git root field of the Pull dialog, a branch fast-forwarded in every worktree that has it' |
| Repository drop-down in multi-repository projects (Pull dialog) | suite: 'pull and update: Git root field of the Pull dialog, a branch fast-forwarded in every worktree that has it' |

### Merge, rebase, or cherry-pick to apply changes

| Feature | Test |
| --- | --- |
| On a stop, a notification offers Continue or Abort | ui: 'Rebase dialog with --interactive: autosquash, --update-refs, --onto with old and new base; Abort Rebase after a stop' |
| Git / Rebase with --interactive combined with --onto, another branch, --rebase-merges, --keep-empty, --update-refs, --autosquash (and rebase.autoSquash) | ui: 'Rebase dialog with --interactive: autosquash, --update-refs, --onto with old and new base; Abort Rebase after a stop'; suite: 'Rebase dialog with --interactive and --rebase-merges: the todo list of git as text keeps the merges'; integ: 'interactive rebase: todo of git with --rebase-merges edited as text, --onto, --update-refs' (also --keep-empty); unit: 'autosquash: …' (3 tests) |
| Create changelists automatically when a cherry-pick fails | suite: 'parity: changelists created automatically for Revert Commit and a conflicted cherry-pick; Revert Selected Changes asks for the changelist and prepares a commit' |
| Swap Branches link (Show Diff with Working Tree) | ui: 'compare panel: Show Diff and Ctrl+D for the selected file, Swap Branches for Show Diff with Working Tree' |

### Manage Git branches

| Feature | Test |
| --- | --- |
| Select a branch and press Space to mark it as a favorite (log Branches pane; popup part is a VS Code limit) | ui: 'log tab: date pattern, current branch, collapse one linear branch, commit details, diff preview at the bottom, Go to, user filter, issue preview, branches pane keys' |
| Swap Branches (Show Diff with Working Tree) | ui: 'compare panel: Show Diff and Ctrl+D for the selected file, Swap Branches for Show Diff with Working Tree' |
| Diff icon on the toolbar / Ctrl+D for the selected file (compare panel) | ui: 'compare panel: Show Diff and Ctrl+D for the selected file, Swap Branches for Show Diff with Working Tree' |
| If an operation fails in some repositories, offer to roll it back where it succeeded (New Branch, Rename, Delete, Merge, Rebase, Pull) | suite: 'synchronous branch control: rollback where it succeeded when New Branch, Rename, Delete, Merge, Rebase or Pull fail in a repository' |

### Use Git worktrees

| Feature | Test |
| --- | --- |
| Type a worktree or branch name to find it | suite: 'worktrees: directory in the label, last location remembered, current worktree not locked or deleted, window setting' |
| Main menu Git / New Worktree | suite: 'worktrees: directory in the label, last location remembered, current worktree not locked or deleted, window setting' (asserts the commandPalette entry) |
| Project name and Location (defaults to the last-used location) | suite: 'worktrees: directory in the label, last location remembered, current worktree not locked or deleted, window setting' |
| Copies matching untracked, ignored or staged files; keeps the committed version | integ: '.worktreeinclude: untracked, ignored and staged files are copied, committed ones are not' |
| No file copying or setup script when opening a pull/merge request in a worktree | suite: 'merge requests: base repository choice, offer after a push, delete and restore the head branch, Open in Worktree (GitLab API mock + git server)' |
| Opens in a new or the existing window depending on settings | suite: 'worktrees: directory in the label, last location remembered, current worktree not locked or deleted, window setting' |
| Open Worktree on a branch in the Log tab | suite: 'log branches: In All Repositories with synchronous branch control, Open Worktree of a branch checked out elsewhere' |
| The main worktree and the open worktree can't be locked | suite: 'worktrees: directory in the label, last location remembered, current worktree not locked or deleted, window setting' (uses the main worktree, which is also the current one; the current-but-linked case is covered only through the menu when assertion) |
| The main worktree and the open worktree can't be deleted | same test as above (same caveat) |

### Resolve Git conflicts

| Feature | Test |
| --- | --- |
| Resolve All Simple Conflicts (all files, Conflicts dialog) | ui: 'conflicts dialog: Resolve All Simple Conflicts for every file; after Apply the merge window opens the next conflicting file' |
| Apply Changes: the file closes and the next conflicted file opens | ui: 'conflicts dialog: Resolve All Simple Conflicts for every file; after Apply the merge window opens the next conflicting file' |
| The Diff Viewer shows line-ending differences so you can fix them | suite: 'diff viewer parity: HEAD commit above the left pane, caret for F4, read-only files, Disable editing, line separators, selected lines, help' (asserts the payload {left:'LF', right:'CRLF'}; the badge rendering itself isn't asserted) |

### Git (settings)

| Feature | Test |
| --- | --- |
| Protected branches (regular expressions; shared with the team) | unit: 'protected branches: regular expressions for the whole name', 'protected branches: * wildcards as fallback, invalid expressions do not throw'; suite: 'Git settings: Download Git, forget remembered passwords, protected branches as regular expressions and from GitLab' |
| Use credential helper (choice to override the helpers) | unit: 'Use credential helper off: remote commands run without git credential helpers' (the setting → GitCli wiring isn't exercised by a test) |

### Investigate changes in Git repository

| Feature | Test |
| --- | --- |
| Hover over the stripe shows the root path | ui: 'log: all repositories in one log with a root column' |
| Add (+) opens a new tab with the current filters (All Repositories and Roots filter kept) | ui: 'log: all repositories in one log with a root column'; suite: 'log tabs: another tab keeps the range, the title and all repositories; history of several folders; Create Patch of the history file' |
| Customize date format (log.dateFormat honored, date pattern) | ui: 'log tab: date pattern, current branch, collapse one linear branch, commit details, diff preview at the bottom, Go to, user filter, issue preview, branches pane keys' |
| Compare list: Show Diff (Ctrl+D) | ui: 'compare panel: Show Diff and Ctrl+D for the selected file, Swap Branches for Show Diff with Working Tree' |
| Selecting a revision instantly shows its diff (History preview on by default, remembered) | ui: 'file history: diff preview on by default and shared by History tabs, All branches, history limit, commits of HEAD rewritable' |
| Display all branches in file history | ui: 'file history: diff preview on by default and shared by History tabs, All branches, history limit, commits of HEAD rewritable' |
| History for several directories → one tab filtered by those folders | suite: 'log tabs: another tab keeps the range, the title and all repositories; history of several folders; Create Patch of the history file' |
| Merge without conflicts: message and link to review changes to both parents | ui: 'log: Update Info branch filter, merged without conflicts, changes to each merged commit separately, another log tab' |
| Hidden revisions listed at the top of the editor with a restore link | suite: 'annotate gutter: commands per line, hide and restore a revision, blame options' |

### Log tab

| Feature | Test |
| --- | --- |
| Label colors: yellow current branch head | ui: 'log tab: date pattern, current branch, …, branches pane keys' |
| Commits on the current branch on a light blue background | ui: 'log tab: date pattern, current branch, …, branches pane keys' |
| Multi-repo stripe; hover shows the root path | ui: 'log: all repositories in one log with a root column' |
| User filter: all authors, typed names | ui: 'log tab: date pattern, …, user filter, …'; unit: 'user filter: all authors of the index, the most active first, and of the shortlog' |
| Collapse / expand an individual linear branch by clicking it | unit: 'a single linear branch collapses on its own (clicking it in the graph)'; ui: 'log tab: date pattern, current branch, collapse one linear branch, …' |
| Highlight: Current Branch | ui: 'log tab: date pattern, current branch, …' |
| Go to Hash/Branch/Tag across repositories with color and repository name | ui: 'log: all repositories in one log with a root column' |
| Context: In All Repositories (synchronous branch control) | suite: 'log branches: In All Repositories with synchronous branch control, Open Worktree of a branch checked out elsewhere' |
| View Options: Show Commit Details separately from Changed Files | ui: 'log tab: date pattern, …, commit details, …' |

### Log (Settings › Version Control › Git › Log)

| Feature | Test |
| --- | --- |
| Display changes to each merged commit separately (persistent) | ui: 'log: Update Info branch filter, merged without conflicts, changes to each merged commit separately, another log tab' |
| Show the issue preview on hover after N ms | ui: 'log tab: …, issue preview, …'; unit: 'issue preview: the issue or request an issue link of the hosting points to'; integ: 'GitHub client: list page with review decisions, …' and 'GitLab client: create with assignees, …' (issueInfo asserts) |
| Show the diff preview panel at the bottom or on the right | ui: 'log tab: …, diff preview at the bottom, …' |
| File History: Show the diff preview panel (default, remembered) | ui: 'file history: diff preview on by default and shared by History tabs, …' |

### History tab

| Feature | Test |
| --- | --- |
| Indexing: display of all branches in file history | ui: 'file history: diff preview on by default and shared by History tabs, All branches, …' |

### Update Info tab

| Feature | Test |
| --- | --- |
| Branch filter (branch, favorites, all) in tabs with a revision range | ui: 'log: Update Info branch filter, merged without conflicts, …'; unit: 'Update Info branch filter: the range restricted to the commits reachable from a branch' |
| User filter (all authors) | ui: 'log tab: …, user filter, …' (in a regular log tab); unit: 'user filter: all authors of the index, …' |
| Collapse Linear Branches, also a single branch by clicking it | unit: 'a single linear branch collapses on its own (clicking it in the graph)'; ui: 'log tab: …, collapse one linear branch, …' |
| Highlight: Current Branch (blue background) | ui: 'log tab: date pattern, current branch, …' (regular log tab) |
| Highlight: Non-Picked Commits (needs the Branch filter) | ui: 'log: highlight not cherry-picked commits of a filtered branch' + ui: 'log: Update Info branch filter, …' (no single test combines Non-Picked with an Update Info tab) |
| Open Another Log Tab (+) in log editor tabs, with the current filters and range | ui: 'log: Update Info branch filter, merged without conflicts, changes to each merged commit separately, another log tab'; suite: 'log tabs: another tab keeps the range, the title and all repositories; …' |
| Go to Hash/Branch/Tag: repositories distinguished; Favorites entry | ui: 'log tab: …, Go to, …' (Favorites); ui: 'log: all repositories in one log with a root column' (repositories) |
| View Options: Show Details (commit details separately) | ui: 'log tab: …, commit details, …' |

### Compare file and folder versions using Diff viewer

| Feature | Test |
| --- | --- |
| Hover the commit hash above the left pane → tooltip (message, author, date/time, full hash); click → commit in Log (also for local changes) | suite diff viewer parity: HEAD commit above the left pane, caret for F4, read-only files, Disable editing, line separators, selected lines, help; ui diff viewer parity: commit link, append chevrons with Ctrl, highlighting level, code lens toggle, Disable Editing, context menu, help, F4 at the clicked place (asserts the tooltip contains the message). No test clicks the link.; ui: 'diff viewer parity: commit link, append chevrons with Ctrl, highlighting level, code lens toggle, Disable Editing, context menu, help, F4 at the clicked place' |
| Jump to Source (F4), caret at the same position | suite diff viewer parity: HEAD commit above the left pane, … (line + column); ui diff viewer parity: commit link, … F4 at the clicked place (clicked line) |
| Text editable only on the right / lower line; read-only files cannot be edited | suite diff viewer parity: HEAD commit above the left pane, … (chmod 444 → no editing, no chevrons, editText rejected) |
| Show Diff in Editor Tab / Show Diff in Separate Window (persistent) | suite Show Diff in Separate Window moves new diffs into a window of their own |
| Ignore whitespaces and empty lines (also line splits/joins) | unit/diff diffLines: "ignore whitespaces and empty lines" drops lines split or joined without other changes |
| Ignore imports and formatting (whitespace inside string literals respected) | unit/diff diffLines: "ignore imports and formatting" respects whitespace inside string literals |
| Help (F1) | suite diff viewer parity: HEAD commit above the left pane, …; ui diff viewer parity: commit link, …; ui real keys: F1 and Shift+Cmd/Ctrl+D in the diff viewer, Cmd/Ctrl+F and Ctrl+F5 in a log tab stay in Changeline |

### Compare files, folders, and text sources

| Feature | Test |
| --- | --- |
| Compare active editor with any file (editor tab menu, choose any file) | suite compare files outside the repository are editable; Compare With without a file; blank diff in the three-side viewer |
| Hold Ctrl: chevrons turn into append chevrons | ui diff viewer parity: commit link, append chevrons with Ctrl, … |
| Folder diff from the command line <exe> diff <path_1> <path_2> | suite command line: folders, three files, blank diff, merge without base, exit codes for the launcher, external tool for a file of the folder diff, launchers and Git settings |
| Switch to Three-Side Viewer in the blank diff (three text sources) | suite compare files outside the repository are editable; Compare With without a file; blank diff in the three-side viewer |
| Open the Diff Viewer in a separate window (persistent option) | suite Show Diff in Separate Window moves new diffs into a window of their own |
| Test Diff / Test Three-Side Diff | suite external diff tools: names in the tooltip, chosen by name, Test Diff and Test Three-Side Diff |

### Diff Viewer for files

| Feature | Test |
| --- | --- |
| Changes applied in the viewer are written to the files immediately, also outside a repository | suite compare files outside the repository are editable; Compare With without a file; blank diff in the three-side viewer (Insert, Remove on both sides, typing) |
| Jump to Source (F4), caret at the same position | see first page |
| Editing rules: right pane / lower line, local files only, not read-only files | suite diff viewer parity: HEAD commit above the left pane, … |
| Show Diff in Editor Tab / Show Diff in Separate Window | suite Show Diff in Separate Window moves new diffs into a window of their own |
| Ignore whitespaces and empty lines (incl. line splits/joins) | unit/diff diffLines: "ignore whitespaces and empty lines" drops lines split or joined without other changes |
| Ignore imports and formatting (string-literal whitespace respected) | unit/diff diffLines: "ignore imports and formatting" respects whitespace inside string literals |
| Help (F1) | see first page |
| Press Ctrl: chevrons become append chevrons | ui diff viewer parity: commit link, append chevrons with Ctrl, … |
| Highlighting level | ui diff viewer parity: commit link, …, highlighting level, … (Errors Only, None, All Problems) |
| Right panel: Customize highlighting level (slider) | ui diff viewer parity: commit link, … |
| Right panel: Show code lens on scrollbar hover (option) | ui diff viewer parity: commit link, …, code lens toggle, … |

### Diff Viewer for folders

| Feature | Test |
| --- | --- |
| Open the folder Diff Viewer from the command line | suite command line: folders, three files, blank diff, … |
| Compare by: Text (charset and line separators ignored) | unit/dirDiff compare by text decodes UTF-16 and UTF-8 byte order marks and the configured encoding; ui compare directories: the differences pane is a diff viewer (F7, Alt+arrows, Ctrl+Tab, typing, Replace / Insert / Remove), Set Delete, help, text in UTF-16 |
| Help (F1) (toolbar and differences pane) | ui compare directories: the differences pane is a diff viewer … (F1 key + ? button) |
| Ctrl+Tab switches between the panes | ui compare directories: the differences pane is a diff viewer … (synthetic); ui real keys: Ctrl+Tab in the folder diff and Ctrl+Shift+Tab in the diff viewer switch panes without the editor switcher of VS Code (real key events) |
| Differences pane: Previous / Next Difference inside the file | ui compare directories: the differences pane is a diff viewer … |
| Differences pane: Compare Previous / Next File (Alt+Left / Alt+Right) | ui compare directories: the differences pane is a diff viewer … (synthetic keys only) |
| Differences pane: Side-by-side / Unified viewer | ui compare directories: the differences pane is a diff viewer … (Viewer select present); switching itself: ui diff viewer: highlighting, word diff, whitespace, collapse, F7, unified, include and revert |
| Differences pane: edit text (right part / lower line) | ui compare directories: the differences pane is a diff viewer … (typing saved to the right file) |
| Differences pane: Collapse Unchanged Fragments (toggle, context lines setting) | the pane test shows it is the full viewer; the collapse toggle is tested in ui diff viewer: highlighting, word diff, whitespace, collapse, F7, unified, include and revert |
| Differences pane: Settings and gutter context menu | ui compare directories: the differences pane is a diff viewer … (Diff Settings button, context menu) |
| Differences pane: Show diff in external tool (selected file) | suite command line: folders, three files, blank diff, …, external tool for a file of the folder diff, … (calls the externalFile handler) |
| Context menu: Set Delete only for one-sided files | unit/dirDiff syncOpsFor offers Delete only for files on one side; ui compare directories: the differences pane is a diff viewer … |
| Files not identical: Replace / Insert / Remove buttons and context-menu commands in the lower pane | ui compare directories: the differences pane is a diff viewer …; suite compare files outside the repository are editable; … |

### External Diff Tools

| Feature | Test |
| --- | --- |
| Add: Tool name; choose by name when several tools match | suite external diff tools: names in the tooltip, chosen by name, Test Diff and Test Three-Side Diff; merge name: suite command line: … (externalNames = ['Meld']) |

### Compare files from the command line

| Feature | Test |
| --- | --- |
| [<path3>]: third file, three-way comparison | suite command line: folders, three files, blank diff, …; unit/toolCommand launchers encode absolute paths, pass them to the VS Code CLI and exit with the code of the result |
| idea diff without arguments: blank diff viewer | suite command line: folders, three files, blank diff, … |
| Launcher on PATH + URL encoding of + & % # | unit/toolCommand tool links survive paths with + & % # and spaces, launchers encode absolute paths, …, Windows launchers run: the PowerShell script (and on Windows the .cmd files) encode the paths and pass on the exit code (skipped where there is no PowerShell; runs on CI Windows/Ubuntu), launchers for Windows and the Git settings for difftool and mergetool; suite command line: … |

### Merge files from the command line

| Feature | Test |
| --- | --- |
| Base omitted: current contents of the output file are the common origin; empty output → two-way merge | unit: 'two-way merge without a base: only the lines that differ are a conflict'; suite: 'command line: folders, three files, blank diff, merge without base, exit codes for the launcher, external tool for a file of the folder diff, launchers and Git settings' |
| Launcher on PATH / launcher script | unit/toolCommand launchers encode absolute paths, … (merge without base, usage error); suite command line: … |

### Use IntelliJ IDEA as default command-line merge tool

| Feature | Test |
| --- | --- |
| .gitconfig [merge] tool = … (and diff.tool) makes Changeline the default | unit/toolCommand launchers for Windows and the Git settings for difftool and mergetool; suite command line: … (reads back merge.tool, trustExitCode, difftool.changeline.cmd from git config --global) |
| trustExitCode = true (exit code says whether the conflict was resolved) | suite command line: … (Apply → 0, Cancel → 1, folder diff closed → 0); unit/toolCommand launchers encode absolute paths, … (exit code passed on) |

### Manage projects hosted on GitHub

| Feature | Test |
| --- | --- |
| Log in: Use token → Token field → Log In (clone flow had no token option without an account) | suite: GitHub login choice without an account, account choice of Share Project, GitLab project pages and Share on GitLab account (network stubbed). Note: the test enters through Create Gist. Clone calls the same pickServer → gitHubComToken |
| Login to GitHub dialog when no account is registered (token or new token) in Share Project | suite: GitHub login choice without an account, account choice of Share Project, … (login choice through Create Gist; Share Project account choice asserted directly, token tok-second used for /user/orgs) |

### Create and merge GitHub pull requests

| Feature | Test |
| --- | --- |
| Notification after a push offers to open a new pull request (also when the remote branch existed without a request) | suite: merge requests: base repository choice, offer after a push, delete and restore the head branch, Open in Worktree (GitLab API mock + git server) (requestOffer: existing branch without request → Create, with request → View, default branch → none); integration: GitHub and GitLab: mention candidates with names, rights, branch existence, open request of a branch (GitHub findOpen). The E2E check runs on the GitLab mock; the GitHub side differs only in findOpen |
| Mention search by username or full name | unit: mentions: matched by username or full name, login prefix first; integration: GitHub and GitLab: mention candidates with names, rights, branch existence, open request of a branch; suite: editor review threads: edit and delete pending comments, Upload File and Comment, @-mention completion by full name; ui: diff viewer review threads: edit and delete pending and own comments, reactions, @-mention links and completion by name, Upload File; ui: request details (GitLab API mock): Merge and Close need the rights, Restore Branch, branch popup, mentions by full name, Delete the worktree |
| Merge options depend on the review stage and push access rights | ui: 'request details (GitLab API mock): Merge and Close need the rights, Restore Branch, branch popup, mentions by full name, Delete the worktree' |
| Restore the deleted branch via the link shown afterwards (also without a local branch; lasting action in details) | suite: merge requests: base repository choice, offer after a push, delete and restore the head branch, Open in Worktree (…); ui: request details (GitLab API mock): … Restore Branch …; integration: GitHub and GitLab: … branch existence … |

### Review incoming GitHub pull requests

| Feature | Test |
| --- | --- |
| Before submitting, comments are marked Pending and can be edited or deleted (editor) | suite: editor review threads: edit and delete pending comments, Upload File and Comment, @-mention completion by full name |
| Mention search by username or full name | unit: mentions: matched by username or full name, login prefix first; integration: GitHub and GitLab: mention candidates with names, …; suite: editor review threads: …; ui: diff viewer review threads: … |
| Open in Worktree from the request details via the branch | ui: request details (GitLab API mock): … branch popup … (asserts the three items; clicks Show in Git Log) |
| Open in Worktree: fetch, worktree in the temp directory, separate project with the request details | suite: merge requests: … Open in Worktree (GitLab API mock + git server) (temp directory, new window, global state, showReview called for the worktree repository) |
| Merge options depend on the review stage and push access rights | ui: 'request details (GitLab API mock): Merge and Close need the rights, Restore Branch, branch popup, mentions by full name, Delete the worktree' |
| Restore the deleted branch via the link afterwards | Same as the create page |

### Fork GitHub projects

| Feature | Test |
| --- | --- |
| Reuses an existing remote that points to the original; error if upstream has a different URL | suite: Sync Fork: refuses another upstream, reuses the remote of the original, rebases onto the default branch of the API (GitHub API mock); integration: remote URLs of one repository compare equal; every hosting remote is a base repository |
| Fetches and rebases the current branch onto the original's default branch | suite: Sync Fork: refuses another upstream, … (default branch develop from the API, no merge commit with update.method = merge) |

### GitHub Actions

| Feature | Test |
| --- | --- |
| .github/workflows › New › GitHub Workflow (New GitHub Workflow File dialog) | suite: New GitHub Workflow and Action files in .github/workflows and .github/actions; unit: GitHub workflow and action files: names and skeletons |
| .github/actions › New › GitHub Action (New GitHub Action File dialog) | suite: New GitHub Workflow and Action files in .github/workflows and .github/actions; unit: GitHub workflow and action files: names and skeletons |

### Manage projects hosted on GitLab

| Feature | Test |
| --- | --- |
| GitLab tab: list of all GitLab projects of your account and organization (was: first 100 only) | suite: GitHub login choice without an account, account choice of Share Project, GitLab project pages and Share on GitLab account (network stubbed) (103 projects over pages 1 and 2) |
| Share dialog: select your GitLab account | suite: GitHub login choice without an account, …, GitLab project pages and Share on GitLab account (network stubbed) (/api/v4/namespaces requested with gl2-token) |

### Create and merge GitLab merge requests

| Feature | Test |
| --- | --- |
| Base repository (left) and the branch that receives the updates | suite: merge requests: base repository choice, offer after a push, … (options upstream/glfork, per-remote branches, request created in me/project with base dev); integration: remote URLs of one repository compare equal; every hosting remote is a base repository |
| Head repository with several remotes: merge request from a fork | integration: GitLab: project paging, reviewer states, merge request from a fork. Note: the E2E test uses the same remote for base and head, so the headProject derivation in createPullRequest is checked only through the provider test |
| Branch popup in the request details (Checkout / Show in Git Log) | ui: request details (GitLab API mock): … branch popup … (items asserted; Show in Git Log runs changeline.showLog with upstream/feature/21) |
| Mentions: username or full name; groups; author and participants first; ≥ 3 characters for other members and groups | integration: GitHub and GitLab: mention candidates with names, rights, branch existence, open request of a branch (participants first, no groups below 3 characters, member and group search); ui: request details (GitLab API mock): … mentions by full name …; ui: diff viewer review threads: … (group from 3 characters); suite: editor review threads: … |
| Re-request review for reviewers who commented or requested changes | integration: GitLab: project paging, reviewer states, merge request from a fork (state mapping); integration: GitHub and GitLab: re-request review (mutation) |

### Review incoming GitLab merge requests

| Feature | Test |
| --- | --- |
| Branch popup in the request details (Checkout / Show in Git Log / Open in Worktree) | ui: request details (GitLab API mock): … branch popup … |
| Edit or delete pending comments before submitting (editor) | suite: editor review threads: edit and delete pending comments, Upload File and Comment, @-mention completion by full name |
| Mentions: username or full name; groups; author and participants first; ≥ 3 characters | Same as the create page |
| Attachments: Upload File in the diff line-comment composer; editor threads | ui: diff viewer review threads: edit and delete pending and own comments, reactions, @-mention links and completion by name, Upload File; suite: editor review threads: edit and delete pending comments, Upload File and Comment, @-mention completion by full name |
| Delete the worktree (checkbox) when submitting any review in a linked worktree | ui: request details (GitLab API mock): … Delete the worktree (Comment with the checkbox: worktree removed, window closed) |
| Open in Worktree: fetch, worktree in the system temp directory, opened as a separate project with the request details | suite: merge requests: base repository choice, offer after a push, delete and restore the head branch, Open in Worktree (GitLab API mock + git server) |

### Share code with GitLab snippets

| Feature | Test |
| --- | --- |
| Project: a GitLab project from the list (beyond the first 100) | integration: GitLab: project paging, reviewer states, merge request from a fork (105 projects, pages 1 and 2) |

## Comparison in PhpStorm

On 2026-12-07 PhpStorm 2025.3 was opened next to Changeline and compared item by item, read-only in an existing project: the Commit and Git tool windows (toolbars, popups, option lists), every page of Settings › Version Control (Changelists, Commit, Confirmation, Directory Mappings, File Status Colors, Issue Navigation, Log, Shelf, Git, GitHub, GitLab), the dialogs Update Project, Push and Create New Branch, and every action of Settings › Keymap › Version Control Systems (Git with its Merge, Rebase and GitHub groups, Shelve, Diff & Merge, File History, Log and the general VCS actions), which also lists the actions of the context menus and the Git main menu. Merge and Rebase run from the branches popup without a dialog in this version.

| Area | PhpStorm | Changeline | Result |
| --- | --- | --- | --- |
| Commit tool window toolbar | Refresh, Rollback, Show Diff, Shelve, View Options (Group By Directory, Show Ignored Files), Select Opened File in Changes View, Expand All, Collapse All | the same; Select Opened File was missing | added: `changeline.changes.selectOpenedFile` (suite 'Select Opened File in Changes View …') |
| Commit options | sections Git (Author, Sign-off), Commit Checks (Reformat, Rearrange, Optimize imports, Cleanup, Check malicious dependencies, Run external formatter, Update copyright), Advanced Commit Checks (Analyze code, Check TODO, Run Configuration; Run advanced checks after a commit is done, "Failed checks will not prevent a commit"), After Commit | sections were named Commit Options and Before Commit, in another order, without the hint; the gear was in the top row | aligned, the gear is at the bottom right next to the commit buttons (ui 'commit message view: …'); Run external formatter configures PHP formatters (PHP CS Fixer, Laravel Pint), in VS Code the formatter extension behind Reformat code; Run Configuration is a VS Code task |
| Amend | Amend with a "last commit" link that lists the earlier commits; the chosen one is amended with Amend Commit | Amend with Amend Specific Commit (chevron), which committed into the chosen commit at once | aligned: the link shows the chosen commit, Amend Commit folds the changes in, an edited message replaces the old one (suite 'Amend with an earlier commit chosen next to the checkbox …', ui 'commit message view: …') |
| Stash tab | stashes with message, date and branch; Apply, Pop | the same in the Stash view | same |
| Log toolbar | text or hash (regex, match case), Branch, User, Date, Paths, Graph Options, Refresh, Cherry-Pick, View Options, Go to Hash/Branch/Tag; Enable Git Log Indexing | the same; Graph Options are a section of View Options | same function; Git log indexing has no counterpart (Changeline asks Git directly) |
| Log View Options | Compact References View, Tag Names, Long Edges, Commit Timestamp, References on the Left, Columns; Highlight My Commits, Merge Commits, Current Branch, Not Cherry-Picked Commits | the same | same |
| Graph Options | Sort by Commit Date / Topologically, First Parent, No Merges, Collapse / Expand Linear Branches | the same | same |
| Commit details | Show Diff, Revert Selected Changes, View Options (Group By Directory, Show Details, Show Diff Preview), Expand / Collapse All | the same, as single buttons | same |
| Branches popup | search for branches and actions, Fetch, settings; Update Project, Commit, Push, New Branch, New Worktree, Checkout Tag or Revision; Recent, Local, Remote, Tags with favorites, incoming commits and tracked branch | the same | same |
| Settings › Changelists | Create changelists automatically, partial changelists, highlight files from inactive changelists, dialog on edit, empty inactive changelist (Show options / …), changelist conflicts with the list of ignored ones | the same settings | same |
| Settings › Commit | Clear initial commit message; message inspections (blank line, body line, subject line) each with a Severity; commit checks as in the commit options | inspections could only be turned on and off | added: `changeline.commit.messageInspectionSeverity` (Error, Warning, Weak Warning, Info) for the icon and color of the problem (unit 'inspectionSeverities …', ui 'commit message view: …') |
| Settings › Confirmation | files created / deleted, Show options before Update, Ask for confirmation to drop commits, highlight files changed in the last days and directories, when a patch is created, restore workspace, limit history, gutter | Drop Commits always asked | added: `changeline.confirmDropCommits` (suite 'Drop Commits asks for confirmation only while …'); the rest was there; Checkout and read-only unlocking are Subversion/Perforce |
| Settings › Directory Mappings | mappings with Detected / mapped roots; Enable automatic mapping detection | no switch for the detection | added: `changeline.repositories.autoDetect`, also in Directory Mappings… (suite 'directory mappings: without automatic mapping detection …') |
| Settings › File Status Colors | Added, Added in not active changelist, Changelist conflict, Copied, Deleted, Deleted from file system, Have changed descendants, Have immediate changed children, Ignored, Merged with conflicts, Modified, Modified in not active changelist, Renamed, Unknown | Changelist conflict used the merge conflict color, Copied the added color, Deleted from file system had none | added: `changeline.changelistConflictForeground`, `changeline.copiedForeground`, `changeline.deletedFromFileSystemForeground` (suite 'file status colors: …', 'changelist conflicts without partial changelists: …'); Merged and the svn colors do not apply to Git |
| Settings › Issue Navigation, Log, Shelf | patterns with links; log view options, issue preview after N ms, columns, file history options; remove applied files, shelve base revisions, shelves location | the same | same; Git log indexing has no counterpart |
| Settings › Git | Git path, staging area, CRLF, detached HEAD, large files, file names, cherry-picked suffix, GPG key; push (auto-update, Push dialog, protected branches, rules from GitHub); update method, clean working tree, filter by paths, fetch automatically, check incoming; fetch tags; credential helper; stash (combined with shelves, Show Diff with local or parent) | the same | same; "exclude ignored directories from the analysis" concerns the IDE index |
| Settings › GitHub / GitLab | accounts (+: Log In via GitHub / with Token; GitLab: Log In to gitlab.com, Log In to Custom Server, Log in with Token), clone with SSH, mark opened files as viewed, unread markers, connection timeout, note about the credential helper; GitLab: Custom Server OAuth Applications (`https://gitlab.example.com=client_id`) | GitLab only with a token; no note about the credential helper | added: GitLab browser login with OAuth 2.0 and PKCE, `changeline.gitlab.oauthApplications`, renewal of expired tokens (unit 'GitLab OAuth …', suite 'GitLab: Log In to Custom Server through the browser …'); the note in Manage Accounts. Log In to gitlab.com is left out: it needs an OAuth application of Changeline registered on gitlab.com (JetBrains ships its own); gitlab.com works with Log In with Token |
| Update Project dialog | Merge / Rebase, Don't show again, Reset to the Remote Branch, Cancel, OK | also Use branch default, Reset as an option and the clean working tree choice | aligned (suite 'branches and remotes: … update by reset …'); branch default and the clean working tree stay settings |
| Push and Create New Branch dialogs | target link, file toolbar, Push tags, Push / Force Push; name, Checkout branch, Overwrite existing branch | the same | same |
| Keymap › Version Control Systems | all VCS actions, also those of context menus and the Git menu | Close Unmodified Tabs, Commit All when Nothing Is Staged, Run Commit Checks, Remove from VCS, Unshelve and Remove, Compare with Latest Repository Version, Switch to Blank Editor / a File / Recent (blank diff), Exclude from Results (folder diff) and Show Only Affected Changes (log) were missing | added (suite 'keymap parity: …' ×3, ui 'compare directories: states …', 'log: Show Only Affected Changes …'); the rest is there, also under other names (Revert Resolution for Revert Resolved, the file selector of the diff viewer for Go to Changed File, Ctrl+Shift+Tab for Select Opposite Diff Pane); Check Status, Integrate, Browse Changes, Check Out and Resume Indexing belong to Subversion, Perforce or the IDE index |
