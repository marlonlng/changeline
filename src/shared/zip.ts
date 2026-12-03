export interface ZipEntry {
	name: string;
	crc: number;
	size: number;
}

/** Whether the bytes start like a zip archive (also .jar, .war, .apk, .docx and similar). */
export function isZip(buf: Uint8Array): boolean {
	return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 3 || buf[2] === 5) && (buf[3] === 4 || buf[3] === 6);
}

/** The entries of a zip archive from its central directory: name, CRC-32 and size, without unpacking anything. */
export function zipEntries(buf: Uint8Array): ZipEntry[] {
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	let eocd = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
		if (view.getUint32(i, true) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) {
		return [];
	}
	const count = view.getUint16(eocd + 10, true);
	let at = view.getUint32(eocd + 16, true);
	const decoder = new TextDecoder();
	const out: ZipEntry[] = [];
	for (let n = 0; n < count && at + 46 <= buf.length && view.getUint32(at, true) === 0x02014b50; n++) {
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const commentLength = view.getUint16(at + 32, true);
		const name = decoder.decode(buf.subarray(at + 46, at + 46 + nameLength));
		if (!name.endsWith('/')) {
			out.push({ name, crc: view.getUint32(at + 16, true), size: view.getUint32(at + 24, true) });
		}
		at += 46 + nameLength + extraLength + commentLength;
	}
	return out;
}

/** The entries of two archives as left only, right only, different or equal, sorted by name (JetBrains' archive diff). */
export function compareZips(left: ZipEntry[], right: ZipEntry[]): { name: string; state: 'left' | 'right' | 'different' | 'equal'; leftSize?: number; rightSize?: number }[] {
	const l = new Map(left.map((e) => [e.name, e]));
	const r = new Map(right.map((e) => [e.name, e]));
	return [...new Set([...l.keys(), ...r.keys()])].sort().map((name) => {
		const a = l.get(name);
		const b = r.get(name);
		const state = !b ? 'left' : !a ? 'right' : a.crc === b.crc && a.size === b.size ? 'equal' : 'different';
		return { name, state, leftSize: a?.size, rightSize: b?.size };
	});
}
