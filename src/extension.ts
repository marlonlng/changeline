import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BlameController, registerAnnotateCommands } from './annotate';
import { AskpassServer, markAuthenticationFailed } from './askpass/askpassServer';
import { ChangelistManager } from './changelists';
import { ChangelistConflicts } from './changelistConflicts';
import { CodeAuthorLens } from './codeAuthor';
import { removeIfEmpty } from './commands/changelistPicker';
import { registerBranchCommands } from './commands/branches';
import { registerChangesCommands } from './commands/changes';
import { commandDialogOverlay, makeRegistrar } from './commands/common';
import { registerFileCommands, watchClipboardPatches, watchCreatedFiles, watchDeletedFiles } from './commands/files';
import { registerLineStatusCommands } from './commands/lineStatus';
import { registerHistoryCommands } from './commands/history';
import { registerRemoteCommands } from './commands/remote';
import { registerStashShelfCommands } from './commands/stashShelf';
import { registerWorktreeCommands } from './commands/worktrees';
import { registerExtraCommands } from './commands/extras';
import * as multi from './commands/multiBranch';
import * as hosting from './hosting/service';
import { CommitController } from './commit';
import { GIT_SCHEME, GitContentProvider, TEXT_SCHEME, TextContentProvider } from './content';
import { findGit, GitCli } from './git/gitCli';
import { fetchDefaults, Repository } from './git/repository';
import { RepositoryManager } from './git/repositoryManager';
import { services, setServices } from './services';
import { ShelfManager } from './shelf';
import { StagedMarkers } from './stagedMarkers';
import { StatusBar } from './statusBar';
import { config, onAuthenticationFailure } from './util';
import type { DialogOverlay } from './webviews/dialogOverlay';
import { setDialogResponder } from './webviews/dialogPanel';
import { DiffPanel } from './webviews/diffPanel';
import { MergePanel } from './webviews/mergePanel';
import { openDiff } from './diff';
import { ChangesView } from './views/changesView';
import { CommitMessageView } from './views/commitMessageView';
import { StatusDecorationProvider } from './views/decorations';
import { LogController, LogViewProvider } from './views/logController';
import { createPullRequest, PullRequestsView } from './views/pullRequestsView';
import { ScmIntegration } from './views/scmProvider';
import { BranchWorkspace, ChangelistContext } from './branchWorkspace';
import { LogIndexes } from './git/logIndexes';
import { RevisionTreeView } from './views/revisionTreeView';
import type { PrEditorComment } from './views/prEditorComments';
import { WorktreesView } from './views/worktreesView';
import { ShelfView } from './views/shelfView';
import { StashView } from './views/stashView';
import { requestOffer } from './webviews/pushPanel';
import { ConsoleBuffer } from './shared/consoleBuffer';

export interface ChangelineApi {
	readonly repositories: () => { root: string; branch?: string }[];
	readonly _test: { changesView: ChangesView; commit: CommitController; logView: LogViewProvider; blame: BlameController; services: typeof services; multi: typeof multi; pullRequests: PullRequestsView; hosting: typeof hosting; scm: ScmIntegration; setDialogResponder: typeof setDialogResponder; diffPanel: () => DiffPanel | undefined; commitDialogs: DialogOverlay; conflicts: ChangelistConflicts; shelfView: ShelfView; revisionTree: RevisionTreeView; worktreesView: WorktreesView; statusBar: StatusBar; stagedMarkers: StagedMarkers; codeAuthor: CodeAuthorLens; decorations: StatusDecorationProvider; changelistContext: ChangelistContext; handleToolUri: typeof handleToolUri; openDiff: typeof openDiff; requestOffer: typeof requestOffer; logControllers: () => LogController[]; mergePanel: () => MergePanel | undefined };
}

export async function activate(context: vscode.ExtensionContext): Promise<ChangelineApi | undefined> {
	const output = vscode.window.createOutputChannel(vscode.l10n.t('Changeline Console'), { log: true });
	context.subscriptions.push(output);
	const consoleBuffer = new ConsoleBuffer();
	const write = (level: 'info' | 'warn' | 'error', line: string) => {
		consoleBuffer.append(line);
		output[level](line);
	};

	let found: { path: string; version: string };
	try {
		const builtinGitPath = vscode.workspace.getConfiguration('git').get<string | string[]>('path');
		const hints = [config<string>('path', ''), ...(Array.isArray(builtinGitPath) ? builtinGitPath : [builtinGitPath])];
		found = await findGit(hints);
	} catch (e) {
		const choice = await vscode.window.showErrorMessage(vscode.l10n.t('Changeline: {0}', (e as Error).message), vscode.l10n.t('Open Settings'));
		if (choice) {
			void vscode.commands.executeCommand('workbench.action.openSettings', 'changeline.path');
		}
		return undefined;
	}
	write('info', `Using git ${found.version} at ${found.path}`);

	const scriptsDir = path.join(context.globalStorageUri.fsPath, 'scripts');
	await fs.promises.mkdir(scriptsDir, { recursive: true });
	const seqEditor = path.join(scriptsDir, 'sequence-editor.sh');
	await fs.promises.writeFile(seqEditor, '#!/bin/sh\ncat "$CHANGELINE_REBASE_TODO" > "$1"\n', { mode: 0o755 });
	await fs.promises.chmod(seqEditor, 0o755);

	let askpassEnv: NodeJS.ProcessEnv = {};
	if (config('askpass.enabled', true)) {
		try {
			const askpass = new AskpassServer(scriptsDir, context.extensionPath, {
				secrets: context.secrets,
				accountToken: async (host) => {
					const { accountToken, defaultAccount } = await import('./hosting/service');
					for (const kind of ['github', 'gitlab'] as const) {
						const token = await accountToken(kind, host);
						if (token) {
							return { login: defaultAccount(kind, host)?.login ?? (kind === 'github' ? 'x-access-token' : 'oauth2'), token };
						}
					}
					if (host === 'github.com') {
						const session = await vscode.authentication.getSession('github', ['repo'], { silent: true });
						return session ? { login: 'x-access-token', token: session.accessToken } : undefined;
					}
					return undefined;
				},
			});
			onAuthenticationFailure(markAuthenticationFailed);
			await askpass.start();
			askpassEnv = await askpass.env();
			context.subscriptions.push(askpass);
		} catch (e) {
			write('warn', `Credential prompts are disabled: ${(e as Error).message}`);
		}
	}

	const git = new GitCli(found.path, found.version, (line, kind) => {
		if (kind === 'command') {
			write('info', line);
		} else if (kind === 'error') {
			write('error', line);
		} else {
			output.trace(line);
			if (config('console.showOutput', true)) {
				for (const l of line.split(/\r?\n/).filter((x) => x.trim() && !/\d+%/.test(x))) {
					write('info', `  ${l}`);
				}
			}
		}
	}, askpassEnv);

	const repos = new RepositoryManager(git);
	const changelists = new ChangelistManager(context.workspaceState);
	const defaultShelfDir = path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'shelf');
	const shelf = new ShelfManager(shelfLocation(defaultShelfDir));
	context.subscriptions.push(repos, changelists);
	setServices({ context, git, repos, changelists, shelf, console: output, scriptsDir });
	const logIndexes = new LogIndexes();
	services().logIndexes = logIndexes;
	context.subscriptions.push(logIndexes);
	const readFetchTags = () => (fetchDefaults.tags = vscode.workspace.getConfiguration('changeline').get<'auto' | 'sync' | 'always' | 'never'>('fetch.tags', 'auto'));
	readFetchTags();
	context.subscriptions.push(
		changelists.onDidDeactivate((list) => void removeIfEmpty(list)),
		vscode.workspace.onDidChangeConfiguration(async (e) => {
			if (e.affectsConfiguration('changeline.fetch.tags')) {
				readFetchTags();
			}
			if (e.affectsConfiguration('changeline.shelf.location')) {
				const next = shelfLocation(defaultShelfDir);
				if (next !== shelf.location) {
					const move = vscode.l10n.t('Move Shelves');
					const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Move the existing shelves to {0}?', next), move, vscode.l10n.t('Keep Them'));
					await shelf.relocate(next, choice === move);
				}
			}
		}),
	);

	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, new GitContentProvider()),
		vscode.workspace.registerTextDocumentContentProvider(TEXT_SCHEME, new TextContentProvider()),
	);
	const conflicts = new ChangelistConflicts();
	context.subscriptions.push(conflicts);
	const decorations = new StatusDecorationProvider(conflicts);
	context.subscriptions.push(decorations, vscode.window.registerFileDecorationProvider(decorations));
	const codeAuthor = new CodeAuthorLens();
	context.subscriptions.push(codeAuthor, vscode.languages.registerCodeLensProvider({ scheme: 'file' }, codeAuthor));

	const changesView = new ChangesView();
	const commit = new CommitController(changesView);
	const messageView = new CommitMessageView(context.extensionUri, commit, changesView);
	const shelfView = new ShelfView();
	const stashView = new StashView();
	shelfView.combineWith(stashView);
	const revisionTree = new RevisionTreeView();
	context.subscriptions.push(revisionTree);
	const logView = new LogViewProvider(context.extensionUri);
	const pullRequests = new PullRequestsView(context.extensionUri);
	const blame = new BlameController();
	const statusBar = new StatusBar();
	const scm = new ScmIntegration();
	const stagedMarkers = new StagedMarkers();
	context.subscriptions.push(
		commit.onDidCommit(() => {
			changesView.setCommitControls(false);
			if (config('commit.closeToolWindow', false) && changesView.treeView.visible) {
				void vscode.commands.executeCommand('workbench.action.closeSidebar');
			}
		}),
	);
	context.subscriptions.push(new BranchWorkspace(context.workspaceState));
	const changelistContext = new ChangelistContext(context.workspaceState);
	context.subscriptions.push(changelistContext);
	context.subscriptions.push(
		changesView,
		commit,
		messageView,
		shelfView,
		stashView,
		logView,
		blame,
		statusBar,
		scm,
		stagedMarkers,
		vscode.window.registerWebviewViewProvider(CommitMessageView.viewId, messageView, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.window.registerWebviewViewProvider(LogViewProvider.viewId, logView, { webviewOptions: { retainContextWhenHidden: true } }),
		pullRequests,
		vscode.window.registerWebviewViewProvider(PullRequestsView.viewId, pullRequests, { webviewOptions: { retainContextWhenHidden: true } }),
	);

	const ctx = makeRegistrar(context, (id, args) => commandDialogOverlay(id, args, messageView.dialogs));
	registerBranchCommands(ctx);
	registerRemoteCommands(ctx);
	registerChangesCommands(ctx, changesView, commit, messageView);
	registerStashShelfCommands(ctx, stashView, shelfView);
	registerHistoryCommands(ctx, logView, commit, revisionTree);
	registerFileCommands(ctx, changesView);
	context.subscriptions.push(watchClipboardPatches(), watchCreatedFiles(), watchDeletedFiles());
	registerLineStatusCommands(ctx, scm);
	registerAnnotateCommands(ctx, blame);
	const worktreesView = new WorktreesView();
	context.subscriptions.push(worktreesView);
	registerWorktreeCommands(ctx, worktreesView);
	registerExtraCommands(ctx);
	ctx.register('changeline.refresh', async () => {
		await repos.scan();
	});
	ctx.register('changeline.pullRequests.create', async (arg?: unknown) => {
		const { resolveRepo } = await import('./commands/common');
		const repo = await resolveRepo(arg);
		if (repo) {
			await createPullRequest(repo);
			pullRequests.refresh();
		}
	});
	ctx.register('changeline.gitlab.share', async () => {
		const { shareOnGitLab } = await import('./hosting/service');
		await shareOnGitLab(repos.current());
	});
	ctx.register('changeline.github.share', async () => {
		const { shareOnGitHub } = await import('./hosting/githubAccount');
		await shareOnGitHub(repos.current());
	});
	ctx.register('changeline.github.createGist', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
		const { createGistFromEditor } = await import('./hosting/githubAccount');
		await createGistFromEditor(uri instanceof vscode.Uri ? uri : undefined, Array.isArray(uris) ? uris : undefined);
	});
	ctx.register('changeline.console.createGist', async () => {
		const { createGistFromText } = await import('./hosting/githubAccount');
		await createGistFromText('git-console.log', consoleBuffer.text());
	});
	ctx.register('changeline.gitlab.createSnippet', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
		const { createSnippet } = await import('./hosting/snippet');
		await createSnippet(uri instanceof vscode.Uri ? uri : undefined, Array.isArray(uris) ? uris : undefined);
	});
	ctx.register('changeline.accounts', async () => {
		const { manageAccounts } = await import('./hosting/accounts');
		await manageAccounts();
	});
	ctx.register('changeline.pullRequests.show', () => vscode.commands.executeCommand('changeline.pullRequests.focus'));
	ctx.register('changeline.pullRequests.refresh', () => pullRequests.refresh());
	ctx.register('changeline.pr.addComment', (reply: vscode.CommentReply) => pullRequests.editorComments.submit(reply, 'single'));
	ctx.register('changeline.pr.startReview', (reply: vscode.CommentReply) => pullRequests.editorComments.submit(reply, 'review'));
	ctx.register('changeline.pr.resolveThread', (thread: vscode.CommentThread) => pullRequests.editorComments.resolve(thread, true));
	ctx.register('changeline.pr.toggleReviewMode', () => pullRequests.reviewMode.toggle());
	ctx.register('changeline.pr.reviewModeOptions', async () => {
		const c = pullRequests.editorComments;
		const mark = (on: boolean) => (on ? '$(check) ' : '$(blank) ');
		const items: (vscode.QuickPickItem & { run: () => void })[] = [
			{ label: `${mark(pullRequests.reviewMode.active)}${vscode.l10n.t('Review Mode')}`, description: vscode.l10n.t('changes against the base of the request in the gutter'), run: () => pullRequests.reviewMode.toggle() },
			{ label: vscode.l10n.t('Comments'), kind: vscode.QuickPickItemKind.Separator, run: () => undefined },
			{ label: `${mark(c.commentFilter === 'all')}${vscode.l10n.t('Show All Comments')}`, run: () => c.setCommentFilter('all') },
			{ label: `${mark(c.commentFilter === 'unresolved')}${vscode.l10n.t('Show Unresolved Comments')}`, run: () => c.setCommentFilter('unresolved') },
			{ label: `${mark(c.commentFilter === 'none')}${vscode.l10n.t('Hide Comments')}`, run: () => c.setCommentFilter('none') },
		];
		const pick = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Review Mode') });
		pick?.run();
	});
	context.subscriptions.push(
		vscode.languages.registerCompletionItemProvider(
			{ scheme: 'comment' },
			{
				provideCompletionItems: (doc, pos) => pullRequests.mentionCompletions(doc.lineAt(pos.line).text.slice(0, pos.character), pos.line),
			},
			'@',
		),
	);
	ctx.register('changeline.stagedMarkers.unstage', (uri: string, line: number) => stagedMarkers.unstage(uri, line));
	context.subscriptions.push(
		vscode.window.registerUriHandler({
			handleUri: (uri) => handleToolUri(uri),
		}),
	);
	for (const [id, action] of [['apply', 'apply'], ['append', 'append'], ['acceptLeft', 'acceptLeft'], ['appendLeft', 'appendLeft']] as const) {
		ctx.register(`changeline.diff.${id}`, () => DiffPanel.open?.runAction(action));
	}
	ctx.register('changeline.stagedMarkers.showDiff', async (uri: string) => {
		const u = vscode.Uri.parse(uri);
		const repo = services().repos.getRepository(u);
		const change = repo?.state.staged.find((c) => c.path === repo.relativePath(u.fsPath));
		if (repo && change) {
			const { localChangeTarget, openDiff } = await import('./diff');
			await openDiff({ targets: [localChangeTarget(repo, change, 'staged')], index: 0 });
		}
	});
	services().checkedOutReview = (repo) => pullRequests.checkedOutReview(repo);
	services().openPullRequests = (repo) => pullRequests.openRequestsByBranch(repo);
	services().showPullRequest = (repo, n) => pullRequests.showReview(repo, n, false);
	ctx.register('changeline.pr.submitReview', async (arg?: unknown) => {
		const repo = (arg && typeof arg === 'object' && 'root' in arg ? (arg as Repository) : undefined) ?? services().repos.repositories.find((r) => pullRequests.checkedOutReview(r) !== undefined);
		const n = repo && pullRequests.checkedOutReview(repo);
		if (repo && n !== undefined) {
			await pullRequests.showReview(repo, n);
		}
	});
	ctx.register('changeline.pr.applySuggestion', (comment: PrEditorComment) => pullRequests.editorComments.applySuggestion(comment, false));
	ctx.register('changeline.pr.commitSuggestion', (comment: PrEditorComment) => pullRequests.editorComments.applySuggestion(comment, true));
	ctx.register('changeline.pr.editComment', (comment: PrEditorComment) => pullRequests.editorComments.startEdit(comment));
	ctx.register('changeline.pr.saveComment', (comment: PrEditorComment) => pullRequests.editorComments.saveEdit(comment));
	ctx.register('changeline.pr.cancelEditComment', (comment: PrEditorComment) => pullRequests.editorComments.cancelEdit(comment));
	ctx.register('changeline.pr.deleteComment', (comment: PrEditorComment) => pullRequests.editorComments.delete(comment));
	ctx.register('changeline.pr.unresolveThread', (thread: vscode.CommentThread) => pullRequests.editorComments.resolve(thread, false));
	ctx.register('changeline.pr.uploadAndComment', (reply: vscode.CommentReply) => pullRequests.editorComments.uploadAndComment(reply));
	ctx.register('changeline.github.newWorkflow', async (uri?: vscode.Uri) => {
		const { newGitHubYamlFile } = await import('./hosting/githubFiles');
		await newGitHubYamlFile('workflow', uri instanceof vscode.Uri ? uri : undefined);
	});
	ctx.register('changeline.github.newAction', async (uri?: vscode.Uri) => {
		const { newGitHubYamlFile } = await import('./hosting/githubFiles');
		await newGitHubYamlFile('action', uri instanceof vscode.Uri ? uri : undefined);
	});
	ctx.register('changeline.hosting.signOut', async () => {
		const { resolveRepo } = await import('./commands/common');
		const { detectHosting } = await import('./hosting/detect');
		const { forgetHosting, setToken } = await import('./hosting/service');
		const repo = await resolveRepo();
		const target = repo && detectHosting(await repo.getRemotes(), hosting.knownHosts().github, hosting.knownHosts().gitlab);
		if (target) {
			await setToken(target, undefined);
			forgetHosting();
			void vscode.window.showInformationMessage(vscode.l10n.t('Forgot the stored access token for {0}. GitHub.com sessions are managed in the Accounts menu.', target.host));
		}
	});

	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('changeline.path')) {
				void vscode.window.showInformationMessage(vscode.l10n.t('Reload the window to use the new Git executable.'), vscode.l10n.t('Reload')).then((c) => {
					if (c) {
						void vscode.commands.executeCommand('workbench.action.reloadWindow');
					}
				});
			}
			if (e.affectsConfiguration('changeline.repositoryScanMaxDepth')) {
				void repos.scan();
			}
		}),
	);

	const showIgnored = config('changes.showIgnored', false);
	await repos.scan();
	for (const r of repos.repositories) {
		r.showIgnored = showIgnored;
	}
	if (showIgnored) {
		await Promise.all(repos.repositories.map((r) => r.refresh()));
	}
	void pullRequests.openPendingReview();
	if (!commit.message) {
		void commit.loadTemplate();
	}
	write('info', `Found ${repos.repositories.length} repositor${repos.repositories.length === 1 ? 'y' : 'ies'}: ${repos.repositories.map((r) => r.root).join(', ')}`);

	return {
		repositories: () => services().repos.repositories.map((r) => ({ root: r.root, branch: r.state.branch })),
		_test: { changesView, commit, logView, blame, services, multi, pullRequests, hosting, scm, setDialogResponder, diffPanel: () => DiffPanel.open, commitDialogs: messageView.dialogs, conflicts, shelfView, revisionTree, worktreesView, statusBar, stagedMarkers, codeAuthor, decorations, changelistContext, handleToolUri, openDiff, requestOffer, logControllers: () => LogController.all(), mergePanel: () => (MergePanel.last && !MergePanel.last.isDisposed ? MergePanel.last : undefined) },
	};
}

export function deactivate(): void {
	setServices(undefined);
}

/** The shelf folder: `changeline.shelf.location` (relative paths below the first workspace folder) or the extension's workspace storage. */
function shelfLocation(fallback: string): string {
	const configured = vscode.workspace.getConfiguration('changeline').get<string>('shelf.location', '').trim();
	if (!configured) {
		return fallback;
	}
	const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	return path.isAbsolute(configured) || !base ? configured : path.join(base, configured);
}

/**
 * JetBrains' command-line diff and merge (`idea diff` / `idea merge`) for Git's difftool and mergetool:
 * `code --open-url "vscode://marlonlange.changeline/diff?left=…&right=…"` compares two files,
 * `…/merge?base=…&local=…&remote=…&output=…` opens the three-way merge window and writes the result to `output`.
 */
export async function handleToolUri(uri: vscode.Uri): Promise<void> {
	const fs = await import('fs');
	const params = new URLSearchParams(uri.query);
	const file = (name: string) => {
		const p = params.get(name);
		return p && fs.existsSync(p) ? p : undefined;
	};
	if (uri.path === '/diff') {
		const left = file('left');
		const right = file('right');
		if (left && right) {
			await vscode.commands.executeCommand('changeline.compareFiles', vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
		}
		return;
	}
	if (uri.path === '/merge') {
		const local = file('local');
		const remote = file('remote');
		const output = params.get('output');
		if (!local || !remote || !output) {
			return;
		}
		const base = file('base');
		const read = (p?: string) => (p ? fs.readFileSync(p, 'utf8') : '');
		const { MergePanel } = await import('./webviews/mergePanel');
		await MergePanel.show({
			title: vscode.l10n.t('Merge: {0}', (await import('path')).basename(output)),
			path: output,
			base: read(base),
			left: read(local),
			right: read(remote),
			leftTitle: vscode.l10n.t('Local'),
			rightTitle: vscode.l10n.t('Remote'),
			apply: async (result) => fs.promises.writeFile(output, result, 'utf8'),
		});
	}
}
