/** Encodings offered by Create Patch (JetBrains: Encoding of the patch file), with the WHATWG label they are built from. */
export const PATCH_ENCODINGS = [
	'UTF-8',
	'UTF-8 with BOM',
	'UTF-16LE',
	'UTF-16BE',
	'ISO-8859-1',
	'ISO-8859-2',
	'ISO-8859-5',
	'ISO-8859-7',
	'ISO-8859-15',
	'windows-1250',
	'windows-1251',
	'windows-1252',
	'windows-1253',
	'windows-1254',
	'windows-1257',
	'KOI8-R',
	'KOI8-U',
	'macintosh',
	'Shift_JIS',
	'EUC-JP',
	'GBK',
	'Big5',
	'EUC-KR',
] as const;

export type PatchEncoding = (typeof PATCH_ENCODINGS)[number];

/** Byte ranges of the lead and trail bytes of the double-byte encodings, decoded pair by pair to build the encoder. */
const DOUBLE_BYTE: Record<string, { lead: [number, number][]; trail: [number, number][] }> = {
	shift_jis: { lead: [[0x81, 0x9f], [0xe0, 0xfc]], trail: [[0x40, 0x7e], [0x80, 0xfc]] },
	'euc-jp': { lead: [[0x8e, 0x8e], [0xa1, 0xfe]], trail: [[0xa1, 0xfe]] },
	gbk: { lead: [[0x81, 0xfe]], trail: [[0x40, 0x7e], [0x80, 0xfe]] },
	big5: { lead: [[0x81, 0xfe]], trail: [[0x40, 0x7e], [0xa1, 0xfe]] },
	'euc-kr': { lead: [[0x81, 0xfe]], trail: [[0x41, 0x5a], [0x61, 0x7a], [0x81, 0xfe]] },
};

const tables = new Map<string, Map<number, number[]>>();

/** Code point → bytes of a legacy encoding, derived from the decoder of the platform (no conversion library needed). */
function table(label: string): Map<number, number[]> {
	let map = tables.get(label);
	if (map) {
		return map;
	}
	map = new Map();
	const decoder = new TextDecoder(label, { fatal: true });
	const add = (bytes: number[]) => {
		try {
			const text = decoder.decode(new Uint8Array(bytes));
			const cp = text.codePointAt(0);
			if (cp !== undefined && [...text].length === 1 && !map!.has(cp)) {
				map!.set(cp, bytes);
			}
		} catch {
		}
	};
	for (let b = 0; b <= 0xff; b++) {
		add([b]);
	}
	const db = DOUBLE_BYTE[label];
	for (const [l0, l1] of db?.lead ?? []) {
		for (let lead = l0; lead <= l1; lead++) {
			for (const [t0, t1] of db!.trail) {
				for (let trail = t0; trail <= t1; trail++) {
					add([lead, trail]);
				}
			}
		}
	}
	tables.set(label, map);
	return map;
}

/** The bytes of a text in one of the patch encodings; characters the encoding cannot hold become "?". */
export function encodeText(text: string, encoding: PatchEncoding): Uint8Array {
	switch (encoding) {
		case 'UTF-8':
			return new TextEncoder().encode(text);
		case 'UTF-8 with BOM': {
			const body = new TextEncoder().encode(text);
			const out = new Uint8Array(body.length + 3);
			out.set([0xef, 0xbb, 0xbf]);
			out.set(body, 3);
			return out;
		}
		case 'UTF-16LE':
		case 'UTF-16BE': {
			const out = new Uint8Array(text.length * 2);
			for (let i = 0; i < text.length; i++) {
				const c = text.charCodeAt(i);
				const [hi, lo] = [c >> 8, c & 0xff];
				out[i * 2] = encoding === 'UTF-16LE' ? lo : hi;
				out[i * 2 + 1] = encoding === 'UTF-16LE' ? hi : lo;
			}
			return out;
		}
		case 'ISO-8859-1':
			return Uint8Array.from([...text].map((ch) => (ch.codePointAt(0)! <= 0xff ? ch.codePointAt(0)! : 0x3f)));
		default: {
			const map = table(encoding.toLowerCase());
			const out: number[] = [];
			for (const ch of text) {
				out.push(...(map.get(ch.codePointAt(0)!) ?? [0x3f]));
			}
			return Uint8Array.from(out);
		}
	}
}

/** The WHATWG label of a VS Code encoding id (`files.encoding`, e.g. `windows1252`, `iso88591`, `shiftjis`). */
export function encodingLabel(id: string): string {
	const e = id.toLowerCase().replace(/[^a-z0-9]/g, '');
	const fixed: Record<string, string> = { utf8: 'utf-8', utf8bom: 'utf-8', utf16le: 'utf-16le', utf16be: 'utf-16be', macroman: 'macintosh', koi8r: 'koi8-r', koi8u: 'koi8-u', koi8ru: 'koi8-u', shiftjis: 'shift_jis', eucjp: 'euc-jp', euckr: 'euc-kr', gb2312: 'gbk', cp950: 'big5', big5hkscs: 'big5', cp866: 'ibm866' };
	if (fixed[e]) {
		return fixed[e];
	}
	const windows = /^windows(\d+)$/.exec(e);
	if (windows) {
		return `windows-${windows[1]}`;
	}
	const iso = /^iso8859(\d+)$/.exec(e);
	return iso ? `iso-8859-${iso[1]}` : e;
}

/**
 * Decodes the bytes of a text file like an editor: a byte order mark selects UTF-8, UTF-16LE or UTF-16BE, otherwise
 * the encoding given by its VS Code id (`files.encoding`) is used, falling back to UTF-8 for unknown ids.
 */
export function decodeText(bytes: Uint8Array, encoding = 'utf8'): string {
	const utf16 = (body: Uint8Array, bigEndian: boolean) => {
		const ordered = new Uint8Array(body.length - (body.length % 2));
		for (let i = 0; i + 1 < body.length; i += 2) {
			ordered[i] = bigEndian ? body[i + 1] : body[i];
			ordered[i + 1] = bigEndian ? body[i] : body[i + 1];
		}
		return new TextDecoder('utf-16le').decode(ordered);
	};
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return new TextDecoder('utf-8').decode(bytes.subarray(3));
	}
	if (bytes[0] === 0xff && bytes[1] === 0xfe) {
		return utf16(bytes.subarray(2), false);
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		return utf16(bytes.subarray(2), true);
	}
	const label = encodingLabel(encoding);
	if (label === 'utf-16le' || label === 'utf-16be') {
		return utf16(bytes, label === 'utf-16be');
	}
	try {
		return new TextDecoder(label).decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}
