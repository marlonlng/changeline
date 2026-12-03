import * as vscode from 'vscode';
import { fromGitUri, toGitUri } from './content';
import { commitFileTarget, openDiff } from './diff';
import { BlameCommit, BlameLine, UNCOMMITTED_HASH } from './git/parsers';
import type { Repository } from './git/repository';
import { services } from './services';
import { config, formatDate, shortHash, showError } from './util';
import type { CommandContext } from './commands/common';
import { issueRules } from './issueLinks';
import { IssueRule, linkIssues } from './shared/issueLinks';
import { formatDatePattern } from './shared/relativeTime';
import { openInBrowser } from './commands/history';

interface Annotation {
	repo: Repository;
	path: string;
	revision?: string;
	revisionHash?: string;
	/** The current revision of the file (its last commit): its lines are bold and marked with an asterisk, like in JetBrains IDEs. */
	currentHash?: string;
	hidden: string[];
	lines: BlameLine[];
	commits: Map<string, BlameCommit>;
	rules: IssueRule[];
	/** JetBrains' "Commit Number": the position of each commit in the history of the file, the oldest being 1. */
	historyIds?: Map<string, number>;
}

/** What a command on an annotation line or in the annotation tooltip refers to. */
export interface AnnotationLineArg {
	repo: string;
	hash: string;
	path: string;
	uri?: string;
}

const ENABLED_COMMANDS = [
	'changeline.showLog',
	'changeline.annotate.showDiff',
	'changeline.copyText',
	'changeline.annotate.previous',
	'changeline.annotate.revision',
	'changeline.annotate.close',
	'changeline.annotate.hideRevision',
	'changeline.annotate.openInBrowser',
];

function blameOptions(hidden: string[]) {
	return {
		ignoreWhitespace: config('annotate.ignoreWhitespace', false),
		movesWithinFile: config('annotate.detectMovementsWithinFile', false),
		movesAcrossFiles: config('annotate.detectMovementsAcrossFiles', false),
		ignoreRevs: hidden,
	};
}


export class BlameController implements vscode.Disposable {
	private annotations = new Map<string, Annotation>();
	private decoration: vscode.TextEditorDecorationType;
	private disposables: vscode.Disposable[] = [];
	private timers = new Map<string, NodeJS.Timeout>();
	private readonly lensesChanged = new vscode.EventEmitter<void>();

	constructor() {
		this.decoration = vscode.window.createTextEditorDecorationType({ rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed });
		this.disposables.push(
			this.decoration,
			this.sameCommit,
			this.lensesChanged,
			vscode.languages.registerCodeLensProvider([{ scheme: 'file' }, { scheme: 'changeline' }], { onDidChangeCodeLenses: this.lensesChanged.event, provideCodeLenses: (doc) => this.hiddenLenses(doc.uri) }),
			vscode.languages.registerHoverProvider({ scheme: 'file' }, { provideHover: (doc, pos) => this.highlightCommitAt(doc, pos.line) }),
			vscode.languages.registerHoverProvider({ scheme: 'changeline' }, { provideHover: (doc, pos) => this.highlightCommitAt(doc, pos.line) }),
			vscode.window.onDidChangeVisibleTextEditors((editors) => {
				editors.forEach((e) => this.render(e));
				void this.annotateOnOpen(editors);
			}),
			vscode.window.onDidChangeActiveTextEditor((e) => this.updateContext(e)),
			vscode.workspace.onDidChangeTextDocument((e) => this.scheduleUpdate(e.document)),
			vscode.workspace.onDidCloseTextDocument((d) => this.annotations.delete(d.uri.toString())),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('changeline.annotate')) {
					vscode.window.visibleTextEditors.forEach((ed) => this.render(ed));
				}
			}),
		);
	}

	private readonly opened = new Set<string>();
	private readonly sameCommit = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground') });
	private highlightTimer?: NodeJS.Timeout;

	/**
	 * JetBrains highlights the other lines of a commit while the mouse is over an annotation: the hover over a line of an
	 * annotated file marks all lines of its commit for a moment. Returns the lines, for tests.
	 */
	highlightCommitAt(doc: vscode.TextDocument, line: number): undefined {
		const a = this.annotations.get(doc.uri.toString());
		const editor = vscode.window.visibleTextEditors.find((e) => e.document === doc);
		if (!a || !editor) {
			return undefined;
		}
		const hash = a.lines.find((l) => l.line === line + 1)?.hash;
		const lines = hash && !/^0+$/.test(hash) ? a.lines.filter((l) => l.hash === hash).map((l) => l.line - 1) : [];
		editor.setDecorations(this.sameCommit, lines.map((l) => new vscode.Range(l, 0, l, 0)));
		if (this.highlightTimer) {
			clearTimeout(this.highlightTimer);
		}
		this.highlightTimer = setTimeout(() => editor.setDecorations(this.sameCommit, []), 3000);
		this.lastHighlight = lines;
		return undefined;
	}

	/** Lines of the last commit highlight, for tests. */
	lastHighlight: number[] = [];

	/**
	 * JetBrains' "Load file annotations from VCS when file is opened in editor": files of a repository are annotated when
	 * they are opened (once per opening; closing the annotation keeps it closed).
	 */
	async annotateOnOpen(editors: readonly vscode.TextEditor[]): Promise<void> {
		const open = new Set(vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => (t.input instanceof vscode.TabInputText ? t.input.uri.toString() : ''))));
		vscode.window.visibleTextEditors.forEach((e) => open.add(e.document.uri.toString()));
		for (const key of [...this.opened]) {
			if (!open.has(key)) {
				this.opened.delete(key);
			}
		}
		if (!config('annotate.onOpen', false)) {
			return;
		}
		for (const editor of editors) {
			const key = editor.document.uri.toString();
			const repo = editor.document.uri.scheme === 'file' ? services().repos.getRepository(editor.document.uri) : undefined;
			if (!repo || this.opened.has(key) || this.annotations.has(key)) {
				continue;
			}
			this.opened.add(key);
			const path = repo.relativePath(editor.document.uri.fsPath);
			if (!repo.state.untracked.some((u) => u.path === path) && (await repo.hasFile('HEAD', path))) {
				await this.annotate(editor);
			}
		}
	}

	private updateContext(editor = vscode.window.activeTextEditor): void {
		const a = editor && this.annotations.get(editor.document.uri.toString());
		void vscode.commands.executeCommand('setContext', 'changeline.annotateActive', !!a);
		void vscode.commands.executeCommand('setContext', 'changeline.annotateHidden', !!a?.hidden.length);
	}

	isActive(uri: vscode.Uri): boolean {
		return this.annotations.has(uri.toString());
	}

	async toggle(editor: vscode.TextEditor): Promise<void> {
		const key = editor.document.uri.toString();
		if (this.annotations.has(key)) {
			this.close(editor.document.uri);
			return;
		}
		await this.annotate(editor);
	}

	close(uri: vscode.Uri): void {
		const hadHidden = this.hasHidden(uri);
		this.annotations.delete(uri.toString());
		if (hadHidden) {
			this.lensesChanged.fire();
		}
		for (const e of vscode.window.visibleTextEditors) {
			if (e.document.uri.toString() === uri.toString()) {
				e.setDecorations(this.decoration, []);
			}
		}
		this.updateContext();
	}

	/** The commit annotated at a line (0-based) of an annotated document. */
	lineCommit(uri: vscode.Uri, line: number): AnnotationLineArg | undefined {
		const a = this.annotations.get(uri.toString());
		const l = a?.lines.find((x) => x.line - 1 === line);
		const c = l && a?.commits.get(l.hash);
		return a && c && c.hash !== UNCOMMITTED_HASH ? { repo: a.repo.root, hash: c.hash, path: c.filename || a.path, uri: uri.toString() } : undefined;
	}

	/** The current revision of an annotated file, whose lines are bold with an asterisk. */
	currentRevision(uri: vscode.Uri): string | undefined {
		return this.annotations.get(uri.toString())?.currentHash;
	}

	/** The "Commit Number" shown for a commit while that view option is on. */
	commitNumber(uri: vscode.Uri, hash: string): number | undefined {
		return this.annotations.get(uri.toString())?.historyIds?.get(hash);
	}

	/** The previous revision of the file at the commit annotated at a line, for "Annotate Previous Revision". */
	previousOf(uri: vscode.Uri, hash: string): { hash: string; path: string } | undefined {
		const p = this.annotations.get(uri.toString())?.commits.get(hash)?.previous;
		return p && { hash: p.hash, path: p.filename };
	}

	hasHidden(uri: vscode.Uri): boolean {
		return !!this.annotations.get(uri.toString())?.hidden.length;
	}

	/**
	 * JetBrains lists the hidden revisions in a panel at the top of the editor with a link to restore them; here it is a
	 * code lens on the first line.
	 */
	hiddenLenses(uri: vscode.Uri): vscode.CodeLens[] {
		const hidden = this.annotations.get(uri.toString())?.hidden ?? [];
		if (!hidden.length) {
			return [];
		}
		const range = new vscode.Range(0, 0, 0, 0);
		return [
			new vscode.CodeLens(range, { title: `$(eye-closed) ${vscode.l10n.t('Hidden revisions: {0}', hidden.map((h) => shortHash(h)).join(', '))}`, command: '', tooltip: vscode.l10n.t('The annotation is shown as if these commits did not exist') }),
			new vscode.CodeLens(range, { title: vscode.l10n.t('Restore'), command: 'changeline.annotate.restoreHidden', arguments: [{ uri }], tooltip: vscode.l10n.t('Restore Hidden Revisions') }),
		];
	}

	/** JetBrains' "Hide Revision": annotates again as if the commit did not exist (git blame --ignore-rev). */
	async hideRevision(uri: vscode.Uri, hash: string): Promise<void> {
		const a = this.annotations.get(uri.toString());
		if (a && !a.hidden.includes(hash)) {
			await this.reblame(uri, { ...a, hidden: [...a.hidden, hash] });
		}
	}

	async restoreHidden(uri: vscode.Uri): Promise<void> {
		const a = this.annotations.get(uri.toString());
		if (a?.hidden.length) {
			await this.reblame(uri, { ...a, hidden: [] });
		}
	}

	/** Annotates every annotated editor again, e.g. after the annotation options changed. */
	async refreshAll(): Promise<void> {
		for (const [key, a] of [...this.annotations]) {
			await this.reblame(vscode.Uri.parse(key), a);
		}
	}

	private async reblame(uri: vscode.Uri, a: Annotation): Promise<void> {
		const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
		try {
			const blame = await a.repo.blame(a.path, { contents: !a.revision && doc && doc.uri.scheme === 'file' ? doc.getText() : undefined, revision: a.revision, ...blameOptions(a.hidden) });
			this.annotations.set(uri.toString(), { ...a, lines: blame.lines, commits: blame.commits });
			vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === uri.toString()).forEach((e) => this.render(e));
			this.updateContext();
			this.lensesChanged.fire();
		} catch (e) {
			await showError(e, vscode.l10n.t('Annotate failed'));
		}
	}

	private async annotate(editor: vscode.TextEditor): Promise<void> {
		const doc = editor.document;
		let repo: Repository | undefined;
		let path: string;
		let revision: string | undefined;
		const git = fromGitUri(doc.uri);
		if (git) {
			repo = services().repos.getByRoot(git.repo);
			path = git.path;
			revision = git.ref && !git.ref.startsWith(':') ? git.ref : undefined;
		} else {
			repo = services().repos.getRepository(doc.uri);
			path = repo ? repo.relativePath(doc.uri.fsPath) : '';
		}
		if (!repo || !path) {
			void vscode.window.showWarningMessage(vscode.l10n.t('The file is not under Git version control.'));
			return;
		}
		if (!git && repo.state.untracked.some((u) => u.path === path)) {
			void vscode.window.showWarningMessage(vscode.l10n.t('The file is not committed yet; there is nothing to annotate.'));
			return;
		}
		try {
			const [blame, rules, revisionHash, currentHash] = await Promise.all([
				repo.blame(path, {
					contents: !revision && doc.uri.scheme === 'file' ? doc.getText() : undefined,
					revision,
					...blameOptions([]),
				}),
				issueRules(repo),
				revision ? repo.revParse(revision).catch(() => undefined) : undefined,
				repo.run(['log', '-1', '--format=%H', revision ?? 'HEAD', '--', path]).then((r) => r.stdout.trim() || undefined, () => undefined),
			]);
			this.annotations.set(doc.uri.toString(), { repo, path, revision, revisionHash: revisionHash ?? undefined, currentHash, hidden: [], lines: blame.lines, commits: blame.commits, rules });
			for (const e of vscode.window.visibleTextEditors) {
				if (e.document === doc) {
					this.render(e);
				}
			}
			this.updateContext(editor);
		} catch (e) {
			await showError(e, vscode.l10n.t('Annotate failed'));
		}
	}

	private scheduleUpdate(doc: vscode.TextDocument): void {
		const key = doc.uri.toString();
		const a = this.annotations.get(key);
		if (!a || a.revision) {
			return;
		}
		const t = this.timers.get(key);
		if (t) {
			clearTimeout(t);
		}
		this.timers.set(key, setTimeout(async () => {
			this.timers.delete(key);
			try {
				const blame = await a.repo.blame(a.path, { contents: doc.getText(), ...blameOptions(a.hidden) });
				this.annotations.set(key, { ...a, lines: blame.lines, commits: blame.commits });
				vscode.window.visibleTextEditors.filter((e) => e.document === doc).forEach((e) => this.render(e));
			} catch {
			}
		}, 600));
	}

	private render(editor: vscode.TextEditor): void {
		const a = this.annotations.get(editor.document.uri.toString());
		if (!a) {
			return;
		}
		const showAuthor = config('annotate.showAuthor', true);
		const showDate = config('annotate.showDate', true);
		const showHash = config('annotate.showCommitHash', false);
		const showNumber = config('annotate.showCommitNumber', false);
		if (showNumber && !a.historyIds) {
			a.historyIds = new Map();
			void this.loadHistoryIds(a).then(() => this.annotations.get(editor.document.uri.toString()) === a && this.render(editor));
		}
		const colorMode = config<'age' | 'author' | 'none'>('annotate.colors', 'age');
		const commitTime = config('annotate.showCommitTimestamp', false);
		const datePattern = config('annotate.datePattern', '');
		const time = (c: BlameCommit) => (commitTime ? c.committerTime : c.authorTime);
		const dark = vscode.window.activeColorTheme.kind !== vscode.ColorThemeKind.Light && vscode.window.activeColorTheme.kind !== vscode.ColorThemeKind.HighContrastLight;
		const times = [...a.commits.values()].filter((c) => c.hash !== UNCOMMITTED_HASH).map(time).sort((x, y) => x - y);
		const oldest = times[0] ?? 0;
		const newest = times[times.length - 1] ?? 1;
		const authors = [...new Set([...a.commits.values()].map((c) => c.author))];
		const texts = new Map<string, string>();
		let width = 0;
		for (const c of a.commits.values()) {
			const parts: string[] = [];
			if (c.hash === UNCOMMITTED_HASH) {
				parts.push(vscode.l10n.t('Not Committed Yet'));
			} else {
				if (showNumber && a.historyIds?.has(c.hash)) {
					parts.push(String(a.historyIds.get(c.hash)));
				}
				if (showHash) {
					parts.push(c.hash.slice(0, 8));
				}
				if (showDate) {
					parts.push(datePattern.trim() ? formatDatePattern(time(c), datePattern) : formatDate(time(c)).slice(0, 10));
				}
				if (showAuthor) {
					parts.push(formatName(c.author, c.authorMail));
				}
			}
			const t = parts.join(' ');
			texts.set(c.hash, t);
			width = Math.max(width, t.length);
		}
		width = Math.min(width, 40);
		const decorations: vscode.DecorationOptions[] = [];
		let previous: string | undefined;
		const fg = new vscode.ThemeColor('editorLineNumber.foreground');
		for (const line of a.lines) {
			const idx = line.line - 1;
			if (idx >= editor.document.lineCount) {
				continue;
			}
			const commit = a.commits.get(line.hash)!;
			const first = line.hash !== previous;
			previous = line.hash;
			let bg: string | undefined;
			if (colorMode === 'age' && commit.hash !== UNCOMMITTED_HASH) {
				const ratio = newest === oldest ? 1 : (time(commit) - oldest) / (newest - oldest);
				bg = dark ? `rgba(104, 151, 187, ${(0.06 + ratio * 0.3).toFixed(3)})` : `rgba(70, 120, 200, ${(0.05 + ratio * 0.22).toFixed(3)})`;
			} else if (colorMode === 'author') {
				const hue = (authors.indexOf(commit.author) * 67) % 360;
				bg = `hsla(${hue}, 55%, ${dark ? 40 : 70}%, 0.28)`;
			}
			const ofRevision = (!!a.revisionHash && commit.hash === a.revisionHash) || (!!a.currentHash && commit.hash === a.currentHash);
			const text = first ? pad(`${texts.get(line.hash) ?? ''}${ofRevision ? '*' : ''}`, width + 1) : pad('', width + 1);
			decorations.push({
				range: new vscode.Range(idx, 0, idx, 0),
				hoverMessage: this.hover(a, commit),
				renderOptions: {
					before: {
						contentText: text.replace(/ /g, ' '),
						width: `${width + 3}ch`,
						color: commit.hash === UNCOMMITTED_HASH ? new vscode.ThemeColor('changeline.modifiedForeground') : fg,
						backgroundColor: bg,
						margin: '0 12px 0 0',
						fontStyle: 'normal',
						fontWeight: ofRevision ? 'bold' : 'normal',
						textDecoration: 'none; font-family: var(--vscode-editor-font-family); padding-left: 4px; box-sizing: content-box',
					},
				},
			});
		}
		editor.setDecorations(this.decoration, decorations);
	}

	private async loadHistoryIds(a: Annotation): Promise<void> {
		try {
			const out = (await a.repo.run(['log', '--format=%H', '--follow', a.revisionHash ?? 'HEAD', '--', a.path])).stdout.split('\n').filter(Boolean);
			out.forEach((hash, i) => a.historyIds!.set(hash, out.length - i));
		} catch {
		}
	}

	private hover(a: Annotation, c: BlameCommit): vscode.MarkdownString {
		const md = new vscode.MarkdownString(undefined, true);
		md.isTrusted = { enabledCommands: ENABLED_COMMANDS };
		md.supportHtml = false;
		if (c.hash === UNCOMMITTED_HASH) {
			md.appendMarkdown(vscode.l10n.t('**Not Committed Yet**  \nLocal change'));
			return md;
		}
		const args = (x: unknown) => encodeURIComponent(JSON.stringify(x));
		md.appendMarkdown(`$(git-commit) \`${shortHash(c.hash)}\` **${escapeMd(c.author)}** ${c.authorMail ? `<${escapeMd(c.authorMail)}>` : ''}  \n`);
		md.appendMarkdown(`${new Date(c.authorTime * 1000).toLocaleString()}${c.committerTime !== c.authorTime ? ` · ${vscode.l10n.t('committed {0}', new Date(c.committerTime * 1000).toLocaleString())}` : ''}\n\n`);
		md.appendMarkdown(`${linkIssues(c.summary, a.rules).map((p) => (p.url ? `[${escapeMd(p.text)}](${p.url})` : escapeMd(p.text))).join('')}\n\n---\n\n`);
		const line = { repo: a.repo.root, hash: c.hash, path: c.filename };
		const link = (icon: string, label: string, command: string, arg?: unknown) => `[$(${icon}) ${escapeMd(label)}](command:${command}${arg === undefined ? '' : `?${args([arg])}`})`;
		md.appendMarkdown(
			[
				link('history', vscode.l10n.t('Show in Git Log'), 'changeline.showLog', { repo: a.repo.root, hash: c.hash }),
				link('diff', vscode.l10n.t('Show Diff'), 'changeline.annotate.showDiff', line),
				link('copy', vscode.l10n.t('Copy Revision'), 'changeline.copyText', c.hash),
				link('history', vscode.l10n.t('Annotate Revision'), 'changeline.annotate.revision', line),
				c.previous ? link('arrow-left', vscode.l10n.t('Annotate Previous Revision'), 'changeline.annotate.previous', { repo: a.repo.root, hash: c.previous.hash, path: c.previous.filename }) : '',
				link('link-external', vscode.l10n.t('Open in Browser'), 'changeline.annotate.openInBrowser', line),
				link('eye-closed', vscode.l10n.t('Hide Revision'), 'changeline.annotate.hideRevision', line),
				link('close', vscode.l10n.t('Close Annotations'), 'changeline.annotate.close'),
			].filter(Boolean).join(' · '),
		);
		return md;
	}

	dispose(): void {
		for (const t of this.timers.values()) {
			clearTimeout(t);
		}
		this.disposables.forEach((d) => d.dispose());
	}
}

/** JetBrains "Names" option of the annotation gutter. */
function formatName(author: string, mail: string): string {
	const parts = author.trim().split(/\s+/);
	switch (config<string>('annotate.nameFormat', 'full')) {
		case 'first':
			return parts[0];
		case 'last':
			return parts[parts.length - 1];
		case 'initials':
			return parts.map((p) => p[0]?.toUpperCase() ?? '').join('');
		case 'email':
			return mail || author;
		default:
			return author.length > 24 ? parts[0] : author;
	}
}

function pad(s: string, n: number): string {
	return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

function escapeMd(s: string): string {
	return s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

export function registerAnnotateCommands(ctx: CommandContext, blame: BlameController): void {
	ctx.register('changeline.annotate', async (uri?: vscode.Uri) => {
		let editor = vscode.window.activeTextEditor;
		if (uri && (!editor || editor.document.uri.toString() !== uri.toString())) {
			editor = await vscode.window.showTextDocument(uri);
		}
		if (editor) {
			await blame.toggle(editor);
		}
	});
	ctx.register('changeline.annotate.close', () => {
		const editor = vscode.window.activeTextEditor;
		if (editor) {
			blame.close(editor.document.uri);
		}
	});
	const lineArg = (arg: unknown): AnnotationLineArg | undefined => {
		if (arg && typeof arg === 'object' && 'lineNumber' in arg && 'uri' in arg) {
			const a = arg as { lineNumber: number; uri: vscode.Uri };
			return blame.lineCommit(a.uri, a.lineNumber - 1);
		}
		return arg as AnnotationLineArg | undefined;
	};
	const editorUri = (arg: unknown): vscode.Uri | undefined =>
		arg && typeof arg === 'object' && 'uri' in arg && (arg as { uri: unknown }).uri instanceof vscode.Uri ? (arg as { uri: vscode.Uri }).uri : vscode.window.activeTextEditor?.document.uri;
	ctx.register('changeline.annotate.showInLog', async (arg?: unknown) => {
		const l = lineArg(arg);
		if (l) {
			await vscode.commands.executeCommand('changeline.showLog', { repo: l.repo, hash: l.hash });
		}
	});
	ctx.register('changeline.annotate.copyRevision', async (arg?: unknown) => {
		const l = lineArg(arg);
		if (l) {
			await vscode.env.clipboard.writeText(l.hash);
			vscode.window.setStatusBarMessage(vscode.l10n.t('$(copy) Copied to clipboard'), 3000);
		}
	});
	ctx.register('changeline.annotate.openInBrowser', async (arg?: unknown) => {
		const l = lineArg(arg);
		const repo = l && services().repos.getByRoot(l.repo);
		if (l && repo) {
			await openInBrowser(repo, 'commit', l.hash);
		}
	});
	ctx.register('changeline.annotate.hideRevision', async (arg?: unknown) => {
		const l = lineArg(arg);
		const uri = editorUri(arg);
		if (l && uri) {
			await blame.hideRevision(uri, l.hash);
		}
	});
	ctx.register('changeline.annotate.restoreHidden', async (arg?: unknown) => {
		const uri = editorUri(arg);
		if (uri) {
			await blame.restoreHidden(uri);
		}
	});
	ctx.register('changeline.annotate.options', () => annotationOptions(blame));
	ctx.register('changeline.annotate.showDiff', async (raw?: unknown) => {
		const arg = lineArg(raw);
		const repo = arg && services().repos.getByRoot(arg.repo);
		if (!arg || !repo) {
			return;
		}
		const c = await repo.getCommit(arg.hash);
		const files = await repo.getCommitFiles(c.hash, c.parents);
		const index = Math.max(0, files.findIndex((f) => f.path === arg.path));
		await openDiff({ targets: files.map((f) => commitFileTarget(repo, c, f)), index });
	});
	ctx.register('changeline.annotate.revision', async (raw?: unknown) => {
		const arg = lineArg(raw);
		const repo = arg && services().repos.getByRoot(arg.repo);
		if (!arg || !repo || arg.hash === UNCOMMITTED_HASH) {
			return;
		}
		const editor = await vscode.window.showTextDocument(toGitUri(repo, arg.hash, arg.path), { preview: false });
		if (!blame.isActive(editor.document.uri)) {
			await blame.toggle(editor);
		}
	});
	ctx.register('changeline.annotate.previous', async (raw?: unknown) => {
		let arg = lineArg(raw);
		if (arg && raw && typeof raw === 'object' && 'lineNumber' in raw) {
			const prev = blame.previousOf((raw as unknown as { uri: vscode.Uri }).uri, arg.hash);
			arg = prev && { ...arg, hash: prev.hash, path: prev.path };
		}
		const repo = arg && services().repos.getByRoot(arg.repo);
		if (!arg || !repo) {
			return;
		}
		const editor = await vscode.window.showTextDocument(toGitUri(repo, arg.hash, arg.path), { preview: false });
		if (!blame.isActive(editor.document.uri)) {
			await blame.toggle(editor);
		}
	});
}

/**
 * The annotation gutter's View, Names, Options and Colors menus of JetBrains IDEs as one picker: choosing an entry
 * switches it and keeps the picker open.
 */
async function annotationOptions(blame: BlameController): Promise<void> {
	const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { run?: () => Thenable<void> }>();
	qp.title = vscode.l10n.t('Annotation Options');
	const cfg = () => vscode.workspace.getConfiguration('changeline.annotate');
	const set = (key: string, value: unknown) => cfg().update(key, value, vscode.ConfigurationTarget.Global);
	const toggle = (key: string, fallback: boolean, label: string, reblame = false) => ({
		label: `${cfg().get(key, fallback) ? '$(check)' : '$(blank)'} ${label}`,
		run: async () => {
			await set(key, !cfg().get(key, fallback));
			if (reblame) {
				await blame.refreshAll();
			}
		},
	});
	const choice = (key: string, fallback: string, value: string, label: string) => ({ label: `${cfg().get(key, fallback) === value ? '$(check)' : '$(blank)'} ${label}`, run: () => set(key, value) });
	const separator = (label: string) => ({ label, kind: vscode.QuickPickItemKind.Separator });
	const items = () => [
		separator(vscode.l10n.t('View')),
		toggle('showAuthor', true, vscode.l10n.t('Author')),
		toggle('showDate', true, vscode.l10n.t('Date')),
		toggle('showCommitHash', false, vscode.l10n.t('Commit Hash')),
		toggle('showCommitNumber', false, vscode.l10n.t('Commit Number')),
		toggle('showCommitTimestamp', false, vscode.l10n.t('Show Commit Timestamp')),
		separator(vscode.l10n.t('Names')),
		choice('nameFormat', 'full', 'full', vscode.l10n.t('Full Name')),
		choice('nameFormat', 'full', 'first', vscode.l10n.t('First Name')),
		choice('nameFormat', 'full', 'last', vscode.l10n.t('Last Name')),
		choice('nameFormat', 'full', 'initials', vscode.l10n.t('Initials')),
		choice('nameFormat', 'full', 'email', vscode.l10n.t('Email')),
		separator(vscode.l10n.t('Options')),
		toggle('ignoreWhitespace', false, vscode.l10n.t('Ignore Whitespaces'), true),
		toggle('detectMovementsWithinFile', false, vscode.l10n.t('Detect Movements Within File'), true),
		toggle('detectMovementsAcrossFiles', false, vscode.l10n.t('Detect Movements Across Files'), true),
		separator(vscode.l10n.t('Colors')),
		choice('colors', 'age', 'age', vscode.l10n.t('Order')),
		choice('colors', 'age', 'author', vscode.l10n.t('Author')),
		choice('colors', 'age', 'none', vscode.l10n.t('Hide')),
	];
	qp.items = items();
	qp.onDidAccept(async () => {
		const picked = qp.selectedItems[0];
		const index = qp.items.indexOf(picked);
		await picked?.run?.();
		qp.items = items();
		qp.activeItems = [qp.items[index]].filter(Boolean);
	});
	qp.onDidHide(() => qp.dispose());
	qp.show();
}
