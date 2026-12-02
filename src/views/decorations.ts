import * as vscode from 'vscode';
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
		case 'C':
			return new vscode.ThemeColor('changeline.addedForeground');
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
	private inactive = new Map<string, { path: string; list: string }>();
	private subscriptions: vscode.Disposable[] = [];
	private recent = new Map<string, string>();
	private recentRun = 0;

	constructor(private readonly conflicts?: ChangelistConflicts) {
		const s = services();
		if (conflicts) {
			this.subscriptions.push(conflicts.onDidChange((abs) => this.onDidChangeEmitter.fire(abs ? vscode.Uri.file(abs) : undefined)));
		}
		this.subscriptions.push(
			s.repos.onDidChangeState(() => this.updateExplorer()),
			s.repos.onDidChangeRepositories(() => this.updateExplorer()),
			s.changelists.onDidChange(() => this.updateExplorer()),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('changeline.decorations') || e.affectsConfiguration('changeline.changelists')) {
					this.updateExplorer(true);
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
		const inactive = new Map<string, { path: string; list: string }>();
		const cl = services().changelists;
		if (config('changelists.highlightInactive', false) && !config('commit.useStagingArea', false)) {
			for (const repo of services().repos.repositories) {
				for (const c of repo.state.changes) {
					const abs = repo.absolutePath(c.path);
					const list = cl.listOf(abs);
					if (list.id !== cl.active.id) {
						inactive.set(pathKey(abs), { path: abs, list: list.name });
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
		for (const [k, v] of inactive) {
			if (previousInactive.get(k)?.list !== v.list) {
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
		} else if (uri.scheme === 'file') {
			status = this.explorerStatus.get(pathKey(uri.fsPath))?.status;
			if (this.conflicts?.isConflict(uri.fsPath)) {
				return { badge: '!', color: new vscode.ThemeColor('changeline.conflictForeground'), tooltip: vscode.l10n.t('Changelist conflict'), propagate: false };
			}
			const inactive = this.inactive.get(pathKey(uri.fsPath));
			if (inactive) {
				return {
					badge: status ? badgeOf(status) : undefined,
					color: new vscode.ThemeColor('changeline.inactiveChangelistForeground'),
					tooltip: vscode.l10n.t('Changelist: {0}', inactive.list),
					propagate: false,
				};
			}
		}
		if (!status) {
			return uri.scheme === 'file' && this.recent.has(pathKey(uri.fsPath))
				? { color: new vscode.ThemeColor('changeline.recentlyChangedForeground'), tooltip: vscode.l10n.t('Changed in the last {0} days', config('decorations.recentDays', 0)), propagate: false }
				: undefined;
		}
		return { badge: badgeOf(status), color: statusColor(status), tooltip: statusLabel(status), propagate: uri.scheme === 'file' && config('decorations.highlightDirectories', false) };
	}

	dispose(): void {
		this.subscriptions.forEach((d) => d.dispose());
		this.onDidChangeEmitter.dispose();
	}
}
