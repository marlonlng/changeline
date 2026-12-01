import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { encodeText } from '../../shared/encoding';

test('encodeText writes the patch encodings', () => {
	const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
	assert.equal(hex(encodeText('Aä€', 'UTF-8')), '41c3a4e282ac');
	assert.equal(hex(encodeText('A', 'UTF-8 with BOM')), 'efbbbf41');
	assert.equal(hex(encodeText('Aä', 'UTF-16LE')), '4100e400');
	assert.equal(hex(encodeText('Aä', 'UTF-16BE')), '004100e4');
	assert.equal(hex(encodeText('Aä€', 'ISO-8859-1')), '41e43f');
	assert.equal(hex(encodeText('Aä€', 'windows-1252')), '41e480');
	assert.equal(hex(encodeText('😀', 'windows-1252')), '3f');
});

test('encodeText writes the double-byte and other 8-bit encodings', () => {
	const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
	assert.equal(hex(encodeText('Aあ', 'Shift_JIS')), '4182a0');
	assert.equal(hex(encodeText('ｱ', 'Shift_JIS')), 'b1');
	assert.equal(hex(encodeText('あ', 'EUC-JP')), 'a4a2');
	assert.equal(hex(encodeText('中', 'GBK')), 'd6d0');
	assert.equal(hex(encodeText('中', 'Big5')), 'a4a4');
	assert.equal(hex(encodeText('한', 'EUC-KR')), 'c7d1');
	assert.equal(hex(encodeText('Ж', 'windows-1251')), 'c6');
	assert.equal(hex(encodeText('Ж', 'KOI8-R')), 'f6');
	assert.equal(hex(encodeText('€', 'ISO-8859-15')), 'a4');
	assert.equal(hex(encodeText('ő', 'ISO-8859-2')), 'f5');
	assert.equal(hex(encodeText('中', 'windows-1250')), '3f');
});
