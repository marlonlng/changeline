import * as vscode from 'vscode';
import { services } from './services';
import { config, pathKey } from './util';

/**
 * JetBrains' changelist conflict tracking (opt-in, as partial changelists are always on): editing a file whose
 * changes all belong to a changelist that is not active asks to move the changes, switch the changelist, shelve
 * them or ignore the conflict. Ignored conflicts are highlighted in the Explorer and editor tabs.
 */
export class ChangelistConflicts implements vscode.Disposable {
	private readonly asked = new Set<string>();
	private readonly ignored = new Map<string, string>();
	private readonly emitter = new vscode.EventEmitter<string>();
	readonly onDidChange = this.emitter.event;
	private readonly subscriptions: vscode.Disposable[];

	constructor() {
		this.subscriptions = [
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.contentChanges.length && e.document.uri.scheme === 'file') {
					void this.edited(e.document.uri.fsPath);
				}
			}),
			services().changelists.onDidChange(() => {
				for (const [key, abs] of [...this.ignored]) {
					if (!this.inConflict(abs)) {
						this.ignored.delete(key);
						this.asked.delete(key);
						this.emitter.fire(abs);
					}
				}
			}),
		];
	}

	/** Files whose conflict was ignored, for "Highlight files with changelist conflicts". */
	isIgnoredConflict(absPath: string): boolean {
		return this.ignored.has(pathKey(absPath)) && config('changelists.highlightConflicts', true);
	}

	private inConflict(abs: string): boolean {
		const cl = services().changelists;
		const repo = services().repos.getRepository(vscode.Uri.file(abs));
		const rel = repo?.relativePath(abs);
		return !!repo && !!rel && repo.state.changes.some((c) => c.path === rel) && cl.listOf(abs).id !== cl.active.id && !cl.hasPartialLists(abs);
	}

	private async edited(abs: string): Promise<void> {
		const key = pathKey(abs);
		if (!config('changelists.conflictTracking', false) || config('commit.useStagingArea', false) || this.asked.has(key) || !this.inConflict(abs)) {
			return;
		}
		this.asked.add(key);
		const cl = services().changelists;
		const list = cl.listOf(abs);
		const move = vscode.l10n.t('Move Changes');
		const switchTo = vscode.l10n.t('Switch Changelist');
		const shelve = vscode.l10n.t('Shelve Changes');
		const ignore = vscode.l10n.t('Ignore');
		const choice = await vscode.window.showWarningMessage(vscode.l10n.t('{0} belongs to the changelist \'{1}\', which is not active.', vscode.workspace.asRelativePath(abs), list.name), move, switchTo, shelve, ignore);
		if (choice === move) {
			cl.move([abs], cl.active.id);
		} else if (choice === switchTo) {
			cl.setActive(list.id);
		} else if (choice === shelve) {
			const repo = services().repos.getRepository(vscode.Uri.file(abs))!;
			const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === abs);
			await doc?.save();
			await repo.refresh();
			const change = repo.state.changes.find((c) => c.path === repo.relativePath(abs));
			if (change) {
				await services().shelf.shelve(list.name, [{ repo, change }]);
			}
		} else {
			this.ignored.set(key, abs);
			this.emitter.fire(abs);
		}
	}

	dispose(): void {
		this.subscriptions.forEach((d) => d.dispose());
		this.emitter.dispose();
	}
}
