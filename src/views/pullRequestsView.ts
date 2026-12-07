import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { checkoutRef, checkoutRemoteBranch } from '../commands/branches';
import { commitFileTarget, DiffTarget, openDiff, ReviewComment, revisionTarget } from '../diff';
import type { Repository } from '../git/repository';
import type { HostingTarget } from '../hosting/detect';
import { fetchPullRequest, forgetHosting, Hosting, hostingFor, hostingTargets, knownHosts, providerFor, setToken } from '../hosting/service';
import type { HostingProvider, LineCommentParams, PrDetails, PrQuery, PrState, PrTimelineItem, PullRequest, ReviewVerdict } from '../hosting/types';
import { globalValue, setGlobalValue } from '../globalState';
import { services } from '../services';
import type { FileChange } from '../shared/types';
import { filterMentions, mergeMentions, MentionUser } from '../shared/mentions';
import { config, errorMessage, plural, samePath, showError } from '../util';
import { ComparePanel } from '../webviews/comparePanel';
import { showDialog } from '../webviews/dialogPanel';
import { PrEditorComments } from './prEditorComments';
import { PrReviewMode } from './prReviewMode';
import { renderWebviewHtml, RpcChannel, webviewOptions } from '../webviews/host';

function reviewComments(details: PrDetails, path: string, pending: LineCommentParams[] = [], me = ''): ReviewComment[] {
	const posted = details.timeline
		.filter((t): t is PrTimelineItem & { path: string; line: number } => t.kind === 'reviewComment' && t.path === path && typeof t.line === 'number')
		.map((t) => ({ id: t.id, author: t.author?.login ?? '', createdAt: t.createdAt, body: t.body ?? '', line: t.line, side: t.side ?? 'RIGHT', inReplyTo: t.inReplyTo, thread: t.thread, resolved: t.resolved, startLine: t.startLine, own: !!me && t.author?.login === me, reactions: t.reactions }));
	const drafts = pending
		.map((c, i) => ({ c, i }))
		.filter(({ c }) => c.path === path)
		.map(({ c, i }) => ({ id: `pending-${i}`, author: me, createdAt: new Date().toISOString(), body: c.body, line: c.line, side: c.side, thread: `pending-${i}`, pending: true }));
	return [...posted, ...drafts];
}

/** Text of the first ```suggestion block of a review comment, or undefined when it has none. */
export function suggestionText(body: string): string | undefined {
	const m = /```suggestion[^\n]*\r?\n([\s\S]*?)```/.exec(body);
	return m ? m[1] : undefined;
}

const OPEN_REVIEW_KEY = 'changeline.pullRequests.openOnStart';

export class PullRequestsView implements vscode.WebviewViewProvider, vscode.Disposable {
	static readonly viewId = 'changeline.pullRequests';
	private view?: vscode.WebviewView;
	private unseen = new Set<number>();
	private rpc?: RpcChannel;
	private repoRoot?: string;
	private details = new Map<number, PrDetails>();
	private me = '';
	readonly editorComments = new PrEditorComments();
	readonly reviewMode = new PrReviewMode();

	constructor(private readonly extensionUri: vscode.Uri) {}

	private key(kind: string, n: number): string {
		return `changeline.pr.${kind}:${this.repo?.root ?? ''}#${n}`;
	}

	/** Comments collected for the review of a request (JetBrains: Start Review), kept until submitted or discarded. */
	pending(n: number): LineCommentParams[] {
		return services().context.workspaceState.get<LineCommentParams[]>(this.key('pending', n), []);
	}

	private async setPending(n: number, list: LineCommentParams[]): Promise<void> {
		await services().context.workspaceState.update(this.key('pending', n), list.length ? list : undefined);
	}

	private localViewed(n: number): string[] {
		return services().context.workspaceState.get<string[]>(this.key('viewed', n), []);
	}

	/**
	 * Like JetBrains for GitLab: a file marked as viewed (kept in the workspace) is unmarked when a later commit of the
	 * request changes it.
	 */
	private async resetChangedViewed(n: number, provider: HostingProvider, headSha: string): Promise<void> {
		const state = services().context.workspaceState;
		const viewed = this.localViewed(n);
		const at = state.get<string>(this.key('viewedHead', n));
		if (viewed.length && at && at !== headSha && provider.changedPaths) {
			const changed = new Set(await provider.changedPaths(at, headSha).catch(() => [] as string[]));
			await state.update(this.key('viewed', n), viewed.filter((p) => !changed.has(p)));
		}
		await state.update(this.key('viewedHead', n), headSha);
	}

	private async loadDetails(n: number): Promise<PrDetails> {
		const h = await this.hosting(true);
		const d = await h.provider.details(n);
		if (d.state !== 'open' && !d.headRepoUrl && d.headRef) {
			d.headBranchExists = await h.provider.branchExists(d.headRef).catch(() => undefined);
		}
		await this.resetChangedViewed(n, h.provider, d.headSha);
		const viewed = new Set(this.localViewed(n));
		const merged = { ...d, files: d.files.map((f) => ({ ...f, viewed: f.viewed ?? viewed.has(f.path) })) };
		this.details.set(n, merged);
		const repo = this.repo;
		const branch = repo?.state.branch ?? '';
		if (repo && merged.state === 'open' && (branch === merged.headRef || branch.startsWith(`pr/${n}-`))) {
			if (!this.me) {
				this.me = await h.provider.currentUser().then((u) => u.login, () => '');
			}
			this.editorComments.show({
				n,
				repo,
				details: merged,
				provider: h.provider,
				me: this.me || undefined,
				applySuggestion: (id, commit) => this.applySuggestion(n, merged, id, commit),
				pending: () => this.pending(n),
				addPending: (c) => this.setPending(n, [...this.pending(n), c]),
				editPending: async (i, body) => {
					const list = this.pending(n);
					if (list[i]) {
						list[i] = { ...list[i], body };
						await this.setPending(n, list);
					}
				},
				removePending: (i) => this.setPending(n, this.pending(n).filter((_, j) => j !== i)),
				reload: async () => {
					await this.loadDetails(n);
					this.rpc?.emit('updated', n);
				},
			});
			const base = (await repo.mergeBase(merged.baseSha, 'HEAD')) ?? merged.baseSha;
			this.reviewMode.set({ repo, baseSha: base, files: merged.files.map((f) => f.path), label: `${h.provider.kind === 'gitlab' ? '!' : '#'}${n}` });
		} else if (this.editorComments.active?.n === n) {
			this.editorComments.hide();
			this.reviewMode.set(undefined);
		}
		return merged;
	}

	private get repo(): Repository | undefined {
		const s = services();
		return (this.repoRoot && s.repos.getByRoot(this.repoRoot)) || s.repos.current();
	}

	private async hosting(interactive = true): Promise<Hosting> {
		const repo = this.repo;
		if (!repo) {
			throw new Error(vscode.l10n.t('No Git repository.'));
		}
		const h = await hostingFor(repo, interactive);
		if (!h) {
			throw new Error(vscode.l10n.t('The remotes of this repository are not on GitHub or GitLab. Add hosts in the settings changeline.github.enterpriseHosts / changeline.gitlab.hosts.'));
		}
		return h;
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = webviewOptions(this.extensionUri);
		this.rpc?.dispose();
		this.rpc = new RpcChannel(view.webview, {
			init: async () => {
				const s = services();
				const repo = this.repo;
				this.repoRoot = repo?.root;
				let hosting: { name: string; webUrl: string; kind: string } | undefined;
				let error: string | undefined;
				if (repo) {
					try {
						const h = await this.hosting(false);
						hosting = { name: h.provider.displayName, webUrl: h.target.webUrl, kind: h.target.kind };
					} catch (e) {
						error = errorMessage(e);
					}
				}
				return { repos: s.repos.repositories.map((r) => ({ root: r.root, name: r.name })), repoRoot: repo?.root, hosting, error, branch: repo?.state.branch };
			},
			setRepo: (p: { root: string }) => {
				this.repoRoot = p.root;
				this.details.clear();
				this.mentionLists.clear();
			},
			signIn: async () => {
				const h = await this.hosting(true);
				const user = await h.provider.currentUser();
				return { login: user.login };
			},
			user: async () => {
				const h = await this.hosting(false);
				try {
					this.me = (await h.provider.currentUser()).login;
					return this.me;
				} catch {
					return undefined;
				}
			},
			filterValues: async () => {
				const h = await this.hosting(false);
				const [users, labels] = await Promise.all([h.provider.candidates('users').catch(() => [] as string[]), h.provider.candidates('labels').catch(() => [] as string[])]);
				return { users, labels };
			},
			list: async (p: { state: PrState | 'all'; page?: number; query?: PrQuery }) => {
				const h = await this.hosting(true);
				const seen = this.seenMap();
				const marks = config('pullRequests.unreadMarkers', true);
				const q = p.query ?? {};
				const filtered = !!(q.text || q.author || q.label || q.assignee || q.reviewer || (q.sort && q.sort !== 'updated'));
				const found = filtered && h.provider.search ? await h.provider.search(p.state, q, p.page ?? 1) : await h.provider.list(p.state, p.page ?? 1);
				const list = found.map((pr) => ({ ...pr, unseen: marks && (!seen[pr.number] || seen[pr.number] < pr.updatedAt) }));
				if ((p.page ?? 1) === 1 && (p.state === 'open' || p.state === 'all')) {
					this.unseen = new Set(list.filter((pr) => pr.unseen && pr.state === 'open').map((pr) => pr.number));
					this.updateBadge();
				}
				return list;
			},
			details: async (p: { number: number }) => {
				const d = await this.loadDetails(p.number);
				await this.markSeen(p.number, d.updatedAt);
				if (this.unseen.delete(p.number)) {
					this.updateBadge();
				}
				return { ...d, pending: this.pending(p.number).length };
			},
			openInWorktree: (p: { number: number }) => this.openInWorktree(p.number),
			showInLog: async (p: { number: number }) => {
				const repo = this.repo!;
				const h = await this.hosting();
				const d = this.details.get(p.number) ?? (await this.loadDetails(p.number));
				await repo.fetch(h.target.remote).catch(() => undefined);
				await vscode.commands.executeCommand('changeline.showLog', { repo: repo.root, branches: [`${h.target.remote}/${d.headRef}`] });
			},
			copyUrl: async (p: { url: string }) => vscode.env.clipboard.writeText(p.url),
			edit: async (p: { number: number; title?: string; body?: string }) => {
				const h = await this.hosting();
				await h.provider.update(p.number, { title: p.title, body: p.body });
			},
			editList: async (p: { number: number; kind: 'labels' | 'assignees' | 'reviewers' }) => this.editList(p.number, p.kind),
			rerequestReview: async (p: { number: number }) => {
				const h = await this.hosting();
				const d = this.details.get(p.number);
				const logins = (d?.reviewers ?? []).filter((r) => r.state !== 'pending').map((r) => r.user.login);
				if (logins.length) {
					await h.provider.rerequestReview(p.number, logins);
					void vscode.window.showInformationMessage(vscode.l10n.t('Requested a new review from {0}.', logins.join(', ')));
				}
			},
			markReady: async (p: { number: number }) => {
				const h = await this.hosting();
				await h.provider.markReady(p.number, this.details.get(p.number)?.title ?? '');
			},
			setViewed: (p: { number: number; path: string; viewed: boolean }) => this.setViewed(p.number, p.path, p.viewed),
			upload: async (p: { number: number; name?: string; data?: string }) => {
				const h = await this.hosting();
				if (!h.provider.uploadFile) {
					return undefined;
				}
				if (p.data && p.name) {
					return h.provider.uploadFile(p.name, Buffer.from(p.data, 'base64'));
				}
				const picked = await vscode.window.showOpenDialog({ canSelectMany: false, title: vscode.l10n.t('Upload File') });
				if (!picked?.[0]) {
					return undefined;
				}
				return h.provider.uploadFile(picked[0].path.split('/').pop() ?? 'file', await vscode.workspace.fs.readFile(picked[0]));
			},
			submitReview: (p: { number: number; verdict: ReviewVerdict; body: string; deleteWorktree?: boolean }) => this.submitReview(p.number, p.verdict, p.body, p.deleteWorktree ?? false),
			reviewWorktree: async (p: { number: number }) => (await this.reviewWorktree(p.number))?.path,
			discardReview: async (p: { number: number }) => {
				const ok = await vscode.window.showWarningMessage(vscode.l10n.t('Discard the pending review?'), { modal: true }, vscode.l10n.t('Discard'));
				if (ok) {
					await this.setPending(p.number, []);
				}
			},
			checkout: (p: { number: number }) => this.checkout(p.number),
			open: (p: { url: string }) => vscode.env.openExternal(vscode.Uri.parse(p.url)),
			merge: async (p: { number: number; method: 'merge' | 'squash' | 'rebase' }) => {
				const h = await this.hosting();
				const d = this.details.get(p.number);
				const method = p.method === 'squash' ? vscode.l10n.t('Squash and merge') : p.method === 'rebase' ? vscode.l10n.t('Rebase and merge') : vscode.l10n.t('Merge');
				const question = d ? vscode.l10n.t('{0} #{1} "{2}" into {3}?', method, p.number, d.title, d.baseRef) : vscode.l10n.t('{0} #{1} into the base branch?', method, p.number);
				const ok = await vscode.window.showWarningMessage(question, { modal: true }, vscode.l10n.t('Merge'));
				if (!ok) {
					return false;
				}
				await h.provider.merge(p.number, p.method);
				const head = d?.headRef;
				const del = vscode.l10n.t('Delete Branch');
				void vscode.window.showInformationMessage(vscode.l10n.t('Merged #{0}.', p.number), ...(head && !d?.headRepoUrl ? [del] : [])).then(async (choice) => {
					if (choice === del && head) {
						await this.deleteHeadBranch(p.number, false).catch((e) => showError(e));
					}
				});
				return true;
			},
			react: async (p: { number: number; id: string; reaction: string }) => {
				const h = await this.hosting();
				const item = (this.details.get(p.number) ?? (await this.loadDetails(p.number))).timeline.find((x) => x.id === p.id);
				if (item) {
					await h.provider.react(p.number, item, p.reaction);
				}
			},
			editComment: async (p: { number: number; id: string; body: string }) => {
				const h = await this.hosting();
				const item = (this.details.get(p.number) ?? (await this.loadDetails(p.number))).timeline.find((x) => x.id === p.id);
				if (item) {
					await h.provider.editComment(p.number, item, p.body);
					this.details.delete(p.number);
				}
			},
			deleteComment: async (p: { number: number; id: string }) => {
				const h = await this.hosting();
				const item = (this.details.get(p.number) ?? (await this.loadDetails(p.number))).timeline.find((x) => x.id === p.id);
				if (item && (await vscode.window.showWarningMessage(vscode.l10n.t('Delete this comment?'), { modal: true }, vscode.l10n.t('Delete'))) === vscode.l10n.t('Delete')) {
					await h.provider.deleteComment(p.number, item);
					this.details.delete(p.number);
				}
			},
			mentionCandidates: (p?: { number?: number; term?: string }) => this.mentionCandidates(p?.number, p?.term),
			revokeApproval: async (p: { number: number }) => {
				const h = await this.hosting();
				await h.provider.revokeApproval(p.number);
			},
			setState: async (p: { number: number; state: 'open' | 'closed' }) => {
				const h = await this.hosting();
				await h.provider.setState(p.number, p.state);
			},
			comment: async (p: { number: number; body: string; deleteWorktree?: boolean }) => {
				const h = await this.hosting();
				await h.provider.comment(p.number, p.body);
				if (p.deleteWorktree) {
					await this.removeReviewWorktree(p.number);
				}
			},
			review: async (p: { number: number; verdict: 'approve' | 'request_changes' | 'comment'; body: string; deleteWorktree?: boolean }) => {
				const h = await this.hosting();
				await h.provider.review(p.number, p.verdict, p.body);
				if (p.deleteWorktree) {
					await this.removeReviewWorktree(p.number);
				}
			},
			openFile: (p: { number: number; path: string }) => this.openFiles(p.number, p.path),
			openSource: async (p: { path: string }) => {
				const repo = this.repo;
				const file = repo && vscode.Uri.file(repo.absolutePath(p.path));
				if (file && (await vscode.workspace.fs.stat(file).then(() => true, () => false))) {
					await vscode.window.showTextDocument(file, { preview: false });
				} else {
					void vscode.window.showInformationMessage(vscode.l10n.t('{0} does not exist locally. Check out the request to edit it.', p.path));
				}
			},
			commitFiles: (p: { number: number; sha: string }) => this.commitFiles(p.number, p.sha),
			openCommitFile: async (p: { number: number; sha: string; path: string }) => {
				const repo = this.repo!;
				const c = await repo.getCommit(p.sha);
				const files = await repo.getCommitFiles(c.hash, c.parents);
				await openDiff({ targets: files.map((f) => commitFileTarget(repo, c, f)), index: Math.max(0, files.findIndex((f) => f.path === p.path)) });
			},
			deleteBranch: (p: { number: number }) => this.deleteHeadBranch(p.number),
			restoreBranch: (p: { number: number }) => this.restoreHeadBranch(p.number),
			openCommit: (p: { number: number; sha: string }) => this.openCommit(p.number, p.sha),
			create: () => vscode.commands.executeCommand('changeline.pullRequests.create', this.repo),
			setToken: async () => {
				const h = await this.hosting(false).catch(() => undefined);
				if (h) {
					await setToken(h.target, undefined);
					forgetHosting(this.repo);
				}
				await this.hosting(true).then((x) => x.provider.currentUser());
			},
		});
		view.webview.html = renderWebviewHtml(view.webview, this.extensionUri, 'pullRequests', { title: vscode.l10n.t('Pull Requests') });
		view.onDidDispose(() => {
			this.rpc?.dispose();
			this.rpc = undefined;
		});
	}

	refresh(): void {
		this.rpc?.emit('refresh');
	}

	private seenMap(): Record<number, string> {
		return this.context().workspaceState.get<Record<string, Record<number, string>>>('changeline.pr.seen', {})[this.repo?.root ?? ''] ?? {};
	}

	/** The checked out pull request with Review Mode, for Submit Review in the branches popup. */
	checkedOutReview(repo: Repository): number | undefined {
		const r = this.editorComments.active;
		return r && r.repo === repo ? r.n : undefined;
	}

	private readonly openRequests = new Map<string, { at: number; list: Promise<PullRequest[]> }>();

	/** Open pull requests of a repository by source branch, for the Worktrees tab; cached for a minute. */
	async openRequestsByBranch(repo: Repository): Promise<Map<string, { number: number; title: string }>> {
		let entry = this.openRequests.get(repo.root);
		if (!entry || Date.now() - entry.at > 60_000) {
			entry = { at: Date.now(), list: hostingFor(repo, false).then((h) => (h ? h.provider.list('open', 1) : []), () => []) };
			this.openRequests.set(repo.root, entry);
		}
		const map = new Map<string, { number: number; title: string }>();
		for (const pr of await entry.list.catch(() => [])) {
			if (!map.has(pr.headRef)) {
				map.set(pr.headRef, { number: pr.number, title: pr.title });
			}
		}
		return map;
	}

	/** Shows a pull request in the view, with the review composer focused for Submit Review or without for Open Review. */
	async showReview(repo: Repository, n: number, composer = true): Promise<void> {
		if (this.repoRoot !== repo.root) {
			this.repoRoot = repo.root;
			this.details.clear();
			this.rpc?.emit('refresh');
		}
		await vscode.commands.executeCommand('changeline.pullRequests.focus');
		for (let i = 0; i < 50 && !this.rpc; i++) {
			await new Promise((r) => setTimeout(r, 100));
		}
		this.rpc?.emit('review', { number: n, composer });
	}

	/** The badge of the view: the open pull requests with updates not seen yet (JetBrains marks the tool window with a dot). */
	private updateBadge(): void {
		if (this.view) {
			const n = this.unseen.size;
			this.view.badge = n ? { value: n, tooltip: n === 1 ? vscode.l10n.t('{0} pull request with unseen updates', n) : vscode.l10n.t('{0} pull requests with unseen updates', n) } : undefined;
		}
	}

	private async markSeen(n: number, updatedAt: string): Promise<void> {
		const all = this.context().workspaceState.get<Record<string, Record<number, string>>>('changeline.pr.seen', {});
		const root = this.repo?.root ?? '';
		await this.context().workspaceState.update('changeline.pr.seen', { ...all, [root]: { ...(all[root] ?? {}), [n]: updatedAt } });
	}

	private context(): vscode.ExtensionContext {
		return services().context;
	}

	/**
	 * Deletes the head branch of a request on the remote and the local branch of it, then always offers Restore
	 * (JetBrains shows the link after every deletion).
	 */
	async deleteHeadBranch(n: number, confirm = true): Promise<void> {
		const h = await this.hosting();
		const d = this.details.get(n) ?? (await this.loadDetails(n));
		const repo = this.repo!;
		if (confirm && !(await vscode.window.showWarningMessage(vscode.l10n.t('Delete the branch {0} on {1} and locally?', d.headRef, h.target.remote), { modal: true }, vscode.l10n.t('Delete Branch')))) {
			return;
		}
		await repo.run(['push', h.target.remote, '--delete', d.headRef], { log: true }).catch(() => undefined);
		await repo.getRefs();
		const local = repo.refs.find((r) => r.type === 'head' && (r.shortName === d.headRef || r.upstream === `${h.target.remote}/${d.headRef}`));
		const deletedLocal = local && !local.current ? local.shortName : undefined;
		if (deletedLocal) {
			await repo.deleteBranch(deletedLocal, true);
		}
		await repo.fetch(h.target.remote, { prune: true }).catch(() => undefined);
		this.details.delete(n);
		this.rpc?.emit('updated', n);
		const restore = vscode.l10n.t('Restore');
		void vscode.window.showInformationMessage(vscode.l10n.t('Deleted branch {0}.', d.headRef), restore).then(async (choice) => {
			if (choice === restore) {
				await this.restoreHeadBranch(n, deletedLocal).catch((e) => showError(e));
			}
		});
	}

	/** Pushes the head commit of a request back as its branch; `local` names a local branch to recreate as well. */
	async restoreHeadBranch(n: number, local?: string): Promise<void> {
		const h = await this.hosting();
		const d = this.details.get(n) ?? (await this.loadDetails(n));
		const repo = this.repo!;
		if (!(await repo.revParse(`${d.headSha}^{commit}`))) {
			await fetchPullRequest(repo, h, n);
		}
		await repo.run(['push', h.target.remote, `${d.headSha}:refs/heads/${d.headRef}`], { log: true });
		await repo.fetch(h.target.remote).catch(() => undefined);
		await repo.getRefs();
		if (local && !repo.refs.some((r) => r.type === 'head' && r.shortName === local)) {
			await repo.run(['branch', local, d.headSha], { log: true });
			await repo.run(['branch', `--set-upstream-to=${h.target.remote}/${d.headRef}`, local], { log: true }).catch(() => undefined);
			await repo.getRefs();
		}
		this.details.delete(n);
		this.rpc?.emit('updated', n);
		void vscode.window.showInformationMessage(vscode.l10n.t('Restored branch {0}.', d.headRef));
	}

	/** JetBrains' "Open in Worktree": the head of the request in a new worktree, opened in a new window. */
	private async openInWorktree(n: number): Promise<void> {
		const repo = this.repo!;
		const h = await this.hosting();
		const d = this.details.get(n) ?? (await this.loadDetails(n));
		let local = `pr/${n}-${d.headRef}`.replace(/[^\w./-]+/g, '-');
		const existing = (await repo.listWorktrees().catch(() => [])).find((w) => w.branch === local || w.branch === d.headRef);
		if (existing) {
			const open = vscode.l10n.t('Open Existing Worktree');
			const anyway = vscode.l10n.t('Create Anyway');
			const choice = await vscode.window.showInformationMessage(vscode.l10n.t('#{0} is already checked out in the worktree {1}.', n, existing.path), open, anyway);
			if (choice === open) {
				await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(existing.path), true);
				return;
			}
			if (choice !== anyway) {
				return;
			}
			const taken = new Set(repo.refs.filter((r) => r.type === 'head').map((r) => r.shortName));
			let i = 2;
			while (taken.has(`${local}-${i}`)) {
				i++;
			}
			local = `${local}-${i}`;
		}
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Fetching #{0}...', n) }, () =>
			repo.run(['fetch', '--no-tags', h.target.remote, `+${h.provider.headRefSpec(n)}:refs/heads/${local}`], { log: true }),
		);
		await repo.getRefs();
		const base = path.join(fs.realpathSync(os.tmpdir()), 'changeline-worktrees', `${repo.name}-${local.replace(/[^\w.-]+/g, '-')}`);
		let dir = base;
		for (let i = 2; fs.existsSync(dir); i++) {
			dir = `${base}-${i}`;
		}
		await fs.promises.mkdir(path.dirname(dir), { recursive: true });
		await repo.addWorktree(dir, local);
		await setGlobalValue(OPEN_REVIEW_KEY, { path: dir, number: n });
		await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), true);
	}

	/** A window opened by Open in Worktree shows the details of its pull request, which starts Review Mode. */
	async openPendingReview(): Promise<void> {
		const pending = globalValue<{ path: string; number: number } | undefined>(OPEN_REVIEW_KEY, undefined);
		const repo = pending && services().repos.repositories.find((r) => samePath(r.root, pending.path));
		if (!pending || !repo) {
			return;
		}
		await setGlobalValue(OPEN_REVIEW_KEY, undefined);
		await vscode.commands.executeCommand('changeline.pullRequests.focus');
		await this.showReview(repo, pending.number, false);
	}

	private async checkout(n: number): Promise<void> {
		const repo = this.repo!;
		const h = await this.hosting();
		const d = this.details.get(n) ?? (await this.loadDetails(n));
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Checking out #{0}...', n) }, async () => {
			if (!d.headRepoUrl) {
				await repo.fetch(h.target.remote);
				await repo.getRefs();
				const remoteRef = repo.refs.find((r) => r.type === 'remote' && r.shortName === `${h.target.remote}/${d.headRef}`);
				if (remoteRef) {
					await checkoutRemoteBranch(repo, remoteRef);
					return;
				}
			}
			const local = `pr/${n}-${d.headRef}`.replace(/[^\w./-]+/g, '-');
			await repo.run(['fetch', '--no-tags', h.target.remote, `+${h.provider.headRefSpec(n)}:refs/heads/${local}`], { log: true });
			await checkoutRef(repo, local);
		});
		await repo.refresh();
		await this.loadDetails(n);
	}

	/** Diff of all files of a request, with review comments shown and addable in the diff viewer. */
	/** The files one commit of a request changes, for "Changes from" in the Files tab (fetches the request when needed). */
	async commitFiles(n: number, sha: string): Promise<FileChange[]> {
		const repo = this.repo!;
		if (!(await repo.revParse(sha))) {
			await fetchPullRequest(repo, await this.hosting(), n);
		}
		const c = await repo.getCommit(sha);
		return repo.getCommitFiles(c.hash, c.parents);
	}

	private async openFiles(n: number, path: string): Promise<void> {
		const { targets, files } = await this.reviewTargets(n);
		const index = Math.max(0, files.findIndex((f) => f.path === path));
		await openDiff({ targets, index });
		if (config('pullRequests.markViewedOnOpen', false) && !files[index]?.viewed) {
			await this.setViewed(n, path, true);
			this.details.delete(n);
			this.rpc?.emit('updated', n);
		}
	}

	/** Viewed state of a file: on the server where it has one, else in the workspace. */
	async setViewed(n: number, path: string, viewed: boolean): Promise<void> {
		const h = await this.hosting();
		if (!(await h.provider.setViewed(n, path, viewed))) {
			const set = new Set(this.localViewed(n));
			if (viewed) {
				set.add(path);
			} else {
				set.delete(path);
			}
			await services().context.workspaceState.update(this.key('viewed', n), [...set]);
		}
	}

	/** Fetches the request and builds one diff target per changed file. */
	async reviewTargets(n: number): Promise<{ targets: DiffTarget[]; files: PrDetails['files'] }> {
		const repo = this.repo!;
		const h = await this.hosting();
		let d = this.details.get(n) ?? (await this.loadDetails(n));
		if (!this.me) {
			this.me = await h.provider.currentUser().then((u) => u.login, () => '');
		}
		const head = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Fetching #{0}', n) }, () => fetchPullRequest(repo, h, n));
		const headSha = (await repo.revParse(head)) ?? d.headSha;
		if (!(await repo.revParse(d.baseSha))) {
			await repo.fetch(h.target.remote).catch(() => undefined);
		}
		const base = (await repo.mergeBase(d.baseSha, headSha)) ?? d.baseSha;
		const targets: DiffTarget[] = d.files.map((f) => {
			const file: FileChange = { path: f.path, origPath: f.origPath, status: f.status };
			const t = revisionTarget(repo, base, headSha, file);
			return {
				...t,
				leftTitle: `${d.baseRef} (${base.slice(0, 8)})`,
				rightTitle: `#${n} ${d.headRef} (${headSha.slice(0, 8)})`,
				review: {
					title: `#${n} ${d.title}`,
					comments: this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me)),
					pending: () => this.pending(n).length,
					submit: async (c, mode = 'single') => {
						const params: LineCommentParams = { body: c.body, path: f.path, line: c.line, side: c.side, commitSha: headSha, baseSha: base, inReplyTo: c.inReplyTo, startLine: c.startLine };
						if (mode === 'review' && !c.inReplyTo) {
							await this.setPending(n, [...this.pending(n), params]);
						} else {
							await h.provider.lineComment(n, params);
							d = await this.loadDetails(n);
						}
						this.rpc?.emit('updated', n);
						return this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me));
					},
					resolve: async (thread, resolved) => {
						await h.provider.resolveThread(n, thread, resolved);
						d = await this.loadDetails(n);
						this.rpc?.emit('updated', n);
						return this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me));
					},
					applySuggestion: (id, commit) => this.applySuggestion(n, d, id, commit),
					edit: async (id, body) => {
						if (id.startsWith('pending-')) {
							const list = this.pending(n);
							const i = Number(id.slice(8));
							if (list[i]) {
								list[i] = { ...list[i], body };
								await this.setPending(n, list);
							}
						} else {
							const item = d.timeline.find((x) => x.id === id);
							if (item) {
								await h.provider.editComment(n, item, body);
								d = await this.loadDetails(n);
							}
						}
						this.rpc?.emit('updated', n);
						return this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me));
					},
					remove: async (id) => {
						const ok = vscode.l10n.t('Delete');
						if ((await vscode.window.showWarningMessage(vscode.l10n.t('Delete the comment?'), { modal: true }, ok)) !== ok) {
							return this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me));
						}
						if (id.startsWith('pending-')) {
							await this.setPending(n, this.pending(n).filter((_, i) => i !== Number(id.slice(8))));
						} else {
							const item = d.timeline.find((x) => x.id === id);
							if (item) {
								await h.provider.deleteComment(n, item);
								d = await this.loadDetails(n);
							}
						}
						this.rpc?.emit('updated', n);
						return this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me));
					},
					react: async (id, reaction) => {
						const item = d.timeline.find((x) => x.id === id);
						if (item) {
							await h.provider.react(n, item, reaction);
							d = await this.loadDetails(n);
							this.rpc?.emit('updated', n);
						}
						return this.visibleComments(reviewComments(d, f.path, this.pending(n), this.me));
					},
					mentions: (term?: string) => this.mentionCandidates(n, term),
					profileUrl: (login) => `${h.target.webUrl.replace(/^(https?:\/\/[^/]+).*$/, '$1')}/${login}`,
					upload: h.provider.uploadFile ? (name, data) => h.provider.uploadFile!(name, data) : undefined,
				},
			};
		});
		return { targets, files: d.files };
	}

	/** The review comments the Review Mode options let through (all, unresolved only, none). */
	private visibleComments(list: ReviewComment[]): ReviewComment[] {
		const filter = this.editorComments.commentFilter;
		return filter === 'all' ? list : filter === 'none' ? list.filter((c) => c.pending) : list.filter((c) => c.pending || !c.resolved);
	}

	private readonly mentionLists = new Map<string, Promise<MentionUser[]>>();

	/**
	 * Users for @-mentions with their full names: the author and participants of request `n` first, then those of the
	 * other loaded requests, then the users of the hosting service; from three characters on `term` is searched there.
	 */
	mentionCandidates(n?: number, term = ''): Promise<MentionUser[]> {
		const search = term.length >= 3 ? term.toLowerCase() : '';
		const key = `${n ?? ''}:${search}`;
		let list = this.mentionLists.get(key);
		if (!list) {
			list = (async () => {
				const h = await this.hosting(false);
				const own = n !== undefined ? this.details.get(n) : undefined;
				const participants = [...(own ? [own] : []), ...[...this.details.values()].filter((d) => d !== own)]
					.flatMap((d) => [d.author, ...d.timeline.filter((x) => x.kind !== 'commit').map((x) => x.author)])
					.filter((u): u is NonNullable<typeof u> => !!u?.login && u.login !== 'ghost')
					.map((u) => ({ login: u.login, name: u.name }));
				return mergeMentions(participants, await h.provider.mentionCandidates(n, search || undefined).catch(() => []));
			})().catch(() => []);
			this.mentionLists.set(key, list);
		}
		return list;
	}

	/** The @-mention completion of a comment box in the editor: detail is the full name, matched by login or name, inserts the login. */
	async mentionCompletions(textBefore: string, line: number): Promise<vscode.CompletionList | undefined> {
		const word = /(?:^|[\s(])@([\w.\-/]*)$/.exec(textBefore);
		const active = this.editorComments.active;
		if (!word || !active) {
			return undefined;
		}
		const range = new vscode.Range(line, textBefore.length - word[1].length, line, textBefore.length);
		const users = await this.mentionCandidates(active.n, word[1]);
		const shown = word[1].length >= 3 ? filterMentions(users, word[1], 50) : users;
		const items = shown.map((u, i) => {
			const item = new vscode.CompletionItem(u.name ? { label: u.login, description: u.name } : u.login, vscode.CompletionItemKind.User);
			item.detail = u.name;
			item.filterText = u.name ? `${u.login} ${u.name}` : u.login;
			item.insertText = u.login;
			item.range = range;
			item.sortText = String(i).padStart(4, '0');
			return item;
		});
		return new vscode.CompletionList(items, word[1].length < 3);
	}

	/** Submits the pending review with its collected comments. */
	async submitReview(n: number, verdict: ReviewVerdict, body: string, deleteWorktree?: boolean): Promise<void> {
		const h = await this.hosting();
		await h.provider.submitReview(n, verdict, body, this.pending(n));
		await this.setPending(n, []);
		if (deleteWorktree) {
			await this.removeReviewWorktree(n);
		} else if (deleteWorktree === undefined) {
			await this.offerWorktreeRemoval(n);
		}
	}

	/** The worktree of this window when it was opened for the review of request `n` (Open in Worktree). */
	async reviewWorktree(n: number): Promise<{ path: string; main: string } | undefined> {
		const repo = this.repo;
		const list = repo ? await repo.listWorktrees().catch(() => []) : [];
		const here = repo && list.slice(1).find((w) => path.resolve(w.path) === path.resolve(repo.root) && w.branch?.startsWith(`pr/${n}-`));
		return here ? { path: here.path, main: list[0].path } : undefined;
	}

	/** Deletes the worktree of the review and closes its window (JetBrains' Delete the worktree checkbox of the review). */
	async removeReviewWorktree(n: number): Promise<boolean> {
		const wt = await this.reviewWorktree(n);
		if (!wt) {
			return false;
		}
		await services().git.exec(wt.main, ['worktree', 'remove', '--force', wt.path], { log: true });
		await vscode.commands.executeCommand('workbench.action.closeWindow');
		return true;
	}

	/** Offers to delete the worktree after a review submitted from the editor, which has no Delete the worktree checkbox. */
	async offerWorktreeRemoval(n: number): Promise<boolean> {
		const wt = await this.reviewWorktree(n);
		if (!wt) {
			return false;
		}
		const del = vscode.l10n.t('Delete the Worktree');
		if ((await vscode.window.showInformationMessage(vscode.l10n.t('The review of #{0} is submitted. Delete its worktree {1} and close this window?', n, wt.path), del)) !== del) {
			return false;
		}
		return this.removeReviewWorktree(n);
	}

	/** JetBrains "Apply Suggestion": replaces the commented lines of the local file with the suggested text. */
	async applySuggestion(n: number, d: PrDetails, id: string, commit = false): Promise<void> {
		const repo = this.repo!;
		const c = d.timeline.find((t) => t.id === id);
		const text = c?.body !== undefined ? suggestionText(c.body) : undefined;
		if (!c?.path || !c.line || text === undefined) {
			return;
		}
		const branch = repo.state.branch ?? '';
		if (branch !== d.headRef && !branch.startsWith(`pr/${n}-`)) {
			const ok = await vscode.window.showWarningMessage(vscode.l10n.t('The branch of #{0} is not checked out. Apply the suggestion to the local file anyway?', n), { modal: true }, vscode.l10n.t('Apply'));
			if (!ok) {
				return;
			}
		}
		const uri = vscode.Uri.file(repo.absolutePath(c.path));
		const doc = await vscode.workspace.openTextDocument(uri).then(undefined, () => undefined);
		if (!doc) {
			throw new Error(vscode.l10n.t('{0} does not exist locally. Check out the pull request to apply suggestions.', c.path));
		}
		const from = Math.max(0, (c.startLine ?? c.line) - 1);
		const to = Math.min(doc.lineCount, c.line);
		const edit = new vscode.WorkspaceEdit();
		const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
		edit.replace(uri, new vscode.Range(from, 0, to, 0), text.replace(/\r?\n/g, eol));
		await vscode.workspace.applyEdit(edit);
		if (!commit) {
			await vscode.window.showTextDocument(doc, { selection: new vscode.Range(from, 0, from, 0) });
			return;
		}
		await doc.save();
		const result = await showDialog({
			title: vscode.l10n.t('Commit Suggestion'),
			fields: [{ id: 'message', type: 'textarea', label: vscode.l10n.t('Commit message:'), value: vscode.l10n.t('Apply suggestion from code review'), rows: 3, required: true, focus: true }],
			okLabel: vscode.l10n.t('Commit'),
			width: 560,
		});
		if (!result) {
			return;
		}
		await repo.run(['commit', '-q', '-m', String(result.values.message).trim(), '--', c.path], { log: true });
		await repo.refresh();
		void vscode.window.showInformationMessage(vscode.l10n.t('Committed the suggestion to {0}.', c.path));
	}

	/** JetBrains' editors for reviewers, assignees and labels: a multi-select list with the current values checked. */
	private async editList(n: number, kind: 'labels' | 'assignees' | 'reviewers'): Promise<boolean> {
		const h = await this.hosting();
		const d = this.details.get(n) ?? (await this.loadDetails(n));
		const current = kind === 'labels' ? d.labels : kind === 'assignees' ? d.assignees.map((u) => u.login) : d.reviewers.map((r) => r.user.login);
		const candidates = await h.provider.candidates(kind === 'labels' ? 'labels' : 'users');
		const names = [...new Set([...current, ...candidates])];
		const title = kind === 'labels' ? vscode.l10n.t('Labels') : kind === 'assignees' ? vscode.l10n.t('Assignees') : vscode.l10n.t('Reviewers');
		const picked = await vscode.window.showQuickPick(
			names.map((name) => ({ label: name, picked: current.includes(name) })),
			{ canPickMany: true, title: `${title} · #${n}` },
		);
		if (!picked) {
			return false;
		}
		const values = picked.map((p) => p.label);
		await h.provider.update(n, kind === 'labels' ? { labels: values } : kind === 'assignees' ? { assignees: values } : { reviewers: values });
		return true;
	}

	private async openCommit(n: number, sha: string): Promise<void> {
		const repo = this.repo!;
		const h = await this.hosting();
		if (!(await repo.revParse(sha))) {
			await fetchPullRequest(repo, h, n);
		}
		await vscode.commands.executeCommand('changeline.log.showCommitDiff', { repo: repo.root, hash: sha });
	}

	dispose(): void {
		this.rpc?.dispose();
		this.editorComments.dispose();
		this.reviewMode.dispose();
	}
}

/** JetBrains "Create Pull Request" dialog. */
export async function createPullRequest(repo: Repository): Promise<void> {
	const h = await hostingFor(repo, true);
	if (!h) {
		void vscode.window.showWarningMessage(vscode.l10n.t('The remotes of this repository are not on GitHub or GitLab.'));
		return;
	}
	const branch = repo.state.branch;
	if (!branch || repo.state.detached) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Checkout a branch to create a pull request.'));
		return;
	}
	const pushRemote = repo.state.upstream?.split('/')[0] ?? h.target.remote;
	const bases = (await hostingTargets(repo)).filter((t) => t.kind === h.target.kind && t.host === h.target.host);
	if (!bases.some((t) => t.remote === h.target.remote)) {
		bases.unshift(h.target);
	}
	const branchesOf = new Map<string, { branches: string[]; default: string }>();
	for (const t of bases) {
		branchesOf.set(t.remote, await baseBranches(repo, t.remote));
	}
	const defaultBase = branchesOf.get(h.target.remote)!.default;
	const commits = await repo.log({ revisions: [`${h.target.remote}/${defaultBase}..HEAD`], limit: 50 }).catch(() => []);
	const changed = await repo.diffFiles(`${h.target.remote}/${defaultBase}`, 'HEAD').catch(() => []);
	const remotes = await repo.getRemotes();
	const labels = await h.provider.candidates('labels').catch(() => [] as string[]);
	const users = await h.provider.candidates('users').catch(() => [] as string[]);
	const localBranches = repo.refs.filter((r) => r.type === 'head').map((r) => r.shortName);
	const template = await pullRequestTemplate(repo, h.target.kind);
	const gitlab = h.target.kind === 'gitlab';
	let values: Record<string, unknown> = {};
	let result: Awaited<ReturnType<typeof showDialog>>;
	for (;;) {
		result = await showDialog({
			title: gitlab ? vscode.l10n.t('Create Merge Request') : vscode.l10n.t('Create Pull Request'),
			description: vscode.l10n.t('{0} · {1} → base branch', h.target.path, branch),
			fields: [
				...(bases.length > 1
					? [
							{ id: 'baseRemote', type: 'select' as const, label: vscode.l10n.t('Base repository:'), value: String(values.baseRemote ?? h.target.remote), options: bases.map((t) => ({ value: t.remote, label: `${t.path} (${t.remote})` })) },
							...bases.map((t) => ({ id: `base:${t.remote}`, type: 'combo' as const, label: vscode.l10n.t('Base branch:'), value: String(values[`base:${t.remote}`] ?? branchesOf.get(t.remote)!.default), options: branchesOf.get(t.remote)!.branches.map((b) => ({ value: b, label: b })), required: true, visibleWhen: `baseRemote=${t.remote}` })),
						]
					: [{ id: 'base', type: 'combo' as const, label: vscode.l10n.t('Base branch:'), value: String(values.base ?? defaultBase), options: branchesOf.get(h.target.remote)!.branches.map((b) => ({ value: b, label: b })), required: true }]),
				{ id: 'head', type: 'combo', label: vscode.l10n.t('Head branch (with your changes):'), value: String(values.head ?? branch), options: localBranches.map((b) => ({ value: b, label: b })), required: true },
				...(remotes.length > 1 ? [{ id: 'pushRemote', type: 'select' as const, label: vscode.l10n.t('Head repository (push to):'), value: String(values.pushRemote ?? pushRemote), options: remotes.map((r) => ({ value: r.name, label: `${r.name} (${r.fetchUrl ?? ''})` })) }] : []),
				{ id: 'title', type: 'text', label: vscode.l10n.t('Title:'), value: String(values.title ?? (commits.length === 1 ? commits[0].subject : branch.replace(/^[^/]+\//, '').replace(/[-_]/g, ' '))), required: true, focus: true },
				{ id: 'body', type: 'textarea', label: vscode.l10n.t('Description:'), rows: 8, value: String(values.body ?? (template ?? (commits.length > 1 ? commits.map((c) => `- ${c.subject}`).reverse().join('\n') : ''))) },
				...(users.length
					? [
							{ id: 'reviewers', type: 'checklist' as const, label: vscode.l10n.t('Reviewers:'), value: (values.reviewers as string[] | undefined) ?? [], options: users.map((u) => ({ value: u, label: u })) },
							{ id: 'assignees', type: 'checklist' as const, label: vscode.l10n.t('Assignees:'), value: (values.assignees as string[] | undefined) ?? [], options: users.map((u) => ({ value: u, label: u })) },
						]
					: [
							{ id: 'reviewers', type: 'text' as const, label: vscode.l10n.t('Reviewers:'), value: String(values.reviewers ?? ''), placeholder: vscode.l10n.t('user names, comma separated') },
							{ id: 'assignees', type: 'text' as const, label: vscode.l10n.t('Assignees:'), value: String(values.assignees ?? ''), placeholder: vscode.l10n.t('user names, comma separated') },
						]),
				...(labels.length ? [{ id: 'labels', type: 'checklist' as const, label: vscode.l10n.t('Labels:'), value: (values.labels as string[] | undefined) ?? [], options: labels.map((l) => ({ value: l, label: l })) }] : []),
				{ id: 'draft', type: 'checkbox', label: vscode.l10n.t('Create as draft'), value: values.draft === true },
				...(gitlab
					? [
							{ id: 'squash', type: 'checkbox' as const, label: vscode.l10n.t('Squash commits when the merge request is accepted'), value: values.squash === true },
							{ id: 'removeSource', type: 'checkbox' as const, label: vscode.l10n.t('Delete source branch when the merge request is accepted'), value: values.removeSource !== false },
						]
					: []),
				{ id: 'summary', type: 'label', label: `${plural(commits.length, '{0} commit', '{0} commits')} · ${plural(changed.length, '{0} file', '{0} files')}`, description: commits.slice(0, 8).map((c) => c.subject).join(' · ') },
			],
			okLabel: vscode.l10n.t('Create'),
			extraButtons: [{ id: 'diff', label: vscode.l10n.t('Show Diff') }],
			width: 680,
		});
		if (result?.button !== 'diff') {
			break;
		}
		values = result.values;
		const shownHead = String(values.head ?? branch);
		const shown = chosenBase(values, h.target, bases, defaultBase);
		await ComparePanel.show({ repo, title: vscode.l10n.t('Compare {0} with {1}', shownHead, shown.branch), left: `${shown.target.remote}/${shown.branch}`, right: shownHead, leftLabel: shown.branch, rightLabel: shownHead, withCommits: true });
	}
	if (!result) {
		return;
	}
	const v = result.values;
	const baseChoice = chosenBase(v, h.target, bases, defaultBase);
	const baseTarget = baseChoice.target;
	const provider = baseTarget.remote === h.target.remote ? h.provider : providerFor(baseTarget);
	const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : String(x ?? '').split(',').map((s) => s.trim()).filter(Boolean));
	const pushTo = String(v.pushRemote ?? pushRemote);
	const chosen = String(v.head ?? branch).trim() || branch;
	const chosenRef = repo.refs.find((r) => r.type === 'head' && r.shortName === chosen);
	const upstream = chosen === branch ? repo.state.upstream : chosenRef?.upstream;
	const ahead = chosen === branch ? repo.state.ahead : chosenRef?.ahead ?? 0;
	if (!upstream || ahead > 0 || pushTo !== pushRemote) {
		const push = await repo.push({ remote: pushTo, source: chosen === branch ? 'HEAD' : chosen, remoteBranch: chosen, setUpstream: !upstream || pushTo !== pushRemote });
		if (push.rejected) {
			void vscode.window.showErrorMessage(vscode.l10n.t('Push of {0} was rejected. Update the branch and try again.', chosen));
			return;
		}
	}
	let head = chosen;
	let headProject: string | undefined;
	if (h.target.kind === 'gitlab' && pushTo !== baseTarget.remote) {
		const url = remotes.find((r) => r.name === pushTo)?.fetchUrl ?? '';
		headProject = (await import('../hosting/detect')).detectHosting([{ name: pushTo, fetchUrl: url, pushUrl: url }], [], knownHosts().gitlab)?.path;
	}
	if (h.target.kind === 'github' && pushTo !== baseTarget.remote) {
		const url = remotes.find((r) => r.name === pushTo)?.fetchUrl ?? '';
		const owner = /[:/\\]([^/:\\]+)[/\\][^/\\]+?(?:\.git)?[/\\]?$/.exec(url)?.[1];
		if (owner && owner.toLowerCase() !== baseTarget.path.split('/')[0].toLowerCase()) {
			head = `${owner}:${chosen}`;
		}
	}
	try {
		const pr = await provider.create({
			title: String(v.title).trim(),
			body: String(v.body ?? ''),
			head,
			headProject,
			base: baseChoice.branch,
			draft: v.draft === true,
			reviewers: list(v.reviewers),
			assignees: list(v.assignees),
			labels: Array.isArray(v.labels) ? v.labels : [],
			squash: gitlab ? v.squash === true : undefined,
			removeSourceBranch: gitlab ? v.removeSource === true : undefined,
		});
		const choice = await vscode.window.showInformationMessage(h.target.kind === 'gitlab' ? vscode.l10n.t('Created merge request !{0}: {1}', pr.number, pr.title) : vscode.l10n.t('Created pull request #{0}: {1}', pr.number, pr.title), vscode.l10n.t('Open in Browser'), vscode.l10n.t('Show Pull Requests'));
		if (choice === vscode.l10n.t('Open in Browser')) {
			await vscode.env.openExternal(vscode.Uri.parse(pr.url));
		} else if (choice === vscode.l10n.t('Show Pull Requests')) {
			await vscode.commands.executeCommand('changeline.pullRequests.focus');
		}
	} catch (e) {
		await showError(e, vscode.l10n.t('Creating the pull request failed'));
	}
}


/** The branches of a remote for the base branch of a new request, and its default branch (`<remote>/HEAD`, main or master). */
async function baseBranches(repo: Repository, remote: string): Promise<{ branches: string[]; default: string }> {
	let branches = repo.refs.filter((r) => r.type === 'remote' && r.remote === remote && !r.shortName.endsWith('/HEAD')).map((r) => r.shortName.slice(remote.length + 1));
	if (!branches.length) {
		const out = await repo.run(['ls-remote', '--heads', remote], { acceptExitCodes: [0, 1, 2, 128] }).catch(() => undefined);
		branches = (out?.stdout ?? '').split('\n').map((l) => /\trefs\/heads\/(.+)$/.exec(l.trim())?.[1]).filter((b): b is string => !!b);
	}
	const head = (await repo.run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], { acceptExitCodes: [1, 128] })).stdout.trim();
	return { branches, default: head ? head.slice(remote.length + 1) : branches.find((b) => b === 'main' || b === 'master') ?? branches[0] ?? 'main' };
}

/** The base repository and branch picked in the Create Pull Request dialog. */
function chosenBase(values: Record<string, unknown>, fallback: HostingTarget, bases: HostingTarget[], defaultBase: string): { target: HostingTarget; branch: string } {
	if (bases.length < 2) {
		return { target: fallback, branch: String(values.base ?? defaultBase).trim() };
	}
	const target = bases.find((t) => t.remote === values.baseRemote) ?? fallback;
	return { target, branch: String(values[`base:${target.remote}`] ?? defaultBase).trim() };
}

/** The pull request template of GitHub (.github/pull_request_template.md and the other places GitHub looks) or GitLab (.gitlab/merge_request_templates/Default.md). */
async function pullRequestTemplate(repo: Repository, kind: 'github' | 'gitlab'): Promise<string | undefined> {
	const fs = await import('fs');
	const path = await import('path');
	const find = (dir: string, pattern: RegExp) => {
		try {
			const name = fs.readdirSync(path.join(repo.root, dir)).find((f) => pattern.test(f));
			return name ? path.join(repo.root, dir, name) : undefined;
		} catch {
			return undefined;
		}
	};
	const file =
		kind === 'gitlab'
			? find('.gitlab/merge_request_templates', /^default\.md$/i) ?? find('.gitlab/merge_request_templates', /\.md$/i)
			: find('.github', /^pull_request_template\.md$/i) ?? find('docs', /^pull_request_template\.md$/i) ?? find('', /^pull_request_template\.md$/i);
	return file ? fs.readFileSync(file, 'utf8') : undefined;
}
