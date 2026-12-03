
export type PrState = 'open' | 'closed' | 'merged';

export interface PrUser {
	login: string;
	name?: string;
	avatarUrl?: string;
}

export interface PrQuery {
	text?: string;
	author?: string;
	label?: string;
	assignee?: string;
	reviewer?: string;
	sort?: 'updated' | 'leastUpdated' | 'newest' | 'oldest' | 'comments' | 'leastComments';
}

export interface PullRequest {
	number: number;
	title: string;
	state: PrState;
	draft: boolean;
	author: PrUser;
	createdAt: string;
	updatedAt: string;
	url: string;
	headRef: string;
	headSha: string;
	headRepoUrl?: string;
	baseRef: string;
	labels: string[];
	commentsCount?: number;
	assigneeLogins?: string[];
	requestedReviewers?: string[];
	reviewDecision?: 'approved' | 'changes_requested' | 'review_required';
}

export interface PrReviewer {
	user: PrUser;
	state: 'approved' | 'changes_requested' | 'commented' | 'pending' | 'dismissed';
}

export interface PrTimelineItem {
	id: string;
	kind: 'comment' | 'review' | 'reviewComment' | 'commit' | 'event';
	author?: PrUser;
	createdAt: string;
	body?: string;
	state?: string;
	path?: string;
	line?: number;
	side?: 'LEFT' | 'RIGHT';
	diffHunk?: string;
	inReplyTo?: string;
	thread?: string;
	sha?: string;
	startLine?: number;
	resolved?: boolean;
	reactions?: Record<string, number>;
}

export interface PrFile {
	path: string;
	origPath?: string;
	status: 'A' | 'M' | 'D' | 'R';
	additions: number;
	deletions: number;
	viewed?: boolean;
}

export interface PrCommit {
	sha: string;
	message: string;
	author: string;
	date: string;
}

export interface PrDetails extends PullRequest {
	body: string;
	baseSha: string;
	mergeable?: boolean;
	reviewers: PrReviewer[];
	assignees: PrUser[];
	timeline: PrTimelineItem[];
	commits: PrCommit[];
	files: PrFile[];
	checks?: { state: 'success' | 'failure' | 'pending' | 'none'; total?: number; pipeline?: string };
	commentsHidden?: boolean;
	/** Whether the signed in user may merge the request (GitHub push access, GitLab `user.can_merge`); undefined when unknown. */
	canMerge?: boolean;
	/** Whether the signed in user may close or reopen the request (GitHub `viewerCanUpdate`); undefined when unknown. */
	canUpdate?: boolean;
	/** Whether the head branch still exists on the remote, for Restore Branch of merged and closed requests. */
	headBranchExists?: boolean;
}

export interface CreatePrParams {
	title: string;
	body: string;
	head: string;
	/** GitLab: the project the head branch is pushed to when it is not the base project (a fork). */
	headProject?: string;
	base: string;
	draft: boolean;
	reviewers: string[];
	assignees?: string[];
	labels?: string[];
	squash?: boolean;
	removeSourceBranch?: boolean;
}

export interface LineCommentParams {
	body: string;
	path: string;
	line: number;
	side: 'LEFT' | 'RIGHT';
	commitSha: string;
	baseSha: string;
	inReplyTo?: string;
	/** First line of a comment on several lines (GitHub). */
	startLine?: number;
}

export interface PrUpdate {
	title?: string;
	body?: string;
	labels?: string[];
	assignees?: string[];
	reviewers?: string[];
}

export type ReviewVerdict = 'approve' | 'request_changes' | 'comment';

export interface HostingProvider {
	readonly kind: 'github' | 'gitlab';
	readonly displayName: string;
	readonly webUrl: string;
	currentUser(): Promise<PrUser>;
	/** Names or patterns of the branches the hosting service protects, for "Load branch protection rules". */
	protectedBranches(): Promise<string[]>;
	/** Takes back the own approval (GitLab "Revoke approval"; GitHub dismisses the own approving review). */
	revokeApproval(n: number): Promise<void>;
	/** Adds a reaction (emoji name like "+1", "heart") to a comment of the timeline. */
	react(n: number, comment: PrTimelineItem, reaction: string): Promise<void>;
	/** Changes the text of an own comment (timeline comment, review comment or the text of a review). */
	editComment(n: number, comment: PrTimelineItem, body: string): Promise<void>;
	/** Deletes an own comment or review comment. */
	deleteComment(n: number, comment: PrTimelineItem): Promise<void>;
	/** Uploads a file for a comment and returns the Markdown that links it (GitLab; undefined where the service has no upload API). */
	uploadFile?(name: string, data: Uint8Array): Promise<string>;
	/** CI status of a commit (GitHub checks and statuses, GitLab pipelines), shown in the commit details of the log. */
	commitChecks(sha: string): Promise<{ state: 'success' | 'failure' | 'pending' | 'none'; total?: number; url?: string }>;
	/** Title and state of the issue or request an issue link of this repository points to (the issue preview of the log). */
	issueInfo(url: string): Promise<{ title: string; state: 'open' | 'closed' | 'merged' } | undefined>;
	list(state: PrState | 'all', page?: number): Promise<PullRequest[]>;
	/** The list filtered and sorted by the server (JetBrains' search and filters of the pull request list). */
	search?(state: PrState | 'all', query: PrQuery, page?: number): Promise<PullRequest[]>;
	details(n: number): Promise<PrDetails>;
	create(params: CreatePrParams): Promise<PullRequest>;
	merge(n: number, method: 'merge' | 'squash' | 'rebase', commitTitle?: string): Promise<void>;
	setState(n: number, state: 'open' | 'closed'): Promise<void>;
	comment(n: number, body: string): Promise<void>;
	review(n: number, verdict: 'approve' | 'request_changes' | 'comment', body: string): Promise<void>;
	lineComment(n: number, params: LineCommentParams): Promise<void>;
	/** Submits a review with the comments collected while reviewing (JetBrains: Start Review, then Submit). */
	submitReview(n: number, verdict: ReviewVerdict, body: string, comments: LineCommentParams[]): Promise<void>;
	update(n: number, patch: PrUpdate): Promise<void>;
	markReady(n: number, title: string): Promise<void>;
	/** Paths changed between two commits of the request, for resetting the viewed state kept in the workspace. */
	changedPaths?(from: string, to: string): Promise<string[]>;
	/** Asks the reviewers for a new review after they reviewed (JetBrains: Re-request Review). */
	rerequestReview(n: number, logins: string[]): Promise<void>;
	resolveThread(n: number, thread: string, resolved: boolean): Promise<void>;
	/** Stores the viewed state of a file on the server; false when the server has none, so the caller keeps it locally. */
	setViewed(n: number, path: string, viewed: boolean): Promise<boolean>;
	/** User names that can be reviewers or assignees, or the labels of the project. */
	candidates(kind: 'users' | 'labels'): Promise<string[]>;
	/**
	 * Users (and GitLab groups) for @-mentions with their full names: the participants of request `n` first, then the
	 * users of the project; `term` searches on the server.
	 */
	mentionCandidates(n?: number, term?: string): Promise<PrUser[]>;
	/** Whether a branch exists in the repository of the provider. */
	branchExists(branch: string): Promise<boolean>;
	/** The open request whose head is `branch` (of the fork of `headOwner` on GitHub), if there is one. */
	findOpen(branch: string, headOwner?: string): Promise<PullRequest | undefined>;
	/** Ref name that contains the head of the request on the base remote. */
	headRefSpec(n: number): string;
}

export class HostingError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

/** Resolves to `fallback` when the server refuses the request for lack of permissions (401 / 403). */
export function unlessForbidden<T>(p: Promise<T>, fallback: T): Promise<T> {
	return p.catch((e) => {
		if (e instanceof HostingError && (e.status === 401 || e.status === 403)) {
			return fallback;
		}
		throw e;
	});
}

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string | FormData }) => Promise<{ status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export async function request<T>(fetcher: Fetcher, url: string, headers: Record<string, string>, method = 'GET', body?: unknown): Promise<T> {
	const res = await fetcher(url, { method, headers: { Accept: 'application/json', ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
	if (res.status >= 400) {
		let message = `${res.status}`;
		try {
			const j = (await res.json()) as { message?: string; error?: string; errors?: { message?: string }[] };
			message = j.message ?? j.error ?? message;
			if (j.errors?.length) {
				message += ': ' + j.errors.map((e) => e.message ?? JSON.stringify(e)).join(', ');
			}
		} catch {
		}
		throw new HostingError(`${method} ${new URL(url).pathname} failed: ${message}`, res.status);
	}
	if (res.status === 204) {
		return undefined as T;
	}
	const text = await res.text();
	return (text ? JSON.parse(text) : undefined) as T;
}
