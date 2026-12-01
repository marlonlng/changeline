import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { compareListings, defaultOp, sameText } from '../../shared/dirDiff';

test('compareListings sorts files into left only, right only, different and equal', () => {
	const left = new Map([['a.txt', { size: 1, time: 1 }], ['b.txt', { size: 2, time: 1 }], ['c.txt', { size: 3, time: 1 }]]);
	const right = new Map([['b.txt', { size: 2, time: 2 }], ['c.txt', { size: 4, time: 2 }], ['d.txt', { size: 1, time: 2 }]]);
	assert.deepEqual(
		compareListings(left, right, (p) => p === 'b.txt').map((e) => [e.path, e.state]),
		[['a.txt', 'left'], ['b.txt', 'equal'], ['c.txt', 'different'], ['d.txt', 'right']],
	);
});

test('sameText ignores the byte order mark and line separators; defaultOp copies one-sided files', () => {
	assert.equal(sameText('﻿a\r\nb\r\n', 'a\nb\n'), true);
	assert.equal(sameText('a\nb\n', 'a\nc\n'), false);
	assert.deepEqual((['left', 'right', 'different', 'equal'] as const).map(defaultOp), ['copyRight', 'copyLeft', 'none', 'none']);
});

test('compareListings without size check leaves equality to the comparison', () => {
	const left = new Map([['a.txt', { size: 4, time: 0 }]]);
	const right = new Map([['a.txt', { size: 5, time: 0 }]]);
	assert.equal(compareListings(left, right, () => true)[0].state, 'different');
	assert.equal(compareListings(left, right, () => true, false)[0].state, 'equal');
});
