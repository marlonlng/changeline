import * as path from 'path';
import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import type { HostingProvider, LineCommentParams, PrDetails, PrTimelineItem } from '../hosting/types';

export interface PrEditorReview {
	n: number;
	repo: Repository;
	details: PrDetails;
	provider: HostingProvider;
	pending: () => LineCommentParams[];
	addPending: (c: LineCommentParams) => Promise<void>;
	/** Changes the text of the pending comment at `index` of the pending review. */
	editPending?: (index: number, body: string) => Promise<void>;
	/** Takes the pending comment at `index` out of the pending review. */
	removePending?: (index: number) => Promise<void>;
	reload: () => Promise<void>;
	/** Login of the signed in user: own comments can be edited and deleted. */
	me?: string;
	applySuggestion?: (commentId: string, commit: boolean) => Promise<void>;
}

const EMOJI: Record<string, string> = { '+1': '👍', '-1': '👎', laugh: '😄', hooray: '🎉', confused: '😕', heart: '❤️', rocket: '🚀', eyes: '👀' };

/** An emoji as the icon of a comment reaction. */
function emojiIcon(emoji: string): vscode.Uri {
	return vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><text x="0" y="13" font-size="13">${emoji}</text></svg>`)}`);
}

/** A review comment shown in the editor, with the timeline item it stands for. */
export interface PrEditorComment extends vscode.Comment {
	item?: PrTimelineItem;
	thread?: vscode.CommentThread;
	/** Index in the pending review of a comment that is not submitted yet. */
	pendingIndex?: number;
}

/** Whether two comments of the editor stand for the same review comment (a posted one or a pending one). */
function sameComment(a: PrEditorComment, b: PrEditorComment): boolean {
	return b.item ? a.item?.id === b.item.id : b.pendingIndex !== undefined && a.pendingIndex === b.pendingIndex;
}

/**
 * Review comments of the checked out pull request in the editor, like JetBrains shows them while the branch of a
 * request is checked out: threads at their lines, replies, new single or review comments and resolving threads.
 */
export class PrEditorComments implements vscode.Disposable {
	private controller?: vscode.CommentController;
	private threads: vscode.CommentThread[] = [];
	private readonly ids = new WeakMap<vscode.CommentThread, string>();
	private review?: PrEditorReview;

	get active(): PrEditorReview | undefined {
		return this.review;
	}

	/** Which review comments the editor shows (Review Mode options): all, only unresolved ones, or none. */
	commentFilter: 'all' | 'unresolved' | 'none' = 'all';

	setCommentFilter(filter: 'all' | 'unresolved' | 'none'): void {
		this.commentFilter = filter;
		if (this.review) {
			this.show(this.review);
		}
	}

	/** Number of threads shown, for tests. */
	get threadCount(): number {
		return this.threads.length;
	}

	show(review: PrEditorReview): void {
		this.review = review;
		void vscode.commands.executeCommand('setContext', 'changeline.prCanUpload', !!review.provider.uploadFile);
		const controller = this.ensureController();
		this.clearThreads();
		if (this.commentFilter === 'none') {
			return;
		}
		const byThread = new Map<string, PrTimelineItem[]>();
		for (const item of review.details.timeline) {
			if (item.kind === 'reviewComment' && item.path && item.line && (item.side ?? 'RIGHT') === 'RIGHT') {
				const key = item.thread ?? item.id;
				byThread.set(key, [...(byThread.get(key) ?? []), item]);
			}
		}
		for (const [id, items] of byThread) {
			const first = items[0];
			if (this.commentFilter === 'unresolved' && first.resolved) {
				continue;
			}
			const thread = controller.createCommentThread(this.uri(first.path!), this.lineRange(first.line!), []);
			thread.comments = items.map((c) => ({
				...this.comment(c.author?.login ?? '', c.body ?? '', c.createdAt),
				item: c,
				thread,
				reactions: Object.entries(EMOJI).map(([key, label]) => ({ label, iconPath: emojiIcon(label), count: c.reactions?.[key] ?? 0, authorHasReacted: false })),
				contextValue: [review.me && c.author?.login === review.me ? 'changeline-own' : '', /```suggestion\b/.test(c.body ?? '') ? 'changeline-suggestion' : ''].filter(Boolean).join(';') || undefined,
			}));
			thread.canReply = true;
			thread.contextValue = first.resolved ? 'changeline-resolved' : first.resolved === false ? 'changeline-unresolved' : 'changeline-thread';
			if (first.resolved !== undefined) {
				thread.state = first.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
			}
			thread.collapsibleState = first.resolved ? vscode.CommentThreadCollapsibleState.Collapsed : vscode.CommentThreadCollapsibleState.Expanded;
			this.ids.set(thread, id);
			this.threads.push(thread);
		}
		review.pending().forEach((c, i) => {
			const thread = controller.createCommentThread(this.uri(c.path), this.lineRange(c.line), []);
			const comment: PrEditorComment = {
				...this.comment(review.me ?? vscode.l10n.t('Pending'), c.body),
				label: vscode.l10n.t('Pending'),
				pendingIndex: i,
				thread,
				contextValue: review.editPending && review.removePending ? 'changeline-own;changeline-pending' : 'changeline-pending',
			};
			thread.comments = [comment];
			thread.canReply = false;
			thread.contextValue = 'changeline-pending';
			thread.label = vscode.l10n.t('Pending review comment');
			this.threads.push(thread);
		});
	}

	hide(): void {
		this.review = undefined;
		void vscode.commands.executeCommand('setContext', 'changeline.prCanUpload', false);
		this.clearThreads();
	}

	/**
	 * GitLab's Upload File in a comment box of the editor: uploads a picked file and posts the typed text with the
	 * Markdown link of the file, as a reply or a new single comment.
	 */
	async uploadAndComment(reply: vscode.CommentReply): Promise<void> {
		const r = this.review;
		if (!r?.provider.uploadFile) {
			return;
		}
		const picked = await vscode.window.showOpenDialog({ canSelectMany: false, title: vscode.l10n.t('Upload File and Comment') });
		if (!picked?.[0]) {
			return;
		}
		const markdown = await r.provider.uploadFile(path.basename(picked[0].fsPath), await vscode.workspace.fs.readFile(picked[0]));
		await this.submit({ thread: reply.thread, text: [reply.text.trim(), markdown].filter(Boolean).join('\n') }, 'single');
	}

	/** Posts the text of a reply box: a reply to an existing thread, or a new single comment or review comment. */
	async submit(reply: vscode.CommentReply, mode: 'single' | 'review'): Promise<void> {
		const r = this.review;
		const text = reply.text.trim();
		if (!r || !text) {
			return;
		}
		const line = (reply.thread.range?.end.line ?? 0) + 1;
		const start = (reply.thread.range?.start.line ?? 0) + 1;
		const params: LineCommentParams = { body: text, path: r.repo.relativePath(reply.thread.uri.fsPath), line, side: 'RIGHT', commitSha: r.details.headSha, baseSha: r.details.baseSha, inReplyTo: this.ids.get(reply.thread), startLine: start < line ? start : undefined };
		if (mode === 'review' && !params.inReplyTo) {
			await r.addPending(params);
		} else {
			await r.provider.lineComment(r.n, params);
		}
		if (!this.ids.has(reply.thread)) {
			reply.thread.dispose();
		}
		await r.reload();
	}

	/** Edit of an own comment in the editor: switches it to editing mode, Save posts the new text. */
	startEdit(comment: PrEditorComment): void {
		const thread = comment.thread;
		if (thread) {
			thread.comments = thread.comments.map((c) => (sameComment(c as PrEditorComment, comment) ? { ...c, mode: vscode.CommentMode.Editing } : c));
		}
	}

	cancelEdit(comment: PrEditorComment): void {
		const thread = comment.thread;
		if (thread) {
			const original = comment.pendingIndex !== undefined ? this.review?.pending()[comment.pendingIndex]?.body : comment.item?.body;
			thread.comments = thread.comments.map((c) => (sameComment(c as PrEditorComment, comment) ? { ...c, body: new vscode.MarkdownString(original ?? ''), mode: vscode.CommentMode.Preview } : c));
		}
	}

	async saveEdit(comment: PrEditorComment): Promise<void> {
		const r = this.review;
		const text = typeof comment.body === 'string' ? comment.body : comment.body.value;
		if (r && comment.pendingIndex !== undefined && r.editPending && text.trim()) {
			await r.editPending(comment.pendingIndex, text);
			await r.reload();
		} else if (r && comment.item && text.trim()) {
			await r.provider.editComment(r.n, comment.item, text);
			await r.reload();
		}
	}

	async delete(comment: PrEditorComment): Promise<void> {
		const r = this.review;
		const pending = comment.pendingIndex !== undefined && !!r?.removePending;
		if (r && (comment.item || pending) && (await vscode.window.showWarningMessage(vscode.l10n.t('Delete this comment?'), { modal: true }, vscode.l10n.t('Delete'))) === vscode.l10n.t('Delete')) {
			if (pending) {
				await r.removePending!(comment.pendingIndex!);
			} else {
				await r.provider.deleteComment(r.n, comment.item!);
			}
			await r.reload();
		}
	}

	async resolve(thread: vscode.CommentThread, resolved: boolean): Promise<void> {
		const r = this.review;
		const id = this.ids.get(thread);
		if (r && id) {
			await r.provider.resolveThread(r.n, id, resolved);
			await r.reload();
		}
	}

	dispose(): void {
		this.clearThreads();
		this.controller?.dispose();
	}

	/** Apply Suggestion (and commit it) from a review comment in the editor. */
	async applySuggestion(comment: PrEditorComment, commit: boolean): Promise<void> {
		const r = this.review;
		if (r?.applySuggestion && comment.item) {
			await r.applySuggestion(comment.item.id, commit);
		}
	}

	private ensureController(): vscode.CommentController {
		if (!this.controller) {
			this.controller = vscode.comments.createCommentController('changeline.pr', vscode.l10n.t('Pull Request'));
			this.controller.reactionHandler = async (comment: vscode.Comment, reaction: vscode.CommentReaction) => {
				const r = this.review;
				const item = (comment as PrEditorComment).item;
				const key = Object.entries(EMOJI).find(([, label]) => label === reaction.label)?.[0];
				if (r && item && key) {
					await r.provider.react(r.n, item, key);
					await r.reload();
				}
			};
			this.controller.options = { placeHolder: vscode.l10n.t('Leave a comment'), prompt: vscode.l10n.t('Comment on the pull request') };
			this.controller.commentingRangeProvider = {
				provideCommentingRanges: (doc) => {
					const r = this.review;
					if (!r || doc.uri.scheme !== 'file' || !r.repo.contains(doc.uri.fsPath)) {
						return [];
					}
					const rel = r.repo.relativePath(doc.uri.fsPath);
					return r.details.files.some((f) => f.path === rel && f.status !== 'D') ? [new vscode.Range(0, 0, Math.max(0, doc.lineCount - 1), 0)] : [];
				},
			};
		}
		return this.controller;
	}

	private clearThreads(): void {
		this.threads.forEach((t) => t.dispose());
		this.threads = [];
	}

	private uri(path: string): vscode.Uri {
		return vscode.Uri.file(this.review!.repo.absolutePath(path));
	}

	private lineRange(line: number): vscode.Range {
		return new vscode.Range(Math.max(0, line - 1), 0, Math.max(0, line - 1), 0);
	}

	private comment(author: string, body: string, createdAt?: string): vscode.Comment {
		let origin = '';
		try {
			origin = this.review ? new URL(this.review.details.url).origin : '';
		} catch {
		}
		const linked = origin ? body.replace(/(^|[\s(])@([A-Za-z0-9][\w.-]*[A-Za-z0-9_]|[A-Za-z0-9])(?=[\s.,:;!?)]|$)/g, (_m, pre: string, login: string) => `${pre}[@${login}](${origin}/${login})`) : body;
		return { author: { name: author }, body: new vscode.MarkdownString(linked), mode: vscode.CommentMode.Preview, timestamp: createdAt ? new Date(createdAt) : undefined };
	}
}
