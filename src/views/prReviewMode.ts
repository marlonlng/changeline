import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { diffLines, DiffChunk, splitLines, stripEol } from '../shared/diff';
import { config } from '../util';

const SVG = (color: string, shape: 'bar' | 'triangle') =>
	vscode.Uri.parse(
		`data:image/svg+xml;utf8,${encodeURIComponent(
			shape === 'bar'
				? `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="20"><rect x="0" y="0" width="3" height="20" fill="${color}"/></svg>`
				: `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="20"><path d="M0 14 L6 17 L0 20 Z" fill="${color}"/></svg>`,
		)}`,
	);

/** The gutter color of Review Mode: `changeline.reviewModeForeground` from the color customizations, else the default of the theme kind. */
function gutterColor(): string {
	const custom = vscode.workspace.getConfiguration('workbench').get<Record<string, unknown>>('colorCustomizations') ?? {};
	const theme = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
	const scoped = theme ? (custom[`[${theme}]`] as Record<string, unknown> | undefined) : undefined;
	const value = scoped?.['changeline.reviewModeForeground'] ?? custom['changeline.reviewModeForeground'];
	if (typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value)) {
		return value;
	}
	const kind = vscode.window.activeColorTheme.kind;
	return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight ? '#B5479B' : '#D36EB5';
}

/**
 * JetBrains' Review Mode: while the branch of a pull or merge request is checked out, the editor marks the lines that
 * differ from the base of the request (pink gutter markers) and shows the original code on hover.
 */
export class PrReviewMode implements vscode.Disposable {
	private changed!: vscode.TextEditorDecorationType;
	private deleted!: vscode.TextEditorDecorationType;
	private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
	private readonly subscriptions: vscode.Disposable[];
	private readonly base = new Map<string, Promise<string>>();
	private request?: { repo: Repository; baseSha: string; files: Set<string>; label: string };
	private on = true;
	private timer?: NodeJS.Timeout;

	constructor() {
		this.status.command = 'changeline.pr.toggleReviewMode';
		this.createDecorations();
		this.subscriptions = [
			vscode.window.onDidChangeActiveColorTheme(() => this.recolor()),
			vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('workbench.colorCustomizations') && this.recolor()),
			vscode.window.onDidChangeVisibleTextEditors(() => this.schedule()),
			vscode.workspace.onDidChangeTextDocument((e) => vscode.window.visibleTextEditors.some((ed) => ed.document === e.document) && this.schedule()),
		];
	}

	get active(): boolean {
		return !!this.request && this.on;
	}

	/** Starts review mode for the checked out request; `undefined` ends it. */
	set(request: { repo: Repository; baseSha: string; files: string[]; label: string } | undefined): void {
		const same = request && this.request && this.request.repo === request.repo && this.request.baseSha === request.baseSha;
		this.request = request && { ...request, files: new Set(request.files) };
		if (!same) {
			this.base.clear();
			this.on = config('pullRequests.reviewMode', true);
		}
		void vscode.commands.executeCommand('setContext', 'changeline.reviewModeAvailable', !!request);
		this.render();
	}

	toggle(): void {
		this.on = !this.on;
		this.render();
	}

	/** Lines of the editor that differ from the base: changed ranges and positions of deletions (0-based), for tests. */
	async marks(editor: vscode.TextEditor): Promise<{ changed: number[]; deleted: number[] }> {
		const chunks = await this.chunks(editor.document);
		const changed: number[] = [];
		const deleted: number[] = [];
		for (const c of chunks ?? []) {
			if (c.newEnd > c.newStart) {
				for (let i = c.newStart; i < c.newEnd; i++) {
					changed.push(i);
				}
			} else {
				deleted.push(Math.max(0, c.newStart - 1));
			}
		}
		return { changed, deleted };
	}

	private schedule(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.render(), 250);
	}

	private render(): void {
		const r = this.request;
		if (r) {
			this.status.text = this.on ? '$(eye) ' + vscode.l10n.t('Review Mode') : '$(eye-closed) ' + vscode.l10n.t('Review Mode');
			this.status.tooltip = this.on ? vscode.l10n.t('Review Mode is on for {0}: changes against the base of the request are marked. Click to turn it off.', r.label) : vscode.l10n.t('Review Mode is off. Click to mark the changes of {0}.', r.label);
			this.status.show();
		} else {
			this.status.hide();
		}
		void vscode.commands.executeCommand('setContext', 'changeline.reviewModeOn', this.active);
		for (const editor of vscode.window.visibleTextEditors) {
			void this.decorate(editor);
		}
	}

	private async chunks(doc: vscode.TextDocument): Promise<DiffChunk[] | undefined> {
		const r = this.request;
		if (!r || doc.uri.scheme !== 'file' || !r.repo.contains(doc.uri.fsPath)) {
			return undefined;
		}
		const rel = r.repo.relativePath(doc.uri.fsPath);
		if (!r.files.has(rel)) {
			return undefined;
		}
		let base = this.base.get(rel);
		if (!base) {
			base = r.repo.getContentOrEmpty(r.baseSha, rel, { filters: true }).then((b) => b?.toString('utf8') ?? '');
			this.base.set(rel, base);
		}
		return diffLines(splitLines(await base), splitLines(doc.getText()));
	}

	private async decorate(editor: vscode.TextEditor): Promise<void> {
		const chunks = this.active ? await this.chunks(editor.document) : undefined;
		if (!chunks) {
			editor.setDecorations(this.changed, []);
			editor.setDecorations(this.deleted, []);
			return;
		}
		const rel = this.request!.repo.relativePath(editor.document.uri.fsPath);
		const old = splitLines(await this.base.get(rel)!);
		const hover = (c: DiffChunk) => {
			const md = new vscode.MarkdownString();
			md.appendMarkdown(c.oldEnd > c.oldStart ? `**${vscode.l10n.t('Before the request')}**\n` : `**${vscode.l10n.t('Added by the request')}**`);
			if (c.oldEnd > c.oldStart) {
				md.appendCodeblock(old.slice(c.oldStart, c.oldEnd).map(stripEol).join('\n'), editor.document.languageId);
			}
			return md;
		};
		const changed: vscode.DecorationOptions[] = [];
		const deleted: vscode.DecorationOptions[] = [];
		for (const c of chunks) {
			if (c.newEnd > c.newStart) {
				changed.push({ range: new vscode.Range(c.newStart, 0, c.newEnd - 1, 0), hoverMessage: hover(c) });
			} else {
				const line = Math.max(0, c.newStart - 1);
				deleted.push({ range: new vscode.Range(line, 0, line, 0), hoverMessage: hover(c) });
			}
		}
		editor.setDecorations(this.changed, changed);
		editor.setDecorations(this.deleted, deleted);
	}

	/**
	 * The markers in the color `changeline.reviewModeForeground`: the overview ruler takes the theme color, the gutter
	 * markers (images, which cannot take theme colors) the value of the color customizations or the default of the theme kind.
	 */
	private createDecorations(): void {
		const color = gutterColor();
		this.changed = vscode.window.createTextEditorDecorationType({
			gutterIconPath: SVG(color, 'bar'),
			gutterIconSize: 'contain',
			overviewRulerColor: new vscode.ThemeColor('changeline.reviewModeForeground'),
			overviewRulerLane: vscode.OverviewRulerLane.Left,
		});
		this.deleted = vscode.window.createTextEditorDecorationType({ gutterIconPath: SVG(color, 'triangle'), gutterIconSize: 'contain' });
	}

	private recolor(): void {
		this.changed.dispose();
		this.deleted.dispose();
		this.createDecorations();
		this.schedule();
	}

	dispose(): void {
		this.subscriptions.forEach((d) => d.dispose());
		this.changed.dispose();
		this.deleted.dispose();
		this.status.dispose();
	}
}
