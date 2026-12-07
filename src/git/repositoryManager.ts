import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { isInside, mappingEntry, pathKey, resolveMappedRoot } from '../paths';
import { services } from '../services';
import { config, Debouncer } from '../util';
import { GitCli } from './gitCli';
import { Repository } from './repository';

const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', 'out', 'target', '.idea', '.vscode']);
const DETECT_DEPTH = 6;
const DETECT_DIRS = 3000;
const DISMISSED_KEY = 'changeline.unregisteredRoots.ignored';

const realKey = (p: string) => {
	try {
		return pathKey(fs.realpathSync.native(p));
	} catch {
		return pathKey(p);
	}
};

/** The first workspace folder: relative directory mappings start there. */
export function mappingBase(): string | undefined {
	const f = vscode.workspace.workspaceFolders?.find((x) => x.uri.scheme === 'file');
	return f?.uri.fsPath;
}

/** Directories of a directory mapping setting (`repositories.roots` or `repositories.ignored`), absolute. */
export function mappedDirs(key: 'roots' | 'ignored'): string[] {
	const base = mappingBase();
	return config<string[]>(`repositories.${key}`, [])
		.filter((e) => typeof e === 'string' && e.trim())
		.map((e) => resolveMappedRoot(e, base));
}

/** Changes a directory mapping setting in the workspace (the user settings without a workspace). */
export async function updateMappedDirs(key: 'roots' | 'ignored', dirs: string[]): Promise<void> {
	const base = mappingBase();
	const unique = [...new Map(dirs.map((d) => [realKey(d), mappingEntry(d, base)])).values()];
	await vscode.workspace.getConfiguration('changeline').update(`repositories.${key}`, unique.length ? unique : undefined, base ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
}

export class RepositoryManager implements vscode.Disposable {
	private repos: Repository[] = [];
	private disposables: vscode.Disposable[] = [];
	private repoDisposables = new Map<Repository, vscode.Disposable[]>();
	private debouncer = new Debouncer();
	private lastActive?: Repository;
	private scanQueue: Promise<void> = Promise.resolve();
	private unregistered: string[] = [];
	private readonly notified = new Set<string>();

	private readonly onDidChangeRepositoriesEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeRepositories = this.onDidChangeRepositoriesEmitter.event;
	private readonly onDidChangeStateEmitter = new vscode.EventEmitter<Repository>();
	readonly onDidChangeState = this.onDidChangeStateEmitter.event;
	private readonly onDidChangeRefsEmitter = new vscode.EventEmitter<Repository>();
	readonly onDidChangeRefs = this.onDidChangeRefsEmitter.event;

	constructor(readonly git: GitCli) {
		const watcher = vscode.workspace.createFileSystemWatcher('**/*');
		this.disposables.push(
			watcher,
			watcher.onDidChange((u) => this.onFileEvent(u)),
			watcher.onDidCreate((u) => {
				this.onFileEvent(u);
				this.onCreated(u);
			}),
			watcher.onDidDelete((u) => this.onFileEvent(u)),
			vscode.workspace.onDidChangeWorkspaceFolders(() => void this.scan()),
			vscode.workspace.onDidSaveTextDocument((d) => this.onFileEvent(d.uri)),
			vscode.window.onDidChangeWindowState((s) => {
				if (s.focused) {
					for (const r of this.repos) {
						this.scheduleRefresh(r, 100);
					}
				}
			}),
			vscode.window.onDidChangeActiveTextEditor((e) => {
				const repo = e && this.getRepository(e.document.uri);
				if (repo) {
					this.lastActive = repo;
				}
			}),
		);
	}

	get repositories(): readonly Repository[] {
		return this.repos;
	}

	/** Repositories found below the workspace folders that are not registered (deeper than the scan depth, or created later). */
	get unregisteredRoots(): readonly string[] {
		return this.unregistered;
	}

	/** Scans the workspace folders and the directory mappings for repositories; scans run one after the other. */
	scan(): Promise<void> {
		const next = this.scanQueue.then(() => this.doScan());
		this.scanQueue = next.catch(() => undefined);
		return next;
	}

	private async doScan(): Promise<void> {
		const found = new Map<string, Repository>();
		const depth = config('repositories.autoDetect', true) ? config<number>('repositoryScanMaxDepth', 1) : 0;
		for (const folder of vscode.workspace.workspaceFolders ?? []) {
			if (folder.uri.scheme !== 'file') {
				continue;
			}
			const repo = await Repository.open(this.git, folder.uri.fsPath);
			if (repo) {
				found.set(repo.root, repo);
			}
			await this.scanChildren(folder.uri.fsPath, depth, found);
		}
		for (const dir of mappedDirs('roots')) {
			const repo = fs.existsSync(dir) ? await Repository.open(this.git, dir) : undefined;
			if (repo && !found.has(repo.root)) {
				found.set(repo.root, repo);
			}
		}
		for (const repo of [...found.values()]) {
			for (const sub of await repo.submodules().catch(() => [])) {
				const dir = path.join(repo.root, sub.path);
				if (sub.initialized && ![...found.values()].some((r) => path.resolve(r.root) === path.resolve(dir))) {
					const opened = await Repository.open(this.git, dir);
					if (opened && !found.has(opened.root)) {
						found.set(opened.root, opened);
					}
				}
			}
		}
		const ignored = new Set(mappedDirs('ignored').map(realKey));
		for (const [root, repo] of [...found]) {
			if (ignored.has(realKey(root))) {
				found.delete(root);
				repo.dispose();
			}
		}
		const existing = new Map(this.repos.map((r) => [r.root, r]));
		const next: Repository[] = [];
		for (const [root, repo] of found) {
			const old = existing.get(root);
			if (old) {
				next.push(old);
				existing.delete(root);
			} else {
				next.push(repo);
				this.track(repo);
			}
		}
		for (const removed of existing.values()) {
			this.untrack(removed);
		}
		next.sort((a, b) => a.root.localeCompare(b.root));
		const changed = next.length !== this.repos.length || next.some((r, i) => r !== this.repos[i]);
		this.repos = next;
		await Promise.all(this.repos.map((r) => r.refresh().catch(() => undefined)));
		void vscode.commands.executeCommand('setContext', 'changeline.hasRepository', this.repos.length > 0);
		void vscode.commands.executeCommand('setContext', 'changeline.multipleRepositories', this.repos.length > 1);
		if (changed) {
			this.onDidChangeRepositoriesEmitter.fire();
		}
		await this.findUnregistered();
		void this.offerUnregistered();
	}

	/**
	 * Repositories below the workspace folders that are not registered: deeper than the scan depth. One within the scan
	 * depth that is not registered is still being created (git init, clone) and is registered by the next scan.
	 */
	private async findUnregistered(): Promise<void> {
		if (!config('repositories.autoDetect', true)) {
			this.unregistered = [];
			return;
		}
		const scanDepth = config<number>('repositoryScanMaxDepth', 1);
		const registered = new Set(this.repos.map((r) => realKey(r.root)));
		const ignored = new Set(mappedDirs('ignored').map(realKey));
		const dirs: string[] = [];
		let budget = DETECT_DIRS;
		const walk = async (dir: string, level: number) => {
			if (level > DETECT_DEPTH || budget <= 0) {
				return;
			}
			budget--;
			let entries: fs.Dirent[];
			try {
				entries = await fs.promises.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			if (level > Math.max(0, scanDepth) && entries.some((e) => e.name === '.git')) {
				const key = realKey(dir);
				if (!registered.has(key) && !ignored.has(key)) {
					dirs.push(dir);
				}
			}
			for (const e of entries) {
				if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) {
					await walk(path.join(dir, e.name), level + 1);
				}
			}
		};
		for (const folder of vscode.workspace.workspaceFolders ?? []) {
			if (folder.uri.scheme === 'file') {
				await walk(folder.uri.fsPath, 0);
			}
		}
		this.unregistered = dirs;
	}

	/**
	 * JetBrains' "Unregistered VCS root detected": the unregistered repositories are offered with Add Roots, Configure
	 * and Ignore; ignored ones are not offered again, each one is offered once per session.
	 */
	private async offerUnregistered(): Promise<void> {
		const dirs = this.unregistered;
		let dismissed: string[] = [];
		try {
			dismissed = services().context.workspaceState.get<string[]>(DISMISSED_KEY, []);
		} catch {
			return;
		}
		const fresh = dirs.filter((d) => !dismissed.includes(realKey(d)) && !this.notified.has(realKey(d)));
		if (!fresh.length) {
			return;
		}
		fresh.forEach((d) => this.notified.add(realKey(d)));
		const base = mappingBase();
		const names = fresh.map((d) => mappingEntry(d, base)).join(', ');
		const add = vscode.l10n.t('Add Roots');
		const configure = vscode.l10n.t('Configure...');
		const ignore = vscode.l10n.t('Ignore');
		const choice = await vscode.window.showInformationMessage(
			fresh.length === 1 ? vscode.l10n.t('Unregistered VCS root detected: {0} is the root of a Git repository, but it is not registered.', names) : vscode.l10n.t('Unregistered VCS roots detected: {0} are roots of Git repositories, but they are not registered.', names),
			add,
			configure,
			ignore,
		);
		if (choice === add) {
			await this.addRoots(fresh);
		} else if (choice === configure) {
			await vscode.commands.executeCommand('changeline.directoryMappings');
		} else if (choice === ignore) {
			await services().context.workspaceState.update(DISMISSED_KEY, [...new Set([...dismissed, ...fresh.map(realKey)])]);
		}
	}

	/** Registers directories as repository roots (`changeline.repositories.roots`) and scans again. */
	async addRoots(dirs: string[]): Promise<void> {
		const keys = new Set(dirs.map(realKey));
		await updateMappedDirs('ignored', mappedDirs('ignored').filter((d) => !keys.has(realKey(d))));
		await updateMappedDirs('roots', [...mappedDirs('roots'), ...dirs]);
		await this.scan();
	}

	/** A `.git` was created below the workspace folders (git init, clone): scans again, which registers or offers it. */
	private onCreated(uri: vscode.Uri): void {
		if (uri.scheme !== 'file') {
			return;
		}
		const m = /^(.*?)[\\/]\.git(?:[\\/]|$)/.exec(uri.fsPath);
		const dir = m?.[1];
		const folder = dir && (vscode.workspace.workspaceFolders ?? []).find((f) => f.uri.scheme === 'file' && isInside(dir, f.uri.fsPath));
		if (!dir || !folder || path.relative(folder.uri.fsPath, dir).split(path.sep).some((part) => SKIP_DIRS.has(part) || part.startsWith('.'))) {
			return;
		}
		if (this.repos.some((r) => pathKey(r.root) === pathKey(dir) || isInside(uri.fsPath, r.gitDir)) || this.unregistered.some((d) => pathKey(d) === pathKey(dir))) {
			return;
		}
		this.debouncer.run('changeline:newRoots', 1000, () => void this.scan());
	}

	private async scanChildren(dir: string, depth: number, found: Map<string, Repository>): Promise<void> {
		if (depth <= 0) {
			return;
		}
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (!e.isDirectory() || SKIP_DIRS.has(e.name) || e.name.startsWith('.')) {
				continue;
			}
			const child = path.join(dir, e.name);
			if (fs.existsSync(path.join(child, '.git'))) {
				const repo = await Repository.open(this.git, child);
				if (repo && !found.has(repo.root)) {
					found.set(repo.root, repo);
				}
			}
			await this.scanChildren(child, depth - 1, found);
		}
	}

	/** Adds a repository found outside of the scan (e.g. after init or clone). */
	async openRepository(dir: string): Promise<Repository | undefined> {
		const repo = await Repository.open(this.git, dir);
		if (!repo) {
			return undefined;
		}
		const existing = this.repos.find((r) => r.root === repo.root);
		if (existing) {
			return existing;
		}
		this.track(repo);
		this.repos.push(repo);
		this.repos.sort((a, b) => a.root.localeCompare(b.root));
		await repo.refresh();
		void vscode.commands.executeCommand('setContext', 'changeline.hasRepository', true);
		void vscode.commands.executeCommand('setContext', 'changeline.multipleRepositories', this.repos.length > 1);
		this.onDidChangeRepositoriesEmitter.fire();
		return repo;
	}

	private track(repo: Repository): void {
		const subs: vscode.Disposable[] = [
			repo.onDidChangeState(() => this.onDidChangeStateEmitter.fire(repo)),
			repo.onDidChangeRefs(() => this.onDidChangeRefsEmitter.fire(repo)),
		];
		const inWorkspace = (vscode.workspace.workspaceFolders ?? []).some((f) => isInside(repo.gitDir, f.uri.fsPath));
		if (!inWorkspace) {
			for (const dir of new Set([repo.gitDir, repo.commonDir])) {
				const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '{HEAD,index,ORIG_HEAD,MERGE_HEAD,FETCH_HEAD,refs/**,packed-refs,rebase-merge/**,rebase-apply/**}'));
				subs.push(w, w.onDidChange(() => this.scheduleRefresh(repo)), w.onDidCreate(() => this.scheduleRefresh(repo)), w.onDidDelete(() => this.scheduleRefresh(repo)));
			}
		}
		this.repoDisposables.set(repo, subs);
	}

	private untrack(repo: Repository): void {
		for (const d of this.repoDisposables.get(repo) ?? []) {
			d.dispose();
		}
		this.repoDisposables.delete(repo);
		repo.dispose();
	}

	private onFileEvent(uri: vscode.Uri): void {
		if (uri.scheme !== 'file') {
			return;
		}
		const p = uri.fsPath;
		for (const repo of this.repos) {
			if (isInside(p, repo.gitDir) || isInside(p, repo.commonDir)) {
				const rel = path.relative(repo.commonDir, p).split(path.sep).join('/');
				if (rel.endsWith('.lock') || rel.startsWith('objects/') || rel.startsWith('logs/') || rel.startsWith('changeline-')) {
					return;
				}
				this.scheduleRefresh(repo);
				return;
			}
		}
		const repo = this.getRepository(uri);
		if (repo) {
			this.scheduleRefresh(repo);
		}
	}

	scheduleRefresh(repo: Repository, delay = 400): void {
		this.debouncer.run(repo.root, delay, () => void repo.refresh().catch(() => undefined));
	}

	/** The repository containing the given file (the innermost one). */
	getRepository(uri: vscode.Uri | string): Repository | undefined {
		const p = typeof uri === 'string' ? uri : uri.fsPath;
		let best: Repository | undefined;
		for (const r of this.repos) {
			if (r.contains(p) && (!best || r.root.length > best.root.length)) {
				best = r;
			}
		}
		return best;
	}

	getByRoot(root: string): Repository | undefined {
		return this.repos.find((r) => r.root === root) ?? this.external.get(root);
	}

	private readonly external = new Map<string, Repository>();

	/** A repository outside the workspace for JetBrains' "Open External Git Repository Log"; it is not added to Local Changes. */
	async openExternal(dir: string): Promise<Repository | undefined> {
		const repo = await Repository.open(this.git, dir);
		if (!repo) {
			return undefined;
		}
		const known = this.getByRoot(repo.root);
		if (known) {
			return known;
		}
		this.external.set(repo.root, repo);
		await repo.refresh();
		return repo;
	}

	/** Repository of the active editor, the last used one, or the first. */
	current(): Repository | undefined {
		const editor = vscode.window.activeTextEditor;
		const fromEditor = editor && this.getRepository(editor.document.uri);
		return fromEditor ?? (this.lastActive && this.repos.includes(this.lastActive) ? this.lastActive : this.repos[0]);
	}

	setLastActive(repo: Repository): void {
		this.lastActive = repo;
	}

	/** Picks a repository; asks only when several exist and none is implied. */
	async pick(placeHolder = vscode.l10n.t('Select a Git repository'), preferCurrent = true): Promise<Repository | undefined> {
		if (this.repos.length === 0) {
			const choice = await vscode.window.showWarningMessage(vscode.l10n.t('No Git repository found in the workspace.'), vscode.l10n.t('Create Git Repository...'), vscode.l10n.t('Clone...'));
			if (choice === vscode.l10n.t('Create Git Repository...')) {
				void vscode.commands.executeCommand('changeline.init');
			} else if (choice === vscode.l10n.t('Clone...')) {
				void vscode.commands.executeCommand('changeline.clone');
			}
			return undefined;
		}
		if (this.repos.length === 1) {
			return this.repos[0];
		}
		if (preferCurrent) {
			const editor = vscode.window.activeTextEditor;
			const fromEditor = editor && this.getRepository(editor.document.uri);
			if (fromEditor) {
				return fromEditor;
			}
		}
		const item = await vscode.window.showQuickPick(
			this.repos.map((r) => ({ label: r.name, description: r.state.branch ?? r.state.head?.slice(0, 8), detail: r.root, repo: r })),
			{ placeHolder },
		);
		if (item) {
			this.lastActive = item.repo;
		}
		return item?.repo;
	}

	dispose(): void {
		this.debouncer.dispose();
		for (const r of [...this.repos]) {
			this.untrack(r);
		}
		this.disposables.forEach((d) => d.dispose());
		this.onDidChangeRepositoriesEmitter.dispose();
		this.onDidChangeStateEmitter.dispose();
		this.onDidChangeRefsEmitter.dispose();
	}
}

