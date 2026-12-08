import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { fromGitUri } from '../content';
import { DiffSide, localChangeTarget, openDiff, revisionTarget } from '../diff';
import { services } from '../services';
import type { FileChange } from '../shared/types';
import { basename, capitalize, config, formatDate, plural, samePath, shortHash } from '../util';
import type { ChangesView } from '../views/changesView';
import { ComparePanel } from '../webviews/comparePanel';
import { ConflictsPanel } from '../webviews/conflictsPanel';
import { showDialog } from '../webviews/dialogPanel';
import type { Repository } from '../git/repository';
import { formatPatchInfo, isPatch, patchFiles, rewritePatchPaths } from '../shared/patch';
import { showThreeSide } from '../webviews/mergePanel';
import { addWithIgnored, changedFilesUnder, ignoreInRepository, rollbackDialog } from './changes';
import { changelistTargetFields, resolveChangelistTarget } from './changelistPicker';
import { CommandContext, confirm, handleOutcome, resolveRepo, uriOf } from './common';
import { openInBrowser } from './history';

/** Default of `changeline.vcsOperations.items`: the commands of the VCS Operations popup, `-Title` starts a section. */
export const VCS_OPERATIONS = [
	'-Git', 'changeline.commit', 'changeline.push', 'changeline.updateProject', 'changeline.pull', 'changeline.fetch',
	'-', 'changeline.branches', 'changeline.newBranch', 'changeline.newTag', 'changeline.merge', 'changeline.rebase', 'changeline.resetHead',
	'-', 'changeline.stashChanges', 'changeline.unstashChanges', 'changeline.shelveChanges', 'changeline.changes.rollback', 'changeline.showLog',
	'-', 'changeline.pullRequests.create', 'changeline.pullRequests.show', 'changeline.github.share', 'changeline.gitlab.share', 'changeline.github.createGist', 'changeline.gitlab.createSnippet', 'changeline.github.syncFork', 'changeline.accounts',
	'-Current File', 'changeline.showDiff', 'changeline.showHistory', 'changeline.annotate', 'changeline.compareWithRevision', 'changeline.compareWithBranch', 'changeline.compareWithClipboard', 'changeline.rollbackFile', 'changeline.openInBrowser',
	'-More', 'changeline.changes.createPatch', 'changeline.applyPatch', 'changeline.manageRemotes', 'changeline.worktrees', 'changeline.clone', 'changeline.unshallow', 'changeline.showConsole',
];

/** Commands of the popup that act on the file of the active editor; they are listed only for a file of a repository. */
const FILE_OPERATIONS = new Set(['changeline.showDiff', 'changeline.showHistory', 'changeline.showHistoryForSelection', 'changeline.annotate', 'changeline.compareWithRevision', 'changeline.compareWithBranch', 'changeline.compareWithClipboard', 'changeline.rollbackFile', 'changeline.openInBrowser', 'changeline.commitFile', 'changeline.addFile']);

/** Labels with icons and shortcuts of the commands and sections of the VCS Operations popup. */
function vcsOperationLabels(): { commands: Record<string, { label: string; description?: string }>; separators: Record<string, string> } {
	return {
		separators: { Git: vscode.l10n.t('Git'), 'Current File': vscode.l10n.t('Current File'), More: vscode.l10n.t('More') },
		commands: {
			'changeline.commit': { label: vscode.l10n.t('$(check) Commit...'), description: '⌘K' },
			'changeline.push': { label: vscode.l10n.t('$(arrow-up) Push...'), description: '⇧⌘K' },
			'changeline.updateProject': { label: vscode.l10n.t('$(arrow-down) Update Project...'), description: '⌘T' },
			'changeline.pull': { label: vscode.l10n.t('$(git-pull-request) Pull...') },
			'changeline.fetch': { label: vscode.l10n.t('$(repo-fetch) Fetch') },
			'changeline.branches': { label: vscode.l10n.t('$(git-branch) Branches...') },
			'changeline.newBranch': { label: vscode.l10n.t('$(add) New Branch...') },
			'changeline.newTag': { label: vscode.l10n.t('$(tag) New Tag...') },
			'changeline.merge': { label: vscode.l10n.t('$(git-merge) Merge...') },
			'changeline.rebase': { label: vscode.l10n.t('$(git-pull-request-go-to-changes) Rebase...') },
			'changeline.resetHead': { label: vscode.l10n.t('$(discard) Reset HEAD...') },
			'changeline.stashChanges': { label: vscode.l10n.t('$(archive) Stash Changes...') },
			'changeline.unstashChanges': { label: vscode.l10n.t('$(archive) Unstash Changes...') },
			'changeline.shelveChanges': { label: vscode.l10n.t('$(inbox) Shelve Changes...') },
			'changeline.changes.rollback': { label: vscode.l10n.t('$(discard) Rollback...') },
			'changeline.showLog': { label: vscode.l10n.t('$(history) Show Git Log') },
			'changeline.pullRequests.create': { label: vscode.l10n.t('$(git-pull-request-create) Create Pull Request...') },
			'changeline.pullRequests.show': { label: vscode.l10n.t('$(git-pull-request) View Pull Requests') },
			'changeline.github.share': { label: vscode.l10n.t('$(github) Share Project on GitHub...') },
			'changeline.gitlab.share': { label: vscode.l10n.t('$(repo) Share Project on GitLab...') },
			'changeline.github.createGist': { label: vscode.l10n.t('$(github) Create Gist...') },
			'changeline.gitlab.createSnippet': { label: vscode.l10n.t('$(repo) Create Snippet...') },
			'changeline.github.syncFork': { label: vscode.l10n.t('$(repo-forked) Sync Fork') },
			'changeline.accounts': { label: vscode.l10n.t('$(account) Manage Accounts...') },
			'changeline.showDiff': { label: vscode.l10n.t('$(diff) Show Diff'), description: '⌘D' },
			'changeline.showHistory': { label: vscode.l10n.t('$(history) Show History') },
			'changeline.annotate': { label: vscode.l10n.t('$(person) Annotate with Git Blame') },
			'changeline.compareWithRevision': { label: vscode.l10n.t('$(git-compare) Compare with Revision...') },
			'changeline.compareWithBranch': { label: vscode.l10n.t('$(git-compare) Compare with Branch...') },
			'changeline.compareWithClipboard': { label: vscode.l10n.t('$(clippy) Compare with Clipboard') },
			'changeline.rollbackFile': { label: vscode.l10n.t('$(discard) Rollback...') },
			'changeline.openInBrowser': { label: vscode.l10n.t('$(link-external) Open in Browser') },
			'changeline.changes.createPatch': { label: vscode.l10n.t('$(file-diff) Create Patch...') },
			'changeline.applyPatch': { label: vscode.l10n.t('$(file-add) Apply Patch...') },
			'changeline.manageRemotes': { label: vscode.l10n.t('$(cloud) Manage Remotes...') },
			'changeline.worktrees': { label: vscode.l10n.t('$(repo-forked) Manage Worktrees...') },
			'changeline.clone': { label: vscode.l10n.t('$(repo-clone) Clone...') },
			'changeline.unshallow': { label: vscode.l10n.t('$(cloud-download) Unshallow Repository') },
			'changeline.showConsole': { label: vscode.l10n.t('$(output) Show Git Console') },
		},
	};
}

/** Title of a command of the popup that has no label of its own: from the manifest of the extension that contributes it, else the id. */
function commandTitle(id: string): string {
	for (const ext of vscode.extensions.all) {
		const c = (ext.packageJSON?.contributes?.commands as { command: string; title: string | { value: string } }[] | undefined)?.find((x) => x.command === id);
		if (c) {
			const title = typeof c.title === 'string' ? c.title : c.title?.value;
			if (title && !/^%.+%$/.test(title)) {
				return title;
			}
		}
	}
	return id;
}

function repoFile(arg: unknown) {
	const uri = uriOf(arg);
	if (!uri || uri.scheme !== 'file') {
		void vscode.window.showWarningMessage(vscode.l10n.t('Select a file in the workspace.'));
		return undefined;
	}
	const repo = services().repos.getRepository(uri);
	if (!repo) {
		void vscode.window.showWarningMessage(vscode.l10n.t('The file is not under Git version control.'));
		return undefined;
	}
	const rel = repo.relativePath(uri.fsPath);
	const isDir = fs.existsSync(uri.fsPath) && fs.statSync(uri.fsPath).isDirectory();
	return { uri, repo, rel, isDir };
}

/**
 * The files selected in the Explorer, for keybindings there (VS Code passes them only to menu commands): read
 * through the Explorer's Copy Path, the clipboard is restored afterwards. Falls back to the active editor.
 */
async function explorerSelection(): Promise<vscode.Uri[]> {
	const previous = await vscode.env.clipboard.readText();
	await vscode.env.clipboard.writeText('');
	try {
		await vscode.commands.executeCommand('copyFilePath');
		const paths = (await vscode.env.clipboard.readText()).split(/\r?\n/).filter((p) => p && path.isAbsolute(p) && fs.existsSync(p));
		const editor = vscode.window.activeTextEditor?.document.uri;
		return paths.length ? paths.map((p) => vscode.Uri.file(p)) : editor ? [editor] : [];
	} finally {
		await vscode.env.clipboard.writeText(previous);
	}
}

function currentChange(repo: ReturnType<typeof repoFile> & object): FileChange {
	const st = repo.repo.state;
	return st.changes.find((c) => c.path === repo.rel) ?? st.untracked.find((c) => c.path === repo.rel) ?? { path: repo.rel, status: 'M' };
}

export function registerFileCommands(ctx: CommandContext, view: ChangesView): void {
	ctx.register('changeline.showDiff', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f) {
			return;
		}
		if (f.isDir) {
			await ComparePanel.show({ repo: f.repo, title: vscode.l10n.t('Local Changes: {0}', f.rel || f.repo.name), left: 'HEAD', right: undefined, leftLabel: 'HEAD', rightLabel: vscode.l10n.t('Local'), paths: f.rel ? [f.rel] : undefined });
			return;
		}
		const change = currentChange(f);
		await openDiff({ targets: [localChangeTarget(f.repo, change, change.status === '?' ? 'unversioned' : 'changelist')], index: 0 });
	});
	ctx.register('changeline.compareWith', async (arg?: unknown) => {
		const editor = vscode.window.activeTextEditor;
		if (arg === undefined && editor) {
			const picked = await pickFileFor(editor);
			if (picked) {
				await compareTwo(picked, editor.document.uri, editor.document);
			}
			return;
		}
		await vscode.commands.executeCommand('changeline.compareFiles', arg, [arg]);
	});
	ctx.register('changeline.compareFiles', async (arg?: unknown, args?: unknown[]) => {
		const fromExplorer = !!arg && typeof arg === 'object' && (arg as { explorerSelection?: unknown }).explorerSelection === true;
		const uris = (fromExplorer ? await explorerSelection() : (Array.isArray(args) && args.length ? args : [arg]).map(uriOf)).filter((u): u is vscode.Uri => !!u && u.scheme === 'file');
		if (fromExplorer && uris.length === 2 && uris.every((u) => fs.statSync(u.fsPath).isDirectory())) {
			await vscode.commands.executeCommand('changeline.compareDirectories', uris[0], uris);
			return;
		}
		if (uris.length === 1) {
			const picked = await vscode.window.showOpenDialog({ title: vscode.l10n.t('Compare {0} With', basename(uris[0].fsPath)), defaultUri: vscode.Uri.file(path.dirname(uris[0].fsPath)), canSelectMany: false });
			if (picked?.[0]) {
				await compareTwo(uris[0], picked[0]);
			}
			return;
		}
		if (uris.length === 3) {
			const read = (u: vscode.Uri) => ({ text: fs.readFileSync(u.fsPath, 'utf8'), title: vscode.workspace.asRelativePath(u) });
			void showThreeSide(uris.map((u) => basename(u.fsPath)).join(' ↔ '), uris[1].fsPath, read(uris[0]), read(uris[1]), read(uris[2]));
			return;
		}
		if (uris.length !== 2) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Select two or three files to compare.'));
			return;
		}
		if (uris.every((u) => fs.statSync(u.fsPath, { throwIfNoEntry: false })?.isDirectory())) {
			const { DirDiffPanel } = await import('../webviews/dirDiffPanel');
			DirDiffPanel.show(uris[0].fsPath, uris[1].fsPath);
			return;
		}
		await compareTwo(uris[0], uris[1]);
	});
	ctx.register('changeline.compareWithEditor', async (arg?: unknown) => {
		const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
		if (!editor) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Open the file to compare with in an editor first.'));
			return;
		}
		const uri = arg !== undefined ? uriOf(arg) : await pickFileFor(editor);
		if (uri) {
			await compareTwo(uri, editor.document.uri, editor.document);
		}
	});
	ctx.register('changeline.compareDirectories', async (arg?: unknown, args?: unknown[]) => {
		let dirs = (Array.isArray(args) && args.length ? args : [arg]).map(uriOf).filter((u): u is vscode.Uri => !!u && u.scheme === 'file' && fs.statSync(u.fsPath, { throwIfNoEntry: false })?.isDirectory() === true);
		while (dirs.length < 2) {
			const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: dirs.length ? vscode.l10n.t('Folder to compare {0} with', basename(dirs[0].fsPath)) : vscode.l10n.t('Compare Directories'), openLabel: vscode.l10n.t('Compare') });
			if (!picked?.[0]) {
				return;
			}
			dirs = [...dirs, picked[0]];
		}
		const { DirDiffPanel } = await import('../webviews/dirDiffPanel');
		DirDiffPanel.show(dirs[0].fsPath, dirs[1].fsPath);
	});
	ctx.register('changeline.blankDiff', async () => {
		const [left, right] = await Promise.all([vscode.workspace.openTextDocument({ content: '' }), vscode.workspace.openTextDocument({ content: '' })]);
		blankDiffs.push({ left: left.uri, right: right.uri });
		await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, vscode.l10n.t('Blank Diff (paste the texts to compare)'));
		await updateBlankDiffContext();
	});
	services().context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(() => void updateBlankDiffContext()), vscode.window.tabGroups.onDidChangeTabGroups(() => void updateBlankDiffContext()));
	const switchBlankSide = async (choose: (current: vscode.Uri) => Promise<vscode.Uri | undefined>) => {
		const pair = activeBlankDiff();
		if (!pair) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Open a blank diff window first.'));
			return;
		}
		const focused = vscode.window.activeTextEditor?.document.uri.toString() === pair.left.toString() ? 'left' : 'right';
		const uri = await choose(pair[focused]);
		if (!uri) {
			return;
		}
		const next = { ...pair, [focused]: uri };
		blankDiffs.splice(blankDiffs.indexOf(pair), 1, next);
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		const title = next.left.scheme === 'untitled' && next.right.scheme === 'untitled' ? vscode.l10n.t('Blank Diff (paste the texts to compare)') : `${basename(next.left.fsPath || next.left.path)} ↔ ${basename(next.right.fsPath || next.right.path)}`;
		await vscode.commands.executeCommand('vscode.diff', next.left, next.right, title);
		if (tab) {
			await vscode.window.tabGroups.close(tab).then(undefined, () => undefined);
		}
		await updateBlankDiffContext();
	};
	ctx.register('changeline.blankDiff.switchToBlank', () => switchBlankSide(async () => (await vscode.workspace.openTextDocument({ content: '' })).uri));
	ctx.register('changeline.blankDiff.switchToFile', () =>
		switchBlankSide(async (current) => (await vscode.window.showOpenDialog({ title: vscode.l10n.t('Switch to a File'), canSelectMany: false, defaultUri: current.scheme === 'file' ? current : vscode.workspace.workspaceFolders?.[0]?.uri }))?.[0]),
	);
	ctx.register('changeline.blankDiff.switchToRecent', () =>
		switchBlankSide(async (current) => {
			const seen = new Set<string>([current.toString()]);
			const recent = [...vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((t) => (t.input instanceof vscode.TabInputText ? t.input.uri : undefined)), ...vscode.workspace.textDocuments.map((d) => d.uri)].filter(
				(u): u is vscode.Uri => !!u && u.scheme === 'file' && !seen.has(u.toString()) && !!seen.add(u.toString()),
			);
			if (!recent.length) {
				void vscode.window.showInformationMessage(vscode.l10n.t('No recent files.'));
				return undefined;
			}
			return (await vscode.window.showQuickPick(recent.map((u) => ({ label: basename(u.fsPath), description: vscode.workspace.asRelativePath(u), uri: u })), { title: vscode.l10n.t('Switch to Recent') }))?.uri;
		}),
	);
	ctx.register('changeline.externalDiff.test', async () => {
		const { testExternalDiff } = await import('../externalTools');
		await testExternalDiff(false);
	});
	ctx.register('changeline.externalDiff.testThreeSide', async () => {
		const { testExternalDiff } = await import('../externalTools');
		await testExternalDiff(true);
	});
	ctx.register('changeline.blankDiff.threeSide', async () => {
		const pair = activeBlankDiff() ?? blankDiffs[blankDiffs.length - 1];
		if (!pair) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Open a blank diff window first.'));
			return;
		}
		const [left, right] = await Promise.all([vscode.workspace.openTextDocument(pair.left), vscode.workspace.openTextDocument(pair.right)]);
		const pick = await vscode.window.showQuickPick(
			[
				{ label: `$(file) ${vscode.l10n.t('From File...')}`, source: 'file' as const },
				{ label: `$(clippy) ${vscode.l10n.t('From Clipboard')}`, source: 'clipboard' as const },
				{ label: `$(file-text) ${vscode.l10n.t('Empty')}`, source: 'empty' as const },
			],
			{ title: vscode.l10n.t('Third Text for the Three-Side Viewer') },
		);
		if (!pick) {
			return;
		}
		let third = { text: '', title: vscode.l10n.t('Empty') };
		if (pick.source === 'file') {
			const picked = await vscode.window.showOpenDialog({ title: vscode.l10n.t('Select the third file'), canSelectMany: false });
			if (!picked?.[0]) {
				return;
			}
			third = { text: (await vscode.workspace.fs.readFile(picked[0])).toString(), title: vscode.workspace.asRelativePath(picked[0]) };
		} else if (pick.source === 'clipboard') {
			third = { text: await vscode.env.clipboard.readText(), title: vscode.l10n.t('Clipboard') };
		}
		void showThreeSide(vscode.l10n.t('Blank Diff'), path.join(os.tmpdir(), 'blank-diff.txt'), { text: left.getText(), title: vscode.l10n.t('Left') }, { text: right.getText(), title: vscode.l10n.t('Right') }, third, true);
	});
	ctx.register('changeline.compareWithRevision', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f) {
			return;
		}
		if (f.isDir) {
			const commits = await f.repo.log({ revisions: ['HEAD'], paths: [f.rel || '.'], limit: 300 });
			const picked = await vscode.window.showQuickPick(
				commits.map((c) => ({ label: `$(git-commit) ${shortHash(c.hash)}`, description: c.subject, detail: `${c.author} · ${formatDate(c.authorDate)}`, commit: c })),
				{ title: vscode.l10n.t('Compare {0} with Revision', f.rel || f.repo.name), matchOnDescription: true, matchOnDetail: true },
			);
			if (picked) {
				await ComparePanel.show({ repo: f.repo, title: vscode.l10n.t('Compare {0} with {1}', f.rel || f.repo.name, shortHash(picked.commit.hash)), left: picked.commit.hash, right: undefined, leftLabel: shortHash(picked.commit.hash), rightLabel: vscode.l10n.t('Local'), paths: f.rel ? [f.rel] : undefined });
			}
			return;
		}
		const history = await f.repo.fileHistory(f.rel, { limit: 300 });
		const pick = await vscode.window.showQuickPick(
			history.map((c) => ({ label: `$(git-commit) ${shortHash(c.hash)}`, description: c.subject, detail: `${c.author} · ${formatDate(c.authorDate)}`, commit: c })),
			{ title: vscode.l10n.t('Compare {0} with Revision', basename(f.rel)), matchOnDescription: true, matchOnDetail: true },
		);
		if (!pick) {
			return;
		}
		const pathThen = pick.commit.files.find((x) => x.status !== 'D')?.path ?? f.rel;
		await openDiff({ targets: [{ ...revisionTarget(f.repo, pick.commit.hash, undefined, { path: f.rel, origPath: pathThen !== f.rel ? pathThen : undefined, status: 'M' }), leftTitle: shortHash(pick.commit.hash) }], index: 0 });
	});
	ctx.register('changeline.compareWithBranch', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f) {
			return;
		}
		const refs = f.repo.refs.filter((r) => !r.current);
		const pick = await vscode.window.showQuickPick(
			refs.map((r) => ({ label: `${r.type === 'tag' ? '$(tag)' : r.type === 'remote' ? '$(cloud)' : '$(git-branch)'} ${r.shortName}`, ref: r.type === 'tag' ? `refs/tags/${r.shortName}` : r.shortName, name: r.shortName })),
			{ title: vscode.l10n.t('Compare {0} with Branch', f.rel || f.repo.name) },
		);
		if (!pick) {
			return;
		}
		if (f.isDir) {
			await ComparePanel.show({ repo: f.repo, title: vscode.l10n.t('Compare {0} with {1}', f.rel || f.repo.name, pick.name), left: pick.ref, right: undefined, leftLabel: pick.name, rightLabel: vscode.l10n.t('Local'), paths: f.rel ? [f.rel] : undefined });
			return;
		}
		const exists = await f.repo.getContentOrEmpty(pick.ref, f.rel);
		await openDiff({ targets: [{ ...revisionTarget(f.repo, pick.ref, undefined, { path: f.rel, status: exists ? 'M' : 'A' }), leftTitle: pick.name }], index: 0 });
	});
	ctx.register('changeline.compareWithLatestRepositoryVersion', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f || f.isDir) {
			return;
		}
		const upstream = f.repo.state.upstream;
		if (!upstream) {
			void vscode.window.showInformationMessage(vscode.l10n.t("No tracked branch configured for '{0}'.", f.repo.state.branch ?? f.repo.name));
			return;
		}
		const exists = await f.repo.getContentOrEmpty(upstream, f.rel);
		await openDiff({ targets: [{ ...revisionTarget(f.repo, upstream, undefined, { path: f.rel, status: exists ? 'M' : 'A' }), leftTitle: upstream }], index: 0 });
	});
	ctx.register('changeline.closeUnmodifiedTabs', async () => {
		const repos = services().repos;
		const changed = (uri: vscode.Uri) => {
			const repo = repos.getRepository(uri);
			const rel = repo?.relativePath(uri.fsPath);
			return !!repo && !!rel && [...repo.state.changes, ...repo.state.staged, ...repo.state.untracked, ...repo.state.conflicts].some((c) => c.path === rel);
		};
		const tabs = vscode.window.tabGroups.all
			.flatMap((g) => g.tabs)
			.filter((t) => !t.isDirty && !t.isPinned && t.input instanceof vscode.TabInputText && t.input.uri.scheme === 'file' && !changed(t.input.uri));
		await vscode.window.tabGroups.close(tabs);
	});
	ctx.register('changeline.showCurrentRevision', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f) {
			return;
		}
		const [last] = await f.repo.log({ revisions: ['HEAD'], paths: [f.rel || '.'], limit: 1 });
		if (last) {
			await vscode.commands.executeCommand('changeline.showLog', { repo: f.repo.root, hash: last.hash });
		}
	});
	ctx.register('changeline.rollbackFile', async (arg?: unknown, args?: unknown[]) => {
		const uris = (Array.isArray(args) && args.length ? args : [arg]).map(uriOf).filter((u): u is vscode.Uri => !!u);
		const files = changedFilesUnder(view, uris);
		await rollbackDialog(view, files);
	});
	ctx.register('changeline.addFile', async (arg?: unknown, args?: unknown[]) => {
		const fromExplorer = !!arg && typeof arg === 'object' && (arg as { explorerSelection?: unknown }).explorerSelection === true;
		const uris = fromExplorer ? await explorerSelection() : (Array.isArray(args) && args.length ? args : [arg]).map(uriOf).filter((u): u is vscode.Uri => !!u);
		const byRepo = new Map<Repository, string[]>();
		for (const u of uris) {
			const repo = services().repos.getRepository(u);
			if (repo) {
				byRepo.set(repo, [...(byRepo.get(repo) ?? []), repo.relativePath(u.fsPath) || '.']);
			}
		}
		for (const [repo, rels] of byRepo) {
			await addWithIgnored(repo, rels);
		}
	});
	ctx.register('changeline.addToGitignore', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f) {
			return;
		}
		await ignoreInRepository(f.repo, [{ rel: f.rel, isDir: f.isDir }]);
	});
	ctx.register('changeline.openInBrowser', async (arg?: unknown) => {
		const f = repoFile(arg);
		if (!f) {
			return;
		}
		const editor = vscode.window.activeTextEditor;
		const lines: [number, number] | undefined = editor && samePath(editor.document.uri.fsPath, f.uri.fsPath) ? [editor.selection.start.line + 1, editor.selection.end.line + 1] : undefined;
		const ref = f.repo.state.upstream && f.repo.state.ahead === 0 ? f.repo.state.branch! : f.repo.state.head!;
		await openInBrowser(f.repo, 'file', ref, f.rel, lines);
	});

	ctx.register('changeline.resolveConflicts', () => ConflictsPanel.show());
	ctx.register('changeline.continueOperation', async (arg?: unknown) => {
		const repo = await resolveRepo(arg ?? services().repos.repositories.find((r) => r.state.operation !== 'none'));
		if (!repo) {
			return;
		}
		if (repo.state.conflicts.length) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Resolve the remaining conflicts first.'), vscode.l10n.t('Resolve...')).then((c) => c && ConflictsPanel.show());
			return;
		}
		if (repo.state.operation === 'merge') {
			await vscode.commands.executeCommand('changeline.commit', { message: (await repo.readGitFile('MERGE_MSG'))?.replace(/^#.*$/gm, '').trim() });
			return;
		}
		if (repo.state.unstaged.length && repo.state.operation !== 'none') {
			await repo.stage(repo.state.unstaged.map((c) => c.path));
		}
		const op = repo.state.operation;
		const outcome = await repo.continueOperation();
		await handleOutcome(repo, outcome, op === 'rebase' ? vscode.l10n.t('Rebase continued') : op === 'cherry-pick' ? vscode.l10n.t('Cherry-pick continued') : vscode.l10n.t('Operation continued'));
	});
	ctx.register('changeline.abortOperation', async (arg?: unknown) => {
		const repo = await resolveRepo(arg ?? services().repos.repositories.find((r) => r.state.operation !== 'none'));
		if (!repo || repo.state.operation === 'none') {
			return;
		}
		if (await confirm(vscode.l10n.t('Abort {0}? The repository returns to the state before the {1} started.', repo.state.operation, repo.state.operation), vscode.l10n.t('Abort'))) {
			await repo.abortOperation();
			void vscode.window.showInformationMessage(vscode.l10n.t('Aborted.'));
		}
	});
	ctx.register('changeline.skipCommit', async (arg?: unknown) => {
		const repo = await resolveRepo(arg ?? services().repos.repositories.find((r) => r.state.operation !== 'none'));
		if (repo) {
			await handleOutcome(repo, await repo.skipOperation(), vscode.l10n.t('Skipped commit'));
		}
	});
	ctx.register('changeline.applyPatch', async (arg?: unknown, listId?: unknown) => {
		const patchUri = arg instanceof vscode.Uri && /\.(patch|diff)$/i.test(arg.path) ? arg : undefined;
		const repo = patchUri ? services().repos.getRepository(patchUri) ?? (await resolveRepo()) : await resolveRepo(arg);
		if (!repo) {
			return;
		}
		const uris = patchUri ? [patchUri] : await vscode.window.showOpenDialog({ filters: { Patch: ['patch', 'diff'] }, defaultUri: vscode.Uri.file(repo.root) });
		if (uris?.length) {
			const list = typeof listId === 'string' ? services().changelists.get(listId)?.name : undefined;
			await applyPatchText(repo, await fs.promises.readFile(uris[0].fsPath, 'utf8'), basename(uris[0].path), list);
		}
	});
	ctx.register('changeline.applyPatchFromClipboard', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		const text = await vscode.env.clipboard.readText();
		if (!repo) {
			return;
		}
		if (!isPatch(text)) {
			void vscode.window.showInformationMessage(vscode.l10n.t('The clipboard does not contain a patch.'));
			return;
		}
		await applyPatchText(repo, text, vscode.l10n.t('Clipboard'));
	});
	ctx.register('changeline.vcsOperations', async () => {
		const repo = services().repos.current();
		const editor = vscode.window.activeTextEditor;
		const inRepo = !!(editor && services().repos.getRepository(editor.document.uri));
		const items: (vscode.QuickPickItem & { cmd?: string })[] = [];
		if (repo && repo.state.operation !== 'none') {
			items.push(
				{ label: vscode.l10n.t('{0} in progress', capitalize(repo.state.operation)), kind: vscode.QuickPickItemKind.Separator },
				...(repo.state.conflicts.length ? [{ label: vscode.l10n.t('$(warning) Resolve Conflicts...'), cmd: 'changeline.resolveConflicts' }] : []),
				{ label: vscode.l10n.t('$(debug-continue) Continue'), cmd: 'changeline.continueOperation' },
				...(repo.state.operation === 'rebase' || repo.state.operation === 'cherry-pick' ? [{ label: vscode.l10n.t('$(debug-step-over) Skip Commit'), cmd: 'changeline.skipCommit' }] : []),
				{ label: vscode.l10n.t('$(debug-stop) Abort'), cmd: 'changeline.abortOperation' },
			);
		}
		if (!repo) {
			items.push(
				{ label: vscode.l10n.t('Git'), kind: vscode.QuickPickItemKind.Separator },
				{ label: vscode.l10n.t('$(repo) Create Git Repository...'), cmd: 'changeline.init' },
				{ label: vscode.l10n.t('$(repo-clone) Clone...'), cmd: 'changeline.clone' },
				{ label: vscode.l10n.t('$(github) Share Project on GitHub...'), cmd: 'changeline.github.share' },
				{ label: vscode.l10n.t('$(repo) Share Project on GitLab...'), cmd: 'changeline.gitlab.share' },
				{ label: vscode.l10n.t('$(account) Manage Accounts...'), cmd: 'changeline.accounts' },
			);
			const first = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('VCS Operations') });
			if (first?.cmd) {
				await vscode.commands.executeCommand(first.cmd);
			}
			return;
		}
		const shallow = await repo.run(['rev-parse', '--is-shallow-repository']).then((r) => r.stdout.trim() === 'true', () => false);
		const labels = vcsOperationLabels();
		const available = (cmd: string) => (cmd === 'changeline.unshallow' ? shallow : FILE_OPERATIONS.has(cmd) ? inRepo : true);
		const configured = config<string[]>('vcsOperations.items', VCS_OPERATIONS);
		const list: (vscode.QuickPickItem & { cmd?: string })[] = [];
		for (const entry of Array.isArray(configured) ? configured : VCS_OPERATIONS) {
			if (typeof entry !== 'string' || !entry.trim()) {
				continue;
			}
			if (entry.startsWith('-')) {
				const title = entry.slice(1).trim();
				list.push({ label: labels.separators[title] ?? title, kind: vscode.QuickPickItemKind.Separator });
			} else if (available(entry)) {
				const known = labels.commands[entry];
				list.push({ label: known?.label ?? commandTitle(entry), description: known?.description, cmd: entry });
			}
		}
		items.push(...list.filter((it, i) => it.kind !== vscode.QuickPickItemKind.Separator || (list[i + 1] && list[i + 1].kind !== vscode.QuickPickItemKind.Separator)));
		const pick = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('VCS Operations'), placeHolder: repo ? `${repo.name} · ${repo.state.branch ?? 'detached'}${repo.state.changes.length ? ` · ${plural(repo.state.changes.length, '{0} change', '{0} changes')}` : ''}` : undefined });
		if (pick?.cmd) {
			await vscode.commands.executeCommand(pick.cmd);
		}
	});
	ctx.register('changeline.openRevisionFile', async (uri?: vscode.Uri) => {
		const p = uri && fromGitUri(uri);
		if (p) {
			await vscode.window.showTextDocument(vscode.Uri.file(path.join(p.repo, ...p.path.split('/'))));
		}
	});
}


/**
 * JetBrains' Apply Patch dialog: the files to apply, the changelist that gets the changes and git apply options.
 * A patch made with git format-patch also fills in the commit message and author.
 */
export async function applyPatchText(repo: Repository, text: string, label: string, changelist?: string): Promise<void> {
	const files = patchFiles(text);
	const cl = services().changelists;
	const staging = config('commit.useStagingArea', false);
	let values: Record<string, unknown> = {};
	let result: Awaited<ReturnType<typeof showDialog>>;
	const overrides = new Map<string, string>();
	/** The file mappings before each Strip Directory / Remove All Leading Directories, for Restore Leading Directory. */
	const stripped: Map<string, string>[] = [];
	const mapped = (v: Record<string, unknown>, f: string) => {
		const override = overrides.get(f);
		if (override) {
			return override;
		}
		const strip = Math.max(0, Number.parseInt(String(v.strip ?? '1'), 10) || 0);
		const rest = f.split('/').slice(Math.max(0, strip - 1)).join('/');
		const dir = String(v.directory ?? '').trim().replace(/\/+$/, '');
		return dir ? `${dir}/${rest}` : rest;
	};
	const patchFile = path.join(os.tmpdir(), `changeline-${Date.now()}.patch`);
	const mappedFile = path.join(os.tmpdir(), `changeline-${Date.now()}-mapped.patch`);
	/** The patch to apply: as it is, or with all paths mapped (Map File) so it applies with -p1 from the repository root. */
	const prepared = async (v: Record<string, unknown>) => {
		if (!overrides.size) {
			return { file: patchFile, strip: Number.parseInt(String(v.strip ?? '1'), 10), directory: String(v.directory ?? '').trim() || undefined };
		}
		await fs.promises.writeFile(mappedFile, rewritePatchPaths(text, (f) => mapped(v, f)), 'utf8');
		return { file: mappedFile, strip: 1, directory: undefined };
	};
	await fs.promises.writeFile(patchFile, text, 'utf8');
	try {
		for (;;) {
			result = await showDialog({
				title: vscode.l10n.t('Apply Patch'),
				description: `${label} → ${repo.name}`,
				fields: [
					{ id: 'files', type: 'checklist', label: plural(files.length, '{0} file', '{0} files'), value: (values.files as string[] | undefined) ?? files, options: files.map((f) => ({ value: f, label: overrides.has(f) ? `${f} → ${overrides.get(f)}` : f })) },
					...(staging ? [] : changelistTargetFields(String(values.changelist ?? changelist ?? cl.active.name)).map((f) => (values[f.id] !== undefined && f.id !== 'changelist' ? { ...f, value: values[f.id] as string | boolean } : f))),
					{ id: 'strip', type: 'text', label: vscode.l10n.t('Strip leading directories (-p):'), value: String(values.strip ?? '1') },
					{ id: 'directory', type: 'text', label: vscode.l10n.t('Base directory in the repository:'), value: String(values.directory ?? ''), placeholder: vscode.l10n.t('empty = repository root') },
					{ id: 'threeWay', type: 'checkbox', label: vscode.l10n.t('Use three-way merge when the patch does not apply cleanly (--3way)'), value: values.threeWay !== false },
					{ id: 'index', type: 'checkbox', label: vscode.l10n.t('Also stage the changes (--index)'), value: values.index === true },
				],
				okLabel: vscode.l10n.t('Apply'),
				extraButtons: [
					{ id: 'map', label: vscode.l10n.t('Map File...') },
					{ id: 'stripDir', label: vscode.l10n.t('Strip Directory...') },
					{ id: 'removeAllDirs', label: vscode.l10n.t('Remove All Leading Directories') },
					...(stripped.length ? [{ id: 'restoreDir', label: vscode.l10n.t('Restore Leading Directory') }] : []),
					{ id: 'baseDir', label: vscode.l10n.t('Set Base Directory...') },
					...(overrides.size ? [{ id: 'resetDirs', label: vscode.l10n.t('Reset Directories') }] : []),
					{ id: 'preview', label: vscode.l10n.t('Show Diff'), key: 'Ctrl+D' },
					{ id: 'shelf', label: vscode.l10n.t('Import to Shelf') },
				],
				width: 760,
			});
			if (result?.button === 'shelf') {
				await services().shelf.importPatch(repo, label.replace(/\.(patch|diff)$/, ''), text);
				void vscode.window.showInformationMessage(vscode.l10n.t('Imported {0} to the shelf.', label));
				return;
			}
			if (result?.button === 'map') {
				values = result.values;
				await mapPatchFile(repo, files, overrides, (f) => mapped(values, f));
				continue;
			}
			if (result?.button === 'stripDir' || result?.button === 'baseDir' || result?.button === 'removeAllDirs') {
				values = result.values;
				const before = new Map(overrides);
				if (result.button === 'removeAllDirs') {
					for (const f of files) {
						const target = mapped(values, f);
						if (target.includes('/')) {
							overrides.set(f, path.posix.basename(target));
						}
					}
				} else {
					await adjustPatchDirectories(repo, files, overrides, (f) => mapped(values, f), result.button === 'stripDir' ? 'strip' : 'base');
				}
				if (result.button !== 'baseDir' && (before.size !== overrides.size || [...overrides].some(([k, v]) => before.get(k) !== v))) {
					stripped.push(before);
				}
				continue;
			}
			if (result?.button === 'restoreDir') {
				values = result.values;
				const previous = stripped.pop();
				if (previous) {
					overrides.clear();
					previous.forEach((v, k) => overrides.set(k, v));
				}
				continue;
			}
			if (result?.button === 'resetDirs') {
				values = result.values;
				overrides.clear();
				stripped.length = 0;
				continue;
			}
			if (result?.button !== 'preview') {
				break;
			}
			values = result.values;
			const p = await prepared(values);
			await previewPatch(repo, p.file, (values.files as string[]).map((f) => mapped(values, f)), p.strip, p.directory);
		}
		const chosen = (result?.values.files as string[] | undefined) ?? [];
		if (!result || !chosen.length) {
			return;
		}
		const v = result.values;
		const targets = chosen.map((f) => mapped(v, f));
		const include = chosen.length === files.length ? [] : targets;
		const p = await prepared(v);
		const common = { include, strip: p.strip, directory: p.directory };
		const check = await repo.applyPatch(p.file, { ...common, check: true, index: v.index === true });
		const outcome = check.ok || !v.threeWay ? await repo.applyPatch(p.file, { ...common, index: v.index === true }) : await repo.applyPatch(p.file, { ...common, threeWay: true });
		if (!(await handleOutcome(repo, outcome, vscode.l10n.t('Applied {0} ({1})', label, plural(chosen.length, '{0} file', '{0} files'))))) {
			return;
		}
		const list = staging ? undefined : resolveChangelistTarget(v);
		if (list) {
			cl.move(targets.map((f) => repo.absolutePath(f)), list.id);
		}
	} finally {
		await fs.promises.rm(patchFile, { force: true });
		await fs.promises.rm(mappedFile, { force: true });
	}
	const info = formatPatchInfo(text);
	if (info) {
		await vscode.commands.executeCommand('changeline.commit', { message: info.message, author: info.author });
	}
}

/**
 * Show Diff of a patch that does not apply cleanly: each file whose patch was made from a blob the repository has is
 * shown in the merge window (local version, version the patch was made from, patched version), with the conflicting
 * lines marked, and the resolved result goes into the local file (JetBrains highlights the conflicts in red).
 */
async function showPatchConflicts(repo: Repository, patchFile: string, targets: string[], strip: number, directory: string | undefined): Promise<boolean> {
	const text = await fs.promises.readFile(patchFile, 'utf8');
	const sections = text.split(/(?=^diff --git )/m).filter((x) => x.startsWith('diff --git '));
	let shown = false;
	for (const target of targets) {
		const section = sections.find((x) => {
			const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(x);
			return !!m && (m[2] === target || m[2].endsWith(`/${target}`) || target.endsWith(m[2]));
		});
		const pre = section && /^index ([0-9a-f]{7,64})\.\.[0-9a-f]+/m.exec(section)?.[1];
		if (!section || !pre || /^0+$/.test(pre)) {
			continue;
		}
		const base = await repo.run(['cat-file', 'blob', pre]).then((x) => x.stdout, () => undefined);
		if (base === undefined) {
			continue;
		}
		const index = path.join(os.tmpdir(), `changeline-conflict-${Date.now()}`);
		const single = path.join(os.tmpdir(), `changeline-conflict-${Date.now()}.patch`);
		try {
			await repo.run(['update-index', '--add', '--cacheinfo', `100644,${(await repo.run(['rev-parse', '--verify', pre])).stdout.trim()},${target}`], { env: { GIT_INDEX_FILE: index } });
			await fs.promises.writeFile(single, section, 'utf8');
			const applied = await repo.applyPatch(single, { cachedIndex: index, strip, directory });
			if (!applied.ok) {
				continue;
			}
			const patched = (await repo.run(['show', `:${target}`], { env: { GIT_INDEX_FILE: index } })).stdout;
			const abs = repo.absolutePath(target);
			const local = fs.existsSync(abs) ? await fs.promises.readFile(abs, 'utf8') : '';
			const { MergePanel } = await import('../webviews/mergePanel');
			shown = true;
			const title = vscode.l10n.t('Apply Patch: {0}', basename(target));
			void MergePanel.show({
				title,
				tabTitle: title,
				path: abs,
				base,
				left: local,
				right: patched,
				leftTitle: vscode.l10n.t('Local'),
				rightTitle: vscode.l10n.t('After the patch'),
				apply: async (result) => fs.promises.writeFile(abs, result, 'utf8'),
			});
		} finally {
			await fs.promises.rm(index, { force: true });
			await fs.promises.rm(single, { force: true });
		}
	}
	return shown;
}

/** JetBrains' Map File of Apply Patch: a file of the patch is applied to another file of the repository. */
async function mapPatchFile(repo: Repository, files: string[], overrides: Map<string, string>, current: (f: string) => string): Promise<void> {
	const pick = files.length === 1 ? { file: files[0] } : await vscode.window.showQuickPick(files.map((f) => ({ label: f, description: overrides.has(f) ? `→ ${overrides.get(f)}` : undefined, file: f })), { title: vscode.l10n.t('Map File'), placeHolder: vscode.l10n.t('File of the patch to map') });
	if (!pick) {
		return;
	}
	const target = await vscode.window.showOpenDialog({ title: vscode.l10n.t('Map {0} to', pick.file), defaultUri: vscode.Uri.file(repo.absolutePath(current(pick.file))), canSelectFiles: true, canSelectFolders: false, openLabel: vscode.l10n.t('Map') });
	if (target?.[0] && repo.contains(target[0].fsPath)) {
		overrides.set(pick.file, repo.relativePath(target[0].fsPath));
	}
}

/**
 * Strip Directory and Set Base Directory of JetBrains' Apply Patch dialog for chosen files or directories of the
 * patch: Strip removes the leading directory of their paths, Set Base Directory maps a directory of the patch (with
 * the files below it) or the folder of a file to a directory of the repository.
 */
async function adjustPatchDirectories(repo: Repository, files: string[], overrides: Map<string, string>, current: (f: string) => string, mode: 'strip' | 'base'): Promise<void> {
	const targets = new Map(files.map((f) => [f, current(f)]));
	const dirs = [...new Set([...targets.values()].flatMap((t) => t.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))].sort();
	const picks = await vscode.window.showQuickPick(
		[...dirs.map((d) => ({ label: `$(folder) ${d}/`, dir: d, file: undefined as string | undefined })), ...files.map((f) => ({ label: `$(file) ${targets.get(f)}`, dir: undefined as string | undefined, file: f }))],
		{ canPickMany: true, title: mode === 'strip' ? vscode.l10n.t('Strip Directory') : vscode.l10n.t('Set Base Directory'), placeHolder: vscode.l10n.t('Files or directories of the patch') },
	);
	if (!picks?.length) {
		return;
	}
	let base = '';
	if (mode === 'base') {
		const folder = await vscode.window.showOpenDialog({ title: vscode.l10n.t('Set Base Directory'), defaultUri: vscode.Uri.file(repo.root), canSelectFiles: false, canSelectFolders: true, openLabel: vscode.l10n.t('Select') });
		if (!folder?.[0] || !repo.contains(folder[0].fsPath)) {
			return;
		}
		base = repo.relativePath(folder[0].fsPath).replace(/^\.$/, '');
	}
	const join = (...parts: string[]) => parts.filter(Boolean).join('/');
	for (const [f, t] of targets) {
		const dir = picks.find((p) => p.dir !== undefined && t.startsWith(`${p.dir}/`))?.dir;
		const file = picks.some((p) => p.file === f);
		if (dir === undefined && !file) {
			continue;
		}
		if (mode === 'strip') {
			const parts = t.split('/');
			if (parts.length > 1) {
				overrides.set(f, parts.slice(1).join('/'));
			}
		} else {
			overrides.set(f, dir !== undefined ? join(base, t.slice(dir.length + 1)) : join(base, path.posix.basename(t)));
		}
	}
}

/** The Show Diff of the Apply Patch dialog: the files as they would look after applying, against the local ones. */
async function previewPatch(repo: Repository, patchFile: string, targets: string[], strip: number, directory: string | undefined): Promise<void> {
	const index = path.join(os.tmpdir(), `changeline-preview-${Date.now()}`);
	try {
		await fs.promises.copyFile(path.join(repo.gitDir, 'index'), index).catch(() => undefined);
		for (const f of targets) {
			const local = await fs.promises.readFile(repo.absolutePath(f)).catch(() => undefined);
			if (local) {
				await repo.writeIndexContent(f, local, { indexFile: index });
			}
		}
		const r = await repo.applyPatch(patchFile, { cachedIndex: index, strip, directory, include: targets });
		if (!r.ok) {
			if (!(await showPatchConflicts(repo, patchFile, targets, strip, directory))) {
				void vscode.window.showWarningMessage(vscode.l10n.t('The patch does not apply cleanly: {0}', r.output.trim().split('\n')[0] ?? ''));
			}
			return;
		}
		const diffTargets = [];
		for (const f of targets) {
			const patched = (await repo.run(['show', `:${f}`], { env: { GIT_INDEX_FILE: index }, acceptExitCodes: [128] })).stdout;
			const local = fs.existsSync(repo.absolutePath(f));
			diffTargets.push({
				repo,
				path: f,
				status: 'M' as const,
				left: local ? ({ kind: 'working', path: f } as const) : ({ kind: 'empty' } as const),
				right: { kind: 'text', text: patched } as const,
				leftTitle: vscode.l10n.t('Local'),
				rightTitle: vscode.l10n.t('After the patch'),
				mode: 'readonly' as const,
			});
		}
		await openDiff({ targets: diffTargets, index: 0 });
	} finally {
		await fs.promises.rm(index, { force: true });
	}
}

/** JetBrains' "Analyze and apply patch from clipboard on the fly": offers to apply a patch found in the clipboard when the window gets focus. */
export function watchClipboardPatches(): vscode.Disposable {
	let offered = '';
	return vscode.window.onDidChangeWindowState(async (e) => {
		if (!e.focused || !config('patch.detectInClipboard', false) || !services().repos.repositories.length) {
			return;
		}
		const text = await vscode.env.clipboard.readText();
		if (!text || text === offered || !isPatch(text)) {
			return;
		}
		offered = text;
		const apply = vscode.l10n.t('Apply Patch...');
		if ((await vscode.window.showInformationMessage(vscode.l10n.t('The clipboard contains a patch.'), apply)) === apply) {
			await vscode.commands.executeCommand('changeline.applyPatchFromClipboard');
		}
	});
}

/** JetBrains' "When files are created": asks whether to add files created in the editor to Git, adds them silently or leaves them unversioned. */
export function watchCreatedFiles(): vscode.Disposable {
	const fromEditor = new Set<string>();
	const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, true);
	let pending: vscode.Uri[] = [];
	let timer: NodeJS.Timeout | undefined;
	watcher.onDidCreate((uri) => {
		if (config<string>('addNewFiles', 'ask') !== 'silently' || !config('addNewFilesFromOutside', false) || /[\\/]\.git[\\/]/.test(uri.fsPath)) {
			return;
		}
		pending.push(uri);
		clearTimeout(timer);
		timer = setTimeout(() => {
			const files = pending.filter((u) => !fromEditor.has(u.fsPath));
			pending = [];
			fromEditor.clear();
			void addCreated(files, 'silently');
		}, 500);
	});
	const created = vscode.workspace.onDidCreateFiles(async (e) => {
		e.files.forEach((u) => fromEditor.add(u.fsPath));
		await addCreated(e.files, config<'ask' | 'silently' | 'never'>('addNewFiles', 'ask'));
	});
	return vscode.Disposable.from(watcher, created);
}

/** JetBrains' "When files are deleted": with the staging area the deletion of a tracked file is staged after asking, silently or not at all. */
export function watchDeletedFiles(): vscode.Disposable {
	return vscode.workspace.onDidDeleteFiles(async (e) => {
		const mode = config<'ask' | 'silently' | 'never'>('removeDeletedFiles', 'ask');
		if (mode === 'never' || !config('commit.useStagingArea', false)) {
			return;
		}
		const byRepo = new Map<Repository, string[]>();
		for (const uri of e.files) {
			const repo = uri.scheme === 'file' ? services().repos.getRepository(uri) : undefined;
			if (repo) {
				byRepo.set(repo, [...(byRepo.get(repo) ?? []), repo.relativePath(uri.fsPath)]);
			}
		}
		for (const [repo, rels] of byRepo) {
			await repo.refresh();
			const files = repo.state.unstaged.filter((c) => c.status === 'D' && rels.some((r) => c.path === r || c.path.startsWith(`${r}/`))).map((c) => c.path);
			if (!files.length) {
				continue;
			}
			if (mode === 'ask') {
				const remove = vscode.l10n.t('Remove');
				const always = vscode.l10n.t('Always Remove');
				const choice = await vscode.window.showInformationMessage(
					files.length === 1 ? vscode.l10n.t('Remove {0} from Git?', files[0]) : vscode.l10n.t('Remove {0} from Git?', plural(files.length, '{0} file', '{0} files')),
					remove,
					always,
					vscode.l10n.t('Don\'t Ask Again'),
				);
				if (choice === vscode.l10n.t('Don\'t Ask Again')) {
					await vscode.workspace.getConfiguration('changeline').update('removeDeletedFiles', 'never', vscode.ConfigurationTarget.Global);
				}
				if (choice === always) {
					await vscode.workspace.getConfiguration('changeline').update('removeDeletedFiles', 'silently', vscode.ConfigurationTarget.Global);
				}
				if (choice !== remove && choice !== always) {
					continue;
				}
			}
			await repo.rm(files);
			await repo.refresh();
		}
	});
}

async function addCreated(uris: readonly vscode.Uri[], mode: 'ask' | 'silently' | 'never'): Promise<void> {
	{
		if (mode === 'never') {
			return;
		}
		const byRepo = new Map<Repository, string[]>();
		for (const uri of uris) {
			const repo = uri.scheme === 'file' ? services().repos.getRepository(uri) : undefined;
			if (repo && fs.statSync(uri.fsPath, { throwIfNoEntry: false })?.isFile()) {
				byRepo.set(repo, [...(byRepo.get(repo) ?? []), repo.relativePath(uri.fsPath)]);
			}
		}
		for (const [repo, rels] of byRepo) {
			const ignored = new Set(await repo.ignoredPaths(rels).catch(() => rels));
			await repo.refresh();
			const files = rels.filter((r) => !ignored.has(r) && repo.state.untracked.some((u) => u.path === r));
			if (!files.length) {
				continue;
			}
			if (mode === 'ask') {
				const add = vscode.l10n.t('Add');
				const always = vscode.l10n.t('Always Add');
				const choice = await vscode.window.showInformationMessage(
					files.length === 1 ? vscode.l10n.t('Add {0} to Git?', files[0]) : vscode.l10n.t('Add {0} to Git?', plural(files.length, '{0} file', '{0} files')),
					add,
					always,
					vscode.l10n.t('Don\'t Ask Again'),
				);
				if (choice === vscode.l10n.t('Don\'t Ask Again')) {
					await vscode.workspace.getConfiguration('changeline').update('addNewFiles', 'never', vscode.ConfigurationTarget.Global);
				}
				if (choice === always) {
					await vscode.workspace.getConfiguration('changeline').update('addNewFiles', 'silently', vscode.ConfigurationTarget.Global);
				}
				if (choice !== add && choice !== always) {
					continue;
				}
			}
			await repo.add(files);
		}
	}
}

/**
 * JetBrains' Compare Files and Compare File with Editor: files of one repository compare in place (» takes changes
 * into the right file), others as text; without any repository VS Code's diff editor is used.
 */
async function compareTwo(left: vscode.Uri, right: vscode.Uri, rightDoc?: vscode.TextDocument): Promise<void> {
	const s = services();
	const lr = s.repos.getRepository(left);
	const rr = right.scheme === 'file' ? s.repos.getRepository(right) : undefined;
	const repo = lr ?? rr ?? s.repos.repositories[0];
	if (!repo) {
		await vscode.commands.executeCommand('vscode.diff', left, right, `${basename(left.fsPath)} ↔ ${basename(right.fsPath)}`);
		return;
	}
	const side = (uri: vscode.Uri, doc?: vscode.TextDocument): DiffSide =>
		uri.scheme === 'file' && !doc?.isUntitled
			? repo.contains(uri.fsPath)
				? { kind: 'working', path: repo.relativePath(uri.fsPath) }
				: { kind: 'file', path: uri.fsPath }
			: { kind: 'text', text: doc ? doc.getText() : fs.readFileSync(uri.fsPath, 'utf8') };
	const r = side(right, rightDoc);
	await openDiff({
		targets: [
			{
				repo,
				path: r.kind === 'working' ? r.path : basename(right.fsPath),
				status: 'M',
				left: side(left),
				right: r,
				leftTitle: vscode.workspace.asRelativePath(left),
				rightTitle: rightDoc?.isUntitled ? rightDoc.fileName : vscode.workspace.asRelativePath(right),
				mode: r.kind === 'working' || r.kind === 'file' ? 'compare' : 'readonly',
			},
		],
		index: 0,
	});
}

/** The untitled documents of the blank diff windows opened so far. */
const blankDiffs: { left: vscode.Uri; right: vscode.Uri }[] = [];

/** The blank diff in the active tab, if any. */
function activeBlankDiff(): { left: vscode.Uri; right: vscode.Uri } | undefined {
	const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	return input instanceof vscode.TabInputTextDiff ? blankDiffs.find((b) => b.left.toString() === input.original.toString() && b.right.toString() === input.modified.toString()) : undefined;
}

/** `changeline.blankDiffActive` shows Switch to Three-Side Viewer in the title bar of a blank diff. */
function updateBlankDiffContext(): Thenable<unknown> {
	return vscode.commands.executeCommand('setContext', 'changeline.blankDiffActive', !!activeBlankDiff());
}

/** The file to compare the active editor with (Compare With... and Compare File with Editor without a file). */
async function pickFileFor(editor: vscode.TextEditor): Promise<vscode.Uri | undefined> {
	const doc = editor.document;
	const picked = await vscode.window.showOpenDialog({
		title: vscode.l10n.t('Compare {0} With', basename(doc.fileName)),
		defaultUri: doc.uri.scheme === 'file' ? vscode.Uri.file(path.dirname(doc.uri.fsPath)) : vscode.workspace.workspaceFolders?.[0]?.uri,
		canSelectMany: false,
	});
	return picked?.[0];
}
