import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { compareListings, defaultOp, mirrorOp, pathFilter, sameText, sameTextContent, syncOpsFor } from '../../shared/dirDiff';
import { decodeText } from '../../shared/encoding';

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

test('pathFilter: wildcards, negation, and, or', () => {
	const paths = ['src/a.ts', 'src/b.js', 'test/a.test.ts', 'README.md'];
	const pick = (e: string) => paths.filter(pathFilter(e));
	assert.deepEqual(pick(''), paths);
	assert.deepEqual(pick('*.ts'), ['src/a.ts', 'test/a.test.ts']);
	assert.deepEqual(pick('!*.ts'), ['src/b.js', 'README.md']);
	assert.deepEqual(pick('*.ts & !*.test.ts'), ['src/a.ts']);
	assert.deepEqual(pick('*.js | readme'), ['src/b.js', 'README.md']);
	assert.deepEqual(pick('src/a?ts'), ['src/a.ts']);
	assert.deepEqual(pick('src & !b'), ['src/a.ts']);
});

test('mirrorOp makes one side a copy of the other', () => {
	assert.deepEqual((['left', 'right', 'different', 'equal'] as const).map((s) => mirrorOp(s, 'right')), ['copyRight', 'delete', 'copyRight', 'none']);
	assert.deepEqual((['left', 'right', 'different', 'equal'] as const).map((s) => mirrorOp(s, 'left')), ['delete', 'copyLeft', 'copyLeft', 'none']);
});

test('syncOpsFor offers Delete only for files on one side', () => {
	assert.deepEqual(syncOpsFor('left'), ['copyRight', 'delete', 'none']);
	assert.deepEqual(syncOpsFor('right'), ['copyLeft', 'delete', 'none']);
	assert.deepEqual(syncOpsFor('different'), ['copyRight', 'copyLeft', 'none']);
});

test('compare by text decodes UTF-16 and UTF-8 byte order marks and the configured encoding', () => {
	const utf8 = Buffer.from('Grüße\nzwei\n', 'utf8');
	const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Grüße\r\nzwei\r\n', 'utf16le')]);
	const utf16be = Buffer.from(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Grüße\nzwei\n', 'utf16le').swap16()]));
	const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]);
	const latin1 = Buffer.from('Grüße\nzwei\n', 'latin1');
	assert.equal(decodeText(utf16be), 'Grüße\nzwei\n');
	assert.ok(sameTextContent(utf8, utf16le), 'UTF-16LE with BOM and CRLF');
	assert.ok(sameTextContent(utf8, utf16be), 'UTF-16BE with BOM');
	assert.ok(sameTextContent(bom, utf8), 'UTF-8 with BOM');
	assert.ok(!sameTextContent(utf8, latin1), 'Latin-1 bytes read as UTF-8 differ');
	assert.ok(sameTextContent(latin1, Buffer.from('Grüße\nzwei\n', 'latin1'), 'iso88591'));
	assert.equal(decodeText(latin1, 'windows1252'), 'Grüße\nzwei\n', 'files.encoding is used without a byte order mark');
	assert.ok(sameTextContent(bom, latin1, 'iso88591'), 'a byte order mark wins over files.encoding');
	assert.ok(!sameTextContent(utf8, Buffer.from('Grüsse\nzwei\n', 'utf8')));
});
