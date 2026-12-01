export type DirEntryState = 'left' | 'right' | 'different' | 'equal';

export interface DirEntry {
	path: string;
	state: DirEntryState;
	leftSize?: number;
	rightSize?: number;
	leftTime?: number;
	rightTime?: number;
}

/** Classifies the files of two folder listings like JetBrains' directory diff; `same` decides about files on both sides. */
export function compareListings(left: Map<string, { size: number; time: number }>, right: Map<string, { size: number; time: number }>, same: (path: string) => boolean): DirEntry[] {
	const paths = [...new Set([...left.keys(), ...right.keys()])].sort((a, b) => a.localeCompare(b));
	return paths.map((p) => {
		const l = left.get(p);
		const r = right.get(p);
		const state: DirEntryState = !r ? 'left' : !l ? 'right' : l.size === r.size && same(p) ? 'equal' : 'different';
		return { path: p, state, leftSize: l?.size, rightSize: r?.size, leftTime: l?.time, rightTime: r?.time };
	});
}
