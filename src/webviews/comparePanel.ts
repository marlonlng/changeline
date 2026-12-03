import * as fs from 'fs';
import * as vscode from 'vscode';
import { confirm } from '../commands/common';
import { commitFileTarget, openDiff, revisionTarget } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { plural } from '../util';
import type { CommitInfo, FileChange } from '../shared/types';
import { RpcHandlers, WebviewPanelBase } from './host';

export interface CompareRequest {
	repo: Repository;
	title: string;
	left: string;
	right?: string;
	leftLabel: string;
	rightLabel: string;
	swappable?: boolean;
	withCommits?: boolean;
	paths?: string[];
	/** A comparison with the working tree shown the other way round (Swap Branches): the working tree on the left. */
	reversed?: boolean;
}

/** A change seen from the other side: added and deleted swap, a rename goes back. Applying it twice gives the change again. */
export function reverseChange(f: FileChange): FileChange {
	const status = f.status === 'A' ? 'D' : f.status === 'D' ? 'A' : f.status;
	return f.origPath ? { ...f, status, path: f.origPath, origPath: f.path } : { ...f, status };
}

async function load(req: CompareRequest) {
	const changes = await req.repo.diffFiles(req.left, req.right, req.paths);
	const files = req.reversed ? changes.map(reverseChange) : changes;
	let sections: { title: string; commits: CommitInfo[] }[] = [];
	if (req.withCommits && req.right) {
		const [a, b] = await Promise.all([
			req.repo.log({ revisions: [`${req.left}..${req.right}`], limit: 2000, order: 'topo' }),
			req.repo.log({ revisions: [`${req.right}..${req.left}`], limit: 2000, order: 'topo' }),
		]);
		sections = [
			{ title: vscode.l10n.t('Commits in {0} that are not in {1}', req.rightLabel, req.leftLabel), commits: a },
			{ title: vscode.l10n.t('Commits in {0} that are not in {1}', req.leftLabel, req.rightLabel), commits: b },
		];
	}
	return { title: req.title, leftLabel: req.leftLabel, rightLabel: req.rightLabel, files, sections, swappable: !!req.swappable };
}

export class ComparePanel extends WebviewPanelBase {
	static async show(req: CompareRequest): Promise<void> {
		new ComparePanel(req);
	}

	private constructor(private req: CompareRequest) {
		super(services().context.extensionUri, 'changeline.compare', req.title, 'compare', null, vscode.ViewColumn.Active);
	}

	/** The side "Get from Branch" takes files from: the branch compared with the working tree or with HEAD. */
	private getSource(): { ref: string; label: string } | undefined {
		if (this.req.right === undefined) {
			return { ref: this.req.left, label: this.req.leftLabel };
		}
		if (this.req.left === 'HEAD') {
			return { ref: this.req.right, label: this.req.rightLabel };
		}
		return undefined;
	}

	private async data() {
		return { ...(await load(this.req)), getFrom: this.getSource()?.label };
	}

	protected handlers(): RpcHandlers {
		return {
			ready: () => this.data(),
			getFromBranch: async (p: { paths: string[] }) => {
				const source = this.getSource();
				const repo = this.req.repo;
				if (!source || !p.paths.length || !(await confirm(vscode.l10n.t('Replace {0} with the version from {1}?', plural(p.paths.length, '{0} local file', '{0} local files'), source.label), vscode.l10n.t('Get'), vscode.l10n.t('Local changes to these files are overwritten.')))) {
					return this.data();
				}
				for (const rel of p.paths) {
					if (await repo.hasFile(source.ref, rel)) {
						await repo.restore([rel], source.ref, { staged: false, worktree: true });
					} else {
						await fs.promises.rm(repo.absolutePath(rel), { force: true });
					}
				}
				await repo.refresh();
				void vscode.window.showInformationMessage(vscode.l10n.t('Got {0} from {1}.', plural(p.paths.length, '{0} file', '{0} files'), source.label));
				return this.data();
			},
			swap: async () => {
				if (!this.req.right) {
					this.req = { ...this.req, reversed: !this.req.reversed, leftLabel: this.req.rightLabel, rightLabel: this.req.leftLabel, title: vscode.l10n.t('Compare {0} with {1}', this.req.rightLabel, this.req.leftLabel) };
					this.panel.title = this.req.title;
					return this.data();
				}
				this.req = { ...this.req, left: this.req.right, right: this.req.left, leftLabel: this.req.rightLabel, rightLabel: this.req.leftLabel, title: vscode.l10n.t('Compare {0} with {1}', this.req.rightLabel, this.req.leftLabel) };
				this.panel.title = this.req.title;
				return this.data();
			},
			commitFiles: async (p: { hash: string }) => {
				const c = await this.req.repo.getCommit(p.hash);
				return this.req.repo.getCommitFiles(c.hash, c.parents);
			},
			openCommitDiff: async (p: { hash: string; path: string; files: FileChange[] }) => {
				const c = await this.req.repo.getCommit(p.hash);
				await openDiff({ targets: p.files.map((f) => commitFileTarget(this.req.repo, c, f)), index: Math.max(0, p.files.findIndex((f) => f.path === p.path)) });
			},
			openDiff: async (p: { path: string; files: FileChange[] }) => {
				const targets = p.files.map((f) => {
					if (this.req.reversed) {
						const t = revisionTarget(this.req.repo, this.req.left, this.req.right, reverseChange(f));
						return { ...t, path: f.path, status: f.status, left: t.right, right: t.left, leftTitle: this.req.leftLabel, rightTitle: this.req.rightLabel, mode: 'readonly' as const };
					}
					const t = revisionTarget(this.req.repo, this.req.left, this.req.right, f);
					return { ...t, leftTitle: this.req.leftLabel, rightTitle: this.req.rightLabel };
				});
				await openDiff({ targets, index: Math.max(0, p.files.findIndex((f) => f.path === p.path)) });
			},
			showInLog: async (p: { hash: string }) => vscode.commands.executeCommand('changeline.showLog', { repo: this.req.repo.root, hash: p.hash }),
			refresh: () => this.data(),
		};
	}
}
