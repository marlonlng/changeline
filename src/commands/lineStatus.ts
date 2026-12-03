import * as vscode from 'vscode';
import type { CommitController } from '../commit';
import { localChangeTarget, openDiff } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { applyLines, chunkKey, diffLines, splitLines } from '../shared/diff';
import { applyLineChanges, chunkForLineChange, chunksAtLines, LineChange, originalText, revertLineChange, textDelta } from '../shared/lineChanges';
import { config } from '../util';
import type { ScmIntegration } from '../views/scmProvider';
import { moveChunkToChangelist, moveChunksToChangelist } from './changelistPicker';
import type { CommandContext } from './common';

/** The 0-based line ranges of the selections of an editor; a selection ending at the start of a line leaves that line out. */
function selectedLines(editor: vscode.TextEditor): { start: number; end: number }[] {
	return editor.selections.map((s) => ({ start: s.start.line, end: s.end.line > s.start.line && s.end.character === 0 ? s.end.line - 1 : s.end.line }));
}

/**
 * JetBrains' commit field of the change popup: asks for the message in an input box with an Amend toggle (the
 * message of the last commit is filled in when amending with an empty message). Undefined when cancelled.
 */
export async function askCommitMessage(repo: Repository, initial: string): Promise<{ message: string; amend: boolean } | undefined> {
	const box = vscode.window.createInputBox();
	let amend = false;
	const update = () => {
		box.title = amend ? vscode.l10n.t('Amend Commit with this Change') : vscode.l10n.t('Commit this Change');
		box.buttons = [{ iconPath: new vscode.ThemeIcon(amend ? 'pass-filled' : 'circle-large-outline'), tooltip: amend ? vscode.l10n.t('Amend (on)') : vscode.l10n.t('Amend') }];
	};
	box.value = initial;
	box.placeholder = vscode.l10n.t('Commit Message');
	box.prompt = vscode.l10n.t('Enter commits the change');
	update();
	return new Promise((resolve) => {
		let done = false;
		const finish = (r: { message: string; amend: boolean } | undefined) => {
			if (!done) {
				done = true;
				resolve(r);
				box.dispose();
			}
		};
		box.onDidTriggerButton(async () => {
			amend = !amend;
			if (amend && !box.value.trim() && repo.state.head) {
				box.value = (await repo.getCommit('HEAD').catch(() => undefined))?.body ?? '';
			}
			update();
		});
		box.onDidChangeValue(() => (box.validationMessage = undefined));
		box.onDidAccept(() => {
			if (!box.value.trim()) {
				box.validationMessage = vscode.l10n.t('Specify a commit message.');
				return;
			}
			finish({ message: box.value, amend });
		});
		box.onDidHide(() => finish(undefined));
		box.show();
	});
}

interface ChangeAt {
	uri: vscode.Uri;
	repo: Repository;
	document: vscode.TextDocument;
	original: string;
	changes: LineChange[];
	index: number;
}

/** Resolves the arguments VS Code passes to scm/change/title actions: the file, the quick diff changes and the index of the shown one. */
async function changeAt(scm: ScmIntegration, uri: unknown, changes: unknown, index: unknown): Promise<ChangeAt | undefined> {
	if (!(uri instanceof vscode.Uri) || !Array.isArray(changes) || typeof index !== 'number' || !changes[index]) {
		return undefined;
	}
	const repo = services().repos.getRepository(uri);
	const originalUri = repo && (await scm.originalResource(repo, uri));
	if (!repo || !originalUri) {
		return undefined;
	}
	const [document, originalDocument] = await Promise.all([vscode.workspace.openTextDocument(uri), vscode.workspace.openTextDocument(originalUri)]);
	return { uri, repo, document, original: originalDocument.getText(), changes: changes as LineChange[], index };
}

/** Commands of the change popup in the editor gutter (JetBrains: Rollback Lines, Show Diff, Copy, Move to Another Changelist). */
export function registerLineStatusCommands(ctx: CommandContext, scm: ScmIntegration, commit: CommitController): void {
	ctx.register('changeline.lineStatus.rollback', async (uri?: unknown, changes?: unknown, index?: unknown) => {
		const c = await changeAt(scm, uri, changes, index);
		if (!c) {
			return;
		}
		const before = c.document.getText();
		const delta = textDelta(before, revertLineChange(c.original, before, c.changes, c.index));
		const edit = new vscode.WorkspaceEdit();
		edit.replace(c.uri, new vscode.Range(c.document.positionAt(delta.start), c.document.positionAt(delta.end)), delta.text);
		await vscode.workspace.applyEdit(edit);
	});
	ctx.register('changeline.lineStatus.showDiff', async (uri?: unknown, changes?: unknown, index?: unknown) => {
		const c = await changeAt(scm, uri, changes, index);
		if (!c) {
			return;
		}
		const rel = c.repo.relativePath(c.uri.fsPath);
		const change = c.repo.state.changes.find((x) => x.path === rel) ?? { path: rel, status: 'M' as const };
		const group = config('commit.useStagingArea', false) ? 'unstaged' : 'changelist';
		await openDiff({ targets: [localChangeTarget(c.repo, change, group)], index: 0, focus: c.changes[c.index] });
	});
	ctx.register('changeline.lineStatus.stage', async (uri?: unknown, changes?: unknown, index?: unknown) => {
		const c = await changeAt(scm, uri, changes, index);
		if (!c) {
			return;
		}
		await c.repo.writeIndexContent(c.repo.relativePath(c.uri.fsPath), applyLineChanges(c.original, c.document.getText(), [c.changes[c.index]]));
		await c.repo.refresh();
	});
	ctx.register('changeline.lineStatus.commit', async (uri?: unknown, changes?: unknown, index?: unknown) => {
		const c = await changeAt(scm, uri, changes, index);
		if (!c) {
			return;
		}
		const abs = c.repo.absolutePath(c.repo.relativePath(c.uri.fsPath));
		await c.document.save();
		const oldLines = splitLines(c.original);
		const newLines = splitLines(c.document.getText());
		const chunks = diffLines(oldLines, newLines);
		const i = chunkForLineChange(chunks, c.changes[c.index]);
		const keys = chunks.map((x) => chunkKey(x, oldLines, newLines));
		const cl = services().changelists;
		if (config('commit.useStagingArea', false)) {
			await c.repo.writeIndexContent(c.repo.relativePath(c.uri.fsPath), applyLineChanges(c.original, c.document.getText(), [c.changes[c.index]]));
		} else if (i >= 0) {
			cl.includeOnly([abs]);
			keys.forEach((k, n) => {
				if (n !== i) {
					cl.setChunkInclusion(abs, k, false, keys);
				}
			});
		}
		await c.repo.refresh();
		const answer = await askCommitMessage(c.repo, commit.message);
		if (answer) {
			commit.setMessage(answer.message);
			await commit.commit({ message: answer.message, amend: answer.amend, push: false, options: commit.options });
		}
	});
	ctx.register('changeline.rollbackLines', async () => {
		const editor = vscode.window.activeTextEditor;
		const uri = editor?.document.uri;
		const repo = uri?.scheme === 'file' ? services().repos.getRepository(uri) : undefined;
		if (!editor || !uri || !repo) {
			await vscode.commands.executeCommand('changeline.changes.rollback');
			return;
		}
		const originalUri = await scm.originalResource(repo, uri);
		if (originalUri) {
			const before = editor.document.getText();
			const oldLines = splitLines((await vscode.workspace.openTextDocument(originalUri)).getText());
			const newLines = splitLines(before);
			const chunks = diffLines(oldLines, newLines);
			const hit = new Set(chunksAtLines(chunks, selectedLines(editor)));
			if (hit.size) {
				const delta = textDelta(before, applyLines(oldLines, newLines, chunks, (_c, i) => !hit.has(i), () => false));
				const edit = new vscode.WorkspaceEdit();
				edit.replace(uri, new vscode.Range(editor.document.positionAt(delta.start), editor.document.positionAt(delta.end)), delta.text);
				await vscode.workspace.applyEdit(edit);
				return;
			}
		}
		await vscode.commands.executeCommand('changeline.rollbackFile', uri);
	});
	ctx.register('changeline.moveLinesToChangelist', async () => {
		const editor = vscode.window.activeTextEditor;
		const uri = editor?.document.uri;
		const repo = uri?.scheme === 'file' ? services().repos.getRepository(uri) : undefined;
		if (!editor || !uri || !repo) {
			return;
		}
		if (config('commit.useStagingArea', false)) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Changelists are not used with the staging area.'));
			return;
		}
		const rel = repo.relativePath(uri.fsPath);
		const head = await repo.getContentOrEmpty('HEAD', rel, { filters: true });
		const oldLines = splitLines(head?.toString('utf8') ?? '');
		const newLines = splitLines(editor.document.getText());
		const chunks = diffLines(oldLines, newLines);
		const hit = chunksAtLines(chunks, selectedLines(editor));
		if (!hit.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('There are no changed lines at the caret.'));
			return;
		}
		await moveChunksToChangelist(repo.absolutePath(rel), hit.map((i) => chunkKey(chunks[i], oldLines, newLines)));
	});
	ctx.register('changeline.lineStatus.copy', async (uri?: unknown, changes?: unknown, index?: unknown) => {
		const c = await changeAt(scm, uri, changes, index);
		const text = c && originalText(c.original, c.changes[c.index]);
		if (text) {
			await vscode.env.clipboard.writeText(text);
		}
	});
	ctx.register('changeline.lineStatus.moveToChangelist', async (uri?: unknown, changes?: unknown, index?: unknown) => {
		const c = await changeAt(scm, uri, changes, index);
		if (!c) {
			return;
		}
		const oldLines = splitLines(c.original);
		const newLines = splitLines(c.document.getText());
		const chunks = diffLines(oldLines, newLines);
		const i = chunkForLineChange(chunks, c.changes[c.index]);
		if (i >= 0) {
			await moveChunkToChangelist(c.repo.absolutePath(c.repo.relativePath(c.uri.fsPath)), chunkKey(chunks[i], oldLines, newLines));
		}
	});
}
