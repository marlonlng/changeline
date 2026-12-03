import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { matchesToolPattern, toolCommand } from './shared/toolCommand';
import { config } from './util';

function temp(name: string, content: Buffer | string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-ext-'));
	const file = path.join(dir, name);
	fs.writeFileSync(file, content);
	return file;
}

function run(command: string): Promise<number> {
	return new Promise((resolve) => {
		const child = cp.spawn(command, { shell: true, stdio: 'ignore' });
		child.on('error', (e) => {
			void vscode.window.showErrorMessage(vscode.l10n.t('The external tool could not be started: {0}', e.message));
			resolve(-1);
		});
		child.on('exit', (code) => resolve(code ?? 0));
	});
}

interface ToolAssociation {
	pattern: string;
	command: string;
}

/**
 * JetBrains' external tools per file type: the first tool of `changeline.<kind>.tools` whose pattern matches the file
 * name, else `changeline.<kind>.command`.
 */
export function toolFor(kind: 'externalDiff' | 'externalMerge', fileName?: string): string {
	const tools = config<ToolAssociation[]>(`${kind}.tools`, []).filter((t) => t && typeof t.command === 'string' && t.command.trim());
	const match = fileName ? tools.find((t) => typeof t.pattern === 'string' && matchesToolPattern(fileName, t.pattern)) : undefined;
	return (match?.command ?? config(`${kind}.command`, '')).trim();
}

export function externalDiffConfigured(fileName?: string): boolean {
	return !!toolFor('externalDiff', fileName) || (!fileName && config<ToolAssociation[]>('externalDiff.tools', []).length > 0);
}

export function externalMergeConfigured(fileName?: string): boolean {
	return !!toolFor('externalMerge', fileName) || (!fileName && config<ToolAssociation[]>('externalMerge.tools', []).length > 0);
}

/**
 * JetBrains' "Show Diff in External Tool": the tool for the file with $LEFT, $RIGHT, $LEFT_TITLE and $RIGHT_TITLE, and
 * $BASE for the three-side viewer (JetBrains' %3).
 */
export async function showExternalDiff(fileName: string, left: { content?: Buffer; path?: string; title: string }, right: { content?: Buffer; path?: string; title: string }, base?: { content?: Buffer; path?: string; title: string }): Promise<void> {
	const leftPath = left.path ?? temp(`left-${fileName}`, left.content ?? '');
	const rightPath = right.path ?? temp(`right-${fileName}`, right.content ?? '');
	const basePath = base ? base.path ?? temp(`base-${fileName}`, base.content ?? '') : '';
	void run(toolCommand(toolFor('externalDiff', fileName), { LEFT: leftPath, RIGHT: rightPath, BASE: basePath, LEFT_TITLE: left.title, RIGHT_TITLE: right.title, BASE_TITLE: base?.title ?? '' }, process.platform));
}

/**
 * JetBrains' external merge tool for the file with $BASE, $LEFT, $RIGHT and $OUTPUT. Returns the merged text when the
 * user confirms the result after the tool exits, or right away with `changeline.externalMerge.trustExitCode`.
 */
export async function runExternalMerge(fileName: string, base: string, left: string, right: string): Promise<string | undefined> {
	const output = temp(`merged-${fileName}`, left);
	const code = await run(toolCommand(toolFor('externalMerge', fileName), { BASE: temp(`base-${fileName}`, base), LEFT: temp(`left-${fileName}`, left), RIGHT: temp(`right-${fileName}`, right), OUTPUT: output }, process.platform));
	if (config('externalMerge.trustExitCode', false)) {
		if (code !== 0) {
			void vscode.window.showWarningMessage(vscode.l10n.t('The external merge tool exited with code {0}; {1} stays unresolved.', code, fileName));
			return undefined;
		}
		return fs.readFileSync(output, 'utf8');
	}
	const resolved = vscode.l10n.t('Mark as Resolved');
	const choice = await vscode.window.showInformationMessage(code === 0 ? vscode.l10n.t('The external merge tool closed. Use its result for {0}?', fileName) : vscode.l10n.t('The external merge tool exited with code {0}. Use its result for {1} anyway?', code, fileName), { modal: true }, resolved);
	return choice === resolved ? fs.readFileSync(output, 'utf8') : undefined;
}
