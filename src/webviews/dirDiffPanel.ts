import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { compareListings, DirEntry } from '../shared/dirDiff';
import { services } from '../services';
import { RpcHandlers, WebviewPanelBase } from './host';

const SKIP = new Set(['.git', 'node_modules']);
const LIMIT = 20000;

function listing(root: string): Map<string, { size: number; time: number }> {
	const out = new Map<string, { size: number; time: number }>();
	const walk = (dir: string) => {
		for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
			if (out.size >= LIMIT || SKIP.has(e.name)) {
				continue;
			}
			const abs = path.join(dir, e.name);
			if (e.isDirectory()) {
				walk(abs);
			} else if (e.isFile()) {
				const st = fs.statSync(abs);
				out.set(path.relative(root, abs).split(path.sep).join('/'), { size: st.size, time: st.mtimeMs });
			}
		}
	};
	walk(root);
	return out;
}

/** JetBrains' Compare Directories: files of two folders, by content, with diff and synchronize actions. */
export class DirDiffPanel extends WebviewPanelBase {
	static show(left: string, right: string): void {
		new DirDiffPanel(left, right);
	}

	private constructor(private readonly left: string, private readonly right: string) {
		super(services().context.extensionUri, 'changeline.dirDiff', vscode.l10n.t('{0} ↔ {1}', path.basename(left), path.basename(right)), 'dirDiff', null, vscode.ViewColumn.Active);
	}

	private compareBy: 'contents' | 'size' | 'timestamp' = 'contents';

	private data(): { left: string; right: string; entries: DirEntry[]; truncated: boolean; compareBy: string } {
		const l = listing(this.left);
		const r = listing(this.right);
		const same = (p: string) =>
			this.compareBy === 'size' ? true : this.compareBy === 'timestamp' ? Math.abs(l.get(p)!.time - r.get(p)!.time) < 1000 : fs.readFileSync(path.join(this.left, p)).equals(fs.readFileSync(path.join(this.right, p)));
		return { left: this.left, right: this.right, entries: compareListings(l, r, same), truncated: l.size >= LIMIT || r.size >= LIMIT, compareBy: this.compareBy };
	}

	protected handlers(): RpcHandlers {
		return {
			ready: () => this.data(),
			refresh: () => this.data(),
			compareBy: (p: { by: 'contents' | 'size' | 'timestamp' }) => {
				this.compareBy = p.by;
				return this.data();
			},
			open: async (p: { path: string }) => {
				const l = vscode.Uri.file(path.join(this.left, p.path));
				const r = vscode.Uri.file(path.join(this.right, p.path));
				if (fs.existsSync(l.fsPath) && fs.existsSync(r.fsPath)) {
					await vscode.commands.executeCommand('changeline.compareFiles', l, [l, r]);
				} else {
					await vscode.window.showTextDocument(fs.existsSync(l.fsPath) ? l : r, { preview: true });
				}
			},
			sync: async (p: { paths: string[]; to: 'left' | 'right' }) => {
				const [from, to] = p.to === 'right' ? [this.left, this.right] : [this.right, this.left];
				const ok = await vscode.window.showWarningMessage(vscode.l10n.t('Synchronize {0} to {1}? Files there are overwritten or deleted.', p.paths.length === 1 ? p.paths[0] : String(p.paths.length), to), { modal: true }, vscode.l10n.t('Synchronize'));
				if (!ok) {
					return this.data();
				}
				for (const rel of p.paths) {
					const src = path.join(from, rel);
					const dst = path.join(to, rel);
					if (fs.existsSync(src)) {
						fs.mkdirSync(path.dirname(dst), { recursive: true });
						fs.copyFileSync(src, dst);
					} else {
						fs.rmSync(dst, { force: true });
					}
				}
				return this.data();
			},
		};
	}
}
