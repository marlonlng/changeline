import * as vscode from 'vscode';
import { DEFAULT_LIST_ID, partialChangelists, type Changelist } from '../changelists';
import { services } from '../services';
import { basename, config } from '../util';
import type { DialogField, DialogValues } from '../shared/types';
import { showDialog } from '../webviews/dialogPanel';

/**
 * The target changelist fields of JetBrains' dialogs (Move, Unshelve, Apply Patch, Undo Commit): an existing changelist
 * or the name of a new one, its comment, Set active and Track context.
 */
export function changelistTargetFields(initial: string, opts: { label?: string; current?: string; extra?: { value: string; label: string }[]; focus?: boolean } = {}): DialogField[] {
	const cl = services().changelists;
	return [
		{
			id: 'changelist',
			type: 'combo',
			label: opts.label ?? vscode.l10n.t('To changelist:'),
			value: initial,
			options: [...(opts.extra ?? []), ...cl.all.map((l) => ({ value: l.name, label: l.id === opts.current ? `${l.name} (${vscode.l10n.t('current')})` : l.name }))],
			focus: opts.focus,
		},
		{ id: 'comment', type: 'textarea', label: vscode.l10n.t('Comment:'), rows: 3, placeholder: vscode.l10n.t('Keeps the comment of an existing changelist when empty') },
		{ id: 'active', type: 'checkbox', label: vscode.l10n.t('Set active'), value: false },
		{ id: 'trackContext', type: 'checkbox', label: vscode.l10n.t('Track context'), value: false, description: vscode.l10n.t('Remember the open editors and breakpoints of the changelist and restore them when it becomes active.') },
	];
}

/** The changelist the target fields name, created when it does not exist; applies comment, Track context and Set active. */
export function resolveChangelistTarget(values: DialogValues): Changelist | undefined {
	const cl = services().changelists;
	const name = String(values.changelist ?? '').trim();
	if (!name) {
		return undefined;
	}
	const comment = String(values.comment ?? '').trim() || undefined;
	const track = values.trackContext === true;
	const found = cl.findByName(name);
	const list = found ?? cl.create(name, comment, false, track);
	if (found && (comment || track)) {
		cl.edit(found.id, found.name, comment ?? found.comment, track || found.trackContext);
	}
	if (values.active === true) {
		cl.setActive(list.id);
	}
	return list;
}

/**
 * JetBrains' Move to Another Changelist dialog: an existing changelist or the name of a new one, its comment,
 * Set active and Track context. Returns the id of the target changelist.
 */
export async function pickChangelist(title: string, current?: string): Promise<string | undefined> {
	const cl = services().changelists;
	const others = cl.all.filter((l) => l.id !== current);
	const initial = (others.find((l) => l.id === cl.active.id) ?? others[0] ?? cl.active).name;
	const fields = changelistTargetFields(initial, { current, focus: true });
	fields[0].required = true;
	const result = await showDialog({ title, fields, okLabel: 'OK', width: 520 });
	return result ? resolveChangelistTarget(result.values)?.id : undefined;
}

/** Moves one chunk of a file to a changelist the user picks. */
export async function moveChunkToChangelist(absPath: string, key: string): Promise<void> {
	await moveChunksToChangelist(absPath, [key]);
}

/** Moves chunks of a file (or, without partial changelists, the whole file) to a changelist the user picks. */
export async function moveChunksToChangelist(absPath: string, keys: string[]): Promise<void> {
	const cl = services().changelists;
	if (!partialChangelists()) {
		const target = await pickChangelist(vscode.l10n.t('Move {0} to Another Changelist', basename(absPath)), cl.listOf(absPath).id);
		if (target) {
			cl.move([absPath], target);
		}
		return;
	}
	const id = await pickChangelist(keys.length === 1 ? vscode.l10n.t('Move Change to Another Changelist') : vscode.l10n.t('Move {0} Changes to Another Changelist', keys.length), cl.chunkListOf(absPath, keys[0]));
	if (id) {
		for (const key of keys) {
			cl.moveChunk(absPath, key, id);
		}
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
	const fields = changelistTargetFields(subject, { label: vscode.l10n.t('Name:'), focus: true });
	fields[0].required = true;
	const result = await showDialog({ title: vscode.l10n.t('Select Target Changelist'), fields, okLabel: 'OK', width: 520 });
	return result ? resolveChangelistTarget(result.values)?.id : undefined;
}

/** JetBrains' "Create changelists automatically": changes taken from a commit go to a new changelist named after it. */
export function automaticChangelist(subject: string): string | undefined {
	if (!config('changelists.createAutomatically', false) || config('commit.useStagingArea', false)) {
		return undefined;
	}
	const cl = services().changelists;
	return (cl.findByName(subject) ?? cl.create(subject)).id;
}
