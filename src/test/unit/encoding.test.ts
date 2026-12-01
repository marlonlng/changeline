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
