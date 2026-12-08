import json, collections

pkg = json.load(open('package.json'))
O = collections.OrderedDict

commands = []
def cmd(id, title, icon=None, category='Changeline', enablement=None):
    c = O(command=id, title=title, category=category)
    if icon: c['icon'] = f'$({icon})'
    if enablement: c['enablement'] = enablement
    commands.append(c)

cmd('changeline.vcsOperations', 'VCS Operations Popup...', 'source-control')
cmd('changeline.branches', 'Branches...', 'git-branch')
cmd('changeline.commit', 'Commit...', 'check')
cmd('changeline.commitAndPush', 'Commit and Push...', 'repo-push')
cmd('changeline.amendSpecificCommit', 'Amend Specific Commit...', 'edit')
cmd('changeline.commitFile', 'Commit File...', 'check')
cmd('changeline.push', 'Push...', 'arrow-up')
cmd('changeline.pull', 'Pull...', 'arrow-down')
cmd('changeline.fetch', 'Fetch', 'repo-fetch')
cmd('changeline.updateProject', 'Update Project...', 'arrow-down')
cmd('changeline.showLog', 'Show Git Log', 'history')
cmd('changeline.showConsole', 'Show Git Console', 'output')
cmd('changeline.openExternalLog', 'Open External Git Repository Log...', 'folder-library')
cmd('changeline.newBranch', 'New Branch...', 'add')
cmd('changeline.checkoutRevision', 'Checkout Tag or Revision...', 'tag')
cmd('changeline.newTag', 'New Tag...', 'tag')
cmd('changeline.merge', 'Merge...', 'git-merge')
cmd('changeline.rebase', 'Rebase...', 'git-pull-request')
cmd('changeline.interactiveRebase', 'Interactive Rebase...')
cmd('changeline.resetHead', 'Reset HEAD...', 'discard')
cmd('changeline.renameBranch', 'Rename Branch...')
cmd('changeline.deleteBranch', 'Delete Branch...')
cmd('changeline.stashChanges', 'Stash Changes...', 'archive')
cmd('changeline.unstashChanges', 'Unstash Changes...', 'archive')
cmd('changeline.stashSilently', 'Stash Silently', 'archive')
cmd('changeline.shelveChanges', 'Shelve Changes...', 'inbox')
cmd('changeline.resolveConflicts', 'Resolve Conflicts...', 'warning')
cmd('changeline.continueOperation', 'Continue Rebase / Merge / Cherry-Pick', 'debug-continue')
cmd('changeline.abortOperation', 'Abort Rebase / Merge / Cherry-Pick', 'debug-stop')
cmd('changeline.skipCommit', 'Skip Commit (Rebase / Cherry-Pick)', 'debug-step-over')
cmd('changeline.manageRemotes', 'Manage Remotes...', 'cloud')
cmd('changeline.worktrees', 'Manage Worktrees...', 'repo-forked')
cmd('changeline.pullRequests.create', 'Create Pull Request...', 'git-pull-request-create')
cmd('changeline.pullRequests.show', 'View Pull Requests', 'git-pull-request')
cmd('changeline.pullRequests.refresh', 'Refresh Pull Requests', 'refresh')
cmd('changeline.hosting.signOut', 'Forget GitLab / GitHub Enterprise Token')
cmd('changeline.forgetGitPasswords', 'Forget Remembered Git Passwords...', 'key')
cmd('changeline.github.share', 'Share Project on GitHub...', 'github')
cmd('changeline.gitlab.share', 'Share Project on GitLab...', 'repo')
cmd('changeline.github.createGist', 'Create Gist...', 'github')
cmd('changeline.console.createGist', 'Create Gist from Git Console...', 'github')
cmd('changeline.gitlab.createSnippet', 'Create Snippet...', 'gitlab')
cmd('changeline.accounts', 'Manage GitHub and GitLab Accounts...', 'account')
cmd('changeline.github.syncFork', 'Sync Fork', 'repo-forked')
cmd('changeline.github.newWorkflow', 'New GitHub Workflow...', 'github-action')
cmd('changeline.github.newAction', 'New GitHub Action...', 'github-action')
cmd('changeline.compareWithClipboard', 'Compare with Clipboard', 'clippy')
cmd('changeline.showLogInNewTab', 'Show Git Log in New Tab', 'add')
cmd('changeline.testGit', 'Test Git Executable')
cmd('changeline.clone', 'Clone...', 'repo-clone')
cmd('changeline.unshallow', 'Unshallow Repository', 'cloud-download')
cmd('changeline.configureGpgKey', 'Configure GPG Key...', 'key')
cmd('changeline.logRemote.edit', 'Edit Remote...', 'edit')
cmd('changeline.logRemote.remove', 'Remove Remote', 'trash')
cmd('changeline.init', 'Create Git Repository...', 'repo')
cmd('changeline.applyPatch', 'Apply Patch...', 'file-add')
cmd('changeline.compareFiles', 'Compare Files', 'diff')
cmd('changeline.compareWith', 'Compare With...', 'diff')
cmd('changeline.compareWithEditor', 'Compare File with Editor', 'diff')
cmd('changeline.blankDiff', 'Open Blank Diff Window', 'diff')
cmd('changeline.compareDirectories', 'Compare Directories', 'diff')
cmd('changeline.blankDiff.threeSide', 'Switch to Three-Side Viewer', 'split-horizontal')
cmd('changeline.blankDiff.switchToBlank', 'Switch to Blank Editor')
cmd('changeline.blankDiff.switchToFile', 'Switch to a File...')
cmd('changeline.blankDiff.switchToRecent', 'Switch to Recent...')
cmd('changeline.externalDiff.test', 'Test Diff', 'link-external')
cmd('changeline.externalDiff.testThreeSide', 'Test Three-Side Diff', 'link-external')
cmd('changeline.installLauncher', 'Install Command-line Launcher', 'terminal')
cmd('changeline.useAsGitTool', 'Use as Git Diff and Merge Tool...', 'terminal')
cmd('changeline.applyPatchFromClipboard', 'Apply Patch from Clipboard...', 'clippy')
cmd('changeline.refresh', 'Refresh Repositories', 'refresh')
cmd('changeline.directoryMappings', 'Directory Mappings...', 'folder-library')
cmd('changeline.annotate', 'Annotate with Git Blame', 'person')
cmd('changeline.annotate.close', 'Close Annotations', 'close')
cmd('changeline.showDiff', 'Show Diff', 'diff')
cmd('changeline.compareWithRevision', 'Compare with Revision...', 'git-compare')
cmd('changeline.compareWithBranch', 'Compare with Branch...', 'git-compare')
cmd('changeline.compareWithLatestRepositoryVersion', 'Compare with Latest Repository Version', 'git-compare')
cmd('changeline.closeUnmodifiedTabs', 'Close Unmodified Tabs', 'close-all')
cmd('changeline.showHistory', 'Show History', 'history')
cmd('changeline.showHistoryForSelection', 'Show History for Selection', 'history')
cmd('changeline.showCurrentRevision', 'Show Current Revision')
cmd('changeline.rollbackFile', 'Rollback...', 'discard')
cmd('changeline.addFile', 'Add', 'add')
cmd('changeline.addToGitignore', 'Add to .gitignore')
cmd('changeline.openInBrowser', 'Open in Browser (GitHub / GitLab / Bitbucket)', 'link-external')
cmd('changeline.commitMessageHistory', 'Show Commit Message History', 'history')
cmd('changeline.configureIssueNavigation', 'Configure Issue Navigation...', 'link')

cmd('changeline.changes.open', 'Show Diff')
cmd('changeline.changes.showDiff', 'Show Diff', 'diff')
cmd('changeline.changes.showNativeDiff', 'Show Diff in VS Code Diff Editor', 'split-horizontal')
cmd('changeline.changes.openFile', 'Jump to Source', 'go-to-file')
cmd('changeline.changes.refresh', 'Refresh', 'refresh')
cmd('changeline.changes.rollback', 'Rollback...', 'discard')
cmd('changeline.changes.moveToChangelist', 'Move to Another Changelist...', 'move')
cmd('changeline.changes.newChangelist', 'New Changelist...', 'new-folder')
cmd('changeline.changes.setActive', 'Set Active Changelist', 'pass-filled')
cmd('changeline.changes.editChangelist', 'Edit Changelist...', 'edit')
cmd('changeline.changes.deleteChangelist', 'Delete Changelist', 'trash')
cmd('changeline.changes.shelve', 'Shelve Changes...', 'inbox')
cmd('changeline.changes.shelveSilently', 'Shelve Silently', 'package')
cmd('changeline.changes.saveToShelf', 'Save to Shelf', 'save')
cmd('changeline.changes.compareThreeVersions', 'Compare HEAD, Staged and Local Versions', 'split-horizontal')
cmd('changeline.changes.addToVcs', 'Add to VCS', 'add')
cmd('changeline.changes.ignore', 'Add to .gitignore...', 'eye-closed')
cmd('changeline.changes.removeFromVcs', 'Remove from VCS', 'remove')
cmd('changeline.commit.runChecks', 'Run Commit Checks', 'checklist')
cmd('changeline.changes.delete', 'Delete...', 'trash')
cmd('changeline.changes.stage', 'Stage', 'add')
cmd('changeline.changes.unstage', 'Unstage', 'remove')
cmd('changeline.changes.stageAll', 'Stage All', 'add')
cmd('changeline.changes.unstageAll', 'Unstage All', 'remove')
cmd('changeline.changes.includeAll', 'Include All into Commit', 'check-all')
cmd('changeline.changes.excludeAll', 'Exclude All from Commit', 'close-all')
cmd('changeline.changes.commitSelected', 'Commit Selected Files...', 'check')
cmd('changeline.changes.showHistory', 'Show History', 'history')
cmd('changeline.changes.createPatch', 'Create Patch...', 'file-diff')
cmd('changeline.changes.copyPatch', 'Copy as Patch to Clipboard', 'copy')
cmd('changeline.changes.merge', 'Merge...', 'git-merge')
cmd('changeline.changes.acceptYours', 'Accept Yours')
cmd('changeline.changes.acceptTheirs', 'Accept Theirs')
cmd('changeline.changes.groupByDirectory', 'Group by Directory', 'list-tree')
cmd('changeline.changes.groupByNone', 'Flat List (No Grouping)', 'list-flat')
cmd('changeline.changes.expandAll', 'Expand All', 'expand-all')
cmd('changeline.changes.selectOpenedFile', 'Select Opened File in Changes View', 'target')
cmd('changeline.changes.toggleStagingArea', 'Toggle Staging Area / Changelists', 'layers')
cmd('changeline.changelists.clearIgnoredConflicts', 'Clear Ignored Changelist Conflicts')
cmd('changeline.changes.toggleIgnored', 'Show / Hide Ignored Files', 'eye')

cmd('changeline.shelf.refresh', 'Refresh', 'refresh')
cmd('changeline.shelf.unshelve', 'Unshelve...', 'arrow-circle-up')
cmd('changeline.shelf.unshelveSilently', 'Unshelve Silently', 'arrow-circle-up')
cmd('changeline.shelf.unshelveAndRemove', 'Unshelve and Remove', 'arrow-circle-up')
cmd('changeline.shelf.delete', 'Delete', 'trash')
cmd('changeline.shelf.restore', 'Restore', 'history')
cmd('changeline.shelf.rename', 'Rename...', 'edit')
cmd('changeline.shelf.emptyDeleted', 'Empty Recently Deleted', 'clear-all')
cmd('changeline.shelf.createPatch', 'Create Patch...', 'file-diff')
cmd('changeline.shelf.copyPatch', 'Copy as Patch to Clipboard', 'copy')
cmd('changeline.shelf.importPatch', 'Import Patches...', 'file-add')
cmd('changeline.shelf.showDiff', 'Show Diff', 'diff')
cmd('changeline.shelf.showDiffWithLocal', 'Show Diff with Local', 'git-compare')
cmd('changeline.shelf.changeLocation', 'Change Shelves Location...', 'folder')
cmd('changeline.shelf.toggleRecentlyDeleted', 'Show / Hide Recently Deleted', 'trash')
cmd('changeline.shelf.toggleGroupByDirectory', 'Group by Directory', 'list-tree')
cmd('changeline.stash.refresh', 'Refresh', 'refresh')
cmd('changeline.stash.apply', 'Apply', 'check')
cmd('changeline.stash.pop', 'Pop', 'arrow-circle-up')
cmd('changeline.stash.applyIndex', 'Apply and Reinstate Index')
cmd('changeline.stash.drop', 'Drop', 'trash')
cmd('changeline.stash.clear', 'Clear All Stashes', 'clear-all')
cmd('changeline.stash.branch', 'Unstash as Branch...', 'git-branch')
cmd('changeline.stash.showDiff', 'Show Diff', 'diff')
cmd('changeline.stash.showDiffWithLocal', 'Show Diff with Local', 'git-compare')
cmd('changeline.stash.editSource', 'Edit Source', 'go-to-file')
cmd('changeline.stash.openRepositoryVersion', 'Open Repository Version', 'file')
cmd('changeline.stash.applySelectedChanges', 'Apply Selected Changes', 'check')

log_cmds = [
    ('copyRevision', 'Copy Revision Number', 'copy'),
    ('createPatch', 'Create Patch...', 'file-diff'),
    ('cherryPick', 'Cherry-Pick', 'git-pull-request-go-to-changes'),
    ('checkoutRevision', 'Checkout Revision', 'check'),
    ('showRepositoryAtRevision', 'Show Repository at Revision', 'repo'),
    ('compareWithLocal', 'Compare with Local', 'git-compare'),
    ('compareVersions', 'Compare Versions', 'git-compare'),
    ('showDiff', 'Show Diff', 'diff'),
    ('resetToHere', 'Reset Current Branch to Here...', 'discard'),
    ('rebaseOntoCommit', 'Rebase Current Branch onto Selected Commit...', 'git-pull-request-go-to-changes'),
    ('branchesAtCommit', 'Branches and Tags at This Commit...', 'git-branch'),
    ('addToRemoteBranch', 'Add Commits to Remote Branch...', 'cloud-upload'),
    ('revertCommit', 'Revert Commit', 'reply'),
    ('undoCommit', 'Undo Commit...', 'debug-step-back'),
    ('editMessage', 'Edit Commit Message...', 'edit'),
    ('fixup', 'Fixup...', 'fold'),
    ('squashInto', 'Squash Into...', 'fold-down'),
    ('squashCommits', 'Squash Commits...', 'fold-down'),
    ('dropCommits', 'Drop Commits', 'trash'),
    ('interactiveRebase', 'Interactively Rebase from Here...', 'git-pull-request'),
    ('pushUpToHere', 'Push All up to Here...', 'arrow-up'),
    ('newBranch', 'New Branch...', 'git-branch'),
    ('newTag', 'New Tag...', 'tag'),
    ('goToParent', 'Go to Parent Commit', 'arrow-down'),
    ('goToChild', 'Go to Child Commit', 'arrow-up'),
    ('goTo', 'Go to Hash / Branch / Tag...', 'search'),
    ('openInBrowser', 'Open in Browser', 'link-external'),
    ('refresh', 'Refresh', 'refresh'),
]
for id, t, i in log_cmds:
    cmd(f'changeline.log.{id}', t, i, category='Changeline Log')
logfile_cmds = [
    ('showDiff', 'Show Diff', 'diff'),
    ('compareWithLocal', 'Compare with Local', 'git-compare'),
    ('compareBeforeWithLocal', 'Compare Before with Local', 'git-compare'),
    ('showDiffNewWindow', 'Show Diff in a New Window', 'empty-window'),
    ('createPatch', 'Create Patch...', 'diff'),
    ('showThreeSideDiff', 'Show Changes to Parents', 'split-horizontal'),
    ('extractSelectedChanges', 'Extract Selected Changes to Separate Commit...', 'split-horizontal'),
    ('dropSelectedChanges', 'Drop Selected Changes', 'trash'),
    ('openRepositoryVersion', 'Open Repository Version', 'file'),
    ('editSource', 'Edit Source', 'go-to-file'),
    ('revertSelectedChanges', 'Revert Selected Changes', 'discard'),
    ('cherryPickSelectedChanges', 'Cherry-Pick Selected Changes', 'git-pull-request-go-to-changes'),
    ('historyUpToHere', 'Show History up to Here', 'history'),
    ('getRevision', 'Get (Replace Local File with This Revision)', 'cloud-download'),
    ('annotate', 'Annotate Revision', 'person'),
    ('openInBrowser', 'Open in Browser', 'link-external'),
]
for id, t, i in logfile_cmds:
    cmd(f'changeline.logFile.{id}', t, i, category='Changeline Log')
logbranch_cmds = [
    ('checkout', 'Checkout'),
    ('checkoutUpdate', 'Checkout and Update'),
    ('worktree', 'Checkout in New Worktree...'),
    ('openWorktree', 'Open Worktree'),
    ('inAllRepos', 'In All Repositories...'),
    ('newFrom', 'New Branch from Selected...'),
    ('checkoutRebase', 'Checkout and Rebase onto Current'),
    ('compare', 'Compare with Current'),
    ('diffWorking', 'Show Diff with Working Tree'),
    ('rebaseOnto', 'Rebase Current onto Selected'),
    ('merge', 'Merge into Current'),
    ('pullRebase', 'Pull into Current Using Rebase'),
    ('pullMerge', 'Pull into Current Using Merge'),
    ('update', 'Update'),
    ('push', 'Push...'),
    ('rename', 'Rename...'),
    ('tracking', 'Edit Tracking...'),
    ('pushTag', 'Push Tag'),
    ('favorite', 'Add to / Remove from Favorites'),
    ('newLogTab', 'Show in New Log Tab'),
    ('delete', 'Delete'),
]
for id, t in logbranch_cmds:
    cmd(f'changeline.logBranch.{id}', t, category='Changeline Branch')
cmd('changeline.copyText', 'Copy')
cmd('changeline.consumeKey', 'Handled by the Changeline Window')
cmd('changeline.openRevisionFile', 'Open Local File')
cmd('changeline.annotate.showDiff', 'Show Diff of Annotated Commit')
cmd('changeline.annotate.revision', 'Annotate Revision')
cmd('changeline.revision.close', 'Close', 'close')
cmd('changeline.searchCommits', 'Search Commits...', 'search')
cmd('changeline.worktree.new', 'New Worktree...', 'add')
cmd('changeline.worktree.open', 'Open Worktree', 'empty-window')
cmd('changeline.worktree.lock', 'Lock', 'lock')
cmd('changeline.worktree.unlock', 'Unlock', 'unlock')
cmd('changeline.worktree.remove', 'Delete', 'trash')
cmd('changeline.worktree.prune', 'Prune Worktrees', 'clear-all')
cmd('changeline.worktree.refresh', 'Refresh', 'refresh')
cmd('changeline.worktree.openReview', 'Open Review', 'git-pull-request')
cmd('changeline.worktrees.showTab', 'Show Worktrees Tab', 'repo-forked')
cmd('changeline.history.getRevision', 'Get', 'cloud-download')
cmd('changeline.diff.apply', 'Diff: Accept Change (»)', 'arrow-right')
cmd('changeline.diff.append', 'Diff: Append Change (»)', 'arrow-right')
cmd('changeline.diff.acceptLeft', 'Diff: Accept Change into the Left File («)', 'arrow-left')
cmd('changeline.diff.appendLeft', 'Diff: Append Change into the Left File («)', 'arrow-left')
cmd('changeline.history.annotate', 'Annotate', 'person')
cmd('changeline.history.showAllAffectedFiles', 'Show All Affected Files', 'files')
cmd('changeline.revision.compareWithLocal', 'Compare with Local', 'git-compare')
cmd('changeline.revision.showHistory', 'Show History', 'history')
cmd('changeline.annotate.previous', 'Annotate Previous Revision')
cmd('changeline.annotate.showInLog', 'Show in Git Log')
cmd('changeline.annotate.copyRevision', 'Copy Revision')
cmd('changeline.annotate.openInBrowser', 'Open in Browser')
cmd('changeline.annotate.hideRevision', 'Hide Revision')
cmd('changeline.annotate.restoreHidden', 'Restore Hidden Revisions')
cmd('changeline.annotate.options', 'Annotation Options...', 'settings-gear')
cmd('changeline.pr.addComment', 'Add Single Comment')
cmd('changeline.pr.startReview', 'Start Review')
cmd('changeline.pr.resolveThread', 'Resolve', 'check')
cmd('changeline.pr.editComment', 'Edit Comment', 'edit')
cmd('changeline.pr.applySuggestion', 'Apply Suggestion', 'lightbulb')
cmd('changeline.pr.commitSuggestion', 'Commit Suggestion', 'git-commit')
cmd('changeline.pr.toggleReviewMode', 'Review Mode', 'eye')
cmd('changeline.pr.reviewModeOptions', 'Review Mode Options...', 'eye')
cmd('changeline.pr.saveComment', 'Save', 'check')
cmd('changeline.pr.cancelEditComment', 'Cancel', 'close')
cmd('changeline.pr.deleteComment', 'Delete Comment', 'trash')
cmd('changeline.pr.unresolveThread', 'Unresolve', 'discard')
cmd('changeline.pr.submitReview', 'Submit Review...', 'comment-discussion')
cmd('changeline.pr.uploadAndComment', 'Upload File and Comment...', 'cloud-upload')
cmd('changeline.branches.copyName', 'Copy Branch Name', 'copy')
cmd('changeline.stagedMarkers.unstage', 'Unstage Change', 'remove')
cmd('changeline.stagedMarkers.showDiff', 'Show Staged Diff', 'diff')
cmd('changeline.lineStatus.rollback', 'Rollback Lines', 'discard')
cmd('changeline.lineStatus.showDiff', 'Show Diff', 'diff')
cmd('changeline.lineStatus.copy', 'Copy', 'copy')
cmd('changeline.lineStatus.stage', 'Stage', 'add')
cmd('changeline.lineStatus.commit', 'Commit this Change...', 'check')
cmd('changeline.lineStatus.moveToChangelist', 'Move to Another Changelist...', 'arrow-swap')
cmd('changeline.rollbackLines', 'Rollback Lines', 'discard')
cmd('changeline.moveLinesToChangelist', 'Move Lines to Another Changelist...', 'arrow-swap')

hidden_prefix = ('changeline.revision.', 'changeline.worktree.', 'changeline.logRemote.', 'changeline.changes.', 'changeline.shelf.', 'changeline.stash.', 'changeline.log.', 'changeline.logFile.', 'changeline.logBranch.', 'changeline.lineStatus.', 'changeline.pr.')
palette_visible = {'changeline.worktree.new', 'changeline.pr.submitReview', 'changeline.changes.refresh', 'changeline.changes.newChangelist', 'changeline.changes.toggleStagingArea', 'changeline.changes.toggleIgnored', 'changeline.changes.rollback', 'changeline.changes.createPatch', 'changeline.changes.groupByDirectory', 'changeline.changes.groupByNone', 'changeline.changes.includeAll', 'changeline.changes.excludeAll', 'changeline.shelf.importPatch', 'changeline.stash.clear', 'changeline.changes.saveToShelf', 'changeline.changes.shelveSilently'}
always_hidden = {'changeline.changes.open', 'changeline.copyText', 'changeline.consumeKey', 'changeline.openRevisionFile', 'changeline.annotate.showDiff', 'changeline.annotate.previous', 'changeline.annotate.revision', 'changeline.annotate.showInLog', 'changeline.annotate.copyRevision', 'changeline.annotate.openInBrowser', 'changeline.annotate.hideRevision'}
palette = []
for c in commands:
    id = c['command']
    if id in always_hidden or (id.startswith(hidden_prefix) and id not in palette_visible):
        palette.append(O(command=id, when='false'))
for id in ['changeline.continueOperation', 'changeline.abortOperation', 'changeline.skipCommit']:
    palette.append(O(command=id, when='changeline.hasRepository'))
palette.append(O(command='changeline.annotate.close', when='changeline.annotateActive'))
palette.append(O(command='changeline.worktree.new', when='changeline.hasRepository'))
palette.append(O(command='changeline.pr.submitReview', when='changeline.reviewModeAvailable'))
palette.append(O(command='changeline.branches.copyName', when='false'))
palette.append(O(command='changeline.stagedMarkers.unstage', when='false'))
for _id in ['apply', 'append', 'acceptLeft', 'appendLeft']:
    palette.append(O(command=f'changeline.diff.{_id}', when="activeWebviewPanelId == 'changeline.diff'"))
for _id in ['changeline.history.getRevision', 'changeline.history.annotate', 'changeline.history.showAllAffectedFiles']:
    palette.append(O(command=_id, when='false'))
palette.append(O(command='changeline.stagedMarkers.showDiff', when='false'))
palette.append(O(command='changeline.blankDiff.threeSide', when='changeline.blankDiffActive'))
for _id in ['changeline.blankDiff.switchToBlank', 'changeline.blankDiff.switchToFile', 'changeline.blankDiff.switchToRecent']:
    palette.append(O(command=_id, when='changeline.blankDiffActive'))
palette.append(O(command='changeline.annotate.restoreHidden', when='changeline.annotateHidden'))
palette.append(O(command='changeline.rollbackLines', when='changeline.hasRepository && editorIsOpen'))
palette.append(O(command='changeline.moveLinesToChangelist', when='changeline.hasRepository && editorIsOpen && !changeline.stagingArea'))

CH = "view == changeline.changes"
FILE = "viewItem =~ /^changeline:file/"
LOGVIEW = "(webviewId == 'changeline.log' || webviewId == 'changeline.history')"

menus = O()
menus['commandPalette'] = palette
menus['view/title'] = [
    O(command='changeline.changes.refresh', when=CH, group='navigation@1'),
    O(command='changeline.changes.rollback', when=CH, group='navigation@2'),
    O(command='changeline.changes.showDiff', when=CH, group='navigation@3'),
    O(command='changeline.changes.stageAll', when=f'{CH} && changeline.stagingArea', group='navigation@4'),
    O(command='changeline.changes.unstageAll', when=f'{CH} && changeline.stagingArea', group='navigation@5'),
    O(command='changeline.changes.shelve', when=CH, group='navigation@6'),
    O(command='changeline.changes.shelveSilently', when=CH, group='navigation@6b'),
    O(submenu='changeline.changes.groupBy', when=CH, group='navigation@7'),
    O(command='changeline.changes.selectOpenedFile', when=CH, group='navigation@7b'),
    O(command='changeline.changes.expandAll', when=CH, group='navigation@8'),
    O(command='changeline.changes.newChangelist', when=f'{CH} && !changeline.stagingArea', group='1_changelists@1'),
    O(command='changeline.changes.includeAll', when=f'{CH} && !changeline.stagingArea', group='1_changelists@2'),
    O(command='changeline.changes.excludeAll', when=f'{CH} && !changeline.stagingArea', group='1_changelists@3'),
    O(command='changeline.changes.toggleStagingArea', when=CH, group='2_mode@1'),
    O(command='changeline.changes.toggleIgnored', when=CH, group='2_mode@2'),
    O(command='changeline.commit.runChecks', when=CH, group='2_mode@3'),
    O(command='changeline.changes.createPatch', when=CH, group='3_patch@1'),
    O(command='changeline.applyPatch', when=CH, group='3_patch@2'),
    O(command='changeline.applyPatchFromClipboard', when=CH, group='3_patch@3'),
    O(command='changeline.resolveConflicts', when=f'{CH} && changeline.hasConflicts', group='navigation@0'),
    O(command='changeline.shelf.unshelveSilently', when='view == changeline.shelf', group='navigation@0'),
    O(command='changeline.shelf.importPatch', when='view == changeline.shelf', group='navigation@1'),
    O(command='changeline.shelf.refresh', when='view == changeline.shelf', group='navigation@2'),
    O(command='changeline.shelf.emptyDeleted', when='view == changeline.shelf', group='1_more'),
    O(command='changeline.shelf.changeLocation', when='view == changeline.shelf', group='1_more@2'),
    O(command='changeline.shelf.toggleGroupByDirectory', when='view == changeline.shelf', group='0_view@1'),
    O(command='changeline.shelf.toggleRecentlyDeleted', when='view == changeline.shelf', group='0_view@2'),
    O(command='changeline.stashChanges', when='view == changeline.stash', group='navigation@1'),
    O(command='changeline.unstashChanges', when='view == changeline.stash', group='navigation@2'),
    O(command='changeline.stash.refresh', when='view == changeline.stash', group='navigation@3'),
    O(command='changeline.revision.close', when='view == changeline.revision', group='navigation@9'),
    O(command='changeline.worktree.new', when='view == changeline.worktrees', group='navigation@1'),
    O(command='changeline.worktree.refresh', when='view == changeline.worktrees', group='navigation@2'),
    O(command='changeline.worktree.prune', when='view == changeline.worktrees', group='1_more'),
    O(command='changeline.stash.clear', when='view == changeline.stash', group='1_more'),
    O(command='changeline.updateProject', when='view == changeline.log', group='navigation@1'),
    O(command='changeline.push', when='view == changeline.log', group='navigation@2'),
    O(command='changeline.fetch', when='view == changeline.log', group='navigation@3'),
    O(command='changeline.branches', when='view == changeline.log', group='navigation@4'),
    O(command='changeline.showConsole', when='view == changeline.log', group='navigation@5'),
    O(command='changeline.showLogInNewTab', when='view == changeline.log', group='navigation@0'),
    O(command='changeline.console.createGist', when='view == changeline.log', group='1_more@1'),
    O(command='changeline.pullRequests.create', when='view == changeline.pullRequests', group='navigation@1'),
    O(command='changeline.pullRequests.refresh', when='view == changeline.pullRequests', group='navigation@2'),
    O(command='changeline.hosting.signOut', when='view == changeline.pullRequests', group='1_more'),
]
menus['changeline.changes.groupBy'] = [
    O(command='changeline.changes.groupByDirectory', group='1@1'),
    O(command='changeline.changes.groupByNone', group='1@2'),
]
F_NOT_UNV = f"{FILE} && viewItem =~ /group=(changelist|staged|unstaged|conflicts)/"
menus['view/item/context'] = [
    O(command='changeline.changes.stage', when=f"{CH} && {FILE} && viewItem =~ /group=(unstaged|unversioned)/ && changeline.stagingArea", group='inline@1'),
    O(command='changeline.changes.unstage', when=f"{CH} && {FILE} && viewItem =~ /group=staged/", group='inline@1'),
    O(command='changeline.changes.addToVcs', when=f"{CH} && {FILE} && viewItem =~ /group=unversioned/ && !changeline.stagingArea", group='inline@1'),
    O(command='changeline.changes.openFile', when=f"{CH} && {FILE} && viewItem =~ /status=[^D]/", group='inline@2'),
    O(command='changeline.changes.rollback', when=f"{CH} && {F_NOT_UNV}", group='inline@3'),
    O(command='changeline.changes.commitSelected', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/", group='1_commit@1'),
    O(command='changeline.changes.rollback', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/ && viewItem =~ /group=(changelist|staged|unstaged)|^changeline:changelist/", group='1_commit@2'),
    O(command='changeline.changes.moveToChangelist', when=f"{CH} && viewItem =~ /^changeline:(file|dir)/ && viewItem =~ /group=changelist/", group='1_commit@3'),
    O(command='changeline.changes.stage', when=f"{CH} && viewItem =~ /^changeline:(file|dir|group)/ && viewItem =~ /group=(unstaged|unversioned)/", group='1_commit@4'),
    O(command='changeline.changes.compareThreeVersions', when=f"{CH} && {FILE} && viewItem =~ /group=(staged|unstaged)/ && changeline.stagingArea", group='2_view@9'),
    O(command='changeline.changes.unstage', when=f"{CH} && viewItem =~ /^changeline:(file|dir|group)/ && viewItem =~ /group=staged/", group='1_commit@5'),
    O(command='changeline.changes.showDiff', when=f"{CH} && {FILE}", group='2_view@1'),
    O(command='changeline.changes.showNativeDiff', when=f"{CH} && {FILE}", group='2_view@2'),
    O(command='changeline.changes.openFile', when=f"{CH} && {FILE}", group='2_view@3'),
    O(command='changeline.changes.showHistory', when=f"{CH} && {FILE} && viewItem =~ /group=(changelist|staged|unstaged)/", group='2_view@4'),
    O(command='changeline.changes.shelve', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/", group='3_shelve@1'),
    O(command='changeline.changes.shelveSilently', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/", group='3_shelve@1b'),
    O(command='changeline.changes.saveToShelf', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/", group='3_shelve@1c'),
    O(command='changeline.stashChanges', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist|group|repo)/", group='3_shelve@4'),
    O(command='changeline.stashSilently', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist|group|repo)/", group='3_shelve@5'),
    O(command='changeline.changes.createPatch', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/", group='3_shelve@2'),
    O(command='changeline.changes.copyPatch', when=f"{CH} && viewItem =~ /^changeline:(file|dir|changelist)/", group='3_shelve@3'),
    O(command='changeline.changes.addToVcs', when=f"{CH} && viewItem =~ /group=(unversioned|ignored)/", group='4_vcs@1'),
    O(command='changeline.changes.ignore', when=f"{CH} && viewItem =~ /group=unversioned/", group='4_vcs@2'),
    O(command='changeline.changes.removeFromVcs', when=f"{CH} && viewItem =~ /^changeline:(file|dir)/ && viewItem =~ /group=(changelist|staged|unstaged)/", group='4_vcs@3'),
    O(command='changeline.changes.delete', when=f"{CH} && {FILE} && viewItem =~ /status=[^D]/", group='4_vcs@3'),
    O(command='changeline.changes.setActive', when=f"{CH} && viewItem =~ /^changeline:changelist/ && viewItem =~ /removable/ && !(viewItem =~ /;active/)", group='5_cl@1'),
    O(command='changeline.changes.newChangelist', when=f"{CH} && viewItem =~ /^changeline:changelist/", group='5_cl@2'),
    O(command='changeline.changes.newChangelist', when=f"{CH} && viewItem =~ /^changeline:(file|dir)/ && viewItem =~ /group=(changelist|unversioned)/ && !changeline.stagingArea", group='5_cl@2'),
    O(command='changeline.changes.editChangelist', when=f"{CH} && viewItem =~ /^changeline:changelist/", group='5_cl@3'),
    O(command='changeline.changes.deleteChangelist', when=f"{CH} && viewItem =~ /^changeline:changelist/ && viewItem =~ /removable/", group='5_cl@4'),
    O(command='changeline.resolveConflicts', when=f"{CH} && viewItem =~ /group=conflicts/", group='1_commit@0'),
    O(command='changeline.changes.merge', when=f"{CH} && viewItem =~ /^changeline:file;group=conflicts/", group='1_commit@1'),
    O(command='changeline.changes.acceptYours', when=f"{CH} && viewItem =~ /^changeline:file;group=conflicts/", group='1_commit@2'),
    O(command='changeline.changes.acceptTheirs', when=f"{CH} && viewItem =~ /^changeline:file;group=conflicts/", group='1_commit@3'),
    O(command='changeline.shelf.unshelve', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File|Dir)$/", group='inline@1'),
    O(command='changeline.shelf.restore', when="view == changeline.shelf && viewItem == 'changeline:shelfList;deleted'", group='inline@1'),
    O(command='changeline.shelf.unshelve', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File|Dir)$/", group='1_unshelve@1'),
    O(command='changeline.shelf.unshelveSilently', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File|Dir)$/", group='1_unshelve@2'),
    O(command='changeline.shelf.unshelveAndRemove', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File|Dir)$/", group='1_unshelve@3'),
    O(command='changeline.shelf.showDiff', when="view == changeline.shelf && viewItem =~ /^changeline:shelfFile/", group='2_view@1'),
    O(command='changeline.shelf.showDiffWithLocal', when="view == changeline.shelf && viewItem =~ /^changeline:shelfFile/", group='2_view@2'),
    O(command='changeline.shelf.createPatch', when="view == changeline.shelf && viewItem =~ /^changeline:shelfList/", group='2_view@2'),
    O(command='changeline.shelf.copyPatch', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File|Dir)/", group='2_view@3'),
    O(command='changeline.shelf.rename', when="view == changeline.shelf && viewItem =~ /^changeline:shelfList/", group='3_edit@1'),
    O(command='changeline.shelf.restore', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File|Dir);deleted$/", group='3_edit@2'),
    O(command='changeline.shelf.delete', when="view == changeline.shelf && viewItem =~ /^changeline:shelf(List|File)/", group='3_edit@3'),
    O(command='changeline.shelf.emptyDeleted', when="view == changeline.shelf && viewItem == 'changeline:shelfDeleted'", group='3_edit@1'),
    O(command='changeline.stash.pop', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stash'", group='inline@1'),
    O(command='changeline.revision.compareWithLocal', when="view == changeline.revision && viewItem == 'changeline:revisionFile'", group='1_compare@1'),
    O(command='changeline.worktree.open', when="view == changeline.worktrees && viewItem =~ /^changeline:worktree(;|$)/ && viewItem =~ /^(?!.*current)/", group='inline@1'),
    O(command='changeline.worktree.open', when="view == changeline.worktrees && viewItem =~ /^changeline:worktree(;|$)/", group='1_open@1'),
    O(command='changeline.worktree.openReview', when="view == changeline.worktrees && viewItem =~ /;pr/", group='1_open@2'),
    O(command='changeline.worktree.lock', when="view == changeline.worktrees && viewItem =~ /^changeline:worktree(;|$)/ && viewItem =~ /^(?!.*(locked|main|current))/", group='2_lock@1'),
    O(command='changeline.worktree.unlock', when="view == changeline.worktrees && viewItem =~ /locked/", group='2_lock@2'),
    O(command='changeline.worktree.remove', when="view == changeline.worktrees && viewItem =~ /^changeline:worktree(;|$)/ && viewItem =~ /^(?!.*(main|current))/", group='3_delete@1'),
    O(command='changeline.worktree.new', when="view == changeline.worktrees && viewItem == 'changeline:worktreeRepo'", group='1_open@1'),
    O(command='changeline.revision.showHistory', when="view == changeline.revision && viewItem =~ /^changeline:revision/", group='1_compare@2'),
    O(command='changeline.stash.apply', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stash'", group='1_apply@1'),
    O(command='changeline.stash.pop', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stash'", group='1_apply@2'),
    O(command='changeline.stash.applyIndex', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stash'", group='1_apply@3'),
    O(command='changeline.stash.branch', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stash'", group='1_apply@4'),
    O(command='changeline.stash.drop', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stash'", group='2_drop@1'),
    O(command='changeline.stash.clear', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem =~ /^changeline:stash(Repo)?$/", group='2_drop@2'),
    O(command='changeline.stash.showDiff', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stashFile'", group='1_apply@1'),
    O(command='changeline.stash.showDiffWithLocal', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stashFile'", group='1_apply@2'),
    O(command='changeline.stash.applySelectedChanges', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stashFile'", group='2_apply@1'),
    O(command='changeline.stash.editSource', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stashFile'", group='3_open@1'),
    O(command='changeline.stash.openRepositoryVersion', when="view =~ /^changeline\\.(stash|shelf)$/ && viewItem == 'changeline:stashFile'", group='3_open@2'),
]
C = f"{LOGVIEW} && webviewSection == 'commit'"
menus['webview/context'] = [
    O(command='changeline.log.copyRevision', when=C, group='1_copy@1'),
    O(command='changeline.log.createPatch', when=C, group='1_copy@2'),
    O(command='changeline.log.cherryPick', when=f"{C} && !inHead", group='1_copy@3'),
    O(command='changeline.log.checkoutRevision', when=f"{C} && !multiple", group='2_view@1'),
    O(command='changeline.log.showRepositoryAtRevision', when=f"{C} && !multiple", group='2_view@2'),
    O(command='changeline.log.compareWithLocal', when=f"{C} && !multiple", group='2_view@3'),
    O(command='changeline.log.showDiff', when=f"{C} && !multiple", group='2_view@4'),
    O(command='changeline.log.compareVersions', when=f"{C} && selectedCount == 2", group='2_view@5'),
    O(command='changeline.log.resetToHere', when=f"{C} && !multiple", group='3_reset@1'),
    O(command='changeline.log.rebaseOntoCommit', when=f"{C} && !multiple && !inHead", group='3_reset@2'),
    O(command='changeline.log.branchesAtCommit', when=f"{C} && !multiple && hasRefs", group='6_refs@0'),
    O(command='changeline.log.addToRemoteBranch', when=C, group='5_push@2'),
    O(command='changeline.log.revertCommit', when=C, group='3_reset@2'),
    O(command='changeline.log.undoCommit', when=f"{C} && isHead && !multiple", group='3_reset@3'),
    O(command='changeline.log.editMessage', when=f"{C} && inHead && !multiple", group='4_rewrite@1'),
    O(command='changeline.log.fixup', when=f"{C} && inHead && !multiple", group='4_rewrite@2'),
    O(command='changeline.log.squashInto', when=f"{C} && inHead && !multiple", group='4_rewrite@3'),
    O(command='changeline.log.squashCommits', when=f"{C} && inHead && multiple", group='4_rewrite@4'),
    O(command='changeline.log.dropCommits', when=f"{C} && inHead", group='4_rewrite@5'),
    O(command='changeline.log.interactiveRebase', when=f"{C} && inHead && !multiple", group='4_rewrite@6'),
    O(command='changeline.log.pushUpToHere', when=f"{C} && inHead && !multiple", group='5_push@1'),
    O(command='changeline.log.newBranch', when=f"{C} && !multiple", group='6_refs@1'),
    O(command='changeline.log.newTag', when=f"{C} && !multiple", group='6_refs@2'),
    O(command='changeline.log.goToParent', when=f"{C} && !multiple && !isRoot", group='7_nav@1'),
    O(command='changeline.log.goToChild', when=f"{C} && !multiple", group='7_nav@2'),
    O(command='changeline.log.openInBrowser', when=f"{C} && !multiple", group='8_web@1'),
    O(command='changeline.history.getRevision', when=f"{C} && isHistory && !multiple", group='0_history@1'),
    O(command='changeline.history.annotate', when=f"{C} && isHistory && !multiple", group='0_history@2'),
    O(command='changeline.history.showAllAffectedFiles', when=f"{C} && isHistory && !multiple", group='0_history@3'),
]
LF = f"{LOGVIEW} && webviewSection == 'logFile'"
menus['webview/context'] += [
    O(command='changeline.logFile.showDiff', when=LF, group='1_diff@1'),
    O(command='changeline.logFile.compareWithLocal', when=f"{LF} && status != 'D'", group='1_diff@2'),
    O(command='changeline.logFile.compareBeforeWithLocal', when=f"{LF} && status != 'A' && !multiple && !multipleFiles", group='1_diff@3'),
    O(command='changeline.logFile.showDiffNewWindow', when=LF, group='1_diff@4'),
    O(command='changeline.logFile.showThreeSideDiff', when=f"{LF} && isMergeCommit && !multiple", group='1_diff@5'),
    O(command='changeline.logFile.createPatch', when=LF, group='3_apply@3'),
    O(command='changeline.logFile.extractSelectedChanges', when=f"{LF} && !multiple && !isHistory", group='4_edit@1'),
    O(command='changeline.logFile.dropSelectedChanges', when=f"{LF} && !multiple && !isHistory", group='4_edit@2'),
    O(command='changeline.logFile.editSource', when=f"{LF} && status != 'D'", group='2_open@1'),
    O(command='changeline.logFile.openRepositoryVersion', when=LF, group='2_open@2'),
    O(command='changeline.logFile.annotate', when=f"{LF} && status != 'D' && !multiple", group='2_open@3'),
    O(command='changeline.logFile.revertSelectedChanges', when=LF, group='3_apply@1'),
    O(command='changeline.logFile.cherryPickSelectedChanges', when=LF, group='3_apply@2'),
    O(command='changeline.logFile.historyUpToHere', when=f"{LF} && !multiple", group='4_history@1'),
    O(command='changeline.logFile.getRevision', when=f"{LF} && status != 'D' && !multiple", group='3_apply@0'),
    O(command='changeline.logFile.openInBrowser', when=f"{LF} && status != 'D' && !multiple", group='5_web@1'),
]
B = "webviewId == 'changeline.log' && webviewSection == 'branch'"
menus['webview/context'] += [
    O(command='changeline.logBranch.checkout', when=f"{B} && !isCurrent && !multipleRefs", group='1_checkout@1'),
    O(command='changeline.logBranch.checkoutUpdate', when=f"{B} && !isCurrent && isLocal && hasUpstream && !multipleRefs", group='1_checkout@1b'),
    O(command='changeline.logBranch.inAllRepos', when=f"{B} && changeline.multipleRepositories && config.changeline.branches.syncControl && ref != 'HEAD' && !multipleRefs", group='0_all@1'),
    O(command='changeline.logBranch.worktree', when=f"{B} && !isCurrent && !isTag && ref != 'HEAD' && !multipleRefs", group='1_checkout@4'),
    O(command='changeline.logBranch.openWorktree', when=f"{B} && isLocal && inWorktree && !multipleRefs", group='1_checkout@5'),
    O(command='changeline.logBranch.newFrom', when=f"{B} && !multipleRefs", group='1_checkout@2'),
    O(command='changeline.logBranch.checkoutRebase', when=f"{B} && !isCurrent && !isTag && !multipleRefs", group='1_checkout@3'),
    O(command='changeline.logBranch.compare', when=f"{B} && !isCurrent && !multipleRefs", group='2_compare@1'),
    O(command='changeline.logBranch.diffWorking', when=f"{B} && !isCurrent && !multipleRefs", group='2_compare@2'),
    O(command='changeline.logBranch.rebaseOnto', when=f"{B} && !isCurrent && !multipleRefs", group='3_merge@1'),
    O(command='changeline.logBranch.merge', when=f"{B} && !isCurrent && !multipleRefs", group='3_merge@2'),
    O(command='changeline.logBranch.pullRebase', when=f"{B} && isRemote && !multipleRefs", group='3_merge@3'),
    O(command='changeline.logBranch.pullMerge', when=f"{B} && isRemote && !multipleRefs", group='3_merge@4'),
    O(command='changeline.logBranch.update', when=f"{B} && (isLocal && hasUpstream || ref == 'HEAD')", group='4_remote@1'),
    O(command='changeline.logBranch.push', when=f"{B} && (isLocal || ref == 'HEAD') && !multipleRefs", group='4_remote@2'),
    O(command='changeline.logBranch.pushTag', when=f"{B} && isTag && !multipleRefs", group='4_remote@3'),
    O(command='changeline.logBranch.rename', when=f"{B} && isLocal && !multipleRefs", group='5_edit@1'),
    O(command='changeline.logBranch.tracking', when=f"{B} && isLocal && !multipleRefs", group='5_edit@2'),
    O(command='changeline.logBranch.favorite', when=f"{B} && (isLocal || isRemote) && !multipleRefs", group='5_edit@3'),
    O(command='changeline.logBranch.newLogTab', when=f"{B} && ref != 'HEAD' && !multipleRefs", group='2_compare@3'),
    O(command='changeline.logBranch.delete', when=f"{B} && !isCurrent", group='6_delete@1'),
    O(command='changeline.logRemote.edit', when="webviewId == 'changeline.log' && webviewSection == 'remote'", group='1_remote@1'),
    O(command='changeline.logRemote.remove', when="webviewId == 'changeline.log' && webviewSection == 'remote'", group='1_remote@2'),
]
GIT_FILE_ITEMS = [
    ('changeline.commitFile', '1_commit@1', None),
    ('changeline.addFile', '1_commit@2', None),
    ('changeline.annotate', '2_view@1', None),
    ('changeline.showDiff', '2_view@2', None),
    ('changeline.compareWithRevision', '2_view@3', None),
    ('changeline.compareWithBranch', '2_view@4', None),
    ('changeline.compareWithLatestRepositoryVersion', '2_view@4b', None),
    ('changeline.compareWithClipboard', '2_view@5', None),
    ('changeline.showHistory', '3_history@1', None),
    ('changeline.showHistoryForSelection', '3_history@2', None),
    ('changeline.showCurrentRevision', '3_history@3', None),
    ('changeline.rollbackFile', '4_rollback@1', None),
    ('changeline.addToGitignore', '4_rollback@2', None),
    ('changeline.openInBrowser', '5_web@1', None),
    ('changeline.github.createGist', '5_web@2', None),
    ('changeline.gitlab.createSnippet', '5_web@2', None),
    ('changeline.pullRequests.create', '5_web@3', None),
    ('changeline.branches', '6_repo@1', None),
    ('changeline.push', '6_repo@2', None),
    ('changeline.updateProject', '6_repo@3', None),
    ('changeline.stashChanges', '7_stash@1', None),
    ('changeline.unstashChanges', '7_stash@2', None),
]
menus['changeline.editorGit'] = [O(command=c, group=g, **({'when': w} if w else {})) for c, g, w in GIT_FILE_ITEMS]
menus['changeline.explorerGit'] = [O(command=c, group=g) for c, g, w in GIT_FILE_ITEMS if c not in ('changeline.showHistoryForSelection',)]
menus['editor/context'] = [
    O(submenu='changeline.editorGit', when='changeline.hasRepository && resourceScheme == file', group='z_changeline@1'),
    O(command='changeline.applyPatch', when='changeline.hasRepository && resourceScheme == file && resourceExtname =~ /^\\.(patch|diff)$/', group='z_changeline@2'),
]
menus['explorer/context'] = [
    O(submenu='changeline.explorerGit', when='changeline.hasRepository', group='7_modification@9'),
    O(command='changeline.compareFiles', when='listMultiSelection && !explorerResourceIsFolder', group='3_compare@9'),
    O(command='changeline.compareWith', when='!listMultiSelection && !explorerResourceIsFolder', group='3_compare@9'),
    O(command='changeline.compareWithEditor', when='!listMultiSelection && !explorerResourceIsFolder && activeEditor', group='3_compare@10'),
    O(command='changeline.compareDirectories', when='explorerResourceIsFolder', group='3_compare@11'),
    O(command='changeline.github.newWorkflow', when='explorerResourceIsFolder && resourceFilename == workflows && resourceDirname =~ /\\.github$/', group='navigation@9'),
    O(command='changeline.github.newAction', when='explorerResourceIsFolder && resourceFilename == actions && resourceDirname =~ /\\.github$/', group='navigation@9'),
    O(command='changeline.applyPatch', when='changeline.hasRepository && !explorerResourceIsFolder && resourceExtname =~ /^\\.(patch|diff)$/', group='7_modification@10'),
]
menus['editor/title/context'] = [
    O(submenu='changeline.editorGit', when='changeline.hasRepository && resourceScheme == file', group='z_changeline@1'),
    O(command='changeline.closeUnmodifiedTabs', when='changeline.hasRepository', group='1_close@9'),
    O(command='changeline.compareWith', when='resourceScheme == file', group='3_compare@1'),
]
AN = 'changeline.annotateActive'
menus['editor/lineNumber/context'] = [
    O(command='changeline.annotate', when='changeline.hasRepository && !changeline.annotateActive', group='navigation'),
    O(command='changeline.annotate.close', when=AN, group='navigation'),
    O(command='changeline.annotate.showDiff', when=AN, group='1_annotation@1'),
    O(command='changeline.annotate.revision', when=AN, group='1_annotation@2'),
    O(command='changeline.annotate.previous', when=AN, group='1_annotation@2'),
    O(command='changeline.annotate.showInLog', when=AN, group='1_annotation@3'),
    O(command='changeline.annotate.copyRevision', when=AN, group='1_annotation@4'),
    O(command='changeline.annotate.openInBrowser', when=AN, group='1_annotation@5'),
    O(command='changeline.annotate.hideRevision', when=AN, group='2_hide@1'),
    O(command='changeline.annotate.restoreHidden', when='changeline.annotateHidden', group='2_hide@2'),
    O(command='changeline.annotate.options', when=AN, group='3_options@1'),
]
LS = "originalResourceScheme == changeline"
menus['scm/change/title'] = [
    O(command='changeline.lineStatus.moveToChangelist', when=f'{LS} && !changeline.stagingArea', group='navigation@1'),
    O(command='changeline.lineStatus.copy', when=LS, group='navigation@2'),
    O(command='changeline.lineStatus.stage', when=f'{LS} && changeline.stagingArea', group='navigation@1'),
    O(command='changeline.lineStatus.commit', when=LS, group='navigation@0'),
    O(command='changeline.lineStatus.showDiff', when=LS, group='navigation@3'),
    O(command='changeline.lineStatus.rollback', when=LS, group='navigation@4'),
]
PR = "commentController == changeline.pr"
menus['comments/commentThread/context'] = [
    O(command='changeline.pr.startReview', when=f'{PR} && commentThreadIsEmpty', group='inline@1'),
    O(command='changeline.pr.addComment', when=PR, group='inline@2'),
    O(command='changeline.pr.uploadAndComment', when=f'{PR} && changeline.prCanUpload', group='inline@3'),
]
menus['comments/comment/title'] = [
    O(command='changeline.pr.editComment', when=f"{PR} && comment =~ /changeline-own/", group='inline@1'),
    O(command='changeline.pr.deleteComment', when=f"{PR} && comment =~ /changeline-own/", group='inline@2'),
    O(command='changeline.pr.applySuggestion', when=f"{PR} && comment =~ /changeline-suggestion/", group='inline@3'),
    O(command='changeline.pr.commitSuggestion', when=f"{PR} && comment =~ /changeline-suggestion/", group='inline@4'),
]
menus['comments/comment/context'] = [
    O(command='changeline.pr.cancelEditComment', when=PR, group='inline@1'),
    O(command='changeline.pr.saveComment', when=PR, group='inline@2'),
]
menus['comments/commentThread/title'] = [
    O(command='changeline.pr.resolveThread', when=f"{PR} && commentThread == changeline-unresolved", group='inline@1'),
    O(command='changeline.pr.unresolveThread', when=f"{PR} && commentThread == changeline-resolved", group='inline@1'),
]
menus['editor/title'] = [
    O(command='changeline.annotate.close', when='changeline.annotateActive', group='navigation@99'),
    O(command='changeline.pr.reviewModeOptions', when='changeline.reviewModeAvailable && resourceScheme == file', group='navigation@98'),
    O(command='changeline.applyPatch', when='changeline.hasRepository && resourceScheme == file && resourceExtname =~ /^\\.(patch|diff)$/', group='navigation@97'),
    O(command='changeline.blankDiff.threeSide', when='changeline.blankDiffActive', group='navigation@96'),
    O(command='changeline.blankDiff.switchToBlank', when='changeline.blankDiffActive', group='1_switch@1'),
    O(command='changeline.blankDiff.switchToFile', when='changeline.blankDiffActive', group='1_switch@2'),
    O(command='changeline.blankDiff.switchToRecent', when='changeline.blankDiffActive', group='1_switch@3'),
]

submenus = [
    O(id='changeline.editorGit', label='Git'),
    O(id='changeline.explorerGit', label='Git'),
    O(id='changeline.changes.groupBy', label='Group By', icon='$(list-tree)'),
]

JB = 'config.changeline.jetbrainsKeymap'
keybindings = [
    O(command='changeline.vcsOperations', key='alt+`', when='!terminalFocus'),
    O(command='changeline.vcsOperations', key='alt+`', mac='ctrl+v', when=f'{JB} && !terminalFocus'),
    O(command='changeline.changes.showDiff', key='ctrl+d', mac='cmd+d', when='focusedView == changeline.changes'),
    O(command='changeline.changes.openFile', key='f4', when='focusedView == changeline.changes'),
    O(command='changeline.changes.rollback', key='ctrl+alt+z', mac='cmd+alt+z', when='focusedView == changeline.changes'),
    O(command='changeline.changes.moveToChangelist', key='f6', when='focusedView == changeline.changes'),
    O(command='changeline.changes.moveToChangelist', key='alt+shift+m', when=f'{JB} && focusedView == changeline.changes'),
    O(command='changeline.shelf.delete', key='delete', mac='cmd+backspace', when='focusedView == changeline.shelf'),
    O(command='changeline.changes.delete', key='delete', mac='cmd+backspace', when='focusedView == changeline.changes'),
    O(command='changeline.changes.refresh', key='ctrl+r', mac='cmd+r', when='focusedView == changeline.changes'),
    O(command='changeline.commit', key='ctrl+k', mac='cmd+k', when=JB, args=O(selectActive=True)),
    O(command='changeline.push', key='ctrl+shift+k', mac='cmd+shift+k', when=JB),
    O(command='changeline.updateProject', key='ctrl+t', mac='cmd+t', when=JB),
    O(command='changeline.branches', key='ctrl+shift+`', mac='ctrl+shift+`', when=f'{JB} && !terminalFocus'),
    O(command='changeline.changes.rollback', key='ctrl+alt+z', mac='cmd+alt+z', when=f'{JB} && !focusedView && !editorTextFocus'),
    O(command='changeline.rollbackLines', key='ctrl+alt+z', mac='cmd+alt+z', when=f'{JB} && editorTextFocus && !editorReadonly && resourceScheme == file'),
    O(command='changeline.showDiff', key='ctrl+d', mac='cmd+d', when=f'{JB} && editorTextFocus && resourceScheme == file'),
    O(command='changeline.log.focus', key='alt+9', mac='cmd+9', when=JB),
    O(command='changeline.changes.focus', key='alt+0', mac='cmd+0', when=JB),
    O(command='changeline.commitAndPush', key='ctrl+alt+k', mac='cmd+alt+k', when=JB),
    O(command='changeline.changes.setActive', key='ctrl+space', mac='ctrl+space', when='focusedView == changeline.changes'),
    O(command='changeline.changes.shelveSilently', key='ctrl+shift+h', mac='cmd+shift+h', when='focusedView == changeline.changes'),
    O(command='changeline.changes.addToVcs', key='ctrl+alt+a', mac='cmd+alt+a', when='focusedView == changeline.changes && !changeline.stagingArea'),
    O(command='changeline.changes.stage', key='ctrl+alt+a', mac='cmd+alt+a', when='focusedView == changeline.changes && changeline.stagingArea'),
    O(command='changeline.addFile', key='ctrl+alt+a', mac='cmd+alt+a', when=f'{JB} && editorTextFocus && resourceScheme == file'),
    O(command='changeline.addFile', key='ctrl+alt+a', mac='cmd+alt+a', when=f'{JB} && filesExplorerFocus && !inputFocus', args=O(explorerSelection=True)),
    O(command='changeline.compareFiles', key='ctrl+d', mac='cmd+d', when=f'{JB} && filesExplorerFocus && !inputFocus', args=O(explorerSelection=True)),
    O(command='changeline.consumeKey', key='ctrl+tab', when="activeWebviewPanelId == 'changeline.dirDiff'"),
    O(command='changeline.consumeKey', key='ctrl+shift+tab', when="activeWebviewPanelId == 'changeline.diff' || activeWebviewPanelId == 'changeline.dirDiff'"),
    O(command='changeline.consumeKey', key='f1', when="activeWebviewPanelId == 'changeline.diff' || activeWebviewPanelId == 'changeline.dirDiff' || activeWebviewPanelId == 'changeline.push'"),
    O(command='changeline.consumeKey', key='ctrl+shift+d', mac='cmd+shift+d', when="activeWebviewPanelId == 'changeline.diff' || activeWebviewPanelId == 'changeline.dirDiff'"),
    O(command='changeline.consumeKey', key='alt+left', when="activeWebviewPanelId == 'changeline.diff' || activeWebviewPanelId == 'changeline.dirDiff'"),
    O(command='changeline.consumeKey', key='alt+right', when="activeWebviewPanelId == 'changeline.diff' || activeWebviewPanelId == 'changeline.dirDiff'"),
    O(command='changeline.consumeKey', key='ctrl+f5', when="activeWebviewPanelId == 'changeline.history' || focusedView == 'changeline.log' || focusedView == 'changeline.pullRequests'"),
    O(command='changeline.consumeKey', key='ctrl+f', mac='cmd+f', when="activeWebviewPanelId == 'changeline.history' || focusedView == 'changeline.log'"),
    O(command='changeline.consumeKey', key='f4', when="activeWebviewPanelId == 'changeline.diff' || activeWebviewPanelId == 'changeline.dirDiff' || activeWebviewPanelId == 'changeline.push' || activeWebviewPanelId == 'changeline.history' || focusedView == 'changeline.log' || focusedView == 'changeline.pullRequests'"),
    O(command='changeline.consumeKey', key='ctrl+q', when="activeWebviewPanelId == 'changeline.push'"),
    O(command='changeline.consumeKey', key='ctrl+o', when="focusedView == 'changeline.commitMessage'"),
    O(command='changeline.consumeKey', key='ctrl+m', when="focusedView == 'changeline.commitMessage'"),
    O(command='changeline.shelf.unshelve', key='ctrl+shift+u', mac='cmd+shift+u', when='focusedView == changeline.shelf'),
    O(command='changeline.shelf.unshelveSilently', key='ctrl+alt+u', mac='cmd+alt+u', when='focusedView == changeline.shelf'),
    O(command='editor.action.nextCommentThreadAction', key='ctrl+alt+down', mac='cmd+alt+down', when=f'{JB} && editorTextFocus && changeline.reviewModeOn'),
    O(command='editor.action.previousCommentThreadAction', key='ctrl+alt+up', mac='cmd+alt+up', when=f'{JB} && editorTextFocus && changeline.reviewModeOn'),
    O(command='workbench.action.editor.nextChange', key='ctrl+alt+shift+down', mac='ctrl+alt+shift+down', when=f'{JB} && editorTextFocus'),
    O(command='workbench.action.editor.previousChange', key='ctrl+alt+shift+up', mac='ctrl+alt+shift+up', when=f'{JB} && editorTextFocus'),
    O(command='changeline.branches.copyName', key='ctrl+c', mac='cmd+c', when='inQuickOpen && changeline.branchesPopup'),
    O(command='changeline.worktree.open', key='enter', when='focusedView == changeline.worktrees'),
    O(command='changeline.stashChanges', key='', when='false'),
]
keybindings = [k for k in keybindings if k.get('key') != '']

def setting(type_, default, desc, **kw):
    s = O(type=type_, default=default, markdownDescription=desc)
    s.update(kw)
    return s

configuration = O(title='Changeline', properties=O([
    ('changeline.path', setting('string', '', 'Path to the git executable. Empty: use `git.path` or find git automatically.', scope='machine')),
    ('changeline.repositories.autoDetect', setting('boolean', True, 'Find the Git repositories below the workspace folders and offer unregistered ones (*Enable automatic mapping detection*). Off: only the workspace folders and the roots of `changeline.repositories.roots`.')),
    ('changeline.repositoryScanMaxDepth', setting('number', 1, 'How many folder levels below each workspace folder are scanned for nested repositories.')),
    ('changeline.repositories.roots', setting('array', [], 'Directory mappings (*Settings › Version Control › Directory Mappings*): further Git roots, absolute or relative to the first workspace folder, e.g. repositories deeper than `changeline.repositoryScanMaxDepth`. Edited with *Directory Mappings...* and *Add Roots* of the *Unregistered VCS root detected* notification.', items=O(type='string'))),
    ('changeline.repositories.ignored', setting('array', [], 'Directories without version control (*None* in the directory mappings): repositories found there are not registered, absolute or relative to the first workspace folder.', items=O(type='string'))),
    ('changeline.vcsOperations.items', setting('array', ['-Git', 'changeline.commit', 'changeline.push', 'changeline.updateProject', 'changeline.pull', 'changeline.fetch', '-', 'changeline.branches', 'changeline.newBranch', 'changeline.newTag', 'changeline.merge', 'changeline.rebase', 'changeline.resetHead', '-', 'changeline.stashChanges', 'changeline.unstashChanges', 'changeline.shelveChanges', 'changeline.changes.rollback', 'changeline.showLog', '-', 'changeline.pullRequests.create', 'changeline.pullRequests.show', 'changeline.github.share', 'changeline.gitlab.share', 'changeline.github.createGist', 'changeline.gitlab.createSnippet', 'changeline.github.syncFork', 'changeline.accounts', '-Current File', 'changeline.showDiff', 'changeline.showHistory', 'changeline.annotate', 'changeline.compareWithRevision', 'changeline.compareWithBranch', 'changeline.compareWithClipboard', 'changeline.rollbackFile', 'changeline.openInBrowser', '-More', 'changeline.changes.createPatch', 'changeline.applyPatch', 'changeline.manageRemotes', 'changeline.worktrees', 'changeline.clone', 'changeline.unshallow', 'changeline.showConsole'], 'Commands of the VCS Operations popup (⌥\\` / ⌃V), like *Menus and Toolbars* in JetBrains IDEs: command ids in their order, `-` for a separator and `-Title` for a section with a title. Commands for the current file are listed only when the active editor shows a file of a repository.', items=O(type='string'))),
    ('changeline.commit.useStagingArea', setting('boolean', False, 'Use the Git staging area (index) instead of changelists, like *Settings › Version Control › Git › Enable staging area* in JetBrains IDEs.')),
    ('changeline.commit.clickAction', setting('string', 'diff', 'What a click on a file in Local Changes does.', enum=['diff', 'source'], enumDescriptions=['Show the diff', 'Open the file'])),
    ('changeline.commit.subjectLengthLimit', setting('number', 72, 'Warn when the commit subject line is longer than this (0 = off).')),
    ('changeline.commit.bodyLineLengthLimit', setting('number', 72, 'Warn when a commit body line is longer than this (0 = off).')),
    ('changeline.commit.wrapWhenTypingReachesRightMargin', setting('boolean', False, 'Wrap the commit message when typing reaches the right margin (`changeline.commit.bodyLineLengthLimit`), like *Wrap when typing reaches right margin* in JetBrains IDEs.')),
    ('changeline.commit.messageInspections', setting('object', O(subjectLength=True, blankLine=True, bodyLineLength=True), 'Commit message inspections to apply (*Commit message inspections*): the subject line length (`changeline.commit.subjectLengthLimit`), the blank line between subject and body, and the length of body lines (`changeline.commit.bodyLineLengthLimit`).', properties=O(subjectLength=O(type='boolean', description='Limit the subject line length'), blankLine=O(type='boolean', description='Blank line between subject and body'), bodyLineLength=O(type='boolean', description='Limit the body line length')), additionalProperties=False)),
    ('changeline.commit.messageInspectionSeverity', setting('object', O(subjectLength='warning', blankLine='warning', bodyLineLength='warning'), 'Severity of each commit message inspection (*Severity* in Settings › Version Control › Commit): how its problems are shown below the message.', properties=O(subjectLength=O(type='string', enum=['error', 'warning', 'weakWarning', 'info'], default='warning'), blankLine=O(type='string', enum=['error', 'warning', 'weakWarning', 'info'], default='warning'), bodyLineLength=O(type='string', enum=['error', 'warning', 'weakWarning', 'info'], default='warning')))),
    ('changeline.commit.signOff', setting('boolean', False, 'Default for "Sign-off commit".')),
    ('changeline.commit.runHooks', setting('boolean', True, 'Default for "Run Git hooks".')),
    ('changeline.commit.analyzeCode', setting('boolean', False, 'Default for "Analyze code" before commit (checks VS Code problems in the committed files).')),
    ('changeline.commit.checkTodo', setting('boolean', True, 'Default for "Check TODO" before commit.')),
    ('changeline.commit.checksAfterCommit', setting('boolean', True, 'Default for "Run advanced checks after a commit is done": Run tests, Analyze code and Check TODO run after the commit instead of before it.')),
    ('changeline.commit.nonModal', setting('boolean', True, 'Commit from the Commit tool window (*Use non-modal commit interface*). Off: Commit opens the Commit Changes dialog in an editor tab with the files, the message and the options; the tab can be moved to a window of its own.')),
    ('changeline.commit.toggleControls', setting('boolean', False, 'Hide the commit message and the checkboxes in Local Changes until Commit is invoked; they hide again after the commit (*Toggle commit controls* in the advanced settings of JetBrains IDEs).')),
    ('changeline.commit.commitAllWhenNothingStaged', setting('boolean', False, 'With the staging area: Commit commits all tracked changes when nothing is staged (*Commit All when Nothing Is Staged*).')),
    ('changeline.commit.clearInitialMessage', setting('boolean', False, 'Clear the commit message after a commit (*Clear initial commit message*). Off: the message stays as the comment of the changelist, like in JetBrains IDEs.')),
    ('changeline.commit.largeFileLimit', setting('number', 50, 'Warn when committing files larger than this many MB (*Warn when committing files larger than*; 0 = off).')),
    ('changeline.commit.warnAboutBadFileNames', setting('boolean', True, 'Warn when committing files with names that might cause issues on other systems (reserved or invalid names on Windows; not checked on Windows).')),
    ('changeline.commit.reformatCode', setting('boolean', False, 'Default for "Reformat code" before commit (uses the formatter of the file\'s language).')),
    ('changeline.commit.optimizeImports', setting('boolean', False, 'Default for "Optimize imports" before commit (source.organizeImports).')),
    ('changeline.commit.testTask', setting('string', '', 'VS Code task run by the "Run tests" commit check (task label).')),
    ('changeline.commit.rearrangeCodeAction', setting('string', 'source.sortMembers', 'Code action kind run by the *Rearrange code* check before commit, e.g. `source.sortMembers`.')),
    ('changeline.commit.closeToolWindow', setting('boolean', False, 'Close the Commit tool window (the side bar with Local Changes) after a successful commit, like JetBrains IDEs can.')),
    ('changeline.commit.afterCommitTask', setting('string', '', 'VS Code task run after every commit (task label), like *Run tool* in the commit options of JetBrains IDEs. Empty: none.')),
    ('changeline.commit.warnAboutCrlf', setting('boolean', True, 'Warn if CRLF line separators are about to be committed: when core.autocrlf is neither true nor input and the file has no text, eol or crlf gitattribute (*Warn if CRLF line separators are about to be committed*).')),
    ('changeline.commit.showPushDialog', setting('boolean', True, 'Show the Push dialog for *Commit and Push*; when off, the branch is pushed to its upstream right away (*Show Push dialog for Commit and Push*).')),
    ('changeline.commit.showPushDialogOnlyForProtected', setting('boolean', False, 'Show the Push dialog for *Commit and Push* only when the branch goes to a protected branch (`changeline.push.protectedBranches`).')),
    ('changeline.commit.warnInDetachedHeadOrRebase', setting('boolean', True, 'Warn when committing in detached HEAD state or during a rebase.')),
    ('changeline.commit.todoPattern', setting('string', '\\b(TODO|FIXME)\\b', 'Regular expression of the *Check TODO* commit check (case-insensitive).')),
    ('changeline.commit.updateCopyright', setting('boolean', False, 'Default for "Update copyright" before commit: puts the notice of `changeline.commit.copyrightNotice` at the top of the committed files or updates the notice they have.')),
    ('changeline.commit.copyrightNotice', setting('string', '', 'Copyright notice of *Update copyright* (JetBrains copyright profile), without comment characters; the comment syntax follows the file type. `$year` is the current year, `$years` the range from the first year of the notice the file had, e.g. `Copyright (c) $years Jane Doe`. Several lines are allowed (`\\n`).', editPresentation='multilineText')),
    ('changeline.commit.copyrightScope', setting('string', '', 'Files *Update copyright* applies to: glob patterns relative to the repository, separated by `,` or `;`, e.g. `src/**/*.ts`. Empty: every file with a known comment syntax.')),
    ('changeline.commit.checkMaliciousDependencies', setting('boolean', True, 'Default for "Check malicious dependencies" before commit: the dependencies added to package.json, requirements*.txt and pyproject.toml are looked up in OSV.dev, and advisories of malicious packages (MAL-…) ask whether to commit anyway. Skipped when OSV.dev cannot be reached.')),
    ('changeline.commit.offerDeleteEmptyChangelist', setting('boolean', True, 'Offer to delete a changelist that became empty after a commit.')),
    ('changeline.changes.groupBy', setting('string', 'none', 'Grouping of the Local Changes tree.', enum=['none', 'directory'])),
    ('changeline.changes.groupByRepository', setting('boolean', True, 'Group changes by repository when the workspace has several.')),
    ('changeline.changes.showIgnored', setting('boolean', False, 'Show ignored files in Local Changes.')),
    ('changeline.diff.viewer', setting('string', 'jetbrains', 'Viewer for diffs.', enum=['jetbrains', 'native'], enumDescriptions=['JetBrains style viewer with chunk rollback and partial commit', 'VS Code diff editor'])),
    ('changeline.diff.ignoreWhitespace', setting('string', 'none', 'Default whitespace handling of the diff viewer.', enum=['none', 'trim', 'all', 'emptyLines', 'formatting', 'imports'], enumDescriptions=['Do not ignore', 'Trim whitespaces', 'Ignore whitespaces', 'Ignore whitespaces and empty lines', 'Ignore formatting (whitespace, empty lines and line breaks)', 'Ignore imports and formatting'])),
    ('changeline.diff.highlighting', setting('string', 'words', 'Default highlighting of the diff viewer.', enum=['words', 'lines', 'split', 'chars', 'none'], enumDescriptions=['Highlight words', 'Highlight lines', 'Highlight split changes', 'Highlight characters', 'Do not highlight'])),
    ('changeline.diff.softWraps', setting('boolean', False, 'Wrap long lines in the diff viewer instead of scrolling horizontally (*Use soft wraps* in JetBrains IDEs).')),
    ('changeline.diff.alignChanges', setting('boolean', False, 'Align the lines of changes in the side-by-side viewer with filler lines (*Align Changes*).')),
    ('changeline.diff.sideBySide', setting('boolean', True, 'Use the side-by-side viewer by default (otherwise unified).')),
    ('changeline.diff.collapseUnchanged', setting('boolean', False, 'Collapse unchanged fragments by default.')),
    ('changeline.diff.contextLines', setting('number', 4, 'Context lines kept around changes when unchanged fragments are collapsed.')),
    ('changeline.diff.showInSeparateWindow', setting('boolean', False, 'Open diffs in a window of their own instead of an editor tab (*Show Diff in Separate Window*; JetBrains\' *Open Diff as Editor Tab* turned off). Also in the Diff Settings menu of the diff viewer.')),
    ('changeline.externalDiff.command', setting('string', '', 'Command of an external diff tool (*Use external diff tool*), with the placeholders `$LEFT`, `$RIGHT`, `$LEFT_TITLE` and `$RIGHT_TITLE`, e.g. `bcompare $LEFT $RIGHT`. The diff viewer then offers *Show Diff in External Tool*. [Test Diff](command:changeline.externalDiff.test) · [Test Three-Side Diff](command:changeline.externalDiff.testThreeSide)')),
    ('changeline.externalMerge.command', setting('string', '', 'Command of an external merge tool (*Use external merge tool*), with the placeholders `$BASE`, `$LEFT`, `$RIGHT` and `$OUTPUT`, e.g. `meld $LEFT $BASE $RIGHT -o $OUTPUT`. The merge window then offers *Merge in External Tool*.')),
    ('changeline.externalDiff.tools', setting('array', [], 'External diff tools per file type: entries whose `pattern` (wildcards, several separated by `;`) matches the file name are used, else `changeline.externalDiff.command`; when several match, the tool is chosen by its `name`. The three-side viewer also passes `$BASE`. [Test Diff](command:changeline.externalDiff.test) · [Test Three-Side Diff](command:changeline.externalDiff.testThreeSide)', items=O(type='object', properties=O(name=O(type='string'), pattern=O(type='string'), command=O(type='string')), required=['pattern', 'command']))),
    ('changeline.externalMerge.tools', setting('array', [], 'External merge tools per file type: entries whose `pattern` matches the file name are used, else `changeline.externalMerge.command`; when several match, the tool is chosen by its `name`.', items=O(type='object', properties=O(name=O(type='string'), pattern=O(type='string'), command=O(type='string')), required=['pattern', 'command']))),
    ('changeline.externalMerge.trustExitCode', setting('boolean', False, 'Trust the exit code of the external merge tool (*Trust process exit code*): 0 marks the file as resolved without asking, any other code leaves it unresolved.')),
    ('changeline.merge.autoApplyNonConflicting', setting('boolean', False, 'Apply non-conflicting changes automatically when the merge window opens (*Automatically apply non-conflicting changes* in JetBrains IDEs).')),
    ('changeline.log.branchClickAction', setting('string', 'navigate', 'What a single click on a branch in the branches pane of the log does; a double click does the other.', enum=['navigate', 'filter'], enumDescriptions=['Navigate to the branch tip', 'Filter the log by the branch'])),
    ('changeline.log.indexing', setting('boolean', True, 'Index the history of the repositories in the background (*Enable Git log indexing*): the log filters by text, user and date without asking git and keeps the graph of the matching commits, and Search Commits looks through every message.')),
    ('changeline.log.showSignatures', setting('boolean', True, 'Show the signature status of commits (GPG, SSH, X.509) in a column of the log once signed commits are shown, like the commit signature column of JetBrains IDEs.')),
    ('changeline.log.showChecks', setting('boolean', True, 'Show the CI status (GitHub checks, GitLab pipelines) of commits in the log: a column in the commit list and the details of the selected commit.')),
    ('changeline.log.pageSize', setting('number', 1000, 'Number of commits loaded at once in the log.')),
    ('changeline.log.order', setting('string', 'date', 'Commit order in the log.', enum=['date', 'topo'], enumDescriptions=['By date (--date-order)', 'Topologically (--topo-order)'])),
    ('changeline.log.dateFormat', setting('string', 'relative', 'Initial date format of the log.', enum=['relative', 'absolute'])),
    ('changeline.log.datePattern', setting('string', '', 'Date pattern of the log and the file history, e.g. `dd.MM.yyyy HH:mm` (tokens yyyy, yy, MM, M, dd, d, HH, mm), like *Settings › Appearance › Date Formats* in JetBrains IDEs. With relative dates only older dates use it. Empty: the date format of the language.')),
    ('changeline.log.issuePreviewDelay', setting('number', 500, 'Show the issue preview on hover over an issue id in the log after this many milliseconds: the title and state from GitHub or GitLab, else the link (*Show the issue preview on hover over an issue id in*). 0 = off.', minimum=0)),
    ('changeline.history.limit', setting('number', 0, 'Limit the file history to this many revisions (*Limit history to N rows*). 0 = unlimited.', minimum=0)),
    ('changeline.annotate.showAuthor', setting('boolean', True, 'Show the author in annotations.')),
    ('changeline.annotate.showDate', setting('boolean', True, 'Show the date in annotations.')),
    ('changeline.annotate.showCommitHash', setting('boolean', False, 'Show the commit hash in annotations.')),
    ('changeline.annotate.showCommitNumber', setting('boolean', False, 'Show the commit number in annotations: the position of the commit in the history of the file, the oldest being 1.')),
    ('changeline.annotate.colors', setting('string', 'age', 'Background of annotations.', enum=['age', 'author', 'none'])),
    ('changeline.annotate.nameFormat', setting('string', 'full', 'How author names are shown in annotations (JetBrains "Names").', enum=['full', 'first', 'last', 'initials', 'email'])),
    ('changeline.codeVision.author', setting('boolean', True, 'Show the author of most of the lines above classes and functions (JetBrains Code Vision *Code author*). A click annotates the file.')),
    ('changeline.codeVision.authorPosition', setting('string', 'above', 'Where the code author hint is shown (JetBrains Code Vision position).', enum=['above', 'right'], enumDescriptions=['Above the declaration', 'On the right of the declaration line'])),
    ('changeline.annotate.onOpen', setting('boolean', False, 'Annotate files of a repository with Git Blame as soon as they are opened in the editor (*Load file annotations from VCS when file is opened in editor*).')),
    ('changeline.annotate.ignoreWhitespace', setting('boolean', False, 'Ignore whitespace changes when annotating (git blame -w).')),
    ('changeline.annotate.detectMovementsWithinFile', setting('boolean', False, 'Attribute lines moved or copied within the file to their original commit (git blame -M, *Detect Movements Within File*).')),
    ('changeline.annotate.detectMovementsAcrossFiles', setting('boolean', False, 'Attribute lines moved or copied from other files to their original commit (git blame -C, *Detect Movements Across Files*).')),
    ('changeline.annotate.showCommitTimestamp', setting('boolean', False, 'Show and color by the commit timestamp instead of the author timestamp (*Show Commit Timestamp*).')),
    ('changeline.annotate.datePattern', setting('string', '', 'Date pattern of annotations, e.g. `dd.MM.yyyy` or `yy-MM-dd HH:mm` (tokens yyyy, yy, MM, M, dd, d, HH, mm). Empty: ISO date.')),
    ('changeline.saveChanges', setting('string', 'shelve', 'How local changes are put aside before smart checkout, update and rebase, like *Save changes* in JetBrains IDEs.', enum=['stash', 'shelve'], enumDescriptions=['Stash', 'Shelve'])),
    ('changeline.update.method', setting('string', 'ask', 'How "Update Project" integrates incoming changes.', enum=['ask', 'merge', 'rebase', 'branchDefault', 'reset'], enumDescriptions=['Ask with the Update Project dialog', 'Merge', 'Rebase', 'Use the branch configuration (pull.rebase / branch.<name>.rebase)', 'Reset to the remote branch (drops local commits)'])),
    ('changeline.update.filterPaths', setting('array', [], 'Paths the update information (*View Commits*, *Show Files*) is filtered by (*Filter "Update Project" information by paths*).', items={'type': 'string'})),
    ('changeline.update.submodules', setting('boolean', True, 'Update submodules (`git submodule update --init --recursive`) after "Update Project".')),
    ('changeline.branches.showRecent', setting('boolean', True, 'Show the recently checked out branches in the branches popup (*Show Recent Branches*).')),
    ('changeline.branches.showTags', setting('boolean', True, 'Show tags in the branches popup (*Show Tags*).')),
    ('changeline.update.showUpdateInfo', setting('boolean', False, 'Open the commits of an Update Project right away instead of offering them in a notification (*Automatically open the \'Update info\' tab*).')),
    ('changeline.update.checkIncoming', setting('boolean', False, 'Mark branches with commits on the remote that are not fetched yet in the branches popup, using `git ls-remote` (*Check remote for incoming changes*).')),
    ('changeline.branches.nameCleanupSymbol', setting('string', '_', 'Character that replaces spaces in new branch names (*Branch name cleanup symbol*).')),
    ('changeline.branches.restoreWorkspace', setting('boolean', True, 'Restore workspace on branch switching like JetBrains IDEs: the editors open on a branch are closed when another branch is checked out and opened again when the branch is checked out again; the breakpoints of the branch come back with it.')),
    ('changeline.branches.groupByPrefix', setting('boolean', True, 'Group branches with a prefix (`feature/…`) into folders in the branches popup, like *Group by Prefix* in JetBrains IDEs.')),
    ('changeline.branches.syncControl', setting('boolean', True, 'Synchronous branch control: with several repositories, branch operations from the branches popup are executed on all repositories (*Execute branch operations on all roots*).')),
    ('changeline.push.autoUpdateOnReject', setting('string', 'ask', 'What to do when a push is rejected because the remote has new commits.', enum=['ask', 'merge', 'rebase'], enumDescriptions=['Ask', 'Merge the remote changes and push again', 'Rebase onto the remote changes and push again'])),
    ('changeline.push.protectedBranches', setting('array', ['master', 'main'], 'Protected branches: they cannot be force-pushed, and commits pushed to them cannot be rewritten (undo, edit message, squash, drop, interactive rebase). Each entry is a regular expression for the whole branch name, e.g. `release-\\d+`, or a name with `*` wildcards, e.g. `release/*`.', items=O(type='string'))),
    ('changeline.push.loadProtectionRules', setting('boolean', False, 'Also treat the branches protected on GitHub or GitLab as protected in every repository (*Load branch protection rules from GitHub*). Repositories whose server has an account in *Manage GitHub and GitLab Accounts* load the rules anyway.')),
    ('changeline.cherryPick.addSourceReference', setting('boolean', True, 'Add the "cherry picked from commit ..." suffix (-x) when picking commits pushed to protected branches (`changeline.push.protectedBranches`).')),
    ('changeline.shelf.removeAfterUnshelve', setting('boolean', False, 'Remove successfully applied files from the shelf.')),
    ('changeline.clone.recurseSubmodules', setting('boolean', True, 'Clone submodules recursively by default (*Recursively clone submodules*).')),
    ('changeline.worktrees.setupScript', setting('string', '', 'Default of *Run setup script* in the Create Worktree dialog: the absolute path of a script run in the new worktree with its path as argument, or a command line run by the shell. Output goes to the Git console; a failure or a run longer than five minutes is reported and the worktree is kept. Ignored files listed in `.worktreeinclude` (gitignore syntax) are copied into new worktrees.')),
    ('changeline.fetch.tags', setting('string', 'auto', 'Which tags *Fetch*, *Update Project* and auto fetch get (*Fetch tags*).', enum=['auto', 'sync', 'always', 'never'], enumDescriptions=['Tags that point to fetched commits (git default)', 'Also remove local tags that were deleted on the remote (--prune-tags)', 'All tags (--tags)', 'No tags (--no-tags)'])),
    ('changeline.addNewFiles', setting('string', 'ask', 'What happens when a file is created in VS Code inside a repository (*When files are created*).', enum=['ask', 'silently', 'never'], enumDescriptions=['Ask whether to add it to Git', 'Add it to Git silently', 'Do not add it'])),
    ('changeline.patch.afterCreate', setting('string', 'ask', 'What happens after a patch was saved to a file (*When patch is created*).', enum=['ask', 'reveal', 'nothing'], enumDescriptions=['Ask whether to show it in the file manager', 'Show it in the file manager', 'Do nothing'])),
    ('changeline.removeDeletedFiles', setting('string', 'ask', 'With the staging area: what happens when a tracked file is deleted in VS Code (*When files are deleted*). Without it the deletion is a change of its changelist anyway.', enum=['ask', 'silently', 'never'], enumDescriptions=['Ask whether to stage the deletion', 'Stage the deletion silently', 'Do nothing'])),
    ('changeline.hosting.connectionTimeout', setting('number', 5, 'Seconds to wait for GitHub and GitLab to answer before a request fails (*Connection timeout*). 0 waits without limit.', minimum=0)),
    ('changeline.github.cloneUsingSsh', setting('boolean', False, 'Clone GitHub repositories and share projects on GitHub using SSH instead of HTTPS (*Clone git repositories using ssh*).')),
    ('changeline.gitlab.cloneUsingSsh', setting('boolean', False, 'Clone GitLab projects and share projects on GitLab using SSH instead of HTTPS (*Clone using SSH*).')),
    ('changeline.pullRequests.markViewedOnOpen', setting('boolean', False, 'Mark a file of a pull or merge request as viewed when its diff is opened (*Automatically mark opened files as viewed*).')),
    ('changeline.pullRequests.unreadMarkers', setting('boolean', True, 'Mark pull and merge requests with updates since you last opened them (*Enable unread markers on pull requests*).')),
    ('changeline.pullRequests.increasedThreadMargins', setting('boolean', True, 'Keep the wide margins around review threads in the diff viewer. Off: less horizontal space around the comments (*Keep increased margins for Diff threads*).')),
    ('changeline.pullRequests.reviewMode', setting('boolean', True, 'Turn on Review Mode when the branch of a pull or merge request is checked out: the editor marks the changes against the base of the request.')),
    ('changeline.addNewFilesFromOutside', setting('boolean', False, 'With `changeline.addNewFiles` set to silently: also add files created outside VS Code, e.g. by build tools or the terminal (*Including files created outside the IDE*).')),
    ('changeline.patch.detectInClipboard', setting('boolean', False, 'Offer to apply a patch found in the clipboard when the window gets focus (*Analyze and apply patch from clipboard on the fly*).')),
    ('changeline.shelf.showRecentlyDeleted', setting('boolean', True, 'Show the Recently Deleted node with deleted and already unshelved changes in the Shelf view.')),
    ('changeline.shelf.groupByDirectory', setting('boolean', False, 'Group the files of shelved changelists by directory.')),
    ('changeline.shelf.combineWithStashes', setting('boolean', False, 'Show the stashes in the Shelf view instead of a Stash view of their own (*Combine stashes and shelves in one tab*).')),
    ('changeline.shelf.shelveBaseRevisions', setting('boolean', False, 'Store the base version of each shelved file with the shelf, so Unshelve can merge with local changes even when the commit the changes were shelved on no longer exists (*Shelve base revisions of files under distributed version control systems*).')),
    ('changeline.shelf.location', setting('string', '', 'Folder of the shelf (*Change Shelves Location*). Relative paths are below the first workspace folder, e.g. `.shelf` to keep it with the project. Empty: the extension\'s workspace storage.')),
    ('changeline.confirmDropCommits', setting('boolean', True, 'Ask for confirmation to drop commits from the log (*Ask for confirmation to drop commits*).')),
    ('changeline.stash.showDiffWith', setting('string', 'local', 'What *Show Diff* on a stashed file compares the stashed version with.', enum=['local', 'parent'], enumDescriptions=['The local version', 'The parent commit of the stash'])),
    ('changeline.autoFetch.interval', setting('number', 0, 'Fetch all remotes every N minutes (0 = off).')),
    ('changeline.statusBar.showBranch', setting('boolean', True, 'Show the current branch in the status bar.')),
    ('changeline.decorations.highlightDirectories', setting('boolean', False, 'Color folders that contain changed files in the Explorer (*Highlight directories that contain modified files*). Works together with `changeline.decorations.explorer`.')),
    ('changeline.changelists.highlightInactive', setting('boolean', False, 'Highlight files from changelists that are not active in the Explorer and in editor tabs (*Highlight files from non-active changelists*).')),
    ('changeline.changelists.moveChangesOnCreate', setting('boolean', False, 'New Changelist moves the changes selected in Local Changes into the new changelist (registry key *vcs.changelist.move.changes.on.create* in JetBrains IDEs).')),
    ('changeline.changelists.createAutomatically', setting('boolean', False, 'Put changes taken from a commit (Cherry-Pick / Revert Selected Changes) into a new changelist named after the commit (*Create changelists automatically*).')),
    ('changeline.changelists.allowPartial', setting('boolean', True, 'Allow putting changes within one file into different changelists (partial changelists). Off: a file belongs to one changelist as a whole, and editing a file of a non-active changelist is a changelist conflict.')),
    ('changeline.changelists.conflictTracking', setting('boolean', False, 'Show dialog on attempt to edit file from inactive changelist (only without partial changelists, `changeline.changelists.allowPartial`).')),
    ('changeline.changelists.highlightConflicts', setting('boolean', True, 'Highlight files with changelist conflicts in the Explorer and in editor tabs (only without partial changelists).')),
    ('changeline.changelists.removeEmptyInactive', setting('string', 'ask', 'What happens to an empty changelist when another one is made active.', enum=['ask', 'silently', 'never'], enumDescriptions=['Ask whether to delete it', 'Delete it silently', 'Keep it'])),
    ('changeline.gutter.whitespaceOnlyColor', setting('boolean', False, 'Mark lines with whitespace-only modifications in a different color in the gutter (*Show whitespace-only modifications in a different color*), next to the change markers of VS Code.')),
    ('changeline.decorations.recentDays', setting('number', 0, 'Highlight files committed in the last N days on the current branch in the Explorer (*Highlight files changed in the last N days*). 0 = off.', minimum=0)),
    ('changeline.decorations.explorer', setting('boolean', False, 'Color files in the Explorer by their Git status (JetBrains file status colors), ignored files included. Usually the built-in Git extension already does this.')),
    ('changeline.issueNavigation', setting('array', [], 'Issue navigation like in JetBrains IDEs: issue IDs in commit messages that match `pattern` (a regular expression) link to `link`, where `$0` is the whole match and `$1`… its groups. `#123` links to GitHub and GitLab issues automatically. Edit the links with *Configure Issue Navigation...*, which also adds JIRA and YouTrack patterns.', items=O(type='object', properties=O(pattern=O(type='string'), link=O(type='string')), required=['pattern', 'link']))),
    ('changeline.github.enterpriseHosts', setting('array', [], 'Host names of GitHub Enterprise servers (e.g. `git.example.com`) for the Pull Requests tool window.', items=O(type='string'))),
    ('changeline.gitlab.oauthApplications', setting('array', [], 'OAuth applications of GitLab servers for *Log In to Custom Server* (*Custom Server OAuth Applications*): one `https://gitlab.example.com=client_id` per entry. The application is non-confidential, with the scopes `api` and `read_user` and the redirect URI `vscode://marlonlange.changeline/gitlab-oauth`.', items=O(type='string'))),
    ('changeline.gitlab.hosts', setting('array', [], 'Host names of self-managed GitLab servers. Hosts containing "gitlab." are detected automatically.', items=O(type='string'))),
    ('changeline.lineStatus.enabled', setting('string', 'auto', 'Gutter markers for changed lines (with VS Code\'s inline diff to roll back a change). `auto` turns them on when the built-in Git support is disabled.', enum=['auto', 'on', 'off'])),
    ('changeline.askpass.enabled', setting('boolean', True, 'Ask for credentials and SSH passphrases in VS Code input boxes.')),
    ('changeline.useCredentialHelper', setting('boolean', True, 'Use the credential helpers configured in Git (e.g. the keychain) for fetch, pull and push (*Use credential helper*). Off: remote commands run with `-c credential.helper=`, so the credentials come only from Changeline: the accounts, the passwords remembered with *Remember* and the prompts.')),
    ('changeline.console.showOutput', setting('boolean', True, 'Write git output of operations to the Changeline Console.')),
    ('changeline.jetbrainsKeymap', setting('boolean', False, 'Enable JetBrains Git shortcuts: ⌘K commit, ⇧⌘K push, ⌘T update project, ⌘D diff, ⌥⌘Z rollback, ⌘9 log, ⌘0 commit tool window (Ctrl on Windows/Linux). **Overrides VS Code shortcuts such as the ⌘K chord.**')),
]))

def color(id, desc, dark, light, hc=None):
    return O(id=id, description=desc, defaults=O(dark=dark, light=light, highContrast=hc or dark, highContrastLight=light))
colors = [
    color('changeline.modifiedForeground', 'Modified files (JetBrains blue).', '#6897BB', '#0032A0'),
    color('changeline.addedForeground', 'Added files.', '#629755', '#067D17'),
    color('changeline.deletedForeground', 'Deleted files (scheduled for deletion, *Deleted*).', '#8C8C8C', '#6C6C6C'),
    color('changeline.deletedFromFileSystemForeground', 'Files deleted from the file system but not yet removed from Git (*Deleted from file system*).', '#8C8C8C', '#6C6C6C'),
    color('changeline.copiedForeground', 'Copied files (*Copied*).', '#629755', '#067D17'),
    color('changeline.renamedForeground', 'Renamed / moved files.', '#6897BB', '#0032A0'),
    color('changeline.unversionedForeground', 'Unversioned files.', '#D1675A', '#993300'),
    color('changeline.conflictForeground', 'Files with merge conflicts.', '#D5756C', '#E10000'),
    color('changeline.changelistConflictForeground', 'Files with a changelist conflict: edited while they belong to a changelist that is not active (*Changelist conflict*).', '#D5756C', '#E10000'),
    color('changeline.ignoredForeground', 'Ignored files.', '#848504', '#827717'),
    color('changeline.addedInactiveChangelistForeground', 'Added files from changelists that are not active (*Added in not active changelist*, `changeline.changelists.highlightInactive`).', '#7E9F76', '#4E8A48'),
    color('changeline.modifiedInactiveChangelistForeground', 'Modified files from changelists that are not active (*Modified in not active changelist*, `changeline.changelists.highlightInactive`).', '#7C98B3', '#4B6A9B'),
    color('changeline.immediateChangedChildrenForeground', 'Folders that directly contain changed files (`changeline.decorations.highlightDirectories`, *Have immediate changed children*).', '#6897BB', '#0032A0'),
    color('changeline.changedDescendantsForeground', 'Folders with changed files further below (`changeline.decorations.highlightDirectories`, *Have changed descendants*).', '#7E9BB5', '#5C6F9E'),
    color('changeline.recentlyChangedForeground', 'Files changed in the last days (`changeline.decorations.recentDays`).', '#D5B778', '#9E880D'),
    *[color(f'changeline.logRoot{i + 1}', f'Color {i + 1} of the repositories in the log of all repositories (the color stripe of the commits and Go to Hash/Branch/Tag).', c, c) for i, c in enumerate(['#c159c6', '#d9574c', '#39afab', '#a8a23a', '#8b7ad6', '#e07938', '#4fa1d4', '#d1609b', '#7aa34a', '#5fa74a', '#4b8fe2', '#e0a03a'])],
    color('changeline.gutterStagedAdded', 'Gutter marker of staged added lines (the hollow marker while the staging area is on).', '#81B88B', '#48985D'),
    color('changeline.gutterStagedModified', 'Gutter marker of staged modified lines (the hollow marker while the staging area is on).', '#1B81A8', '#2090D3'),
    color('changeline.gutterStagedDeleted', 'Gutter marker of staged deleted lines (the hollow marker while the staging area is on).', '#CA4B51', '#E51400'),
    color('changeline.gutterWhitespaceModified', 'Gutter marker of lines with whitespace-only modifications (`changeline.gutter.whitespaceOnlyColor`).', '#6E6E6E', '#A0A0A0'),
    color('changeline.reviewModeForeground', 'Gutter and overview ruler markers of Review Mode: lines that differ from the base of the pull or merge request.', '#D36EB5', '#B5479B'),
]

contributes = O()
contributes['viewsContainers'] = O(
    activitybar=[O(id='changeline-commit', title='Commit', icon='media/commit.svg')],
    panel=[O(id='changeline-panel', title='Git', icon='media/git.svg'), O(id='changeline-pullrequests', title='Pull Requests', icon='media/pull-request.svg')],
)
contributes['views'] = O([
    ('changeline-commit', [
        O(id='changeline.changes', name='Local Changes', icon='media/commit.svg', contextualTitle='Commit'),
        O(type='webview', id='changeline.commitMessage', name='Commit Message', contextualTitle='Commit', when='changeline.hasRepository && (!config.changeline.commit.toggleControls || changeline.commitControlsShown)'),
        O(id='changeline.shelf', name='Shelf', visibility='collapsed', contextualTitle='Commit'),
        O(id='changeline.stash', name='Stash', visibility='collapsed', contextualTitle='Commit', when='changeline.hasRepository && !config.changeline.shelf.combineWithStashes'),
    ]),
    ('changeline-panel', [
        O(type='webview', id='changeline.log', name='Log', contextualTitle='Git'),
        O(id='changeline.revision', name='Repository at Revision', contextualTitle='Git', when='changeline.revisionTree'),
        O(id='changeline.worktrees', name='Worktrees', contextualTitle='Git', visibility='collapsed', when='changeline.hasRepository && (changeline.multipleWorktrees || changeline.worktreesTab)'),
    ]),
    ('changeline-pullrequests', [
        O(type='webview', id='changeline.pullRequests', name='Pull Requests', contextualTitle='Pull Requests', when='changeline.hasRepository'),
    ]),
])
contributes['viewsWelcome'] = [
    O(view='changeline.changes', contents='No Git repository found in this workspace.\n[Create Git Repository](command:changeline.init)\n[Clone Repository](command:changeline.clone)', when='!changeline.hasRepository'),
    O(view='changeline.shelf', contents='Shelf is empty. Use "Shelve Changes" in Local Changes to put changes aside.\n[Import Patches](command:changeline.shelf.importPatch)'),
    O(view='changeline.stash', contents='No stashes.\n[Stash Changes](command:changeline.stashChanges)'),
]
nls = O()

def localize(key, text):
    nls[key] = text
    return f'%{key}%'

def short(id):
    return id[len('changeline.'):] if id.startswith('changeline.') else id

for c in commands:
    c['title'] = localize(f"command.{short(c['command'])}", c['title'])
for container in contributes.get('viewsContainers', {}).values():
    for v in container:
        v['title'] = localize(f"viewsContainer.{v['id']}", v['title'])
for views in contributes.get('views', {}).values():
    for v in views:
        v['name'] = localize(f"view.{short(v['id'])}", v['name'])
        if 'contextualTitle' in v:
            v['contextualTitle'] = localize(f"view.{short(v['id'])}.contextualTitle", v['contextualTitle'])
for i, w in enumerate(contributes.get('viewsWelcome', [])):
    w['contents'] = localize(f"viewsWelcome.{short(w['view'])}.{i}", w['contents'])
for s in submenus:
    s['label'] = localize(f"submenu.{short(s['id'])}", s['label'])
for key, prop in configuration['properties'].items():
    for field in ('description', 'markdownDescription'):
        if field in prop:
            prop[field] = localize(f"config.{short(key)}", prop[field])
    if 'enumDescriptions' in prop:
        prop['enumDescriptions'] = [localize(f"config.{short(key)}.{value}", text) for value, text in zip(prop['enum'], prop['enumDescriptions'])]
    for sub, sub_prop in prop.get('properties', {}).items():
        if 'description' in sub_prop:
            sub_prop['description'] = localize(f"config.{short(key)}.{sub}", sub_prop['description'])
for color in colors:
    color['description'] = localize(f"color.{short(color['id'])}", color['description'])

contributes['commands'] = commands
contributes['menus'] = menus
contributes['submenus'] = submenus
contributes['keybindings'] = keybindings
contributes['configuration'] = configuration
contributes['colors'] = colors

pkg = O([
    ('name', 'changeline'),
    ('displayName', 'Changeline – Changelists, Shelf & Git Log'),
    ('description', 'Changelists, partial commits, shelf, Git log with graph, branches popup, three-way merge, interactive rebase and pull requests for VS Code: the Git workflow known from JetBrains IDEs. Not affiliated with JetBrains.'),
    ('version', pkg.get('version', '0.1.0')),
    ('publisher', 'marlonlange'),
    ('license', 'MIT'),
    ('repository', O(type='git', url='https://github.com/marlonlng/changeline.git')),
    ('bugs', O(url='https://github.com/marlonlng/changeline/issues')),
    ('homepage', 'https://github.com/marlonlng/changeline#readme'),
    ('icon', 'media/icon.png'),
    ('engines', O(vscode='^1.90.0')),
    ('categories', ['SCM Providers', 'Other']),
    ('keywords', ['git', 'jetbrains', 'phpstorm', 'intellij', 'changelist', 'shelf', 'git log', 'merge', 'rebase', 'blame']),
    ('activationEvents', ['onStartupFinished']),
    ('main', './dist/extension.js'),
    ('l10n', './l10n'),
    ('contributes', contributes),
    ('scripts', O([
        ('build', 'node esbuild.mjs'),
        ('watch', 'node esbuild.mjs --watch'),
        ('package:build', 'node esbuild.mjs --production'),
        ('typecheck', 'tsc -p tsconfig.json --noEmit && tsc -p webview-src/tsconfig.json'),
        ('manifest', 'python3 scripts/gen-manifest.py'),
        ('test:unit', 'tsc -p tsconfig.json && node --test "out/test/unit/*.test.js" "out/test/integration/*.test.js"'),
        ('test:e2e', 'node esbuild.mjs && tsc -p tsconfig.json && node out/test/e2e/runTests.js'),
        ('vscode:prepublish', 'node esbuild.mjs --production'),
        ('package', 'vsce package --no-dependencies'),
    ])),
    ('dependencies', pkg.get('dependencies', {})),
    ('devDependencies', pkg.get('devDependencies', {})),
])
if 'private' in pkg: del pkg['private']
json.dump(pkg, open('package.json', 'w'), indent='\t', ensure_ascii=False)
open('package.json', 'a').write('\n')
json.dump(nls, open('package.nls.json', 'w'), indent='\t', ensure_ascii=False)
open('package.nls.json', 'a').write('\n')
try:
    de = json.load(open('package.nls.de.json'))
except FileNotFoundError:
    de = {}
missing = [k for k in nls if k not in de]
stale = [k for k in de if k not in nls]
if missing or stale:
    print(f'package.nls.de.json: {len(missing)} missing, {len(stale)} stale')
    for k in missing:
        print('  missing', k)
    for k in stale:
        print('  stale', k)
print(len(commands), 'commands')
