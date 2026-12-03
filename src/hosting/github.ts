import { CreatePrParams, Fetcher, HostingError, HostingProvider, LineCommentParams, PrDetails, PrFile, PrQuery, PrReviewer, PrState, PrTimelineItem, PrUpdate, PrUser, PullRequest, request, ReviewVerdict } from './types';
import { issueReference } from '../shared/issueLinks';


function user(u: any): PrUser {
	return { login: u?.login ?? 'ghost', name: u?.name ?? undefined, avatarUrl: u?.avatar_url };
}

function pr(p: any): PullRequest {
	return {
		number: p.number,
		title: p.title,
		state: p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed',
		draft: !!p.draft,
		author: user(p.user),
		createdAt: p.created_at,
		updatedAt: p.updated_at,
		url: p.html_url,
		headRef: p.head?.ref,
		headSha: p.head?.sha,
		headRepoUrl: p.head?.repo && p.base?.repo && p.head.repo.full_name !== p.base.repo.full_name ? p.head.repo.clone_url : undefined,
		baseRef: p.base?.ref,
		labels: (p.labels ?? []).map((l: any) => l.name),
		commentsCount: p.comments,
		assigneeLogins: (p.assignees ?? []).map((u: any) => u.login),
		requestedReviewers: (p.requested_reviewers ?? []).map((u: any) => u.login),
	};
}

function reactionCounts(r: any): Record<string, number> | undefined {
	const out: Record<string, number> = {};
	for (const key of ['+1', '-1', 'laugh', 'hooray', 'confused', 'heart', 'rocket', 'eyes']) {
		if (r?.[key] > 0) {
			out[key] = r[key];
		}
	}
	return Object.keys(out).length ? out : undefined;
}

function fileStatus(s: string): PrFile['status'] {
	return s === 'added' ? 'A' : s === 'removed' ? 'D' : s === 'renamed' ? 'R' : 'M';
}

const REVIEW_STATE_QUERY = `query($owner: String!, $repo: String!, $n: Int!) {
	repository(owner: $owner, name: $repo) {
		pullRequest(number: $n) {
			id
			viewerCanUpdate
			reviewThreads(first: 100) { nodes { id isResolved comments(first: 1) { nodes { databaseId } } } }
			files(first: 100) { nodes { path viewerViewedState } }
		}
	}
}`;

interface ReviewState {
	id: string;
	canUpdate?: boolean;
	threads: Map<string, { id: string; resolved: boolean }>;
	viewed: Set<string>;
}

export class GitHubProvider implements HostingProvider {
	readonly kind = 'github';
	readonly displayName: string;
	private readonly reviewStates = new Map<number, ReviewState>();
	private pushAccess?: Promise<boolean | undefined>;

	constructor(
		private readonly apiUrl: string,
		readonly webUrl: string,
		private readonly owner: string,
		private readonly repo: string,
		private readonly token: () => Promise<string>,
		private readonly fetcher: Fetcher,
	) {
		this.displayName = /github\.com/.test(webUrl) ? 'GitHub' : 'GitHub Enterprise';
	}

	private async call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
		const token = await this.token();
		const headers: Record<string, string> = { 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Changeline', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
		return request<T>(this.fetcher, `${this.apiUrl}${path}`, headers, method, body);
	}

	private get base(): string {
		return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
	}

	/** GraphQL endpoint: api.github.com/graphql, or /api/graphql next to the REST API of GitHub Enterprise. */
	private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
		const token = await this.token();
		const url = this.apiUrl.endsWith('/api/v3') ? `${this.apiUrl.slice(0, -3)}graphql` : `${this.apiUrl}/graphql`;
		const headers: Record<string, string> = { 'User-Agent': 'Changeline', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
		const res = await request<{ data?: T; errors?: { message: string }[] }>(this.fetcher, url, headers, 'POST', { query, variables });
		if (res.errors?.length || !res.data) {
			throw new HostingError(`GraphQL: ${res.errors?.map((e) => e.message).join(', ') ?? 'no data'}`, 400);
		}
		return res.data;
	}

	private async reviewState(n: number): Promise<ReviewState> {
		const data = await this.graphql<any>(REVIEW_STATE_QUERY, { owner: this.owner, repo: this.repo, n });
		const p = data.repository.pullRequest;
		const state: ReviewState = {
			id: p.id,
			canUpdate: typeof p.viewerCanUpdate === 'boolean' ? p.viewerCanUpdate : undefined,
			threads: new Map((p.reviewThreads?.nodes ?? []).map((t: any) => [String(t.comments?.nodes?.[0]?.databaseId), { id: t.id, resolved: !!t.isResolved }])),
			viewed: new Set((p.files?.nodes ?? []).filter((f: any) => f.viewerViewedState === 'VIEWED').map((f: any) => f.path)),
		};
		this.reviewStates.set(n, state);
		return state;
	}

	async currentUser(): Promise<PrUser> {
		return user(await this.call<any>('/user'));
	}

	/** Whether the signed in user can push to the repository (and so merge requests), from its `permissions`. */
	private canPush(): Promise<boolean | undefined> {
		if (!this.pushAccess) {
			this.pushAccess = this.call<any>(this.base).then(
				(r) => (r?.permissions ? !!(r.permissions.push || r.permissions.maintain || r.permissions.admin) : undefined),
				() => undefined,
			);
		}
		return this.pushAccess;
	}

	async commitChecks(sha: string): Promise<{ state: 'success' | 'failure' | 'pending' | 'none'; total?: number; url?: string }> {
		const [runs, status] = await Promise.all([this.call<any>(`${this.base}/commits/${sha}/check-runs?per_page=100`).catch(() => ({ check_runs: [] })), this.call<any>(`${this.base}/commits/${sha}/status`).catch(() => ({ statuses: [] }))]);
		const results: string[] = [...(runs.check_runs ?? []).map((r: any) => (r.status !== 'completed' ? 'pending' : ['success', 'neutral', 'skipped'].includes(r.conclusion) ? 'success' : 'failure')), ...(status.statuses ?? []).map((s: any) => (s.state === 'success' ? 'success' : s.state === 'pending' ? 'pending' : 'failure'))];
		const state = !results.length ? 'none' : results.includes('failure') ? 'failure' : results.includes('pending') ? 'pending' : 'success';
		return { state, total: results.length || undefined, url: `${this.webUrl}/commit/${sha}` };
	}

	async issueInfo(url: string): Promise<{ title: string; state: 'open' | 'closed' | 'merged' } | undefined> {
		const ref = issueReference(url, this.webUrl);
		if (!ref || ref.kind === 'mergeRequest') {
			return undefined;
		}
		const d = await this.call<any>(`${this.base}/${ref.kind === 'pull' ? 'pulls' : 'issues'}/${ref.number}`);
		return { title: String(d.title ?? ''), state: d.merged_at || d.pull_request?.merged_at ? 'merged' : d.state === 'closed' ? 'closed' : 'open' };
	}

	async revokeApproval(n: number): Promise<void> {
		const me = (await this.currentUser()).login;
		const reviews = await this.call<any[]>(`${this.base}/pulls/${n}/reviews?per_page=100`);
		const own = reviews.filter((r) => r.user?.login === me && r.state === 'APPROVED').pop();
		if (own) {
			await this.call(`${this.base}/pulls/${n}/reviews/${own.id}/dismissals`, 'PUT', { message: 'Approval revoked', event: 'DISMISS' });
		}
	}

	async react(n: number, comment: PrTimelineItem, reaction: string): Promise<void> {
		const kind = comment.kind === 'reviewComment' ? 'pulls/comments' : 'issues/comments';
		await this.call(`${this.base}/${kind}/${comment.id.replace(/^c/, '')}/reactions`, 'POST', { content: reaction });
	}

	async editComment(n: number, comment: PrTimelineItem, body: string): Promise<void> {
		if (comment.kind === 'review') {
			await this.call(`${this.base}/pulls/${n}/reviews/${comment.id.replace(/^r/, '')}`, 'PUT', { body });
			return;
		}
		const kind = comment.kind === 'reviewComment' ? 'pulls/comments' : 'issues/comments';
		await this.call(`${this.base}/${kind}/${comment.id.replace(/^c/, '')}`, 'PATCH', { body });
	}

	async deleteComment(_n: number, comment: PrTimelineItem): Promise<void> {
		const kind = comment.kind === 'reviewComment' ? 'pulls/comments' : 'issues/comments';
		await this.call(`${this.base}/${kind}/${comment.id.replace(/^c/, '')}`, 'DELETE');
	}

	/** The repository this one is a fork of (GitHub "Sync Fork"), with its clone URLs and default branch. */
	async forkParent(): Promise<{ cloneUrl: string; sshUrl: string; defaultBranch: string; fullName: string } | undefined> {
		const r = await this.call<any>(this.base);
		const p = r?.parent;
		return p ? { cloneUrl: String(p.clone_url), sshUrl: String(p.ssh_url), defaultBranch: String(p.default_branch ?? 'main'), fullName: String(p.full_name) } : undefined;
	}

	async protectedBranches(): Promise<string[]> {
		return (await this.call<any[]>(`${this.base}/branches?protected=true&per_page=100`)).map((b) => String(b.name));
	}

	/** GitHub's search for the filters, sort and text: `is:pr` with author, label, assignee, review-requested and sort qualifiers. */
	async search(state: PrState | 'all', q: PrQuery, page = 1): Promise<PullRequest[]> {
		const quote = (v: string) => (/\s/.test(v) ? `"${v}"` : v);
		const sort = { updated: 'updated-desc', leastUpdated: 'updated-asc', newest: 'created-desc', oldest: 'created-asc', comments: 'comments-desc', leastComments: 'comments-asc' }[q.sort ?? 'updated'];
		const terms = [
			`repo:${this.owner}/${this.repo}`,
			'is:pr',
			state === 'open' ? 'is:open' : state === 'merged' ? 'is:merged' : state === 'closed' ? 'is:closed is:unmerged' : '',
			q.author ? `author:${quote(q.author)}` : '',
			q.label ? `label:${quote(q.label)}` : '',
			q.assignee ? `assignee:${quote(q.assignee)}` : '',
			q.reviewer ? `review-requested:${quote(q.reviewer)}` : '',
			`sort:${sort}`,
			q.text ?? '',
		].filter(Boolean);
		const data = await this.graphql<any>(
			`query($q: String!, $first: Int!, $after: String) { search(query: $q, type: ISSUE, first: $first, after: $after) { nodes { ... on PullRequest { number title state isDraft merged createdAt updatedAt url headRefName headRefOid baseRefName reviewDecision author { login } headRepository { url nameWithOwner } baseRepository { nameWithOwner } labels(first: 20) { nodes { name } } comments { totalCount } assignees(first: 20) { nodes { login } } reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } } } } } }`,
			{ q: terms.join(' '), first: 50, after: page > 1 ? btoa(`cursor:${(page - 1) * 50}`) : null },
		);
		return (data.search?.nodes ?? [])
			.filter((n: any) => n && typeof n.number === 'number')
			.map(
				(n: any): PullRequest => ({
					number: n.number,
					title: n.title,
					state: n.merged ? 'merged' : n.state === 'OPEN' ? 'open' : 'closed',
					draft: !!n.isDraft,
					author: { login: n.author?.login ?? '' },
					createdAt: n.createdAt,
					updatedAt: n.updatedAt,
					url: n.url,
					headRef: n.headRefName,
					headSha: n.headRefOid,
					headRepoUrl: n.headRepository && n.baseRepository && n.headRepository.nameWithOwner !== n.baseRepository.nameWithOwner ? `${n.headRepository.url}.git` : undefined,
					baseRef: n.baseRefName,
					labels: (n.labels?.nodes ?? []).map((l: any) => l.name),
					commentsCount: n.comments?.totalCount,
					assigneeLogins: (n.assignees?.nodes ?? []).map((u: any) => u.login),
					requestedReviewers: (n.reviewRequests?.nodes ?? []).map((r: any) => r.requestedReviewer?.login).filter(Boolean),
					reviewDecision: n.reviewDecision === 'APPROVED' ? 'approved' : n.reviewDecision === 'CHANGES_REQUESTED' ? 'changes_requested' : n.reviewDecision === 'REVIEW_REQUIRED' ? 'review_required' : undefined,
				}),
			);
	}

	async list(state: PrState | 'all', page = 1): Promise<PullRequest[]> {
		const apiState = state === 'open' ? 'open' : state === 'all' ? 'all' : 'closed';
		const list = await this.call<any[]>(`${this.base}/pulls?state=${apiState}&per_page=100&sort=updated&direction=desc&page=${page}`);
		const prs = list.map(pr);
		if (prs.length) {
			try {
				const data = await this.graphql<any>(
					`query($owner: String!, $repo: String!, $numbers: [Int!]) { repository(owner: $owner, name: $repo) { ${prs.map((p) => `p${p.number}: pullRequest(number: ${p.number}) { reviewDecision }`).join(' ')} } }`,
					{ owner: this.owner, repo: this.repo },
				);
				for (const p of prs) {
					const d = data.repository?.[`p${p.number}`]?.reviewDecision;
					p.reviewDecision = d === 'APPROVED' ? 'approved' : d === 'CHANGES_REQUESTED' ? 'changes_requested' : d === 'REVIEW_REQUIRED' ? 'review_required' : undefined;
				}
			} catch {
			}
		}
		if (state === 'merged') {
			return prs.filter((p) => p.state === 'merged');
		}
		if (state === 'closed') {
			return prs.filter((p) => p.state === 'closed');
		}
		return prs;
	}

	async details(n: number): Promise<PrDetails> {
		const [p, commits, files, comments, reviews, reviewComments, requested] = await Promise.all([
			this.call<any>(`${this.base}/pulls/${n}`),
			this.call<any[]>(`${this.base}/pulls/${n}/commits?per_page=250`),
			this.call<any[]>(`${this.base}/pulls/${n}/files?per_page=300`),
			this.call<any[]>(`${this.base}/issues/${n}/comments?per_page=100`),
			this.call<any[]>(`${this.base}/pulls/${n}/reviews?per_page=100`),
			this.call<any[]>(`${this.base}/pulls/${n}/comments?per_page=300`),
			this.call<any>(`${this.base}/pulls/${n}/requested_reviewers`).catch(() => ({ users: [] })),
		]);
		const [state, canMerge] = await Promise.all([this.reviewState(n).catch(() => undefined), this.canPush()]);
		let checks: PrDetails['checks'];
		try {
			const status = await this.call<any>(`${this.base}/commits/${p.head.sha}/status`);
			checks = { state: status.total_count ? status.state : 'none', total: status.total_count || undefined };
		} catch {
			checks = undefined;
		}
		const reviewerMap = new Map<string, PrReviewer>();
		for (const u of requested.users ?? []) {
			reviewerMap.set(u.login, { user: user(u), state: 'pending' });
		}
		for (const r of reviews) {
			const st = r.state === 'APPROVED' ? 'approved' : r.state === 'CHANGES_REQUESTED' ? 'changes_requested' : r.state === 'DISMISSED' ? 'dismissed' : 'commented';
			const prev = reviewerMap.get(r.user?.login);
			if (!prev || st !== 'commented' || prev.state === 'pending') {
				reviewerMap.set(r.user?.login, { user: user(r.user), state: st });
			}
		}
		const timeline: PrTimelineItem[] = [
			...comments.map((c) => ({ id: `c${c.id}`, kind: 'comment' as const, author: user(c.user), createdAt: c.created_at, body: c.body ?? '', reactions: reactionCounts(c.reactions) })),
			...reviews.filter((r) => r.state !== 'PENDING').map((r) => ({ id: `r${r.id}`, kind: 'review' as const, author: user(r.user), createdAt: r.submitted_at ?? r.created_at, body: r.body ?? '', state: r.state })),
			...reviewComments.map((c) => ({
				id: String(c.id),
				kind: 'reviewComment' as const,
				author: user(c.user),
				createdAt: c.created_at,
				body: c.body ?? '',
				path: c.path,
				line: c.line ?? c.original_line ?? undefined,
				side: (c.side ?? 'RIGHT') as 'LEFT' | 'RIGHT',
				diffHunk: c.diff_hunk,
				inReplyTo: c.in_reply_to_id ? String(c.in_reply_to_id) : undefined,
				thread: String(c.in_reply_to_id ?? c.id),
				startLine: c.start_line ?? undefined,
				resolved: state?.threads.get(String(c.in_reply_to_id ?? c.id))?.resolved,
				reactions: reactionCounts(c.reactions),
			})),
			...commits.map((c) => ({ id: `k${c.sha}`, kind: 'commit' as const, author: { login: c.author?.login ?? c.commit?.author?.name ?? '' }, createdAt: c.commit?.author?.date, body: c.commit?.message, sha: c.sha })),
		].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
		return {
			...pr(p),
			body: p.body ?? '',
			baseSha: p.base?.sha,
			mergeable: p.mergeable ?? undefined,
			reviewers: [...reviewerMap.values()],
			assignees: (p.assignees ?? []).map(user),
			timeline,
			commits: commits.map((c) => ({ sha: c.sha, message: c.commit?.message ?? '', author: c.commit?.author?.name ?? '', date: c.commit?.author?.date ?? '' })),
			files: files.map((f) => ({ path: f.filename, origPath: f.previous_filename, status: fileStatus(f.status), additions: f.additions, deletions: f.deletions, viewed: state ? state.viewed.has(f.filename) : undefined })),
			checks,
			canMerge,
			canUpdate: state?.canUpdate ?? canMerge,
		};
	}

	async create(params: CreatePrParams): Promise<PullRequest> {
		const p = await this.call<any>(`${this.base}/pulls`, 'POST', { title: params.title, body: params.body, head: params.head, base: params.base, draft: params.draft });
		if (params.reviewers.length) {
			await this.call(`${this.base}/pulls/${p.number}/requested_reviewers`, 'POST', { reviewers: params.reviewers });
		}
		if (params.assignees?.length) {
			await this.call(`${this.base}/issues/${p.number}/assignees`, 'POST', { assignees: params.assignees });
		}
		if (params.labels?.length) {
			await this.call(`${this.base}/issues/${p.number}/labels`, 'POST', { labels: params.labels });
		}
		return pr(p);
	}

	async merge(n: number, method: 'merge' | 'squash' | 'rebase', commitTitle?: string): Promise<void> {
		await this.call(`${this.base}/pulls/${n}/merge`, 'PUT', { merge_method: method, ...(commitTitle ? { commit_title: commitTitle } : {}) });
	}

	async setState(n: number, state: 'open' | 'closed'): Promise<void> {
		await this.call(`${this.base}/pulls/${n}`, 'PATCH', { state });
	}

	async comment(n: number, body: string): Promise<void> {
		await this.call(`${this.base}/issues/${n}/comments`, 'POST', { body });
	}

	async review(n: number, verdict: 'approve' | 'request_changes' | 'comment', body: string): Promise<void> {
		const event = verdict === 'approve' ? 'APPROVE' : verdict === 'request_changes' ? 'REQUEST_CHANGES' : 'COMMENT';
		await this.call(`${this.base}/pulls/${n}/reviews`, 'POST', { event, body });
	}

	async lineComment(n: number, p: LineCommentParams): Promise<void> {
		if (p.inReplyTo) {
			await this.call(`${this.base}/pulls/${n}/comments/${p.inReplyTo}/replies`, 'POST', { body: p.body });
			return;
		}
		const range = p.startLine && p.startLine < p.line ? { start_line: p.startLine, start_side: p.side } : {};
		await this.call(`${this.base}/pulls/${n}/comments`, 'POST', { body: p.body, commit_id: p.commitSha, path: p.path, line: p.line, side: p.side, ...range });
	}

	async submitReview(n: number, verdict: ReviewVerdict, body: string, comments: LineCommentParams[]): Promise<void> {
		const event = verdict === 'approve' ? 'APPROVE' : verdict === 'request_changes' ? 'REQUEST_CHANGES' : 'COMMENT';
		await this.call(`${this.base}/pulls/${n}/reviews`, 'POST', {
			event,
			body,
			...(comments.length ? { commit_id: comments[0].commitSha, comments: comments.map((c) => ({ path: c.path, line: c.line, side: c.side, body: c.body, ...(c.startLine && c.startLine < c.line ? { start_line: c.startLine, start_side: c.side } : {}) })) } : {}),
		});
	}

	async rerequestReview(n: number, logins: string[]): Promise<void> {
		await this.call(`${this.base}/pulls/${n}/requested_reviewers`, 'POST', { reviewers: logins });
	}

	async update(n: number, patch: PrUpdate): Promise<void> {
		if (patch.title !== undefined || patch.body !== undefined) {
			await this.call(`${this.base}/pulls/${n}`, 'PATCH', { ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.body !== undefined ? { body: patch.body } : {}) });
		}
		if (patch.labels || patch.assignees) {
			await this.call(`${this.base}/issues/${n}`, 'PATCH', { ...(patch.labels ? { labels: patch.labels } : {}), ...(patch.assignees ? { assignees: patch.assignees } : {}) });
		}
		if (patch.reviewers) {
			const current: string[] = ((await this.call<any>(`${this.base}/pulls/${n}/requested_reviewers`)).users ?? []).map((u: any) => u.login);
			const added = patch.reviewers.filter((r) => !current.includes(r));
			const removed = current.filter((r) => !patch.reviewers!.includes(r));
			if (added.length) {
				await this.call(`${this.base}/pulls/${n}/requested_reviewers`, 'POST', { reviewers: added });
			}
			if (removed.length) {
				await this.call(`${this.base}/pulls/${n}/requested_reviewers`, 'DELETE', { reviewers: removed });
			}
		}
	}

	async markReady(n: number): Promise<void> {
		const state = this.reviewStates.get(n) ?? (await this.reviewState(n));
		await this.graphql('mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }', { id: state.id });
	}

	async resolveThread(n: number, thread: string, resolved: boolean): Promise<void> {
		let state = this.reviewStates.get(n);
		if (!state?.threads.has(thread)) {
			state = await this.reviewState(n);
		}
		const id = state.threads.get(thread)?.id;
		if (!id) {
			throw new HostingError(`Review thread ${thread} not found`, 404);
		}
		const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
		await this.graphql(`mutation($id: ID!) { ${mutation}(input: { threadId: $id }) { clientMutationId } }`, { id });
		state.threads.set(thread, { id, resolved });
	}

	async setViewed(n: number, path: string, viewed: boolean): Promise<boolean> {
		const state = this.reviewStates.get(n) ?? (await this.reviewState(n));
		const mutation = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed';
		await this.graphql(`mutation($id: ID!, $path: String!) { ${mutation}(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`, { id: state.id, path });
		return true;
	}

	async candidates(kind: 'users' | 'labels'): Promise<string[]> {
		if (kind === 'labels') {
			return (await this.call<any[]>(`${this.base}/labels?per_page=100`)).map((l) => l.name);
		}
		return (await this.call<any[]>(`${this.base}/assignees?per_page=100`)).map((u) => u.login);
	}

	/** GitHub's assignable and mentionable users with their names (GraphQL); the logins of `/assignees` when that fails. */
	async mentionCandidates(_n?: number, term?: string): Promise<PrUser[]> {
		try {
			const data = await this.graphql<any>(
				'query($owner: String!, $repo: String!, $q: String) { repository(owner: $owner, name: $repo) { assignableUsers(first: 100, query: $q) { nodes { login name } } mentionableUsers(first: 100, query: $q) { nodes { login name } } } }',
				{ owner: this.owner, repo: this.repo, q: term || null },
			);
			const out = new Map<string, PrUser>();
			for (const u of [...(data.repository?.assignableUsers?.nodes ?? []), ...(data.repository?.mentionableUsers?.nodes ?? [])]) {
				if (u?.login && !out.has(u.login)) {
					out.set(u.login, { login: u.login, name: u.name || undefined });
				}
			}
			return [...out.values()];
		} catch {
			return (await this.candidates('users')).map((login) => ({ login }));
		}
	}

	async branchExists(branch: string): Promise<boolean> {
		try {
			await this.call(`${this.base}/branches/${encodeURIComponent(branch)}`);
			return true;
		} catch (e) {
			if (e instanceof HostingError && e.status === 404) {
				return false;
			}
			throw e;
		}
	}

	async findOpen(branch: string, headOwner = this.owner): Promise<PullRequest | undefined> {
		const list = await this.call<any[]>(`${this.base}/pulls?state=open&head=${encodeURIComponent(`${headOwner}:${branch}`)}&per_page=1`);
		return list[0] ? pr(list[0]) : undefined;
	}

	headRefSpec(n: number): string {
		return `refs/pull/${n}/head`;
	}
}

/** Account level calls used by "Share Project on GitHub", "Create Gist" and the clone dialog. */
export async function createGitHubRepository(apiUrl: string, token: string, fetcher: Fetcher, p: { name: string; description: string; private: boolean; org?: string }): Promise<{ cloneUrl: string; sshUrl: string; htmlUrl: string; fullName: string }> {
	const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'Changeline' };
	const path = p.org ? `/orgs/${encodeURIComponent(p.org)}/repos` : '/user/repos';
	const r = await request<any>(fetcher, `${apiUrl}${path}`, headers, 'POST', { name: p.name, description: p.description, private: p.private, auto_init: false });
	return { cloneUrl: r.clone_url, sshUrl: r.ssh_url, htmlUrl: r.html_url, fullName: r.full_name };
}

export async function createGist(apiUrl: string, token: string, fetcher: Fetcher, p: { files: Record<string, string>; description: string; public: boolean }): Promise<string> {
	const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'Changeline' };
	const files = Object.fromEntries(Object.entries(p.files).map(([name, content]) => [name, { content }]));
	const r = await request<any>(fetcher, `${apiUrl}/gists`, headers, 'POST', { description: p.description, public: p.public, files });
	return r.html_url;
}

export async function listUserRepositories(apiUrl: string, token: string, fetcher: Fetcher): Promise<{ fullName: string; cloneUrl: string; sshUrl: string; description?: string; private: boolean; updatedAt: string }[]> {
	const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'Changeline' };
	const all: any[] = [];
	for (let page = 1; page <= 5; page++) {
		const batch = await request<any[]>(fetcher, `${apiUrl}/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`, headers);
		all.push(...batch);
		if (batch.length < 100) {
			break;
		}
	}
	return all.map((r) => ({ fullName: r.full_name, cloneUrl: r.clone_url, sshUrl: r.ssh_url, description: r.description ?? undefined, private: !!r.private, updatedAt: r.updated_at }));
}
