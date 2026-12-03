import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { autosquash } from '../../shared/rebaseTodo';

const c = (hash: string, subject: string) => ({ hash, subject });

test('autosquash: fixup! and squash! commits follow the commit they are meant for', () => {
	const commits = [c('a1', 'Add login'), c('b2', 'Add logout'), c('c3', 'fixup! Add login'), c('d4', 'squash! Add logout'), c('e5', 'Unrelated')];
	const { order, actions } = autosquash(commits);
	assert.deepEqual(order.map((x) => x.hash), ['a1', 'c3', 'b2', 'd4', 'e5']);
	assert.deepEqual(actions, { c3: 'fixup', d4: 'squash' });
});

test('autosquash: subject prefix, hash, nested fixups, amend! and unknown targets', () => {
	const commits = [
		c('1111aaaa', 'Refactor the parser for speed'),
		c('2222bbbb', 'Other'),
		c('3333cccc', 'fixup! Refactor the parser'),
		c('4444dddd', 'fixup! 2222bbbb'),
		c('5555eeee', 'fixup! fixup! Refactor the parser'),
		c('6666ffff', 'amend! Other'),
		c('7777aaaa', 'fixup! Nothing like this'),
	];
	const { order, actions } = autosquash(commits);
	assert.deepEqual(order.map((x) => x.hash), ['1111aaaa', '3333cccc', '5555eeee', '2222bbbb', '4444dddd', '6666ffff', '7777aaaa']);
	assert.deepEqual(actions, { '3333cccc': 'fixup', '4444dddd': 'fixup', '5555eeee': 'fixup', '6666ffff': 'fixup' });
	assert.ok(!('7777aaaa' in actions), 'without a target the commit stays a pick');
});

test('autosquash: a fixup of a later commit is not moved before it', () => {
	const { order, actions } = autosquash([c('a', 'fixup! Later'), c('b', 'Later')]);
	assert.deepEqual(order.map((x) => x.hash), ['a', 'b']);
	assert.deepEqual(actions, {});
});
