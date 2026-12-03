import * as fs from 'fs';
import * as vscode from 'vscode';
import { partialChangelists } from '../changelists';
import { moveChunkToChangelist } from '../commands/changelistPicker';
import { EMPTY_REF } from '../content';
import { commitFileTarget, DiffContext, DiffSide, DiffTarget, openDiff, openNativeDiff, sideFile, sideUri } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { applyChunks, chunkKey, diffLines, HighlightMode, isBinary, splitChunks, splitLines, WhitespaceMode } from '../shared/diff';
import type { LineChange } from '../shared/lineChanges';
import { basename, config, samePath } from '../util';
import { RpcHandlers, WebviewPanelBase } from './host';
import { externalDiffConfigured, showExternalDiff, toolNames } from '../externalTools';
import { issueRules } from '../issueLinks';
import { compareZips, isZip, zipEntries } from '../shared/zip';

const MAX_SIZE = 4 * 1024 * 1024;
const SETTINGS_KEY = 'changeline.diff.viewSettings';

/** The section of the documentation opened by Help (F1) in the diff viewer and the folder diff. */
export const DIFF_HELP_URL = 'https://github.com/marlonlng/changeline/blob/main/FEATURES.md#diff-and-merge';

export interface DiffViewSettings {
	whitespace: WhitespaceMode;
	sideBySide: boolean;
	softWrap: boolean;
	syncScroll: boolean;
	lineNumbers: boolean;
	showWhitespace: boolean;
	annotate: boolean;
	alignChanges: boolean;
	collapse: boolean;
	highlight: HighlightMode;
	context: number;
	goToNextFile: boolean;
	indentGuides: boolean;
	allInOne: boolean;
	errorsOnly: boolean;
	/** JetBrains' Show code lens on scrollbar hover. */
	codeLens: boolean;
	/** JetBrains' highlighting level of the problems of the local file. */
	problemsLevel: 'none' | 'errors' | 'all';
}

interface RevisionInfo {
	hash: string;
	subject: string;
	body: string;
	author: string;
	authorEmail: string;
	authorDate: number;
}

export async function readSide(repo: Repository | undefined, side: DiffSide): Promise<Buffer | undefined> {
	switch (side.kind) {
		case 'git':
			return repo?.getContentOrEmpty(side.ref, side.path, { filters: true });
		case 'working':
		case 'file': {
			const abs = side.kind === 'file' ? side.path : repo?.absolutePath(side.path);
			if (!abs) {
				return undefined;
			}
			const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
			if (doc && doc.isDirty) {
				return Buffer.from(doc.getText(), 'utf8');
			}
			try {
				return await fs.promises.readFile(abs);
			} catch {
				return undefined;
			}
		}
		case 'text':
			return Buffer.from(side.text, 'utf8');
		default:
			return undefined;
	}
}

/** Writes new working tree content, through the open document if there is one. */
export async function writeWorkingFile(abs: string, text: string): Promise<void> {
	const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
	if (doc) {
		const wasDirty = doc.isDirty;
		const edit = new vscode.WorkspaceEdit();
		edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
		await vscode.workspace.applyEdit(edit);
		if (!wasDirty) {
			await doc.save();
		}
		return;
	}
	await fs.promises.writeFile(abs, text, 'utf8');
}

/** Whether a file can be written; read-only files are not edited in the diff viewer (JetBrains: "read-only files cannot be edited"). */
async function writable(file: string | undefined): Promise<boolean> {
	if (!file) {
		return false;
	}
	try {
		await fs.promises.access(file, fs.constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/** The line separators of a text: LF, CRLF, mixed, or undefined without line breaks. */
export function lineSeparators(text: string | null): 'LF' | 'CRLF' | 'mixed' | undefined {
	if (!text) {
		return undefined;
	}
	const crlf = (text.match(/\r\n/g) ?? []).length;
	const lf = (text.match(/\n/g) ?? []).length - crlf;
	return crlf && lf ? 'mixed' : crlf ? 'CRLF' : lf ? 'LF' : undefined;
}

/** Where a diff session is shown: the diff window, or the differences pane of the folder diff. */
export interface DiffSessionHost {
	emit(name: string, data?: unknown): void;
	setTitle?(title: string): void;
	/** Another file of the session was opened in the viewer (Alt+Left / Alt+Right, F7 at the last change). */
	onNavigate?(target: DiffTarget): void;
	newWindow?(): Promise<void>;
}

/**
 * The host side of the diff viewer for a list of files: data for the webview and the actions on the files. Used by the
 * diff window and by the differences pane of Compare Directories.
 */
export class DiffSession implements vscode.Disposable {
	ctx: DiffContext;
	private focus?: { change: LineChange; id: number };
	private static focusCounter = 0;
	private reloadTimer?: NodeJS.Timeout;
	/** Changes the viewer wrote into files (» and «), for Undo / Redo like JetBrains' diff viewer. */
	private readonly undoStack: { abs: string; before: string; after: string }[] = [];
	private readonly redoStack: { abs: string; before: string; after: string }[] = [];
	private undoWrites: Promise<unknown> = Promise.resolve();
	private locked: boolean;
	private readonly revisions = new Map<string, RevisionInfo | undefined>();
	private readonly disposables: vscode.Disposable[] = [];
	readonly handlers: RpcHandlers;

	constructor(ctx: DiffContext, private readonly host: DiffSessionHost) {
		this.ctx = ctx;
		this.focus = ctx.focus && { change: ctx.focus, id: ++DiffSession.focusCounter };
		this.locked = !!ctx.lockEditing;
		this.handlers = this.createHandlers();
		const s = services();
		this.disposables.push(
			s.repos.onDidChangeState((repo) => {
				if (this.target && repo === this.target.repo && this.target.mode !== 'readonly') {
					this.scheduleReload();
				}
			}),
			s.changelists.onDidChange(() => this.scheduleReload()),
			vscode.languages.onDidChangeDiagnostics((e) => {
				const abs = this.target && sideFile(this.target, this.target.right);
				if (abs && e.uris.some((u) => u.scheme === 'file' && samePath(u.fsPath, abs))) {
					this.host.emit('problems', this.problems());
				}
			}),
			vscode.workspace.onDidChangeTextDocument((e) => {
				const t = this.target;
				const files = t ? [sideFile(t, t.left), sideFile(t, t.right)] : [];
				if (e.document.uri.scheme === 'file' && files.some((f) => f && samePath(e.document.uri.fsPath, f))) {
					this.scheduleReload(300);
				}
			}),
		);
	}

	get target(): DiffTarget {
		return this.ctx.targets[this.ctx.index];
	}

	setContext(ctx: DiffContext): void {
		this.ctx = ctx;
		this.focus = ctx.focus && { change: ctx.focus, id: ++DiffSession.focusCounter };
		this.locked = !!ctx.lockEditing;
		this.host.setTitle?.(titleOf(ctx));
		void this.reload();
	}

	scheduleReload(delay = 150): void {
		if (this.reloadTimer) {
			clearTimeout(this.reloadTimer);
		}
		this.reloadTimer = setTimeout(() => void this.reload(), delay);
	}

	async reload(): Promise<void> {
		if (!this.target) {
			return;
		}
		try {
			this.host.emit('data', await this.data());
		} catch (e) {
			this.host.emit('error', String(e));
		}
	}

	private settings(): DiffViewSettings {
		const stored = services().context.globalState.get<Partial<DiffViewSettings>>(SETTINGS_KEY, {});
		return {
			whitespace: stored.whitespace ?? config<WhitespaceMode>('diff.ignoreWhitespace', 'none'),
			sideBySide: stored.sideBySide ?? config('diff.sideBySide', true),
			softWrap: stored.softWrap ?? config('diff.softWraps', false),
			syncScroll: stored.syncScroll ?? true,
			lineNumbers: stored.lineNumbers ?? true,
			showWhitespace: stored.showWhitespace ?? false,
			annotate: stored.annotate ?? false,
			alignChanges: stored.alignChanges ?? config('diff.alignChanges', false),
			collapse: stored.collapse ?? config('diff.collapseUnchanged', false),
			highlight: stored.highlight ?? ((stored as { highlightWords?: boolean }).highlightWords === false ? 'lines' : config<HighlightMode>('diff.highlighting', 'words')),
			context: config('diff.contextLines', 4),
			goToNextFile: stored.goToNextFile ?? true,
			indentGuides: stored.indentGuides ?? false,
			allInOne: stored.allInOne ?? false,
			errorsOnly: stored.errorsOnly ?? false,
			codeLens: stored.codeLens ?? true,
			problemsLevel: stored.problemsLevel ?? 'all',
		};
	}

	/** The commit behind a side that is a revision (HEAD of local changes, a branch, a parent), for the hash above the pane. */
	private async revision(side: DiffSide): Promise<RevisionInfo | undefined> {
		const repo = this.target.repo;
		if (!repo || side.kind !== 'git' || !side.ref || side.ref.startsWith(':') || side.ref === EMPTY_REF) {
			return undefined;
		}
		const key = side.ref === 'HEAD' ? `HEAD@${repo.state.head ?? ''}` : side.ref;
		if (!this.revisions.has(key)) {
			const c = await repo.getCommit(side.ref).catch(() => undefined);
			this.revisions.set(key, c && { hash: c.hash, subject: c.subject, body: c.body, author: c.author, authorEmail: c.authorEmail, authorDate: c.authorDate });
		}
		return this.revisions.get(key);
	}

	async data() {
		const t = this.target;
		const repo = t.repo;
		const s = services();
		const focus = this.focus;
		const [leftBuf, rightBuf, commit, rules, leftRev, rightRev] = await Promise.all([
			readSide(repo, t.left),
			readSide(repo, t.right),
			t.commit && repo ? repo.getCommit(t.commit).catch(() => undefined) : undefined,
			t.commit && repo ? issueRules(repo) : [],
			this.revision(t.left),
			this.revision(t.right),
		]);
		const leftFile = sideFile(t, t.left);
		const rightFile = sideFile(t, t.right);
		const [leftWritable, rightWritable] = await Promise.all([leftBuf ? writable(leftFile) : false, rightBuf ? writable(rightFile) : false]);
		const binary = (!!leftBuf && isBinary(leftBuf)) || (!!rightBuf && isBinary(rightBuf));
		const tooLarge = (leftBuf?.length ?? 0) > MAX_SIZE || (rightBuf?.length ?? 0) > MAX_SIZE;
		const abs = repo ? repo.absolutePath(t.path) : rightFile ?? leftFile ?? t.path;
		const staging = config('commit.useStagingArea', false);
		const canEdit = !binary && !tooLarge && !!leftBuf && !!rightBuf;
		const includeCapable = t.mode === 'local' && !staging && t.status === 'M' && canEdit;
		const left = binary || tooLarge ? null : leftBuf?.toString('utf8') ?? null;
		const right = binary || tooLarge ? null : rightBuf?.toString('utf8') ?? null;
		if (includeCapable && left !== null && right !== null) {
			const ol = splitLines(left);
			const nl = splitLines(right);
			s.changelists.pruneChunks(abs, diffLines(ol, nl).map((c) => chunkKey(c, ol, nl)));
		}
		let excluded = [...s.changelists.getExcludedChunks(abs)];
		let chunkLists: Record<string, string> | undefined;
		if (includeCapable && left !== null && right !== null) {
			const ol = splitLines(left);
			const nl = splitLines(right);
			const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
			const ex = s.changelists.getExcludedChunks(abs);
			excluded = [...keys.filter((k) => ex.has(k) || !s.changelists.isPartIncluded(abs, s.changelists.chunkListOf(abs, k))), ...[...ex].filter((k) => k.includes('#'))];
			if (s.changelists.all.length > 1 && partialChangelists()) {
				chunkLists = Object.fromEntries(keys.map((k) => [k, s.changelists.get(s.changelists.chunkListOf(abs, k))?.name ?? '']));
			}
		}
		const rightEditable = !!rightFile && t.mode !== 'readonly' && rightWritable && !!rightBuf && !binary && !tooLarge;
		const leftEditable = !!leftFile && t.mode === 'compare' && leftWritable && canEdit;
		const lockable = rightEditable || leftEditable;
		const locked = this.locked && lockable;
		const revert = (t.mode === 'local' || t.mode === 'unstaged' || t.mode === 'compare') && canEdit && rightWritable && !locked;
		const acceptLeft = leftEditable && !locked;
		const separators = { left: lineSeparators(left), right: lineSeparators(right) };
		const names = externalDiffConfigured(basename(t.path)) ? toolNames('externalDiff', basename(t.path)) : [];
		return {
			path: t.path,
			repoName: repo?.name ?? '',
			fileList: includeCapable ? s.changelists.listOf(abs).name : undefined,
			chunkLists,
			noChunkMove: !partialChangelists(),
			leftTitle: t.leftTitle,
			rightTitle: t.rightTitle,
			status: t.status,
			left,
			right,
			leftMissing: !leftBuf,
			rightMissing: !rightBuf,
			binary,
			tooLarge,
			mode: t.mode,
			capabilities: {
				revert,
				include: includeCapable,
				stage: t.mode === 'unstaged' && canEdit,
				unstage: t.mode === 'staged' && canEdit,
				source: t.right.kind === 'working' || t.right.kind === 'git' || t.right.kind === 'file',
				acceptLeft,
				remove: revert && acceptLeft,
			},
			editable: rightEditable && !locked,
			lockable,
			locked,
			readOnly: { left: !!leftFile && !!leftBuf && !leftWritable, right: !!rightFile && !!rightBuf && !rightWritable },
			separators: separators.left && separators.right && separators.left !== separators.right ? separators : undefined,
			included: s.changelists.isAnyPartIncluded(abs),
			excluded,
			fileIndex: this.ctx.index,
			files: this.ctx.targets.map((x) => ({ path: x.path, status: x.status })),
			settings: this.settings(),
			externalDiff: names.length > 0,
			externalDiffNames: names,
			separateWindow: config('diff.showInSeparateWindow', false),
			review: t.review ? { title: t.review.title, comments: t.review.comments, pending: t.review.pending(), canUpload: !!t.review.upload, compact: !config('pullRequests.increasedThreadMargins', true) } : undefined,
			commit: commit && { hash: commit.hash, subject: commit.subject, body: commit.body, author: commit.author, authorEmail: commit.authorEmail, authorDate: commit.authorDate, issueRules: rules },
			revisions: leftRev || rightRev ? { left: leftRev, right: rightRev } : undefined,
			focus,
			problems: this.problems(),
			archive: binary && leftBuf && rightBuf && isZip(leftBuf) && isZip(rightBuf) ? compareZips(zipEntries(leftBuf), zipEntries(rightBuf)) : undefined,
		};
	}

	/** Errors and warnings of the local file, shown on the local side like JetBrains highlights them in the diff editor. */
	private problems(): { line: number; endLine: number; severity: 'error' | 'warning'; message: string }[] | undefined {
		const t = this.target;
		const abs = t.right.kind === 'working' || t.right.kind === 'file' ? sideFile(t, t.right) : undefined;
		if (!abs) {
			return undefined;
		}
		return vscode.languages
			.getDiagnostics(vscode.Uri.file(abs))
			.filter((d) => d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning)
			.map((d) => ({
				line: d.range.start.line + 1,
				endLine: d.range.end.line + 1,
				severity: d.severity === vscode.DiagnosticSeverity.Error ? ('error' as const) : ('warning' as const),
				message: d.source ? `${d.message} (${d.source})` : d.message,
			}));
	}

	/** Writes a file and remembers the change for Undo. */
	private async writeUndoable(abs: string, text: string): Promise<void> {
		await this.undoWrites;
		const before = await fs.promises.readFile(abs, 'utf8').catch(() => '');
		const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
		this.undoStack.push({ abs, before: doc?.isDirty ? doc.getText() : before, after: text });
		this.redoStack.length = 0;
		await this.queueWrite(abs, text);
	}

	/** Writes one after the other, so a quick Undo or Redo finds the step of the write before it. */
	private queueWrite(abs: string, text: string): Promise<void> {
		const write = this.undoWrites.then(() => writeWorkingFile(abs, text));
		this.undoWrites = write.catch(() => undefined);
		return write;
	}

	private async afterWrite(): Promise<void> {
		await this.target.repo?.refresh();
		await this.reload();
	}

	private async undoRedo(from: { abs: string; before: string; after: string }[], to: { abs: string; before: string; after: string }[], state: 'before' | 'after'): Promise<boolean> {
		const step = from.pop();
		if (!step) {
			return false;
		}
		to.push(step);
		await this.queueWrite(step.abs, step[state]);
		await this.afterWrite();
		return true;
	}

	/** Runs a chunk action on the current change from a command (JetBrains lets the keymap assign the diff actions). */
	runAction(action: 'apply' | 'append' | 'acceptLeft' | 'appendLeft'): void {
		this.host.emit('chunkAction', action);
	}

	/** All files of the diff for JetBrains' All-in-One Diff: both sides of each file, one under the other. */
	private async allFiles() {
		return Promise.all(
			this.ctx.targets.slice(0, 300).map(async (t) => {
				const [l, r] = await Promise.all([readSide(t.repo, t.left), readSide(t.repo, t.right)]);
				const binary = (!!l && isBinary(l)) || (!!r && isBinary(r));
				const tooLarge = (l?.length ?? 0) > MAX_SIZE || (r?.length ?? 0) > MAX_SIZE;
				return {
					path: t.path,
					status: t.status,
					left: binary || tooLarge ? null : l?.toString('utf8') ?? null,
					right: binary || tooLarge ? null : r?.toString('utf8') ?? null,
					leftMissing: !l,
					rightMissing: !r,
					binary,
					tooLarge,
				};
			}),
		);
	}

	/** Recomputes chunks on the current content with the webview's options. */
	private async chunks(whitespace: WhitespaceMode, split = false) {
		const t = this.target;
		const [l, r] = await Promise.all([readSide(t.repo, t.left), readSide(t.repo, t.right)]);
		const oldLines = splitLines(l?.toString('utf8') ?? '');
		const newLines = splitLines(r?.toString('utf8') ?? '');
		const lineChunks = diffLines(oldLines, newLines, { whitespace });
		const chunks = split ? splitChunks(lineChunks) : lineChunks;
		return { oldLines, newLines, chunks, find: (key: string) => chunks.find((c) => chunkKey(c, oldLines, newLines) === key) };
	}

	/** The file a chunk action writes; fails for read-only files and while editing is disabled. */
	private async writableSide(side: 'left' | 'right'): Promise<string> {
		const t = this.target;
		const file = sideFile(t, side === 'left' ? t.left : t.right);
		if (!file || this.locked || !(await writable(file))) {
			throw new Error(vscode.l10n.t('The file is read-only.'));
		}
		return file;
	}

	private repo(): Repository {
		const repo = this.target.repo;
		if (!repo) {
			throw new Error(vscode.l10n.t('The file is not under Git version control.'));
		}
		return repo;
	}

	private createHandlers(): RpcHandlers {
		return {
			ready: () => this.data(),
			allFiles: () => this.allFiles(),
			navigate: async (p: { index: number }) => {
				if (p.index >= 0 && p.index < this.ctx.targets.length) {
					this.ctx = { ...this.ctx, index: p.index };
					this.focus = undefined;
					this.host.setTitle?.(titleOf(this.ctx));
					this.host.onNavigate?.(this.target);
					return this.data();
				}
				return undefined;
			},
			saveSettings: async (p: Partial<DiffViewSettings>) => {
				const current = services().context.globalState.get<Partial<DiffViewSettings>>(SETTINGS_KEY, {});
				await services().context.globalState.update(SETTINGS_KEY, { ...current, ...p });
			},
			setLocked: async (p: { locked: boolean }) => {
				this.locked = p.locked;
				return this.data();
			},
			showInSeparateWindow: async (p: { on: boolean }) => {
				await vscode.workspace.getConfiguration('changeline').update('diff.showInSeparateWindow', p.on || undefined, vscode.ConfigurationTarget.Global);
				if (p.on) {
					await this.host.newWindow?.();
				}
				return this.data();
			},
			editText: async (p: { text: string }) => {
				const file = await this.writableSide('right');
				await writeWorkingFile(file, p.text);
				await this.afterWrite();
			},
			revertChunk: async (p: { key: string; whitespace: WhitespaceMode; split?: boolean; append?: boolean }) => {
				const file = await this.writableSide('right');
				const { oldLines, newLines, chunks, find } = await this.chunks(p.whitespace, p.split);
				const target = find(p.key);
				if (!target) {
					throw new Error(vscode.l10n.t('The change no longer exists.'));
				}
				const text = p.append
					? [...newLines.slice(0, target.newEnd), ...oldLines.slice(target.oldStart, target.oldEnd), ...newLines.slice(target.newEnd)].join('')
					: applyChunks(oldLines, newLines, chunks, (c) => c !== target);
				await this.writeUndoable(file, text);
				await this.afterWrite();
			},
			acceptLeftChunk: async (p: { key: string; whitespace: WhitespaceMode; split?: boolean; append?: boolean }) => {
				const t = this.target;
				if (t.left.kind !== 'working' && t.left.kind !== 'file') {
					return;
				}
				const file = await this.writableSide('left');
				const { oldLines, newLines, find } = await this.chunks(p.whitespace, p.split);
				const target = find(p.key);
				if (!target) {
					throw new Error(vscode.l10n.t('The change no longer exists.'));
				}
				const text = [...oldLines.slice(0, p.append ? target.oldEnd : target.oldStart), ...newLines.slice(target.newStart, target.newEnd), ...oldLines.slice(target.oldEnd)].join('');
				await this.writeUndoable(file, text);
				await this.afterWrite();
			},
			removeChunk: async (p: { key: string; side: 'left' | 'right'; whitespace: WhitespaceMode; split?: boolean }) => {
				const file = await this.writableSide(p.side);
				const { oldLines, newLines, find } = await this.chunks(p.whitespace, p.split);
				const target = find(p.key);
				if (!target) {
					throw new Error(vscode.l10n.t('The change no longer exists.'));
				}
				const text = p.side === 'left' ? [...oldLines.slice(0, target.oldStart), ...oldLines.slice(target.oldEnd)].join('') : [...newLines.slice(0, target.newStart), ...newLines.slice(target.newEnd)].join('');
				await this.writeUndoable(file, text);
				await this.afterWrite();
			},
			undo: () => this.undoRedo(this.undoStack, this.redoStack, 'before'),
			redo: () => this.undoRedo(this.redoStack, this.undoStack, 'after'),
			showInLog: async (p: { hash: string }) => {
				await vscode.commands.executeCommand('changeline.showLog', { repo: this.repo().root, hash: p.hash });
			},
			copyRevision: (p: { hash: string }) => vscode.env.clipboard.writeText(p.hash),
			commitDiff: async (p: { hash: string; side: 'left' | 'right' }) => {
				const t = this.target;
				const repo = this.repo();
				const side = p.side === 'left' ? t.left : t.right;
				const path = side.kind === 'git' || side.kind === 'working' ? side.path : t.path;
				const commit = await repo.getCommit(p.hash);
				const files = await repo.getCommitFiles(commit.hash, commit.parents);
				const file = files.find((f) => f.path === path || f.origPath === path);
				if (file) {
					await openDiff({ targets: [commitFileTarget(repo, commit, file)], index: 0 });
				}
			},
			annotateRevision: async (p: { hash: string; side: 'left' | 'right' }) => {
				const t = this.target;
				const side = p.side === 'left' ? t.left : t.right;
				const path = side.kind === 'git' || side.kind === 'working' ? side.path : t.path;
				const { toGitUri } = await import('../content');
				const doc = await vscode.window.showTextDocument(toGitUri(this.repo(), p.hash, path), { preview: true });
				await vscode.commands.executeCommand('changeline.annotate', doc.document.uri);
			},
			toggleChunk: async (p: { key: string; included: boolean; whitespace: WhitespaceMode }) => {
				const t = this.target;
				const { oldLines, newLines, chunks } = await this.chunks('none');
				services().changelists.setChunkInclusion(this.repo().absolutePath(t.path), p.key, p.included, chunks.map((c) => chunkKey(c, oldLines, newLines)));
			},
			toggleLine: (p: { key: string; included: boolean }) => {
				services().changelists.setLineExclusion(this.repo().absolutePath(this.target.path), p.key, !p.included);
			},
			includeLines: async (p: { chunks: { key: string; lines: { key: string; selected: boolean }[] }[]; include: boolean }) => {
				const abs = this.repo().absolutePath(this.target.path);
				const cl = services().changelists;
				if (!p.include) {
					for (const c of p.chunks) {
						for (const l of c.lines.filter((x) => x.selected)) {
							cl.setLineExclusion(abs, l.key, true);
						}
					}
					return;
				}
				const { oldLines, newLines, chunks } = await this.chunks('none');
				const all = chunks.map((c) => chunkKey(c, oldLines, newLines));
				for (const c of p.chunks) {
					cl.setChunkInclusion(abs, c.key, true, all);
					for (const l of c.lines) {
						cl.setLineExclusion(abs, l.key, !l.selected);
					}
				}
			},
			moveChunk: (p: { key: string }) => moveChunkToChangelist(this.repo().absolutePath(this.target.path), p.key),
			includeFile: (p: { included: boolean }) => {
				services().changelists.setIncluded([this.repo().absolutePath(this.target.path)], p.included);
			},
			stageChunk: async (p: { key: string; whitespace: WhitespaceMode; split?: boolean }) => {
				const { oldLines, newLines, chunks, find } = await this.chunks(p.whitespace, p.split);
				const target = find(p.key);
				if (!target) {
					throw new Error(vscode.l10n.t('The change no longer exists.'));
				}
				await this.repo().writeIndexContent(this.target.path, applyChunks(oldLines, newLines, chunks, (c) => c === target));
				await this.reload();
			},
			unstageChunk: async (p: { key: string; whitespace: WhitespaceMode; split?: boolean }) => {
				const { oldLines, newLines, chunks, find } = await this.chunks(p.whitespace, p.split);
				const target = find(p.key);
				if (!target) {
					throw new Error(vscode.l10n.t('The change no longer exists.'));
				}
				await this.repo().writeIndexContent(this.target.path, applyChunks(oldLines, newLines, chunks, (c) => c !== target));
				await this.reload();
			},
			openSource: async (p: { line?: number; column?: number; side?: 'left' | 'right' }) => {
				const t = this.target;
				const side = p.side === 'left' ? t.left : t.right;
				const uri = side.kind === 'empty' ? vscode.Uri.file(sideFile(t, t.right) ?? sideFile(t, t.left) ?? (t.repo ? t.repo.absolutePath(t.path) : t.path)) : sideUri(t.repo, side, t.path);
				const line = Math.max(0, (p.line ?? 1) - 1);
				const column = Math.max(0, p.column ?? 0);
				await vscode.window.showTextDocument(uri, { selection: new vscode.Range(line, column, line, column), preview: false, viewColumn: vscode.ViewColumn.Active });
			},
			openNative: () => openNativeDiff(this.target),
			compareWithClipboard: async (p: { side: 'left' | 'right'; selection?: string }) => {
				const t = this.target;
				const text = p.selection || ((await readSide(t.repo, p.side === 'left' ? t.left : t.right))?.toString('utf8') ?? '');
				const clip = await vscode.env.clipboard.readText();
				await openDiff({
					targets: [{ repo: t.repo, path: t.path, status: 'M', left: { kind: 'text', text: clip }, right: { kind: 'text', text }, leftTitle: vscode.l10n.t('Clipboard'), rightTitle: p.selection ? vscode.l10n.t('Selection') : p.side === 'left' ? t.leftTitle : t.rightTitle, mode: 'readonly' }],
					index: 0,
				});
			},
			threeSide: async () => {
				const t = this.target;
				const picked = await vscode.window.showOpenDialog({ title: vscode.l10n.t('Select the third file'), canSelectMany: false });
				if (!picked?.[0]) {
					return;
				}
				const [l, r] = await Promise.all([readSide(t.repo, t.left), readSide(t.repo, t.right)]);
				const third = (await vscode.workspace.fs.readFile(picked[0])).toString();
				const { showThreeSide } = await import('./mergePanel');
				void showThreeSide(`${t.leftTitle} ↔ ${t.rightTitle} ↔ ${basename(picked[0].fsPath)}`, sideFile(t, t.right) ?? (t.repo ? t.repo.absolutePath(t.path) : t.path), { text: l?.toString('utf8') ?? '', title: t.leftTitle }, { text: r?.toString('utf8') ?? '', title: t.rightTitle }, { text: third, title: vscode.workspace.asRelativePath(picked[0]) });
			},
			openExternal: async () => {
				const t = this.target;
				const [l, r] = await Promise.all([readSide(t.repo, t.left), readSide(t.repo, t.right)]);
				await showExternalDiff(basename(t.path), { content: l, path: sideFile(t, t.left), title: t.leftTitle }, { content: r, path: sideFile(t, t.right), title: t.rightTitle });
			},
			addComment: async (p: { line: number; side: 'LEFT' | 'RIGHT'; body: string; inReplyTo?: string; mode?: 'single' | 'review'; startLine?: number }) => {
				const review = this.target.review;
				if (!review) {
					return;
				}
				review.comments = await review.submit(p, p.mode);
				await this.reload();
			},
			editComment: async (p: { id: string; body: string }) => {
				const review = this.target.review;
				if (review?.edit) {
					review.comments = await review.edit(p.id, p.body);
					await this.reload();
				}
			},
			deleteComment: async (p: { id: string }) => {
				const review = this.target.review;
				if (review?.remove) {
					review.comments = await review.remove(p.id);
					await this.reload();
				}
			},
			reactComment: async (p: { id: string; reaction: string }) => {
				const review = this.target.review;
				if (review?.react) {
					review.comments = await review.react(p.id, p.reaction);
					await this.reload();
				}
			},
			mentions: (p?: { term?: string }) => this.target.review?.mentions?.(p?.term) ?? [],
			openProfile: (p: { login: string }) => {
				const url = this.target.review?.profileUrl?.(p.login);
				if (url) {
					void vscode.env.openExternal(vscode.Uri.parse(url));
				}
			},
			uploadFile: async (p: { name?: string; data?: string }) => {
				const upload = this.target.review?.upload;
				if (!upload) {
					return undefined;
				}
				if (p.name && p.data) {
					return upload(p.name, Buffer.from(p.data, 'base64'));
				}
				const picked = await vscode.window.showOpenDialog({ canSelectMany: false, title: vscode.l10n.t('Upload File') });
				return picked?.[0] ? upload(basename(picked[0].fsPath), await vscode.workspace.fs.readFile(picked[0])) : undefined;
			},
			resolveThread: async (p: { thread: string; resolved: boolean }) => {
				const review = this.target.review;
				if (review?.resolve) {
					review.comments = await review.resolve(p.thread, p.resolved);
					await this.reload();
				}
			},
			blame: async () => {
				const t = this.target;
				const repo = t.repo;
				const side = async (s: DiffSide) => {
					if (!repo || (s.kind !== 'git' && s.kind !== 'working')) {
						return undefined;
					}
					const real = s.kind === 'git' && s.ref && !s.ref.startsWith(':');
					const contents = real ? undefined : (await readSide(repo, s))?.toString('utf8');
					const blame = await repo.blame(s.path, { revision: real ? s.ref : undefined, contents }).catch(() => undefined);
					if (!blame) {
						return undefined;
					}
					const out: { author: string; date: number; hash: string; summary: string }[] = [];
					for (const l of blame.lines) {
						const c = blame.commits.get(l.hash);
						out[l.line - 1] = { author: /^0+$/.test(l.hash) ? vscode.l10n.t('Not Committed Yet') : c?.author ?? '', date: c?.authorTime ?? 0, hash: l.hash, summary: c?.summary ?? '' };
					}
					return out;
				};
				const [left, right] = await Promise.all([side(t.left), side(t.right)]);
				return { left, right };
			},
			newWindow: () => this.host.newWindow?.(),
			help: () => {
				void vscode.env.openExternal(vscode.Uri.parse(DIFF_HELP_URL));
				return DIFF_HELP_URL;
			},
			openUrl: (p: { url: string }) => {
				if (/^https?:\/\//i.test(p.url)) {
					void vscode.env.openExternal(vscode.Uri.parse(p.url));
				}
			},
			applySuggestion: async (p: { id: string; commit?: boolean }) => {
				await this.target.review?.applySuggestion?.(p.id, p.commit);
			},
			refresh: () => this.data(),
			showHistory: () => vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(this.repo().absolutePath(this.target.path))),
		};
	}

	dispose(): void {
		if (this.reloadTimer) {
			clearTimeout(this.reloadTimer);
		}
		this.disposables.forEach((d) => d.dispose());
	}
}

export class DiffPanel extends WebviewPanelBase {
	private static current?: DiffPanel;
	private static readonly panels = new Set<DiffPanel>();
	private session!: DiffSession;
	/** Moved to a window of its own (JetBrains' Show Diff in Separate Window). */
	separateWindow = false;

	/** The diff window shown last, if any. */
	static get open(): DiffPanel | undefined {
		return DiffPanel.current && !DiffPanel.current.isDisposed ? DiffPanel.current : undefined;
	}

	/**
	 * Shows a diff like JetBrains: local changes reuse one preview tab, other comparisons (branches, revisions,
	 * history, clipboard) open a tab of their own unless the same comparison is already open. With
	 * `changeline.diff.showInSeparateWindow` a new diff opens in a window of its own.
	 */
	static show(ctx: DiffContext): void {
		const preview = isLocalChanges(ctx);
		const key = diffKey(ctx.targets[ctx.index]);
		const reuse = [...DiffPanel.panels].find((p) => !p.isDisposed && (preview ? isLocalChanges(p.session.ctx) : diffKey(p.session.target) === key));
		if (reuse) {
			reuse.setContext(ctx);
			reuse.panel.reveal(undefined, false);
			DiffPanel.current = reuse;
			return;
		}
		const panel = new DiffPanel(ctx);
		DiffPanel.current = panel;
		if (config('diff.showInSeparateWindow', false)) {
			void panel.moveToNewWindow();
		}
	}

	private constructor(ctx: DiffContext) {
		super(services().context.extensionUri, 'changeline.diff', titleOf(ctx), 'diff', null, vscode.ViewColumn.Active, { retainContextWhenHidden: true });
		this.session = new DiffSession(ctx, {
			emit: (name, data) => this.rpc.emit(name, data),
			setTitle: (title) => (this.panel.title = title),
			newWindow: () => this.moveToNewWindow(),
		});
		DiffPanel.panels.add(this);
		this.disposables.push(
			this.session,
			this.panel.onDidChangeViewState((e) => {
				if (e.webviewPanel.active) {
					DiffPanel.current = this;
				}
			}),
		);
	}

	/** The files of the diff and the shown one. */
	get context(): DiffContext {
		return this.session.ctx;
	}

	private async moveToNewWindow(): Promise<void> {
		this.panel.reveal(undefined, false);
		await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
		this.separateWindow = true;
	}

	setContext(ctx: DiffContext): void {
		this.session.setContext(ctx);
	}

	/** Runs a chunk action on the current change from a command (JetBrains lets the keymap assign the diff actions). */
	runAction(action: 'apply' | 'append' | 'acceptLeft' | 'appendLeft'): void {
		this.session.runAction(action);
	}

	protected handlers(): RpcHandlers {
		return new Proxy({} as RpcHandlers, { get: (_target, name) => (typeof name === 'string' ? this.session?.handlers[name] : undefined) });
	}

	override dispose(): void {
		DiffPanel.panels.delete(this);
		if (DiffPanel.current === this) {
			DiffPanel.current = [...DiffPanel.panels].pop();
		}
		super.dispose();
	}
}

function isLocalChanges(ctx: DiffContext): boolean {
	return ctx.targets.every((t) => t.mode === 'local' || t.mode === 'staged' || t.mode === 'unstaged' || (t.mode === 'readonly' && t.left.kind === 'empty' && t.right.kind === 'working'));
}

function diffKey(t: DiffTarget | undefined): string {
	const side = (x: DiffTarget['left']) => (x.kind === 'git' ? `git:${x.ref}:${x.path}` : x.kind === 'working' || x.kind === 'file' ? `${x.kind}:${x.path}` : x.kind === 'text' ? `text:${x.text.length}:${x.text.slice(0, 64)}` : x.kind);
	return t ? `${t.repo?.root ?? ''}|${t.path}|${t.mode}|${side(t.left)}|${side(t.right)}` : '';
}

function titleOf(ctx: DiffContext): string {
	const t = ctx.targets[ctx.index];
	return t ? vscode.l10n.t('Diff: {0}', basename(t.path)) : vscode.l10n.t('Diff');
}
