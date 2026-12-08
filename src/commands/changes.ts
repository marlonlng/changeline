import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CommitController } from '../commit';
import { groupByRepo } from '../commit';
import { listPart, moveToList } from '../listParts';
import { localChangeTarget, openDiff } from '../diff';
import { isBinary } from '../shared/diff';
import type { DiffPreviewData } from '../shared/types';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { basename, config, formatDate, plural, shortHash } from '../util';
import type { ChangeNode, ChangesView, FileNode } from '../views/changesView';
import { stageFiles, unstageFiles } from '../views/changesView';
import type { CommitMessageView } from '../views/commitMessageView';
import { showDialog } from '../webviews/dialogPanel';
import { newChangelistDialog, pickChangelist } from './changelistPicker';
import { CommandContext, confirm, resolveRepo, savePatch } from './common';

/** Opens the diff for a file of the Local Changes tree, navigable through all files of its group; `lockEditing` starts it with editing disabled (Commit dialog). */
export async function openChangeDiff(view: ChangesView, node: FileNode, native = false, lockEditing = false): Promise<void> {
	if (node.group === 'conflicts') {
		const conflict = node.repo.state.conflicts.find((c) => c.path === node.change.path);
		if (conflict && conflict.ours !== 'deleted' && conflict.theirs !== 'deleted') {
			const { mergeConflictsInTurn } = await import('../webviews/conflictsPanel');
			await mergeConflictsInTurn(node.repo, conflict);
		} else {
			await vscode.commands.executeCommand('changeline.resolveConflicts');
		}
		return;
	}
	if (config<string>('commit.clickAction', 'diff') === 'source' && !native) {
		await vscode.window.showTextDocument(vscode.Uri.file(node.abs), { preview: true, preserveFocus: true });
		return;
	}
	const group = view.groups.find((g) => g.files.some((f) => f.id === node.id));
	const siblings = group ? group.files : [node];
	const targets = siblings.map((f) => localChangeTarget(f.repo, f.change, f.group));
	const index = Math.max(0, siblings.findIndex((f) => f.id === node.id));
	await openDiff({ targets, index, lockEditing }, native);
}

/** Changed files at or below the given files / folders (from the explorer or an editor). */
export function changedFilesUnder(view: ChangesView, uris: vscode.Uri[]): FileNode[] {
	const targets = uris.flatMap((u) => {
		const repo = services().repos.getRepository(u);
		return repo ? [{ repo, rel: repo.relativePath(u.fsPath) }] : [];
	});
	return view.allFiles().filter((f) => targets.some((t) => t.repo === f.repo && (t.rel === '' || f.change.path === t.rel || f.change.path.startsWith(t.rel + '/'))));
}

/** JetBrains "Rollback Changes" dialog. */
export async function rollbackDialog(view: ChangesView, files: FileNode[]): Promise<void> {
	const candidates = files.filter((f) => f.group !== 'unversioned' && f.group !== 'ignored' && f.group !== 'conflicts');
	if (!candidates.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No changes to roll back.'));
		return;
	}
	const hasAdded = candidates.some((f) => f.change.status === 'A');
	const result = await showDialog({
		title: vscode.l10n.t('Rollback Changes'),
		fields: [
			{
				id: 'files',
				type: 'checklist',
				label: plural(candidates.length, '{0} file', '{0} files'),
				options: candidates.map((f) => ({ value: f.id, label: basename(f.change.path), description: `${f.change.status} · ${path.dirname(f.change.path) === '.' ? f.repo.name : path.dirname(f.change.path)}` })),
			},
			...(hasAdded ? [{ id: 'deleteAdded', type: 'checkbox' as const, label: vscode.l10n.t('Delete local copies of added files'), value: false }] : []),
		],
		okLabel: vscode.l10n.t('Rollback'),
		width: 640,
	});
	if (!result) {
		return;
	}
	const chosen = new Set(result.values.files as string[]);
	const selected = candidates.filter((f) => chosen.has(f.id));
	if (!selected.length) {
		return;
	}
	for (const [repo, files] of groupByRepo(selected)) {
		if (files.some((f) => f.group === 'staged')) {
			await repo.unstage(files.filter((f) => f.group === 'staged').map((f) => f.change.path));
		}
		if (view.stagingMode && files.every((f) => f.group === 'unstaged')) {
			await repo.discardWorktreeChanges(files.filter((f) => f.change.status !== 'A').map((f) => f.change.path));
			continue;
		}
		const list: FileNode[] = [];
		for (const f of files) {
			const part = f.group === 'changelist' ? await listPart(repo, f.change, f.listId) : undefined;
			if (part) {
				await fs.promises.writeFile(f.abs, part.without, 'utf8');
			} else {
				list.push(f);
			}
		}
		if (list.length) {
			await repo.rollback(list.map((f) => f.change), result.values.deleteAdded === true);
		} else {
			await repo.refresh();
		}
	}
	void vscode.window.showInformationMessage(vscode.l10n.t('Rolled back {0}.', plural(selected.length, '{0} file', '{0} files')));
}

export async function moveToChangelist(files: FileNode[]): Promise<void> {
	const id = await pickChangelist(vscode.l10n.t('Move {0} to Another Changelist', plural(files.length, '{0} file', '{0} files')));
	if (id) {
		await moveToList(files.filter((f) => f.group === 'changelist'), id);
	}
}

type ShelveFile = { repo: Repository; change: import('../shared/types').FileChange; listId?: string };

/** The diff of a local change for the diff pane of a dialog: HEAD against the working file, or only the part of the changelist for a split file. */
export async function localChangePreview(f: ShelveFile): Promise<DiffPreviewData> {
	const { repo, change } = f;
	const part = change.status === 'M' ? await listPart(repo, change, f.listId) : undefined;
	const [head, work] = await Promise.all([
		change.status === 'A' || change.status === '?' || !repo.state.head ? Promise.resolve(undefined) : repo.getContentOrEmpty('HEAD', change.origPath ?? change.path, { filters: true }),
		change.status === 'D' ? Promise.resolve(undefined) : part ? Promise.resolve(Buffer.from(part.only, 'utf8')) : repo.readWorkingFile(change.path),
	]);
	return {
		path: change.path,
		left: head ? head.toString('utf8') : null,
		right: work ? work.toString('utf8') : null,
		leftTitle: 'HEAD',
		rightTitle: vscode.l10n.t('Local'),
		binary: (!!head && isBinary(head)) || (!!work && isBinary(work)),
	};
}

/**
 * JetBrains' Shelve Changes dialog: the name, the changelist whose files are shown (with more than one changelist), the
 * files to shelve and Show Differences for the checked files.
 */
export async function shelveDialog(
	files: ShelveFile[],
	defaultName: string,
	lists?: { id: string; name: string; files: ShelveFile[] }[],
	reload?: () => Promise<{ files: ShelveFile[]; lists?: { id: string; name: string; files: ShelveFile[] }[] }>,
): Promise<void> {
	const tracked = files.filter((f) => f.change.status !== '!');
	if (!tracked.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No changes to shelve.'));
		return;
	}
	const groupsOf = (all?: { id: string; name: string; files: ShelveFile[] }[]) =>
		!config('commit.useStagingArea', false) && all && all.filter((l) => l.files.length).length > 1 ? all.filter((l) => l.files.length).map((l) => ({ ...l, files: l.files.filter((f) => f.change.status !== '!') })) : undefined;
	let groups = groupsOf(lists);
	const initial = groups ? (groups.find((g) => tracked.some((t) => t.listId === g.id)) ?? groups[0]).id : undefined;
	const describe = (f: ShelveFile) => `${f.change.status}${services().repos.repositories.length > 1 ? ` · ${f.repo.name}` : ''}`;
	const preselected = (list: ShelveFile[]) => list.map((f, i) => (tracked.some((t) => t.repo === f.repo && t.change.path === f.change.path) ? String(i) : '')).filter(Boolean);
	let values: Record<string, unknown> = {};
	let byDirectory = false;
	const optionsOf = (list: ShelveFile[]) =>
		list
			.map((f, i) => ({ value: String(i), label: byDirectory ? path.posix.basename(f.change.path) : f.change.path, description: describe(f), status: f.change.status, ...(byDirectory ? { group: path.posix.dirname(f.change.path).replace(/^\.$/, '') } : {}) }))
			.sort((a, b) => (byDirectory ? (a.group ?? '').localeCompare(b.group ?? '') || a.label.localeCompare(b.label) : 0));
	for (;;) {
		const result = await showDialog({
			title: vscode.l10n.t('Shelve Changes'),
			fields: [
				{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), value: String(values.name ?? defaultName), required: true, focus: true },
				...(groups
					? [
							{ id: 'changelist', type: 'select' as const, label: vscode.l10n.t('Changelist:'), value: String(values.changelist ?? initial), options: groups.map((g) => ({ value: g.id, label: g.name })) },
							...groups.map((g, gi) => ({
								id: `files${gi}`,
								type: 'checklist' as const,
								label: plural(g.files.length, '{0} file', '{0} files'),
								visibleWhen: `changelist=${g.id}`,
								value: (values[`files${gi}`] as string[] | undefined) ?? (g.id === initial ? preselected(g.files) : g.files.map((_, i) => String(i))),
								options: optionsOf(g.files),
							})),
						]
					: [{ id: 'files', type: 'checklist' as const, label: plural(tracked.length, '{0} file', '{0} files'), value: values.files as string[] | undefined, options: optionsOf(tracked) }]),
				{ id: 'preview', type: 'diffPreview' },
				{ id: 'keep', type: 'checkbox', label: vscode.l10n.t('Keep local changes (shelve silently copies only)'), value: values.keep === true },
			],
			okLabel: vscode.l10n.t('Shelve Changes'),
			extraButtons: [
				{ id: 'diff', label: vscode.l10n.t('Show Differences'), key: 'Ctrl+D' },
				{ id: 'revert', label: vscode.l10n.t('Revert') },
				{ id: 'group', label: byDirectory ? vscode.l10n.t('Show Flat') : vscode.l10n.t('Group by Directory') },
				...(reload ? [{ id: 'refresh', label: vscode.l10n.t('Refresh'), key: 'Ctrl+F5' }] : []),
			],
			width: 900,
		}, undefined, async (field, value) => {
			const gi = field === 'files' ? -1 : Number(field.slice('files'.length));
			const file = (gi >= 0 ? groups?.[gi]?.files : tracked)?.[Number(value)];
			return file && localChangePreview(file);
		});
		if (!result) {
			return;
		}
		values = result.values;
		const gi = groups ? groups.findIndex((g) => g.id === values.changelist) : -1;
		const source = gi >= 0 ? groups![gi].files : tracked;
		const chosen = new Set((gi >= 0 ? values[`files${gi}`] : values.files) as string[] | undefined);
		const selected = source.filter((_, i) => chosen.has(String(i)));
		if (result.button === 'diff') {
			if (selected.length) {
				await openDiff({ targets: selected.map((f) => localChangeTarget(f.repo, f.change, 'changelist')), index: 0, lockEditing: true });
			}
			continue;
		}
		if (result.button === 'group') {
			byDirectory = !byDirectory;
			continue;
		}
		if (result.button === 'refresh' && reload) {
			await Promise.all([...new Set([...tracked, ...(groups ?? []).flatMap((g) => g.files)].map((f) => f.repo))].map((r) => r.refresh()));
			const fresh = await reload();
			const same = (a: ShelveFile) => (b: ShelveFile) => a.repo === b.repo && a.change.path === b.change.path;
			const remap = (before: ShelveFile[], after: ShelveFile[], checked: unknown) => {
				const was = new Set((checked as string[] | undefined) ?? before.map((_, i) => String(i)));
				return after.map((f, i) => (before.some((b, j) => same(b)(f) && was.has(String(j))) || !before.some(same(f)) ? String(i) : '')).filter(Boolean);
			};
			const freshTracked = tracked.map((f) => fresh.files.find(same(f))).filter((f): f is ShelveFile => !!f && f.change.status !== '!');
			const next: Record<string, unknown> = { name: values.name, changelist: values.changelist, keep: values.keep, files: remap(tracked, freshTracked, values.files) };
			const freshGroups = groupsOf(fresh.lists);
			freshGroups?.forEach((g, gi) => {
				const old = groups?.findIndex((x) => x.id === g.id) ?? -1;
				if (old >= 0) {
					next[`files${gi}`] = remap(groups![old].files, g.files, values[`files${old}`]);
				}
			});
			tracked.splice(0, tracked.length, ...freshTracked);
			groups = freshGroups;
			values = next;
			if (!tracked.length && !groups?.length) {
				return;
			}
			continue;
		}
		if (result.button === 'revert') {
			if (selected.length && (await confirm(vscode.l10n.t('Revert {0}?', plural(selected.length, '{0} file', '{0} files')), vscode.l10n.t('Revert'), vscode.l10n.t('The local changes of the files are lost.')))) {
				for (const repo of new Set(selected.map((f) => f.repo))) {
					await repo.rollback(selected.filter((f) => f.repo === repo).map((f) => f.change), false);
				}
				const gone = new Set(selected);
				const keep = (list: ShelveFile[]) => list.filter((f) => !gone.has(f));
				tracked.splice(0, tracked.length, ...keep(tracked));
				groups?.forEach((g) => (g.files = keep(g.files)));
				values = { name: values.name, changelist: values.changelist, keep: values.keep };
				if (!tracked.length && !groups?.some((g) => g.files.length)) {
					return;
				}
			}
			continue;
		}
		if (!selected.length) {
			return;
		}
		await services().shelf.shelve(String(values.name).trim(), selected, values.keep === true);
		void vscode.window.showInformationMessage(vscode.l10n.t('Shelved {0}: {1}', plural(selected.length, '{0} file', '{0} files'), String(values.name).trim()));
		return;
	}
}

/**
 * JetBrains' Add for files git ignores: asks whether to add them anyway (git add --force); Cancel skips only the
 * ignored files. `ignored` are the paths known to be ignored, else git check-ignore finds them.
 */
export async function addWithIgnored(repo: Repository, paths: string[], ignored?: string[]): Promise<void> {
	const skip = new Set(ignored ?? (await repo.ignoredPaths(paths).catch(() => [])));
	const plain = paths.filter((p) => !skip.has(p));
	let force: string[] = [];
	if (skip.size) {
		const list = [...skip];
		const add = vscode.l10n.t('Add Anyway');
		const choice = await vscode.window.showWarningMessage(
			plural(list.length, '{0} file is ignored by Git. Add it anyway?', '{0} files are ignored by Git. Add them anyway?'),
			{ modal: true, detail: list.slice(0, 15).join('\n') + (list.length > 15 ? '\n…' : '') },
			add,
		);
		force = choice === add ? list : [];
	}
	await repo.add(plain);
	await repo.add(force, { force: true });
}

async function addToGitignore(files: FileNode[]): Promise<void> {
	for (const [repo, list] of groupByRepo(files)) {
		if (!(await ignoreInRepository(repo, list.map((f) => ({ rel: f.change.path, isDir: false }))))) {
			return;
		}
	}
}

/**
 * JetBrains' "Add to .gitignore": offers the .gitignore files of the folders above the files (the one in the
 * repository root even when it does not exist yet) and .git/info/exclude, and adds entries relative to the choice.
 */
export async function ignoreInRepository(repo: Repository, items: { rel: string; isDir: boolean }[]): Promise<boolean> {
	const dirs = items.map((i) => path.posix.dirname(i.rel));
	let common = dirs[0] ?? '.';
	while (common !== '.' && !dirs.every((d) => d === common || d.startsWith(`${common}/`))) {
		common = path.posix.dirname(common);
	}
	const candidates: string[] = [];
	for (let d = common; ; d = path.posix.dirname(d)) {
		const file = path.join(repo.root, d === '.' ? '' : d, '.gitignore');
		if (d === '.' || fs.existsSync(file)) {
			candidates.push(file);
		}
		if (d === '.') {
			break;
		}
	}
	const choice = await vscode.window.showQuickPick(
		[
			...candidates.map((target) => {
				const rel = path.relative(repo.root, target).split(path.sep).join('/');
				return { label: rel, description: rel === '.gitignore' ? vscode.l10n.t('repository root') : undefined, target, base: path.dirname(target) };
			}),
			{ label: '.git/info/exclude', description: vscode.l10n.t('local only, not shared'), target: path.join(repo.commonDir, 'info', 'exclude'), base: repo.root },
		],
		{ placeHolder: vscode.l10n.t('Ignore {0} in {1}', plural(items.length, '{0} file', '{0} files'), repo.name) },
	);
	if (!choice) {
		return false;
	}
	let content = '';
	try {
		content = await fs.promises.readFile(choice.target, 'utf8');
	} catch {
	}
	const lines = items.map((i) => '/' + path.relative(choice.base, repo.absolutePath(i.rel)).split(path.sep).join('/') + (i.isDir ? '/' : ''));
	const prefix = content && !content.endsWith('\n') ? '\n' : '';
	await fs.promises.mkdir(path.dirname(choice.target), { recursive: true });
	await fs.promises.writeFile(choice.target, content + prefix + lines.join('\n') + '\n', 'utf8');
	await repo.refresh();
	void vscode.window.showInformationMessage(vscode.l10n.t('Added {0} to {1}', lines.join(', '), choice.label));
	return true;
}

export function registerChangesCommands(ctx: CommandContext, view: ChangesView, commit: CommitController, messageView: CommitMessageView): void {
	const sel = (node?: ChangeNode, nodes?: ChangeNode[]) => view.selectedFiles(node, nodes);

	ctx.register('changeline.changes.open', (node: FileNode) => openChangeDiff(view, node));
	ctx.register('changeline.changes.showDiff', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const files = sel(node, nodes);
		const first = files[0] ?? view.allFiles()[0];
		if (first) {
			await openChangeDiff(view, first, false);
		}
	});
	ctx.register('changeline.changes.showNativeDiff', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const first = sel(node, nodes)[0];
		if (first) {
			await openChangeDiff(view, first, true);
		}
	});
	ctx.register('changeline.changes.openFile', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		for (const f of sel(node, nodes)) {
			if (f.change.status !== 'D') {
				await vscode.window.showTextDocument(vscode.Uri.file(f.abs), { preview: false });
			}
		}
	});
	ctx.register('changeline.changes.refresh', async () => {
		await Promise.all(services().repos.repositories.map((r) => r.refresh()));
	});
	ctx.register('changeline.changes.rollback', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		let files = sel(node, nodes);
		if (!files.length) {
			files = view.stagingMode ? view.allFiles() : view.includedFiles();
		}
		await rollbackDialog(view, files);
	});
	ctx.register('changeline.changes.moveToChangelist', async (node?: ChangeNode, nodes?: ChangeNode[]) => moveToChangelist(sel(node, nodes)));
	ctx.register('changeline.changes.newChangelist', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const picked = nodes?.length ? nodes : node ? [node] : view.treeView.selection;
		const selected = config('changelists.moveChangesOnCreate', false) && !picked.some((n) => n.type === 'group') ? sel(node, nodes) : [];
		const files = selected.filter((f) => f.group === 'changelist');
		const unversioned = files.length ? selected.filter((f) => f.group === 'unversioned') : [];
		const id = await newChangelistDialog();
		if (id && files.length) {
			for (const [repo, list] of groupByRepo(unversioned)) {
				await repo.add(list.map((f) => f.change.path));
			}
			await moveToList(files, id);
			if (unversioned.length) {
				services().changelists.move(unversioned.map((f) => f.abs), id);
			}
		}
		return id;
	});
	ctx.register('changeline.changes.setActive', (node?: ChangeNode) => {
		const target = node ?? view.treeView.selection[0];
		if (target?.listId) {
			services().changelists.setActive(target.listId);
		}
	});
	ctx.register('changeline.amendSpecificCommit', async () => {
		const repo = view.includedFiles()[0]?.repo ?? (await resolveRepo());
		if (!repo?.state.head) {
			return;
		}
		const upstream = repo.state.upstream;
		const commits = await repo.log({ revisions: upstream ? [`${upstream}..HEAD`] : ['HEAD'], limit: 50, skip: 0, noMerges: true });
		if (!commits.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('There are no local commits to amend.'));
			return;
		}
		const current = commit.amendTarget?.hash ?? (commit.amend ? commits[0].hash : undefined);
		const mark = (hash: string, label: string) => (hash === current ? `$(check) ${label}` : label);
		const pick = await vscode.window.showQuickPick(
			commits.map((c, i) => ({ label: mark(c.hash, i === 0 ? vscode.l10n.t('last commit') : c.subject), description: i === 0 ? c.subject : shortHash(c.hash), detail: `${c.author} · ${formatDate(c.authorDate)}`, hash: c.hash })),
			{ title: vscode.l10n.t('Amend Specific Commit'), placeHolder: vscode.l10n.t('The included changes are added to the chosen commit') },
		);
		if (pick) {
			await commit.setAmendTarget(repo, pick.hash);
		}
	});
	ctx.register('changeline.commitAndPush', async () => {
		if (!commit.message.trim()) {
			await vscode.commands.executeCommand('changeline.commit');
			return;
		}
		await commit.commit({ message: commit.message, amend: commit.amend, push: true, options: commit.options });
	});
	ctx.register('changeline.changes.editChangelist', async (node: ChangeNode) => {
		const cl = services().changelists;
		const list = node?.listId ? cl.get(node.listId) : cl.active;
		if (!list) {
			return;
		}
		const result = await showDialog({
			title: vscode.l10n.t('Edit Changelist'),
			fields: [
				{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), value: list.name, required: true, focus: true },
				{ id: 'comment', type: 'textarea', label: vscode.l10n.t('Comment:'), value: list.comment ?? '', rows: 4, description: vscode.l10n.t('Used as the default commit message for this changelist.') },
				{ id: 'active', type: 'checkbox', label: vscode.l10n.t('Set active'), value: list.id === cl.active.id },
				{ id: 'trackContext', type: 'checkbox', label: vscode.l10n.t('Track context'), value: list.trackContext === true, description: vscode.l10n.t('Remember the open editors and breakpoints of the changelist and restore them when it becomes active.') },
			],
			width: 520,
		});
		if (result) {
			cl.edit(list.id, String(result.values.name).trim(), String(result.values.comment ?? '').trim() || undefined, result.values.trackContext === true);
			if (result.values.active) {
				cl.setActive(list.id);
			}
		}
	});
	ctx.register('changeline.changes.deleteChangelist', async (node: ChangeNode) => {
		const cl = services().changelists;
		const list = node?.listId ? cl.get(node.listId) : undefined;
		if (!list) {
			return;
		}
		const files = view.groups.find((g) => g.listId === list.id)?.files.length ?? 0;
		if (files && !(await confirm(vscode.l10n.t('Delete changelist \'{0}\'? Its {1} will be moved to the active changelist.', list.name, plural(files, '{0} file', '{0} files')), vscode.l10n.t('Delete')))) {
			return;
		}
		cl.remove(list.id);
	});
	ctx.register('changeline.changes.shelve', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		let files = sel(node, nodes);
		if (!files.length) {
			files = view.includedFiles();
		}
		const name = node?.type === 'group' && node.list ? node.list.name : commit.message.split('\n')[0] || services().changelists.active.name;
		const listsNow = () => view.groups.filter((g) => g.listId && g.list).map((g) => ({ id: g.listId!, name: g.list!.name, files: g.files.map((f) => ({ repo: f.repo, change: f.change, listId: g.listId })) }));
		const reload = async () => {
			view.rebuild();
			return { files: view.allFiles().map((f) => ({ repo: f.repo, change: f.change, listId: f.group === 'changelist' ? f.listId : undefined })), lists: listsNow() };
		};
		await shelveDialog(files.map((f) => ({ repo: f.repo, change: f.change, listId: f.group === 'changelist' ? f.listId : undefined })), name, listsNow(), reload);
	});
	/**
	 * JetBrains' Shelve Silently and Save to Shelf: the selected (or included) changes go to the shelf without a dialog,
	 * one shelved changelist per changelist of the files, named like it.
	 */
	const shelveByChangelist = async (node: ChangeNode | undefined, nodes: ChangeNode[] | undefined, keepLocal: boolean): Promise<void> => {
		let files = sel(node, nodes).filter((f) => f.group !== 'ignored' && f.group !== 'conflicts');
		if (!files.length) {
			files = view.includedFiles();
		}
		if (!files.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No changes to shelve.'));
			return;
		}
		const cl = services().changelists;
		const byList = new Map<string, FileNode[]>();
		for (const f of files) {
			const key = f.group === 'changelist' && f.listId ? f.listId : '';
			byList.set(key, [...(byList.get(key) ?? []), f]);
		}
		const names: string[] = [];
		for (const [listId, list] of byList) {
			const name = (listId && cl.get(listId)?.name) || commit.message.split('\n')[0] || cl.active.name;
			await services().shelf.shelve(name, list.map((f) => ({ repo: f.repo, change: f.change, listId: f.group === 'changelist' ? f.listId : undefined })), keepLocal);
			names.push(name);
		}
		const what = plural(files.length, '{0} file', '{0} files');
		vscode.window.setStatusBarMessage(keepLocal ? vscode.l10n.t('$(inbox) Saved {0} to the shelf: {1}', what, names.join(', ')) : vscode.l10n.t('$(inbox) Shelved {0}: {1}', what, names.join(', ')), 4000);
	};
	ctx.register('changeline.changes.shelveSilently', (node?: ChangeNode, nodes?: ChangeNode[]) => shelveByChangelist(node, nodes, false));
	ctx.register('changeline.changes.saveToShelf', (node?: ChangeNode, nodes?: ChangeNode[]) => shelveByChangelist(node, nodes, true));
	ctx.register('changeline.changes.compareThreeVersions', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const f = sel(node, nodes)[0];
		if (!f) {
			return;
		}
		const read = async (ref: string) => (await f.repo.getContentOrEmpty(ref, f.change.path, { filters: true }))?.toString('utf8') ?? '';
		const [head, staged, local] = await Promise.all([read('HEAD'), read(':0'), f.repo.readWorkingFile(f.change.path).then((b) => b?.toString('utf8') ?? '')]);
		const { MergePanel } = await import('../webviews/mergePanel');
		const title = vscode.l10n.t('{0}: HEAD, Staged and Local', basename(f.change.path));
		await MergePanel.show({
			title,
			tabTitle: title,
			path: f.abs,
			base: staged,
			left: head,
			right: local,
			leftTitle: 'HEAD',
			rightTitle: vscode.l10n.t('Local'),
			resultTitle: vscode.l10n.t('Staged'),
			applyLabel: vscode.l10n.t('Stage'),
			apply: async (result) => {
				await f.repo.writeIndexContent(f.change.path, result);
				await f.repo.refresh();
			},
		});
	});
	ctx.register('changeline.changes.shelveFiles', async (ids: string[]) => {
		const wanted = new Set(ids);
		const files = view.allFiles().filter((f) => wanted.has(f.id) && f.group !== 'unversioned' && f.group !== 'ignored');
		if (files.length) {
			const name = commit.message.split('\n')[0] || services().changelists.listOf(files[0].abs).name;
			const list = await services().shelf.shelve(name, files.map((f) => ({ repo: f.repo, change: f.change, listId: f.group === 'changelist' ? f.listId : undefined })));
			vscode.window.setStatusBarMessage(vscode.l10n.t('$(inbox) Shelved {0}: {1}', plural(files.length, '{0} file', '{0} files'), name), 4000);
			void vscode.window.showInputBox({ prompt: vscode.l10n.t('Rename shelved changelist'), value: name }).then((renamed) => (renamed?.trim() && renamed.trim() !== name ? services().shelf.rename(list, renamed.trim()) : undefined));
		}
	});
	ctx.register('changeline.changes.addToVcs', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		for (const [repo, list] of groupByRepo(sel(node, nodes).filter((f) => f.group === 'unversioned' || f.group === 'ignored'))) {
			await addWithIgnored(
				repo,
				list.map((f) => f.change.path),
				list.filter((f) => f.group === 'ignored').map((f) => f.change.path),
			);
		}
	});
	ctx.register('changeline.changes.ignore', async (node?: ChangeNode, nodes?: ChangeNode[]) => addToGitignore(sel(node, nodes)));
	ctx.register('changeline.changes.removeFromVcs', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const files = sel(node, nodes).filter((f) => f.group !== 'unversioned' && f.group !== 'ignored' && f.change.status !== 'A' && f.change.status !== '?');
		if (!files.length || !(await confirm(vscode.l10n.t('Remove {0} from Git? The files stay on disk as unversioned files.', plural(files.length, '{0} file', '{0} files')), vscode.l10n.t('Remove'), files.map((f) => f.change.path).slice(0, 10).join('\n')))) {
			return;
		}
		for (const [repo, list] of groupByRepo(files)) {
			await repo.removeFromIndex(list.map((f) => f.change.path));
			await repo.refresh();
		}
	});
	ctx.register('changeline.commit.runChecks', () => commit.runCommitChecks());
	ctx.register('changeline.changes.delete', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const files = sel(node, nodes).filter((f) => f.change.status !== 'D');
		if (!files.length || !(await confirm(vscode.l10n.t('Delete {0} from disk?', plural(files.length, '{0} file', '{0} files')), vscode.l10n.t('Delete'), files.map((f) => f.change.path).slice(0, 10).join('\n')))) {
			return;
		}
		for (const f of files) {
			await vscode.workspace.fs.delete(vscode.Uri.file(f.abs), { useTrash: true });
		}
	});
	ctx.register('changeline.changes.stage', async (node?: ChangeNode, nodes?: ChangeNode[]) => stageFiles(sel(node, nodes).filter((f) => f.group !== 'staged')));
	ctx.register('changeline.changes.unstage', async (node?: ChangeNode, nodes?: ChangeNode[]) => unstageFiles(sel(node, nodes).filter((f) => f.group === 'staged')));
	ctx.register('changeline.changes.stageAll', async () => stageFiles(view.allFiles().filter((f) => f.group === 'unstaged' || f.group === 'unversioned')));
	ctx.register('changeline.changes.unstageAll', async () => unstageFiles(view.allFiles().filter((f) => f.group === 'staged')));
	ctx.register('changeline.changes.includeAll', () => services().changelists.setIncluded(view.allFiles().filter((f) => f.group === 'changelist').map((f) => f.abs), true));
	ctx.register('changeline.changes.excludeAll', () => services().changelists.setIncluded(view.allFiles().map((f) => f.abs), false));
	ctx.register('changeline.changes.commitSelected', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const files = sel(node, nodes);
		if (!files.length) {
			return;
		}
		if (view.stagingMode) {
			await stageFiles(files.filter((f) => f.group !== 'staged'));
		} else {
			services().changelists.includeOnly(files.map((f) => f.abs));
		}
		messageView.focus();
	});
	ctx.register('changeline.changes.showHistory', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const f = sel(node, nodes)[0];
		if (f) {
			await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(f.abs));
		}
	});
	const localPatch = async (files: FileNode[]): Promise<string> => {
		let patch = '';
		for (const [repo, list] of groupByRepo(files)) {
			const partial: { path: string; content: string }[] = [];
			const whole: FileNode[] = [];
			for (const f of list) {
				const part = f.group === 'changelist' ? await listPart(repo, f.change, f.listId) : undefined;
				if (part) {
					partial.push({ path: f.change.path, content: part.only });
				} else {
					whole.push(f);
				}
			}
			const tracked = whole.filter((f) => f.change.status !== '?').flatMap((f) => (f.change.origPath ? [f.change.path, f.change.origPath] : [f.change.path]));
			if (tracked.length) {
				patch += await repo.createPatch({ from: repo.state.head ? 'HEAD' : undefined, cached: !repo.state.head, paths: tracked });
			}
			patch += await repo.patchWithContents(partial);
			for (const f of list.filter((x) => x.change.status === '?')) {
				patch += await repo.createUntrackedPatch(f.change.path);
			}
		}
		return patch;
	};
	ctx.register('changeline.changes.createPatch', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const selected = sel(node, nodes).filter((f) => f.group !== 'ignored' && f.group !== 'conflicts');
		const candidates = selected.length ? selected : view.allFiles().filter((f) => f.group !== 'ignored' && f.group !== 'conflicts');
		const checked = new Set((selected.length ? selected : view.stagingMode ? candidates : view.includedFiles()).map((f) => f.id));
		if (!candidates.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No changes to create a patch from.'));
			return;
		}
		const comment = commit.message.trim() || (node?.type === 'group' && node.list ? node.list.name : '') || services().changelists.active.name;
		const result = await showDialog(
			{
				title: vscode.l10n.t('Create Patch from Local Changes'),
				fields: [
					{
						id: 'files',
						type: 'checklist',
						label: plural(candidates.length, '{0} file', '{0} files'),
						value: candidates.filter((f) => checked.has(f.id)).map((f) => f.id),
						options: candidates.map((f) => ({ value: f.id, label: f.change.path, description: f.group === 'changelist' && f.listId ? services().changelists.get(f.listId)?.name : undefined, status: f.change.status })),
						required: true,
					},
					{ id: 'preview', type: 'diffPreview' },
					{ id: 'message', type: 'textarea', label: vscode.l10n.t('Commit Message:'), value: comment, rows: 3, description: vscode.l10n.t('The first line names the patch file.') },
				],
				okLabel: vscode.l10n.t('Create Patch...'),
				width: 900,
			},
			undefined,
			async (_field, value) => {
				const f = candidates.find((x) => x.id === value);
				return f && localChangePreview({ repo: f.repo, change: f.change, listId: f.group === 'changelist' ? f.listId : undefined });
			},
		);
		if (!result) {
			return;
		}
		const chosen = new Set(result.values.files as string[]);
		const files = candidates.filter((f) => chosen.has(f.id));
		const subject = String(result.values.message ?? '').split('\n')[0].trim();
		const fileName = `${subject.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').slice(0, 60) || 'changes'}.patch`;
		await savePatch(await localPatch(files), fileName, groupByRepo(files).size === 1 ? [...groupByRepo(files).keys()][0].root : undefined);
	});
	const conflictsOf = (node?: ChangeNode, nodes?: ChangeNode[]) =>
		[...groupByRepo(sel(node, nodes).filter((f) => f.group === 'conflicts'))].map(([repo, files]) => ({ repo, conflicts: repo.state.conflicts.filter((c) => files.some((f) => f.change.path === c.path)) }));
	ctx.register('changeline.changes.merge', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		const [first] = conflictsOf(node, nodes);
		const c = first?.conflicts[0];
		if (!c) {
			return;
		}
		if (c.ours === 'deleted' || c.theirs === 'deleted') {
			void vscode.window.showInformationMessage(vscode.l10n.t('{0} was deleted on one side. Use "Accept Yours" or "Accept Theirs".', c.path));
			return;
		}
		const { openGitConflictMerge } = await import('../webviews/mergePanel');
		await openGitConflictMerge(first.repo, c);
	});
	for (const side of ['ours', 'theirs'] as const) {
		ctx.register(side === 'ours' ? 'changeline.changes.acceptYours' : 'changeline.changes.acceptTheirs', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
			const { acceptSide } = await import('../webviews/conflictsPanel');
			for (const { repo, conflicts } of conflictsOf(node, nodes)) {
				await acceptSide(repo, conflicts, side);
				await repo.refresh();
			}
		});
	}
	ctx.register('changeline.changes.copyPatch', async (node?: ChangeNode, nodes?: ChangeNode[]) => {
		let files = sel(node, nodes);
		if (!files.length) {
			files = view.includedFiles();
		}
		if (files.length) {
			await vscode.env.clipboard.writeText(await localPatch(files));
			vscode.window.setStatusBarMessage(vscode.l10n.t('$(copy) Patch copied to the clipboard'), 4000);
		}
	});
	const setGroupBy = (value: string) => vscode.workspace.getConfiguration('changeline').update('changes.groupBy', value, vscode.ConfigurationTarget.Global);
	ctx.register('changeline.changes.groupByDirectory', () => setGroupBy('directory'));
	ctx.register('changeline.changes.groupByNone', () => setGroupBy('none'));
	ctx.register('changeline.changes.expandAll', () => view.expandAll());
	ctx.register('changeline.changes.selectOpenedFile', () => view.selectOpenedFile());
	ctx.register('changeline.changes.toggleStagingArea', async () => {
		const current = config('commit.useStagingArea', false);
		await vscode.workspace.getConfiguration('changeline').update('commit.useStagingArea', !current, vscode.ConfigurationTarget.Global);
		void vscode.window.showInformationMessage(!current ? vscode.l10n.t('Staging area enabled: commit what is staged in the index.') : vscode.l10n.t('Changelists enabled: commit the checked files.'));
	});
	ctx.register('changeline.changes.toggleIgnored', async () => {
		const current = config('changes.showIgnored', false);
		for (const r of services().repos.repositories) {
			r.showIgnored = !current;
			void r.refresh();
		}
		await vscode.workspace.getConfiguration('changeline').update('changes.showIgnored', !current, vscode.ConfigurationTarget.Global);
	});
	ctx.register('changeline.commit', async (arg?: { message?: string; author?: string; selectActive?: boolean } | vscode.Uri) => {
		if (arg && !(arg instanceof vscode.Uri) && arg.selectActive && !view.stagingMode) {
			const active = services().changelists.active.id;
			services().changelists.includeOnly(view.allFiles().filter((f) => f.group === 'changelist' && f.listId === active).map((f) => f.abs));
		}
		if (arg && !(arg instanceof vscode.Uri) && typeof arg.message === 'string' && arg.message) {
			commit.setMessage(arg.message);
		}
		if (arg && !(arg instanceof vscode.Uri) && typeof arg.author === 'string') {
			await commit.setOptions({ author: arg.author });
		}
		if (!config('commit.nonModal', true)) {
			const { showCommitDialog } = await import('../views/commitMessageView');
			showCommitDialog(services().context.extensionUri, messageView, commit);
			return;
		}
		view.setCommitControls(true);
		await vscode.commands.executeCommand('changeline.changes.focus');
		messageView.focus();
	});
	ctx.register('changeline.commitFile', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
		const files = changedFilesUnder(view, uris && uris.length ? uris : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : []);
		if (!files.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No changes in the selected files.'));
			return;
		}
		if (view.stagingMode) {
			await stageFiles(files.filter((f) => f.group !== 'staged'));
		} else {
			services().changelists.includeOnly(files.map((f) => f.abs));
		}
		await vscode.commands.executeCommand('changeline.changes.focus');
		messageView.focus();
	});
	ctx.register('changeline.commitMessageHistory', () => commit.showMessageHistory());
}
