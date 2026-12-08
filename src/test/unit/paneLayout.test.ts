import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitPanes } from '../../shared/paneLayout';

test('fitPanes keeps the wanted widths when the commit list has room', () => {
	assert.deepEqual(fitPanes(1400, { branches: 200, details: 340, preview: 500 }), { branches: 200, details: 340, preview: 500 });
});

test('fitPanes narrows the diff preview first, then the details and the branches down to their minimum', () => {
	assert.deepEqual(fitPanes(1050, { branches: 200, details: 300, preview: 400 }), { branches: 200, details: 300, preview: 250 });
	assert.deepEqual(fitPanes(900, { branches: 200, details: 300, preview: 400 }), { branches: 180, details: 180, preview: 240 });
	assert.deepEqual(fitPanes(700, { branches: 200, details: 300, preview: 0 }), { branches: 200, details: 200, preview: 0 });
	assert.deepEqual(fitPanes(500, { branches: 200, details: 300, preview: 0 }), { branches: 120, details: 180, preview: 0 });
});

test('fitPanes moves the diff preview below the commits when the minimum widths do not fit', () => {
	assert.deepEqual(fitPanes(800, { branches: 200, details: 300, preview: 400 }), { branches: 120, details: 180, preview: 0 });
});
