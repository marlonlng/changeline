import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { toGitUri } from '../content';
import { commitFileTarget, openDiff, revisionTarget } from '../diff';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { filterPatch } from '../shared/patch';
import type { ShelvedList } from '../shelf';
import { config, plural, showError } from '../util';
import type { ShelfNode, ShelfView } from '../views/shelfView';
import type { StashNode, StashView } from '../views/stashView';
import { showDialog } from '../webviews/dialogPanel';
import { MergePanel } from '../webviews/mergePanel';
import { changelistTargetFields, resolveChangelistTarget } from './changelistPicker';
import { CommandContext, confirm, handleOutcome, resolveRepo, savePatch } from './common';

export async function stashDialog(repo: Repository): Promise<void> {
	if (!repo.state.changes.length && !repo.state.untracked.length && !repo.state.staged.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No local changes to stash.'));
		return;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Stash'),
		description: vscode.l10n.t('Stash local changes of {0} on {1}', repo.name, repo.state.branch ?? 'HEAD'),
		fields: [
			{ id: 'message', type: 'text', label: vscode.l10n.t('Message:'), focus: true, placeholder: vscode.l10n.t('Optional description') },
			{ id: 'keepIndex', type: 'checkbox', label: vscode.l10n.t('Keep index (--keep-index)') },
			{ id: 'untracked', type: 'checkbox', label: vscode.l10n.t('Include untracked files (--include-untracked)') },
			{ id: 'staged', type: 'checkbox', label: vscode.l10n.t('Stash only staged changes (--staged)') },
		],
		okLabel: vscode.l10n.t('Create Stash'),
		width: 520,
	});
	if (!result) {
		return;
	}
	const ok = await repo.stash({
		message: String(result.values.message ?? '').trim() || undefined,
		keepIndex: result.values.keepIndex === true,
		includeUntracked: result.values.untracked === true,
		staged: result.values.staged === true,
	});
	void vscode.window.showInformationMessage(ok ? vscode.l10n.t('Local changes stashed.') : vscode.l10n.t('No local changes to save.'));
}

/** "Unstash Changes" dialog: list of stashes with View/Pop/Apply/Drop/Clear/Branch. */
export async function unstashDialog(repo: Repository): Promise<void> {
	const stashes = await repo.getStashes();
	if (!stashes.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No stashes.'));
		return;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Unstash Changes'),
		description: vscode.l10n.t('{0} · current branch: {1}', repo.name, repo.state.branch ?? 'HEAD'),
		fields: [
			{
				id: 'stash',
				type: 'radio',
				label: vscode.l10n.t('Stashes:'),
				value: stashes[0].ref,
				options: stashes.map((s) => ({ value: s.ref, label: `${s.ref}: ${s.message}`, description: `on ${s.branch ?? '?'} · ${new Date(s.date * 1000).toLocaleString()}` })),
			},
			{ id: 'pop', type: 'checkbox', label: vscode.l10n.t('Pop stash (drop it after applying)'), value: true },
			{ id: 'index', type: 'checkbox', label: vscode.l10n.t('Reinstate index (--index)') },
			{ id: 'asBranch', type: 'checkbox', label: vscode.l10n.t('As new branch') },
			{ id: 'branch', type: 'text', label: vscode.l10n.t('Branch name:'), visibleWhen: 'asBranch' },
		],
		okLabel: vscode.l10n.t('Apply Stash'),
		extraButtons: [
			{ id: 'view', label: vscode.l10n.t('View') },
			{ id: 'drop', label: vscode.l10n.t('Drop') },
			{ id: 'clear', label: vscode.l10n.t('Clear') },
		],
		width: 640,
	});
	if (!result) {
		return;
	}
	const ref = String(result.values.stash);
	const stash = stashes.find((s) => s.ref === ref)!;
	switch (result.button) {
		case 'view':
			await viewStash(repo, stash);
			return;
		case 'drop':
			if (await confirm(vscode.l10n.t('Drop {0}?', ref), vscode.l10n.t('Drop'))) {
				await repo.stashDrop(ref);
			}
			return;
		case 'clear':
			if (await confirm(vscode.l10n.t('Remove all stashes? This cannot be undone.'), vscode.l10n.t('Clear'))) {
				await repo.stashClear();
			}
			return;
	}
	if (result.values.asBranch) {
		const name = String(result.values.branch ?? '').trim();
		if (!name) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Specify a branch name.'));
			return;
		}
		await handleOutcome(repo, await repo.stashBranch(name, ref), vscode.l10n.t('Created branch {0} from {1}', name, ref));
		return;
	}
	await handleOutcome(repo, await repo.stashApply(ref, { pop: result.values.pop === true, index: result.values.index === true }), vscode.l10n.t('Applied {0}', ref));
}

async function viewStash(repo: Repository, stash: Awaited<ReturnType<Repository['getStashes']>>[number]): Promise<void> {
	const files = await repo.getStashFiles(stash);
	const pick = await vscode.window.showQuickPick(files.map((f) => ({ label: f.path, description: f.status, file: f })), { title: `${stash.ref}: ${stash.message}`, placeHolder: vscode.l10n.t('Select a file to view the diff') });
	if (pick) {
		await openStashDiff(repo, stash, pick.file, files);
	}
}

async function openStashDiff(repo: Repository, stash: Awaited<ReturnType<Repository['getStashes']>>[number], file: import('../shared/types').FileChange, files: import('../shared/types').FileChange[]): Promise<void> {
	const withLocal = config<'local' | 'parent'>('stash.showDiffWith', 'local') === 'local';
	const targets = files.map((f) => {
		const untracked = stash.parents[2] && f.status === 'A' && !stash.parents[1];
		const commit = { hash: untracked ? stash.parents[2] : stash.hash, parents: [stash.parents[0]] };
		const t = commitFileTarget(repo, commit, f);
		if (withLocal) {
			const local = fs.existsSync(repo.absolutePath(f.path));
			return { ...t, left: local ? ({ kind: 'working', path: f.path } as const) : ({ kind: 'empty' } as const), leftTitle: vscode.l10n.t('Local'), rightTitle: stash.ref };
		}
		return { ...t, leftTitle: vscode.l10n.t('Base ({0})', stash.parents[0].slice(0, 8)), rightTitle: stash.ref };
	});
	await openDiff({ targets, index: Math.max(0, files.indexOf(file)) });
}

/** Unshelves a list (or some of its files); `remove` removes the applied files from the shelf whatever the setting says (JetBrains' Unshelve and Remove). */
export async function unshelveList(list: ShelvedList, only?: Set<string>, remove = config('shelf.removeAfterUnshelve', false)): Promise<void> {
	const s = services();
	const result = await s.shelf.unshelve(list, (root) => s.repos.getByRoot(root), only);
	for (const c of result.conflicts) {
		const applied = await MergePanel.show({
			title: vscode.l10n.t('Unshelve {0}', list.name),
			path: c.repo.absolutePath(c.file.path),
			base: c.base,
			left: c.local,
			right: c.shelved,
			leftTitle: vscode.l10n.t('Local changes'),
			rightTitle: vscode.l10n.t('Shelved: {0}', list.name),
			apply: async (text) => {
				await fs.promises.writeFile(c.repo.absolutePath(c.file.path), text, 'utf8');
				await c.repo.refresh();
			},
		});
		if (applied) {
			result.applied++;
		} else {
			result.skipped.push(c.file.path);
		}
	}
	const applied = new Set<string>();
	list.repos.forEach((r, ri) => {
		for (const f of r.files) {
			const key = `${ri}:${f.path}`;
			if ((!only || only.has(key)) && !result.skipped.includes(f.path)) {
				applied.add(key);
			}
		}
	});
	if (remove && applied.size) {
		await s.shelf.removeFiles(list, applied);
	}
	if (result.skipped.length) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Unshelved {0}; {1} skipped: {2}', plural(result.applied, '{0} file', '{0} files'), plural(result.skipped.length, '{0} file', '{0} files'), result.skipped.slice(0, 5).join(', ')));
	} else {
		void vscode.window.showInformationMessage(vscode.l10n.t('Unshelved {0} from \'{1}\'.', plural(result.applied, '{0} file', '{0} files'), list.name));
	}
}

export function registerStashShelfCommands(ctx: CommandContext, stashView: StashView, shelfView: ShelfView): void {
	ctx.register('changeline.stashChanges', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await stashDialog(repo);
		}
	});
	ctx.register('changeline.unstashChanges', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (repo) {
			await unstashDialog(repo);
		}
	});
	ctx.register('changeline.stash.refresh', () => stashView.refresh());
	const stashOf = (n?: StashNode) => {
		const node = stashView.selected(n);
		return node && node.type !== 'repo' ? node : undefined;
	};
	ctx.register('changeline.stash.apply', async (n?: StashNode) => {
		const node = stashOf(n);
		if (node) {
			await handleOutcome(node.repo, await node.repo.stashApply(node.stash.ref), vscode.l10n.t('Applied {0}', node.stash.ref));
		}
	});
	ctx.register('changeline.stash.pop', async (n?: StashNode) => {
		const node = stashOf(n);
		if (node) {
			await handleOutcome(node.repo, await node.repo.stashApply(node.stash.ref, { pop: true }), vscode.l10n.t('Popped {0}', node.stash.ref));
		}
	});
	ctx.register('changeline.stash.applyIndex', async (n?: StashNode) => {
		const node = stashOf(n);
		if (node) {
			await handleOutcome(node.repo, await node.repo.stashApply(node.stash.ref, { index: true }), vscode.l10n.t('Applied {0} with index', node.stash.ref));
		}
	});
	ctx.register('changeline.stash.drop', async (n?: StashNode) => {
		const node = stashOf(n);
		if (node && (await confirm(vscode.l10n.t('Drop {0}: {1}?', node.stash.ref, node.stash.message), vscode.l10n.t('Drop')))) {
			await node.repo.stashDrop(node.stash.ref);
			stashView.refresh();
		}
	});
	ctx.register('changeline.stash.clear', async (n?: StashNode) => {
		const repo = n ? n.repo : await resolveRepo();
		if (repo && (await confirm(vscode.l10n.t('Remove all stashes of {0}? This cannot be undone.', repo.name), vscode.l10n.t('Clear')))) {
			await repo.stashClear();
			stashView.refresh();
		}
	});
	ctx.register('changeline.stash.branch', async (n?: StashNode) => {
		const node = stashOf(n);
		if (!node) {
			return;
		}
		const name = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Create a branch from {0}', node.stash.ref), placeHolder: vscode.l10n.t('Branch name') });
		if (name) {
			await handleOutcome(node.repo, await node.repo.stashBranch(name.trim(), node.stash.ref), vscode.l10n.t('Created branch {0}', name.trim()));
		}
	});
	ctx.register('changeline.stash.showDiff', async (n?: StashNode) => {
		const node = stashView.selected(n);
		if (node?.type === 'file') {
			const files = await node.repo.getStashFiles(node.stash);
			await openStashDiff(node.repo, node.stash, files.find((f) => f.path === node.file.path) ?? node.file, files);
		}
	});

	ctx.register('changeline.shelveChanges', () => vscode.commands.executeCommand('changeline.changes.shelve'));
	ctx.register('changeline.shelf.refresh', () => shelfView.refresh());
	const listsOf = (n?: ShelfNode, ns?: ShelfNode[]) => {
		const nodes = shelfView.selected(n, ns);
		const lists = new Map<string, { list: ShelvedList; only?: Set<string> }>();
		for (const node of nodes) {
			if (node.type === 'list') {
				lists.set(node.list.id, { list: node.list });
			} else if (node.type === 'file' || node.type === 'dir') {
				const entry = lists.get(node.list.id) ?? { list: node.list, only: new Set<string>() };
				for (const f of node.type === 'dir' ? node.files : [node]) {
					entry.only?.add(`${f.repoIndex}:${f.file.path}`);
				}
				lists.set(node.list.id, entry);
			}
		}
		return [...lists.values()];
	};
	ctx.register('changeline.shelf.unshelve', async (n?: ShelfNode, ns?: ShelfNode[]) => {
		for (const { list, only } of listsOf(n, ns)) {
			const result = await showDialog({
				title: vscode.l10n.t('Unshelve Changes'),
				description: vscode.l10n.t('Unshelve \'{0}\' ({1})', list.name, plural(only ? only.size : list.repos.reduce((x, r) => x + r.files.length, 0), '{0} file', '{0} files')),
				fields: [
					...changelistTargetFields(services().changelists.active.name, { label: vscode.l10n.t('Move to changelist:'), extra: [{ value: list.name, label: list.name }] }),
					{ id: 'remove', type: 'checkbox', label: vscode.l10n.t('Remove successfully applied files from the shelf'), value: config('shelf.removeAfterUnshelve', false) },
				],
				okLabel: vscode.l10n.t('Unshelve'),
				width: 520,
			});
			if (!result) {
				return;
			}
			const cl = services().changelists;
			await vscode.workspace.getConfiguration('changeline').update('shelf.removeAfterUnshelve', result.values.remove === true, vscode.ConfigurationTarget.Global);
			const paths = list.repos.flatMap((r, ri) => r.files.filter((f) => !only || only.has(`${ri}:${f.path}`)).map((f) => path.join(r.repoRoot, ...f.path.split('/'))));
			await unshelveList(list, only);
			const existing = resolveChangelistTarget(result.values);
			if (existing) {
				cl.move(paths, existing.id);
			}
		}
	});
	ctx.register('changeline.shelf.unshelveDropped', async (nodes: ShelfNode[], listId?: string) => {
		for (const { list, only } of listsOf(nodes[0], nodes)) {
			const paths = list.repos.flatMap((r, ri) => r.files.filter((f) => !only || only.has(`${ri}:${f.path}`)).map((f) => path.join(r.repoRoot, ...f.path.split('/'))));
			await unshelveList(list, only);
			if (listId) {
				services().changelists.move(paths, listId);
			}
		}
	});
	ctx.register('changeline.shelf.unshelveSilently', async (n?: ShelfNode, ns?: ShelfNode[]) => {
		const lists = listsOf(n, ns).filter((l) => !l.list.deleted);
		if (!lists.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Select shelved changes to unshelve.'));
			return;
		}
		for (const { list, only } of lists) {
			await unshelveList(list, only);
		}
	});
	ctx.register('changeline.shelf.unshelveAndRemove', async (n?: ShelfNode, ns?: ShelfNode[]) => {
		const lists = listsOf(n, ns).filter((l) => !l.list.deleted);
		if (!lists.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Select shelved changes to unshelve.'));
			return;
		}
		for (const { list, only } of lists) {
			await unshelveList(list, only, true);
		}
	});
	ctx.register('changeline.shelf.delete', async (n?: ShelfNode, ns?: ShelfNode[]) => {
		const lists = listsOf(n, ns);
		for (const { list, only } of lists) {
			if (only) {
				await services().shelf.removeFiles(list, only);
			} else if (list.deleted) {
				if (await confirm(vscode.l10n.t('Permanently delete \'{0}\'?', list.name), vscode.l10n.t('Delete'))) {
					await services().shelf.delete(list);
				}
			} else {
				await services().shelf.delete(list);
			}
		}
	});
	ctx.register('changeline.shelf.restore', async (n?: ShelfNode, ns?: ShelfNode[]) => {
		for (const { list, only } of listsOf(n, ns)) {
			if (!list.deleted) {
				continue;
			}
			if (only) {
				await services().shelf.restoreFiles(list, only);
			} else {
				await services().shelf.restore(list);
			}
		}
	});
	ctx.register('changeline.shelf.rename', async (n?: ShelfNode) => {
		if (n?.type !== 'list') {
			return;
		}
		const name = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Rename shelved changelist'), value: n.list.name });
		if (name) {
			await services().shelf.rename(n.list, name.trim());
		}
	});
	ctx.register('changeline.shelf.emptyDeleted', async () => {
		if (await confirm(vscode.l10n.t('Permanently delete all recently deleted shelved changelists?'), vscode.l10n.t('Delete'))) {
			await services().shelf.emptyRecentlyDeleted();
		}
	});
	const toggleSetting = (key: string, fallback: boolean) => vscode.workspace.getConfiguration('changeline').update(key, !config(key, fallback), vscode.ConfigurationTarget.Global);
	ctx.register('changeline.shelf.toggleRecentlyDeleted', () => toggleSetting('shelf.showRecentlyDeleted', true));
	ctx.register('changeline.shelf.toggleGroupByDirectory', () => toggleSetting('shelf.groupByDirectory', false));
	ctx.register('changeline.shelf.copyPatch', async (n?: ShelfNode, ns?: ShelfNode[]) => {
		let patch = '';
		for (const { list, only } of listsOf(n, ns)) {
			const all = await services().shelf.readPatch(list);
			patch += only ? filterPatch(all, [...only].map((k) => k.slice(k.indexOf(':') + 1))) : all;
		}
		if (patch) {
			await vscode.env.clipboard.writeText(patch);
			vscode.window.setStatusBarMessage(vscode.l10n.t('$(copy) Patch copied to the clipboard'), 4000);
		}
	});
	ctx.register('changeline.stashSilently', async (arg?: unknown) => {
		const repo = await resolveRepo(arg);
		if (!repo) {
			return;
		}
		if (!repo.state.changes.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No local changes to stash.'));
			return;
		}
		await repo.stash({});
		stashView.refresh();
		vscode.window.setStatusBarMessage(vscode.l10n.t('$(archive) Stashed the local changes of {0}', repo.name), 4000);
	});
	const stashFile = (n?: StashNode) => {
		const node = stashView.selected(n);
		return node?.type === 'file' ? node : undefined;
	};
	ctx.register('changeline.stash.showDiffWithLocal', async (n?: StashNode) => {
		const node = stashFile(n);
		if (node) {
			await openDiff({ targets: [{ ...revisionTarget(node.repo, node.stash.hash, undefined, { ...node.file, status: 'M' }), leftTitle: node.stash.ref, rightTitle: vscode.l10n.t('Local') }], index: 0 });
		}
	});
	ctx.register('changeline.stash.editSource', async (n?: StashNode) => {
		const node = stashFile(n);
		if (node && fs.existsSync(node.repo.absolutePath(node.file.path))) {
			await vscode.window.showTextDocument(vscode.Uri.file(node.repo.absolutePath(node.file.path)));
		}
	});
	ctx.register('changeline.stash.openRepositoryVersion', async (n?: StashNode) => {
		const node = stashFile(n);
		if (node && node.file.status !== 'D') {
			await vscode.window.showTextDocument(toGitUri(node.repo, node.stash.hash, node.file.path), { preview: true });
		}
	});
	ctx.register('changeline.stash.applySelectedChanges', async (n?: StashNode) => {
		const node = stashFile(n);
		if (!node) {
			return;
		}
		const paths = node.file.origPath ? [node.file.origPath, node.file.path] : [node.file.path];
		const patch = await node.repo.createPatch({ from: `${node.stash.hash}^1`, to: node.stash.hash, paths });
		const file = path.join(os.tmpdir(), `changeline-stash-${Date.now()}.patch`);
		await fs.promises.writeFile(file, patch, 'utf8');
		try {
			await handleOutcome(node.repo, await node.repo.applyPatch(file, { threeWay: true }), vscode.l10n.t('Applied the changes of {0} from {1}', node.file.path, node.stash.ref));
		} finally {
			await fs.promises.rm(file, { force: true });
		}
	});
	ctx.register('changeline.shelf.createPatch', async (n?: ShelfNode) => {
		if (n?.type === 'list') {
			await savePatch(await services().shelf.readPatch(n.list), `${n.list.name.replace(/[^\w.-]+/g, '_')}.patch`);
		}
	});
	ctx.register('changeline.shelf.importPatch', async () => {
		const repo = await resolveRepo();
		if (!repo) {
			return;
		}
		const uris = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Patch: ['patch', 'diff'] } });
		if (!uris?.length) {
			return;
		}
		try {
			const patch = await fs.promises.readFile(uris[0].fsPath, 'utf8');
			await services().shelf.importPatch(repo, uris[0].path.split('/').pop()!.replace(/\.(patch|diff)$/, ''), patch);
		} catch (e) {
			await showError(e, vscode.l10n.t('Import failed'));
		}
	});
	const shelfDiff = async (n: ShelfNode | undefined, withLocal: boolean) => {
		const node = n ?? shelfView.selected()[0];
		if (!node || node.type !== 'file') {
			return;
		}
		const s = services();
		const entries = node.list.repos.flatMap((r, ri) => r.files.map((f) => ({ r, ri, f })));
		const targets = [];
		for (const { r, ri, f } of entries) {
			const repo = s.repos.getByRoot(r.repoRoot);
			if (!repo) {
				continue;
			}
			const content = f.status === 'D' ? undefined : await s.shelf.readShelved(node.list, ri, f);
			const local = withLocal && fs.existsSync(repo.absolutePath(f.path));
			targets.push({
				repo,
				path: f.path,
				status: f.status,
				left: withLocal
					? local
						? ({ kind: 'working', path: f.path } as const)
						: ({ kind: 'empty' } as const)
					: f.status === 'A' || !r.base
						? ({ kind: 'empty' } as const)
						: ({ kind: 'git', ref: r.base, path: f.origPath ?? f.path } as const),
				right: content ? ({ kind: 'text', text: content.toString('utf8') } as const) : ({ kind: 'empty' } as const),
				leftTitle: withLocal ? vscode.l10n.t('Local') : r.base ? vscode.l10n.t('Base ({0})', r.base.slice(0, 8)) : vscode.l10n.t('Base'),
				rightTitle: vscode.l10n.t('Shelved: {0}', node.list.name),
				mode: 'readonly' as const,
			});
		}
		const index = entries.findIndex((e) => e.ri === node.repoIndex && e.f.path === node.file.path);
		await openDiff({ targets, index: Math.max(0, index) });
	};
	ctx.register('changeline.shelf.changeLocation', async () => {
		const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: vscode.l10n.t('Change Shelves Location'), defaultUri: vscode.Uri.file(services().shelf.location) });
		if (picked?.[0]) {
			await vscode.workspace.getConfiguration('changeline').update('shelf.location', picked[0].fsPath, vscode.ConfigurationTarget.Workspace);
		}
	});
	ctx.register('changeline.shelf.showDiff', (n?: ShelfNode) => shelfDiff(n, false));
	ctx.register('changeline.shelf.showDiffWithLocal', (n?: ShelfNode) => shelfDiff(n, true));
}
