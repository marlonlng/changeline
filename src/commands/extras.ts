import * as vscode from 'vscode';
import { openDiff } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { basename, config } from '../util';
import { CommandContext, handleOutcome, resolveRepo, uriOf, withSmartStash } from './common';
import { openLogPanel } from './history';

/** "Compare with Clipboard" for the current file or selection. */
async function compareWithClipboard(arg?: unknown): Promise<void> {
	const uri = uriOf(arg);
	if (!uri || uri.scheme !== 'file') {
		return;
	}
	const clip = await vscode.env.clipboard.readText();
	const repo = services().repos.getRepository(uri);
	if (!repo) {
		const left = await vscode.workspace.openTextDocument({ content: clip });
		await vscode.commands.executeCommand('vscode.diff', left.uri, uri, vscode.l10n.t('Clipboard ↔ {0}', basename(uri.fsPath)));
		return;
	}
	const rel = repo.relativePath(uri.fsPath);
	const editor = vscode.window.activeTextEditor;
	const selection = editor && editor.document.uri.toString() === uri.toString() && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : undefined;
	await openDiff({
		targets: [
			selection !== undefined
				? { repo, path: rel, status: 'M', left: { kind: 'text', text: clip }, right: { kind: 'text', text: selection }, leftTitle: vscode.l10n.t('Clipboard'), rightTitle: vscode.l10n.t('Selection from {0}', basename(rel)), mode: 'readonly' }
				: { repo, path: rel, status: 'M', left: { kind: 'text', text: clip }, right: { kind: 'working', path: rel }, leftTitle: vscode.l10n.t('Clipboard'), rightTitle: basename(rel), mode: 'compare' },
		],
		index: 0,
	});
}

/** GitHub "Sync Fork": fetch upstream and rebase the current branch onto its default branch. */
async function syncFork(repo: Repository): Promise<void> {
	const remotes = await repo.getRemotes();
	let upstream = remotes.find((r) => r.name === 'upstream')?.name;
	let parentBranch: string | undefined;
	if (!upstream) {
		const { hostingFor } = await import('../hosting/service');
		const hosting = await hostingFor(repo).catch(() => undefined);
		const parent = hosting?.target.kind === 'github' ? await (hosting.provider as import('../hosting/github').GitHubProvider).forkParent().catch(() => undefined) : undefined;
		if (parent) {
			await repo.addRemote('upstream', config('github.cloneUsingSsh', false) ? parent.sshUrl : parent.cloneUrl);
			upstream = 'upstream';
			parentBranch = parent.defaultBranch;
			void vscode.window.showInformationMessage(vscode.l10n.t('Added the remote "upstream" for {0}, the repository this one is a fork of.', parent.fullName));
		}
	}
	if (!upstream) {
		const url = await vscode.window.showInputBox({ title: vscode.l10n.t('Sync Fork'), prompt: vscode.l10n.t('URL of the original (upstream) repository; it is added as remote "upstream"'), ignoreFocusOut: true });
		if (!url) {
			return;
		}
		await repo.addRemote('upstream', url.trim());
		upstream = 'upstream';
	}
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Fetching upstream...') }, () => repo.fetch(upstream));
	const head = (await repo.run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${upstream}/HEAD`], { acceptExitCodes: [1, 128] })).stdout.trim();
	const refs = await repo.getRefs();
	const base = (parentBranch && `${upstream}/${parentBranch}`) || head || ['main', 'master'].map((b) => `${upstream}/${b}`).find((b) => refs.some((r) => r.shortName === b));
	if (!base) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Cannot find the default branch of {0}.', upstream));
		return;
	}
	const useRebase = config<string>('update.method', 'ask') !== 'merge';
	const outcome = await withSmartStash(repo, useRebase ? vscode.l10n.t('Rebase') : vscode.l10n.t('Merge'), () => (useRebase ? repo.rebase(base) : repo.merge(base)));
	if (await handleOutcome(repo, outcome, vscode.l10n.t('Synced {0} with {1}', repo.state.branch ?? 'HEAD', base))) {
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t('{0} is up to date with {1}. Push it to your fork?', repo.state.branch ?? 'HEAD', base), vscode.l10n.t('Push...'));
		if (choice) {
			await vscode.commands.executeCommand('changeline.push', repo);
		}
	}
}

export function registerExtraCommands(ctx: CommandContext): void {
	ctx.register('changeline.compareWithClipboard', compareWithClipboard);
	ctx.register('changeline.github.syncFork', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await syncFork(repo);
		}
	});
	ctx.register('changeline.showLogInNewTab', async (arg?: { repo?: string; branches?: string[] }) => {
		const repo = arg?.repo ? services().repos.getByRoot(arg.repo) : await resolveRepo();
		if (!repo) {
			return;
		}
		const { LogController } = await import('../views/logController');
		const filters = arg?.branches ? { branches: arg.branches } : arg?.repo ? undefined : LogController.get()?.currentFilters;
		const title = vscode.l10n.t('Log: {0}', filters?.branches?.length ? filters.branches.join(', ') : repo.name);
		openLogPanel({ kind: 'log', repoRoot: repo.root, title, filters: filters && Object.keys(filters).length ? { ...filters } : undefined }, title);
	});
	ctx.register('changeline.testGit', async () => {
		const git = services().git;
		const r = await git.exec(process.cwd(), ['--version']);
		void vscode.window.showInformationMessage(`${r.stdout.trim()} — ${git.path}`);
	});
}
