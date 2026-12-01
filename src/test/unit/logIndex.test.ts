import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { IndexedCommit, LogIndexData, parseIndexLog } from '../../shared/logIndex';

const c = (hash: string, parents: string[], time: number, subject: string, author = 'Anna'): IndexedCommit => ({
	hash, parents, author, authorEmail: `${author.toLowerCase()}@x`, authorDate: time, committer: author, committerEmail: '', commitDate: time, subject, message: `${subject}\n\nbody of ${hash}\n`,
});

test('parseIndexLog reads the records of the index format', () => {
	const out = 'aaa\x1fbbb ccc\x1fAnna\x1fa@x\x1f10\x1fAnna\x1fa@x\x1f11\x1fSubject\x1fSubject\n\nBody\n\x1e\nbbb\x1f\x1fLea\x1fl@x\x1f5\x1fLea\x1fl@x\x1f6\x1fRoot\x1fRoot\n\x1e';
	const [a, b] = parseIndexLog(out);
	assert.deepEqual([a.hash, a.parents, a.commitDate, a.message], ['aaa', ['bbb', 'ccc'], 11, 'Subject\n\nBody\n']);
	assert.deepEqual([b.hash, b.parents, b.author], ['bbb', [], 'Lea']);
});

test('LogIndexData filters like git log and keeps the graph of the matching commits', () => {
	const index = new LogIndexData();
	index.add([
		c('a', [], 1, 'root fix'),
		c('b', ['a'], 2, 'feature start', 'Lea'),
		c('c', ['b'], 3, 'feature fix'),
		c('d', ['a'], 4, 'other work', 'Lea'),
		c('e', ['c', 'd'], 5, 'merge fix'),
	]);
	const fixes = index.filter({ text: 'FIX' });
	assert.deepEqual(fixes.map((x) => x.hash), ['e', 'c', 'a'], 'newest first, case-insensitive');
	assert.deepEqual(index.filter({ text: 'FIX', matchCase: true }).map((x) => x.hash), []);
	assert.deepEqual(index.filter({ text: '^feature', regex: true }).map((x) => x.hash), ['c', 'b']);
	assert.deepEqual(index.filter({ users: ['lea'] }).map((x) => x.hash), ['d', 'b']);
	assert.deepEqual(index.filter({ since: 3, until: 4 }).map((x) => x.hash), ['d', 'c']);
	assert.deepEqual(index.filter({ reachableFrom: ['c'] }).map((x) => x.hash), ['c', 'b', 'a'], 'branch filter by reachability');
	assert.deepEqual(index.filter({ noMerges: true, text: 'fix' }).map((x) => x.hash), ['c', 'a']);
	const parents = index.visibleParents(fixes);
	assert.deepEqual(parents.get('e'), ['c', 'a'], 'through the hidden commit d to its matching ancestor');
	assert.deepEqual(parents.get('c'), ['a'], 'through the hidden commit b');
	assert.deepEqual(parents.get('a'), []);
	assert.deepEqual(index.search('feat', 10).map((x) => x.hash), ['c', 'b']);
	assert.ok(index.search('d', 10).some((x) => x.hash === 'd'), 'hash prefix');
});

test('LogIndexData orders like git --date-order: children before parents when the dates are equal', () => {
	const index = new LogIndexData();
	index.add([c('m', ['p1', 'p2'], 10, 'merge'), c('p2', ['base'], 10, 'theirs'), c('p1', ['base'], 10, 'ours'), c('base', [], 5, 'base')]);
	assert.deepEqual(index.filter({}).map((x) => x.hash), ['m', 'p2', 'p1', 'base']);
	const reversed = new LogIndexData();
	reversed.add([c('base', [], 5, 'base'), c('p1', ['base'], 10, 'ours'), c('m', ['p1'], 10, 'merge')]);
	assert.deepEqual(reversed.filter({}).map((x) => x.hash), ['m', 'p1', 'base'], 'a parent never comes before its child');
});
