import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { textUri } from '../content';
import { externalDiffConfigured, externalMergeConfigured, runExternalMerge, showExternalDiff, toolNames } from '../externalTools';
import { pickModel, resolveConflictWithAi } from '../generateMessage';
import { openDiff } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import type { ConflictInfo } from '../shared/types';
import { basename, config, plural, samePath, shortHash } from '../util';
import { RpcHandlers, WebviewPanelBase } from './host';

export interface MergeRequest {
	title: string;
	path: string;
	base: string;
	left: string;
	right: string;
	leftTitle: string;
	rightTitle: string;
	/** Read-only three-side diff (JetBrains' three-side viewer): the middle shows `base` with the changes of both sides. */
	readonly?: { middleTitle: string; editable?: boolean };
	/** Title of the editor tab instead of Merge: <file>. */
	tabTitle?: string;
	/** Title of the middle pane when it is not the merge result (e.g. Staged). */
	resultTitle?: string;
	/** Text of the Apply button. */
	applyLabel?: string;
	/** Revisions of the sides for Annotate with Git Blame in the side panes. */
	annotate?: { repo: Repository; path: string; left?: string; right?: string };
	apply(result: string): Promise<void>;
}

const SETTINGS_KEY = 'changeline.merge.viewSettings';

interface MergeViewSettings {
	whitespace: 'none' | 'trim' | 'all';
	highlight: 'words' | 'lines' | 'none';
	softWrap: boolean;
	collapse: boolean;
	autoApply: boolean;
	gutterMarks: boolean;
}

function mergeSettings(): MergeViewSettings {
	const stored = services().context.globalState.get<Partial<MergeViewSettings>>(SETTINGS_KEY, {});
	return {
		whitespace: stored.whitespace ?? 'none',
		highlight: stored.highlight ?? 'words',
		softWrap: stored.softWrap ?? config('diff.softWraps', false),
		collapse: stored.collapse ?? true,
		autoApply: stored.autoApply ?? config('merge.autoApplyNonConflicting', false),
		gutterMarks: stored.gutterMarks ?? true,
	};
}

export class MergePanel extends WebviewPanelBase {
	private static open = new Map<string, MergePanel>();
	/** The merge window or three-side viewer opened last (end-to-end tests). */
	static last?: MergePanel;
	private resolveDone!: (applied: boolean) => void;
	readonly done = new Promise<boolean>((r) => (this.resolveDone = r));
	private applied = false;

	static show(req: MergeRequest): Promise<boolean> {
		const existing = req.readonly ? undefined : MergePanel.open.get(req.path);
		if (existing && !existing.isDisposed) {
			existing.panel.reveal();
			return existing.done;
		}
		const panel = new MergePanel(req);
		if (!req.readonly) {
			MergePanel.open.set(req.path, panel);
		}
		return panel.done;
	}

	private constructor(private readonly req: MergeRequest) {
		super(services().context.extensionUri, 'changeline.merge', req.tabTitle ?? (req.readonly ? req.title : vscode.l10n.t('Merge: {0}', path.basename(req.path))), 'merge', null, vscode.ViewColumn.Active);
		MergePanel.last = this;
	}

	protected handlers(): RpcHandlers {
		return {
			ready: async () => ({
				canAi: !!(await pickModel()),
				externalMerge: this.req.readonly ? externalDiffConfigured(path.basename(this.req.path)) : externalMergeConfigured(path.basename(this.req.path)),
				externalNames: toolNames(this.req.readonly ? 'externalDiff' : 'externalMerge', path.basename(this.req.path)),
				settings: mergeSettings(),
				title: this.req.title,
				path: this.req.path,
				base: this.req.base,
				left: this.req.left,
				right: this.req.right,
				leftTitle: this.req.leftTitle,
				rightTitle: this.req.rightTitle,
				readonly: this.req.readonly,
				resultTitle: this.req.resultTitle,
				applyLabel: this.req.applyLabel,
				annotate: !!this.req.annotate,
			}),
			editSide: (p: { side: 'left' | 'base' | 'right'; text: string }) => {
				if (this.req.readonly?.editable) {
					this.req[p.side] = p.text;
				}
			},
			blame: async () => {
				const a = this.req.annotate;
				const side = async (revision?: string) => {
					const blame = a && revision ? await a.repo.blame(a.path, { revision }).catch(() => undefined) : undefined;
					if (!blame) {
						return undefined;
					}
					const out: { author: string; date: number; hash: string; summary: string }[] = [];
					for (const l of blame.lines) {
						const c = blame.commits.get(l.hash);
						out[l.line - 1] = { author: c?.author ?? '', date: c?.authorTime ?? 0, hash: l.hash, summary: c?.summary ?? '' };
					}
					return out;
				};
				const [left, right] = await Promise.all([side(a?.left), side(a?.right)]);
				return { left, right };
			},
			aiResolve: async (p: { conflicts: { base: string; left: string; right: string }[] }) => {
				const model = await pickModel();
				if (!model) {
					void vscode.window.showInformationMessage(vscode.l10n.t('No language model is available. Install an extension that provides one, e.g. GitHub Copilot.'));
					return [];
				}
				return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Resolving conflicts with AI...'), cancellable: true }, async (progress, token) => {
					const out: (string | null)[] = [];
					for (const [i, c] of p.conflicts.entries()) {
						progress.report({ message: `${i + 1}/${p.conflicts.length}` });
						out.push(token.isCancellationRequested ? null : await resolveConflictWithAi(model, path.basename(this.req.path), c.base, c.left, c.right, token).catch(() => null));
					}
					return out;
				});
			},
			external: async () => {
				if (this.req.readonly) {
					await showExternalDiff(path.basename(this.req.path), { content: Buffer.from(this.req.left), title: this.req.leftTitle }, { content: Buffer.from(this.req.right), title: this.req.rightTitle }, { content: Buffer.from(this.req.base), title: this.req.readonly.middleTitle });
					return;
				}
				const result = await runExternalMerge(path.basename(this.req.path), this.req.base, this.req.left, this.req.right);
				if (result !== undefined) {
					await this.req.apply(result);
					this.applied = true;
					this.dispose();
				}
			},
			compareContents: async (p: { left: string; right: string; leftTitle: string; rightTitle: string }) => {
				const repo = services().repos.getRepository(vscode.Uri.file(this.req.path));
				if (repo) {
					const rel = repo.relativePath(this.req.path);
					await openDiff({ targets: [{ repo, path: rel, status: 'M', left: { kind: 'text', text: p.left }, right: { kind: 'text', text: p.right }, leftTitle: p.leftTitle, rightTitle: p.rightTitle, mode: 'readonly' }], index: 0 });
				} else {
					const name = path.basename(this.req.path);
					await vscode.commands.executeCommand('vscode.diff', textUri(p.left, name, 'left'), textUri(p.right, name, 'right'), `${p.leftTitle} ↔ ${p.rightTitle}`);
				}
			},
			saveSettings: async (p: Partial<MergeViewSettings>) => {
				const state = services().context.globalState;
				await state.update(SETTINGS_KEY, { ...state.get<Partial<MergeViewSettings>>(SETTINGS_KEY, {}), ...p });
			},
			apply: async (p: { result: string; unresolved: number }) => {
				if (p.unresolved > 0) {
					const choice = await vscode.window.showWarningMessage(
						plural(p.unresolved, 'There is {0} unresolved change. Save the result and mark the file as resolved anyway?', 'There are {0} unresolved changes. Save the result and mark the file as resolved anyway?'),
						{ modal: true },
						vscode.l10n.t('Apply'),
					);
					if (choice !== vscode.l10n.t('Apply')) {
						return false;
					}
				}
				await this.req.apply(p.result);
				this.applied = true;
				this.dispose();
				return true;
			},
			cancel: async (p: { changed: boolean }) => {
				if (p.changed) {
					const choice = await vscode.window.showWarningMessage(vscode.l10n.t('Discard the changes made in the merge window?'), { modal: true }, vscode.l10n.t('Discard'));
					if (choice !== vscode.l10n.t('Discard')) {
						return false;
					}
				}
				this.dispose();
				return true;
			},
		};
	}

	override dispose(): void {
		if (MergePanel.open.get(this.req.path) === this) {
			MergePanel.open.delete(this.req.path);
		}
		this.resolveDone(this.applied);
		super.dispose();
	}
}

/** Labels for the conflict sides depending on the running operation. */
export async function conflictTitles(repo: Repository): Promise<{ left: string; right: string; title: string }> {
	const st = repo.state;
	const branch = st.branch ?? (st.head ? shortHash(st.head) : 'HEAD');
	switch (st.operation) {
		case 'merge': {
			const msg = await repo.readGitFile('MERGE_MSG');
			const m = msg && /^Merge (?:remote-tracking )?branch(?:es)? '([^']+)'/m.exec(msg);
			const theirs = m ? m[1] : st.mergeHead ? shortHash(st.mergeHead) : 'theirs';
			return { left: vscode.l10n.t('Your version ({0})', branch), right: vscode.l10n.t('Changes from {0}', theirs), title: vscode.l10n.t('Merging {0} into {1}', theirs, branch) };
		}
		case 'rebase': {
			const onto = st.rebase?.onto ? shortHash(st.rebase.onto) : 'upstream';
			const head = st.rebase?.stoppedSha ? shortHash(st.rebase.stoppedSha) : 'commit';
			return { left: vscode.l10n.t('Changes from upstream ({0})', onto), right: vscode.l10n.t('Your changes ({0})', head), title: vscode.l10n.t('Rebasing {0}', st.rebase?.headName?.replace('refs/heads/', '') ?? branch) };
		}
		case 'cherry-pick':
			return { left: vscode.l10n.t('Your version ({0})', branch), right: st.cherryPickHead ? vscode.l10n.t('Changes from {0}', shortHash(st.cherryPickHead)) : vscode.l10n.t('Changes from the commit'), title: vscode.l10n.t('Cherry-picking') };
		case 'revert':
			return { left: vscode.l10n.t('Your version ({0})', branch), right: st.revertHead ? vscode.l10n.t('Revert of {0}', shortHash(st.revertHead)) : vscode.l10n.t('Revert of the commit'), title: vscode.l10n.t('Reverting') };
		default:
			return { left: vscode.l10n.t('Your version ({0})', branch), right: vscode.l10n.t('Changes from stash / patch'), title: vscode.l10n.t('Merging') };
	}
}

export async function openGitConflictMerge(repo: Repository, conflict: ConflictInfo): Promise<boolean> {
	const [base, left, right] = await Promise.all([
		repo.getContentOrEmpty(':1', conflict.path, { filters: true }),
		repo.getContentOrEmpty(':2', conflict.path, { filters: true }),
		repo.getContentOrEmpty(':3', conflict.path, { filters: true }),
	]);
	const titles = await conflictTitles(repo);
	let theirs: string | undefined;
	for (const head of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD']) {
		theirs = await repo.revParse(head).catch(() => undefined);
		if (theirs) {
			break;
		}
	}
	return MergePanel.show({
		title: titles.title,
		path: repo.absolutePath(conflict.path),
		annotate: { repo, path: conflict.path, left: 'HEAD', right: theirs },
		base: base?.toString('utf8') ?? '',
		left: left?.toString('utf8') ?? '',
		right: right?.toString('utf8') ?? '',
		leftTitle: titles.left,
		rightTitle: titles.right,
		apply: async (result) => {
			const abs = repo.absolutePath(conflict.path);
			await fs.promises.mkdir(path.dirname(abs), { recursive: true });
			const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
			if (doc && doc.isDirty) {
				await doc.save();
			}
			await fs.promises.writeFile(abs, result, 'utf8');
			await repo.add([conflict.path]);
		},
	});
}

/** JetBrains' three-side viewer: left and right compared with the version in the middle, read-only. */
export function showThreeSide(title: string, file: string, left: { text: string; title: string }, middle: { text: string; title: string }, right: { text: string; title: string }, editable = false): Promise<boolean> {
	return MergePanel.show({ title, path: file, base: middle.text, left: left.text, right: right.text, leftTitle: left.title, rightTitle: right.title, readonly: { middleTitle: middle.title, editable }, apply: async () => undefined });
}
