import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { parseShortlogAuthors } from '../../git/parsers';
import { issueReference } from '../../shared/issueLinks';
import { IndexedCommit, LogIndexData } from '../../shared/logIndex';
import { restrictRange } from '../../shared/revisions';

const c = (hash: string, parents: string[], time: number, author: string): IndexedCommit => ({
	hash, parents, author, authorEmail: `${author.toLowerCase()}@x`, authorDate: time, committer: author, committerEmail: '', commitDate: time, subject: hash, message: hash,
});

test('user filter: all authors of the index, the most active first, and of the shortlog', () => {
	const index = new LogIndexData();
	index.add([c('c', ['b'], 3, 'Lea'), c('b', ['a'], 2, 'Anna'), c('a', [], 1, 'Lea')]);
	assert.deepEqual(index.authors(), ['Lea', 'Anna']);
	assert.deepEqual(parseShortlogAuthors('    12\tLea Example <lea@x>\n     3\tAnna <anna@x>\n     1\tLea Example <other@x>\n'), ['Lea Example', 'Anna']);
	assert.deepEqual(parseShortlogAuthors(''), []);
});

test('Update Info branch filter: the range restricted to the commits reachable from a branch', async () => {
	const bases: Record<string, string[]> = { 'after|side': ['m1'], 'after|main': ['after'], 'after|gone': [] };
	const mergeBases = async (a: string, b: string) => bases[`${a}|${b}`] ?? [];
	assert.deepEqual(await restrictRange(['before..after'], ['side'], mergeBases), ['m1', '^before']);
	assert.deepEqual(await restrictRange(['before..after'], ['main', 'side'], mergeBases), ['after', 'm1', '^before']);
	assert.equal(await restrictRange(['before..after'], ['gone'], mergeBases), undefined);
	assert.deepEqual(await restrictRange(['after', '^x'], ['side'], mergeBases), ['m1', '^x']);
});

test('issue preview: the issue or request an issue link of the hosting points to', () => {
	assert.deepEqual(issueReference('https://github.com/acme/site/issues/12', 'https://github.com/acme/site'), { kind: 'issue', number: 12 });
	assert.deepEqual(issueReference('https://github.com/Acme/Site/pull/7#x', 'https://github.com/acme/site/'), { kind: 'pull', number: 7 });
	assert.deepEqual(issueReference('https://gitlab.com/g/p/-/merge_requests/3', 'https://gitlab.com/g/p'), { kind: 'mergeRequest', number: 3 });
	assert.deepEqual(issueReference('https://gitlab.com/g/p/-/issues/5', 'https://gitlab.com/g/p'), { kind: 'issue', number: 5 });
	assert.equal(issueReference('https://jira.example/browse/ABC-1', 'https://github.com/acme/site'), undefined);
	assert.equal(issueReference('https://github.com/acme/site-other/issues/1', 'https://github.com/acme/site'), undefined);
});

test('console buffer keeps the last lines written to the Git console', async () => {
	const { ConsoleBuffer } = await import('../../shared/consoleBuffer');
	const b = new ConsoleBuffer(3);
	b.append('one');
	b.append('two\nthree');
	assert.equal(b.text(), 'one\ntwo\nthree');
	b.append('four');
	assert.equal(b.text(), 'two\nthree\nfour');
	assert.equal(b.size, 3);
});
