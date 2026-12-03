import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { config, plural, showError } from '../util';
import { ComparePanel } from '../webviews/comparePanel';
import { showDialog } from '../webviews/dialogPanel';
import { PushPanel } from '../webviews/pushPanel';
import { CommandContext, confirm, gitProgress, handleOutcome, hasLocalChanges, resolveRepo, saveLocalChanges, withProgress, withSmartStash } from './common';

export async function fetchAll(repos: readonly Repository[], silent = false): Promise<void> {
	if (!repos.length) {
		return;
	}
	const run = async (report: (m: string) => void) => {
		const errors: string[] = [];
		for (const r of repos) {
			const remotes = await r.getRemotes();
			if (!remotes.length) {
				continue;
			}
			try {
				report(repos.length > 1 ? r.name : '');
				await r.fetch(undefined, { onProgress: gitProgress(report) });
			} catch (e) {
				errors.push(`${r.name}: ${(e as Error).message}`);
			}
		}
		return errors;
	};
	const errors = silent ? await run(() => undefined) : await withProgress(vscode.l10n.t('Fetching...'), run);
	if (errors.length) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Fetch failed: {0}', errors.join('; ')), vscode.l10n.t('Show Console')).then((c) => c && vscode.commands.executeCommand('changeline.showConsole'));
	} else if (!silent) {
		vscode.window.setStatusBarMessage(vscode.l10n.t('$(check) Fetch successful'), 4000);
	}
}

interface UpdateSummary {
	repo: Repository;
	before?: string;
	after?: string;
	commits: number;
	files: number;
}

/** JetBrains "Update Project" (⌘T): fetch, then merge or rebase every tracked branch. */
export async function updateProject(repos: readonly Repository[]): Promise<void> {
	let method = config<'merge' | 'rebase' | 'ask' | 'branchDefault' | 'reset'>('update.method', 'ask');
	if (method === 'ask') {
		const result = await showDialog({
			title: vscode.l10n.t('Update Project'),
			fields: [
				{
					id: 'method',
					type: 'radio',
					label: vscode.l10n.t('Update type:'),
					value: services().context.workspaceState.get('changeline.update.lastMethod', 'merge'),
					options: [
						{ value: 'merge', label: vscode.l10n.t('Merge incoming changes into the current branch') },
						{ value: 'rebase', label: vscode.l10n.t('Rebase the current branch on top of incoming changes') },
						{ value: 'branchDefault', label: vscode.l10n.t('Use branch default'), description: 'pull.rebase / branch.<name>.rebase' },
						{ value: 'reset', label: vscode.l10n.t('Reset to the remote branch'), description: vscode.l10n.t('Drops the local commits of the branch') },
					],
				},
				{
					id: 'saveChanges',
					type: 'radio',
					label: vscode.l10n.t('Clean working tree before update:'),
					value: config('saveChanges', 'shelve'),
					options: [
						{ value: 'stash', label: vscode.l10n.t('Using stash') },
						{ value: 'shelve', label: vscode.l10n.t('Using shelf') },
					],
				},
				{ id: 'remember', type: 'checkbox', label: vscode.l10n.t('Don\'t show again'), description: vscode.l10n.t('Can be changed in settings (changeline.update.method).') },
			],
			okLabel: 'OK',
			width: 520,
		});
		if (!result) {
			return;
		}
		method = result.values.method as 'merge' | 'rebase' | 'branchDefault' | 'reset';
		if (result.values.saveChanges && result.values.saveChanges !== config('saveChanges', 'shelve')) {
			await vscode.workspace.getConfiguration('changeline').update('saveChanges', result.values.saveChanges, vscode.ConfigurationTarget.Global);
		}
		await services().context.workspaceState.update('changeline.update.lastMethod', method);
		if (result.values.remember) {
			await vscode.workspace.getConfiguration('changeline').update('update.method', method, vscode.ConfigurationTarget.Global);
		}
	}
	const summaries: UpdateSummary[] = [];
	const skipped: string[] = [];
	await withProgress(vscode.l10n.t('Updating project...'), async (report) => {
		for (const repo of repos) {
			const st = repo.state;
			if (!st.branch || st.detached) {
				skipped.push(vscode.l10n.t('{0}: not on a branch', repo.name));
				continue;
			}
			if (!st.upstream) {
				skipped.push(vscode.l10n.t("{0}: no tracked branch configured for '{1}'", repo.name, st.branch ?? ''));
				continue;
			}
			const remote = st.upstream.split('/')[0];
			report(vscode.l10n.t('Fetching {0}...', repo.name));
			try {
				await repo.fetch(remote, { onProgress: gitProgress(report) });
			} catch (e) {
				await showError(e, vscode.l10n.t('Fetch failed for {0}', repo.name));
				continue;
			}
			await repo.refresh();
			if (repo.state.behind === 0 && (method !== 'reset' || !repo.state.ahead)) {
				summaries.push({ repo, commits: 0, files: 0 });
				continue;
			}
			const before = repo.state.head;
			if (method === 'reset') {
				if (repo.state.ahead && !(await confirm(vscode.l10n.t('Reset {0} to {1}? {2} of {0} will be dropped.', st.branch, st.upstream, plural(repo.state.ahead, '{0} local commit', '{0} local commits')), vscode.l10n.t('Reset')))) {
					continue;
				}
				const saved = hasLocalChanges(repo) ? await saveLocalChanges(repo, vscode.l10n.t('Update')) : undefined;
				report(vscode.l10n.t('Resetting {0}...', repo.name));
				await repo.reset('@{u}', 'hard');
				await saved?.restore();
				const after = repo.state.head;
				const commits = before && after && before !== after ? Number((await repo.run(['rev-list', '--count', `${before}..${after}`])).stdout.trim()) || 0 : 0;
				summaries.push({ repo, before, after, commits, files: before && after && before !== after ? (await repo.diffFiles(before, after)).length : 0 });
				continue;
			}
			let useRebase = method === 'rebase';
			if (method === 'branchDefault') {
				const cfg = (await repo.getConfig(`branch.${st.branch}.rebase`)) ?? (await repo.getConfig('pull.rebase'));
				useRebase = !!cfg && cfg !== 'false';
			}
			const saved = hasLocalChanges(repo) ? await saveLocalChanges(repo, vscode.l10n.t('Update')) : undefined;
			report(useRebase ? vscode.l10n.t('Rebasing {0}...', repo.name) : vscode.l10n.t('Merging {0}...', repo.name));
			const outcome = useRebase ? await repo.rebase('@{u}') : await repo.merge('@{u}');
			await repo.refresh();
			if (!outcome.ok) {
				if (outcome.conflicts) {
					if (saved) {
						await saved.restore();
					}
					void vscode.commands.executeCommand('changeline.resolveConflicts');
				} else if (outcome.error) {
					await saved?.restore();
					await showError(outcome.error, vscode.l10n.t('Update failed for {0}', repo.name));
				}
				continue;
			}
			await saved?.restore();
			if (config('update.submodules', true) && fs.existsSync(path.join(repo.root, '.gitmodules'))) {
				const detached = (await repo.submodules().catch(() => [])).filter((s) => !s.onBranch).map((s) => s.path);
				if (detached.length) {
					report(vscode.l10n.t('Updating submodules of {0}...', repo.name));
					await repo.runOp(['submodule', 'update', '--init', '--recursive', '--', ...detached]).catch((e) => showError(e, vscode.l10n.t('Submodule update failed')));
				}
			}
			const after = repo.state.head;
			let commits = 0;
			let files = 0;
			if (before && after && before !== after) {
				commits = Number((await repo.run(['rev-list', '--count', `${before}..${after}`])).stdout.trim()) || 0;
				files = (await repo.diffFiles(before, after)).length;
			}
			summaries.push({ repo, before, after, commits, files });
		}
	});
	for (const s of skipped) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Update skipped: {0}', s));
	}
	const changed = summaries.filter((s) => s.commits > 0);
	if (!changed.length) {
		if (summaries.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('All files are up-to-date.'));
		}
		return;
	}
	const files = changed.reduce((n, s) => n + s.files, 0);
	const commits = changed.reduce((n, s) => n + s.commits, 0);
	const paths = config<string[]>('update.filterPaths', []).filter((p) => p.trim());
	const choice = config('update.showUpdateInfo', false)
		? vscode.l10n.t('View Commits')
		: await vscode.window.showInformationMessage(vscode.l10n.t('{0} updated in {1}', plural(files, '{0} file', '{0} files'), plural(commits, '{0} commit', '{0} commits')), vscode.l10n.t('View Commits'), vscode.l10n.t('Show Files'));
	for (const s of choice ? changed : []) {
		const title = changed.length > 1 ? vscode.l10n.t('Update Info: {0}', s.repo.name) : vscode.l10n.t('Updated');
		if (choice === vscode.l10n.t('View Commits')) {
			await vscode.commands.executeCommand('changeline.showLog', { repo: s.repo.root, revisions: [`${s.before}..${s.after}`], title, paths });
		} else if (choice === vscode.l10n.t('Show Files') && s.before && s.after) {
			await ComparePanel.show({ repo: s.repo, title: vscode.l10n.t('Update Info: {0}', s.repo.name), left: s.before, right: s.after, leftLabel: s.before.slice(0, 8), rightLabel: s.after.slice(0, 8), paths: paths.length ? paths : undefined });
		}
	}
}

/**
 * Git › Pull: the Pull Changes dialog. With several repositories it has JetBrains' Git root field; remote, branch and
 * the options start with the values of the last pull of the branch.
 */
export async function pullDialog(repo: Repository): Promise<void> {
	const registered = services().repos.repositories;
	const all = registered.length > 1 ? (registered.includes(repo) ? [...registered] : [repo, ...registered]) : [repo];
	const selected = all.indexOf(repo);
	type Last = { remote: string; branch: string; options: Record<string, boolean> };
	const per = await Promise.all(
		all.map(async (r) => {
			const remotes = await r.getRemotes();
			const upstream = r.state.upstream;
			const memoryKey = `changeline.pull.last.${r.root}.${r.state.branch ?? 'HEAD'}`;
			const last = services().context.workspaceState.get<Last>(memoryKey);
			const lastRemote = last && remotes.some((x) => x.name === last.remote) ? last : undefined;
			const remote = lastRemote?.remote ?? upstream?.split('/')[0] ?? remotes[0]?.name ?? '';
			const branch = lastRemote?.branch ?? (upstream ? upstream.slice(remote.length + 1) : r.state.branch ?? '');
			return { remotes, memoryKey, last, remote, branch };
		}),
	);
	const multi = all.length > 1;
	if (!multi && !per[0].remotes.length) {
		void vscode.window.showWarningMessage(vscode.l10n.t('No remotes configured. Add one via "Manage Remotes".'));
		return;
	}
	const id = (base: string, i: number) => (i === selected ? base : `${base}@${i}`);
	const last = per[selected].last;
	const option = (key: string, fallback = false) => last?.options[key] ?? fallback;
	const result = await showDialog(
		{
			title: multi ? vscode.l10n.t('Pull Changes') : vscode.l10n.t('Pull to {0}', repo.state.branch ?? 'HEAD'),
			fields: [
				...(multi ? [{ id: 'repo', type: 'select' as const, label: vscode.l10n.t('Git root:'), value: String(selected), options: all.map((r, i) => ({ value: String(i), label: `${r.name} (${r.state.branch ?? 'HEAD'})` })) }] : []),
				...all.flatMap((r, i) => [
					{ id: id('remote', i), type: 'select' as const, label: vscode.l10n.t('Remote:'), value: per[i].remote, options: per[i].remotes.map((x) => ({ value: x.name, label: `${x.name} (${x.fetchUrl ?? ''})` })), visibleWhen: multi ? `repo=${i}` : undefined },
					{
						id: id('branch', i),
						type: 'combo' as const,
						label: vscode.l10n.t('Branch:'),
						value: per[i].branch,
						options: r.refs.filter((b) => b.type === 'remote').map((b) => ({ value: b.shortName.slice((b.remote?.length ?? 0) + 1), label: b.shortName })),
						required: true,
						focus: i === selected,
						visibleWhen: multi ? `repo=${i}` : undefined,
					},
				]),
				{ id: 'rebase', type: 'checkbox', label: vscode.l10n.t('Rebase (--rebase)'), value: option('rebase', (await repo.getConfig('pull.rebase')) === 'true') },
				{ id: 'ffonly', type: 'checkbox', label: vscode.l10n.t('Fast-forward only (--ff-only)'), value: option('ffonly') },
				{ id: 'noff', type: 'checkbox', label: vscode.l10n.t('Create a merge commit (--no-ff)'), value: option('noff') },
				{ id: 'squash', type: 'checkbox', label: vscode.l10n.t('Squash commits (--squash)'), value: option('squash') },
				{ id: 'nocommit', type: 'checkbox', label: vscode.l10n.t('Do not commit (--no-commit)'), value: option('nocommit') },
				{ id: 'noverify', type: 'checkbox', label: vscode.l10n.t('Bypass hooks (--no-verify)'), value: option('noverify') },
			],
			okLabel: vscode.l10n.t('Pull'),
		},
		(v) => {
			const i = v.repo !== undefined ? Number(v.repo) : selected;
			return String(v[id('remote', i)] ?? '').trim() ? {} : { [id('remote', i)]: vscode.l10n.t('No remotes configured. Add one via "Manage Remotes".') };
		},
	);
	if (!result) {
		return;
	}
	const v = result.values;
	const chosen = v.repo !== undefined ? Number(v.repo) : selected;
	const target = all[chosen] ?? repo;
	const remote = String(v[id('remote', chosen)]);
	const branch = String(v[id('branch', chosen)]).trim();
	await services().context.workspaceState.update(per[chosen].memoryKey, { remote, branch, options: Object.fromEntries(['rebase', 'ffonly', 'noff', 'squash', 'nocommit', 'noverify'].map((k) => [k, v[k] === true])) });
	const outcome = await withProgress(vscode.l10n.t('Pulling {0}...', `${remote}/${branch}`), (report) =>
		withSmartStash(target, vscode.l10n.t('Pull'), () =>
			target.pull(remote, [branch], {
				rebase: v.rebase === true,
				ffOnly: v.ffonly === true,
				noFf: v.noff === true,
				squash: v.squash === true,
				noCommit: v.nocommit === true,
				noVerify: v.noverify === true,
				onProgress: gitProgress(report),
			}),
		),
	);
	await handleOutcome(target, outcome, vscode.l10n.t('Pulled {0}/{1}', remote, branch));
}

/** Edit Remote dialog (name and URL), from Manage Remotes, the Push dialog and the remote nodes of the log's branches pane; returns the name of the remote after editing. */
export async function editRemote(repo: Repository, remoteName: string): Promise<string | undefined> {
	const r = (await repo.getRemotes()).find((x) => x.name === remoteName);
	if (!r) {
		return undefined;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Edit Remote'),
		fields: [
			{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), value: r.name, required: true },
			{ id: 'url', type: 'text', label: vscode.l10n.t('URL:'), value: r.fetchUrl ?? '', required: true, focus: true },
		],
		okLabel: vscode.l10n.t('Save'),
	});
	if (!result) {
		return undefined;
	}
	const name = String(result.values.name).trim();
	if (name !== r.name) {
		await repo.renameRemote(r.name, name);
	}
	if (String(result.values.url).trim() !== r.fetchUrl) {
		await repo.setRemoteUrl(name, String(result.values.url).trim());
	}
	return name;
}

export async function removeRemote(repo: Repository, remoteName: string): Promise<void> {
	const choice = await vscode.window.showWarningMessage(vscode.l10n.t('Remove remote \'{0}\'?', remoteName), { modal: true }, vscode.l10n.t('Remove'));
	if (choice) {
		await repo.removeRemote(remoteName);
	}
}

export async function manageRemotes(repo: Repository): Promise<void> {
	for (;;) {
		const remotes = await repo.getRemotes();
		const edit = { iconPath: new vscode.ThemeIcon('edit'), tooltip: vscode.l10n.t('Edit') };
		const remove = { iconPath: new vscode.ThemeIcon('trash'), tooltip: vscode.l10n.t('Remove') };
		const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { remote?: string; add?: boolean }>();
		qp.title = vscode.l10n.t('Git Remotes · {0}', repo.name);
		qp.items = [
			...remotes.map((r) => ({ label: `$(cloud) ${r.name}`, description: r.fetchUrl, detail: r.pushUrl && r.pushUrl !== r.fetchUrl ? vscode.l10n.t('push: {0}', r.pushUrl) : undefined, remote: r.name, buttons: [edit, remove] })),
			{ label: vscode.l10n.t('$(add) Add Remote...'), add: true },
		];
		const action = await new Promise<{ type: 'add' | 'edit' | 'remove'; remote?: string } | undefined>((resolve) => {
			qp.onDidAccept(() => {
				const it = qp.selectedItems[0];
				resolve(it?.add ? { type: 'add' } : it?.remote ? { type: 'edit', remote: it.remote } : undefined);
				qp.hide();
			});
			qp.onDidTriggerItemButton((e) => {
				resolve({ type: e.button === remove ? 'remove' : 'edit', remote: e.item.remote });
				qp.hide();
			});
			qp.onDidHide(() => resolve(undefined));
			qp.show();
		});
		qp.dispose();
		if (!action) {
			return;
		}
		try {
			if (action.type === 'add') {
				const result = await showDialog({
					title: vscode.l10n.t('Define Remote'),
					fields: [
						{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), value: remotes.length ? '' : 'origin', required: true, pattern: '^[^\\s/]+$', patternMessage: vscode.l10n.t('Invalid remote name') },
						{ id: 'url', type: 'text', label: vscode.l10n.t('URL:'), required: true, focus: true, placeholder: 'https://example.com/user/repo.git' },
					],
					okLabel: vscode.l10n.t('Add'),
				});
				if (result) {
					await repo.addRemote(String(result.values.name).trim(), String(result.values.url).trim());
				}
			} else if (action.type === 'remove' && action.remote) {
				await removeRemote(repo, action.remote);
			} else if (action.type === 'edit' && action.remote) {
				await editRemote(repo, action.remote);
			}
		} catch (e) {
			await showError(e);
		}
	}
}

export async function cloneRepository(): Promise<void> {
	const source = await vscode.window.showQuickPick(
		[
			{ label: vscode.l10n.t('$(link) Repository URL'), id: 'url' },
			{ label: vscode.l10n.t('$(github) GitHub'), description: vscode.l10n.t('your repositories and organizations'), id: 'github' },
			{ label: vscode.l10n.t('$(repo) GitLab'), description: vscode.l10n.t('your projects on gitlab.com or a self-managed server'), id: 'gitlab' },
		],
		{ title: vscode.l10n.t('Get from Version Control') },
	);
	if (!source) {
		return;
	}
	let presetUrl = '';
	if (source.id === 'github') {
		const { pickGitHubRepository } = await import('../hosting/githubAccount');
		presetUrl = (await pickGitHubRepository()) ?? '';
		if (!presetUrl) {
			return;
		}
	} else if (source.id === 'gitlab') {
		const { pickGitLabProject } = await import('../hosting/service');
		presetUrl = (await pickGitLabProject()) ?? '';
		if (!presetUrl) {
			return;
		}
	}
	const result = await showDialog({
		title: vscode.l10n.t('Get from Version Control'),
		fields: [
			{ id: 'url', type: 'text', label: vscode.l10n.t('URL:'), required: true, focus: !presetUrl, value: presetUrl, placeholder: 'https://github.com/user/repo.git' },
			{ id: 'dir', type: 'text', label: vscode.l10n.t('Directory:'), required: true, value: path.join(os.homedir(), 'Projects'), description: vscode.l10n.t('Parent directory; the repository folder is created inside it.') },
			{ id: 'shallow', type: 'checkbox', label: vscode.l10n.t('Shallow clone with a history truncated to'), value: false },
			{ id: 'depth', type: 'text', label: vscode.l10n.t('Commits:'), value: '1', visibleWhen: 'shallow' },
			{ id: 'submodules', type: 'checkbox', label: vscode.l10n.t('Clone submodules recursively'), value: config('clone.recurseSubmodules', true) },
		],
		okLabel: vscode.l10n.t('Clone'),
		width: 640,
	});
	if (!result) {
		return;
	}
	const url = String(result.values.url).trim();
	const parent = String(result.values.dir).trim();
	const name = url.replace(/\/+$/, '').split(/[/:]/).pop()!.replace(/\.git$/, '') || 'repository';
	const target = path.join(parent, name);
	if (fs.existsSync(target) && fs.readdirSync(target).length) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Directory {0} already exists and is not empty.', target));
		return;
	}
	await fs.promises.mkdir(parent, { recursive: true });
	const git = services().git;
	try {
		const depth = Number.parseInt(String(result.values.depth ?? ''), 10);
		const extra = [...(result.values.shallow === true && depth > 0 ? ['--depth', String(depth)] : []), ...(result.values.submodules === true ? ['--recurse-submodules'] : [])];
		await withProgress(vscode.l10n.t('Cloning {0}...', name), (report, token) => git.exec(parent, ['clone', '--progress', ...extra, url, target], { log: true, onStderr: gitProgress(report), cancel: token }), true);
	} catch (e) {
		await showError(e, vscode.l10n.t('Clone failed'));
		return;
	}
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Cloned {0} into {1}.', name, target), vscode.l10n.t('Open'), vscode.l10n.t('Open in New Window'), vscode.l10n.t('Add to Workspace'));
	const uri = vscode.Uri.file(target);
	if (choice === vscode.l10n.t('Open')) {
		await vscode.commands.executeCommand('vscode.openFolder', uri, false);
	} else if (choice === vscode.l10n.t('Open in New Window')) {
		await vscode.commands.executeCommand('vscode.openFolder', uri, true);
	} else if (choice === vscode.l10n.t('Add to Workspace')) {
		vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri });
	}
}

export async function initRepository(): Promise<void> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	const pick = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: folders[0]?.uri, openLabel: vscode.l10n.t('Create Git Repository'), title: vscode.l10n.t('Select directory for git init') });
	const dir = pick?.[0]?.fsPath;
	if (!dir) {
		return;
	}
	await services().git.exec(dir, ['init'], { log: true });
	const repo = await services().repos.openRepository(dir);
	void vscode.window.showInformationMessage(vscode.l10n.t('Created Git repository in {0}', dir));
	if (repo) {
		await services().repos.scan();
	}
}

export function registerRemoteCommands(ctx: CommandContext): void {
	ctx.register('changeline.fetch', async (arg?: unknown) => {
		const repos = arg ? [await resolveRepo(arg)].filter((r): r is Repository => !!r) : services().repos.repositories;
		await fetchAll(repos);
	});
	ctx.register('changeline.pull', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await pullDialog(repo);
		}
	});
	ctx.register('changeline.updateProject', async (arg?: unknown) => {
		const repos = arg ? [await resolveRepo(arg)].filter((r): r is Repository => !!r) : services().repos.repositories;
		await updateProject(repos);
	});
	ctx.register('changeline.push', async (arg?: unknown) => {
		const s = services();
		let repos: Repository[];
		if (arg) {
			const r = await resolveRepo(arg);
			repos = r ? [r] : [];
		} else {
			repos = s.repos.repositories.filter((r) => r.state.branch && !r.state.detached);
			const current = s.repos.current();
			repos.sort((a, b) => (a === current ? -1 : b === current ? 1 : 0));
			repos = repos.filter((r) => r === current || r.state.ahead > 0 || !r.state.upstream);
		}
		if (!repos.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Nothing to push.'));
			return;
		}
		await PushPanel.show({ repos });
	});
	ctx.register('changeline.manageRemotes', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await manageRemotes(repo);
		}
	});
	ctx.register('changeline.clone', cloneRepository);
	ctx.register('changeline.logRemote.edit', async (arg: { logId: string; remote: string }) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await editRemote(repo, arg.remote);
		}
	});
	ctx.register('changeline.logRemote.remove', async (arg: { logId: string; remote: string }) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await removeRemote(repo, arg.remote);
		}
	});
	ctx.register('changeline.configureGpgKey', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (!repo) {
			return;
		}
		const program = (await repo.getConfig('gpg.program')) || 'gpg';
		const keys = await new Promise<{ id: string; uid: string }[]>((resolve) =>
			cp.execFile(program, ['--list-secret-keys', '--keyid-format=long', '--with-colons'], { timeout: 10000 }, (err, stdout) => {
				if (err) {
					resolve([]);
					return;
				}
				const out: { id: string; uid: string }[] = [];
				for (const line of stdout.split('\n')) {
					const f = line.split(':');
					if (f[0] === 'sec') {
						out.push({ id: f[4], uid: '' });
					} else if (f[0] === 'uid' && out.length && !out[out.length - 1].uid) {
						out[out.length - 1].uid = f[9];
					}
				}
				resolve(out);
			}),
		);
		const current = await repo.getConfig('user.signingkey');
		const pick = await vscode.window.showQuickPick(
			[
				...keys.map((k) => ({ label: `$(key) ${k.id}`, description: k.uid, detail: k.id === current ? vscode.l10n.t('current') : undefined, id: k.id })),
				...(keys.length ? [] : [{ label: vscode.l10n.t('$(edit) Enter a key ID...'), id: '__enter' }]),
				{ label: vscode.l10n.t('$(close) Do not sign commits'), id: '__none' },
			],
			{ title: vscode.l10n.t('Configure GPG Key · {0}', repo.name), placeHolder: keys.length ? vscode.l10n.t('Sign commits of this repository with the key') : vscode.l10n.t('No secret keys found with {0}', program) },
		);
		if (!pick) {
			return;
		}
		if (pick.id === '__none') {
			await repo.setConfig('commit.gpgsign', 'false');
			void vscode.window.showInformationMessage(vscode.l10n.t('Commits of {0} are not signed.', repo.name));
			return;
		}
		const id = pick.id === '__enter' ? (await vscode.window.showInputBox({ title: vscode.l10n.t('GPG key ID'), value: current ?? '' }))?.trim() : pick.id;
		if (!id) {
			return;
		}
		await repo.setConfig('user.signingkey', id);
		await repo.setConfig('commit.gpgsign', 'true');
		void vscode.window.showInformationMessage(vscode.l10n.t('Commits of {0} are signed with the GPG key {1}.', repo.name, id));
	});
	ctx.register('changeline.unshallow', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (!repo) {
			return;
		}
		if ((await repo.run(['rev-parse', '--is-shallow-repository'])).stdout.trim() !== 'true') {
			void vscode.window.showInformationMessage(vscode.l10n.t('{0} already has its full history.', repo.name));
			return;
		}
		await withProgress(vscode.l10n.t('Fetching the full history of {0}...', repo.name), (report) => repo.runOp(['fetch', '--unshallow', '--progress'], { onStderr: gitProgress(report) }), false);
		void vscode.window.showInformationMessage(vscode.l10n.t('{0} now has its full history.', repo.name));
	});
	ctx.register('changeline.init', initRepository);
}
