import * as vscode from 'vscode';
import * as path from 'path';
import type { ChangelistConflicts } from '../changelistConflicts';
import { services } from '../services';
import type { ChangeStatus } from '../shared/types';
import { config, pathKey, statusLabel } from '../util';

export const CHANGE_SCHEME = 'changeline-change';

/** URI used as resourceUri of tree items so they get file icons and status colors. */
export function changeUri(absPath: string, status: ChangeStatus, extra = ''): vscode.Uri {
	return vscode.Uri.file(absPath).with({ scheme: CHANGE_SCHEME, query: `status=${encodeURIComponent(status)}${extra}` });
}

export function statusColor(status: ChangeStatus): vscode.ThemeColor | undefined {
	switch (status) {
		case 'M':
		case 'T':
			return new vscode.ThemeColor('changeline.modifiedForeground');
		case 'A':
			return new vscode.ThemeColor('changeline.addedForeground');
		case 'C':
			return new vscode.ThemeColor('changeline.copiedForeground');
		case 'D':
			return new vscode.ThemeColor('changeline.deletedForeground');
		case 'R':
			return new vscode.ThemeColor('changeline.renamedForeground');
		case 'U':
			return new vscode.ThemeColor('changeline.conflictForeground');
		case '?':
			return new vscode.ThemeColor('changeline.unversionedForeground');
		case '!':
			return new vscode.ThemeColor('changeline.ignoredForeground');
	}
}

function badgeOf(status: ChangeStatus): string {
	return status === '!' ? 'I' : status === '?' ? 'U' : status === 'U' ? '!' : status;
}

export class StatusDecorationProvider implements vscode.FileDecorationProvider, vscode.Disposable {
	private readonly onDidChangeEmitter = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
	readonly onDidChangeFileDecorations = this.onDidChangeEmitter.event;
	private explorerStatus = new Map<string, { status: ChangeStatus; path: string }>();
	private inactive = new Map<string, { path: string; list: string; added: boolean }>();
	/** Ignored files and folders (a folder stands for everything below it), by path key. */
	private ignored = new Set<string>();
	private ignoredRoots = new Set<string>();
	private ignoredRun = 0;
	private ignoredTimer?: NodeJS.Timeout;
	/** Folders with changed files: true when a changed file is directly inside, false when only further below. */
	private dirs = new Map<string, { path: string; immediate: boolean }>();
	private subscriptions: vscode.Disposable[] = [];
	private recent = new Map<string, string>();
	private recentRun = 0;

	constructor(private readonly conflicts?: ChangelistConflicts) {
		const s = services();
		if (conflicts) {
			this.subscriptions.push(conflicts.onDidChange((abs) => this.onDidChangeEmitter.fire(abs ? vscode.Uri.file(abs) : undefined)));
		}
		this.subscriptions.push(
			s.repos.onDidChangeState(() => {
				this.updateExplorer();
				this.scheduleIgnored();
			}),
			s.repos.onDidChangeRepositories(() => {
				this.updateExplorer();
				this.scheduleIgnored();
			}),
			s.changelists.onDidChange(() => this.updateExplorer()),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('changeline.decorations') || e.affectsConfiguration('changeline.changelists')) {
					this.updateExplorer(true);
				}
				if (e.affectsConfiguration('changeline.decorations.explorer')) {
					this.scheduleIgnored(0);
				}
				if (e.affectsConfiguration('changeline.decorations.recentDays')) {
					void this.updateRecent();
				}
			}),
			s.repos.onDidChangeRefs(() => void this.updateRecent()),
			s.repos.onDidChangeRepositories(() => void this.updateRecent()),
		);
		this.updateExplorer();
		void this.updateRecent();
		this.scheduleIgnored(0);
	}

	private scheduleIgnored(delay = 1000): void {
		if (this.ignoredTimer) {
			clearTimeout(this.ignoredTimer);
		}
		this.ignoredTimer = setTimeout(() => void this.updateIgnored(), delay);
	}

	/** JetBrains' Ignored file status in the Explorer (`changeline.decorations.explorer`): the files and folders git ignores. */
	async updateIgnored(): Promise<void> {
		const run = ++this.ignoredRun;
		const next = new Set<string>();
		const roots = new Set<string>();
		if (config('decorations.explorer', false)) {
			for (const repo of services().repos.repositories) {
				roots.add(pathKey(repo.root));
				const out = await repo.run(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']).catch(() => undefined);
				for (const rel of out?.stdout.split('\0') ?? []) {
					if (rel) {
						next.add(pathKey(repo.absolutePath(rel.replace(/\/$/, ''))));
					}
				}
			}
		}
		if (run !== this.ignoredRun) {
			return;
		}
		const changed = next.size !== this.ignored.size || [...next].some((k) => !this.ignored.has(k));
		this.ignored = next;
		this.ignoredRoots = roots;
		if (changed) {
			this.onDidChangeEmitter.fire(undefined);
		}
	}

	/** Whether the Explorer shows a file as ignored: it or a folder above it inside its repository is ignored. */
	isIgnored(abs: string): boolean {
		if (!this.ignored.size) {
			return false;
		}
		for (let p = abs; ; ) {
			const key = pathKey(p);
			if (this.ignored.has(key)) {
				return true;
			}
			const parent = path.dirname(p);
			if (parent === p || this.ignoredRoots.has(key)) {
				return false;
			}
			p = parent;
		}
	}

	/** JetBrains' "Highlight files changed in the last N days": the files of the commits of that time on the current branch. */
	async updateRecent(): Promise<void> {
		const run = ++this.recentRun;
		const days = config('decorations.recentDays', 0);
		const next = new Map<string, string>();
		if (days > 0) {
			for (const repo of services().repos.repositories) {
				const out = await repo.run(['log', `--since=${days}.days`, '--name-only', '--format=', 'HEAD']).catch(() => undefined);
				for (const rel of out?.stdout.split('\n') ?? []) {
					if (rel.trim()) {
						const abs = repo.absolutePath(rel.trim());
						next.set(pathKey(abs), abs);
					}
				}
			}
		}
		if (run !== this.recentRun) {
			return;
		}
		const changed = [...next.keys(), ...this.recent.keys()].filter((k) => next.has(k) !== this.recent.has(k)).map((k) => vscode.Uri.file(next.get(k) ?? this.recent.get(k)!));
		this.recent = next;
		if (changed.length) {
			this.onDidChangeEmitter.fire(changed);
		}
	}

	/** Whether a file is highlighted as changed recently, for tests. */
	isRecent(abs: string): boolean {
		return this.recent.has(pathKey(abs));
	}

	private updateExplorer(all = false): void {
		const previous = this.explorerStatus;
		const next = new Map<string, { status: ChangeStatus; path: string }>();
		const put = (p: string, status: ChangeStatus) => next.set(pathKey(p), { status, path: p });
		const previousInactive = this.inactive;
		const inactive = new Map<string, { path: string; list: string; added: boolean }>();
		const cl = services().changelists;
		if (config('changelists.highlightInactive', false) && !config('commit.useStagingArea', false)) {
			for (const repo of services().repos.repositories) {
				for (const c of repo.state.changes) {
					const abs = repo.absolutePath(c.path);
					const list = cl.listOf(abs);
					if (list.id !== cl.active.id) {
						inactive.set(pathKey(abs), { path: abs, list: list.name, added: c.status === 'A' || c.status === 'C' });
					}
				}
			}
		}
		this.inactive = inactive;
		if (config('decorations.explorer', false)) {
			for (const repo of services().repos.repositories) {
				const st = repo.state;
				for (const c of st.changes) {
					put(repo.absolutePath(c.path), c.status);
				}
				for (const c of st.untracked) {
					put(repo.absolutePath(c.path), '?');
				}
				for (const c of st.conflicts) {
					put(repo.absolutePath(c.path), 'U');
				}
			}
		}
		this.explorerStatus = next;
		const previousDirs = this.dirs;
		const dirs = new Map<string, { path: string; immediate: boolean }>();
		if (config('decorations.highlightDirectories', false)) {
			const roots = services().repos.repositories.map((r) => pathKey(r.root));
			for (const { path: p } of next.values()) {
				let dir = path.dirname(p);
				let immediate = true;
				while (dir !== path.dirname(dir)) {
					const key = pathKey(dir);
					const known = dirs.get(key);
					if (!known || (immediate && !known.immediate)) {
						dirs.set(key, { path: dir, immediate: immediate || !!known?.immediate });
					}
					if (roots.includes(key)) {
						break;
					}
					dir = path.dirname(dir);
					immediate = false;
				}
			}
		}
		this.dirs = dirs;
		if (all) {
			this.onDidChangeEmitter.fire(undefined);
			return;
		}
		const changed: vscode.Uri[] = [];
		for (const [k, v] of next) {
			if (previous.get(k)?.status !== v.status) {
				changed.push(vscode.Uri.file(v.path));
			}
		}
		for (const [k, v] of previous) {
			if (!next.has(k)) {
				changed.push(vscode.Uri.file(v.path));
			}
		}
		for (const [k, v] of dirs) {
			if (previousDirs.get(k)?.immediate !== v.immediate) {
				changed.push(vscode.Uri.file(v.path));
			}
		}
		for (const [k, v] of previousDirs) {
			if (!dirs.has(k)) {
				changed.push(vscode.Uri.file(v.path));
			}
		}
		for (const [k, v] of inactive) {
			if (previousInactive.get(k)?.list !== v.list || previousInactive.get(k)?.added !== v.added) {
				changed.push(vscode.Uri.file(v.path));
			}
		}
		for (const [k, v] of previousInactive) {
			if (!inactive.has(k)) {
				changed.push(vscode.Uri.file(v.path));
			}
		}
		if (changed.length) {
			this.onDidChangeEmitter.fire(changed);
		}
	}

	provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
		let status: ChangeStatus | undefined;
		if (uri.scheme === CHANGE_SCHEME) {
			const m = /(?:^|&)status=([^&]*)/.exec(uri.query);
			status = m ? (decodeURIComponent(m[1]) as ChangeStatus) : undefined;
			if (/(?:^|&)dir=1/.test(uri.query)) {
				return undefined;
			}
			if (status === 'D' && /(?:^|&)local=1/.test(uri.query)) {
				return { badge: 'D', color: new vscode.ThemeColor('changeline.deletedFromFileSystemForeground'), tooltip: vscode.l10n.t('Deleted from file system'), propagate: false };
			}
		} else if (uri.scheme === 'file') {
			status = this.explorerStatus.get(pathKey(uri.fsPath))?.status;
			if (this.conflicts?.isConflict(uri.fsPath)) {
				return { badge: '!', color: new vscode.ThemeColor('changeline.changelistConflictForeground'), tooltip: vscode.l10n.t('Changelist conflict'), propagate: false };
			}
			const inactive = this.inactive.get(pathKey(uri.fsPath));
			if (inactive) {
				return {
					badge: status ? badgeOf(status) : undefined,
					color: new vscode.ThemeColor(inactive.added ? 'changeline.addedInactiveChangelistForeground' : 'changeline.modifiedInactiveChangelistForeground'),
					tooltip: vscode.l10n.t('Changelist: {0}', inactive.list),
					propagate: false,
				};
			}
			if (!status && this.isIgnored(uri.fsPath)) {
				return { color: new vscode.ThemeColor('changeline.ignoredForeground'), tooltip: statusLabel('!'), propagate: false };
			}
		}
		const dir = !status && uri.scheme === 'file' ? this.dirs.get(pathKey(uri.fsPath)) : undefined;
		if (dir) {
			return dir.immediate
				? { color: new vscode.ThemeColor('changeline.immediateChangedChildrenForeground'), tooltip: vscode.l10n.t('Has changed files'), propagate: false }
				: { color: new vscode.ThemeColor('changeline.changedDescendantsForeground'), tooltip: vscode.l10n.t('Has changed files in subfolders'), propagate: false };
		}
		if (!status) {
			return uri.scheme === 'file' && this.recent.has(pathKey(uri.fsPath))
				? { color: new vscode.ThemeColor('changeline.recentlyChangedForeground'), tooltip: vscode.l10n.t('Changed in the last {0} days', config('decorations.recentDays', 0)), propagate: false }
				: undefined;
		}
		return { badge: badgeOf(status), color: statusColor(status), tooltip: statusLabel(status), propagate: false };
	}

	dispose(): void {
		if (this.ignoredTimer) {
			clearTimeout(this.ignoredTimer);
		}
		this.subscriptions.forEach((d) => d.dispose());
		this.onDidChangeEmitter.dispose();
	}
}
