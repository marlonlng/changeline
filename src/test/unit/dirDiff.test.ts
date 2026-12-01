import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { compareListings } from '../../shared/dirDiff';

test('compareListings sorts files into left only, right only, different and equal', () => {
	const left = new Map([['a.txt', { size: 1, time: 1 }], ['b.txt', { size: 2, time: 1 }], ['c.txt', { size: 3, time: 1 }]]);
	const right = new Map([['b.txt', { size: 2, time: 2 }], ['c.txt', { size: 4, time: 2 }], ['d.txt', { size: 1, time: 2 }]]);
	assert.deepEqual(
		compareListings(left, right, (p) => p === 'b.txt').map((e) => [e.path, e.state]),
		[['a.txt', 'left'], ['b.txt', 'equal'], ['c.txt', 'different'], ['d.txt', 'right']],
	);
});
