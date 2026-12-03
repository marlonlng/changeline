import { decodeText } from './encoding';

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
export function compareListings(left: Map<string, { size: number; time: number }>, right: Map<string, { size: number; time: number }>, same: (path: string) => boolean, sizeMatters = true): DirEntry[] {
	const paths = [...new Set([...left.keys(), ...right.keys()])].sort((a, b) => a.localeCompare(b));
	return paths.map((p) => {
		const l = left.get(p);
		const r = right.get(p);
		const state: DirEntryState = !r ? 'left' : !l ? 'right' : (!sizeMatters || l.size === r.size) && same(p) ? 'equal' : 'different';
		return { path: p, state, leftSize: l?.size, rightSize: r?.size, leftTime: l?.time, rightTime: r?.time };
	});
}

/** JetBrains' Compare by "Text": the contents without a byte order mark and with line separators normalized. */
export function sameText(a: string, b: string): boolean {
	const norm = (x: string) => x.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	return norm(a) === norm(b);
}

/** Compare by "Text" on file contents: each file decoded by its byte order mark or else with `encoding` (`files.encoding`), then compared as text. */
export function sameTextContent(a: Uint8Array, b: Uint8Array, encoding?: string): boolean {
	return sameText(decodeText(a, encoding), decodeText(b, encoding));
}

export type SyncOp = 'copyRight' | 'copyLeft' | 'delete' | 'none';

/** The default action of a row of JetBrains' folder diff: copy a file that exists on one side only to the other side. */
export function defaultOp(state: DirEntryState): SyncOp {
	return state === 'left' ? 'copyRight' : state === 'right' ? 'copyLeft' : 'none';
}

/** The actions a row can get, like JetBrains: copying needs the file on the source side, Delete only applies to a file that exists on one side. */
export function syncOpsFor(state: DirEntryState): SyncOp[] {
	return [...(state !== 'right' ? (['copyRight'] as SyncOp[]) : []), ...(state !== 'left' ? (['copyLeft'] as SyncOp[]) : []), ...(state === 'left' || state === 'right' ? (['delete'] as SyncOp[]) : []), 'none'];
}

/**
 * JetBrains' file filter of the folder diff: `*` and `?` match within names, `!` negates, `&` and `|` combine (`&` binds
 * tighter). A part without wildcards matches paths that contain it; all case-insensitive.
 */
export function pathFilter(expr: string): (path: string) => boolean {
	const text = expr.trim();
	if (!text) {
		return () => true;
	}
	const atom = (raw: string): ((p: string) => boolean) => {
		let s = raw.trim();
		let negate = false;
		while (s.startsWith('!')) {
			negate = !negate;
			s = s.slice(1).trim();
		}
		const needle = s.toLowerCase();
		let match: (p: string) => boolean;
		if (!needle) {
			match = () => true;
		} else if (/[*?]/.test(needle)) {
			const re = new RegExp(`^${needle.replace(/[.+^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
			match = (p) => re.test(p.toLowerCase()) || re.test(p.toLowerCase().split('/').pop() ?? '');
		} else {
			match = (p) => p.toLowerCase().includes(needle);
		}
		return negate ? (p) => !match(p) : match;
	};
	const anyOf = text.split('|').map((term) => term.split('&').map(atom));
	return (p) => anyOf.some((all) => all.every((m) => m(p)));
}

/** JetBrains' Mirror to Right / Left: the actions that make one folder a copy of the other. */
export function mirrorOp(state: DirEntryState, to: 'right' | 'left'): SyncOp {
	if (state === 'equal') {
		return 'none';
	}
	if (to === 'right') {
		return state === 'right' ? 'delete' : 'copyRight';
	}
	return state === 'left' ? 'delete' : 'copyLeft';
}
