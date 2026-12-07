import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Repository } from '../git/repository';
import { mappedDirs, mappingBase, updateMappedDirs } from '../git/repositoryManager';
import { mappingEntry, pathKey } from '../paths';
import { services } from '../services';
import { config } from '../util';
import type { CommandContext } from './common';

type RootKind = 'registered' | 'mapped' | 'invalid' | 'unregistered' | 'ignored';

interface RootItem extends vscode.QuickPickItem {
	dir?: string;
	root?: RootKind;
	add?: boolean;
	toggleAutoDetect?: boolean;
}

const same = (a: string, b: string) => {
	const real = (p: string) => {
		try {
			return pathKey(fs.realpathSync.native(p));
		} catch {
			return pathKey(p);
		}
	};
	return real(a) === real(b);
};

/** Whether a mapped directory is the root of a Git repository (JetBrains marks the others red). */
async function isValidRoot(dir: string): Promise<boolean> {
	if (!fs.existsSync(dir)) {
		return false;
	}
	const repo = await Repository.open(services().git, dir);
	repo?.dispose();
	return !!repo && same(repo.root, dir);
}

/** The rows of the Directory Mappings list: registered roots, invalid mappings, unregistered and ignored roots. */
async function rootItems(): Promise<RootItem[]> {
	const s = services();
	const base = mappingBase();
	const label = (dir: string) => mappingEntry(dir, base);
	const mapped = mappedDirs('roots');
	const items: RootItem[] = [{ label: vscode.l10n.t('$(add) Add VCS Directory Mapping...'), add: true }, { label: vscode.l10n.t('Directory Mappings'), kind: vscode.QuickPickItemKind.Separator }];
	for (const repo of s.repos.repositories) {
		const isMapped = mapped.some((d) => same(d, repo.root));
		items.push({ label: `$(repo) ${label(repo.root)}`, description: isMapped ? vscode.l10n.t('Git · mapped') : vscode.l10n.t('Git · detected'), detail: repo.root, dir: repo.root, root: isMapped ? 'mapped' : 'registered' });
	}
	for (const dir of mapped) {
		if (!s.repos.repositories.some((r) => same(r.root, dir)) || !(await isValidRoot(dir))) {
			items.push({ label: `$(error) ${label(dir)}`, description: vscode.l10n.t('invalid: not the root of a Git repository'), detail: dir, dir, root: 'invalid' });
		}
	}
	const unregistered = s.repos.unregisteredRoots;
	if (unregistered.length) {
		items.push({ label: vscode.l10n.t('Unregistered roots'), kind: vscode.QuickPickItemKind.Separator });
		items.push(...unregistered.map((dir) => ({ label: `$(circle-outline) ${label(dir)}`, description: vscode.l10n.t('unregistered'), detail: dir, dir, root: 'unregistered' as const })));
	}
	const ignored = mappedDirs('ignored');
	if (ignored.length) {
		items.push({ label: vscode.l10n.t('No version control'), kind: vscode.QuickPickItemKind.Separator });
		items.push(...ignored.map((dir) => ({ label: `$(circle-slash) ${label(dir)}`, description: vscode.l10n.t('None'), detail: dir, dir, root: 'ignored' as const })));
	}
	const auto = config('repositories.autoDetect', true);
	items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: `${auto ? '$(check)' : '$(blank)'} ${vscode.l10n.t('Enable automatic mapping detection')}`, toggleAutoDetect: true });
	return items;
}

async function pickFolder(title: string, defaultUri?: vscode.Uri): Promise<string | undefined> {
	const pick = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, defaultUri, openLabel: vscode.l10n.t('Select'), title });
	return pick?.[0]?.fsPath;
}

/**
 * JetBrains' Settings › Version Control › Directory Mappings: the registered roots (mappings that are not a Git root in
 * red), unregistered roots in grey, Add, Edit and Remove of mappings, and None for a detected root.
 */
export async function directoryMappings(): Promise<void> {
	const repos = services().repos;
	for (;;) {
		const items = await rootItems();
		const pick = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Directory Mappings'), placeHolder: vscode.l10n.t('Select a directory to change its mapping') });
		if (!pick) {
			return;
		}
		const base = mappingBase();
		if (pick.toggleAutoDetect) {
			await vscode.workspace.getConfiguration('changeline').update('repositories.autoDetect', !config('repositories.autoDetect', true), vscode.ConfigurationTarget.Global);
			await repos.scan();
			continue;
		}
		if (pick.add) {
			const dir = await pickFolder(vscode.l10n.t('Add VCS Directory Mapping'), base ? vscode.Uri.file(base) : undefined);
			if (dir) {
				await repos.addRoots([dir]);
			}
			continue;
		}
		const dir = pick.dir!;
		const actions: (vscode.QuickPickItem & { id: string })[] =
			pick.root === 'mapped' || pick.root === 'invalid'
				? [
						{ label: vscode.l10n.t('$(edit) Edit Directory...'), id: 'edit' },
						{ label: vscode.l10n.t('$(trash) Remove Mapping'), id: 'remove' },
					]
				: pick.root === 'registered'
					? [{ label: vscode.l10n.t('$(circle-slash) None'), description: vscode.l10n.t('No version control for this directory'), id: 'none' }]
					: pick.root === 'unregistered'
						? [{ label: vscode.l10n.t('$(add) Add Root'), id: 'add' }]
						: [{ label: vscode.l10n.t('$(repo) Use Git Again'), id: 'unignore' }];
		const action = await vscode.window.showQuickPick(actions, { title: mappingEntry(dir, base) });
		if (!action) {
			continue;
		}
		const others = (key: 'roots' | 'ignored') => mappedDirs(key).filter((d) => !same(d, dir));
		if (action.id === 'edit') {
			const next = await pickFolder(vscode.l10n.t('Edit VCS Directory Mapping'), vscode.Uri.file(fs.existsSync(dir) ? dir : path.dirname(dir)));
			if (next) {
				await updateMappedDirs('roots', [...others('roots'), next]);
			}
		} else if (action.id === 'remove') {
			await updateMappedDirs('roots', others('roots'));
		} else if (action.id === 'none') {
			await updateMappedDirs('roots', others('roots'));
			await updateMappedDirs('ignored', [...mappedDirs('ignored'), dir]);
		} else if (action.id === 'add') {
			await repos.addRoots([dir]);
			continue;
		} else if (action.id === 'unignore') {
			await updateMappedDirs('ignored', others('ignored'));
		}
		await repos.scan();
	}
}

export function registerMappingCommands(ctx: CommandContext): void {
	ctx.register('changeline.directoryMappings', directoryMappings);
}
