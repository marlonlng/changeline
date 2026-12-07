import * as vscode from 'vscode';
import { partialChangelists } from './changelists';
import { services } from './services';
import { config, pathKey, samePath } from './util';

const IGNORED_KEY = 'changeline.changelistConflicts.ignored';

/**
 * JetBrains' changelist conflicts. They exist only while partial changelists are off
 * (`changeline.changelists.allowPartial`): editing a file whose changes belong to a non-active changelist marks a
 * conflict, highlighted in the Explorer and editor tabs (`changelists.highlightConflicts`), and the notification
 * "File from non-active changelist is modified" offers Move Changes, Switch Changelist and Ignore. With
 * `changelists.conflictTracking` ("Show dialog on attempt to edit file from inactive changelist") a modal dialog asks
 * instead and also offers Shelve Changes. Ignored files are remembered until Clear Ignored Changelist Conflicts.
 */
export class ChangelistConflicts implements vscode.Disposable {
	private readonly conflicts = new Map<string, string>();
	private readonly notified = new Set<string>();
	private readonly emitter = new vscode.EventEmitter<string | undefined>();
	readonly onDidChange = this.emitter.event;
	private readonly subscriptions: vscode.Disposable[];

	constructor() {
		this.subscriptions = [
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.contentChanges.length && e.document.uri.scheme === 'file') {
					const repo = services().repos.getRepository(e.document.uri);
					void this.edited(repo ? repo.absolutePath(repo.relativePath(e.document.uri.fsPath)) : e.document.uri.fsPath);
				}
			}),
			services().changelists.onDidChange(() => {
				for (const [key, abs] of [...this.conflicts]) {
					if (!this.inConflict(abs)) {
						this.conflicts.delete(key);
						this.notified.delete(key);
						this.emitter.fire(abs);
					}
				}
			}),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('changeline.changelists') || e.affectsConfiguration('changeline.commit.useStagingArea')) {
					if (!this.detects()) {
						this.conflicts.clear();
						this.notified.clear();
					}
					this.emitter.fire(undefined);
				}
			}),
			vscode.commands.registerCommand('changeline.changelists.clearIgnoredConflicts', () => this.clearIgnored()),
		];
	}

	/** Files with an unresolved conflict, for "Highlight files with changelist conflicts". */
	isConflict(absPath: string): boolean {
		return this.conflicts.has(pathKey(absPath)) && config('changelists.highlightConflicts', true);
	}

	/** Files whose conflicts were ignored (the list of the JetBrains settings page). */
	ignoredFiles(): string[] {
		return services().context.workspaceState.get<string[]>(IGNORED_KEY, []);
	}

	async clearIgnored(): Promise<void> {
		await services().context.workspaceState.update(IGNORED_KEY, []);
		this.notified.clear();
	}

	private detects(): boolean {
		return !partialChangelists() && !config('commit.useStagingArea', false) && (config('changelists.conflictTracking', false) || config('changelists.highlightConflicts', true));
	}

	private inConflict(abs: string): boolean {
		const cl = services().changelists;
		const repo = services().repos.getRepository(vscode.Uri.file(abs));
		const rel = repo?.relativePath(abs);
		return !!repo && !!rel && repo.state.changes.some((c) => c.path === rel) && cl.listOf(abs).id !== cl.active.id;
	}

	private async edited(abs: string): Promise<void> {
		const key = pathKey(abs);
		if (!this.detects() || this.conflicts.has(key) || this.ignoredFiles().includes(key) || !this.inConflict(abs)) {
			return;
		}
		this.conflicts.set(key, abs);
		this.emitter.fire(abs);
		if (this.notified.has(key)) {
			return;
		}
		this.notified.add(key);
		const cl = services().changelists;
		const list = cl.listOf(abs);
		const dialog = config('changelists.conflictTracking', false);
		const move = vscode.l10n.t('Move Changes');
		const switchTo = vscode.l10n.t('Switch Changelist');
		const shelve = vscode.l10n.t('Shelve Changes');
		const ignore = vscode.l10n.t('Ignore');
		const name = vscode.workspace.asRelativePath(abs);
		const choice = dialog
			? await vscode.window.showWarningMessage(vscode.l10n.t('{0} belongs to the changelist \'{1}\', which is not active.', name, list.name), { modal: true }, shelve, move, switchTo, ignore)
			: await vscode.window.showWarningMessage(vscode.l10n.t('File from non-active changelist is modified: {0} (\'{1}\')', name, list.name), move, switchTo, ignore);
		if (choice === move) {
			cl.move([abs], cl.active.id);
		} else if (choice === switchTo) {
			cl.setActive(list.id);
		} else if (choice === shelve) {
			const repo = services().repos.getRepository(vscode.Uri.file(abs))!;
			await vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, abs))?.save();
			await repo.refresh();
			const change = repo.state.changes.find((c) => c.path === repo.relativePath(abs));
			if (change) {
				await services().shelf.shelve(list.name, [{ repo, change }]);
			}
		} else if (choice === ignore) {
			this.conflicts.delete(key);
			await services().context.workspaceState.update(IGNORED_KEY, [...new Set([...this.ignoredFiles(), key])]);
			this.emitter.fire(abs);
		}
	}

	dispose(): void {
		this.subscriptions.forEach((d) => d.dispose());
		this.emitter.dispose();
	}
}
