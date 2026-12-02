import * as vscode from 'vscode';
import { DEFAULT_LIST_ID, partialChangelists, type Changelist } from '../changelists';
import { services } from '../services';
import { basename, config } from '../util';
import { showDialog } from '../webviews/dialogPanel';

/**
 * JetBrains' Move to Another Changelist dialog: an existing changelist or the name of a new one, its comment and
 * "Set active". Returns the id of the target changelist.
 */
export async function pickChangelist(title: string, current?: string): Promise<string | undefined> {
	const cl = services().changelists;
	const others = cl.all.filter((l) => l.id !== current);
	const initial = (others.find((l) => l.id === cl.active.id) ?? others[0] ?? cl.active).name;
	const result = await showDialog({
		title,
		fields: [
			{
				id: 'changelist',
				type: 'combo',
				label: vscode.l10n.t('To changelist:'),
				value: initial,
				options: cl.all.map((l) => ({ value: l.name, label: l.id === current ? `${l.name} (${vscode.l10n.t('current')})` : l.name })),
				required: true,
				focus: true,
			},
			{ id: 'comment', type: 'textarea', label: vscode.l10n.t('Comment:'), rows: 3, placeholder: vscode.l10n.t('Keeps the comment of an existing changelist when empty') },
			{ id: 'active', type: 'checkbox', label: vscode.l10n.t('Set active'), value: false },
		],
		okLabel: 'OK',
		width: 520,
	});
	const name = String(result?.values.changelist ?? '').trim();
	if (!result || !name) {
		return undefined;
	}
	const comment = String(result.values.comment ?? '').trim() || undefined;
	const found = cl.findByName(name);
	const list = found ?? cl.create(name, comment);
	if (found && comment) {
		cl.edit(found.id, found.name, comment);
	}
	if (result.values.active === true) {
		cl.setActive(list.id);
	}
	return list.id;
}

/** Moves one chunk of a file to a changelist the user picks. */
export async function moveChunkToChangelist(absPath: string, key: string): Promise<void> {
	const cl = services().changelists;
	if (!partialChangelists()) {
		const target = await pickChangelist(vscode.l10n.t('Move {0} to Another Changelist', basename(absPath)), cl.listOf(absPath).id);
		if (target) {
			cl.move([absPath], target);
		}
		return;
	}
	const id = await pickChangelist(vscode.l10n.t('Move Change to Another Changelist'), cl.chunkListOf(absPath, key));
	if (id) {
		cl.moveChunk(absPath, key, id);
	}
}

export async function newChangelistDialog(): Promise<string | undefined> {
	const cl = services().changelists;
	const result = await showDialog(
		{
			title: vscode.l10n.t('New Changelist'),
			fields: [
				{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), required: true, focus: true },
				{ id: 'comment', type: 'textarea', label: vscode.l10n.t('Comment:'), rows: 4 },
				{ id: 'active', type: 'checkbox', label: vscode.l10n.t('Set active'), value: false },
				{ id: 'trackContext', type: 'checkbox', label: vscode.l10n.t('Track context'), value: false, description: vscode.l10n.t('Remember the open editors and breakpoints of the changelist and restore them when it becomes active.') },
			],
			okLabel: 'OK',
			width: 520,
			liveValidation: true,
		},
		(v) => (cl.findByName(String(v.name ?? '').trim()) ? { name: vscode.l10n.t('A changelist with this name already exists') } : {}),
	);
	if (!result) {
		return undefined;
	}
	return cl.create(String(result.values.name).trim(), String(result.values.comment ?? '').trim() || undefined, result.values.active === true, result.values.trackContext === true).id;
}

/** JetBrains' "When an empty changelist becomes inactive": asks, deletes it silently or keeps it. */
export async function removeIfEmpty(list: Changelist): Promise<void> {
	const cl = services().changelists;
	const mode = config<'ask' | 'silently' | 'never'>('changelists.removeEmptyInactive', 'ask');
	if (mode === 'never' || list.id === DEFAULT_LIST_ID || !cl.get(list.id) || config('commit.useStagingArea', false)) {
		return;
	}
	const used = services().repos.repositories.some((r) => r.state.changes.some((c) => cl.listOf(r.absolutePath(c.path)).id === list.id));
	if (used) {
		return;
	}
	if (mode === 'ask') {
		const del = vscode.l10n.t('Delete');
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Changelist \'{0}\' is empty. Delete it?', list.name), del, vscode.l10n.t('Keep'));
		if (choice !== del) {
			return;
		}
	}
	if (cl.get(list.id) && cl.active.id !== list.id) {
		cl.remove(list.id);
	}
}

/**
 * JetBrains' "Select Target Changelist" of Undo Commit: an existing changelist or a new one named after the commit
 * message. Returns the id, or undefined in staging area mode or when cancelled.
 */
export async function selectTargetChangelist(subject: string): Promise<string | undefined> {
	const cl = services().changelists;
	if (config('commit.useStagingArea', false)) {
		return undefined;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Select Target Changelist'),
		fields: [
			{ id: 'changelist', type: 'combo', label: vscode.l10n.t('Name:'), value: subject, options: cl.all.map((l) => ({ value: l.name, label: l.name })), required: true, focus: true },
			{ id: 'active', type: 'checkbox', label: vscode.l10n.t('Set active'), value: false },
		],
		okLabel: 'OK',
		width: 520,
	});
	const name = String(result?.values.changelist ?? '').trim();
	if (!result || !name) {
		return undefined;
	}
	const list = cl.findByName(name) ?? cl.create(name);
	if (result.values.active === true) {
		cl.setActive(list.id);
	}
	return list.id;
}

/** JetBrains' "Create changelists automatically": changes taken from a commit go to a new changelist named after it. */
export function automaticChangelist(subject: string): string | undefined {
	if (!config('changelists.createAutomatically', false) || config('commit.useStagingArea', false)) {
		return undefined;
	}
	const cl = services().changelists;
	return (cl.findByName(subject) ?? cl.create(subject)).id;
}
