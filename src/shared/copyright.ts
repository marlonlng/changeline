export interface CommentStyle {
	line?: string;
	block?: [string, string, string];
}

const C_LIKE: CommentStyle = { line: '//', block: ['/*', ' * ', ' */'] };
const HASH: CommentStyle = { line: '#' };
const DASHES: CommentStyle = { line: '--' };
const MARKUP: CommentStyle = { block: ['<!--', '  ', '-->'] };
const CSS: CommentStyle = { block: ['/*', ' * ', ' */'] };

const STYLES: Record<string, CommentStyle> = {
	js: C_LIKE, jsx: C_LIKE, mjs: C_LIKE, cjs: C_LIKE, ts: C_LIKE, tsx: C_LIKE, mts: C_LIKE, cts: C_LIKE,
	java: C_LIKE, kt: C_LIKE, kts: C_LIKE, scala: C_LIKE, groovy: C_LIKE, gradle: C_LIKE,
	c: C_LIKE, h: C_LIKE, cc: C_LIKE, cpp: C_LIKE, cxx: C_LIKE, hpp: C_LIKE, m: C_LIKE, mm: C_LIKE,
	cs: C_LIKE, go: C_LIKE, rs: C_LIKE, swift: C_LIKE, dart: C_LIKE, php: C_LIKE, scss: C_LIKE, less: C_LIKE,
	css: CSS,
	py: HASH, rb: HASH, sh: HASH, bash: HASH, zsh: HASH, pl: HASH, pm: HASH, r: HASH, yaml: HASH, yml: HASH, toml: HASH, ps1: HASH, properties: HASH, cmake: HASH,
	sql: DASHES, lua: DASHES, hs: DASHES,
	html: MARKUP, htm: MARKUP, xhtml: MARKUP, xml: MARKUP, vue: MARKUP, svelte: MARKUP, svg: MARKUP,
};
const NAMES: Record<string, CommentStyle> = { dockerfile: HASH, makefile: HASH, gemfile: HASH, rakefile: HASH };

/** The comment syntax a copyright notice gets in a file, by its name; undefined for files without a known syntax. */
export function commentStyle(fileName: string): CommentStyle | undefined {
	const base = fileName.slice(fileName.lastIndexOf('/') + 1).toLowerCase();
	const dot = base.lastIndexOf('.');
	return NAMES[base] ?? (dot > 0 ? STYLES[base.slice(dot + 1)] : undefined);
}

/**
 * The notice text of the template: `$year` is the current year, `$years` the range from the first year of the
 * notice the file had (or just the current year), like JetBrains' `$originalComment.match(...)$today.year`.
 */
export function renderNotice(template: string, year: number, previous?: string): string {
	const first = previous ? Math.min(...[...previous.matchAll(/\b(19|20)\d{2}\b/g)].map((m) => Number(m[0])), year) : year;
	return template.replace(/\$years\b/g, first < year ? `${first}-${year}` : String(year)).replace(/\$(year|today\.year)\b/g, String(year));
}

function asComment(text: string, style: CommentStyle, eol: string): string {
	const lines = text.split(/\r?\n/);
	if (style.block) {
		const [open, prefix, close] = style.block;
		return [open, ...lines.map((l) => (prefix + l).trimEnd()), close].join(eol) + eol;
	}
	return lines.map((l) => (l ? `${style.line} ${l}` : style.line)).join(eol) + eol;
}

/** Lines at the top of a file that must stay first: a shebang, `<?php`, an XML declaration, a doctype or a coding line. */
function preambleEnd(lines: string[]): number {
	let i = 0;
	while (i < lines.length && /^(#!|<\?php\b|<\?xml\b|<!doctype\b|#.*-\*-.*coding)/i.test(lines[i].trim())) {
		i++;
	}
	return i;
}

/** The leading comment (block or consecutive line comments) starting at line `from`, as [start, end) lines. */
function leadingComment(lines: string[], from: number, style: CommentStyle): [number, number] | undefined {
	let i = from;
	while (i < lines.length && lines[i].trim() === '') {
		i++;
	}
	if (i >= lines.length) {
		return undefined;
	}
	const first = lines[i].trim();
	if (style.block && first.startsWith(style.block[0])) {
		const close = style.block[2].trim();
		for (let j = i; j < lines.length; j++) {
			if (lines[j].includes(close) && (j > i || first.indexOf(close, style.block[0].length) >= 0)) {
				return [i, j + 1];
			}
		}
		return undefined;
	}
	if (style.line && first.startsWith(style.line)) {
		let j = i;
		while (j < lines.length && lines[j].trim().startsWith(style.line)) {
			j++;
		}
		return [i, j];
	}
	return undefined;
}

/**
 * JetBrains' "Update copyright" for one file: replaces the copyright notice at the top of the file (a leading comment
 * that mentions "copyright") with the notice of the template, or puts the notice in front of the file when it has
 * none. Returns the text unchanged when the notice is already up to date.
 */
export function updateCopyright(text: string, fileName: string, template: string, year: number): string {
	const style = commentStyle(fileName);
	if (!style || !template.trim()) {
		return text;
	}
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const start = preambleEnd(lines);
	const existing = leadingComment(lines, start, style);
	const old = existing ? lines.slice(existing[0], existing[1]).join('\n') : undefined;
	if (existing && /copyright/i.test(old!)) {
		const notice = asComment(renderNotice(template, year, old), style, eol);
		const before = lines.slice(0, existing[0]);
		const after = lines.slice(existing[1]);
		return [...before, notice.slice(0, -eol.length), ...after].join(eol);
	}
	const notice = asComment(renderNotice(template, year), style, eol);
	const before = lines.slice(0, start);
	const rest = lines.slice(start);
	return [...before, notice.slice(0, -eol.length), ...(rest.length && rest[0].trim() !== '' ? [''] : []), ...rest].join(eol);
}

function globSource(glob: string): string {
	let re = '';
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === '*') {
			if (glob[i + 1] === '*') {
				i++;
				if (glob[i + 1] === '/') {
					i++;
					re += '(?:.*/)?';
				} else {
					re += '.*';
				}
			} else {
				re += '[^/]*';
			}
		} else if (c === '?') {
			re += '[^/]';
		} else if (c === '{') {
			const close = glob.indexOf('}', i);
			if (close < 0) {
				re += '\\{';
				continue;
			}
			re += `(?:${glob.slice(i + 1, close).split(',').map(globSource).join('|')})`;
			i = close;
		} else {
			re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
		}
	}
	return re;
}

/**
 * Whether a repository-relative path is in a scope of glob patterns separated by `,` or `;` (`**`, `*`, `?`, `{a,b}`);
 * a pattern without a slash also matches the file name in any folder. An empty scope matches every file.
 */
export function inScope(relPath: string, scope: string): boolean {
	const patterns = scope.split(/[;,](?![^{]*\})/).map((p) => p.trim()).filter(Boolean);
	if (!patterns.length) {
		return true;
	}
	const base = relPath.slice(relPath.lastIndexOf('/') + 1);
	return patterns.some((p) => {
		const re = new RegExp(`^${globSource(p)}$`, 'i');
		return re.test(relPath) || (!p.includes('/') && re.test(base));
	});
}
