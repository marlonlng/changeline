import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { applyChunks, applyLines, chunkKey, chunkLineKey, diffInts, diffLines, diffWords, splitChunks, splitLines } from '../../shared/diff';
import { autoMerge, computeMerge, resolveSimpleFile, twoWayBase } from '../../shared/diff3';

function lcsLength(a: number[], b: number[]): number {
	const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
	for (let i = 1; i <= a.length; i++) {
		for (let j = 1; j <= b.length; j++) {
			dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
		}
	}
	return dp[a.length][b.length];
}

function rand(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
}

test('myers diff produces a valid minimal edit script', () => {
	const r = rand(42);
	for (let iter = 0; iter < 400; iter++) {
		const a = Array.from({ length: Math.floor(r() * 30) }, () => Math.floor(r() * 5));
		const b = Array.from({ length: Math.floor(r() * 30) }, () => Math.floor(r() * 5));
		const chunks = diffInts(a, b);
		const out: number[] = [];
		let pos = 0;
		let unchanged = 0;
		for (const c of chunks) {
			assert.ok(c.oldStart >= pos, 'chunks ordered');
			for (let k = pos; k < c.oldStart; k++) {
				out.push(a[k]);
				unchanged++;
			}
			out.push(...b.slice(c.newStart, c.newEnd));
			pos = c.oldEnd;
		}
		for (let k = pos; k < a.length; k++) {
			out.push(a[k]);
			unchanged++;
		}
		assert.deepEqual(out, b);
		assert.equal(unchanged, lcsLength(a, b), `minimal for ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
	}
});

test('diffLines ignores CRLF vs LF but not a missing final newline', () => {
	assert.deepEqual(diffLines(['a\r\n', 'b\r\n'], ['a\n', 'b\n']), []);
	const chunks = diffLines(['a\n', 'b'], ['a\n', 'b\n']);
	assert.equal(chunks.length, 1);
});

test('applyChunks selects chunks', () => {
	const oldLines = splitLines('one\ntwo\nthree\nfour\n');
	const newLines = splitLines('ONE\ntwo\nthree\nFOUR\nfive\n');
	const chunks = diffLines(oldLines, newLines);
	assert.equal(chunks.length, 2);
	assert.equal(applyChunks(oldLines, newLines, chunks, (_c, i) => i === 0), 'ONE\ntwo\nthree\nfour\n');
	assert.equal(applyChunks(oldLines, newLines, chunks, (_c, i) => i === 1), 'one\ntwo\nthree\nFOUR\nfive\n');
	assert.equal(applyChunks(oldLines, newLines, chunks, () => true), 'ONE\ntwo\nthree\nFOUR\nfive\n');
	assert.equal(applyChunks(oldLines, newLines, chunks, () => false), 'one\ntwo\nthree\nfour\n');
});

test('applyChunks keeps text when no final newline', () => {
	const oldLines = splitLines('a\nb');
	const newLines = splitLines('a\nb\nc');
	const chunks = diffLines(oldLines, newLines);
	assert.equal(applyChunks(oldLines, newLines, chunks, () => false), 'a\nb');
	assert.equal(applyChunks(oldLines, newLines, chunks, () => true), 'a\nb\nc');
});

test('word diff finds changed words', () => {
	const r = diffWords('const value = 1;', 'const result = 2;');
	assert.deepEqual(r.oldRanges.map((x) => 'const value = 1;'.slice(x.start, x.end)), ['value', '1']);
	assert.deepEqual(r.newRanges.map((x) => 'const result = 2;'.slice(x.start, x.end)), ['result', '2']);
});

test('three way merge classifies changes', () => {
	const base = splitLines('a\nb\nc\nd\ne\n');
	const left = splitLines('A\nb\nc\nd\ne\n');
	const right = splitLines('a\nb\nc\nd\nE\n');
	const blocks = computeMerge(base, left, right);
	const changes = blocks.filter((b) => b.type === 'change');
	assert.deepEqual(changes.map((c) => c.type === 'change' && c.kind), ['left', 'right']);
	const merged = autoMerge(base, left, right);
	assert.equal(merged.conflicts, 0);
	assert.equal(merged.text, 'A\nb\nc\nd\nE\n');
});

test('three way merge detects conflicts and identical changes', () => {
	const base = splitLines('a\nb\nc\n');
	const left = splitLines('a\nX\nc\nz\n');
	const right = splitLines('a\nY\nc\nz\n');
	const blocks = computeMerge(base, left, right);
	const kinds = blocks.filter((b) => b.type === 'change').map((b) => b.type === 'change' && b.kind);
	assert.deepEqual(kinds, ['conflict', 'both']);
	const merged = autoMerge(base, left, right);
	assert.equal(merged.conflicts, 1);
	assert.ok(merged.text.includes('<<<<<<<'));
});

test('resolve simple conflicts for a whole file merges word-level conflicts and leaves real ones', () => {
	const base = splitLines('let a = 1;\nlet b = 2;\nend\n');
	const left = splitLines('let A = 1;\nlet b = 2;\nend\n');
	const right = splitLines('let a = 10;\nlet b = 2;\nEND\n');
	assert.equal(resolveSimpleFile(base, left, right), 'let A = 10;\nlet b = 2;\nEND\n');
	assert.equal(resolveSimpleFile(splitLines('x\n'), splitLines('y\n'), splitLines('z\n')), undefined);
});

test('three way merge random consistency', () => {
	const r = rand(7);
	for (let iter = 0; iter < 200; iter++) {
		const base = Array.from({ length: Math.floor(r() * 12) }, () => `l${Math.floor(r() * 6)}\n`);
		const mutate = () => {
			const out: string[] = [];
			for (const l of base) {
				const x = r();
				if (x < 0.15) {
					continue;
				}
				if (x < 0.3) {
					out.push(`m${Math.floor(r() * 3)}\n`);
					continue;
				}
				out.push(l);
				if (x > 0.9) {
					out.push(`i${Math.floor(r() * 3)}\n`);
				}
			}
			return out;
		};
		const left = mutate();
		const right = mutate();
		const blocks = computeMerge(base, left, right);
		let bp = 0;
		let lp = 0;
		let rp = 0;
		for (const b of blocks) {
			assert.equal(b.baseStart, bp);
			assert.equal(b.leftStart, lp);
			assert.equal(b.rightStart, rp);
			if (b.type === 'stable') {
				const n = b.baseEnd - b.baseStart;
				for (let k = 0; k < n; k++) {
					assert.equal(base[bp + k], left[lp + k]);
					assert.equal(base[bp + k], right[rp + k]);
				}
				bp += n;
				lp += n;
				rp += n;
			} else {
				bp = b.baseEnd;
				lp = b.leftEnd;
				rp = b.rightEnd;
			}
		}
		assert.equal(bp, base.length);
		assert.equal(lp, left.length);
		assert.equal(rp, right.length);
		assert.equal(autoMerge(base, left, left).conflicts, 0);
		assert.equal(autoMerge(base, left, base).text, left.join(''));
	}
});

test('resolve simple conflicts on word level', async () => {
	const { resolveSimpleConflict } = await import('../../shared/diff3');
	assert.equal(resolveSimpleConflict('const tax = 0.19;\n', 'const vat = 0.19;\n', 'const tax = 0.07;\n'), 'const vat = 0.07;\n');
	assert.equal(resolveSimpleConflict('a b c\n', 'a X c\n', 'a Y c\n'), undefined);
	assert.equal(resolveSimpleConflict('x\n', 'same\n', 'same\n'), 'same\n');
	assert.equal(resolveSimpleConflict('foo(a, b);\n', 'foo(a, b, c);\n', 'bar(a, b);\n'), 'bar(a, b, c);\n');
});

test('diffLines: "ignore whitespaces and empty lines" drops blank-only changes', () => {
	const oldLines = splitLines('a\n\nb\nc\n');
	const newLines = splitLines('a\nb\n\n\nc  x\n');
	assert.equal(diffLines(oldLines, newLines, { whitespace: 'all' }).length, 2);
	const chunks = diffLines(oldLines, newLines, { whitespace: 'emptyLines' });
	assert.deepEqual(chunks.map((c) => newLines.slice(c.newStart, c.newEnd).join('')), ['c  x\n']);
	assert.deepEqual(diffLines(splitLines('a\nb\n'), splitLines('a\n\nb\n'), { whitespace: 'emptyLines' }), []);
});

test('splitChunks: a modified block of equal size becomes one change per line', () => {
	assert.deepEqual(splitChunks([{ oldStart: 2, oldEnd: 4, newStart: 2, newEnd: 4 }, { oldStart: 6, oldEnd: 7, newStart: 6, newEnd: 8 }]), [
		{ oldStart: 2, oldEnd: 3, newStart: 2, newEnd: 3 },
		{ oldStart: 3, oldEnd: 4, newStart: 3, newEnd: 4 },
		{ oldStart: 6, oldEnd: 7, newStart: 6, newEnd: 8 },
	]);
});

test('diffWords: character highlighting marks single characters', () => {
	const r = diffWords('return "Hello";', 'return "Hallo";', false, true);
	assert.deepEqual(r.oldRanges, [{ start: 9, end: 10 }]);
	assert.deepEqual(r.newRanges, [{ start: 9, end: 10 }]);
	assert.deepEqual(diffWords('a\r\nb', 'a\r\nc', false, true).newRanges, [{ start: 3, end: 4 }]);
});

test('applyChunks: unchanged parts of different length come from the new side', () => {
	const oldLines = splitLines('a\nb\nc\n');
	const newLines = splitLines('a\n\nb\nC\n');
	const chunks = diffLines(oldLines, newLines, { whitespace: 'emptyLines' });
	assert.equal(chunks.length, 1);
	assert.equal(applyChunks(oldLines, newLines, chunks, () => false), 'a\n\nb\nc\n');
	assert.equal(applyChunks(oldLines, newLines, chunks, () => true), 'a\n\nb\nC\n');
});

test('diffLines: "ignore formatting" drops changes that only move line breaks and whitespace', () => {
	const oldLines = splitLines('call(a, b);\nkeep();\nx = 1;\n');
	const newLines = splitLines('call(\n    a,\n    b\n);\nkeep();\nx = 2;\n');
	assert.equal(diffLines(oldLines, newLines, { whitespace: 'all' }).length, 2);
	const chunks = diffLines(oldLines, newLines, { whitespace: 'formatting' });
	assert.deepEqual(chunks.map((c) => newLines.slice(c.newStart, c.newEnd).join('')), ['x = 2;\n']);
});

test('diffLines: "ignore whitespaces and empty lines" drops lines split or joined without other changes', () => {
	const oldLines = splitLines('call(a, b);\nkeep();\nx = 1;\n');
	const newLines = splitLines('call(\n    a,\n    b\n);\nkeep();\nx = 2;\n');
	const chunks = diffLines(oldLines, newLines, { whitespace: 'emptyLines' });
	assert.deepEqual(chunks.map((c) => newLines.slice(c.newStart, c.newEnd).join('')), ['x = 2;\n'], 'the split is ignored');
	assert.deepEqual(diffLines(newLines, oldLines, { whitespace: 'emptyLines' }).map((c) => oldLines.slice(c.newStart, c.newEnd).join('')), ['x = 1;\n'], 'the join is ignored');
	assert.equal(diffLines(splitLines('call(a, b);\n'), splitLines('call(a,\nc);\n'), { whitespace: 'emptyLines' }).length, 1, 'a split with another change stays');
	assert.equal(diffLines(splitLines('a\nb'), splitLines('a\nb\n'), { whitespace: 'emptyLines' }).length, 1, 'a missing newline at the end stays a change');
});

test('diffLines: "ignore imports and formatting" respects whitespace inside string literals', () => {
	const oldLines = splitLines('const s = "a b";\nf( x );\nlet t = \'don\\\'t  stop\';\n');
	const newLines = splitLines('const s = "a  b";\nf(x);\nlet t = \'don\\\'t stop\';\n');
	const chunks = diffLines(oldLines, newLines, { whitespace: 'imports' });
	assert.deepEqual(chunks.map((c) => newLines.slice(c.newStart, c.newEnd).join('')), ['const s = "a  b";\n', "let t = 'don\\'t stop';\n"]);
	assert.deepEqual(diffLines(oldLines, newLines, { whitespace: 'formatting' }), [], 'ignore formatting ignores all whitespace');
	assert.deepEqual(diffLines(splitLines('call("a b", c);\n'), splitLines('call("a b",\n  c);\n'), { whitespace: 'imports' }), [], 'a line split outside the string is ignored');
	assert.deepEqual(diffLines(splitLines("// it's  done\n"), splitLines("// it's done\n"), { whitespace: 'imports' }), [], 'a lone apostrophe is no string');
});

test('ignore imports and formatting skips changes that only touch imports or whitespace', () => {
	const old = splitLines("import { a } from 'a';\nimport b from 'b';\n\nfunction f() {\n  return a + b;\n}\n");
	const now = splitLines("import { a, c } from 'a';\n\nfunction f() {\n    return a + b;\n}\nconst x = 1;\n");
	const chunks = diffLines(old, now, { whitespace: 'imports' });
	assert.equal(chunks.length, 1);
	assert.equal(now.slice(chunks[0].newStart, chunks[0].newEnd).join(''), 'const x = 1;\n');
});

test('applyLines commits selected lines of a chunk only', () => {
	const old = splitLines('a\nb\nc\n');
	const now = splitLines('a\nB\nX\nc\n');
	const chunks = diffLines(old, now);
	assert.equal(chunks.length, 1);
	const key = chunkKey(chunks[0], old, now);
	const excluded = new Set([chunkLineKey(key, '+', 1)]);
	const content = applyLines(old, now, chunks, () => true, (c, side, i) => excluded.has(chunkLineKey(chunkKey(c, old, now), side, i)));
	assert.equal(content, 'a\nB\nc\n', 'the excluded added line X is left out');
	excluded.add(chunkLineKey(key, '-', 0));
	assert.equal(applyLines(old, now, chunks, () => true, (c, side, i) => excluded.has(chunkLineKey(chunkKey(c, old, now), side, i))), 'a\nb\nB\nc\n', 'an excluded removed line stays');
});

test('two-way merge without a base: only the lines that differ are a conflict', () => {
	const left = 'a\nb\nc\n';
	const right = 'a\nB\nc\nd\n';
	const base = twoWayBase(left, right);
	assert.equal(base, 'a\nc\n');
	const merged = autoMerge(splitLines(base), splitLines(left), splitLines(right));
	assert.equal(merged.conflicts, 1, 'b / B is the only conflict');
	assert.ok(merged.text.includes('d\n'), 'a line only on one side is taken over');
	assert.equal(computeMerge(splitLines(''), splitLines(left), splitLines(right)).filter((b) => b.type === 'change' && b.kind === 'conflict').length, 1, 'with an empty base everything is one conflict');
});
