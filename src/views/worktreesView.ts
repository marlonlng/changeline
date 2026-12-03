import * as path from 'path';
import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { shortHash } from '../util';

type Worktree = Awaited<ReturnType<Repository['listWorktrees']>>[number];

export type WorktreeNode = { type: 'repo'; repo: Repository } | { type: 'worktree'; repo: Repository; worktree: Worktree; main: boolean; pr?: { number: number; title: string } };

const REPO_COLORS = ['charts.blue', 'charts.green', 'charts.orange', 'charts.purple', 'charts.red', 'charts.yellow'];

/** JetBrains' Worktrees tab of the Git tool window: the worktrees of each repository with open, lock and delete actions. */
export class WorktreesView implements vscode.TreeDataProvider<WorktreeNode>, vscode.Disposable {
	private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
	readonly treeView: vscode.TreeView<WorktreeNode>;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly prs = new Map<string, { at: number; byBranch?: Map<string, { number: number; title: string }> }>();

	constructor() {
		this.treeView = vscode.window.createTreeView('changeline.worktrees', { treeDataProvider: this, canSelectMany: true });
		const s = services();
		this.disposables.push(
			this.treeView,
			s.repos.onDidChangeRefs(() => this.refresh()),
			s.repos.onDidChangeRepositories(() => this.refresh()),
		);
		void this.updateContext();
	}

	/** JetBrains shows the Worktrees tab by default once a repository has more than one worktree. */
	private async updateContext(): Promise<void> {
		const counts = await Promise.all(services().repos.repositories.map((r) => r.listWorktrees().then((l) => l.length, () => 1)));
		void vscode.commands.executeCommand('setContext', 'changeline.multipleWorktrees', counts.some((n) => n > 1));
	}

	/** Redraws the tab; with `reload` the pull requests of the worktrees are loaded again. */
	refresh(reload = false): void {
		if (reload) {
			this.prs.clear();
		}
		void this.updateContext();
		this.onDidChangeTreeDataEmitter.fire();
	}

	async getChildren(node?: WorktreeNode): Promise<WorktreeNode[]> {
		const repos = services().repos.repositories;
		if (!node && repos.length > 1) {
			return repos.map((repo) => ({ type: 'repo', repo }));
		}
		const repo = node?.type === 'repo' ? node.repo : repos[0];
		if (!repo || node?.type === 'worktree') {
			return [];
		}
		const list = await repo.listWorktrees().catch(() => []);
		const prs = this.pullRequests(repo);
		return list.map((worktree, i) => ({ type: 'worktree', repo, worktree, main: i === 0, pr: worktree.branch ? prs?.get(worktree.branch) : undefined }));
	}

	/** Open pull requests by branch, loaded in the background (the tree shows their titles once they are there). */
	private pullRequests(repo: Repository): Map<string, { number: number; title: string }> | undefined {
		const load = services().openPullRequests;
		const entry = this.prs.get(repo.root);
		if (load && (!entry || Date.now() - entry.at > 60_000)) {
			const next = { at: Date.now(), byBranch: entry?.byBranch };
			this.prs.set(repo.root, next);
			void load(repo).then((byBranch) => {
				const changed = JSON.stringify([...byBranch]) !== JSON.stringify([...(next.byBranch ?? [])]);
				next.byBranch = byBranch;
				if (changed) {
					this.refresh();
				}
			}, () => undefined);
		}
		return entry?.byBranch;
	}

	getTreeItem(node: WorktreeNode): vscode.TreeItem {
		if (node.type === 'repo') {
			const item = new vscode.TreeItem(node.repo.name, vscode.TreeItemCollapsibleState.Expanded);
			item.iconPath = new vscode.ThemeIcon('repo');
			item.contextValue = 'changeline:worktreeRepo';
			return item;
		}
		const w = node.worktree;
		const current = path.normalize(node.repo.root) === w.path;
		const branch = w.branch ?? (w.head ? vscode.l10n.t('detached at {0}', shortHash(w.head)) : vscode.l10n.t('bare'));
		const label = `${path.basename(w.path)} · ${branch}`;
		const item = new vscode.TreeItem(node.main ? { label, highlights: [[0, label.length]] } : label, vscode.TreeItemCollapsibleState.None);
		item.id = `worktree:${w.path}`;
		item.description = [node.pr?.title ?? '', w.locked ? vscode.l10n.t('locked') : '', w.prunable ? vscode.l10n.t('prunable') : ''].filter(Boolean).join(' · ');
		item.tooltip = [
			w.path,
			node.main ? vscode.l10n.t('Main worktree') : vscode.l10n.t('Linked worktree'),
			w.locked ? vscode.l10n.t('Locked') : '',
			w.prunable ? vscode.l10n.t('Prunable: the directory is missing') : '',
			current ? vscode.l10n.t('Opened in this window') : '',
			node.pr ? vscode.l10n.t('Pull request {0}: {1}', node.pr.number, node.pr.title) : '',
		]
			.filter(Boolean)
			.join('\n');
		const repos = services().repos.repositories;
		const color = repos.length > 1 ? new vscode.ThemeColor(REPO_COLORS[Math.max(0, repos.indexOf(node.repo)) % REPO_COLORS.length]) : undefined;
		item.iconPath = new vscode.ThemeIcon(w.prunable ? 'warning' : w.locked ? 'lock' : current ? 'check' : node.main ? 'home' : 'folder', color);
		item.contextValue = `changeline:worktree${node.main ? ';main' : ''}${w.locked ? ';locked' : ''}${w.prunable ? ';prunable' : ''}${current ? ';current' : ''}${node.pr ? ';pr' : ''}`;
		return item;
	}

	selected(node?: WorktreeNode, nodes?: readonly WorktreeNode[]): Extract<WorktreeNode, { type: 'worktree' }>[] {
		const list = nodes && nodes.length ? nodes : node ? [node] : this.treeView.selection;
		return list.filter((n): n is Extract<WorktreeNode, { type: 'worktree' }> => n.type === 'worktree');
	}

	dispose(): void {
		this.disposables.forEach((d) => d.dispose());
		this.onDidChangeTreeDataEmitter.dispose();
	}
}
