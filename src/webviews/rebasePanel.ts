import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { InteractiveRebaseOptions, RebaseTodoEntry, Repository } from '../git/repository';
import { services } from '../services';
import type { CommitInfo } from '../shared/types';
import { config, samePath, showError } from '../util';
import { notifyWithUndo, saveLocalChanges } from '../commands/common';
import { commitFileTarget, openDiff } from '../diff';
import { RpcHandlers, WebviewPanelBase } from './host';

export interface RebaseRequest {
	repo: Repository;
	/** The notification when the rebase is done (offers Undo). */
	doneMessage?: string;
	base?: string;
	/** Rebase the commits after `base` onto another commit (Rebase dialog with --interactive). */
	onto?: string;
	commits: (CommitInfo & { body: string })[];
	preset?: Record<string, { action: RebaseTodoEntry['action']; message?: string }>;
	silent?: boolean;
	/** --update-refs, --rebase-merges and --keep-empty of the Rebase dialog. */
	options?: InteractiveRebaseOptions;
}

export async function runInteractiveRebase(repo: Repository, base: string | undefined, entries: RebaseTodoEntry[], onto?: string, doneMessage?: string, options?: InteractiveRebaseOptions): Promise<boolean> {
	const before = repo.state.head;
	const shelve = config<'stash' | 'shelve'>('saveChanges', 'shelve') === 'shelve';
	if (repo.state.changes.length || repo.state.staged.length) {
		const go = shelve ? vscode.l10n.t('Shelve and Rebase') : vscode.l10n.t('Stash and Rebase');
		const choice = await vscode.window.showWarningMessage(shelve ? vscode.l10n.t('You have local changes. They will be shelved before rebasing and restored afterwards.') : vscode.l10n.t('You have local changes. They will be stashed before rebasing and restored afterwards.'), { modal: true }, go);
		if (choice !== go) {
			return false;
		}
	}
	const saved = repo.state.changes.length || repo.state.staged.length ? await saveLocalChanges(repo, vscode.l10n.t('Rebase'), { includeUntracked: false }) : undefined;
	try {
		const outcome = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Rebasing...') }, () =>
			repo.rebaseInteractive(base, entries, services().scriptsDir, onto, options),
		);
		await repo.refresh();
		if (outcome.conflicts) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Rebase stopped because of conflicts. Resolve them and continue the rebase.'), vscode.l10n.t('Resolve...')).then((c) => {
				if (c) {
					void vscode.commands.executeCommand('changeline.resolveConflicts');
				}
			});
			void vscode.commands.executeCommand('changeline.resolveConflicts');
			return false;
		}
		if (repo.state.operation === 'rebase') {
			const go = vscode.l10n.t('Continue Rebase');
			const abort = vscode.l10n.t('Abort Rebase');
			const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Rebase stopped for editing. Make your changes, amend the commit, then continue.'), go, abort);
			if (choice === go) {
				await vscode.commands.executeCommand('changeline.continueOperation', repo);
			} else if (choice === abort) {
				await vscode.commands.executeCommand('changeline.abortOperation', repo);
			}
			return true;
		}
		void notifyWithUndo(repo, doneMessage ?? vscode.l10n.t('Rebase completed successfully.'), before);
		return true;
	} catch (e) {
		await showError(e, vscode.l10n.t('Rebase failed'));
		return false;
	} finally {
		if (saved && repo.state.operation === 'none') {
			await saved.restore();
		} else if (saved) {
			void vscode.window.showInformationMessage(saved.kind === 'shelf' ? vscode.l10n.t('Your local changes were shelved before the rebase. Unshelve them when the rebase is done.') : vscode.l10n.t('Your local changes were stashed before the rebase ("Changeline: uncommitted changes before rebase"). Unstash them when the rebase is done.'));
		}
	}
}

/**
 * Interactive rebase of commits with merges and --rebase-merges: the interactive rebase dialog cannot show label,
 * reset and merge, so git's todo list opens as text (JetBrains' unstructured editor) and Start Rebasing runs it.
 */
export async function editRebaseTodo(repo: Repository, base: string | undefined, onto: string | undefined, options: InteractiveRebaseOptions): Promise<boolean> {
	const todo = await repo.rebaseTodo(base, onto, options);
	if (todo === undefined) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Git did not create a todo list for the rebase.'));
		return false;
	}
	const file = path.join(repo.gitDir, 'changeline-rebase', 'git-rebase-todo');
	await fs.promises.writeFile(file, todo, 'utf8');
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
	await Promise.resolve(vscode.languages.setTextDocumentLanguage(doc, 'git-rebase')).catch(() => undefined);
	await vscode.window.showTextDocument(doc, { preview: false });
	const start = vscode.l10n.t('Start Rebasing');
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('The commits contain merges. Edit the todo list of git (pick, edit, fixup, drop, label, reset, merge), then start rebasing.'), start);
	const edited = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, file));
	const text = edited?.getText() ?? todo;
	if (edited?.isDirty) {
		await edited.save();
	}
	const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputText && samePath(t.input.uri.fsPath, file));
	await vscode.window.tabGroups.close(tabs).then(undefined, () => undefined);
	if (choice !== start) {
		return false;
	}
	return runInteractiveRebase(repo, base, [], onto, undefined, { ...options, todo: text });
}

export class RebasePanel extends WebviewPanelBase {
	static async show(req: RebaseRequest): Promise<void> {
		if (req.silent && req.preset) {
			const entries = [...req.commits].reverse().map((c) => ({
				hash: c.hash,
				subject: c.subject,
				action: req.preset![c.hash]?.action ?? 'pick',
				message: req.preset![c.hash]?.message,
			}));
			await runInteractiveRebase(req.repo, req.base, entries, req.onto, req.doneMessage, req.options);
			return;
		}
		new RebasePanel(req);
	}

	private constructor(private readonly req: RebaseRequest) {
		super(services().context.extensionUri, 'changeline.rebase', vscode.l10n.t('Rebasing {0}', req.repo.state.branch ?? 'HEAD'), 'rebase', null, vscode.ViewColumn.Active);
	}

	protected handlers(): RpcHandlers {
		return {
			ready: () => ({
				branch: this.req.repo.state.branch ?? 'HEAD',
				base: this.req.base,
				onto: this.req.onto,
				commits: this.req.commits,
				preset: this.req.preset ?? {},
			}),
			files: async (p: { hash: string }) => {
				const c = this.req.commits.find((x) => x.hash === p.hash);
				return c ? this.req.repo.getCommitFiles(c.hash, c.parents) : [];
			},
			openFile: async (p: { hash: string; path: string }) => {
				const c = this.req.commits.find((x) => x.hash === p.hash);
				if (!c) {
					return;
				}
				const files = await this.req.repo.getCommitFiles(c.hash, c.parents);
				const index = Math.max(0, files.findIndex((f) => f.path === p.path));
				await openDiff({ targets: files.map((f) => commitFileTarget(this.req.repo, c, f)), index });
			},
			start: async (p: { entries: RebaseTodoEntry[] }) => {
				this.dispose();
				await runInteractiveRebase(this.req.repo, this.req.base, p.entries, this.req.onto, undefined, this.req.options);
			},
			cancel: () => this.dispose(),
		};
	}
}
