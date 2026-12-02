/** Whether a text looks like a unified diff or a git patch, e.g. for "Apply patch from clipboard". */
export function isPatch(text: string): boolean {
	return /^diff --git a\/.+ b\/.+$/m.test(text) || (/^--- .+$/m.test(text) && /^\+\+\+ .+$/m.test(text) && /^@@ -\d+/m.test(text));
}

/** Files a patch changes, by their new path. */
export function patchFiles(text: string): string[] {
	const git = [...text.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((m) => m[2]);
	if (git.length) {
		return [...new Set(git)];
	}
	return [...new Set([...text.matchAll(/^\+\+\+ (?:b\/)?([^\t\n]+)/gm)].map((m) => m[1]).filter((p) => p !== '/dev/null'))];
}

/**
 * The patch with other file paths: `rename` gets each path as {@link patchFiles} reports it and returns the path in the
 * repository; the result has git's a/ and b/ prefixes, so it applies with -p1 (JetBrains' Map File in Apply Patch).
 */
export function rewritePatchPaths(text: string, rename: (path: string) => string): string {
	const strip = (p: string) => p.replace(/^[ab]\//, '');
	return text
		.split('\n')
		.map((line) => {
			let m = /^diff --git a\/(.+?) b\/(.+?)(\r?)$/.exec(line);
			if (m) {
				return `diff --git a/${rename(m[1])} b/${rename(m[2])}${m[3]}`;
			}
			m = /^(---|\+\+\+) (?!\/dev\/null)([^\t\r]+)(.*)$/.exec(line);
			if (m) {
				return `${m[1]} ${m[1] === '---' ? 'a' : 'b'}/${rename(strip(m[2]))}${m[3]}`;
			}
			m = /^(rename|copy) (from|to) (.+?)(\r?)$/.exec(line);
			if (m) {
				return `${m[1]} ${m[2]} ${rename(m[3])}${m[4]}`;
			}
			return line;
		})
		.join('\n');
}

/** The file sections of a git patch for the given new paths (Copy as Patch of some files of a shelved changelist). */
export function filterPatch(text: string, paths: readonly string[]): string {
	const wanted = new Set(paths);
	return text
		.split(/(?=^diff --git )/m)
		.filter((section) => {
			const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section);
			return !!m && (wanted.has(m[2]) || wanted.has(m[1]));
		})
		.join('');
}

/** Commit message and author of a patch made with git format-patch, which JetBrains puts into the commit dialog after applying it. */
export function formatPatchInfo(text: string): { message: string; author?: string } | undefined {
	const lines = text.split(/\r?\n/);
	const start = lines.findIndex((l) => /^From [0-9a-f]{7,40} /.test(l));
	if (start < 0) {
		return undefined;
	}
	let author: string | undefined;
	let subject = '';
	let i = start + 1;
	for (; i < lines.length && lines[i] !== ''; i++) {
		const line = lines[i];
		if (line.startsWith('From: ')) {
			author = line.slice(6).trim();
		} else if (line.startsWith('Subject: ')) {
			subject = line.slice(9);
			while (i + 1 < lines.length && /^\s/.test(lines[i + 1]) && lines[i + 1] !== '') {
				subject += ` ${lines[++i].trim()}`;
			}
		}
	}
	subject = subject.replace(/^\[[^\]]*PATCH[^\]]*\]\s*/i, '').trim();
	if (!subject) {
		return undefined;
	}
	const body: string[] = [];
	for (i++; i < lines.length && lines[i] !== '---' && !lines[i].startsWith('diff --git '); i++) {
		body.push(lines[i]);
	}
	const text2 = body.join('\n').trim();
	return { message: text2 ? `${subject}\n\n${text2}` : subject, author };
}

const stripPrefix = (p: string) => (p === '/dev/null' ? p : p.replace(/^[ab]\//, ''));
const side = (prefix: 'a' | 'b', p: string) => (p === '/dev/null' ? p : `${prefix}/${p}`);

/** JetBrains' "Reverse patch": a patch that undoes the given one. */
export function reversePatch(text: string): string {
	const lines = text.split('\n');
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		let m: RegExpExecArray | null;
		if ((m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line))) {
			out.push(`diff --git a/${m[2]} b/${m[1]}`);
		} else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
			const oldPath = stripPrefix(line.slice(4).split('\t')[0]);
			const newPath = stripPrefix(lines[i + 1].slice(4).split('\t')[0]);
			out.push(`--- ${side('a', newPath)}`, `+++ ${side('b', oldPath)}`);
			i++;
		} else if ((m = /^@@ -(\d+(?:,\d+)?) \+(\d+(?:,\d+)?) @@(.*)$/.exec(line))) {
			out.push(`@@ -${m[2]} +${m[1]} @@${m[3]}`);
			const count = (r: string) => (r.includes(',') ? Number(r.split(',')[1]) : 1);
			let oldLeft = count(m[1]);
			let newLeft = count(m[2]);
			while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
				const body = lines[++i];
				if (body.startsWith('+')) {
					out.push(`-${body.slice(1)}`);
					newLeft--;
				} else if (body.startsWith('-')) {
					out.push(`+${body.slice(1)}`);
					oldLeft--;
				} else {
					out.push(body);
					if (!body.startsWith('\\')) {
						oldLeft--;
						newLeft--;
					}
				}
			}
		} else if ((m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(.*)$/.exec(line))) {
			out.push(`index ${m[2]}..${m[1]}${m[3]}`);
		} else if (line.startsWith('new file mode ')) {
			out.push(`deleted file mode ${line.slice(14)}`);
		} else if (line.startsWith('deleted file mode ')) {
			out.push(`new file mode ${line.slice(18)}`);
		} else if (line.startsWith('old mode ') && lines[i + 1]?.startsWith('new mode ')) {
			out.push(`old mode ${lines[i + 1].slice(9)}`, `new mode ${line.slice(9)}`);
			i++;
		} else if ((m = /^(rename|copy) from (.+)$/.exec(line)) && lines[i + 1]?.startsWith(`${m[1]} to `)) {
			out.push(`${m[1]} from ${lines[i + 1].slice(m[1].length + 4)}`, `${m[1]} to ${m[2]}`);
			i++;
		} else {
			out.push(line);
		}
	}
	return out.join('\n');
}

/** JetBrains' "Base path" of Create Patch: makes the paths relative to another folder by adding or removing a leading folder. */
export function rebasePatch(text: string, add: string, strip: string): string {
	const fix = (p: string) => {
		const rel = strip && p.startsWith(strip) ? p.slice(strip.length) : p;
		return add + rel;
	};
	return text
		.split('\n')
		.map((line) => {
			let m: RegExpExecArray | null;
			if ((m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line))) {
				return `diff --git a/${fix(m[1])} b/${fix(m[2])}`;
			}
			if ((m = /^(---|\+\+\+) ([ab])\/([^\t]+)(.*)$/.exec(line))) {
				return `${m[1]} ${m[2]}/${fix(m[3])}${m[4]}`;
			}
			if ((m = /^(rename|copy) (from|to) (.+)$/.exec(line))) {
				return `${m[1]} ${m[2]} ${fix(m[3])}`;
			}
			return line;
		})
		.join('\n');
}
