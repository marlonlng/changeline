import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { GitError } from '../git/gitCli';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { config, isValidBranchName, shortHash } from '../util';
import type { DialogValues } from '../shared/types';
import { showDialog } from '../webviews/dialogPanel';
import type { WorktreeNode, WorktreesView } from '../views/worktreesView';
import { CommandContext, confirm, openWorktree, resolveRepo } from './common';

/** Patterns Create .worktreeinclude suggests: local configuration files and the editor settings of the project. */
export const WORKTREE_INCLUDE_SUGGESTIONS = ['.env', '.env.local', '.env.*.local', '.vscode/settings.json', '.vscode/launch.json', '.vscode/tasks.json', '*.code-workspace'];

/**
 * Create Worktree dialog; started for a branch of the branches popup, the branch is checked out in the new worktree.
 * Copy local project setup: the files of .worktreeinclude (created or edited from the dialog) and a setup script.
 */
export async function newWorktree(repo: Repository, ref?: string, local = false, previous?: DialogValues): Promise<void> {
	const branches = repo.refs;
	const includes = await repo.worktreeIncludes().catch(() => []);
	const includeFile = repo.absolutePath('.worktreeinclude');
	const hasIncludeFile = fs.existsSync(includeFile);
	const state = services().context.workspaceState;
	const script = String(previous?.script ?? state.get<string>('changeline.worktrees.lastScript') ?? config('worktrees.setupScript', '')).trim();
	const lastParent = state.get<string>('changeline.worktrees.lastParent');
	const parent = lastParent && fs.existsSync(lastParent) ? lastParent : path.dirname(repo.root);
	const result = await showDialog(
		{
			title: vscode.l10n.t('Create Worktree'),
			fields: [
				{ id: 'ref', type: 'combo', label: vscode.l10n.t('Branch, tag or revision:'), value: previous?.ref ?? ref, options: branches.map((b) => ({ value: b.type === 'tag' ? `refs/tags/${b.shortName}` : b.shortName, label: b.type === 'tag' ? `${b.shortName} (${vscode.l10n.t('tag')})` : b.shortName })), required: true, focus: !ref },
				{ id: 'createBranch', type: 'checkbox', label: vscode.l10n.t('Create a new branch'), value: previous?.createBranch ?? !local },
				{ id: 'branch', type: 'text', label: vscode.l10n.t('New branch name:'), visibleWhen: 'createBranch', value: previous?.branch ?? (ref && !local ? ref.replace(/^[^/]+\//, '') : undefined) },
				{ id: 'dir', type: 'text', label: vscode.l10n.t('Directory:'), value: previous?.dir ?? path.join(parent, `${repo.name}-${(ref ?? 'worktree').replace(/[^\w.-]+/g, '-')}`), required: true, focus: !!ref },
				{ id: 'setup', type: 'label', label: vscode.l10n.t('Copy local project setup') },
				{ id: 'copyIncludes', type: 'checkbox', label: includes.length ? vscode.l10n.t('Copy files listed in .worktreeinclude ({0})', includes.length) : vscode.l10n.t('Copy files listed in .worktreeinclude (none found)'), value: previous?.copyIncludes ?? includes.length > 0 },
				{ id: 'runScript', type: 'checkbox', label: vscode.l10n.t('Run setup script'), value: previous?.runScript ?? !!script },
				{ id: 'script', type: 'text', label: vscode.l10n.t('Script:'), value: script, placeholder: vscode.l10n.t('Absolute path of the script; gets the worktree path as argument'), visibleWhen: 'runScript' },
			],
			okLabel: vscode.l10n.t('Create'),
			extraButtons: [{ id: 'includes', label: hasIncludeFile ? vscode.l10n.t('Edit .worktreeinclude') : vscode.l10n.t('Create .worktreeinclude') }],
			width: 620,
		},
		(v, button) => {
			if (button === 'includes') {
				return {};
			}
			const name = String(v.branch ?? '').trim();
			return v.createBranch && name ? { branch: isValidBranchName(name) } : {};
		},
	);
	if (!result) {
		return;
	}
	const v = result.values;
	if (result.button === 'includes') {
		if (await editWorktreeInclude(includeFile)) {
			await newWorktree(repo, ref, local, v);
		}
		return;
	}
	const dir = String(v.dir).trim();
	const newBranch = v.createBranch ? String(v.branch ?? '').trim() || undefined : undefined;
	const target = String(v.ref).trim();
	const elsewhere = newBranch ? undefined : (await repo.listWorktrees().catch(() => [])).find((w) => w.branch === target);
	let force = false;
	if (elsewhere) {
		const open = vscode.l10n.t('Open Existing Worktree');
		const anyway = vscode.l10n.t('Create Anyway');
		const choice = await vscode.window.showWarningMessage(vscode.l10n.t('\'{0}\' is already checked out in the worktree {1}.', target, elsewhere.path), { modal: true }, open, anyway);
		if (choice === open) {
			await openWorktree(elsewhere.path);
			return;
		}
		if (choice !== anyway) {
			return;
		}
		force = true;
	}
	await repo.addWorktree(dir, target, newBranch, force);
	await state.update('changeline.worktrees.lastParent', path.dirname(path.resolve(dir)));
	const scriptPath = String(v.script ?? '').trim();
	if (v.runScript === true && scriptPath) {
		await state.update('changeline.worktrees.lastScript', scriptPath);
	}
	await setUpWorktree(repo, dir, v.copyIncludes !== false, v.runScript === true ? scriptPath : undefined);
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Created worktree in {0}.', dir), vscode.l10n.t('Open Worktree'), vscode.l10n.t('Add to Workspace'));
	if (choice === vscode.l10n.t('Open Worktree')) {
		await openWorktree(dir);
	} else if (choice === vscode.l10n.t('Add to Workspace')) {
		vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: vscode.Uri.file(dir) });
	}
}

/** Copy local project setup of a new worktree: the files of .worktreeinclude and the setup script. */
export async function setUpWorktree(repo: Repository, dir: string, copyIncludes: boolean, script: string | undefined): Promise<void> {
	for (const rel of copyIncludes ? await repo.worktreeIncludes().catch(() => []) : []) {
		const target = path.join(dir, rel);
		if (!fs.existsSync(target)) {
			await fs.promises.mkdir(path.dirname(target), { recursive: true });
			await fs.promises.copyFile(repo.absolutePath(rel), target).catch(() => undefined);
		}
	}
	if (script) {
		await runSetupScript(script, dir);
	}
}

/**
 * Create or Edit .worktreeinclude from the Create Worktree dialog: the file (new ones with suggested patterns) opens in the
 * editor; Continue saves it and returns to the dialog, closing the notification cancels creating the worktree.
 */
export async function editWorktreeInclude(file: string): Promise<boolean> {
	if (!fs.existsSync(file)) {
		await fs.promises.writeFile(file, WORKTREE_INCLUDE_SUGGESTIONS.join('\n') + '\n');
	}
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
	await vscode.window.showTextDocument(doc, { preview: false });
	const go = vscode.l10n.t('Continue');
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Edit the patterns of .worktreeinclude (gitignore syntax), then continue creating the worktree.'), go);
	if (choice !== go) {
		return false;
	}
	if (doc.isDirty) {
		await doc.save();
	}
	return true;
}

/**
 * Runs the setup script of a new worktree like JetBrains: in the worktree with its path as argument, output in the Git
 * console; a failure or a run longer than five minutes is reported and the worktree is kept.
 */
export async function runSetupScript(script: string, dir: string, timeoutMs = 5 * 60_000): Promise<number | undefined> {
	const out = services().console;
	const isFile = path.isAbsolute(script) && fs.existsSync(script);
	const quote = (p: string) => (process.platform === 'win32' ? `"${p}"` : `'${p.replace(/'/g, `'\\''`)}'`);
	const command = isFile ? `${quote(script)} ${quote(dir)}` : script;
	out.info(`[setup script] ${command}`);
	const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Running setup script...'), cancellable: true }, (_p, token) =>
		new Promise<number | 'timeout' | 'cancelled'>((resolve) => {
			const child = cp.spawn(command, { cwd: dir, shell: true, env: { ...process.env, CHANGELINE_WORKTREE: dir } });
			const log = (d: Buffer) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => out.info(`[setup script] ${l}`));
			child.stdout.on('data', log);
			child.stderr.on('data', log);
			const timer = setTimeout(() => {
				child.kill();
				resolve('timeout');
			}, timeoutMs);
			token.onCancellationRequested(() => {
				child.kill();
				resolve('cancelled');
			});
			child.on('error', (e) => {
				out.error(`[setup script] ${e.message}`);
				clearTimeout(timer);
				resolve(-1);
			});
			child.on('close', (c) => {
				clearTimeout(timer);
				resolve(c ?? -1);
			});
		}),
	);
	if (code === 0 || code === 'cancelled') {
		return code === 0 ? 0 : undefined;
	}
	const show = vscode.l10n.t('Show Output');
	const message = code === 'timeout' ? vscode.l10n.t('The setup script did not finish within {0} minutes. The worktree was kept.', Math.round(timeoutMs / 60_000)) : vscode.l10n.t('The setup script failed with exit code {0}. The worktree was kept.', code);
	void vscode.window.showWarningMessage(message, show).then((c) => c === show && out.show(true));
	return code === 'timeout' ? undefined : code;
}

/** Open Worktree for a branch: the worktree that has it checked out, or Choose Worktree to Open when there are several. */
export async function openWorktreeOf(repo: Repository, branch: string): Promise<void> {
	const list = (await repo.listWorktrees().catch(() => [])).filter((w) => w.branch === branch && path.normalize(repo.root) !== w.path);
	let dir: string | undefined = list[0]?.path;
	if (list.length > 1) {
		const pick = await vscode.window.showQuickPick(
			list.map((w) => ({ label: `$(folder) ${path.basename(w.path)}`, description: w.path, dir: w.path })),
			{ title: vscode.l10n.t('Choose Worktree to Open'), placeHolder: vscode.l10n.t('\'{0}\' is checked out in {1} worktrees', branch, list.length) },
		);
		dir = pick?.dir;
	}
	if (dir) {
		await openWorktree(dir);
	}
}

export async function manageWorktrees(repo: Repository): Promise<void> {
	for (;;) {
		const worktrees = await repo.listWorktrees();
		const open = { iconPath: new vscode.ThemeIcon('empty-window'), tooltip: vscode.l10n.t('Open Worktree') };
		const remove = { iconPath: new vscode.ThemeIcon('trash'), tooltip: vscode.l10n.t('Remove Worktree') };
		const lock = { iconPath: new vscode.ThemeIcon('lock'), tooltip: vscode.l10n.t('Lock') };
		const unlock = { iconPath: new vscode.ThemeIcon('unlock'), tooltip: vscode.l10n.t('Unlock') };
		const items: (vscode.QuickPickItem & { dir?: string; add?: boolean; prune?: boolean })[] = worktrees.map((w, i) => ({
			label: `${i === 0 ? '$(home)' : '$(folder)'} ${w.branch ?? (w.head ? `detached at ${shortHash(w.head)}` : 'bare')}`,
			description: w.path,
			detail: [i === 0 ? 'main worktree' : '', w.locked ? 'locked' : '', w.prunable ? 'prunable (directory missing)' : ''].filter(Boolean).join(' · ') || undefined,
			dir: w.path,
			buttons: i === 0 || isOpenWorktree(w.path) ? [open] : [open, w.locked ? unlock : lock, remove],
		}));
		items.push({ label: vscode.l10n.t('$(add) New Worktree...'), add: true });
		if (worktrees.some((w) => w.prunable)) {
			items.push({ label: vscode.l10n.t('$(trash) Prune Worktrees'), detail: vscode.l10n.t('Removes the information about worktrees whose directory is missing'), prune: true });
		}
		const qp = vscode.window.createQuickPick<(typeof items)[number]>();
		qp.title = vscode.l10n.t('Worktrees · {0}', repo.name);
		qp.items = items;
		const action = await new Promise<{ type: 'add' | 'open' | 'remove' | 'lock' | 'unlock' | 'prune'; dir?: string } | undefined>((resolve) => {
			qp.onDidAccept(() => {
				const it = qp.selectedItems[0];
				resolve(it?.add ? { type: 'add' } : it?.prune ? { type: 'prune' } : it?.dir ? { type: 'open', dir: it.dir } : undefined);
				qp.hide();
			});
			qp.onDidTriggerItemButton((e) => {
				resolve({ type: e.button === remove ? 'remove' : e.button === lock ? 'lock' : e.button === unlock ? 'unlock' : 'open', dir: e.item.dir });
				qp.hide();
			});
			qp.onDidHide(() => resolve(undefined));
			qp.show();
		});
		qp.dispose();
		if (!action) {
			return;
		}
		if (action.type === 'add') {
			await newWorktree(repo);
			return;
		}
		if (action.type === 'prune') {
			await repo.pruneWorktrees();
			continue;
		}
		if ((action.type === 'lock' || action.type === 'unlock') && action.dir) {
			await repo.lockWorktree(action.dir, action.type === 'lock');
			continue;
		}
		if (action.type === 'open' && action.dir) {
			await openWorktree(action.dir);
			return;
		}
		if (action.type === 'remove' && action.dir) {
			if (!(await confirm(vscode.l10n.t('Remove the worktree in {0}?', action.dir), vscode.l10n.t('Remove')))) {
				continue;
			}
			try {
				await repo.removeWorktree(action.dir);
			} catch (e) {
				if (e instanceof GitError && /contains modified or untracked files|is dirty/.test(e.stderr)) {
					if (await confirm(vscode.l10n.t('The worktree has local changes. Remove it anyway?'), vscode.l10n.t('Force Remove'), vscode.l10n.t('Local changes in the worktree are lost.'))) {
						await repo.removeWorktree(action.dir, true);
					}
				} else {
					throw e;
				}
			}
		}
	}
}

/** Whether the worktree is open in this window: a registered repository has it as its root. */
export function isOpenWorktree(dir: string): boolean {
	return services().repos.repositories.some((r) => path.normalize(r.root) === path.normalize(dir));
}

/** Removes worktrees after asking, with Force Remove for worktrees that have local changes. */
async function removeWorktrees(repo: Repository, dirs: string[]): Promise<void> {
	if (!dirs.length || !(await confirm(dirs.length === 1 ? vscode.l10n.t('Remove the worktree in {0}?', dirs[0]) : vscode.l10n.t('Remove {0} worktrees?', dirs.length), vscode.l10n.t('Remove')))) {
		return;
	}
	for (const dir of dirs) {
		try {
			await repo.removeWorktree(dir);
		} catch (e) {
			if (e instanceof GitError && /contains modified or untracked files|is dirty/.test(e.stderr)) {
				if (await confirm(vscode.l10n.t('The worktree in {0} has local changes. Remove it anyway?', dir), vscode.l10n.t('Force Remove'), vscode.l10n.t('Local changes in the worktree are lost.'))) {
					await repo.removeWorktree(dir, true);
				}
			} else {
				throw e;
			}
		}
	}
}

export function registerWorktreeCommands(ctx: CommandContext, view?: WorktreesView): void {
	ctx.register('changeline.worktrees', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await manageWorktrees(repo);
		}
	});
	const after = () => view?.refresh();
	ctx.register('changeline.worktree.new', async (node?: WorktreeNode) => {
		const repo = node ? node.repo : await resolveRepo();
		if (repo) {
			await newWorktree(repo);
			after();
		}
	});
	ctx.register('changeline.worktree.open', async (node?: WorktreeNode, nodes?: WorktreeNode[]) => {
		const w = view?.selected(node, nodes)[0];
		if (w) {
			await openWorktree(w.worktree.path);
		}
	});
	for (const lock of [true, false]) {
		ctx.register(lock ? 'changeline.worktree.lock' : 'changeline.worktree.unlock', async (node?: WorktreeNode, nodes?: WorktreeNode[]) => {
			const selected = view?.selected(node, nodes) ?? [];
			const list = lock ? selected.filter((w) => !w.main && !isOpenWorktree(w.worktree.path)) : selected;
			if (lock && selected.length && !list.length) {
				void vscode.window.showWarningMessage(vscode.l10n.t('The main worktree and the worktree open in this window cannot be locked.'));
			}
			for (const w of list) {
				await w.repo.lockWorktree(w.worktree.path, lock);
			}
			after();
		});
	}
	ctx.register('changeline.worktree.remove', async (node?: WorktreeNode, nodes?: WorktreeNode[]) => {
		const selected = view?.selected(node, nodes) ?? [];
		const list = selected.filter((w) => !w.main && !isOpenWorktree(w.worktree.path));
		if (selected.length && !list.length) {
			void vscode.window.showWarningMessage(vscode.l10n.t('The main worktree and the worktree open in this window cannot be deleted.'));
		}
		const byRepo = new Map<Repository, string[]>();
		for (const w of list) {
			byRepo.set(w.repo, [...(byRepo.get(w.repo) ?? []), w.worktree.path]);
		}
		for (const [repo, dirs] of byRepo) {
			await removeWorktrees(repo, dirs);
		}
		after();
	});
	ctx.register('changeline.worktree.prune', async (node?: WorktreeNode) => {
		const repo = node ? node.repo : await resolveRepo();
		if (repo) {
			await repo.pruneWorktrees();
			after();
		}
	});
	ctx.register('changeline.worktree.openReview', async (node?: WorktreeNode, nodes?: WorktreeNode[]) => {
		const w = view?.selected(node, nodes)[0];
		if (w?.pr) {
			await services().showPullRequest?.(w.repo, w.pr.number);
		}
	});
	ctx.register('changeline.worktree.refresh', () => view?.refresh(true));
	ctx.register('changeline.worktrees.showTab', async () => {
		await vscode.commands.executeCommand('setContext', 'changeline.worktreesTab', true);
		await vscode.commands.executeCommand('changeline.worktrees.focus');
	});
}
