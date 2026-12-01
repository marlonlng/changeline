import * as path from 'path';
import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { shortHash } from '../util';

type Worktree = Awaited<ReturnType<Repository['listWorktrees']>>[number];

export type WorktreeNode = { type: 'repo'; repo: Repository } | { type: 'worktree'; repo: Repository; worktree: Worktree; main: boolean };

/** JetBrains' Worktrees tab of the Git tool window: the worktrees of each repository with open, lock and delete actions. */
export class WorktreesView implements vscode.TreeDataProvider<WorktreeNode>, vscode.Disposable {
	private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
	readonly treeView: vscode.TreeView<WorktreeNode>;
	private readonly disposables: vscode.Disposable[] = [];

	constructor() {
		this.treeView = vscode.window.createTreeView('changeline.worktrees', { treeDataProvider: this, canSelectMany: true });
		const s = services();
		this.disposables.push(
			this.treeView,
			s.repos.onDidChangeRefs(() => this.refresh()),
			s.repos.onDidChangeRepositories(() => this.refresh()),
		);
	}

	refresh(): void {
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
		return list.map((worktree, i) => ({ type: 'worktree', repo, worktree, main: i === 0 }));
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
		const item = new vscode.TreeItem(w.branch ?? (w.head ? vscode.l10n.t('detached at {0}', shortHash(w.head)) : vscode.l10n.t('bare')), vscode.TreeItemCollapsibleState.None);
		item.id = `worktree:${w.path}`;
		item.description = [w.path, node.main ? vscode.l10n.t('main worktree') : '', w.locked ? vscode.l10n.t('locked') : '', w.prunable ? vscode.l10n.t('prunable') : ''].filter(Boolean).join(' · ');
		item.tooltip = `${w.path}${current ? `\n${vscode.l10n.t('Opened in this window')}` : ''}`;
		item.iconPath = new vscode.ThemeIcon(w.prunable ? 'warning' : w.locked ? 'lock' : node.main ? 'home' : current ? 'folder-opened' : 'folder');
		item.contextValue = `changeline:worktree${node.main ? ';main' : ''}${w.locked ? ';locked' : ''}${w.prunable ? ';prunable' : ''}${current ? ';current' : ''}`;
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
