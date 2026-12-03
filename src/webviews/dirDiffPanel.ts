import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { DiffTarget } from '../diff';
import { decodeText } from '../shared/encoding';
import { compareListings, DirEntry, sameText, SyncOp } from '../shared/dirDiff';
import { externalDiffConfigured, showExternalDiff, toolNames } from '../externalTools';
import { services } from '../services';
import { plural } from '../util';
import { DIFF_HELP_URL, DiffSession } from './diffPanel';
import { RpcHandlers, WebviewPanelBase } from './host';

const SKIP = new Set(['.git', 'node_modules']);
const LIMIT = 20000;
/** Prefix of the requests and events of the differences pane (an embedded diff viewer). */
const PANE = 'pane.';

/** The encoding VS Code uses for a file without byte order mark (`files.encoding`). */
function fileEncoding(file: string): string {
	return vscode.workspace.getConfiguration('files', vscode.Uri.file(file)).get<string>('encoding', 'utf8');
}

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

/**
 * JetBrains' Compare Directories: files of two folders, by content, with diff and synchronize actions. The differences
 * pane below the table is the diff viewer, with the files that differ as its file list.
 */
export class DirDiffPanel extends WebviewPanelBase {
	/** The folder diff opened last (end-to-end tests). */
	static last?: DirDiffPanel;
	private session?: DiffSession;
	private entries: DirEntry[] = [];

	static show(left: string, right: string): DirDiffPanel {
		return new DirDiffPanel(left, right);
	}

	private constructor(private left: string, private right: string) {
		super(services().context.extensionUri, 'changeline.dirDiff', vscode.l10n.t('{0} ↔ {1}', path.basename(left), path.basename(right)), 'dirDiff', null, vscode.ViewColumn.Active);
		DirDiffPanel.last = this;
	}

	/** The two folders compared. */
	get folders(): { left: string; right: string } {
		return { left: this.left, right: this.right };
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

	private data(): { left: string; right: string; entries: DirEntry[]; truncated: boolean; compareBy: string; warnWhenDelete: boolean; externalDiff: boolean; externalDiffNames: string[] } {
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
					return sameText(decodeText(read(this.left, p), fileEncoding(path.join(this.left, p))), decodeText(read(this.right, p), fileEncoding(path.join(this.right, p))));
				default:
					return read(this.left, p).equals(read(this.right, p));
			}
		};
		this.entries = compareListings(l, r, same, this.compareBy !== 'text' && this.compareBy !== 'timestamp');
		this.panel.title = vscode.l10n.t('{0} ↔ {1}', path.basename(this.left), path.basename(this.right));
		void this.session?.reload();
		return { left: this.left, right: this.right, entries: this.entries, truncated: l.size >= LIMIT || r.size >= LIMIT, compareBy: this.compareBy, warnWhenDelete: this.warnWhenDelete, externalDiff: externalDiffConfigured(), externalDiffNames: toolNames('externalDiff') };
	}

	/** The diff of one file of the folders: both sides are files that can be edited. */
	private target(rel: string): DiffTarget {
		const state = this.entries.find((e) => e.path === rel)?.state;
		return {
			path: rel,
			status: state === 'left' ? 'D' : state === 'right' ? 'A' : 'M',
			left: { kind: 'file', path: path.join(this.left, rel) },
			right: { kind: 'file', path: path.join(this.right, rel) },
			leftTitle: path.join(path.basename(this.left), rel),
			rightTitle: path.join(path.basename(this.right), rel),
			mode: 'compare',
		};
	}

	/** Shows a file in the differences pane, with the other files that differ for F7 and Alt+Left / Alt+Right. */
	private select(rel: string, paths: string[]): void {
		const list = paths.includes(rel) ? paths : [rel];
		const ctx = { targets: list.map((p) => this.target(p)), index: list.indexOf(rel) };
		if (!this.session) {
			this.session = new DiffSession(ctx, {
				emit: (name, data) => this.rpc.emit(PANE + name, data),
				onNavigate: (t) => this.rpc.emit('selected', { path: t.path }),
				newWindow: async () => {
					this.panel.reveal(undefined, false);
					await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
				},
			});
			this.disposables.push(this.session);
			return;
		}
		const current = this.session.ctx;
		if (current.targets[current.index]?.path === rel && current.targets.map((t) => t.path).join('\n') === list.join('\n')) {
			return;
		}
		this.session.setContext(ctx);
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
		const own: RpcHandlers = {
			ready: () => this.data(),
			refresh: () => this.data(),
			compareBy: (p: { by: 'contents' | 'text' | 'size' | 'timestamp' | 'sizeTimestamp' }) => {
				this.compareBy = p.by;
				return this.data();
			},
			select: (p: { path: string; paths: string[] }) => this.select(p.path, p.paths),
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
						const onLeft = fs.existsSync(path.join(this.left, o.path));
						const onRight = fs.existsSync(path.join(this.right, o.path));
						if (onLeft !== onRight) {
							fs.rmSync(path.join(onLeft ? this.left : this.right, o.path), { force: true });
						}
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
			externalFile: (p: { path: string }) => {
				const l = path.join(this.left, p.path);
				const r = path.join(this.right, p.path);
				return showExternalDiff(path.basename(p.path), fs.existsSync(l) ? { path: l, title: l } : { content: Buffer.alloc(0), title: l }, fs.existsSync(r) ? { path: r, title: r } : { content: Buffer.alloc(0), title: r });
			},
			swap: () => {
				[this.left, this.right] = [this.right, this.left];
				if (this.session) {
					this.session.setContext({ ...this.session.ctx, targets: this.session.ctx.targets.map((t) => this.target(t.path)) });
				}
				return this.data();
			},
			setPath: (p: { side: 'left' | 'right'; path: string }) => {
				const dir = p.path.trim().replace(/^~(?=$|[\\/])/, os.homedir());
				if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
					void vscode.window.showWarningMessage(vscode.l10n.t('{0} is not a folder.', dir));
				} else if (p.side === 'left') {
					this.left = path.resolve(dir);
				} else {
					this.right = path.resolve(dir);
				}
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
			help: () => {
				void vscode.env.openExternal(vscode.Uri.parse(DIFF_HELP_URL));
				return DIFF_HELP_URL;
			},
			compareNew: async (p: { left: string; right: string }) => {
				const l = vscode.Uri.file(path.join(this.left, p.left));
				const r = vscode.Uri.file(path.join(this.right, p.right));
				await vscode.commands.executeCommand('changeline.compareFiles', l, [l, r]);
			},
		};
		return new Proxy(own, {
			get: (target, name) => (typeof name === 'string' && name.startsWith(PANE) ? this.session?.handlers[name.slice(PANE.length)] : target[name as string]),
		});
	}
}
