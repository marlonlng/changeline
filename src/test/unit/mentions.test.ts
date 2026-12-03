import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { filterMentions, mergeMentions } from '../../shared/mentions';

const users = [
	{ login: 'jdoe', name: 'Lea Mayer' },
	{ login: 'lea', name: 'Lea Schmidt' },
	{ login: 'max', name: 'Max Mustermann' },
	{ login: 'group/frontend', name: 'Frontend' },
	{ login: 'blealb' },
];

test('mentions: matched by username or full name, login prefix first', () => {
	assert.deepEqual(filterMentions(users, 'lea').map((u) => u.login), ['lea', 'jdoe', 'blealb']);
	assert.deepEqual(filterMentions(users, 'Muster').map((u) => u.login), ['max'], 'a word of the name');
	assert.deepEqual(filterMentions(users, 'front').map((u) => u.login), ['group/frontend'], 'groups by name');
	assert.deepEqual(filterMentions(users, '').map((u) => u.login), users.map((u) => u.login));
	assert.equal(filterMentions(users, '', 2).length, 2);
	assert.deepEqual(filterMentions(users, 'zz'), []);
});

test('mentions: merged lists keep the first entry and add missing names', () => {
	assert.deepEqual(mergeMentions([{ login: 'anna' }, { login: 'lea', name: 'Lea' }], [{ login: 'anna', name: 'Anna Berg' }, { login: 'lea', name: 'Other' }, { login: 'max' }]), [
		{ login: 'anna', name: 'Anna Berg' },
		{ login: 'lea', name: 'Lea' },
		{ login: 'max' },
	]);
});
