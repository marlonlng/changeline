import * as vscode from 'vscode';
import { toGitUri } from '../content';
import type { Repository } from '../git/repository';
import { plural, shortHash } from '../util';

export type RevisionNode = { type: 'dir' | 'file'; path: string };

/** JetBrains' Show Repository at Revision: the files of a commit as a tree that opens them as of that revision. */
export class RevisionTreeView implements vscode.TreeDataProvider<RevisionNode>, vscode.Disposable {
	private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
	readonly treeView: vscode.TreeView<RevisionNode>;
	private repo?: Repository;
	private hash?: string;
	private tree = new Map<string, { dirs: string[]; files: string[] }>();

	constructor() {
		this.treeView = vscode.window.createTreeView('changeline.revision', { treeDataProvider: this, showCollapseAll: true });
	}

	get revision(): { repo: Repository; hash: string } | undefined {
		return this.repo && this.hash ? { repo: this.repo, hash: this.hash } : undefined;
	}

	async show(repo: Repository, hash: string): Promise<void> {
		const files = await repo.listFiles(hash);
		const tree = new Map<string, { dirs: Set<string>; files: string[] }>();
		const entry = (dir: string) => {
			let e = tree.get(dir);
			if (!e) {
				e = { dirs: new Set(), files: [] };
				tree.set(dir, e);
			}
			return e;
		};
		for (const f of files) {
			const parts = f.split('/');
			for (let i = 1; i < parts.length; i++) {
				entry(parts.slice(0, i - 1).join('/')).dirs.add(parts.slice(0, i).join('/'));
			}
			entry(parts.slice(0, -1).join('/')).files.push(f);
		}
		this.tree = new Map([...tree].map(([k, v]) => [k, { dirs: [...v.dirs].sort((a, b) => a.localeCompare(b)), files: v.files.sort((a, b) => a.localeCompare(b)) }]));
		this.repo = repo;
		this.hash = hash;
		this.treeView.title = vscode.l10n.t('Repository at {0}', shortHash(hash));
		this.treeView.description = `${repo.name} · ${plural(files.length, '{0} file', '{0} files')}`;
		await vscode.commands.executeCommand('setContext', 'changeline.revisionTree', true);
		this.onDidChangeTreeDataEmitter.fire();
		await vscode.commands.executeCommand('changeline.revision.focus');
	}

	async close(): Promise<void> {
		this.repo = undefined;
		this.hash = undefined;
		this.tree.clear();
		await vscode.commands.executeCommand('setContext', 'changeline.revisionTree', false);
		this.onDidChangeTreeDataEmitter.fire();
	}

	getChildren(node?: RevisionNode): RevisionNode[] {
		const e = this.tree.get(node ? node.path : '');
		return e ? [...e.dirs.map((path) => ({ type: 'dir' as const, path })), ...e.files.map((path) => ({ type: 'file' as const, path }))] : [];
	}

	getTreeItem(node: RevisionNode): vscode.TreeItem {
		const name = node.path.slice(node.path.lastIndexOf('/') + 1);
		const item = new vscode.TreeItem(name, node.type === 'dir' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		item.id = `${this.hash}:${node.path}`;
		if (this.repo) {
			item.resourceUri = vscode.Uri.file(this.repo.absolutePath(node.path));
		}
		item.iconPath = node.type === 'dir' ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;
		item.contextValue = node.type === 'dir' ? 'changeline:revisionDir' : 'changeline:revisionFile';
		if (node.type === 'file' && this.repo && this.hash) {
			item.command = { command: 'vscode.open', title: vscode.l10n.t('Open'), arguments: [toGitUri(this.repo, this.hash, node.path), { preview: true }] };
		}
		return item;
	}

	dispose(): void {
		this.treeView.dispose();
		this.onDidChangeTreeDataEmitter.dispose();
	}
}
