import { workingChunks } from './chunks';
import type { Repository } from './git/repository';
import { services } from './services';
import { applyLines, chunkKey, DiffChunk } from './shared/diff';
import type { FileChange } from './shared/types';

/** The changes of one changelist in a file whose chunks are split over several changelists. */
export interface ListPart {
	/** Chunk keys of the changelist. */
	keys: string[];
	/** HEAD plus only the chunks of the changelist. */
	only: string;
	/** The working file without the chunks of the changelist. */
	without: string;
}

/**
 * JetBrains applies Rollback, Shelve, Create Patch and Move to Another Changelist to the ranges of the selected
 * changelist only. Returns that part, or undefined when the whole file belongs to `listId` (or to no changelist).
 */
export async function listPart(repo: Repository, change: FileChange, listId: string | undefined): Promise<ListPart | undefined> {
	const cl = services().changelists;
	const abs = repo.absolutePath(change.path);
	if (!listId || change.status !== 'M' || !cl.hasPartialLists(abs)) {
		return undefined;
	}
	const fc = await workingChunks(repo, change.path);
	if (!fc) {
		return undefined;
	}
	const keyOf = (c: DiffChunk) => chunkKey(c, fc.oldLines, fc.newLines);
	const inList = (c: DiffChunk) => cl.chunkListOf(abs, keyOf(c)) === listId;
	const keys = fc.chunks.filter(inList).map(keyOf);
	if (keys.length === fc.chunks.length) {
		return undefined;
	}
	const none = () => false;
	return { keys, only: applyLines(fc.oldLines, fc.newLines, fc.chunks, inList, none), without: applyLines(fc.oldLines, fc.newLines, fc.chunks, (c) => !inList(c), none) };
}

/** Move to Another Changelist: whole files, or only the chunks a split file has in the changelist it is shown in. */
export async function moveToList(files: { repo: Repository; change: FileChange; abs: string; listId?: string }[], target: string): Promise<void> {
	const cl = services().changelists;
	const whole: string[] = [];
	for (const f of files) {
		const part = await listPart(f.repo, f.change, f.listId);
		if (part) {
			for (const key of part.keys) {
				cl.moveChunk(f.abs, key, target);
			}
		} else {
			whole.push(f.abs);
		}
	}
	if (whole.length) {
		cl.move(whole, target);
	}
}
