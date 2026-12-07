import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { services } from './services';
import { gitToolConfig, launcherScripts, matchesToolPattern, toolCommand } from './shared/toolCommand';
import { config } from './util';

/**
 * The command line of this VS Code installation (`bin/code` next to the application), for the launchers. On Windows
 * the application can sit in a folder named after its version (`<install>/<commit>/resources/app`), with `bin` in the
 * install folder.
 */
function codeCli(): string {
	const win = process.platform === 'win32';
	const appRoot = vscode.env.appRoot;
	const dirs = [path.join(appRoot, 'bin'), path.join(appRoot, '..', '..', 'bin'), ...(win ? [path.join(appRoot, '..', '..', '..', 'bin')] : [])];
	for (const dir of dirs) {
		const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => (win ? n.endsWith('.cmd') : !n.includes('.')) && !n.includes('tunnel')) : [];
		const name = names.find((n) => n.startsWith('code')) ?? names[0];
		if (name) {
			return path.join(dir, name);
		}
	}
	return win ? 'code.cmd' : 'code';
}

/** Writes the command-line launchers `changeline-diff` and `changeline-merge` and returns their folder. */
export async function installLaunchers(): Promise<string> {
	const dir = path.join(services().context.globalStorageUri.fsPath, 'bin');
	await fs.promises.mkdir(dir, { recursive: true });
	const scripts = launcherScripts(codeCli(), `${vscode.env.uriScheme}://${services().context.extension.id}`, process.platform);
	for (const [name, content] of Object.entries(scripts)) {
		const file = path.join(dir, name);
		await fs.promises.writeFile(file, content, { mode: 0o755 });
		await fs.promises.chmod(file, 0o755);
	}
	return dir;
}

/** JetBrains' command-line launcher: installs `changeline-diff` / `changeline-merge` and shows the folder to add to PATH. */
export async function installLauncherCommand(): Promise<void> {
	const dir = await installLaunchers();
	const copy = vscode.l10n.t('Copy Path');
	const git = vscode.l10n.t('Use as Git Diff and Merge Tool...');
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('The command-line launchers changeline-diff and changeline-merge are in {0}. Add this folder to PATH to run them from a terminal.', dir), copy, git);
	if (choice === copy) {
		await vscode.env.clipboard.writeText(dir);
	} else if (choice === git) {
		await vscode.commands.executeCommand('changeline.useAsGitTool');
	}
}

/** Sets diff.tool and merge.tool to the launchers in the global Git configuration, after asking. Returns whether it did. */
export async function useAsGitTool(): Promise<boolean> {
	const dir = await installLaunchers();
	const lines = gitToolConfig(dir, process.platform);
	const ok = vscode.l10n.t('Set');
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Use Changeline for git difftool and git mergetool? This sets the following in your global Git configuration:'), { modal: true, detail: lines.map(([k, v]) => `${k} = ${v}`).join('\n') }, ok);
	if (choice !== ok) {
		return false;
	}
	for (const [key, value] of lines) {
		await services().git.exec(os.homedir(), ['config', '--global', key, value]);
	}
	void vscode.window.showInformationMessage(vscode.l10n.t('git difftool and git mergetool open Changeline now.'));
	return true;
}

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
	name?: string;
}

type ToolKind = 'externalDiff' | 'externalMerge';

/** A configured tool: an entry of `changeline.<kind>.tools` or the default command. */
interface Tool {
	name: string;
	command: string;
}

/** The name of a tool for menus and tooltips: its `name`, else the program of its command. */
function toolName(t: { name?: string; command: string }): string {
	return t.name?.trim() || path.basename(/^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(t.command)?.slice(1).find(Boolean) ?? t.command.trim());
}

/**
 * The tools that apply to a file: every entry of `changeline.<kind>.tools` whose pattern matches the file name, else
 * `changeline.<kind>.command`. Without a file name (Test Diff) all entries and the default command.
 */
export function toolsFor(kind: ToolKind, fileName?: string): Tool[] {
	const entries = config<ToolAssociation[]>(`${kind}.tools`, []).filter((t) => t && typeof t.command === 'string' && t.command.trim());
	const fallback = config(`${kind}.command`, '').trim();
	const fallbackTool = fallback ? [{ name: toolName({ command: fallback }), command: fallback }] : [];
	if (fileName === undefined) {
		return [...entries.map((t) => ({ name: toolName(t), command: t.command.trim() })), ...fallbackTool];
	}
	const matches = entries.filter((t) => typeof t.pattern === 'string' && matchesToolPattern(fileName, t.pattern));
	return matches.length ? matches.map((t) => ({ name: toolName(t), command: t.command.trim() })) : fallbackTool;
}

/**
 * JetBrains' external tools per file type: the first tool of `changeline.<kind>.tools` whose pattern matches the file
 * name, else `changeline.<kind>.command`.
 */
export function toolFor(kind: ToolKind, fileName?: string): string {
	const tools = config<ToolAssociation[]>(`${kind}.tools`, []).filter((t) => t && typeof t.command === 'string' && t.command.trim());
	const match = fileName ? tools.find((t) => typeof t.pattern === 'string' && matchesToolPattern(fileName, t.pattern)) : undefined;
	return (match?.command ?? config(`${kind}.command`, '')).trim();
}

/** The names of the tools for a file, shown in the tooltip of the button that starts the tool. */
export function toolNames(kind: ToolKind, fileName?: string): string[] {
	return toolsFor(kind, fileName).map((t) => t.name);
}

/** The command of the tool to run: the only one that applies, or the one picked by name when several apply. */
export async function chooseTool(kind: ToolKind, fileName?: string): Promise<string | undefined> {
	const tools = toolsFor(kind, fileName);
	if (tools.length <= 1) {
		return tools[0]?.command;
	}
	const picked = await vscode.window.showQuickPick(
		tools.map((t) => ({ label: t.name, description: t.command, command: t.command })),
		{ title: kind === 'externalDiff' ? vscode.l10n.t('External Diff Tool') : vscode.l10n.t('External Merge Tool'), placeHolder: fileName },
	);
	return picked?.command;
}

export function externalDiffConfigured(fileName?: string): boolean {
	return !!toolFor('externalDiff', fileName) || (!fileName && config<ToolAssociation[]>('externalDiff.tools', []).length > 0);
}

export function externalMergeConfigured(fileName?: string): boolean {
	return !!toolFor('externalMerge', fileName) || (!fileName && config<ToolAssociation[]>('externalMerge.tools', []).length > 0);
}

/**
 * JetBrains' "Show Diff in External Tool": the tool for the file with $LEFT, $RIGHT, $LEFT_TITLE and $RIGHT_TITLE, and
 * $BASE for the three-side viewer (JetBrains' %3). Returns the exit code of the tool, or undefined when none was run.
 */
export async function showExternalDiff(fileName: string, left: { content?: Buffer; path?: string; title: string }, right: { content?: Buffer; path?: string; title: string }, base?: { content?: Buffer; path?: string; title: string }, anyTool = false): Promise<number | undefined> {
	const command = await chooseTool('externalDiff', anyTool ? undefined : fileName);
	if (!command) {
		return undefined;
	}
	const leftPath = left.path ?? temp(`left-${fileName}`, left.content ?? '');
	const rightPath = right.path ?? temp(`right-${fileName}`, right.content ?? '');
	const basePath = base ? base.path ?? temp(`base-${fileName}`, base.content ?? '') : '';
	return run(toolCommand(command, { LEFT: leftPath, RIGHT: rightPath, BASE: basePath, LEFT_TITLE: left.title, RIGHT_TITLE: right.title, BASE_TITLE: base?.title ?? '' }, process.platform));
}

/**
 * JetBrains' Test Diff / Test Three-Side Diff in the external tool settings: starts the diff tool (picked by name when
 * there are several) on sample texts.
 */
export async function testExternalDiff(threeSide: boolean): Promise<number | undefined> {
	if (!toolsFor('externalDiff').length) {
		const open = vscode.l10n.t('Open Settings');
		if ((await vscode.window.showInformationMessage(vscode.l10n.t('No external diff tool is configured.'), open)) === open) {
			void vscode.commands.executeCommand('workbench.action.openSettings', 'changeline.externalDiff');
		}
		return undefined;
	}
	const sample = (word: string) => Buffer.from(`Changeline\n${word}\nsame line\n`);
	return showExternalDiff('test.txt', { content: sample(vscode.l10n.t('Left')), title: vscode.l10n.t('Left') }, { content: sample(vscode.l10n.t('Right')), title: vscode.l10n.t('Right') }, threeSide ? { content: sample(vscode.l10n.t('Base')), title: vscode.l10n.t('Base') } : undefined, true);
}

/**
 * JetBrains' external merge tool for the file with $BASE, $LEFT, $RIGHT and $OUTPUT. Returns the merged text when the
 * user confirms the result after the tool exits, or right away with `changeline.externalMerge.trustExitCode`.
 */
export async function runExternalMerge(fileName: string, base: string, left: string, right: string): Promise<string | undefined> {
	const command = await chooseTool('externalMerge', fileName);
	if (!command) {
		return undefined;
	}
	const output = temp(`merged-${fileName}`, left);
	const code = await run(toolCommand(command, { BASE: temp(`base-${fileName}`, base), LEFT: temp(`left-${fileName}`, left), RIGHT: temp(`right-${fileName}`, right), OUTPUT: output }, process.platform));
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
