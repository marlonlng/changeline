/** Encodings offered by Create Patch (JetBrains: Encoding of the patch file). */
export const PATCH_ENCODINGS = ['UTF-8', 'UTF-8 with BOM', 'UTF-16LE', 'UTF-16BE', 'ISO-8859-1', 'windows-1252'] as const;

export type PatchEncoding = (typeof PATCH_ENCODINGS)[number];

const CP1252: Record<number, number> = {
	0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e,
	0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/** The bytes of a text in one of the patch encodings; characters an 8-bit encoding cannot hold become "?". */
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
		default: {
			const chars = [...text];
			const out = new Uint8Array(chars.length);
			chars.forEach((ch, i) => {
				const c = ch.codePointAt(0)!;
				const mapped = encoding === 'windows-1252' ? (c < 0x80 || (c >= 0xa0 && c <= 0xff) ? c : CP1252[c]) : c <= 0xff ? c : undefined;
				out[i] = mapped ?? 0x3f;
			});
			return out;
		}
	}
}
