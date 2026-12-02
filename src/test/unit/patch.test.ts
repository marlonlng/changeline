import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { filterPatch, formatPatchInfo, isPatch, patchFiles, rebasePatch, reversePatch, rewritePatchPaths } from '../../shared/patch';

const formatPatch = [
	'From 0123456789abcdef0123456789abcdef01234567 Mon Sep 17 00:00:00 2001',
	'From: Jane Doe <jane@example.com>',
	'Date: Mon, 1 Dec 2026 10:00:00 +0100',
	'Subject: [PATCH 1/2] Fixed the parser for very long',
	' subject lines',
	'',
	'The body explains',
	'the change.',
	'---',
	' a.txt | 2 +-',
	'',
	'diff --git a/a.txt b/a.txt',
	'--- a/a.txt',
	'+++ b/a.txt',
	'@@ -1 +1 @@',
	'-one',
	'+ONE',
	'',
].join('\n');

test('formatPatchInfo reads subject, body and author of git format-patch output', () => {
	assert.deepEqual(formatPatchInfo(formatPatch), { message: 'Fixed the parser for very long subject lines\n\nThe body explains\nthe change.', author: 'Jane Doe <jane@example.com>' });
	assert.equal(formatPatchInfo('diff --git a/a b/a\n'), undefined);
});

test('isPatch and patchFiles recognise git and plain unified diffs', () => {
	assert.equal(isPatch(formatPatch), true);
	assert.deepEqual(patchFiles(formatPatch), ['a.txt']);
	const plain = '--- old/x.c\t2026\n+++ new/x.c\t2026\n@@ -1 +1 @@\n-a\n+b\n';
	assert.equal(isPatch(plain), true);
	assert.deepEqual(patchFiles(plain), ['new/x.c']);
	assert.equal(isPatch('just some text'), false);
});

test('reversePatch swaps sides, hunks and file modes', () => {
	const patch = ['diff --git a/a.txt b/a.txt', 'index 1111111..2222222 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', ' keep', '-old', '+new', 'diff --git a/n.txt b/n.txt', 'new file mode 100644', '--- /dev/null', '+++ b/n.txt', '@@ -0,0 +1 @@', '+--- added', ''].join('\n');
	assert.equal(
		reversePatch(patch),
		['diff --git a/a.txt b/a.txt', 'index 2222222..1111111 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', ' keep', '+old', '-new', 'diff --git a/n.txt b/n.txt', 'deleted file mode 100644', '--- a/n.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '---- added', ''].join('\n'),
	);
});

test('rebasePatch adds or strips a leading folder', () => {
	const patch = 'diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n';
	assert.equal(rebasePatch(patch, 'repo/', ''), 'diff --git a/repo/src/x.ts b/repo/src/x.ts\n--- a/repo/src/x.ts\n+++ b/repo/src/x.ts\n');
	assert.equal(rebasePatch(patch, '', 'src/'), 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n');
});

test('filterPatch keeps the sections of the given files', () => {
	const patch = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+A\ndiff --git a/old.txt b/new.txt\nsimilarity index 90%\nrename from old.txt\nrename to new.txt\ndiff --git a/c.txt b/c.txt\n--- a/c.txt\n+++ b/c.txt\n@@ -1 +1 @@\n-c\n+C\n';
	assert.deepEqual(patchFiles(filterPatch(patch, ['a.txt', 'new.txt'])), ['a.txt', 'new.txt']);
	assert.equal(filterPatch(patch, ['c.txt']), 'diff --git a/c.txt b/c.txt\n--- a/c.txt\n+++ b/c.txt\n@@ -1 +1 @@\n-c\n+C\n');
	assert.equal(filterPatch(patch, ['x.txt']), '');
});

test('rewritePatchPaths maps the files of git and plain patches', () => {
	const git = 'diff --git a/src/a.txt b/src/a.txt\nindex 1..2 100644\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/old.txt b/new.txt\nsimilarity index 90%\nrename from old.txt\nrename to new.txt\n--- a/old.txt\n+++ b/new.txt\n@@ -1 +1 @@\n-x\n+y\n--- /dev/null\n';
	const out = rewritePatchPaths(git, (p) => (p === 'src/a.txt' ? 'lib/b.txt' : `moved/${p}`));
	assert.deepEqual(patchFiles(out), ['lib/b.txt', 'moved/new.txt']);
	assert.match(out, /^--- a\/lib\/b\.txt$/m);
	assert.match(out, /^\+\+\+ b\/lib\/b\.txt$/m);
	assert.match(out, /^rename from moved\/old\.txt$/m);
	assert.match(out, /^-a$/m, 'content lines stay');
	assert.match(out, /^--- \/dev\/null$/m);
	const plain = '--- one.txt\t2026-01-01\n+++ one.txt\t2026-01-02\n@@ -1 +1 @@\n-1\n+2\n';
	assert.equal(rewritePatchPaths(plain, (p) => `dir/${p}`), '--- a/dir/one.txt\t2026-01-01\n+++ b/dir/one.txt\t2026-01-02\n@@ -1 +1 @@\n-1\n+2\n');
});
