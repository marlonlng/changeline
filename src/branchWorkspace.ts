import * as vscode from 'vscode';
import type { Repository } from './git/repository';
import { services } from './services';
import { config, samePath } from './util';

interface SavedTab {
	uri: string;
	column: number;
	active: boolean;
}

interface SavedBreakpoint {
	uri: string;
	line: number;
	character: number;
	enabled: boolean;
	condition?: string;
	hitCondition?: string;
	logMessage?: string;
}

/**
 * JetBrains' "Restore workspace on branch switching": the editors and breakpoints of a branch are remembered when
 * another branch is checked out and come back with the branch.
 */
export class BranchWorkspace implements vscode.Disposable {
	private readonly branches = new Map<string, string | undefined>();
	private readonly disposables: vscode.Disposable[] = [];
	private queue: Promise<void> = Promise.resolve();

	constructor(private readonly memento: vscode.Memento) {
		const s = services();
		for (const repo of s.repos.repositories) {
			this.branches.set(repo.root, repo.state.branch);
		}
		this.disposables.push(
			s.repos.onDidChangeState((repo) => {
				this.queue = this.queue.then(() => this.stateChanged(repo)).catch(() => undefined);
			}),
		);
	}

	private key(repo: Repository, branch: string): string {
		return `changeline.branchWorkspace:${repo.root}:${branch}`;
	}

	private async stateChanged(repo: Repository): Promise<void> {
		const known = this.branches.has(repo.root);
		const before = this.branches.get(repo.root);
		const after = repo.state.branch;
		this.branches.set(repo.root, after);
		if (!known || before === after || !before || !after || !config('branches.restoreWorkspace', true)) {
			return;
		}
		await this.switch(repo, before, after);
	}

	/** Saves the breakpoints in files of the repository for `from` and puts back those saved for `to`, if any. */
	private async switchBreakpoints(repo: Repository, from: string, to: string): Promise<void> {
		const inRepo = (uri: vscode.Uri) => uri.scheme === 'file' && repo.contains(uri.fsPath);
		await this.memento.update(`${this.key(repo, from)}:breakpoints`, captureBreakpoints(inRepo));
		restoreBreakpoints(this.memento.get<SavedBreakpoint[]>(`${this.key(repo, to)}:breakpoints`), inRepo);
	}

	/** Saves the editors and breakpoints of `from`, closes the editors and opens those saved for `to`, if any. */
	async switch(repo: Repository, from: string, to: string): Promise<void> {
		await this.switchEditors(repo, from, to);
		await this.switchBreakpoints(repo, from, to);
	}

	private async switchEditors(repo: Repository, from: string, to: string): Promise<void> {
		const inRepo = (uri: vscode.Uri) => uri.scheme === 'file' && repo.contains(uri.fsPath);
		await this.memento.update(this.key(repo, from), captureTabs(inRepo));
		await restoreTabs(this.memento.get<SavedTab[]>(this.key(repo, to)), inRepo);
	}

	dispose(): void {
		this.disposables.forEach((d) => d.dispose());
	}
}

/** The editors open on files that `include` accepts, with their column and the active one. */
export function captureTabs(include: (uri: vscode.Uri) => boolean): SavedTab[] {
	return vscode.window.tabGroups.all.flatMap((g) =>
		g.tabs.filter((tab) => tab.input instanceof vscode.TabInputText && include(tab.input.uri)).map((tab) => ({ uri: (tab.input as vscode.TabInputText).uri.toString(), column: g.viewColumn, active: tab.isActive && g.isActive })),
	);
}

/** Closes the editors `include` accepts that are not saved (and not dirty) and opens the saved ones; nothing without a saved state. */
export async function restoreTabs(restore: SavedTab[] | undefined, include: (uri: vscode.Uri) => boolean): Promise<void> {
	if (!restore) {
		return;
	}
	const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) => tab.input instanceof vscode.TabInputText && include(tab.input.uri));
	const keep = new Set(restore.map((t) => t.uri));
	for (const tab of tabs.filter((tab) => !tab.isDirty && !keep.has((tab.input as vscode.TabInputText).uri.toString()))) {
		await Promise.resolve(vscode.window.tabGroups.close(tab)).catch(() => undefined);
	}
	const open = (t: SavedTab, preserveFocus: boolean) => vscode.window.showTextDocument(vscode.Uri.parse(t.uri), { viewColumn: t.column, preview: false, preserveFocus }).then(undefined, () => undefined);
	for (const t of restore.filter((x) => !x.active)) {
		if (!tabs.some((tab) => samePath((tab.input as vscode.TabInputText).uri.fsPath, vscode.Uri.parse(t.uri).fsPath))) {
			await open(t, true);
		}
	}
	const active = restore.find((t) => t.active);
	if (active) {
		await open(active, false);
	}
}

/** The source breakpoints in files that `include` accepts. */
export function captureBreakpoints(include: (uri: vscode.Uri) => boolean): SavedBreakpoint[] {
	return vscode.debug.breakpoints
		.filter((b): b is vscode.SourceBreakpoint => b instanceof vscode.SourceBreakpoint && include(b.location.uri))
		.map((b) => ({ uri: b.location.uri.toString(), line: b.location.range.start.line, character: b.location.range.start.character, enabled: b.enabled, condition: b.condition, hitCondition: b.hitCondition, logMessage: b.logMessage }));
}

/** Replaces the breakpoints `include` accepts with saved ones; nothing without a saved state. */
export function restoreBreakpoints(restore: SavedBreakpoint[] | undefined, include: (uri: vscode.Uri) => boolean): void {
	if (!restore) {
		return;
	}
	vscode.debug.removeBreakpoints(vscode.debug.breakpoints.filter((b) => b instanceof vscode.SourceBreakpoint && include(b.location.uri)));
	vscode.debug.addBreakpoints(restore.map((b) => new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.parse(b.uri), new vscode.Position(b.line, b.character)), b.enabled, b.condition, b.hitCondition, b.logMessage)));
}

/**
 * JetBrains' Track context of changelists: when the active changelist changes, the editors and breakpoints of the
 * previous one are remembered (if it tracks its context) and those of the new one come back (if it does).
 */
export class ChangelistContext implements vscode.Disposable {
	private readonly disposables: vscode.Disposable[] = [];
	private activeId: string;
	private queue: Promise<void> = Promise.resolve();

	constructor(private readonly memento: vscode.Memento) {
		const cl = services().changelists;
		this.activeId = cl.active.id;
		this.disposables.push(
			cl.onDidChange(() => {
				const next = cl.active.id;
				if (next !== this.activeId) {
					const previous = this.activeId;
					this.activeId = next;
					this.queue = this.queue.then(() => this.switch(previous, next)).catch(() => undefined);
				}
			}),
		);
	}

	/** Waits until the editors of the last switch are restored, for tests. */
	settled(): Promise<void> {
		return this.queue;
	}

	private async switch(from: string, to: string): Promise<void> {
		const cl = services().changelists;
		const all = (uri: vscode.Uri) => uri.scheme === 'file';
		if (cl.get(from)?.trackContext) {
			await this.memento.update(`changeline.changelistContext:${from}`, { tabs: captureTabs(all), breakpoints: captureBreakpoints(all) });
		}
		if (cl.get(to)?.trackContext) {
			const saved = this.memento.get<{ tabs: SavedTab[]; breakpoints: SavedBreakpoint[] }>(`changeline.changelistContext:${to}`);
			await restoreTabs(saved?.tabs, all);
			restoreBreakpoints(saved?.breakpoints, all);
		}
	}

	dispose(): void {
		this.disposables.forEach((d) => d.dispose());
	}
}
