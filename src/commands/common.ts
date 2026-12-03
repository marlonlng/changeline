import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { GitError } from '../git/gitCli';
import type { OperationOutcome, Repository } from '../git/repository';
import { services } from '../services';
import { encodeText, PATCH_ENCODINGS, PatchEncoding } from '../shared/encoding';
import { rebasePatch, reversePatch } from '../shared/patch';
import { config, plural, safe, showError } from '../util';
import { LogController } from '../views/logController';
import { DialogOverlay, dialogOrigin, withDialogOrigin } from '../webviews/dialogOverlay';
import { showDialog } from '../webviews/dialogPanel';

export interface CommandContext {
	register(id: string, fn: (...args: any[]) => unknown, errorPrefix?: string): void;
}

export type DialogOverlayResolver = (command: string, args: unknown[]) => DialogOverlay | undefined;

export function makeRegistrar(context: vscode.ExtensionContext, overlayFor: DialogOverlayResolver = () => undefined): CommandContext {
	return {
		register(id, fn, errorPrefix) {
			const run = safe(fn, errorPrefix);
			context.subscriptions.push(vscode.commands.registerCommand(id, (...args: unknown[]) => (dialogOrigin() ? run(...args) : withDialogOrigin(overlayFor(id, args), () => run(...args)))));
		},
	};
}

const COMMIT_VIEW_COMMAND = /^changeline\.(changes|shelf|stash)\.|^changeline\.(applyPatch|stashChanges|unstashChanges)$/;

/** The webview whose overlay shows a command's dialogs: the log of a webview context menu, or the Commit tool window for its own commands. */
export function commandDialogOverlay(command: string, args: unknown[], commitView: DialogOverlay): DialogOverlay | undefined {
	const logId = (args[0] as { logId?: unknown } | undefined)?.logId;
	if (typeof logId === 'string') {
		return LogController.get(logId)?.dialogs;
	}
	return COMMIT_VIEW_COMMAND.test(command) ? commitView : undefined;
}

/**
 * Finds the repository a command applies to from whatever the caller
 * passed: a Repository, a file URI, a tree node, a webview context, or
 * nothing (then the active editor's repository or a picker).
 */
export async function resolveRepo(arg?: unknown): Promise<Repository | undefined> {
	const s = services();
	if (arg && typeof arg === 'object') {
		const a = arg as Record<string, any>;
		if (typeof a.refresh === 'function' && typeof a.root === 'string' && a.git) {
			return a as unknown as Repository;
		}
		if (arg instanceof vscode.Uri) {
			return s.repos.getRepository(arg) ?? s.repos.pick();
		}
		if (a.repo && typeof a.repo === 'object' && typeof a.repo.root === 'string') {
			return a.repo as Repository;
		}
		if (typeof a.repo === 'string') {
			return s.repos.getByRoot(a.repo);
		}
		if (typeof a.root === 'string') {
			return s.repos.getByRoot(a.root);
		}
		if (typeof a.logId === 'string') {
			return LogController.get(a.logId)?.repo;
		}
		if (a.resourceUri instanceof vscode.Uri) {
			return s.repos.getRepository(a.resourceUri);
		}
	}
	return s.repos.pick();
}

export function uriOf(arg: unknown): vscode.Uri | undefined {
	if (arg instanceof vscode.Uri) {
		return arg.scheme === 'changeline' ? vscode.Uri.file(arg.path) : arg;
	}
	if (arg && typeof arg === 'object') {
		const a = arg as Record<string, any>;
		if (a.resourceUri instanceof vscode.Uri) {
			return a.resourceUri;
		}
		if (typeof a.abs === 'string') {
			return vscode.Uri.file(a.abs);
		}
	}
	return vscode.window.activeTextEditor?.document.uri;
}

export function hasLocalChanges(repo: Repository): boolean {
	return repo.state.changes.length > 0 || repo.state.staged.length > 0;
}

const OVERWRITE_RE = /Your local changes to the following files would be overwritten|would be overwritten by (checkout|merge)|Please commit your changes or stash them|cannot (rebase|pull with rebase): You have unstaged changes|Your index contains uncommitted changes/;

export function isLocalChangesError(e: unknown): boolean {
	return e instanceof GitError && OVERWRITE_RE.test(e.stderr + e.stdout);
}

/**
 * Runs an operation that may be blocked by local changes. When git refuses,
 * offers JetBrains' "Smart" variant: stash, run, unstash.
 */
export async function withSmartStash<T>(repo: Repository, label: string, run: () => Promise<T>, forceRun?: () => Promise<T>): Promise<T | undefined> {
	try {
		return await run();
	} catch (e) {
		if (!isLocalChangesError(e)) {
			throw e;
		}
		const files = /overwritten by \w+:\n([\s\S]*?)\n(?:Please|Aborting)/.exec((e as GitError).stderr)?.[1]?.split('\n').map((l) => l.trim()).filter(Boolean) ?? [];
		const smart = vscode.l10n.t('Smart {0}', label);
		const force = vscode.l10n.t('Force {0}', label);
		const buttons = forceRun ? [smart, force] : [smart];
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('Your local changes would be overwritten by {0}.', label) +
				(files.length ? `\n\n${files.slice(0, 15).join('\n')}${files.length > 15 ? '\n…' : ''}` : '') +
				'\n\n' +
				(config<'stash' | 'shelve'>('saveChanges', 'shelve') === 'shelve' ? vscode.l10n.t('{0} shelves them, runs the operation and restores them afterwards.', smart) : vscode.l10n.t('{0} stashes them, runs the operation and restores them afterwards.', smart)),
			{ modal: true },
			...buttons,
		);
		if (choice === force && forceRun) {
			return forceRun();
		}
		if (choice !== smart) {
			return undefined;
		}
		const saved = await saveLocalChanges(repo, label);
		let result: T;
		try {
			result = await run();
		} catch (err) {
			await saved?.restore();
			throw err;
		}
		await saved?.restore();
		return result;
	}
}

export interface SavedChanges {
	readonly kind: 'stash' | 'shelf';
	/** Brings the changes back; while conflicts are being resolved it only tells where they are kept. */
	restore(): Promise<void>;
}

/** Puts local changes aside before an operation that needs a clean working tree, by JetBrains' "Save changes" policy (stash or shelve). */
export async function saveLocalChanges(repo: Repository, label: string, opts: { includeUntracked?: boolean } = {}): Promise<SavedChanges | undefined> {
	if (config<'stash' | 'shelve'>('saveChanges', 'shelve') === 'shelve') {
		const changes = repo.state.changes.map((change) => ({ repo, change }));
		if (!changes.length) {
			return undefined;
		}
		const list = await services().shelf.shelve(vscode.l10n.t('Uncommitted changes before {0}', label.toLowerCase()), changes);
		await repo.refresh();
		return {
			kind: 'shelf',
			restore: async () => {
				if (repo.state.operation !== 'none' && repo.state.conflicts.length) {
					void vscode.window.showInformationMessage(vscode.l10n.t('Your local changes were shelved as "{0}". Unshelve them after resolving the conflicts.', list.name));
					return;
				}
				const { unshelveList } = await import('./stashShelf');
				await unshelveList(list);
			},
		};
	}
	const stashed = await repo.stash({ message: vscode.l10n.t('Changeline: uncommitted changes before {0}', label.toLowerCase()), includeUntracked: opts.includeUntracked });
	return stashed ? { kind: 'stash', restore: () => restoreStash(repo) } : undefined;
}

export async function restoreStash(repo: Repository): Promise<void> {
	if (repo.state.operation !== 'none' && repo.state.conflicts.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('Your local changes were stashed. Unstash them after resolving the conflicts.'), vscode.l10n.t('Unstash...')).then((c) => {
			if (c) {
				void vscode.commands.executeCommand('changeline.unstashChanges', repo);
			}
		});
		return;
	}
	const pop = await repo.stashApply('stash@{0}', { pop: true });
	if (!pop.ok) {
		if (pop.conflicts) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Restoring your local changes produced conflicts. The stash was kept.'), vscode.l10n.t('Resolve...')).then((c) => {
				if (c) {
					void vscode.commands.executeCommand('changeline.resolveConflicts');
				}
			});
		} else {
			void vscode.window.showWarningMessage(vscode.l10n.t('Your local changes could not be restored automatically and are kept in the stash.'));
		}
	}
}

/** Reports the result of merge-like operations, opening the conflicts dialog when needed. */
export async function handleOutcome(repo: Repository, outcome: OperationOutcome | undefined, success: string): Promise<boolean> {
	if (!outcome) {
		return false;
	}
	await repo.refresh();
	if (outcome.ok) {
		if (/Already up to date|Current branch .* is up to date/i.test(outcome.output)) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Already up to date.'));
		} else {
			void vscode.window.showInformationMessage(success);
		}
		return true;
	}
	if (outcome.conflicts || repo.state.conflicts.length) {
		void vscode.commands.executeCommand('changeline.resolveConflicts');
		return false;
	}
	if (outcome.error) {
		await showError(outcome.error);
	}
	return false;
}

/** Opens a worktree like JetBrains opens a project: in a new window, or in this one with `window.openFoldersInNewWindow` set to "off". */
export async function openWorktree(dir: string): Promise<void> {
	const mode = vscode.workspace.getConfiguration('window').get<string>('openFoldersInNewWindow', 'default');
	await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: mode !== 'off', forceReuseWindow: mode === 'off' });
}

export async function withProgress<T>(title: string, fn: (report: (msg: string) => void, token: vscode.CancellationToken) => Promise<T>, cancellable = false): Promise<T> {
	return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable }, (progress, token) =>
		fn((msg) => progress.report({ message: msg }), token),
	);
}

/** Progress parser for git's --progress output. */
export function gitProgress(report: (msg: string) => void): (chunk: string) => void {
	return (chunk) => {
		const lines = chunk.split(/[\r\n]+/).filter(Boolean);
		const last = lines[lines.length - 1];
		if (last) {
			const m = /([A-Za-z ]+):\s+(\d+)%/.exec(last);
			report(m ? `${m[1].trim()} ${m[2]}%` : last.slice(0, 80));
		}
	};
}

export async function confirm(message: string, action: string, detail?: string): Promise<boolean> {
	const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, action);
	return choice === action;
}

/** JetBrains' Create Patch dialog: save to a file or copy to the clipboard, reverse patch and base path (paths relative to `root` by default). */
export async function savePatch(content: string, defaultName: string, root?: string): Promise<void> {
	const result = await showDialog({
		title: vscode.l10n.t('Create Patch'),
		fields: [
			{ id: 'target', type: 'radio', label: '', value: 'file', options: [{ value: 'file', label: vscode.l10n.t('Save to File...') }, { value: 'clip', label: vscode.l10n.t('Copy to Clipboard') }] },
			...(root ? [{ id: 'base', type: 'text' as const, label: vscode.l10n.t('Base path:'), value: root }] : []),
			{ id: 'reverse', type: 'checkbox', label: vscode.l10n.t('Reverse patch'), value: false },
			{ id: 'encoding', type: 'combo', label: vscode.l10n.t('Encoding:'), value: 'UTF-8', options: PATCH_ENCODINGS.map((e) => ({ value: e, label: e })), visibleWhen: 'target=file' },
		],
		okLabel: vscode.l10n.t('Create'),
		width: 560,
	});
	if (!result) {
		return;
	}
	if (result.values.reverse === true) {
		content = reversePatch(content);
	}
	const base = String(result.values.base ?? '').trim();
	if (root && base && path.resolve(base) !== path.resolve(root)) {
		const rel = path.relative(base, root).split(path.sep).join('/');
		content = rel.startsWith('..') ? rebasePatch(content, '', `${path.relative(root, base).split(path.sep).join('/')}/`) : rebasePatch(content, `${rel}/`, '');
	}
	if (result.values.target === 'clip') {
		await vscode.env.clipboard.writeText(content);
		void vscode.window.showInformationMessage(vscode.l10n.t('Patch copied to the clipboard.'));
		return;
	}
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
	const uri = await vscode.window.showSaveDialog({ defaultUri: folder ? vscode.Uri.joinPath(folder, defaultName) : undefined, filters: { Patch: ['patch', 'diff'] } });
	if (uri) {
		const encoding = (PATCH_ENCODINGS as readonly string[]).includes(String(result.values.encoding)) ? (result.values.encoding as PatchEncoding) : 'UTF-8';
		await fs.promises.writeFile(uri.fsPath, encodeText(content, encoding));
		const after = config<'ask' | 'reveal' | 'nothing'>('patch.afterCreate', 'ask');
		if (after === 'reveal') {
			await vscode.commands.executeCommand('revealFileInOS', uri);
		} else if (after === 'ask') {
			const reveal = vscode.l10n.t('Reveal in File Manager');
			if ((await vscode.window.showInformationMessage(vscode.l10n.t('Patch saved to {0}', uri.fsPath), reveal)) === reveal) {
				await vscode.commands.executeCommand('revealFileInOS', uri);
			}
		}
	}
}

/**
 * The notification after a log action rewrote the history (edit message, squash, drop), with JetBrains' Undo: it
 * resets the branch to where it was, as long as nothing changed since.
 */
export async function notifyWithUndo(repo: Repository, message: string, before: string | undefined): Promise<void> {
	const after = await repo.revParse('HEAD');
	const undo = vscode.l10n.t('Undo');
	const choice = await vscode.window.showInformationMessage(message, ...(before && after && before !== after ? [undo] : []));
	if (choice !== undo || !before) {
		return;
	}
	if ((await repo.revParse('HEAD')) !== after || repo.state.operation !== 'none') {
		void vscode.window.showWarningMessage(vscode.l10n.t('The branch changed since, so this cannot be undone.'));
		return;
	}
	await repo.runOp(['reset', '--keep', before]);
	await repo.refresh();
}

export function describeFiles(n: number): string {
	return plural(n, '{0} file', '{0} files');
}
