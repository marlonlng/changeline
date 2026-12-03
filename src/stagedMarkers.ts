import * as vscode from 'vscode';
import { services } from './services';
import { StagedMarks, stagedMarks, unstageAt, whitespaceOnlyLines } from './shared/stagedMarks';
import { affectsColors, resolveColor } from './themeColors';
import { config } from './util';

const svg = (color: string, shape: 'bar' | 'triangle') =>
	vscode.Uri.parse(
		`data:image/svg+xml;utf8,${encodeURIComponent(
			shape === 'bar'
				? `<svg xmlns="http://www.w3.org/2000/svg" width="6" height="20"><rect x="1" y="0.5" width="3" height="19" fill="none" stroke="${color}" stroke-width="1"/></svg>`
				: `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="20"><path d="M0.5 14 L6 17 L0.5 20 Z" fill="none" stroke="${color}" stroke-width="1"/></svg>`,
		)}`,
	);

const filled = (color: string) => vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="6" height="20"><rect x="1" y="0" width="3" height="20" fill="${color}"/></svg>`)}`);

/**
 * Gutter markers the quick diff of VS Code cannot draw: JetBrains' hollow markers for staged changes while the staging
 * area is on, and the different color of lines with whitespace-only modifications.
 */
export class StagedMarkers implements vscode.Disposable {
	private types?: { added: vscode.TextEditorDecorationType; modified: vscode.TextEditorDecorationType; deleted: vscode.TextEditorDecorationType; whitespace: vscode.TextEditorDecorationType };
	private readonly lastWhitespace = new Map<vscode.TextEditor, number>();
	private readonly disposables: vscode.Disposable[] = [];
	private timer?: NodeJS.Timeout;
	private readonly last = new Map<vscode.TextEditor, StagedMarks>();

	constructor() {
		const s = services();
		this.disposables.push(
			vscode.window.onDidChangeVisibleTextEditors(() => this.schedule()),
			vscode.workspace.onDidChangeTextDocument((e) => vscode.window.visibleTextEditors.some((ed) => ed.document === e.document) && this.schedule(300)),
			s.repos.onDidChangeState(() => this.schedule()),
			vscode.window.onDidChangeActiveColorTheme(() => {
				this.disposeTypes();
				this.schedule();
			}),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (affectsColors(e)) {
					this.disposeTypes();
					this.schedule();
				} else if (e.affectsConfiguration('changeline.commit.useStagingArea') || e.affectsConfiguration('changeline.gutter.whitespaceOnlyColor')) {
					this.schedule();
				}
			}),
		);
		this.schedule();
	}

	private schedule(delay = 100): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.timer = setTimeout(() => void this.renderAll(), delay);
	}

	private typesPromise?: Promise<NonNullable<StagedMarkers['types']>>;

	/**
	 * The colors of the markers: the contributed colors changeline.gutterStagedAdded / …Modified / …Deleted and
	 * changeline.gutterWhitespaceModified, as customized in the settings or the color theme.
	 */
	async colors(): Promise<{ added: string; modified: string; deleted: string; whitespace: string }> {
		const [added, modified, deleted, whitespace] = await Promise.all([
			resolveColor('changeline.gutterStagedAdded', { dark: '#81B88B', light: '#48985D' }),
			resolveColor('changeline.gutterStagedModified', { dark: '#1B81A8', light: '#2090D3' }),
			resolveColor('changeline.gutterStagedDeleted', { dark: '#CA4B51', light: '#E51400' }),
			resolveColor('changeline.gutterWhitespaceModified', { dark: '#6E6E6E', light: '#A0A0A0' }),
		]);
		return { added, modified, deleted, whitespace };
	}

	private ensureTypes(): Promise<NonNullable<StagedMarkers['types']>> {
		if (this.types) {
			return Promise.resolve(this.types);
		}
		if (!this.typesPromise) {
			const pending = this.colors().then((c) => {
				if (this.typesPromise !== pending) {
					return this.ensureTypes();
				}
				this.types = {
					added: vscode.window.createTextEditorDecorationType({ gutterIconPath: svg(c.added, 'bar'), gutterIconSize: 'contain' }),
					modified: vscode.window.createTextEditorDecorationType({ gutterIconPath: svg(c.modified, 'bar'), gutterIconSize: 'contain' }),
					deleted: vscode.window.createTextEditorDecorationType({ gutterIconPath: svg(c.deleted, 'triangle'), gutterIconSize: 'contain' }),
					whitespace: vscode.window.createTextEditorDecorationType({ gutterIconPath: filled(c.whitespace), gutterIconSize: 'contain', overviewRulerColor: new vscode.ThemeColor('changeline.gutterWhitespaceModified'), overviewRulerLane: vscode.OverviewRulerLane.Left }),
				};
				return this.types;
			});
			this.typesPromise = pending;
		}
		return this.typesPromise;
	}

	private async renderAll(): Promise<void> {
		await Promise.all(vscode.window.visibleTextEditors.flatMap((e) => [this.render(e), this.renderWhitespace(e)]));
	}

	/** Lines with whitespace-only modifications against the version the quick diff compares with; returns them for tests. */
	async renderWhitespace(editor: vscode.TextEditor): Promise<number[]> {
		const doc = editor.document;
		const repo = doc.uri.scheme === 'file' ? services().repos.getRepository(doc.uri) : undefined;
		let lines: number[] = [];
		if (repo && config('gutter.whitespaceOnlyColor', false) && repo.state.head) {
			const rel = repo.relativePath(doc.uri.fsPath);
			if (repo.state.changes.some((c) => c.path === rel) || repo.state.unstaged?.some((c) => c.path === rel)) {
				const base = await repo.getContentOrEmpty(config('commit.useStagingArea', false) ? '' : 'HEAD', rel, { filters: true });
				if (base) {
					lines = whitespaceOnlyLines(base.toString('utf8'), doc.getText());
				}
			}
		}
		if (!lines.length && !this.lastWhitespace.get(editor)) {
			return lines;
		}
		this.lastWhitespace.set(editor, lines.length);
		editor.setDecorations((await this.ensureTypes()).whitespace, lines.map((l) => new vscode.Range(l, 0, l, 0)));
		return lines;
	}

	/** Computes and draws the staged markers of an editor; returns them for tests. */
	async render(editor: vscode.TextEditor): Promise<StagedMarks> {
		const none: StagedMarks = { added: [], modified: [], deleted: [] };
		const doc = editor.document;
		const repo = doc.uri.scheme === 'file' ? services().repos.getRepository(doc.uri) : undefined;
		let marks = none;
		if (repo && config('commit.useStagingArea', false) && repo.state.head) {
			const rel = repo.relativePath(doc.uri.fsPath);
			if (repo.state.staged?.some((c) => c.path === rel) ?? true) {
				const [head, index] = await Promise.all([repo.getContentOrEmpty('HEAD', rel, { filters: true }), repo.getContentOrEmpty('', rel, { filters: true })]);
				if (index && (!head || !head.equals(index))) {
					marks = stagedMarks(head?.toString('utf8') ?? '', index.toString('utf8'), doc.getText());
				}
			}
		}
		const prev = this.last.get(editor);
		if (marks === none && (!prev || (!prev.added.length && !prev.modified.length && !prev.deleted.length))) {
			return marks;
		}
		this.last.set(editor, marks);
		const types = await this.ensureTypes();
		const options = (lines: number[]): vscode.DecorationOptions[] =>
			lines.map((l) => {
				const args = (cmd: string) => `command:${cmd}?${encodeURIComponent(JSON.stringify([doc.uri.toString(), l]))}`;
				const hover = new vscode.MarkdownString(`${vscode.l10n.t('Staged change')} · [${vscode.l10n.t('Unstage')}](${args('changeline.stagedMarkers.unstage')}) · [${vscode.l10n.t('Show Diff')}](${args('changeline.stagedMarkers.showDiff')})`);
				hover.isTrusted = { enabledCommands: ['changeline.stagedMarkers.unstage', 'changeline.stagedMarkers.showDiff'] };
				return { range: doc.lineAt(Math.min(l, doc.lineCount - 1)).range, hoverMessage: hover };
			});
		editor.setDecorations(types.added, options(marks.added));
		editor.setDecorations(types.modified, options(marks.modified));
		editor.setDecorations(types.deleted, options(marks.deleted));
		return marks;
	}

	/** Unstage on a hollow marker: the staged change shown at the line goes out of the index. */
	async unstage(uriText: string, line: number): Promise<boolean> {
		const uri = vscode.Uri.parse(uriText);
		const repo = services().repos.getRepository(uri);
		const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
		if (!repo || !doc) {
			return false;
		}
		const rel = repo.relativePath(uri.fsPath);
		const [head, index] = await Promise.all([repo.getContentOrEmpty('HEAD', rel, { filters: true }), repo.getContentOrEmpty('', rel, { filters: true })]);
		const content = index ? unstageAt(head?.toString('utf8') ?? '', index.toString('utf8'), doc.getText(), line) : undefined;
		if (content === undefined) {
			return false;
		}
		await repo.writeIndexContent(rel, content);
		await repo.refresh();
		this.schedule();
		return true;
	}

	private disposeTypes(): void {
		this.typesPromise = undefined;
		if (this.types) {
			this.types.added.dispose();
			this.types.modified.dispose();
			this.types.deleted.dispose();
			this.types.whitespace.dispose();
			this.types = undefined;
			this.last.clear();
			this.lastWhitespace.clear();
		}
	}

	dispose(): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.disposeTypes();
		this.disposables.forEach((d) => d.dispose());
	}
}
