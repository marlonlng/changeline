import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { compareZips, isZip, zipEntries } from '../../shared/zip';

/** A stored zip with the given entries (CRC values are only read back, so any number will do). */
function makeZip(entries: { name: string; crc: number; size: number }[]): Uint8Array {
	const parts: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const e of entries) {
		const name = Buffer.from(e.name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt32LE(e.crc, 14);
		local.writeUInt32LE(e.size, 18);
		local.writeUInt32LE(e.size, 22);
		local.writeUInt16LE(name.length, 26);
		const data = Buffer.alloc(e.size);
		parts.push(local, name, data);
		const head = Buffer.alloc(46);
		head.writeUInt32LE(0x02014b50, 0);
		head.writeUInt32LE(e.crc, 16);
		head.writeUInt32LE(e.size, 20);
		head.writeUInt32LE(e.size, 24);
		head.writeUInt16LE(name.length, 28);
		head.writeUInt32LE(offset, 42);
		central.push(head, name);
		offset += 30 + name.length + e.size;
	}
	const dir = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(dir.length, 12);
	end.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...parts, dir, end]));
}

test('zipEntries reads the central directory and compareZips classifies the entries', () => {
	const a = makeZip([{ name: 'META-INF/', crc: 0, size: 0 }, { name: 'a.class', crc: 1, size: 3 }, { name: 'b.class', crc: 2, size: 4 }, { name: 'gone.txt', crc: 3, size: 1 }]);
	const b = makeZip([{ name: 'a.class', crc: 1, size: 3 }, { name: 'b.class', crc: 9, size: 4 }, { name: 'new.txt', crc: 4, size: 2 }]);
	assert.ok(isZip(a) && !isZip(new Uint8Array([1, 2, 3, 4])));
	assert.deepEqual(zipEntries(a).map((e) => e.name), ['a.class', 'b.class', 'gone.txt'], 'folders are left out');
	assert.deepEqual(
		compareZips(zipEntries(a), zipEntries(b)).map((e) => [e.name, e.state]),
		[['a.class', 'equal'], ['b.class', 'different'], ['gone.txt', 'left'], ['new.txt', 'right']],
	);
});
