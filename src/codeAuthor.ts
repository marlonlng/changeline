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

	constructor() {
		this.subscriptions = [
			vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('changeline.codeVision') && this.emitter.fire()),
			vscode.workspace.onDidSaveTextDocument(() => this.emitter.fire()),
			services().repos.onDidChangeState(() => this.emitter.fire()),
		];
	}

	async provideCodeLenses(doc: vscode.TextDocument, token: vscode.CancellationToken): Promise<vscode.CodeLens[]> {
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
		const lenses: vscode.CodeLens[] = [];
		const visit = (list: vscode.DocumentSymbol[], depth: number) => {
			for (const s of list) {
				if (KINDS.has(s.kind)) {
					const counts = new Map<string, number>();
					for (let line = s.range.start.line; line <= s.range.end.line && line < authors.length; line++) {
						counts.set(authors[line], (counts.get(authors[line]) ?? 0) + 1);
					}
					const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
					if (sorted.length) {
						const title = sorted.length > 1 ? `$(account) ${sorted[0][0]} +${sorted.length - 1}` : `$(account) ${sorted[0][0]}`;
						lenses.push(new vscode.CodeLens(s.selectionRange, { title, tooltip: sorted.map(([a, n]) => `${a}: ${n}`).join('\n'), command: 'changeline.annotate', arguments: [doc.uri] }));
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
		this.subscriptions.forEach((d) => d.dispose());
		this.emitter.dispose();
	}
}
