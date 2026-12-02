import { applyChunks, diffLines, splitLines } from './diff';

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
	const out: StagedMarks = { added: [], modified: [], deleted: [] };
	for (const c of stagedChunks(head, index, working)) {
		out[c.kind].push(...c.lines);
	}
	return out;
}

/** The staged changes (HEAD → index) with the lines of the working copy they are shown at. */
export function stagedChunks(head: string, index: string, working: string): { kind: keyof StagedMarks; lines: number[] }[] {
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
	return diffLines(headLines, indexLines).map((c) => {
		if (c.newEnd > c.newStart) {
			const lines: number[] = [];
			for (let k = c.newStart; k < c.newEnd; k++) {
				if (toWorking[k] >= 0) {
					lines.push(toWorking[k]);
				}
			}
			return { kind: c.oldEnd > c.oldStart ? 'modified' : 'added', lines };
		}
		return { kind: 'deleted', lines: toWorking[c.newStart] >= 0 ? [Math.max(0, toWorking[c.newStart] - 1)] : [] };
	});
}

/** The index content without the staged change shown at a line of the working copy (Unstage on a hollow marker). */
export function unstageAt(head: string, index: string, working: string, line: number): string | undefined {
	const at = stagedChunks(head, index, working).findIndex((c) => c.lines.includes(line));
	if (at < 0) {
		return undefined;
	}
	const headLines = splitLines(head);
	const indexLines = splitLines(index);
	return applyChunks(headLines, indexLines, diffLines(headLines, indexLines), (_c, i) => i !== at);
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
