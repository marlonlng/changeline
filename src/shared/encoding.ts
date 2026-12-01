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
