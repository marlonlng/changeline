import { createHash } from 'crypto';
import { CreatePrParams, Fetcher, HostingError, HostingProvider, LineCommentParams, PrDetails, PrFile, PrQuery, PrReviewer, PrState, PrTimelineItem, PrUpdate, PrUser, PullRequest, request, ReviewVerdict, unlessForbidden } from './types';
import { issueReference } from '../shared/issueLinks';
import { gitLabAuthHeaders } from './oauthToken';


function user(u: any): PrUser {
	return { login: u?.username ?? 'ghost', name: u?.name, avatarUrl: u?.avatar_url };
}

function mr(m: any): PullRequest {
	return {
		number: m.iid,
		title: m.title,
		state: m.state === 'merged' ? 'merged' : m.state === 'opened' ? 'open' : 'closed',
		draft: !!(m.draft ?? m.work_in_progress),
		author: user(m.author),
		createdAt: m.created_at,
		updatedAt: m.updated_at,
		url: m.web_url,
		headRef: m.source_branch,
		headSha: m.sha,
		baseRef: m.target_branch,
		labels: m.labels ?? [],
		commentsCount: m.user_notes_count,
		assigneeLogins: (m.assignees ?? []).map((u: any) => u.username),
		requestedReviewers: (m.reviewers ?? []).map((u: any) => u.username),
	};
}

const EMOJI_KEYS: Record<string, string> = { thumbsup: '+1', thumbsdown: '-1', smile: 'laugh', tada: 'hooray', confused: 'confused', heart: 'heart', rocket: 'rocket', eyes: 'eyes' };

/**
 * GitLab's line_range of a comment on several lines: line codes are the SHA-1 of the path plus the old and new line
 * position of each line in the diff, so the unified diff of the file is walked to find them.
 */
export function lineRange(path: string, diff: string, side: 'LEFT' | 'RIGHT', first: number, last: number): { start: object; end: object } | undefined {
	const hash = createHash('sha1').update(path).digest('hex');
	const positions = new Map<number, { old: number; new: number }>();
	let oldPos = 0;
	let newPos = 0;
	for (const line of diff.split('\n')) {
		const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (h) {
			oldPos = Number(h[1]);
			newPos = Number(h[2]);
			continue;
		}
		if (line.startsWith('+')) {
			if (side === 'RIGHT') {
				positions.set(newPos, { old: oldPos, new: newPos });
			}
			newPos++;
		} else if (line.startsWith('-')) {
			if (side === 'LEFT') {
				positions.set(oldPos, { old: oldPos, new: newPos });
			}
			oldPos++;
		} else if (line.startsWith(' ')) {
			positions.set(side === 'RIGHT' ? newPos : oldPos, { old: oldPos, new: newPos });
			oldPos++;
			newPos++;
		}
	}
	const at = (n: number) => {
		const p = positions.get(n);
		return p && { line_code: `${hash}_${p.old}_${p.new}`, type: side === 'RIGHT' ? 'new' : 'old', ...(side === 'RIGHT' ? { new_line: p.new } : { old_line: p.old }) };
	};
	const start = at(first);
	const end = at(last);
	return start && end ? { start, end } : undefined;
}

export class GitLabProvider implements HostingProvider {
	readonly kind = 'gitlab';
	readonly displayName = 'GitLab';

	constructor(
		private readonly apiUrl: string,
		readonly webUrl: string,
		private readonly projectPath: string,
		private readonly token: () => Promise<string>,
		private readonly fetcher: Fetcher,
	) {}

	private async call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
		const token = await this.token();
		return request<T>(this.fetcher, `${this.apiUrl}${path}`, gitLabAuthHeaders(token), method, body);
	}

	private get base(): string {
		return `/projects/${encodeURIComponent(this.projectPath)}`;
	}

	async currentUser(): Promise<PrUser> {
		return user(await this.call<any>('/user'));
	}

	async commitChecks(sha: string): Promise<{ state: 'success' | 'failure' | 'pending' | 'none'; total?: number; url?: string }> {
		const pipelines = await this.call<any[]>(`${this.base}/pipelines?sha=${sha}&per_page=1`);
		const p = pipelines[0];
		if (!p) {
			return { state: 'none' };
		}
		return { state: p.status === 'success' ? 'success' : p.status === 'failed' || p.status === 'canceled' ? 'failure' : 'pending', url: p.web_url };
	}

	async issueInfo(url: string): Promise<{ title: string; state: 'open' | 'closed' | 'merged' } | undefined> {
		const ref = issueReference(url, this.webUrl);
		if (!ref || ref.kind === 'pull') {
			return undefined;
		}
		const d = await this.call<any>(`${this.base}/${ref.kind === 'issue' ? 'issues' : 'merge_requests'}/${ref.number}`);
		return { title: String(d.title ?? ''), state: d.state === 'merged' ? 'merged' : d.state === 'opened' ? 'open' : 'closed' };
	}

	async revokeApproval(n: number): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}/unapprove`, 'POST');
	}

	async react(n: number, comment: PrTimelineItem, reaction: string): Promise<void> {
		const name = ({ '+1': 'thumbsup', '-1': 'thumbsdown', laugh: 'smile', hooray: 'tada', confused: 'confused', heart: 'heart', rocket: 'rocket', eyes: 'eyes' } as Record<string, string>)[reaction] ?? reaction;
		await this.call(`${this.base}/merge_requests/${n}/notes/${comment.id}/award_emoji`, 'POST', { name });
	}

	async editComment(n: number, comment: PrTimelineItem, body: string): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}/notes/${comment.id}`, 'PUT', { body });
	}

	async deleteComment(n: number, comment: PrTimelineItem): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}/notes/${comment.id}`, 'DELETE');
	}

	async uploadFile(name: string, data: Uint8Array): Promise<string> {
		const form = new FormData();
		form.append('file', new Blob([data]), name);
		const token = await this.token();
		const res = await this.fetcher(`${this.apiUrl}${this.base}/uploads`, { method: 'POST', headers: gitLabAuthHeaders(token), body: form });
		if (res.status >= 400) {
			throw new HostingError(`POST ${this.base}/uploads failed: ${res.status}`, res.status);
		}
		return String(((await res.json()) as { markdown?: string }).markdown ?? '');
	}

	/** GitLab "Create Snippet": a personal snippet or one of the project, with one or more files. */
	/** A personal snippet, or one in a project: `inProject` true for the project of this provider, or the path of another project. */
	async createSnippet(params: { title: string; description: string; visibility: 'private' | 'internal' | 'public'; files: { name: string; content: string }[]; inProject: boolean | string }): Promise<string> {
		const body = { title: params.title, description: params.description, visibility: params.visibility, files: params.files.map((f) => ({ file_path: f.name, content: f.content })) };
		const path = typeof params.inProject === 'string' ? `/projects/${encodeURIComponent(params.inProject)}/snippets` : params.inProject ? `${this.base}/snippets` : '/snippets';
		const created = await this.call<{ web_url: string }>(path, 'POST', body);
		return created.web_url;
	}

	/** Projects the user is a member of, for the project of a snippet. */
	async memberProjects(): Promise<string[]> {
		const out: string[] = [];
		for (let page = 1; page <= 20; page++) {
			const list = await this.call<any[]>(`/projects?membership=true&per_page=100&page=${page}&order_by=last_activity_at&simple=true`);
			out.push(...list.map((p) => String(p.path_with_namespace)));
			if (list.length < 100) {
				break;
			}
		}
		return out;
	}

	async protectedBranches(): Promise<string[]> {
		return (await this.call<any[]>(`${this.base}/protected_branches?per_page=100`)).map((b) => String(b.name));
	}

	/** GitLab's merge request parameters for the filters, sort and text. */
	async search(state: PrState | 'all', q: PrQuery, page = 1): Promise<PullRequest[]> {
		const apiState = state === 'open' ? 'opened' : state;
		const [orderBy, sort] = (
			{ updated: ['updated_at', 'desc'], leastUpdated: ['updated_at', 'asc'], newest: ['created_at', 'desc'], oldest: ['created_at', 'asc'], comments: ['updated_at', 'desc'], leastComments: ['updated_at', 'desc'] } as const
		)[q.sort ?? 'updated'];
		const params = new URLSearchParams({ state: apiState, per_page: '100', order_by: orderBy, sort, page: String(page) });
		if (q.author) {
			params.set('author_username', q.author);
		}
		if (q.label) {
			params.set('labels', q.label);
		}
		if (q.assignee) {
			params.set('assignee_username', q.assignee);
		}
		if (q.reviewer) {
			params.set('reviewer_username', q.reviewer);
		}
		if (q.text) {
			params.set('search', q.text);
		}
		return (await this.call<any[]>(`${this.base}/merge_requests?${params}`)).map(mr);
	}

	async list(state: PrState | 'all', page = 1): Promise<PullRequest[]> {
		const apiState = state === 'open' ? 'opened' : state;
		const list = (await this.call<any[]>(`${this.base}/merge_requests?state=${apiState}&per_page=100&order_by=updated_at&page=${page}`)).map(mr);
		await Promise.all(
			list
				.filter((m) => m.state === 'open')
				.slice(0, 30)
				.map(async (m) => {
					const a = await this.call<any>(`${this.base}/merge_requests/${m.number}/approvals`).catch(() => undefined);
					if (a) {
						m.reviewDecision = (a.approved_by ?? []).length ? 'approved' : 'review_required';
					}
				}),
		);
		return list;
	}

	async details(n: number): Promise<PrDetails> {
		const [m, commits, changes, notes, approvals, discussions] = await Promise.all([
			this.call<any>(`${this.base}/merge_requests/${n}`),
			this.call<any[]>(`${this.base}/merge_requests/${n}/commits?per_page=100`),
			this.call<any>(`${this.base}/merge_requests/${n}/changes`),
			unlessForbidden(this.call<any[]>(`${this.base}/merge_requests/${n}/notes?sort=asc&per_page=100`), undefined),
			this.call<any>(`${this.base}/merge_requests/${n}/approvals`).catch(() => ({ approved_by: [] })),
			this.call<any[]>(`${this.base}/merge_requests/${n}/discussions?per_page=100`).catch(() => []),
		]);
		const reviewState = new Map<string, PrReviewer['state']>();
		for (const r of await this.call<any[]>(`${this.base}/merge_requests/${n}/reviewers`).catch(() => [])) {
			const state = r.state === 'requested_changes' ? 'changes_requested' : r.state === 'approved' ? 'approved' : r.state === 'reviewed' || r.state === 'unapproved' ? 'commented' : 'pending';
			reviewState.set(String(r.user?.username), state);
		}
		const reviewers: PrReviewer[] = (m.reviewers ?? []).map((r: any) => ({ user: user(r), state: reviewState.get(String(r.username)) ?? ('pending' as const) }));
		for (const a of approvals.approved_by ?? []) {
			const existing = reviewers.find((r) => r.user.login === a.user?.username);
			if (existing) {
				existing.state = 'approved';
			} else {
				reviewers.push({ user: user(a.user), state: 'approved' });
			}
		}
		const positioned = new Map<string, any>();
		for (const d of discussions) {
			for (const note of d.notes ?? []) {
				if (note.position) {
					positioned.set(String(note.id), { ...note, discussionId: d.id, first: d.notes[0].id });
				}
			}
		}
		const timeline: PrTimelineItem[] = (notes ?? []).map((n: any) => {
			const pos = positioned.get(String(n.id));
			if (pos) {
				return {
					id: String(n.id),
					kind: 'reviewComment' as const,
					author: user(n.author),
					createdAt: n.created_at,
					body: n.body,
					path: pos.position.new_path ?? pos.position.old_path,
					line: pos.position.new_line ?? pos.position.old_line,
					side: pos.position.new_line ? ('RIGHT' as const) : ('LEFT' as const),
					inReplyTo: pos.first !== n.id ? `d:${pos.discussionId}` : undefined,
					thread: `d:${pos.discussionId}`,
					resolved: pos.resolvable ? !!pos.resolved : undefined,
				};
			}
			return { id: String(n.id), kind: n.system ? ('event' as const) : ('comment' as const), author: user(n.author), createdAt: n.created_at, body: n.body };
		});
		for (const c of commits) {
			timeline.push({ id: `k${c.id}`, kind: 'commit', author: { login: c.author_name }, createdAt: c.created_at, body: c.message, sha: c.id });
		}
		timeline.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
		const commented = timeline.filter((t) => t.kind === 'comment' || t.kind === 'reviewComment').slice(-30);
		await Promise.all(
			commented.map(async (t) => {
				const awards = await this.call<any[]>(`${this.base}/merge_requests/${n}/notes/${t.id}/award_emoji`).catch(() => []);
				const counts: Record<string, number> = {};
				for (const a of awards) {
					const key = EMOJI_KEYS[a.name] ?? a.name;
					counts[key] = (counts[key] ?? 0) + 1;
				}
				if (Object.keys(counts).length) {
					t.reactions = counts;
				}
			}),
		);
		const files: PrFile[] = (changes.changes ?? []).map((c: any) => ({
			path: c.new_path,
			origPath: c.renamed_file ? c.old_path : undefined,
			status: c.new_file ? 'A' : c.deleted_file ? 'D' : c.renamed_file ? 'R' : 'M',
			additions: (c.diff?.match(/^\+(?!\+\+)/gm) ?? []).length,
			deletions: (c.diff?.match(/^-(?!--)/gm) ?? []).length,
		}));
		const pipeline = m.head_pipeline ?? m.pipeline;
		return {
			...mr(m),
			body: m.description ?? '',
			baseSha: m.diff_refs?.base_sha ?? '',
			mergeable: m.merge_status ? m.merge_status === 'can_be_merged' : undefined,
			reviewers,
			assignees: (m.assignees ?? (m.assignee ? [m.assignee] : [])).map(user),
			timeline,
			commits: commits.map((c: any) => ({ sha: c.id, message: c.message, author: c.author_name, date: c.created_at })),
			files,
			checks: pipeline ? { state: pipeline.status === 'success' ? 'success' : pipeline.status === 'failed' ? 'failure' : 'pending', pipeline: pipeline.status } : { state: 'none' },
			commentsHidden: notes ? undefined : true,
			canMerge: typeof m.user?.can_merge === 'boolean' ? m.user.can_merge : undefined,
			canUpdate: typeof m.user?.can_merge === 'boolean' ? m.user.can_merge : undefined,
		};
	}

	async create(params: CreatePrParams): Promise<PullRequest> {
		const ids = async (names: string[]) => (await Promise.all(names.map((u) => this.call<any[]>(`/users?username=${encodeURIComponent(u)}`)))).map((list) => list[0]?.id).filter((id): id is number => typeof id === 'number');
		const reviewerIds = params.reviewers.length ? await ids(params.reviewers) : [];
		const assigneeIds = params.assignees?.length ? await ids(params.assignees) : [];
		const fromFork = !!params.headProject && params.headProject !== this.projectPath;
		const target = fromFork ? await this.call<any>(this.base) : undefined;
		const m = await this.call<any>(fromFork ? `/projects/${encodeURIComponent(params.headProject!)}/merge_requests` : `${this.base}/merge_requests`, 'POST', {
			target_project_id: target?.id,
			source_branch: params.head,
			target_branch: params.base,
			title: params.draft && !/^draft:/i.test(params.title) ? `Draft: ${params.title}` : params.title,
			description: params.body,
			reviewer_ids: reviewerIds.length ? reviewerIds : undefined,
			assignee_ids: assigneeIds.length ? assigneeIds : undefined,
			labels: params.labels?.length ? params.labels.join(',') : undefined,
			squash: params.squash,
			remove_source_branch: params.removeSourceBranch,
		});
		return mr(m);
	}

	async merge(n: number, method: 'merge' | 'squash' | 'rebase', commitTitle?: string): Promise<void> {
		if (method === 'rebase') {
			await this.call(`${this.base}/merge_requests/${n}/rebase`, 'PUT');
		}
		await this.call(`${this.base}/merge_requests/${n}/merge`, 'PUT', { squash: method === 'squash', ...(commitTitle ? { squash_commit_message: commitTitle } : {}) });
	}

	async setState(n: number, state: 'open' | 'closed'): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}`, 'PUT', { state_event: state === 'open' ? 'reopen' : 'close' });
	}

	async comment(n: number, body: string): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}/notes`, 'POST', { body });
	}

	async review(n: number, verdict: 'approve' | 'request_changes' | 'comment', body: string): Promise<void> {
		if (verdict === 'approve') {
			await this.call(`${this.base}/merge_requests/${n}/approve`, 'POST');
		} else if (verdict === 'request_changes') {
			await this.call(`${this.base}/merge_requests/${n}/unapprove`, 'POST').catch(() => undefined);
		}
		if (body.trim() || verdict === 'request_changes') {
			await this.comment(n, body.trim() || 'Changes requested.');
		}
	}

	async lineComment(n: number, p: LineCommentParams): Promise<void> {
		if (p.inReplyTo?.startsWith('d:')) {
			await this.call(`${this.base}/merge_requests/${n}/discussions/${p.inReplyTo.slice(2)}/notes`, 'POST', { body: p.body });
			return;
		}
		const m = await this.call<any>(`${this.base}/merge_requests/${n}`);
		const position = {
			position_type: 'text',
			base_sha: m.diff_refs?.base_sha ?? p.baseSha,
			start_sha: m.diff_refs?.start_sha ?? p.baseSha,
			head_sha: m.diff_refs?.head_sha ?? p.commitSha,
			new_path: p.path,
			old_path: p.path,
			...(p.side === 'RIGHT' ? { new_line: p.line } : { old_line: p.line }),
		};
		if (p.startLine && p.startLine < p.line) {
			const changes = await this.call<any>(`${this.base}/merge_requests/${n}/changes`).catch(() => undefined);
			const diff = (changes?.changes ?? []).find((c: any) => c.new_path === p.path || c.old_path === p.path)?.diff;
			const range = diff ? lineRange(p.path, diff, p.side, p.startLine, p.line) : undefined;
			if (range) {
				try {
					await this.call(`${this.base}/merge_requests/${n}/discussions`, 'POST', { body: p.body, position: { ...position, line_range: range } });
					return;
				} catch {
				}
			}
		}
		await this.call(`${this.base}/merge_requests/${n}/discussions`, 'POST', { body: p.body, position });
	}

	async submitReview(n: number, verdict: ReviewVerdict, body: string, comments: LineCommentParams[]): Promise<void> {
		for (const c of comments) {
			await this.lineComment(n, c);
		}
		await this.review(n, verdict, body);
	}

	private async userIds(names: string[]): Promise<number[]> {
		const found = await Promise.all(names.map((u) => this.call<any[]>(`/users?username=${encodeURIComponent(u)}`)));
		return found.map((list) => list[0]?.id).filter((id): id is number => typeof id === 'number');
	}

	async update(n: number, patch: PrUpdate): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}`, 'PUT', {
			...(patch.title !== undefined ? { title: patch.title } : {}),
			...(patch.body !== undefined ? { description: patch.body } : {}),
			...(patch.labels ? { labels: patch.labels.join(',') } : {}),
			...(patch.assignees ? { assignee_ids: await this.userIds(patch.assignees) } : {}),
			...(patch.reviewers ? { reviewer_ids: await this.userIds(patch.reviewers) } : {}),
		});
	}

	async changedPaths(from: string, to: string): Promise<string[]> {
		const res = await this.call<{ diffs?: { old_path?: string; new_path?: string }[] }>(`${this.base}/repository/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
		return [...new Set((res.diffs ?? []).flatMap((d) => [d.old_path, d.new_path]).filter((p): p is string => !!p))];
	}

	/** GitLab has no REST call for it: the GraphQL mutation mergeRequestReviewerRereview, per reviewer. */
	async rerequestReview(n: number, logins: string[]): Promise<void> {
		const token = await this.token();
		const url = this.apiUrl.replace(/\/v4\/?$/, '/graphql');
		for (const id of await this.userIds(logins)) {
			const res = await request<{ data?: { mergeRequestReviewerRereview?: { errors?: string[] } }; errors?: { message?: string }[] }>(
				this.fetcher,
				url,
				token ? { Authorization: `Bearer ${token}` } : {},
				'POST',
				{
					query: 'mutation($projectPath: ID!, $iid: String!, $userId: UserID!) { mergeRequestReviewerRereview(input: { projectPath: $projectPath, iid: $iid, userId: $userId }) { errors } }',
					variables: { projectPath: this.projectPath, iid: String(n), userId: `gid://gitlab/User/${id}` },
				},
			);
			const errors = [...(res?.errors ?? []).map((e) => e.message ?? ''), ...(res?.data?.mergeRequestReviewerRereview?.errors ?? [])].filter(Boolean);
			if (errors.length) {
				throw new HostingError(errors.join(', '), 400);
			}
		}
	}

	async markReady(n: number, title: string): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}`, 'PUT', { title: title.replace(/^\s*(draft:|\[draft\]|\(draft\)|wip:)\s*/i, '') });
	}

	async resolveThread(n: number, thread: string, resolved: boolean): Promise<void> {
		await this.call(`${this.base}/merge_requests/${n}/discussions/${encodeURIComponent(thread.replace(/^d:/, ''))}`, 'PUT', { resolved });
	}

	async setViewed(): Promise<boolean> {
		return false;
	}

	async candidates(kind: 'users' | 'labels'): Promise<string[]> {
		if (kind === 'labels') {
			return (await this.call<any[]>(`${this.base}/labels?per_page=100`)).map((l) => l.name);
		}
		return (await this.call<any[]>(`${this.base}/members/all?per_page=100`)).map((u) => u.username);
	}

	/**
	 * Like JetBrains: the participants of the merge request first, then the members of the project; from three
	 * characters on the members are searched on the server and matching groups are added.
	 */
	async mentionCandidates(n?: number, term = ''): Promise<PrUser[]> {
		const search = term.length >= 3;
		const [participants, members, groups] = await Promise.all([
			n ? this.call<any[]>(`${this.base}/merge_requests/${n}/participants`).catch(() => []) : Promise.resolve([]),
			this.call<any[]>(`${this.base}/members/all?per_page=100${search ? `&query=${encodeURIComponent(term)}` : ''}`).catch(() => []),
			search ? this.call<any[]>(`/groups?search=${encodeURIComponent(term)}&per_page=20`).catch(() => []) : Promise.resolve([]),
		]);
		const out = new Map<string, PrUser>();
		for (const u of [...participants, ...members]) {
			if (u?.username && !out.has(u.username)) {
				out.set(u.username, { login: u.username, name: u.name || undefined, avatarUrl: u.avatar_url });
			}
		}
		for (const g of groups) {
			if (g?.full_path && !out.has(g.full_path)) {
				out.set(g.full_path, { login: g.full_path, name: g.name || undefined });
			}
		}
		return [...out.values()];
	}

	async branchExists(branch: string): Promise<boolean> {
		try {
			await this.call(`${this.base}/repository/branches/${encodeURIComponent(branch)}`);
			return true;
		} catch (e) {
			if (e instanceof HostingError && e.status === 404) {
				return false;
			}
			throw e;
		}
	}

	async findOpen(branch: string): Promise<PullRequest | undefined> {
		const list = await this.call<any[]>(`${this.base}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}&per_page=1`);
		return list[0] ? mr(list[0]) : undefined;
	}

	headRefSpec(n: number): string {
		return `refs/merge-requests/${n}/head`;
	}
}
