import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { toolCommand } from './shared/toolCommand';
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

export function externalDiffConfigured(): boolean {
	return !!config('externalDiff.command', '').trim();
}

export function externalMergeConfigured(): boolean {
	return !!config('externalMerge.command', '').trim();
}

/** JetBrains' "Show Diff in External Tool": `changeline.externalDiff.command` with $LEFT, $RIGHT, $LEFT_TITLE and $RIGHT_TITLE. */
export async function showExternalDiff(fileName: string, left: { content?: Buffer; path?: string; title: string }, right: { content?: Buffer; path?: string; title: string }): Promise<void> {
	const leftPath = left.path ?? temp(`left-${fileName}`, left.content ?? '');
	const rightPath = right.path ?? temp(`right-${fileName}`, right.content ?? '');
	void run(toolCommand(config('externalDiff.command', ''), { LEFT: leftPath, RIGHT: rightPath, LEFT_TITLE: left.title, RIGHT_TITLE: right.title }, process.platform));
}

/**
 * JetBrains' external merge tool: `changeline.externalMerge.command` with $BASE, $LEFT, $RIGHT and $OUTPUT. Returns
 * the merged text when the user confirms the result after the tool exits.
 */
export async function runExternalMerge(fileName: string, base: string, left: string, right: string): Promise<string | undefined> {
	const output = temp(`merged-${fileName}`, left);
	const code = await run(toolCommand(config('externalMerge.command', ''), { BASE: temp(`base-${fileName}`, base), LEFT: temp(`left-${fileName}`, left), RIGHT: temp(`right-${fileName}`, right), OUTPUT: output }, process.platform));
	const resolved = vscode.l10n.t('Mark as Resolved');
	const choice = await vscode.window.showInformationMessage(code === 0 ? vscode.l10n.t('The external merge tool closed. Use its result for {0}?', fileName) : vscode.l10n.t('The external merge tool exited with code {0}. Use its result for {1} anyway?', code, fileName), { modal: true }, resolved);
	return choice === resolved ? fs.readFileSync(output, 'utf8') : undefined;
}
