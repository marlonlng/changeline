import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { GitError } from '../git/gitCli';
import type { Repository } from '../git/repository';
import { config, isValidBranchName, shortHash } from '../util';
import { showDialog } from '../webviews/dialogPanel';
import type { WorktreeNode, WorktreesView } from '../views/worktreesView';
import { CommandContext, confirm, resolveRepo } from './common';

/** Create Worktree dialog; started for a branch of the branches popup, the branch is checked out in the new worktree. */
export async function newWorktree(repo: Repository, ref?: string, local = false): Promise<void> {
	const branches = repo.refs;
	const includes = await repo.worktreeIncludes().catch(() => []);
	const script = config('worktrees.setupScript', '').trim();
	const result = await showDialog({
		title: vscode.l10n.t('Create Worktree'),
		fields: [
			{ id: 'ref', type: 'combo', label: vscode.l10n.t('Branch, tag or revision:'), value: ref, options: branches.map((b) => ({ value: b.type === 'tag' ? `refs/tags/${b.shortName}` : b.shortName, label: b.type === 'tag' ? `${b.shortName} (${vscode.l10n.t('tag')})` : b.shortName })), required: true, focus: !ref },
			{ id: 'createBranch', type: 'checkbox', label: vscode.l10n.t('Create a new branch'), value: !local },
			{ id: 'branch', type: 'text', label: vscode.l10n.t('New branch name:'), visibleWhen: 'createBranch', value: ref && !local ? ref.replace(/^[^/]+\//, '') : undefined },
			{ id: 'dir', type: 'text', label: vscode.l10n.t('Directory:'), value: path.join(path.dirname(repo.root), `${repo.name}-${(ref ?? 'worktree').replace(/[^\w.-]+/g, '-')}`), required: true, focus: !!ref },
			{ id: 'copyIncludes', type: 'checkbox', label: includes.length ? vscode.l10n.t('Copy files listed in .worktreeinclude ({0})', includes.length) : vscode.l10n.t('Copy files listed in .worktreeinclude (none found)'), value: includes.length > 0 },
			{ id: 'runScript', type: 'checkbox', label: script ? vscode.l10n.t('Run setup script: {0}', script) : vscode.l10n.t('Run setup script (set changeline.worktrees.setupScript)'), value: !!script },
		],
		okLabel: vscode.l10n.t('Create'),
		width: 620,
	}, (v) => {
		const name = String(v.branch ?? '').trim();
		return v.createBranch && name ? { branch: isValidBranchName(name) } : {};
	});
	if (!result) {
		return;
	}
	const v = result.values;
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
			await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(elsewhere.path), true);
			return;
		}
		if (choice !== anyway) {
			return;
		}
		force = true;
	}
	await repo.addWorktree(dir, target, newBranch, force);
	for (const rel of v.copyIncludes === false ? [] : includes) {
		const target = path.join(dir, rel);
		if (!fs.existsSync(target)) {
			await fs.promises.mkdir(path.dirname(target), { recursive: true });
			await fs.promises.copyFile(repo.absolutePath(rel), target).catch(() => undefined);
		}
	}
	if (script && v.runScript !== false) {
		const terminal = vscode.window.createTerminal({ name: vscode.l10n.t('Worktree setup'), cwd: dir });
		terminal.show(true);
		terminal.sendText(script);
	}
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Created worktree in {0}.', dir), vscode.l10n.t('Open in New Window'), vscode.l10n.t('Add to Workspace'));
	if (choice === vscode.l10n.t('Open in New Window')) {
		await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), true);
	} else if (choice === vscode.l10n.t('Add to Workspace')) {
		vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: vscode.Uri.file(dir) });
	}
}

export async function manageWorktrees(repo: Repository): Promise<void> {
	for (;;) {
		const worktrees = await repo.listWorktrees();
		const open = { iconPath: new vscode.ThemeIcon('empty-window'), tooltip: vscode.l10n.t('Open in New Window') };
		const remove = { iconPath: new vscode.ThemeIcon('trash'), tooltip: vscode.l10n.t('Remove Worktree') };
		const lock = { iconPath: new vscode.ThemeIcon('lock'), tooltip: vscode.l10n.t('Lock') };
		const unlock = { iconPath: new vscode.ThemeIcon('unlock'), tooltip: vscode.l10n.t('Unlock') };
		const items: (vscode.QuickPickItem & { dir?: string; add?: boolean; prune?: boolean })[] = worktrees.map((w, i) => ({
			label: `${i === 0 ? '$(home)' : '$(folder)'} ${w.branch ?? (w.head ? `detached at ${shortHash(w.head)}` : 'bare')}`,
			description: w.path,
			detail: [i === 0 ? 'main worktree' : '', w.locked ? 'locked' : '', w.prunable ? 'prunable (directory missing)' : ''].filter(Boolean).join(' · ') || undefined,
			dir: w.path,
			buttons: i === 0 ? [open] : [open, w.locked ? unlock : lock, remove],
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
			await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(action.dir), true);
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
			await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(w.worktree.path), true);
		}
	});
	for (const lock of [true, false]) {
		ctx.register(lock ? 'changeline.worktree.lock' : 'changeline.worktree.unlock', async (node?: WorktreeNode, nodes?: WorktreeNode[]) => {
			for (const w of view?.selected(node, nodes) ?? []) {
				await w.repo.lockWorktree(w.worktree.path, lock);
			}
			after();
		});
	}
	ctx.register('changeline.worktree.remove', async (node?: WorktreeNode, nodes?: WorktreeNode[]) => {
		const list = (view?.selected(node, nodes) ?? []).filter((w) => !w.main);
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
	ctx.register('changeline.worktree.refresh', after);
}
