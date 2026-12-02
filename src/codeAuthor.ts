import * as vscode from 'vscode';
import { UNCOMMITTED_HASH } from './git/parsers';
import { services } from './services';
import { config } from './util';

const KINDS = new Set([vscode.SymbolKind.Class, vscode.SymbolKind.Interface, vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor, vscode.SymbolKind.Enum, vscode.SymbolKind.Struct]);

/**
 * JetBrains' Code Vision "Code author": above classes and functions, the author of most of their lines plus the
 * number of other authors, from git blame of the file. A click annotates the file.
 */
export class CodeAuthorLens implements vscode.CodeLensProvider, vscode.Disposable {
	private readonly cache = new Map<string, { version: number; authors: string[] }>();
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeCodeLenses = this.emitter.event;
	private readonly subscriptions: vscode.Disposable[];
	private readonly right = vscode.window.createTextEditorDecorationType({ after: { color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '0 0 0 3em' } });
	private timer?: NodeJS.Timeout;

	constructor() {
		const changed = () => {
			this.emitter.fire();
			this.scheduleRight();
		};
		this.subscriptions = [
			vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('changeline.codeVision') && changed()),
			vscode.workspace.onDidSaveTextDocument(changed),
			services().repos.onDidChangeState(changed),
			vscode.window.onDidChangeVisibleTextEditors(() => this.scheduleRight()),
			vscode.workspace.onDidChangeTextDocument((e) => vscode.window.visibleTextEditors.some((ed) => ed.document === e.document) && this.scheduleRight(800)),
			this.right,
		];
		this.scheduleRight();
	}

	private scheduleRight(delay = 200): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.timer = setTimeout(() => vscode.window.visibleTextEditors.forEach((e) => void this.renderRight(e)), delay);
	}

	/** Code author "On the right": the hint at the end of the declaration line instead of a lens above it. */
	async renderRight(editor: vscode.TextEditor): Promise<vscode.DecorationOptions[]> {
		const options: vscode.DecorationOptions[] = [];
		if (config<'above' | 'right'>('codeVision.authorPosition', 'above') === 'right') {
			const tokenSource = new vscode.CancellationTokenSource();
			for (const e of await this.entries(editor.document, tokenSource.token)) {
				const line = editor.document.lineAt(e.range.start.line);
				const hover = new vscode.MarkdownString(`${e.tooltip.replace(/\n/g, '  \n')}\n\n[${vscode.l10n.t('Annotate with Git Blame')}](command:changeline.annotate?${encodeURIComponent(JSON.stringify([editor.document.uri]))})`);
				hover.isTrusted = { enabledCommands: ['changeline.annotate'] };
				options.push({ range: new vscode.Range(line.range.end, line.range.end), hoverMessage: hover, renderOptions: { after: { contentText: e.label } } });
			}
			tokenSource.dispose();
		}
		editor.setDecorations(this.right, options);
		return options;
	}

	async provideCodeLenses(doc: vscode.TextDocument, token: vscode.CancellationToken): Promise<vscode.CodeLens[]> {
		if (config<'above' | 'right'>('codeVision.authorPosition', 'above') === 'right') {
			return [];
		}
		return (await this.entries(doc, token)).map((e) => new vscode.CodeLens(e.range, { title: `$(account) ${e.label}`, tooltip: e.tooltip, command: 'changeline.annotate', arguments: [doc.uri] }));
	}

	/** The declarations with the author of most of their lines and the number of other authors. */
	private async entries(doc: vscode.TextDocument, token: vscode.CancellationToken): Promise<{ range: vscode.Range; label: string; tooltip: string }[]> {
		if (!config('codeVision.author', true) || doc.uri.scheme !== 'file' || doc.lineCount > 5000) {
			return [];
		}
		const repo = services().repos.getRepository(doc.uri);
		const rel = repo?.relativePath(doc.uri.fsPath);
		if (!repo || !rel || repo.state.untracked.some((u) => u.path === rel)) {
			return [];
		}
		const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', doc.uri).then(undefined, () => undefined);
		if (!symbols?.length || token.isCancellationRequested) {
			return [];
		}
		const authors = await this.authors(doc, repo, rel);
		if (!authors) {
			return [];
		}
		const lenses: { range: vscode.Range; label: string; tooltip: string }[] = [];
		const visit = (list: vscode.DocumentSymbol[], depth: number) => {
			for (const s of list) {
				if (KINDS.has(s.kind)) {
					const counts = new Map<string, number>();
					for (let line = s.range.start.line; line <= s.range.end.line && line < authors.length; line++) {
						counts.set(authors[line], (counts.get(authors[line]) ?? 0) + 1);
					}
					const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
					if (sorted.length) {
						const label = sorted.length > 1 ? `${sorted[0][0]} +${sorted.length - 1}` : sorted[0][0];
						lenses.push({ range: s.selectionRange, label, tooltip: sorted.map(([a, n]) => `${a}: ${n}`).join('\n') });
					}
				}
				if (depth < 2) {
					visit(s.children, depth + 1);
				}
			}
		};
		visit(symbols, 0);
		return lenses;
	}

	private async authors(doc: vscode.TextDocument, repo: NonNullable<ReturnType<ReturnType<typeof services>['repos']['getRepository']>>, rel: string): Promise<string[] | undefined> {
		const key = doc.uri.toString();
		const cached = this.cache.get(key);
		if (cached && cached.version === doc.version) {
			return cached.authors;
		}
		try {
			const blame = await repo.blame(rel, { contents: doc.getText() });
			const authors: string[] = [];
			for (const l of blame.lines) {
				const c = blame.commits.get(l.hash);
				authors[l.line - 1] = c && c.hash !== UNCOMMITTED_HASH ? c.author : vscode.l10n.t('Not Committed Yet');
			}
			this.cache.set(key, { version: doc.version, authors });
			return authors;
		} catch {
			return undefined;
		}
	}

	dispose(): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.subscriptions.forEach((d) => d.dispose());
		this.emitter.dispose();
	}
}
