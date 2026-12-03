
export interface DiffChunk {
	oldStart: number;
	oldEnd: number;
	newStart: number;
	newEnd: number;
}

export type WhitespaceMode = 'none' | 'trim' | 'all' | 'emptyLines' | 'formatting' | 'imports';

export type HighlightMode = 'words' | 'lines' | 'split' | 'chars' | 'none';

export interface DiffOptions {
	whitespace?: WhitespaceMode;
	timeoutMs?: number;
}

/** Splits text into lines, keeping each line's terminator attached. */
export function splitLines(text: string): string[] {
	const lines: string[] = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			lines.push(text.slice(start, i + 1));
			start = i + 1;
		}
	}
	if (start < text.length) {
		lines.push(text.slice(start));
	}
	return lines;
}

/** Returns a line without its trailing "\n" or "\r\n". */
export function stripEol(line: string): string {
	if (line.endsWith('\r\n')) {
		return line.slice(0, -2);
	}
	if (line.endsWith('\n')) {
		return line.slice(0, -1);
	}
	return line;
}

export function detectEol(text: string): '\r\n' | '\n' {
	const lf = text.indexOf('\n');
	return lf > 0 && text.charCodeAt(lf - 1) === 13 ? '\r\n' : '\n';
}

/**
 * Comparison key of a line. CRLF and LF compare equal, but a missing
 * terminator on the last line does not, so that "no newline at end of file"
 * changes are real chunks (like in git). "Ignore imports and formatting" keeps
 * the whitespace inside string literals.
 */
export function lineKey(line: string, mode: WhitespaceMode): string {
	const s = stripEol(line);
	const suffix = line.endsWith('\n') ? '' : '\u0000';
	switch (mode) {
		case 'trim':
			return s.trim() + suffix;
		case 'all':
		case 'emptyLines':
		case 'formatting':
			return s.replace(/\s+/g, '') + suffix;
		case 'imports':
			return (s.match(STRING_OR_CODE_TOKEN) ?? []).join('') + suffix;
		default:
			return s + suffix;
	}
}

export function diffLines(oldLines: readonly string[], newLines: readonly string[], options: DiffOptions = {}): DiffChunk[] {
	const mode = options.whitespace ?? 'none';
	const deadline = options.timeoutMs === undefined ? Date.now() + 5000 : Date.now() + options.timeoutMs;
	if (mode === 'imports') {
		const isImport = (l: string) => !l.trim() || IMPORT_LINE.test(stripEol(l));
		const only = (lines: readonly string[], from: number, to: number) => lines.slice(from, to).every(isImport);
		return formattingChunks(oldLines, newLines, true, deadline).filter((c) => !(only(oldLines, c.oldStart, c.oldEnd) && only(newLines, c.newStart, c.newEnd)));
	}
	if (mode === 'formatting') {
		return formattingChunks(oldLines, newLines, false, deadline);
	}
	if (mode === 'emptyLines') {
		return emptyLineChunks(oldLines, newLines, 'emptyLines', deadline);
	}
	const [a, b] = lineIds(oldLines, newLines, mode);
	return diffInts(a, b, deadline);
}

/** Interned comparison keys of the lines of both sides. */
function lineIds(oldLines: readonly string[], newLines: readonly string[], mode: WhitespaceMode): [Int32Array, Int32Array] {
	const ids = new Map<string, number>();
	const intern = (line: string) => {
		const key = lineKey(line, mode);
		let id = ids.get(key);
		if (id === undefined) {
			id = ids.size;
			ids.set(key, id);
		}
		return id;
	};
	return [Int32Array.from(oldLines, intern), Int32Array.from(newLines, intern)];
}

/**
 * JetBrains' "Ignore whitespaces and empty lines": blank lines are left out, and a change that only splits or joins
 * lines without touching other characters than whitespace is no change.
 */
function emptyLineChunks(oldLines: readonly string[], newLines: readonly string[], mode: 'emptyLines' | 'imports', deadline: number): DiffChunk[] {
	const [a, b] = lineIds(oldLines, newLines, mode);
	const oldIndex = nonBlank(oldLines);
	const newIndex = nonBlank(newLines);
	const compact = diffInts(Int32Array.from(oldIndex, (i) => a[i]), Int32Array.from(newIndex, (i) => b[i]), deadline);
	const start = (index: number[], s: number, e: number) => (s < e ? index[s] : s > 0 ? index[s - 1] + 1 : 0);
	const end = (index: number[], s: number, e: number) => (s < e ? index[e - 1] + 1 : start(index, s, e));
	const content = (lines: readonly string[], from: number, to: number) =>
		lines
			.slice(from, to)
			.map((l) => lineKey(l, mode))
			.join('');
	return compact
		.map((c) => ({
			oldStart: start(oldIndex, c.oldStart, c.oldEnd),
			oldEnd: end(oldIndex, c.oldStart, c.oldEnd),
			newStart: start(newIndex, c.newStart, c.newEnd),
			newEnd: end(newIndex, c.newStart, c.newEnd),
		}))
		.filter((c) => content(oldLines, c.oldStart, c.oldEnd) !== content(newLines, c.newStart, c.newEnd));
}

/** "Ignore formatting": changes of whitespace, empty lines and line breaks between the tokens of the code are no changes. */
function formattingChunks(oldLines: readonly string[], newLines: readonly string[], keepStrings: boolean, deadline: number): DiffChunk[] {
	const chunks = emptyLineChunks(oldLines, newLines, keepStrings ? 'imports' : 'emptyLines', deadline);
	const changed = changedTokenLines(oldLines, newLines, deadline, keepStrings ? STRING_OR_CODE_TOKEN : CODE_TOKEN);
	const any = (marks: Uint8Array, from: number, to: number) => marks.subarray(from, to).some((m) => m === 1);
	return chunks.filter((c) => any(changed.old, c.oldStart, c.oldEnd) || any(changed.new, c.newStart, c.newEnd));
}

const CODE_TOKEN = /[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

/** Like CODE_TOKEN, but a string literal closed on the same line is one token, whitespace included. */
const STRING_OR_CODE_TOKEN = /"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|`(?:[^`\\\r\n]|\\.)*`|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

/** Import statements of common languages, for JetBrains' "Ignore imports and formatting". */
const IMPORT_LINE = /^\s*(?:import\b|export\s+\{[^}]*\}\s+from\b|export\s+\*\s+from\b|from\s+[\w.]+\s+import\b|using\s+(?:static\s+)?[\w.]+\s*;|#\s*include\b|#\s*import\b|use\s+[\w\\{}:, ]+;|require(?:_once)?\s*\(|(?:const|let|var)\s+[\w{}, ]+=\s*require\s*\(|package\s+[\w.]+\s*;?$|@import\b)/;

/** Lines that hold a token without a counterpart on the other side, comparing the token streams with all whitespace and line breaks removed. */
function changedTokenLines(oldLines: readonly string[], newLines: readonly string[], deadline: number, tokenRe: RegExp): { old: Uint8Array; new: Uint8Array } {
	const ids = new Map<string, number>();
	const tokens = (lines: readonly string[]) => {
		const id: number[] = [];
		const line: number[] = [];
		lines.forEach((l, i) => {
			for (const t of stripEol(l).match(tokenRe) ?? []) {
				let n = ids.get(t);
				if (n === undefined) {
					n = ids.size;
					ids.set(t, n);
				}
				id.push(n);
				line.push(i);
			}
		});
		return { id: Int32Array.from(id), line };
	};
	const a = tokens(oldLines);
	const b = tokens(newLines);
	const result = { old: new Uint8Array(oldLines.length), new: new Uint8Array(newLines.length) };
	for (const c of diffInts(a.id, b.id, deadline)) {
		for (let k = c.oldStart; k < c.oldEnd; k++) {
			result.old[a.line[k]] = 1;
		}
		for (let k = c.newStart; k < c.newEnd; k++) {
			result.new[b.line[k]] = 1;
		}
	}
	return result;
}

function nonBlank(lines: readonly string[]): number[] {
	const out: number[] = [];
	lines.forEach((l, i) => {
		if (l.trim()) {
			out.push(i);
		}
	});
	return out;
}

/** JetBrains' "Highlight split changes": a modified block with as many new as old lines becomes one change per line pair. */
export function splitChunks(chunks: readonly DiffChunk[]): DiffChunk[] {
	const out: DiffChunk[] = [];
	for (const c of chunks) {
		const count = c.oldEnd - c.oldStart;
		if (count > 1 && count === c.newEnd - c.newStart) {
			for (let i = 0; i < count; i++) {
				out.push({ oldStart: c.oldStart + i, oldEnd: c.oldStart + i + 1, newStart: c.newStart + i, newEnd: c.newStart + i + 1 });
			}
		} else {
			out.push(c);
		}
	}
	return out;
}

export function diffTexts(oldText: string, newText: string, options?: DiffOptions): { oldLines: string[]; newLines: string[]; chunks: DiffChunk[] } {
	const oldLines = splitLines(oldText);
	const newLines = splitLines(newText);
	return { oldLines, newLines, chunks: diffLines(oldLines, newLines, options) };
}

export function diffInts(a: ArrayLike<number>, b: ArrayLike<number>, deadline = Number.POSITIVE_INFINITY): DiffChunk[] {
	const n = a.length;
	const m = b.length;
	const deleted = new Uint8Array(n);
	const inserted = new Uint8Array(m);
	const stack: number[] = [0, n, 0, m];
	while (stack.length) {
		let bHi = stack.pop()!;
		let bLo = stack.pop()!;
		let aHi = stack.pop()!;
		let aLo = stack.pop()!;
		while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) {
			aLo++;
			bLo++;
		}
		while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) {
			aHi--;
			bHi--;
		}
		if (aLo === aHi) {
			inserted.fill(1, bLo, bHi);
			continue;
		}
		if (bLo === bHi) {
			deleted.fill(1, aLo, aHi);
			continue;
		}
		const split = bisect(a, aLo, aHi, b, bLo, bHi, deadline);
		if (!split || (split[0] === aLo && split[1] === bLo) || (split[0] === aHi && split[1] === bHi)) {
			deleted.fill(1, aLo, aHi);
			inserted.fill(1, bLo, bHi);
			continue;
		}
		const [x, y] = split;
		stack.push(aLo, x, bLo, y, x, aHi, y, bHi);
	}
	return chunksFromMarks(deleted, inserted);
}

/**
 * Finds the middle snake of an optimal edit path (adapted from
 * diff-match-patch's diff_bisect). Returns an absolute split point.
 */
function bisect(
	a: ArrayLike<number>, aLo: number, aHi: number,
	b: ArrayLike<number>, bLo: number, bHi: number,
	deadline: number,
): [number, number] | undefined {
	const n = aHi - aLo;
	const m = bHi - bLo;
	const maxD = Math.ceil((n + m) / 2);
	const vOffset = maxD;
	const vLength = 2 * maxD + 2;
	const v1 = new Int32Array(vLength).fill(-1);
	const v2 = new Int32Array(vLength).fill(-1);
	v1[vOffset + 1] = 0;
	v2[vOffset + 1] = 0;
	const delta = n - m;
	const front = delta % 2 !== 0;
	let k1start = 0;
	let k1end = 0;
	let k2start = 0;
	let k2end = 0;
	for (let d = 0; d < maxD; d++) {
		if ((d & 31) === 0 && Date.now() > deadline) {
			return undefined;
		}
		for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
			const k1Offset = vOffset + k1;
			let x1: number;
			if (k1 === -d || (k1 !== d && v1[k1Offset - 1] < v1[k1Offset + 1])) {
				x1 = v1[k1Offset + 1];
			} else {
				x1 = v1[k1Offset - 1] + 1;
			}
			let y1 = x1 - k1;
			while (x1 < n && y1 < m && a[aLo + x1] === b[bLo + y1]) {
				x1++;
				y1++;
			}
			v1[k1Offset] = x1;
			if (x1 > n) {
				k1end += 2;
			} else if (y1 > m) {
				k1start += 2;
			} else if (front) {
				const k2Offset = vOffset + delta - k1;
				if (k2Offset >= 0 && k2Offset < vLength && v2[k2Offset] !== -1) {
					const x2 = n - v2[k2Offset];
					if (x1 >= x2) {
						return [aLo + x1, bLo + y1];
					}
				}
			}
		}
		for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
			const k2Offset = vOffset + k2;
			let x2: number;
			if (k2 === -d || (k2 !== d && v2[k2Offset - 1] < v2[k2Offset + 1])) {
				x2 = v2[k2Offset + 1];
			} else {
				x2 = v2[k2Offset - 1] + 1;
			}
			let y2 = x2 - k2;
			while (x2 < n && y2 < m && a[aHi - 1 - x2] === b[bHi - 1 - y2]) {
				x2++;
				y2++;
			}
			v2[k2Offset] = x2;
			if (x2 > n) {
				k2end += 2;
			} else if (y2 > m) {
				k2start += 2;
			} else if (!front) {
				const k1Offset = vOffset + delta - k2;
				if (k1Offset >= 0 && k1Offset < vLength && v1[k1Offset] !== -1) {
					const x1 = v1[k1Offset];
					const y1 = vOffset + x1 - k1Offset;
					if (x1 >= n - x2) {
						return [aLo + x1, bLo + y1];
					}
				}
			}
		}
	}
	return undefined;
}

function chunksFromMarks(deleted: Uint8Array, inserted: Uint8Array): DiffChunk[] {
	const n = deleted.length;
	const m = inserted.length;
	const chunks: DiffChunk[] = [];
	let i = 0;
	let j = 0;
	while (i < n || j < m) {
		if (i < n && j < m && !deleted[i] && !inserted[j]) {
			i++;
			j++;
			continue;
		}
		const oldStart = i;
		const newStart = j;
		while (i < n && deleted[i]) {
			i++;
		}
		while (j < m && inserted[j]) {
			j++;
		}
		if (i === oldStart && j === newStart) {
			chunks.push({ oldStart, oldEnd: n, newStart, newEnd: m });
			break;
		}
		chunks.push({ oldStart, oldEnd: i, newStart, newEnd: j });
	}
	return chunks;
}

/** Stable identity of a chunk used to remember per-chunk choices across refreshes. */
export function chunkKey(chunk: DiffChunk, oldLines: readonly string[], newLines: readonly string[]): string {
	const oldPart = oldLines.slice(chunk.oldStart, chunk.oldEnd).map(stripEol).join('\n');
	const newPart = newLines.slice(chunk.newStart, chunk.newEnd).map(stripEol).join('\n');
	return `${hashString(oldPart)}:${hashString(newPart)}:${chunk.oldEnd - chunk.oldStart}:${chunk.newEnd - chunk.newStart}`;
}

export function hashString(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

/**
 * Builds a new text from `oldLines` where only the chunks accepted by
 * `take` are replaced by their new side. Unchanged regions come from the
 * new side so that line endings of the working copy are kept.
 */
/** Key of one line of a chunk for line-level partial commits: `-` for a removed line, `+` for an added one. */
export function chunkLineKey(chunk: string, side: '-' | '+', index: number): string {
	return `${chunk}#${side}${index}`;
}

/**
 * Content for a commit that includes some lines of a chunk only, like JetBrains' "Include Selected Lines into
 * Commit": an excluded removed line stays, an excluded added line is left out.
 */
export function applyLines(
	oldLines: readonly string[],
	newLines: readonly string[],
	chunks: readonly DiffChunk[],
	take: (chunk: DiffChunk, index: number) => boolean,
	lineExcluded: (chunk: DiffChunk, side: '-' | '+', offset: number) => boolean,
): string {
	const out: string[] = [];
	let newPos = 0;
	chunks.forEach((chunk, index) => {
		for (let k = newPos; k < chunk.newStart; k++) {
			out.push(newLines[k]);
		}
		if (take(chunk, index)) {
			for (let k = chunk.oldStart; k < chunk.oldEnd; k++) {
				if (lineExcluded(chunk, '-', k - chunk.oldStart)) {
					out.push(oldLines[k]);
				}
			}
			for (let k = chunk.newStart; k < chunk.newEnd; k++) {
				if (!lineExcluded(chunk, '+', k - chunk.newStart)) {
					out.push(newLines[k]);
				}
			}
		} else {
			for (let k = chunk.oldStart; k < chunk.oldEnd; k++) {
				out.push(oldLines[k]);
			}
		}
		newPos = chunk.newEnd;
	});
	for (let k = newPos; k < newLines.length; k++) {
		out.push(newLines[k]);
	}
	return fixMissingEol(out);
}

export function applyChunks(
	oldLines: readonly string[],
	newLines: readonly string[],
	chunks: readonly DiffChunk[],
	take: (chunk: DiffChunk, index: number) => boolean,
): string {
	const out: string[] = [];
	let oldPos = 0;
	let newPos = 0;
	chunks.forEach((chunk, index) => {
		for (let k = newPos; k < chunk.newStart; k++) {
			out.push(newLines[k]);
		}
		if (take(chunk, index)) {
			for (let k = chunk.newStart; k < chunk.newEnd; k++) {
				out.push(newLines[k]);
			}
		} else {
			for (let k = chunk.oldStart; k < chunk.oldEnd; k++) {
				out.push(oldLines[k]);
			}
		}
		oldPos = chunk.oldEnd;
		newPos = chunk.newEnd;
	});
	for (let k = newPos; k < newLines.length; k++) {
		out.push(newLines[k]);
	}
	return fixMissingEol(out);
}

/**
 * When chunks from both sides are spliced together a line that used to be the
 * last one (without terminator) can end up in the middle. Give it the EOL of
 * its neighbours so that lines are not glued together.
 */
function fixMissingEol(lines: string[]): string {
	if (lines.length < 2) {
		return lines.join('');
	}
	let eol = '\n';
	for (const l of lines) {
		if (l.endsWith('\r\n')) {
			eol = '\r\n';
			break;
		}
		if (l.endsWith('\n')) {
			break;
		}
	}
	for (let i = 0; i < lines.length - 1; i++) {
		if (!lines[i].endsWith('\n')) {
			lines[i] += eol;
		}
	}
	return lines.join('');
}

export interface TextRange {
	start: number;
	end: number;
}

const TOKEN_RE = /\r?\n|[^\S\r\n]+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

export function tokenize(text: string): { tokens: string[]; offsets: number[] } {
	const tokens: string[] = [];
	const offsets: number[] = [];
	TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = TOKEN_RE.exec(text))) {
		tokens.push(m[0]);
		offsets.push(m.index);
	}
	return { tokens, offsets };
}

/** Single characters as tokens, for JetBrains' "Highlight characters". */
export function tokenizeChars(text: string): { tokens: string[]; offsets: number[] } {
	const tokens: string[] = [];
	const offsets: number[] = [];
	for (let i = 0; i < text.length; i++) {
		const crlf = text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10;
		tokens.push(crlf ? '\r\n' : text[i]);
		offsets.push(i);
		if (crlf) {
			i++;
		}
	}
	return { tokens, offsets };
}

/**
 * Word level diff for highlighting inside a modified chunk. Returns changed
 * character ranges on both sides.
 */
export function diffWords(oldText: string, newText: string, ignoreWhitespace = false, chars = false): { oldRanges: TextRange[]; newRanges: TextRange[] } {
	const ta = chars ? tokenizeChars(oldText) : tokenize(oldText);
	const tb = chars ? tokenizeChars(newText) : tokenize(newText);
	const ids = new Map<string, number>();
	const intern = (t: string) => {
		const key = ignoreWhitespace && /^\s+$/.test(t) && !t.includes('\n') ? ' ' : t;
		let id = ids.get(key);
		if (id === undefined) {
			id = ids.size;
			ids.set(key, id);
		}
		return id;
	};
	const a = ta.tokens.map(intern);
	const b = tb.tokens.map(intern);
	const chunks = diffInts(a, b, Date.now() + 500);
	const toRanges = (tok: { tokens: string[]; offsets: number[] }, total: number, pick: (c: DiffChunk) => [number, number]) => {
		const ranges: TextRange[] = [];
		for (const c of chunks) {
			const [s, e] = pick(c);
			if (s === e) {
				continue;
			}
			const start = tok.offsets[s];
			const end = e < tok.offsets.length ? tok.offsets[e] : total;
			const slice = tok.tokens.slice(s, e).join('');
			if (ignoreWhitespace && /^\s*$/.test(slice)) {
				continue;
			}
			const last = ranges[ranges.length - 1];
			if (last && last.end === start) {
				last.end = end;
			} else {
				ranges.push({ start, end });
			}
		}
		return ranges;
	};
	return {
		oldRanges: toRanges(ta, oldText.length, (c) => [c.oldStart, c.oldEnd]),
		newRanges: toRanges(tb, newText.length, (c) => [c.newStart, c.newEnd]),
	};
}

/** Clips ranges (relative to a chunk text) to one line starting at `lineStart`. */
export function rangesInLine(ranges: readonly TextRange[], lineStart: number, lineEnd: number): TextRange[] {
	const out: TextRange[] = [];
	for (const r of ranges) {
		if (r.end <= lineStart || r.start >= lineEnd) {
			continue;
		}
		out.push({ start: Math.max(r.start, lineStart) - lineStart, end: Math.min(r.end, lineEnd) - lineStart });
	}
	return out;
}

export function isBinary(content: Uint8Array): boolean {
	const len = Math.min(content.length, 8000);
	for (let i = 0; i < len; i++) {
		if (content[i] === 0) {
			return true;
		}
	}
	return false;
}
