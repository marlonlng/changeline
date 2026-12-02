import { diffLines, splitLines } from './diff';

export interface StagedMarks {
	added: number[];
	modified: number[];
	deleted: number[];
}

/**
 * Lines of the working copy with staged changes (HEAD → index), as JetBrains draws them hollow in the gutter while the
 * staging area is on. Staged lines that were changed again in the working copy are left out; those show as unstaged.
 */
export function stagedMarks(head: string, index: string, working: string): StagedMarks {
	const headLines = splitLines(head);
	const indexLines = splitLines(index);
	const workingLines = splitLines(working);
	const toWorking = new Array<number>(indexLines.length + 1).fill(-1);
	let i = 0;
	let w = 0;
	for (const c of diffLines(indexLines, workingLines)) {
		for (; i < c.oldStart; i++, w++) {
			toWorking[i] = w;
		}
		i = c.oldEnd;
		w = c.newEnd;
	}
	for (; i <= indexLines.length; i++, w++) {
		toWorking[i] = w;
	}
	const out: StagedMarks = { added: [], modified: [], deleted: [] };
	for (const c of diffLines(headLines, indexLines)) {
		if (c.newEnd > c.newStart) {
			const target = c.oldEnd > c.oldStart ? out.modified : out.added;
			for (let k = c.newStart; k < c.newEnd; k++) {
				if (toWorking[k] >= 0) {
					target.push(toWorking[k]);
				}
			}
		} else if (toWorking[c.newStart] >= 0) {
			out.deleted.push(Math.max(0, toWorking[c.newStart] - 1));
		}
	}
	return out;
}

/** Lines of the working copy whose change against the base only touches whitespace (JetBrains colors them differently). */
export function whitespaceOnlyLines(base: string, working: string): number[] {
	const baseLines = splitLines(base);
	const workingLines = splitLines(working);
	const squash = (l: string) => l.replace(/\s+/g, '');
	const out: number[] = [];
	for (const c of diffLines(baseLines, workingLines)) {
		const before = baseLines.slice(c.oldStart, c.oldEnd).map(squash);
		const after = workingLines.slice(c.newStart, c.newEnd).map(squash);
		if (before.length && before.length === after.length) {
			after.forEach((l, i) => l === before[i] && out.push(c.newStart + i));
		}
	}
	return out;
}
