import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { compareListings, DirEntry, sameText, SyncOp } from '../shared/dirDiff';
import { externalDiffConfigured, showExternalDiff } from '../externalTools';
import { services } from '../services';
import { plural } from '../util';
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

	private constructor(private left: string, private right: string) {
		super(services().context.extensionUri, 'changeline.dirDiff', vscode.l10n.t('{0} ↔ {1}', path.basename(left), path.basename(right)), 'dirDiff', null, vscode.ViewColumn.Active);
	}

	private compareBy: 'contents' | 'text' | 'size' | 'timestamp' | 'sizeTimestamp' = 'contents';

	/** JetBrains' Warn When Delete: synchronizing asks before files are deleted. */
	private get warnWhenDelete(): boolean {
		return services().context.globalState.get('changeline.dirDiff.warnWhenDelete', true);
	}

	/** Asks before deleting files when Warn When Delete is on. */
	private async confirmDelete(paths: string[]): Promise<boolean> {
		if (!paths.length || !this.warnWhenDelete) {
			return true;
		}
		const ok = vscode.l10n.t('Delete');
		return (await vscode.window.showWarningMessage(vscode.l10n.t('Delete {0}?', paths.length === 1 ? paths[0] : plural(paths.length, '{0} file', '{0} files')), { modal: true, detail: paths.slice(0, 20).join('\n') }, ok)) === ok;
	}

	private data(): { left: string; right: string; entries: DirEntry[]; truncated: boolean; compareBy: string; warnWhenDelete: boolean; externalDiff: boolean } {
		const l = listing(this.left);
		const r = listing(this.right);
		const read = (root: string, p: string) => fs.readFileSync(path.join(root, p));
		const sameTime = (p: string) => Math.abs(l.get(p)!.time - r.get(p)!.time) < 1000;
		const same = (p: string) => {
			switch (this.compareBy) {
				case 'size':
					return true;
				case 'timestamp':
				case 'sizeTimestamp':
					return sameTime(p);
				case 'text':
					return sameText(read(this.left, p).toString('utf8'), read(this.right, p).toString('utf8'));
				default:
					return read(this.left, p).equals(read(this.right, p));
			}
		};
		const entries = compareListings(l, r, same, this.compareBy !== 'text' && this.compareBy !== 'timestamp');
		this.panel.title = vscode.l10n.t('{0} ↔ {1}', path.basename(this.left), path.basename(this.right));
		return { left: this.left, right: this.right, entries, truncated: l.size >= LIMIT || r.size >= LIMIT, compareBy: this.compareBy, warnWhenDelete: this.warnWhenDelete, externalDiff: externalDiffConfigured() };
	}

	private copy(from: string, to: string, rel: string): void {
		const src = path.join(from, rel);
		const dst = path.join(to, rel);
		if (fs.existsSync(src)) {
			fs.mkdirSync(path.dirname(dst), { recursive: true });
			fs.copyFileSync(src, dst);
		} else {
			fs.rmSync(dst, { force: true });
		}
	}

	protected handlers(): RpcHandlers {
		return {
			ready: () => this.data(),
			refresh: () => this.data(),
			compareBy: (p: { by: 'contents' | 'text' | 'size' | 'timestamp' | 'sizeTimestamp' }) => {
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
				if (!(await this.confirmDelete(p.paths.filter((rel) => !fs.existsSync(path.join(from, rel)) && fs.existsSync(path.join(to, rel)))))) {
					return this.data();
				}
				for (const rel of p.paths) {
					this.copy(from, to, rel);
				}
				return this.data();
			},
			syncActions: async (p: { ops: { path: string; op: SyncOp }[] }) => {
				const ops = p.ops.filter((o) => o.op !== 'none');
				if (!ops.length) {
					return this.data();
				}
				if (!(await this.confirmDelete(ops.filter((o) => o.op === 'delete').map((o) => o.path)))) {
					return this.data();
				}
				for (const o of ops) {
					if (o.op === 'copyRight') {
						this.copy(this.left, this.right, o.path);
					} else if (o.op === 'copyLeft') {
						this.copy(this.right, this.left, o.path);
					} else {
						fs.rmSync(path.join(this.left, o.path), { force: true });
						fs.rmSync(path.join(this.right, o.path), { force: true });
					}
				}
				return this.data();
			},
			setWarnWhenDelete: async (p: { on: boolean }) => {
				await services().context.globalState.update('changeline.dirDiff.warnWhenDelete', p.on);
				return this.data();
			},
			editSource: async (p: { path: string }) => {
				const l = path.join(this.left, p.path);
				await vscode.window.showTextDocument(vscode.Uri.file(fs.existsSync(l) ? l : path.join(this.right, p.path)), { preview: false });
			},
			external: () => showExternalDiff(path.basename(this.left), { path: this.left, title: this.left }, { path: this.right, title: this.right }),
			swap: () => {
				[this.left, this.right] = [this.right, this.left];
				return this.data();
			},
			browse: async (p: { side: 'left' | 'right' }) => {
				const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, defaultUri: vscode.Uri.file(p.side === 'left' ? this.left : this.right) });
				if (picked?.[0]) {
					if (p.side === 'left') {
						this.left = picked[0].fsPath;
					} else {
						this.right = picked[0].fsPath;
					}
				}
				return this.data();
			},
			preview: (p: { path: string }) => {
				const text = (root: string) => {
					const file = path.join(root, p.path);
					if (!fs.existsSync(file)) {
						return '';
					}
					const buf = fs.readFileSync(file);
					return buf.length > 2_000_000 || buf.subarray(0, 8000).includes(0) ? null : buf.toString('utf8');
				};
				return { left: text(this.left), right: text(this.right) };
			},
			compareNew: async (p: { left: string; right: string }) => {
				const l = vscode.Uri.file(path.join(this.left, p.left));
				const r = vscode.Uri.file(path.join(this.right, p.right));
				await vscode.commands.executeCommand('changeline.compareFiles', l, [l, r]);
			},
		};
	}
}
