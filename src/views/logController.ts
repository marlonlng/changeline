import * as vscode from 'vscode';
import { commitFileTarget, openDiff, revisionTarget } from '../diff';
import type { LogQuery, Repository } from '../git/repository';
import { services } from '../services';
import type { LineChange } from '../shared/lineChanges';
import type { CommitInfo, FileChange } from '../shared/types';
import { isBinary } from '../shared/diff';
import { mergeByDate } from '../shared/logMerge';
import { parseFilterDate } from '../git/logIndexes';
import { issueRules } from '../issueLinks';
import { config, escapeRegex, shortHash } from '../util';
import { DialogOverlay, DialogSurface, withDialogOrigin } from '../webviews/dialogOverlay';
import { renderWebviewHtml, RpcChannel, webviewOptions } from '../webviews/host';

export interface LogFilters {
	branches?: string[];
	users?: string[];
	since?: string;
	until?: string;
	dateLabel?: string;
	paths?: string[];
	/** Repositories shown when the log shows all repositories (JetBrains' roots in the Paths filter). */
	roots?: string[];
	text?: string;
	regex?: boolean;
	matchCase?: boolean;
}

export interface LogScope {
	kind: 'log' | 'history';
	repoRoot?: string;
	path?: string;
	lineRange?: { start: number; end: number };
	revisions?: string[];
	title?: string;
	filters?: LogFilters;
}

const FAVORITES_KEY = 'changeline.favoriteBranches';
const RECENT_SEARCHES_KEY = 'changeline.log.recentSearches';

export function favoriteBranches(repo: Repository): string[] {
	const all = services().context.workspaceState.get<Record<string, string[]>>(FAVORITES_KEY, {});
	return all[repo.root] ?? ['main', 'master'];
}

export async function toggleFavoriteBranch(repo: Repository, name: string): Promise<void> {
	const st = services().context.workspaceState;
	const all = st.get<Record<string, string[]>>(FAVORITES_KEY, {});
	const list = new Set(all[repo.root] ?? ['main', 'master']);
	if (list.has(name)) {
		list.delete(name);
	} else {
		list.add(name);
	}
	all[repo.root] = [...list];
	await st.update(FAVORITES_KEY, all);
	LogController.refreshAll(repo);
}

const PREVIEW_LIMIT = 2_000_000;

/** repoRoot of a log that shows all repositories of the workspace, like JetBrains' multi-root log. */
export const ALL_REPOS = '*';


export class LogController implements vscode.Disposable {
	private static registry = new Map<string, LogController>();
	private static lastFocused?: LogController;
	private static counter = 0;

	readonly id: string;
	readonly dialogs: DialogOverlay;
	private rpc: RpcChannel;
	private disposables: vscode.Disposable[] = [];
	selection: string[] = [];
	private readonly checkCache = new Map<string, { state: string; url?: string; at: number }>();
	private selectionCommits: CommitInfo[] = [];
	repoRoot?: string;
	/** The filters of the last load, for a new log tab opened with + (JetBrains copies the current filters). */
	currentFilters?: LogFilters;
	private focusRoot?: string;
	private resolveReady!: () => void;
	readonly ready = new Promise<void>((r) => (this.resolveReady = r));

	static get(id?: string): LogController | undefined {
		return (id && LogController.registry.get(id)) || LogController.lastFocused;
	}

	static refreshAll(repo?: Repository): void {
		for (const c of LogController.registry.values()) {
			if (!repo || c.repoRoot === repo.root || c.repoRoot === ALL_REPOS) {
				c.rpc.emit('refresh');
			}
		}
	}

	constructor(private readonly webview: vscode.Webview, readonly scope: LogScope, surface: DialogSurface) {
		this.id = `log-${++LogController.counter}`;
		this.repoRoot = scope.repoRoot ?? (scope.kind === 'log' && services().repos.repositories.length > 1 ? ALL_REPOS : services().repos.current()?.root);
		LogController.registry.set(this.id, this);
		LogController.lastFocused = this;
		this.dialogs = new DialogOverlay((name, data) => this.rpc.emit(name, data), surface);
		this.rpc = new RpcChannel(webview, { ...this.handlers(), ...this.dialogs.handlers() }, (fn) => withDialogOrigin(this.dialogs, fn));
		const s = services();
		this.disposables.push(
			s.repos.onDidChangeRefs((repo) => {
				if (repo.root === this.repoRoot || this.allRepos) {
					this.rpc.emit('refresh');
				}
			}),
			s.repos.onDidChangeRepositories(() => {
				if (this.allRepos && s.repos.repositories.length < 2) {
					this.repoRoot = s.repos.current()?.root;
				}
				if (!this.repoRoot || (!this.allRepos && !s.repos.getByRoot(this.repoRoot))) {
					this.repoRoot = s.repos.current()?.root;
				}
				this.rpc.emit('repos', this.reposInfo());
			}),
		);
	}

	get allRepos(): boolean {
		return this.repoRoot === ALL_REPOS;
	}

	/** The repository the log works on; with all repositories shown, the one of the selected commit. */
	get repo(): Repository | undefined {
		const s = services();
		if (this.allRepos) {
			return (this.focusRoot && s.repos.getByRoot(this.focusRoot)) || s.repos.current() || s.repos.repositories[0];
		}
		return this.repoRoot ? s.repos.getByRoot(this.repoRoot) : undefined;
	}

	private repoFor(root?: string): Repository | undefined {
		return root ? services().repos.getByRoot(root) : this.repo;
	}

	markFocused(): void {
		LogController.lastFocused = this;
	}

	/** Commits currently selected in the webview (newest first). */
	get selectedCommits(): CommitInfo[] {
		return this.selectionCommits;
	}

	/** Sets the selection like the webview does (newest first). */
	setSelection(commits: CommitInfo[]): void {
		this.selection = commits.map((c) => c.hash);
		this.selectionCommits = commits;
		if (commits[0]?.root) {
			this.focusRoot = commits[0].root;
		}
		LogController.lastFocused = this;
	}

	selectCommit(hash: string): void {
		this.rpc.emit('select', { hash });
	}

	setFilters(filters: LogFilters): void {
		this.rpc.emit('filters', filters);
	}

	refresh(): void {
		this.rpc.emit('refresh');
	}

	private reposInfo() {
		return {
			repos: services().repos.repositories.map((r) => ({ root: r.root, name: r.name })),
			repoRoot: this.repoRoot,
		};
	}

	private async refsPayload(repo: Repository) {
		const st = repo.state;
		const all = this.allRepos ? services().repos.repositories : [repo];
		const seen = new Set<string>();
		const refs = all.flatMap((r) =>
			r.refs.filter((ref) => {
				const key = `${ref.type}:${ref.shortName}:${ref.hash}`;
				const fresh = !seen.has(key);
				seen.add(key);
				return fresh;
			}),
		);
		const email = (await repo.getUser().catch(() => ({ email: undefined }))).email?.toLowerCase();
		const authors = email ? (await repo.run(['for-each-ref', '--format=%(refname:short)%00%(authoremail)', 'refs/heads', 'refs/remotes']).catch(() => undefined))?.stdout ?? '' : '';
		const mine = authors
			.split('\n')
			.map((l) => l.split('\0'))
			.filter(([, mail]) => mail && mail.replace(/[<>]/g, '').toLowerCase() === email)
			.map(([name]) => name);
		return {
			refs,
			head: st.head,
			branch: st.branch,
			detached: st.detached,
			favorites: favoriteBranches(repo),
			mine,
			clickAction: config<'navigate' | 'filter'>('log.branchClickAction', 'navigate'),
		};
	}

	/**
	 * The filtered log from the log index (text, user and date filters, with or without branches): the same commits as
	 * git log, with the graph of the matching commits. Undefined when the index is not ready or cannot answer.
	 */
	/**
	 * History for Selection: the change of the selected lines in a commit (the hunk of `git log -L` for that commit), so
	 * the diff opens at it like JetBrains shows how the selection changed.
	 */
	private async selectionChange(repo: Repository, hash: string): Promise<LineChange | undefined> {
		const range = this.scope.lineRange;
		if (!range || !this.scope.path) {
			return undefined;
		}
		const out = await repo.run(['log', '-1', '--format=', `-L${range.start},${range.end}:${this.scope.path}`, hash]).catch(() => undefined);
		const m = out && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/m.exec(out.stdout);
		if (!m) {
			return undefined;
		}
		const oldStart = Number(m[1]);
		const oldCount = m[2] === undefined ? 1 : Number(m[2]);
		const newStart = Number(m[3]);
		const newCount = m[4] === undefined ? 1 : Number(m[4]);
		return { originalStartLineNumber: oldStart, originalEndLineNumber: oldStart + Math.max(0, oldCount - 1), modifiedStartLineNumber: newStart, modifiedEndLineNumber: newCount ? newStart + newCount - 1 : 0 };
	}

	private async fromIndex(repo: Repository, q: LogQuery, filters: LogFilters): Promise<{ commits: CommitInfo[]; hasMore: boolean; filteredGraph: true } | undefined> {
		if (!(q.text || q.authors?.length || q.since || q.until) || q.paths?.length || q.follow || q.lineRange || q.firstParent || q.order === 'topo' || this.scope.kind === 'history') {
			return undefined;
		}
		const index = services().logIndexes?.ready(repo);
		const since = parseFilterDate(q.since);
		const until = parseFilterDate(q.until);
		if (!index || since === null || until === null || q.revisions?.some((r) => r.includes('..'))) {
			return undefined;
		}
		let reachableFrom: string[] | undefined;
		if (q.revisions?.length) {
			const tips = await Promise.all(q.revisions.map((r) => repo.revParse(`${r}^{commit}`).catch(() => undefined)));
			if (tips.some((t) => !t || !index.has(t))) {
				return undefined;
			}
			reachableFrom = tips as string[];
		}
		let matching;
		try {
			matching = index.filter({ text: q.text, regex: q.regex, matchCase: q.matchCase, users: filters.users, since, until, reachableFrom, noMerges: q.noMerges });
		} catch {
			return undefined;
		}
		const skip = q.skip ?? 0;
		const limit = q.limit ?? 500;
		const parents = index.visibleParents(matching);
		const commits = matching.slice(skip, skip + limit).map((c) => ({
			hash: c.hash,
			parents: parents.get(c.hash) ?? [],
			author: c.author,
			authorEmail: c.authorEmail,
			authorDate: c.authorDate,
			committer: c.committer,
			committerEmail: c.committerEmail,
			commitDate: c.commitDate,
			subject: c.subject,
		}));
		return { commits, hasMore: matching.length > skip + limit, filteredGraph: true };
	}

	private query(filters: LogFilters, skip: number, limit: number, order?: 'date' | 'topo', graph: { firstParent?: boolean; noMerges?: boolean } = {}): LogQuery {
		const q: LogQuery = { skip, limit, order: order ?? config<'date' | 'topo'>('log.order', 'date'), firstParent: graph.firstParent, noMerges: graph.noMerges };
		if (this.scope.revisions) {
			q.revisions = this.scope.revisions;
		} else if (filters.branches && filters.branches.length) {
			q.revisions = filters.branches;
		}
		if (this.scope.kind === 'history' && this.scope.path) {
			if (this.scope.lineRange) {
				q.lineRange = { ...this.scope.lineRange, path: this.scope.path };
			} else {
				q.paths = [this.scope.path];
				q.follow = !filters.paths?.length;
			}
			if (!filters.branches?.length && !this.scope.revisions) {
				q.revisions = ['HEAD'];
			}
		} else if (filters.paths && filters.paths.length) {
			q.paths = filters.paths;
		}
		if (filters.users && filters.users.length) {
			q.authors = filters.users.map((u) => escapeRegex(u));
		}
		if (filters.text && !/^[0-9a-f]{7,40}$/i.test(filters.text.trim())) {
			q.text = filters.text;
			q.regex = filters.regex;
			q.matchCase = filters.matchCase;
		}
		q.since = filters.since;
		q.until = filters.until;
		return q;
	}

	private handlers() {
		return {
			init: async () => {
				setTimeout(() => this.resolveReady(), 0);
				const repo = this.repo;
				const user = repo ? await repo.getUser() : {};
				return {
					id: this.id,
					scope: this.scope,
					...this.reposInfo(),
					user,
					...(repo ? await this.refsPayload(repo) : { refs: [] }),
					settings: {
						dateFormat: config('log.dateFormat', 'relative'),
						pageSize: config('log.pageSize', 1000),
						showHash: config('log.showHashColumn', false),
						order: config<'date' | 'topo'>('log.order', 'date'),
					},
					issueRules: await issueRules(repo),
					signatures: config('log.showSignatures', true),
					recentSearches: services().context.globalState.get<string[]>(RECENT_SEARCHES_KEY, []),
					checks: config('log.showChecks', true) && !!repo && !!(await import('../hosting/detect')).detectHosting(await repo.getRemotes(), (await import('../hosting/service')).knownHosts().github, (await import('../hosting/service')).knownHosts().gitlab),
				};
			},
			rememberSearch: async (p: { text: string }) => {
				const state = services().context.globalState;
				const list = [p.text, ...state.get<string[]>(RECENT_SEARCHES_KEY, []).filter((x) => x !== p.text && !p.text.startsWith(x))].slice(0, 10);
				await state.update(RECENT_SEARCHES_KEY, list);
				return list;
			},
			clearSearches: async () => {
				await services().context.globalState.update(RECENT_SEARCHES_KEY, []);
				return [];
			},
			refs: async () => {
				const repo = this.repo;
				return repo ? this.refsPayload(repo) : { refs: [] };
			},
			setRepo: async (p: { root: string }) => {
				this.repoRoot = p.root;
				const repo = this.repo;
				if (repo && !this.allRepos) {
					services().repos.setLastActive(repo);
				}
				return repo ? this.refsPayload(repo) : { refs: [] };
			},
			load: async (p: { filters: LogFilters; skip: number; limit: number; order?: 'date' | 'topo'; firstParent?: boolean; noMerges?: boolean; skipByRoot?: Record<string, number> }) => {
				this.currentFilters = p.filters;
				if (this.allRepos) {
					const repos = services().repos.repositories.filter((r) => !p.filters.roots?.length || p.filters.roots.includes(r.root));
					const lists = await Promise.all(
						repos.map(async (r) => (await r.log(this.query(p.filters, p.skipByRoot?.[r.root] ?? 0, p.limit, p.order, p)).catch(() => [])).map((c) => ({ ...c, root: r.root }))),
					);
					const commits = mergeByDate(lists, p.limit);
					return { commits, hasMore: lists.some((l) => l.length >= p.limit) || commits.length >= p.limit };
				}
				const repo = this.repo;
				if (!repo) {
					return { commits: [], hasMore: false };
				}
				const q = this.query(p.filters, p.skip, p.limit, p.order, p);
				const indexed = await this.fromIndex(repo, q, p.filters);
				if (indexed) {
					return indexed;
				}
				let commits: CommitInfo[] = await repo.log(q);
				const text = p.filters.text?.trim();
				if (p.skip === 0 && text && /^[0-9a-f]{7,40}$/i.test(text)) {
					const hash = await repo.revParse(text);
					const byText = await repo.log({ ...q, text, regex: false, matchCase: false, paths: q.paths });
					commits = byText;
					if (hash && !commits.some((c) => c.hash === hash)) {
						try {
							commits.unshift(await repo.getCommit(hash));
						} catch {
						}
					}
				}
				if (q.follow || q.lineRange) {
					commits = commits.map((c, i) => ({ ...c, parents: commits[i + 1] ? [commits[i + 1].hash] : [] }));
				}
				if (q.follow && this.scope.path) {
					const scopePath = this.scope.path;
					const history = await repo.fileHistory(scopePath, { skip: p.skip, limit: p.limit }).catch(() => []);
					const paths = new Map(history.map((h) => [h.hash, h.files[0]?.path ?? scopePath]));
					commits = commits.map((c) => ({ ...c, path: paths.get(c.hash) }));
				}
				return { commits, hasMore: commits.length >= p.limit };
			},
			details: async (p: { hashes: string[]; parentIndex?: number; root?: string }) => {
				const repo = this.repoFor(p.root);
				if (!repo || !p.hashes.length) {
					return undefined;
				}
				const commits = await Promise.all(p.hashes.slice(0, 50).map((h) => repo.getCommit(h)));
				let files: FileChange[];
				let groups: { parent: string; files: (FileChange & { parent: number })[] }[] | undefined;
				const c = commits[0];
				const parentIndex = p.parentIndex ?? -1;
				if (commits.length === 1 && c.parents.length > 1 && parentIndex === -1) {
					files = await repo.getMergeFiles(c.hash);
				} else if (commits.length === 1 && c.parents.length > 1 && parentIndex === -2) {
					groups = await Promise.all(c.parents.map(async (parent, i) => ({ parent, files: (await repo.getCommitFiles(c.hash, c.parents, i)).map((f) => ({ ...f, parent: i })) })));
					files = groups.flatMap((g) => g.files);
				} else if (commits.length === 1) {
					files = await repo.getCommitFiles(c.hash, c.parents, Math.max(0, parentIndex));
				} else {
					const oldest = commits[commits.length - 1];
					const newest = commits[0];
					files = oldest.parents.length
						? await repo.diffFiles(oldest.parents[0], newest.hash)
						: await repo.getCommitFiles(newest.hash, []);
				}
				return { commits, files, groups, root: repo.root };
			},
			verify: async (p: { hash: string; root?: string }) => {
				const repo = this.repoFor(p.root);
				if (!repo) {
					return {};
				}
				const sig = (await repo.run(['log', '-1', '--format=%G?%x00%GS', p.hash]).catch(() => undefined))?.stdout.trim().split('\0');
				let checks: { state: string; total?: number; url?: string } | undefined;
				if (config('log.showChecks', true)) {
					const { hostingFor } = await import('../hosting/service');
					const hosting = await hostingFor(repo, false).catch(() => undefined);
					checks = hosting ? await hosting.provider.commitChecks(p.hash).catch(() => undefined) : undefined;
				}
				return { signature: sig && sig[0] ? { status: sig[0], signer: sig[1] ?? '' } : undefined, checks };
			},
			signatures: async (p: { hashes: string[]; root?: string }) => {
				const repo = this.repoFor(p.root);
				const out: Record<string, { status: string; signer: string }> = {};
				if (!repo || !config('log.showSignatures', true) || !p.hashes.length) {
					return out;
				}
				const r = await repo.run(['log', '--no-walk=unsorted', '--format=%H%x00%G?%x00%GS', ...p.hashes.slice(0, 100)]).catch(() => undefined);
				for (const line of r?.stdout.split('\n') ?? []) {
					const [hash, status, signer] = line.split('\0');
					if (hash && status) {
						out[hash] = { status, signer: signer ?? '' };
					}
				}
				return out;
			},
			checks: async (p: { hashes: string[]; root?: string }) => {
				const repo = this.repoFor(p.root);
				const out: Record<string, { state: string; url?: string }> = {};
				if (!repo || !config('log.showChecks', true)) {
					return out;
				}
				const { hostingFor } = await import('../hosting/service');
				const hosting = await hostingFor(repo, false).catch(() => undefined);
				if (!hosting) {
					return out;
				}
				for (const hash of p.hashes.slice(0, 40)) {
					let entry = this.checkCache.get(hash);
					if (!entry || (entry.state === 'pending' && Date.now() - entry.at > 60_000)) {
						const c = await hosting.provider.commitChecks(hash).catch(() => ({ state: 'none' as const, url: undefined }));
						entry = { state: c.state, url: c.url, at: Date.now() };
						this.checkCache.set(hash, entry);
					}
					out[hash] = { state: entry.state, url: entry.url };
				}
				return out;
			},
			selectHash: async (p: { hash: string; root?: string }) => {
				const repo = this.repoFor(p.root);
				const hash = repo && (await repo.revParse(`${p.hash}^{commit}`).catch(() => undefined));
				if (hash) {
					this.selectCommit(hash);
				}
			},
			containing: async (p: { hash: string; root?: string }) => {
				const repo = this.repoFor(p.root);
				if (!repo) {
					return { branches: [], tags: [] };
				}
				const [branches, tags] = await Promise.all([repo.getBranchesContaining(p.hash), repo.getTagsContaining(p.hash)]);
				return { branches, tags };
			},
			selection: (p: { hashes: string[]; commits: CommitInfo[] }) => {
				this.setSelection(p.commits);
				this.selection = p.hashes;
			},
			pickBranches: async (p: { current?: string[] }) => this.pickBranches(p.current ?? []),
			pickUsers: async (p: { current?: string[]; authors: string[] }) => this.pickUsers(p.current ?? [], p.authors),
			pickDate: async () => this.pickDate(),
			pickPaths: async (p: { current?: string[] }) => this.pickPaths(p.current ?? []),
			pickRoots: async (p: { current?: string[] }) => {
				const picks = await vscode.window.showQuickPick(
					services().repos.repositories.map((r) => ({ label: r.name, description: r.root, picked: !p.current?.length || p.current.includes(r.root), root: r.root })),
					{ canPickMany: true, title: vscode.l10n.t('Roots'), placeHolder: vscode.l10n.t('Repositories shown in the log') },
				);
				if (!picks?.length) {
					return undefined;
				}
				return picks.length === services().repos.repositories.length ? [] : picks.map((x) => x.root);
			},
			openDiff: async (p: { hashes: string[]; path: string; files: FileChange[]; parentIndex?: number; root?: string }) => {
				const repo = this.repoFor(p.root);
				if (!repo) {
					return;
				}
				const commits = await Promise.all(p.hashes.map((h) => repo.getCommit(h)));
				const index = Math.max(0, p.files.findIndex((f) => f.path === p.path));
				if (commits.length === 1) {
					await openDiff({ targets: p.files.map((f) => commitFileTarget(repo, commits[0], f, Math.max(0, p.parentIndex ?? 0))), index });
				} else {
					const oldest = commits[commits.length - 1];
					const base = oldest.parents[0] ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
					await openDiff({ targets: p.files.map((f) => revisionTarget(repo, base, commits[0].hash, f)), index });
				}
			},
			notCherryPicked: async (p: { branch: string }) => {
				const repo = this.repo;
				if (!repo) {
					return [];
				}
				const out = await repo.run(['cherry', 'HEAD', p.branch]).catch(() => ({ stdout: '' }));
				return out.stdout.split('\n').filter((l) => l.startsWith('+ ')).map((l) => l.slice(2).trim());
			},
			openUrl: (p: { url: string }) => {
				if (/^https?:\/\//i.test(p.url) || /^mailto:[^\s/]+@[^\s/]+$/i.test(p.url)) {
					void vscode.env.openExternal(vscode.Uri.parse(p.url));
				}
			},
			fileDiff: async (p: { hashes: string[]; path: string; origPath?: string; status: string; parentIndex?: number; root?: string }) => {
				const repo = this.repoFor(p.root);
				if (!repo || !p.hashes.length) {
					return undefined;
				}
				const commits = await Promise.all(p.hashes.map((h) => repo.getCommit(h)));
				const newest = commits[0];
				const base = commits.length === 1 ? newest.parents[Math.min(Math.max(0, p.parentIndex ?? 0), Math.max(0, newest.parents.length - 1))] : commits[commits.length - 1].parents[0];
				const [left, right] = await Promise.all([
					base && p.status !== 'A' ? repo.getContentOrEmpty(base, p.origPath ?? p.path) : undefined,
					p.status !== 'D' ? repo.getContentOrEmpty(newest.hash, p.path) : undefined,
				]);
				const binary = [left, right].some((b) => !!b && (isBinary(b) || b.length > PREVIEW_LIMIT));
				const text = (b: Buffer | undefined) => (b && !binary ? b.toString('utf8') : null);
				return { path: p.path, left: text(left), right: text(right), leftTitle: base ? shortHash(base) : vscode.l10n.t('Empty'), rightTitle: shortHash(newest.hash), binary };
			},
			openCommitDiffForPath: async (p: { hash: string; path?: string }) => {
				const repo = this.repo;
				const path = p.path ?? this.scope.path;
				if (!repo || !path) {
					return;
				}
				const commit = await repo.getCommit(p.hash);
				const files = await repo.getCommitFiles(commit.hash, commit.parents);
				const file = files.find((f) => f.path === path || f.origPath === path) ?? files.find((f) => f.path === this.scope.path || f.origPath === this.scope.path) ?? files[0];
				if (file) {
					await openDiff({ targets: [commitFileTarget(repo, commit, file)], index: 0, focus: this.scope.lineRange ? await this.selectionChange(repo, commit.hash) : undefined });
				}
			},
			openFile: async (p: { hash?: string; path: string }) => {
				const repo = this.repo;
				if (!repo) {
					return;
				}
				const { toGitUri } = await import('../content');
				const uri = p.hash ? toGitUri(repo, p.hash, p.path) : vscode.Uri.file(repo.absolutePath(p.path));
				await vscode.window.showTextDocument(uri, { preview: true });
			},
			branchClick: async (p: { ref: string }) => {
				const repos = this.allRepos ? [this.repo, ...services().repos.repositories] : [this.repo];
				for (const repo of repos) {
					const hash = repo && (await repo.revParse(p.ref));
					if (hash) {
						return hash;
					}
				}
				return undefined;
			},
			command: (p: { command: string; args?: unknown[] }) => {
				if (!/^changeline\./.test(p.command)) {
					throw new Error(vscode.l10n.t('Command {0} is not allowed', p.command));
				}
				return vscode.commands.executeCommand(p.command, ...(p.args ?? []));
			},
			focus: () => {
				LogController.lastFocused = this;
			},
			goTo: () => this.goToReference(),
		};
	}

	/** JetBrains' "Go to Hash/Branch/Tag" (⌘F in the log): a branch, tag or typed hash, selected in the log. */
	private async goToReference(): Promise<void> {
		const repo = this.repo;
		if (!repo) {
			return;
		}
		const refs = await repo.getRefs();
		const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { ref?: string }>();
		qp.title = vscode.l10n.t('Go to Hash / Branch / Tag');
		qp.placeholder = vscode.l10n.t('Enter a hash or the name of a branch or tag');
		const base = refs.map((r) => ({ label: `${r.type === 'tag' ? '$(tag)' : r.type === 'remote' ? '$(cloud)' : '$(git-branch)'} ${r.shortName}`, ref: r.type === 'tag' ? `refs/tags/${r.shortName}` : r.shortName }));
		qp.items = base;
		qp.onDidChangeValue((v) => {
			qp.items = /^[0-9a-f]{4,40}$/i.test(v.trim()) ? [{ label: `$(git-commit) ${v.trim()}`, ref: v.trim(), alwaysShow: true }, ...base] : base;
		});
		const picked = await new Promise<string | undefined>((resolve) => {
			qp.onDidAccept(() => {
				resolve(qp.selectedItems[0]?.ref ?? (qp.value.trim() || undefined));
				qp.hide();
			});
			qp.onDidHide(() => resolve(undefined));
			qp.show();
		});
		qp.dispose();
		const hash = picked && (await repo.revParse(`${picked}^{commit}`).catch(() => undefined));
		if (hash) {
			this.selectCommit(hash);
		} else if (picked) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Cannot find {0} in {1}.', picked, repo.name));
		}
	}

	private async pickBranches(current: string[]): Promise<string[] | undefined> {
		const repo = this.repo;
		if (!repo) {
			return undefined;
		}
		const refs = repo.refs;
		const favorites = favoriteBranches(repo).filter((f) => refs.some((r) => r.shortName === f));
		const items: (vscode.QuickPickItem & { ref?: string; refs?: string[] })[] = [
			{ label: 'HEAD', description: vscode.l10n.t('Current branch'), ref: 'HEAD', picked: current.includes('HEAD') },
			...(favorites.length ? [{ label: vscode.l10n.t('Favorite branches'), description: favorites.join(', '), refs: favorites, iconPath: new vscode.ThemeIcon('star-full') }] : []),
			{ label: vscode.l10n.t('Local'), kind: vscode.QuickPickItemKind.Separator },
			...refs.filter((r) => r.type === 'head').map((r) => ({ label: r.shortName, description: r.current ? 'current' : undefined, ref: r.shortName, picked: current.includes(r.shortName), iconPath: new vscode.ThemeIcon('git-branch') })),
			{ label: vscode.l10n.t('Remote'), kind: vscode.QuickPickItemKind.Separator },
			...refs.filter((r) => r.type === 'remote').map((r) => ({ label: r.shortName, ref: r.shortName, picked: current.includes(r.shortName), iconPath: new vscode.ThemeIcon('cloud') })),
			{ label: vscode.l10n.t('Tags'), kind: vscode.QuickPickItemKind.Separator },
			...refs.filter((r) => r.type === 'tag').map((r) => ({ label: r.shortName, ref: `refs/tags/${r.shortName}`, picked: current.includes(`refs/tags/${r.shortName}`), iconPath: new vscode.ThemeIcon('tag') })),
		];
		const qp = vscode.window.createQuickPick<(typeof items)[number]>();
		qp.canSelectMany = true;
		qp.matchOnDescription = true;
		qp.placeholder = vscode.l10n.t('Filter log by branches (none selected = all); type a range like main..feature');
		const typedRanges = current.filter((c) => c.includes('..')).map((c) => ({ label: c, description: vscode.l10n.t('range'), ref: c, picked: true }));
		qp.items = [...typedRanges, ...items];
		qp.selectedItems = qp.items.filter((i) => i.picked);
		qp.onDidChangeValue((v) => {
			const typed = v.trim();
			const selected = qp.selectedItems;
			qp.items = typed && !items.some((i) => i.ref === typed) ? [{ label: typed, description: typed.includes('..') ? vscode.l10n.t('range') : vscode.l10n.t('revision'), ref: typed, alwaysShow: true }, ...typedRanges, ...items] : [...typedRanges, ...items];
			qp.selectedItems = qp.items.filter((i) => selected.some((s) => s.ref === i.ref && s.label === i.label));
		});
		const picked = await new Promise<readonly (typeof items)[number][] | undefined>((resolve) => {
			qp.onDidAccept(() => {
				resolve(qp.selectedItems);
				qp.hide();
			});
			qp.onDidHide(() => resolve(undefined));
			qp.show();
		});
		qp.dispose();
		if (!picked) {
			return undefined;
		}
		return [...new Set(picked.flatMap((p) => p.refs ?? (p.ref ? [p.ref] : [])))];
	}

	private async pickUsers(current: string[], authors: string[]): Promise<string[] | undefined> {
		const repo = this.repo;
		const me = repo ? (await repo.getUser()).name : undefined;
		const names = [...new Set(authors)].sort((a, b) => a.localeCompare(b));
		const items: vscode.QuickPickItem[] = [];
		if (me) {
			items.push({ label: me, description: 'me', picked: current.includes(me) });
		}
		for (const n of names) {
			if (n !== me) {
				items.push({ label: n, picked: current.includes(n) });
			}
		}
		const picked = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: vscode.l10n.t('Filter log by users (none selected = all)') });
		return picked ? picked.map((p) => p.label) : undefined;
	}

	private async pickDate(): Promise<{ since?: string; until?: string; label?: string } | undefined> {
		const choice = await vscode.window.showQuickPick(
			[
				{ label: vscode.l10n.t('All'), value: {} },
				{ label: vscode.l10n.t('Last 24 hours'), value: { since: '24 hours ago', label: vscode.l10n.t('Last 24 hours') } },
				{ label: vscode.l10n.t('Last 7 days'), value: { since: '7 days ago', label: vscode.l10n.t('Last 7 days') } },
				{ label: vscode.l10n.t('Last 30 days'), value: { since: '30 days ago', label: vscode.l10n.t('Last 30 days') } },
				{ label: vscode.l10n.t('Last year'), value: { since: '1 year ago', label: vscode.l10n.t('Last year') } },
				{ label: vscode.l10n.t('Select...'), value: undefined },
			],
			{ placeHolder: vscode.l10n.t('Filter log by date') },
		);
		if (!choice) {
			return undefined;
		}
		if (choice.value) {
			return choice.value;
		}
		const since = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Since (e.g. 2024-01-31 or "2 weeks ago"), leave empty for no lower bound') });
		if (since === undefined) {
			return undefined;
		}
		const until = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Until (e.g. 2024-02-28), leave empty for no upper bound') });
		if (until === undefined) {
			return undefined;
		}
		return { since: since || undefined, until: until || undefined, label: [since && `after ${since}`, until && `before ${until}`].filter(Boolean).join(', ') || undefined };
	}

	private async pickPaths(current: string[]): Promise<string[] | undefined> {
		const repo = this.repo;
		if (!repo) {
			return undefined;
		}
		const choice = await vscode.window.showQuickPick(
			[
				{ label: vscode.l10n.t('$(folder-opened) Select Folders or Files...'), id: 'browse' },
				{ label: vscode.l10n.t('$(edit) Enter Paths...'), id: 'enter' },
				...(current.length ? [{ label: vscode.l10n.t('$(clear-all) Clear Paths Filter'), id: 'clear' }] : []),
			],
			{ placeHolder: current.length ? vscode.l10n.t('Current: {0}', current.join(', ')) : vscode.l10n.t('Filter log by paths') },
		);
		if (!choice) {
			return undefined;
		}
		if (choice.id === 'clear') {
			return [];
		}
		if (choice.id === 'enter') {
			const value = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Repository relative paths, separated by commas'), value: current.join(', ') });
			return value === undefined ? undefined : value.split(',').map((s) => s.trim()).filter(Boolean);
		}
		const uris = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, canSelectMany: true, defaultUri: vscode.Uri.file(repo.root) });
		return uris ? uris.map((u) => repo.relativePath(u.fsPath) || '.') : undefined;
	}

	dispose(): void {
		LogController.registry.delete(this.id);
		if (LogController.lastFocused === this) {
			LogController.lastFocused = [...LogController.registry.values()][0];
		}
		this.dialogs.dispose();
		this.rpc.dispose();
		this.disposables.forEach((d) => d.dispose());
	}
}

export class LogViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	static readonly viewId = 'changeline.log';
	private controller?: LogController;
	private view?: vscode.WebviewView;
	private pending: ((c: LogController) => void)[] = [];

	constructor(private readonly extensionUri: vscode.Uri) {}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = webviewOptions(this.extensionUri);
		this.controller?.dispose();
		this.controller = new LogController(view.webview, { kind: 'log' }, { visible: () => view.visible, reveal: () => view.show(false) });
		view.webview.html = renderWebviewHtml(view.webview, this.extensionUri, 'log', { title: vscode.l10n.t('Log') });
		view.onDidChangeVisibility(() => {
			if (view.visible) {
				this.controller?.markFocused();
			}
		});
		view.onDidDispose(() => {
			this.controller?.dispose();
			this.controller = undefined;
			this.view = undefined;
		});
		const c = this.controller;
		const pending = this.pending;
		this.pending = [];
		void c.ready.then(() => pending.forEach((fn) => fn(c)));
	}

	/** Reveals the log and runs `fn` once it is ready. */
	async show(fn?: (c: LogController) => void): Promise<void> {
		if (this.view && this.controller) {
			this.view.show(false);
			this.controller.markFocused();
			if (fn) {
				const c = this.controller;
				void c.ready.then(() => fn(c));
			}
			return;
		}
		if (fn) {
			this.pending.push(fn);
		}
		await vscode.commands.executeCommand('changeline.log.focus');
	}

	get current(): LogController | undefined {
		return this.controller;
	}

	dispose(): void {
		this.controller?.dispose();
	}
}

