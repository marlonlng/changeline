import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CommitController } from '../commit';
import { toGitUri } from '../content';
import { commitFileTarget, openDiff, revisionTarget } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import type { CommitInfo, FileChange } from '../shared/types';
import { basename, capitalize, config, plural, remoteWebUrl, shortHash, showError } from '../util';
import { LogController, LogScope, LogViewProvider } from '../views/logController';
import type { RevisionNode, RevisionTreeView } from '../views/revisionTreeView';
import { ComparePanel } from '../webviews/comparePanel';
import { showThreeSide } from '../webviews/mergePanel';
import { showDialog } from '../webviews/dialogPanel';
import { renderWebviewHtml, webviewOptions } from '../webviews/host';
import { matchBranch } from '../shared/branchPattern';
import { protectedBranches, PushPanel } from '../webviews/pushPanel';
import { editRebaseTodo, RebasePanel } from '../webviews/rebasePanel';
import { autosquash } from '../shared/rebaseTodo';
import { branchActions, newBranch, newTag, resetDialog } from './branches';
import { automaticChangelist, selectTargetChangelist } from './changelistPicker';
import { CommandContext, confirm, handleOutcome, notifyWithUndo, resolveRepo, savePatch, uriOf, withSmartStash } from './common';

/** A log in an editor tab (file history, update info, ...). */
export function openLogPanel(scope: LogScope, title: string): void {
	const panel = vscode.window.createWebviewPanel('changeline.history', title, vscode.ViewColumn.Active, { ...webviewOptions(services().context.extensionUri), retainContextWhenHidden: true });
	const controller = new LogController(panel.webview, scope, { visible: () => panel.visible, reveal: () => panel.reveal(undefined, false) }, true);
	panel.webview.html = renderWebviewHtml(panel.webview, services().context.extensionUri, 'log', { title });
	panel.onDidChangeViewState(() => {
		if (panel.active) {
			controller.markFocused();
		}
	});
	panel.onDidDispose(() => controller.dispose());
}

interface LogArg {
	logId?: string;
	hash?: string;
	path?: string;
	origPath?: string;
	status?: string;
	files?: FileChange[];
}

function controllerOf(arg?: LogArg): LogController | undefined {
	return LogController.get(arg?.logId);
}

/** Diff targets for the selected files of selected commits: one commit, or the changes from the oldest to the newest. */
function fileDiffContext(a: { repo: Repository; commits: CommitInfo[]; file: FileChange; files: FileChange[]; newest: CommitInfo; oldest: CommitInfo }) {
	const index = Math.max(0, a.files.findIndex((f) => f.path === a.file.path));
	if (a.commits.length === 1) {
		return { targets: a.files.map((f) => commitFileTarget(a.repo, a.newest, f)), index };
	}
	return { targets: a.files.map((f) => revisionTarget(a.repo, a.oldest.parents[0] ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904', a.newest.hash, f)), index };
}

/** The file a file history shows, or undefined for the Git log and for folder histories. */
function historyFile(c: LogController): string | undefined {
	const path = c.scope.kind === 'history' ? c.scope.path : undefined;
	if (!path || !c.repo) {
		return undefined;
	}
	try {
		return fs.statSync(c.repo.absolutePath(path)).isDirectory() ? undefined : path;
	} catch {
		return path;
	}
}

/** Selected commits of the log the command came from (newest first). */
async function selectedCommits(arg?: LogArg): Promise<{ repo: Repository; commits: CommitInfo[]; controller: LogController } | undefined> {
	const c = controllerOf(arg);
	const repo = c?.repo;
	if (!c || !repo) {
		return undefined;
	}
	let commits = c.selectedCommits;
	if (arg?.hash && !commits.some((x) => x.hash === arg.hash)) {
		commits = [await repo.getCommit(arg.hash)];
	}
	if (!commits.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('Select a commit in the log first.'));
		return undefined;
	}
	return { repo, commits, controller: c };
}

/** JetBrains' Edit Commit Message: amends HEAD directly, rewords an earlier commit of the current branch through a silent rebase. */
export async function editCommitMessage(repo: Repository, hash: string): Promise<void> {
	const c = await repo.getCommit(hash);
	const isHead = c.hash === repo.state.head;
	if (isHead && (await refuseProtected(repo, [c], vscode.l10n.t('Edit Commit Message')))) {
		return;
	}
	const check = isHead ? { base: c.parents[0] } : await checkRewritable(repo, [c], vscode.l10n.t('Edit Commit Message'));
	if (!check) {
		return;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Edit Commit Message: {0}', shortHash(c.hash)),
		fields: [{ id: 'message', type: 'textarea', value: c.body, rows: 12, monospace: true, required: true, focus: true }],
		okLabel: 'OK',
		width: 720,
	});
	if (!result) {
		return;
	}
	const message = String(result.values.message);
	if (isHead) {
		await repo.amendMessage(message);
		void notifyWithUndo(repo, vscode.l10n.t('Commit message changed.'), c.hash);
		return;
	}
	await RebasePanel.show({ repo, base: check.base, commits: await commitsBetween(repo, check.base), preset: { [c.hash]: { action: 'reword', message } }, silent: true, doneMessage: vscode.l10n.t('Commit message changed.') });
}

/** Whether one of the commits is on a protected remote branch (`changeline.push.protectedBranches` and the rules of GitHub / GitLab). */
async function pushedToProtectedBranch(repo: Repository, hashes: string[]): Promise<boolean> {
	return !!(await protectedBranchContaining(repo, hashes));
}

/** The protected remote branch (`changeline.push.protectedBranches` and the rules of GitHub / GitLab) that contains one of the commits. */
async function protectedBranchContaining(repo: Repository, hashes: string[]): Promise<string | undefined> {
	const patterns = await protectedBranches([repo]);
	for (const hash of hashes) {
		const out = (await repo.run(['branch', '-r', '--contains', hash, '--format=%(refname:short)'], { acceptExitCodes: [129] })).stdout;
		const hit = out
			.split('\n')
			.map((b) => b.trim())
			.filter(Boolean)
			.find((b) => patterns.some((p) => matchBranch(p, b.replace(/^[^/]+\//, ''))));
		if (hit) {
			return hit;
		}
	}
	return undefined;
}

/** JetBrains refuses to rewrite commits that are already pushed to a protected branch. */
async function refuseProtected(repo: Repository, commits: { hash: string }[], action: string): Promise<boolean> {
	const branch = await protectedBranchContaining(repo, commits.map((c) => c.hash));
	if (branch) {
		void vscode.window.showWarningMessage(vscode.l10n.t('{0} is not possible: the commits are already pushed to the protected branch {1}.', action, branch));
		return true;
	}
	return false;
}

/** Checks that commits can be rewritten: on the current branch and without merges in between. */
async function checkRewritable(repo: Repository, commits: CommitInfo[], action: string): Promise<{ base?: string } | undefined> {
	if (repo.state.operation !== 'none') {
		void vscode.window.showWarningMessage(vscode.l10n.t('{0} is not possible while a {1} is in progress.', action, capitalize(repo.state.operation)));
		return undefined;
	}
	for (const c of commits) {
		if (!(await repo.isAncestor(c.hash, 'HEAD'))) {
			void vscode.window.showWarningMessage(vscode.l10n.t('{0} is not possible: commit {1} is not in the current branch.', action, shortHash(c.hash)));
			return undefined;
		}
	}
	if (await refuseProtected(repo, commits, action)) {
		return undefined;
	}
	const oldest = commits[commits.length - 1];
	const base = oldest.parents[0];
	const merges = (await repo.run(['rev-list', '--merges', base ? `${base}..HEAD` : 'HEAD'])).stdout.trim();
	if (merges) {
		void vscode.window.showWarningMessage(vscode.l10n.t('{0} is not possible: there are merge commits between {1} and HEAD.', action, shortHash(oldest.hash)));
		return undefined;
	}
	if (repo.state.upstream) {
		const pushed = await repo.isAncestor(commits[0].hash, `refs/remotes/${repo.state.upstream}`).catch(() => false);
		if (pushed && !(await confirm(commits.length > 1 ? vscode.l10n.t('The commits were already pushed to {0}. Rewriting history requires a force push.', repo.state.upstream) : vscode.l10n.t('The commit was already pushed to {0}. Rewriting history requires a force push.', repo.state.upstream), vscode.l10n.t('Continue')))) {
			return undefined;
		}
	}
	return { base };
}

/** Builds a commit like `c` (same parent, author and date) whose tree has `files` back at their state in the parent. */
async function commitWithout(repo: Repository, c: CommitInfo, files: FileChange[], message: string): Promise<string> {
	const parent = c.parents[0];
	const index = path.join(os.tmpdir(), `changeline-index-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
	const env = { GIT_INDEX_FILE: index };
	try {
		await repo.run(['read-tree', c.hash], { env });
		for (const p of [...new Set(files.flatMap((f) => (f.origPath ? [f.origPath, f.path] : [f.path])))]) {
			const entry = parent ? /^(\d+) blob ([0-9a-f]+)\t/.exec((await repo.run(['ls-tree', parent, '--', p])).stdout) : null;
			if (entry) {
				await repo.run(['update-index', '--add', '--cacheinfo', `${entry[1]},${entry[2]},${p}`], { env });
			} else {
				await repo.run(['update-index', '--force-remove', '--', p], { env });
			}
		}
		const tree = (await repo.run(['write-tree'], { env })).stdout.trim();
		return await commitTree(repo, c, tree, parent, message);
	} finally {
		await fs.promises.rm(index, { force: true });
	}
}

async function commitTree(repo: Repository, c: CommitInfo, tree: string, parent: string | undefined, message: string): Promise<string> {
	const env = { GIT_AUTHOR_NAME: c.author, GIT_AUTHOR_EMAIL: c.authorEmail, GIT_AUTHOR_DATE: `${c.authorDate} +0000` };
	return (await repo.run(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], { input: message, env })).stdout.trim();
}

/** Puts `replacement` in place of commit `c` of the current branch and replays the commits after it. */
async function replaceCommit(repo: Repository, c: CommitInfo, replacement: string, label: string): Promise<boolean> {
	if (c.hash === repo.state.head) {
		await repo.runOp(['reset', '--keep', replacement]);
		void vscode.window.showInformationMessage(label);
		return true;
	}
	return handleOutcome(repo, await withSmartStash(repo, label, () => repo.rebase(c.hash, { newBase: replacement })), label);
}

/**
 * The commits of the interactive rebase dialog with `--autosquash` (from the Rebase dialog, or `rebase.autoSquash` of the
 * git configuration): fixup! and squash! commits moved after their target with the fixup or squash action.
 */
async function arrangeAutosquash(repo: Repository, commits: (CommitInfo & { body: string })[], requested: boolean | undefined): Promise<{ commits: (CommitInfo & { body: string })[]; preset?: Record<string, { action: 'fixup' | 'squash' }> }> {
	const enabled = requested ?? (await repo.getConfig('rebase.autoSquash'))?.toLowerCase() === 'true';
	if (!enabled) {
		return { commits };
	}
	const { order, actions } = autosquash([...commits].reverse());
	return { commits: order.reverse(), preset: Object.fromEntries(Object.entries(actions).map(([hash, action]) => [hash, { action }])) };
}

async function commitsBetween(repo: Repository, base: string | undefined): Promise<(CommitInfo & { body: string })[]> {
	const list = await repo.log({ revisions: [base ? `${base}..HEAD` : 'HEAD'], order: 'topo', limit: 5000 });
	return Promise.all(list.map((c) => repo.getCommit(c.hash)));
}

async function applyPartialPatch(repo: Repository, from: string | undefined, to: string, files: FileChange[], reverse: boolean): Promise<void> {
	const patch = await repo.createPatch({ from: from ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904', to, paths: files.flatMap((f) => (f.origPath ? [f.origPath, f.path] : [f.path])) });
	const tmp = path.join(os.tmpdir(), `changeline-${Date.now()}.patch`);
	await fs.promises.writeFile(tmp, patch, 'utf8');
	const what = files.length === 1 ? files[0].path : plural(files.length, '{0} file', '{0} files');
	try {
		const r = await repo.applyPatch(tmp, { reverse, threeWay: true });
		if (!r.ok) {
			if (r.conflicts) {
				void vscode.commands.executeCommand('changeline.resolveConflicts');
			} else {
				throw r.error ?? new Error(r.output);
			}
		} else {
			await repo.unstage(files.map((f) => f.path)).catch(() => undefined);
			const commit = await repo.getCommit(to).catch(() => undefined);
			const subject = commit?.subject;
			const name = subject && (reverse ? vscode.l10n.t('Revert "{0}"', subject) : subject);
			const list = name && (automaticChangelist(name) ?? (await selectTargetChangelist(name)));
			const paths = files.map((f) => repo.absolutePath(f.path));
			if (list) {
				services().changelists.move(paths, list);
			}
			void vscode.window.showInformationMessage(reverse ? vscode.l10n.t('Reverted changes of {0} from {1}.', what, shortHash(to)) : vscode.l10n.t('Applied changes of {0} from {1}.', what, shortHash(to)));
			if (reverse && commit) {
				if (config('commit.useStagingArea', false)) {
					await repo.stage(files.map((f) => f.path)).catch(() => undefined);
				} else {
					services().changelists.includeOnly(paths);
				}
				const message = `Revert "${commit.subject}"\n\nThis reverts the changes to ${files.map((f) => f.path).join(', ')} made in commit ${commit.hash}.`;
				await vscode.commands.executeCommand('changeline.commit', { message });
			}
		}
	} finally {
		await fs.promises.rm(tmp, { force: true });
	}
}

/**
 * JetBrains' "Create changelists automatically" for a cherry-pick or revert that stopped on conflicts: the files of the
 * commit it stopped at go to a changelist named after that commit (`Revert "…"` for a revert).
 */
async function changelistForStoppedCommit(repo: Repository, kind: 'cherry-pick' | 'revert'): Promise<void> {
	const hash = (await repo.readGitFile(kind === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD'))?.trim();
	const c = hash ? await repo.getCommit(hash).catch(() => undefined) : undefined;
	const id = c && automaticChangelist(kind === 'revert' ? vscode.l10n.t('Revert "{0}"', c.subject) : c.subject);
	if (!c || !id) {
		return;
	}
	const files = await repo.getCommitFiles(c.hash, c.parents).catch(() => []);
	services().changelists.move(files.map((f) => repo.absolutePath(f.path)), id);
}

export async function openInBrowser(repo: Repository, kind: 'commit' | 'file', hash: string, relPath?: string, lines?: [number, number]): Promise<void> {
	const remotes = (await repo.getRemotes()).filter((r) => remoteWebUrl(r.fetchUrl ?? r.pushUrl ?? ''));
	let remote = remotes.length === 1 ? remotes[0] : undefined;
	if (remotes.length > 1) {
		const pick = await vscode.window.showQuickPick(
			remotes.map((r) => ({ label: r.name, description: remoteWebUrl(r.fetchUrl ?? r.pushUrl ?? '')!.base, remote: r })),
			{ title: vscode.l10n.t('Open in Browser'), placeHolder: vscode.l10n.t('Choose the remote') },
		);
		if (!pick) {
			return;
		}
		remote = pick.remote;
	}
	const web = remote && remoteWebUrl(remote.fetchUrl ?? remote.pushUrl ?? '');
	if (!web) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Could not determine a web URL for the remote of this repository.'));
		return;
	}
	let url: string;
	if (kind === 'commit') {
		url = web.host === 'gitlab' ? `${web.base}/-/commit/${hash}` : web.host === 'bitbucket' ? `${web.base}/commits/${hash}` : `${web.base}/commit/${hash}`;
	} else {
		const p = relPath!.split('/').map(encodeURIComponent).join('/');
		if (web.host === 'gitlab') {
			url = `${web.base}/-/blob/${hash}/${p}${lines ? `#L${lines[0]}-${lines[1]}` : ''}`;
		} else if (web.host === 'bitbucket') {
			url = `${web.base}/src/${hash}/${p}${lines ? `#lines-${lines[0]}:${lines[1]}` : ''}`;
		} else {
			url = `${web.base}/blob/${hash}/${p}${lines ? `#L${lines[0]}${lines[1] !== lines[0] ? `-L${lines[1]}` : ''}` : ''}`;
		}
	}
	await vscode.env.openExternal(vscode.Uri.parse(url));
}

export function registerHistoryCommands(ctx: CommandContext, logView: LogViewProvider, commit: CommitController, revisionTree: RevisionTreeView): void {
	ctx.register('changeline.showLog', async (arg?: { repo?: string; hash?: string; revisions?: string[]; title?: string; branches?: string[]; paths?: string[] }) => {
		if (arg?.revisions) {
			openLogPanel({ kind: 'log', repoRoot: arg.repo, revisions: arg.revisions, title: arg.title, filters: arg.paths?.length ? { paths: arg.paths } : undefined }, arg.title ?? vscode.l10n.t('Log'));
			return;
		}
		await logView.show((c) => {
			if (arg?.repo && c.repoRoot !== arg.repo) {
				c.repoRoot = arg.repo;
				c.refresh();
			}
			if (arg?.branches) {
				c.setFilters({ branches: arg.branches });
			}
			if (arg?.hash) {
				c.selectCommit(arg.hash);
			}
		});
	});
	ctx.register('changeline.showConsole', () => services().console.show(true));
	ctx.register('changeline.openExternalLog', async () => {
		const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: vscode.l10n.t('Open External Git Repository Log'), openLabel: vscode.l10n.t('Show Log') });
		if (!picked?.[0]) {
			return;
		}
		const repo = await services().repos.openExternal(picked[0].fsPath);
		if (!repo) {
			void vscode.window.showWarningMessage(vscode.l10n.t('{0} is not a Git repository.', picked[0].fsPath));
			return;
		}
		openLogPanel({ kind: 'log', repoRoot: repo.root, title: vscode.l10n.t('Log: {0}', repo.name) }, vscode.l10n.t('Log: {0}', repo.name));
	});
	ctx.register('changeline.showHistory', async (arg?: unknown, all?: unknown) => {
		const selected = Array.isArray(all) ? all.filter((u): u is vscode.Uri => u instanceof vscode.Uri && u.scheme === 'file') : [];
		if (selected.length > 1) {
			const byRepo = new Map<Repository, string[]>();
			for (const u of selected) {
				const r = services().repos.getRepository(u);
				if (r) {
					byRepo.set(r, [...(byRepo.get(r) ?? []), r.relativePath(u.fsPath) || '.']);
				}
			}
			for (const [r, paths] of byRepo) {
				openLogPanel({ kind: 'log', repoRoot: r.root, title: vscode.l10n.t('History: {0}', paths.join(', ')), filters: { paths } }, vscode.l10n.t('History: {0}', paths.map((p) => basename(p)).join(', ')));
			}
			return;
		}
		const uri = uriOf(arg);
		if (!uri) {
			return;
		}
		const repo = services().repos.getRepository(uri);
		if (!repo) {
			void vscode.window.showWarningMessage(vscode.l10n.t('The file is not in a Git repository.'));
			return;
		}
		const rel = repo.relativePath(uri.fsPath);
		if (!rel) {
			await vscode.commands.executeCommand('changeline.showLog', { repo: repo.root });
			return;
		}
		const isDir = fs.existsSync(uri.fsPath) && fs.statSync(uri.fsPath).isDirectory();
		if (isDir) {
			openLogPanel({ kind: 'log', repoRoot: repo.root, title: vscode.l10n.t('History: {0}', rel), filters: { paths: [rel] } }, vscode.l10n.t('History: {0}', basename(rel)));
			return;
		}
		openLogPanel({ kind: 'history', repoRoot: repo.root, path: rel, title: vscode.l10n.t('History: {0}', rel) }, vscode.l10n.t('History: {0}', basename(rel)));
	});
	ctx.register('changeline.showHistoryForSelection', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			return;
		}
		const repo = services().repos.getRepository(editor.document.uri);
		if (!repo) {
			return;
		}
		const rel = repo.relativePath(editor.document.uri.fsPath);
		const start = editor.selection.start.line + 1;
		const end = Math.max(start, editor.selection.end.line + (editor.selection.end.character === 0 && editor.selection.end.line > editor.selection.start.line ? 0 : 1));
		openLogPanel({ kind: 'history', repoRoot: repo.root, path: rel, lineRange: { start, end }, title: vscode.l10n.t('History for Selection: {0}:{1}-{2}', rel, start, end) }, vscode.l10n.t('History: {0}:{1}-{2}', basename(rel), start, end));
	});

	ctx.register('changeline.log.copyRevision', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await vscode.env.clipboard.writeText(sel.commits.map((c) => c.hash).join('\n'));
			vscode.window.setStatusBarMessage(vscode.l10n.t('$(copy) Copied {0}', sel.commits.length > 1 ? plural(sel.commits.length, '{0} revision', '{0} revisions') : shortHash(sel.commits[0].hash)), 3000);
		}
	});
	ctx.register('changeline.consumeKey', () => undefined);
	ctx.register('changeline.copyText', async (text: string) => {
		await vscode.env.clipboard.writeText(text);
		vscode.window.setStatusBarMessage(vscode.l10n.t('$(copy) Copied to clipboard'), 3000);
	});
	ctx.register('changeline.log.createPatch', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		const file = sel && historyFile(sel.controller);
		if (sel && file) {
			const newest = sel.commits[0];
			const oldest = sel.commits[sel.commits.length - 1];
			const own = (await sel.repo.getCommitFiles(oldest.hash, oldest.parents)).find((f) => f.path === (oldest.path ?? file));
			const paths = [...new Set([file, ...sel.commits.map((c) => c.path ?? file), ...(own?.origPath ? [own.origPath] : [])])];
			const patch = await sel.repo.createPatch({ from: oldest.parents[0] ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904', to: newest.hash, paths });
			await savePatch(patch, `${shortHash(newest.hash)}-${basename(file)}.patch`, sel.repo.root);
			return;
		}
		if (sel) {
			const patch = await sel.repo.formatPatch([...sel.commits].reverse().map((c) => c.hash));
			await savePatch(patch, sel.commits.length === 1 ? `${shortHash(sel.commits[0].hash)}.patch` : 'commits.patch', sel.repo.root);
		}
	});
	ctx.register('changeline.log.cherryPick', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const { repo, commits } = sel;
		const merge = commits.find((c) => c.parents.length > 1);
		let mainline: number | undefined;
		if (merge) {
			const pick = await vscode.window.showQuickPick(merge.parents.map((p, i) => ({ label: vscode.l10n.t('Parent {0}', i + 1), description: shortHash(p), n: i + 1 })), { placeHolder: vscode.l10n.t('{0} is a merge commit. Cherry-pick relative to which parent?', shortHash(merge.hash)) });
			if (!pick) {
				return;
			}
			mainline = pick.n;
		}
		const ordered = [...commits].reverse().map((c) => c.hash);
		const recordOrigin = config('cherryPick.addSourceReference', true) && (await pushedToProtectedBranch(repo, ordered));
		const outcome = await withSmartStash(repo, vscode.l10n.t('Cherry-Pick'), () => repo.cherryPick(ordered, { recordOrigin, mainline }));
		if (outcome?.conflicts) {
			await changelistForStoppedCommit(repo, 'cherry-pick');
		}
		await handleOutcome(repo, outcome, commits.length === 1 ? vscode.l10n.t('Cherry-picked {0} {1}', shortHash(commits[0].hash), commits[0].subject) : vscode.l10n.t('Cherry-picked {0}', plural(commits.length, '{0} commit', '{0} commits')));
	});
	ctx.register('changeline.log.checkoutRevision', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			const { checkoutRef } = await import('./branches');
			await checkoutRef(sel.repo, sel.commits[0].hash, { detach: true });
		}
	});
	ctx.register('changeline.log.showRepositoryAtRevision', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		await revisionTree.show(sel.repo, sel.commits[0].hash);
	});
	ctx.register('changeline.revision.close', () => revisionTree.close());
	ctx.register('changeline.searchCommits', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		const indexes = services().logIndexes;
		if (!repo || !indexes) {
			return;
		}
		const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { hash?: string; ref?: string }>();
		qp.title = vscode.l10n.t('Search Commits in {0}', repo.name);
		qp.placeholder = vscode.l10n.t('Hash, message, author, branch or tag');
		qp.matchOnDescription = true;
		qp.busy = true;
		qp.show();
		const index = await indexes.whenReady(repo);
		const refs = await repo.getRefs();
		const render = () => {
			const q = qp.value.trim().toLowerCase();
			const refItems = refs
				.filter((r) => !q || r.shortName.toLowerCase().includes(q))
				.slice(0, 20)
				.map((r) => ({ label: `${r.type === 'tag' ? '$(tag)' : r.type === 'remote' ? '$(cloud)' : '$(git-branch)'} ${r.shortName}`, description: shortHash(r.hash), alwaysShow: true, ref: r.shortName, hash: r.hash }));
			const commitItems = (index?.search(q, 200) ?? []).map((c) => ({ label: `$(git-commit) ${c.subject}`, description: `${shortHash(c.hash)} · ${c.author} · ${new Date(c.commitDate * 1000).toLocaleDateString()}`, alwaysShow: true, hash: c.hash }));
			qp.items = [...(refItems.length ? [{ label: vscode.l10n.t('Branches and Tags'), kind: vscode.QuickPickItemKind.Separator }, ...refItems] : []), { label: vscode.l10n.t('Commits'), kind: vscode.QuickPickItemKind.Separator }, ...commitItems];
		};
		render();
		qp.busy = false;
		qp.onDidChangeValue(render);
		const picked = await new Promise<(vscode.QuickPickItem & { hash?: string }) | undefined>((resolve) => {
			qp.onDidAccept(() => resolve(qp.selectedItems[0]));
			qp.onDidHide(() => resolve(undefined));
		});
		qp.dispose();
		if (picked?.hash) {
			await vscode.commands.executeCommand('changeline.showLog', { repo: repo.root, hash: picked.hash });
		}
	});
	ctx.register('changeline.revision.compareWithLocal', async (node?: RevisionNode) => {
		const rev = revisionTree.revision;
		if (rev && node?.type === 'file') {
			await openDiff({ targets: [{ ...revisionTarget(rev.repo, rev.hash, undefined, { path: node.path, status: 'M' }), leftTitle: shortHash(rev.hash) }], index: 0 });
		}
	});
	ctx.register('changeline.revision.showHistory', async (node?: RevisionNode) => {
		const rev = revisionTree.revision;
		if (rev && node) {
			await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(rev.repo.absolutePath(node.path)));
		}
	});
	ctx.register('changeline.log.compareVersions', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel || sel.commits.length !== 2) {
			return;
		}
		const [a, b] = sel.commits;
		const aFirst = (await sel.repo.isAncestor(a.hash, b.hash)) || (!(await sel.repo.isAncestor(b.hash, a.hash)) && a.commitDate <= b.commitDate);
		const [older, newer] = aFirst ? [a, b] : [b, a];
		const file = historyFile(sel.controller);
		await ComparePanel.show({ repo: sel.repo, title: vscode.l10n.t('Compare {0} with {1}', shortHash(older.hash), shortHash(newer.hash)), left: older.hash, right: newer.hash, leftLabel: shortHash(older.hash), rightLabel: shortHash(newer.hash), swappable: true, paths: file ? [file] : undefined });
	});
	ctx.register('changeline.log.compareWithLocal', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		const file = sel && historyFile(sel.controller);
		if (sel && file) {
			const c = sel.commits[0];
			const then = c.path ?? file;
			await openDiff({ targets: [{ ...revisionTarget(sel.repo, c.hash, undefined, { path: file, origPath: then !== file ? then : undefined, status: 'M' }), leftTitle: shortHash(c.hash) }], index: 0 });
			return;
		}
		if (sel) {
			const hash = sel.commits[0].hash;
			await ComparePanel.show({ repo: sel.repo, title: vscode.l10n.t('Compare {0} with Local', shortHash(hash)), left: hash, right: undefined, leftLabel: shortHash(hash), rightLabel: vscode.l10n.t('Local') });
		}
	});
	ctx.register('changeline.log.showDiff', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const file = historyFile(sel.controller);
		const c = sel.commits[0];
		if (file && sel.commits.length >= 2) {
			const older = sel.commits[sel.commits.length - 1];
			const oldPath = older.path ?? file;
			const newPath = c.path ?? file;
			await openDiff({ targets: [revisionTarget(sel.repo, older.hash, c.hash, { path: newPath, origPath: oldPath !== newPath ? oldPath : undefined, status: 'M' })], index: 0 });
			return;
		}
		const files = await sel.repo.getCommitFiles(c.hash, c.parents);
		const own = file ? files.filter((f) => f.path === (c.path ?? file)) : [];
		await openDiff({ targets: (own.length ? own : files).map((f) => commitFileTarget(sel.repo, c, f)), index: 0 });
	});
	ctx.register('changeline.log.showCommitDiff', async (arg: { repo: string; hash: string }) => {
		const repo = await resolveRepo({ repo: arg.repo });
		if (!repo) {
			return;
		}
		const c = await repo.getCommit(arg.hash);
		const files = await repo.getCommitFiles(c.hash, c.parents);
		await openDiff({ targets: files.map((f) => commitFileTarget(repo, c, f)), index: 0 });
	});
	ctx.register('changeline.log.resetToHere', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await resetDialog(sel.repo, sel.commits[0].hash, `${shortHash(sel.commits[0].hash)} "${sel.commits[0].subject}"`);
		}
	});
	ctx.register('changeline.log.revertCommit', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const { repo, commits } = sel;
		const merge = commits.find((c) => c.parents.length > 1);
		let mainline: number | undefined;
		if (merge) {
			const parents = await Promise.all(merge.parents.map((p) => repo.getCommit(p).catch(() => undefined)));
			const pick = await vscode.window.showQuickPick(
				merge.parents.map((p, i) => ({ label: `${i + 1}: ${shortHash(p)}`, description: parents[i]?.subject, n: i + 1 })),
				{ title: vscode.l10n.t('Revert merge commit {0}', shortHash(merge.hash)), placeHolder: vscode.l10n.t('The parent whose side is kept (mainline)') },
			);
			if (!pick) {
				return;
			}
			mainline = pick.n;
		}
		if (commits.length > 1) {
			const outcome = await withSmartStash(repo, vscode.l10n.t('Revert'), () => repo.revert(commits.map((c) => c.hash), { mainline }));
			if (outcome?.conflicts) {
				await changelistForStoppedCommit(repo, 'revert');
			}
			await handleOutcome(repo, outcome, vscode.l10n.t('Reverted {0}', plural(commits.length, '{0} commit', '{0} commits')));
			return;
		}
		const c = commits[0];
		const message = `Revert "${c.subject}"\n\nThis reverts commit ${c.hash}.`;
		const outcome = await withSmartStash(repo, vscode.l10n.t('Revert'), () => repo.revert([c.hash], { mainline, noCommit: true }));
		if (outcome?.ok || outcome?.conflicts) {
			const files = await repo.getCommitFiles(c.hash, c.parents);
			const paths = files.map((f) => repo.absolutePath(f.path));
			const list = automaticChangelist(vscode.l10n.t('Revert "{0}"', c.subject));
			if (list) {
				services().changelists.move(paths, list);
			}
			if (outcome.ok) {
				await repo.runOp(['revert', '--quit']).catch(() => undefined);
				if (!config('commit.useStagingArea', false)) {
					services().changelists.includeOnly(paths);
				}
			} else {
				void vscode.commands.executeCommand('changeline.resolveConflicts');
			}
		} else {
			await handleOutcome(repo, outcome, '');
			return;
		}
		await vscode.commands.executeCommand('changeline.commit', { message });
	});
	ctx.register('changeline.log.branchesAtCommit', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const hash = sel.commits[0].hash;
		const refs = (await sel.repo.getRefs()).filter((r) => r.hash === hash);
		if (!refs.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No branch or tag points at {0}.', shortHash(hash)));
			return;
		}
		const ref = refs.length === 1 ? refs[0] : (await vscode.window.showQuickPick(refs.map((r) => ({ label: `${r.type === 'tag' ? '$(tag)' : r.type === 'remote' ? '$(cloud)' : '$(git-branch)'} ${r.shortName}`, ref: r })), { title: vscode.l10n.t('Branches and Tags at {0}', shortHash(hash)) }))?.ref;
		if (ref) {
			await branchActions(sel.repo, ref);
		}
	});
	ctx.register('changeline.log.addToRemoteBranch', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const { repo } = sel;
		const remotes = (await repo.getRefs()).filter((r) => r.type === 'remote' && !r.shortName.endsWith('/HEAD'));
		const pick = await vscode.window.showQuickPick(remotes.map((r) => ({ label: `$(cloud) ${r.shortName}`, ref: r })), { title: vscode.l10n.t('Add {0} to Remote Branch', plural(sel.commits.length, '{0} commit', '{0} commits')), placeHolder: vscode.l10n.t('The commits are cherry-picked onto the branch and pushed') });
		if (!pick?.ref.remote) {
			return;
		}
		const remote = pick.ref.remote;
		const branch = pick.ref.shortName.slice(remote.length + 1);
		if (!(await confirm(vscode.l10n.t('Cherry-pick {0} onto {1} and push it?', plural(sel.commits.length, '{0} commit', '{0} commits'), pick.ref.shortName), vscode.l10n.t('Push')))) {
			return;
		}
		const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'changeline-addto-'));
		const git = services().git;
		try {
			await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Adding commits to {0}...', pick.ref.shortName) }, async () => {
				await repo.run(['fetch', remote, branch]);
				await repo.run(['worktree', 'add', '--detach', tmp, `${remote}/${branch}`]);
				try {
					await git.exec(tmp, ['cherry-pick', ...[...sel.commits].reverse().map((c) => c.hash)], { log: true });
				} catch (e) {
					await git.exec(tmp, ['cherry-pick', '--abort'], { log: true }).catch(() => undefined);
					throw e;
				}
				await git.exec(tmp, ['push', remote, `HEAD:refs/heads/${branch}`], { log: true });
			});
			await repo.fetch(remote).catch(() => undefined);
			void vscode.window.showInformationMessage(vscode.l10n.t('Added {0} to {1}.', plural(sel.commits.length, '{0} commit', '{0} commits'), pick.ref.shortName));
		} catch (e) {
			await showError(e, vscode.l10n.t('Adding the commits to {0} failed', pick.ref.shortName));
		} finally {
			await repo.run(['worktree', 'remove', '--force', tmp]).catch(() => undefined);
			await fs.promises.rm(tmp, { recursive: true, force: true });
		}
	});
	ctx.register('changeline.log.rebaseOntoCommit', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel || !sel.repo.state.branch) {
			return;
		}
		const c = sel.commits[0];
		if (!(await confirm(vscode.l10n.t('Rebase {0} onto {1} "{2}"?', sel.repo.state.branch, shortHash(c.hash), c.subject), vscode.l10n.t('Rebase')))) {
			return;
		}
		await handleOutcome(sel.repo, await withSmartStash(sel.repo, vscode.l10n.t('Rebase'), () => sel.repo.rebase(c.hash)), vscode.l10n.t('Rebased {0} onto {1}', sel.repo.state.branch, shortHash(c.hash)));
	});
	ctx.register('changeline.log.undoCommit', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const { repo, commits } = sel;
		const c = commits[0];
		if (c.hash !== repo.state.head) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Only the last commit (HEAD) can be undone.'));
			return;
		}
		if (await refuseProtected(repo, [c], vscode.l10n.t('Undo Commit'))) {
			return;
		}
		if (repo.state.upstream && (await repo.isAncestor(c.hash, `refs/remotes/${repo.state.upstream}`))) {
			if (!(await confirm(vscode.l10n.t('The commit was already pushed to {0}. Undo it anyway?', repo.state.upstream), vscode.l10n.t('Undo Commit')))) {
				return;
			}
		}
		const full = await repo.getCommit(c.hash);
		const files = await repo.getCommitFiles(c.hash, c.parents);
		const target = config('commit.useStagingArea', false) ? undefined : await selectTargetChangelist(c.subject);
		if (!target && !config('commit.useStagingArea', false)) {
			return;
		}
		await repo.reset(c.parents[0] ?? 'HEAD', 'soft');
		await repo.refresh();
		if (target) {
			services().changelists.move(files.map((f) => repo.absolutePath(f.path)), target);
		}
		commit.setMessage(full.body);
		void vscode.window.showInformationMessage(vscode.l10n.t('Undid commit "{0}". Its changes are back in the Commit tool window.', c.subject));
	});
	ctx.register('changeline.log.editMessage', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await editCommitMessage(sel.repo, sel.commits[0].hash);
		}
	});
	ctx.register('changeline.log.fixup', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel && !(await refuseProtected(sel.repo, sel.commits, vscode.l10n.t('Fixup')))) {
			commit.setMessage(`fixup! ${sel.commits[0].subject}`);
			commit.setRebaseTarget(sel.repo, sel.commits[0].hash);
			await vscode.commands.executeCommand('changeline.commit');
		}
	});
	ctx.register('changeline.log.squashInto', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel && !(await refuseProtected(sel.repo, sel.commits, vscode.l10n.t('Squash Into')))) {
			commit.setMessage(`squash! ${sel.commits[0].subject}\n\n`);
			commit.setRebaseTarget(sel.repo, sel.commits[0].hash);
			await vscode.commands.executeCommand('changeline.commit');
		}
	});
	ctx.register('changeline.log.squashCommits', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const { repo, commits } = sel;
		if (commits.length < 2) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Select at least two commits to squash.'));
			return;
		}
		const check = await checkRewritable(repo, commits, vscode.l10n.t('Squash Commits'));
		if (!check) {
			return;
		}
		const full = await Promise.all(commits.map((c) => repo.getCommit(c.hash)));
		const result = await showDialog({
			title: vscode.l10n.t('Squash {0} Commits', commits.length),
			fields: [{ id: 'message', type: 'textarea', value: [...full].reverse().map((c) => c.body).join('\n\n'), rows: 14, monospace: true, required: true, focus: true }],
			okLabel: 'OK',
			width: 720,
		});
		if (!result) {
			return;
		}
		const all = await commitsBetween(repo, check.base);
		const selectedSet = new Set(commits.map((c) => c.hash));
		const oldestFirst = [...all].reverse();
		const firstIdx = oldestFirst.findIndex((c) => selectedSet.has(c.hash));
		const others = oldestFirst.filter((c) => !selectedSet.has(c.hash));
		const sel2 = oldestFirst.filter((c) => selectedSet.has(c.hash));
		const reordered = [...others.slice(0, firstIdx), ...sel2, ...others.slice(firstIdx)];
		const preset: Record<string, { action: 'pick' | 'squash'; message?: string }> = {};
		sel2.forEach((c, i) => (preset[c.hash] = i === 0 ? { action: 'pick' } : { action: 'squash', message: i === sel2.length - 1 ? String(result.values.message) : undefined }));
		await RebasePanel.show({ repo, base: check.base, commits: [...reordered].reverse(), preset, silent: true, doneMessage: vscode.l10n.t('Squashed {0} commits.', sel2.length) });
	});
	ctx.register('changeline.log.dropCommits', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const { repo, commits } = sel;
		const check = await checkRewritable(repo, commits, vscode.l10n.t('Drop Commits'));
		if (!check) {
			return;
		}
		if (config('confirmDropCommits', true) && !(await confirm(commits.length === 1 ? vscode.l10n.t('Drop commit "{0}"? Its changes will be lost.', commits[0].subject) : vscode.l10n.t('Drop {0} commits? The changes of the dropped commits will be lost.', commits.length), vscode.l10n.t('Drop')))) {
			return;
		}
		const preset = Object.fromEntries(commits.map((c) => [c.hash, { action: 'drop' as const }]));
		await RebasePanel.show({ repo, base: check.base, commits: await commitsBetween(repo, check.base), preset, silent: true, doneMessage: commits.length === 1 ? vscode.l10n.t('Dropped commit "{0}".', commits[0].subject) : vscode.l10n.t('Dropped {0} commits.', commits.length) });
	});
	ctx.register('changeline.log.interactiveRebase', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const oldest = sel.commits[sel.commits.length - 1];
		const check = await checkRewritable(sel.repo, [oldest], vscode.l10n.t('Interactive Rebase'));
		if (check) {
			const arranged = await arrangeAutosquash(sel.repo, await commitsBetween(sel.repo, check.base), undefined);
			await RebasePanel.show({ repo: sel.repo, base: check.base, ...arranged });
		}
	});
	ctx.register('changeline.interactiveRebase', async (arg?: { repo?: string; base?: string; onto?: string; root?: boolean; autosquash?: boolean; updateRefs?: boolean; rebaseMerges?: boolean; keepEmpty?: boolean }) => {
		const repo = await resolveRepo(arg);
		if (!repo) {
			return;
		}
		let base = arg?.base;
		if (!base && !arg?.root) {
			const value = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Rebase commits after this revision (e.g. HEAD~5, main, a commit hash)'), value: repo.state.upstream ?? 'HEAD~5' });
			if (!value) {
				return;
			}
			base = (await repo.mergeBase('HEAD', value)) ?? value;
		}
		const commits = await commitsBetween(repo, base);
		if (!commits.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No commits to rebase.'));
			return;
		}
		const onto = arg?.onto && (!base || (await repo.revParse(arg.onto)) !== base) ? arg.onto : undefined;
		const options = { updateRefs: arg?.updateRefs, rebaseMerges: arg?.rebaseMerges, keepEmpty: arg?.keepEmpty };
		if (commits.some((c) => c.parents.length > 1)) {
			if (!arg?.rebaseMerges) {
				void vscode.window.showWarningMessage(vscode.l10n.t('Interactive rebase is not possible: the range contains merge commits, which would be flattened. Rebase from a commit after the last merge, or keep the merges with --rebase-merges.'));
				return;
			}
			await editRebaseTodo(repo, base, onto, options);
			return;
		}
		const arranged = await arrangeAutosquash(repo, commits, arg?.autosquash);
		await RebasePanel.show({ repo, base, onto, options, ...arranged });
	});
	ctx.register('changeline.log.pushUpToHere', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await PushPanel.show({ repos: [sel.repo], source: sel.commits[0].hash });
		}
	});
	ctx.register('changeline.log.newBranch', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await newBranch(sel.repo, sel.commits[0].hash);
		}
	});
	ctx.register('changeline.log.newTag', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await newTag(sel.repo, sel.commits[0].hash);
		}
	});
	ctx.register('changeline.log.goToParent', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel && sel.commits[0].parents[0]) {
			sel.controller.selectCommit(sel.commits[0].parents[0]);
		}
	});
	ctx.register('changeline.log.goToChild', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (!sel) {
			return;
		}
		const out = await sel.repo.run(['rev-list', '--all', '--children']);
		const line = out.stdout.split('\n').find((l) => l.startsWith(sel.commits[0].hash));
		const child = line?.split(' ')[1];
		if (child) {
			sel.controller.selectCommit(child);
		}
	});
	ctx.register('changeline.log.goTo', async (arg?: LogArg) => {
		await controllerOf(arg)?.goToReference();
	});
	ctx.register('changeline.log.openInBrowser', async (arg?: LogArg) => {
		const sel = await selectedCommits(arg);
		if (sel) {
			await openInBrowser(sel.repo, 'commit', sel.commits[0].hash);
		}
	});
	ctx.register('changeline.log.refresh', (arg?: LogArg) => controllerOf(arg)?.refresh());

	const fileArg = async (arg?: LogArg) => {
		const c = controllerOf(arg);
		const repo = c?.repo;
		if (!c || !repo || !arg?.path) {
			return undefined;
		}
		const commits = c.selectedCommits.length ? c.selectedCommits : arg.hash ? [await repo.getCommit(arg.hash)] : [];
		if (!commits.length) {
			return undefined;
		}
		const file: FileChange = { path: arg.path, origPath: arg.origPath, status: (arg.status as FileChange['status']) ?? 'M' };
		const files = arg.files?.some((f) => f.path === file.path) ? arg.files : [file];
		return { repo, commits, file, files, newest: commits[0], oldest: commits[commits.length - 1] };
	};
	ctx.register('changeline.history.getRevision', (arg?: LogArg) => vscode.commands.executeCommand('changeline.logFile.getRevision', arg));
	ctx.register('changeline.history.annotate', (arg?: LogArg) => vscode.commands.executeCommand('changeline.logFile.annotate', arg));
	ctx.register('changeline.history.showAllAffectedFiles', async (arg?: LogArg) => {
		const c = controllerOf(arg);
		const hash = arg?.hash ?? c?.selectedCommits[0]?.hash;
		if (c?.repo && hash) {
			await vscode.commands.executeCommand('changeline.showLog', { repo: c.repo.root, hash });
		}
	});
	ctx.register('changeline.logFile.showDiff', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (!a) {
			return;
		}
		await openDiff(fileDiffContext(a));
	});
	ctx.register('changeline.logFile.showDiffNewWindow', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			await openDiff(fileDiffContext(a));
			await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
		}
	});
	ctx.register('changeline.logFile.createPatch', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			const patch = await a.repo.createPatch({ from: a.oldest.parents[0] ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904', to: a.newest.hash, paths: a.files.flatMap((f) => (f.origPath ? [f.origPath, f.path] : [f.path])) });
			await savePatch(patch, `${shortHash(a.newest.hash)}.patch`, a.repo.root);
		}
	});
	ctx.register('changeline.logFile.compareWithLocal', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			await openDiff({ targets: [revisionTarget(a.repo, a.newest.hash, undefined, { ...a.file, status: a.file.status === 'A' ? 'M' : a.file.status, origPath: undefined })], index: 0 });
		}
	});
	ctx.register('changeline.logFile.dropSelectedChanges', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (!a || a.commits.length !== 1) {
			return;
		}
		const c = await a.repo.getCommit(a.newest.hash);
		if (!(await checkRewritable(a.repo, [c], vscode.l10n.t('Drop Selected Changes')))) {
			return;
		}
		const what = a.files.length === 1 ? a.files[0].path : plural(a.files.length, '{0} file', '{0} files');
		if (!(await confirm(vscode.l10n.t('Drop the changes of {0} from commit {1}?', what, shortHash(c.hash)), vscode.l10n.t('Drop'), vscode.l10n.t('The commit and the commits after it are rewritten.')))) {
			return;
		}
		const replacement = await commitWithout(a.repo, c, a.files, c.body);
		await replaceCommit(a.repo, c, replacement, vscode.l10n.t('Dropped the changes of {0} from {1}', what, shortHash(c.hash)));
	});
	ctx.register('changeline.logFile.extractSelectedChanges', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (!a || a.commits.length !== 1) {
			return;
		}
		const c = await a.repo.getCommit(a.newest.hash);
		if (!(await checkRewritable(a.repo, [c], vscode.l10n.t('Extract Selected Changes to Separate Commit')))) {
			return;
		}
		const message = await vscode.window.showInputBox({ title: vscode.l10n.t('Extract Selected Changes to Separate Commit'), prompt: vscode.l10n.t('Message of the new commit with the selected changes'), value: c.subject, ignoreFocusOut: true });
		if (!message?.trim()) {
			return;
		}
		const first = await commitWithout(a.repo, c, a.files, c.body);
		const tree = (await a.repo.run(['rev-parse', `${c.hash}^{tree}`])).stdout.trim();
		const second = await commitTree(a.repo, c, tree, first, message.trim());
		await replaceCommit(a.repo, c, second, vscode.l10n.t('Extracted {0} from {1}', a.files.length === 1 ? a.files[0].path : plural(a.files.length, '{0} file', '{0} files'), shortHash(c.hash)));
	});
	ctx.register('changeline.logFile.showThreeSideDiff', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		const c = a?.newest;
		if (!a || !c || c.parents.length < 2) {
			return;
		}
		const read = async (ref: string) => (await a.repo.getContentOrEmpty(ref, a.file.path, { filters: true }))?.toString('utf8') ?? '';
		const [left, middle, right] = await Promise.all([read(c.parents[0]), read(c.hash), read(c.parents[1])]);
		await showThreeSide(vscode.l10n.t('{0} in merge {1}', basename(a.file.path), shortHash(c.hash)), a.repo.absolutePath(a.file.path), { text: left, title: vscode.l10n.t('Parent 1 ({0})', shortHash(c.parents[0])) }, { text: middle, title: vscode.l10n.t('Merge result ({0})', shortHash(c.hash)) }, { text: right, title: vscode.l10n.t('Parent 2 ({0})', shortHash(c.parents[1])) });
	});
	ctx.register('changeline.logFile.compareBeforeWithLocal', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		const before = a?.oldest.parents[0];
		if (a && before) {
			const then = a.file.origPath ?? a.file.path;
			await openDiff({ targets: [{ ...revisionTarget(a.repo, before, undefined, { path: a.file.path, origPath: then !== a.file.path ? then : undefined, status: fs.existsSync(a.repo.absolutePath(a.file.path)) ? 'M' : 'D' }), leftTitle: shortHash(before) }], index: 0 });
		}
	});
	ctx.register('changeline.logFile.openRepositoryVersion', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			const ref = a.file.status === 'D' ? a.newest.parents[0] : a.newest.hash;
			await vscode.window.showTextDocument(toGitUri(a.repo, ref, a.file.status === 'D' ? a.file.origPath ?? a.file.path : a.file.path), { preview: true });
		}
	});
	ctx.register('changeline.logFile.editSource', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			await vscode.window.showTextDocument(vscode.Uri.file(a.repo.absolutePath(a.file.path)), { preview: false });
		}
	});
	ctx.register('changeline.logFile.getRevision', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (!a || a.file.status === 'D') {
			return;
		}
		if (!(await confirm(vscode.l10n.t('Replace the local {0} with its version from {1}?', a.file.path, shortHash(a.newest.hash)), vscode.l10n.t('Get'), vscode.l10n.t('Local changes to this file are overwritten.')))) {
			return;
		}
		await a.repo.restore([a.file.path], a.newest.hash, { staged: false, worktree: true });
		void vscode.window.showInformationMessage(vscode.l10n.t('{0} restored from {1}.', a.file.path, shortHash(a.newest.hash)));
	});
	ctx.register('changeline.logFile.revertSelectedChanges', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a && (await confirm(vscode.l10n.t('Revert the changes made to {0} in {1}?', a.files.length === 1 ? a.file.path : plural(a.files.length, '{0} file', '{0} files'), shortHash(a.newest.hash)), vscode.l10n.t('Revert')))) {
			await applyPartialPatch(a.repo, a.oldest.parents[0], a.newest.hash, a.files, true);
		}
	});
	ctx.register('changeline.logFile.cherryPickSelectedChanges', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			await applyPartialPatch(a.repo, a.oldest.parents[0], a.newest.hash, a.files, false);
		}
	});
	ctx.register('changeline.logFile.historyUpToHere', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			openLogPanel({ kind: 'history', repoRoot: a.repo.root, path: a.file.path, revisions: [a.newest.hash], title: vscode.l10n.t('History: {0} up to {1}', a.file.path, shortHash(a.newest.hash)) }, vscode.l10n.t('History: {0}', basename(a.file.path)));
		}
	});
	ctx.register('changeline.logFile.annotate', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a && a.file.status !== 'D') {
			const doc = await vscode.window.showTextDocument(toGitUri(a.repo, a.newest.hash, a.file.path), { preview: true });
			await vscode.commands.executeCommand('changeline.annotate', doc.document.uri);
		}
	});
	ctx.register('changeline.logFile.openInBrowser', async (arg?: LogArg) => {
		const a = await fileArg(arg);
		if (a) {
			await openInBrowser(a.repo, 'file', a.newest.hash, a.file.path);
		}
	});
}
