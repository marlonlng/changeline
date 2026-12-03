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

/**
 * GitHub "Sync Fork" like JetBrains: finds the repository this one is a fork of, reuses a remote that already points
 * to it (or adds "upstream", refusing an "upstream" with another URL), fetches it and rebases the current branch onto
 * the default branch the API reports for it.
 */
async function syncFork(repo: Repository): Promise<void> {
	const remotes = await repo.getRemotes();
	const { hostingTargets, providerFor } = await import('../hosting/service');
	const { sameRepositoryUrl } = await import('../hosting/detect');
	const targets = (await hostingTargets(repo).catch(() => [])).filter((t) => t.kind === 'github').sort((a, b) => Number(b.remote === 'origin') - Number(a.remote === 'origin'));
	let parent: Awaited<ReturnType<import('../hosting/github').GitHubProvider['forkParent']>>;
	for (const t of targets) {
		parent = await (providerFor(t) as import('../hosting/github').GitHubProvider).forkParent().catch(() => undefined);
		if (parent) {
			break;
		}
	}
	let upstream: string | undefined;
	let base: string | undefined;
	if (parent) {
		const p = parent;
		upstream = remotes.find((r) => [r.fetchUrl, r.pushUrl].some((u) => !!u && (sameRepositoryUrl(u, p.cloneUrl) || sameRepositoryUrl(u, p.sshUrl))))?.name;
		if (!upstream) {
			const taken = remotes.find((r) => r.name === 'upstream');
			if (taken) {
				void vscode.window.showErrorMessage(vscode.l10n.t('The remote "upstream" points to {0}, not to {1}, the repository this one is a fork of. Change its URL or remove it, then sync again.', taken.fetchUrl ?? taken.pushUrl ?? '', p.fullName));
				return;
			}
			await repo.addRemote('upstream', config('github.cloneUsingSsh', false) ? p.sshUrl : p.cloneUrl);
			upstream = 'upstream';
			void vscode.window.showInformationMessage(vscode.l10n.t('Added the remote "upstream" for {0}, the repository this one is a fork of.', p.fullName));
		}
		base = `${upstream}/${p.defaultBranch}`;
	} else {
		upstream = remotes.find((r) => r.name === 'upstream')?.name;
		if (!upstream) {
			const url = await vscode.window.showInputBox({ title: vscode.l10n.t('Sync Fork'), prompt: vscode.l10n.t('URL of the original (upstream) repository; it is added as remote "upstream"'), ignoreFocusOut: true });
			if (!url) {
				return;
			}
			await repo.addRemote('upstream', url.trim());
			upstream = 'upstream';
		}
	}
	const remote = upstream;
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Fetching {0}...', remote) }, () => repo.fetch(remote));
	const refs = await repo.getRefs();
	if (!base) {
		const head = (await repo.run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], { acceptExitCodes: [1, 128] })).stdout.trim();
		base = head || ['main', 'master'].map((b) => `${remote}/${b}`).find((b) => refs.some((r) => r.shortName === b));
	}
	if (!base || !refs.some((r) => r.type === 'remote' && r.shortName === base)) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Cannot find the default branch of {0}.', remote));
		return;
	}
	const onto = base;
	const outcome = await withSmartStash(repo, vscode.l10n.t('Rebase'), () => repo.rebase(onto));
	if (await handleOutcome(repo, outcome, vscode.l10n.t('Synced {0} with {1}', repo.state.branch ?? 'HEAD', onto))) {
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t('{0} is up to date with {1}. Push it to your fork?', repo.state.branch ?? 'HEAD', onto), vscode.l10n.t('Push...'));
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
	ctx.register('changeline.showLogInNewTab', async (arg?: { repo?: string; branches?: string[]; logId?: string }) => {
		const { ALL_REPOS, LogController } = await import('../views/logController');
		const source = arg?.repo ? undefined : LogController.get(arg?.logId);
		if (source?.allRepos) {
			const filters = source.currentFilters && Object.keys(source.currentFilters).length ? { ...source.currentFilters } : undefined;
			const title = source.scope.title ?? vscode.l10n.t('Log: {0}', filters?.branches?.length ? filters.branches.join(', ') : vscode.l10n.t('All Repositories'));
			openLogPanel({ ...source.scope, repoRoot: ALL_REPOS, title, filters }, title);
			return;
		}
		const repo = arg?.repo ? services().repos.getByRoot(arg.repo) : source?.repo ?? (await resolveRepo());
		if (!repo) {
			return;
		}
		const filters = arg?.branches ? { branches: arg.branches } : source?.currentFilters;
		const title = source?.scope.title ?? vscode.l10n.t('Log: {0}', filters?.branches?.length ? filters.branches.join(', ') : repo.name);
		const scope = source ? { ...source.scope } : { kind: 'log' as const };
		openLogPanel({ ...scope, repoRoot: repo.root, title, filters: filters && Object.keys(filters).length ? { ...filters } : undefined }, title);
	});
	ctx.register('changeline.testGit', async () => {
		const git = services().git;
		const r = await git.exec(process.cwd(), ['--version']);
		void vscode.window.showInformationMessage(`${r.stdout.trim()} — ${git.path}`);
	});
}
