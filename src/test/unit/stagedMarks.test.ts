import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { stagedMarks, unstageAt, whitespaceOnlyLines } from '../../shared/stagedMarks';

test('stagedMarks: staged lines in working copy coordinates, lines changed again are left out', () => {
	const head = 'a\nb\nc\nd\n';
	const index = 'a\nB\nc\nd\nnew\n';
	assert.deepEqual(stagedMarks(head, index, index), { added: [4], modified: [1], deleted: [] });
	assert.deepEqual(stagedMarks(head, index, 'top\na\nB\nc\nd\nnew\n'), { added: [5], modified: [2], deleted: [] }, 'shifted by an unstaged line above');
	assert.deepEqual(stagedMarks(head, index, 'a\nBB\nc\nd\nnew\n'), { added: [4], modified: [], deleted: [] }, 'a staged line changed again shows as unstaged');
	assert.deepEqual(stagedMarks(head, 'a\nc\nd\n', 'a\nc\nd\n'), { added: [], modified: [], deleted: [0] }, 'a staged deletion marks the line above');
	assert.deepEqual(stagedMarks(head, head, 'x\n'), { added: [], modified: [], deleted: [] }, 'nothing staged');
});

test('whitespaceOnlyLines: changes that only touch whitespace', () => {
	assert.deepEqual(whitespaceOnlyLines('a\nb\nc\n', 'a\n  b\nC\n'), [1]);
	assert.deepEqual(whitespaceOnlyLines('x = 1\ny\n', 'x=1\ny\n'), [0]);
	assert.deepEqual(whitespaceOnlyLines('a\n', 'a\n\n'), [], 'an added empty line is a change, not a whitespace-only modification');
});

test('unstageAt removes the staged change at a line from the index', () => {
	const head = 'a\nb\nc\nd\n';
	const index = 'a\nB\nc\nd\nnew\n';
	assert.equal(unstageAt(head, index, 'top\n' + index, 2), 'a\nb\nc\nd\nnew\n', 'the modified line goes back, the added line stays staged');
	assert.equal(unstageAt(head, index, index, 4), 'a\nB\nc\nd\n');
	assert.equal(unstageAt(head, index, index, 0), undefined, 'no staged change at the line');
});
