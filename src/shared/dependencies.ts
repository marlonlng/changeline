export type Ecosystem = 'npm' | 'PyPI';

export interface Dependency {
	ecosystem: Ecosystem;
	name: string;
	/** The exact version when the file pins one, else undefined (every version is checked). */
	version?: string;
}

export interface MaliciousPackage {
	dependency: Dependency;
	/** The OSV advisories of malicious packages (MAL-…). */
	advisories: string[];
}

/** The ecosystem of a dependency manifest Check malicious dependencies reads: package.json, requirements*.txt and pyproject.toml. */
export function manifestEcosystem(relPath: string): Ecosystem | undefined {
	const base = relPath.slice(relPath.lastIndexOf('/') + 1).toLowerCase();
	if (base === 'package.json') {
		return 'npm';
	}
	return /^requirements.*\.txt$/.test(base) || base === 'pyproject.toml' ? 'PyPI' : undefined;
}

/** PEP 503 normalization of a Python package name. */
function pypiName(name: string): string {
	return name.toLowerCase().replace(/[-_.]+/g, '-');
}

function npmDependencies(text: string): Dependency[] {
	let json: Record<string, unknown>;
	try {
		json = JSON.parse(text);
	} catch {
		return [];
	}
	const out: Dependency[] = [];
	for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
		const deps = json?.[key];
		if (!deps || typeof deps !== 'object') {
			continue;
		}
		for (const [name, raw] of Object.entries(deps as Record<string, unknown>)) {
			let spec = typeof raw === 'string' ? raw.trim() : '';
			let pkg = name;
			const alias = /^npm:((?:@[^/@]+\/)?[^@]+)(?:@(.*))?$/.exec(spec);
			if (alias) {
				pkg = alias[1];
				spec = alias[2] ?? '';
			} else if (/^(file|link|git|git\+\w+|github|workspace|https?|portal):|^[./~]|\//.test(spec)) {
				continue;
			}
			const exact = /^[=v]*(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(spec);
			out.push({ ecosystem: 'npm', name: pkg, version: exact?.[1] });
		}
	}
	return out;
}

/** One PEP 508 requirement such as `requests[socks]==2.31.0 ; python_version > "3.8"`. */
function pythonRequirement(line: string): Dependency | undefined {
	const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:(===?)\s*([A-Za-z0-9._+!-]+)|[<>~!=(]|;|$)/.exec(line);
	return m ? { ecosystem: 'PyPI', name: pypiName(m[1]), version: m[2] ? m[3] : undefined } : undefined;
}

function requirementsDependencies(text: string): Dependency[] {
	return text
		.split(/\r?\n/)
		.map((l) => l.replace(/(^|\s)#.*$/, '').trim())
		.filter((l) => l && !l.startsWith('-') && !/^[a-z+]+:\/\//i.test(l) && !l.includes(' @ '))
		.map(pythonRequirement)
		.filter((d): d is Dependency => !!d);
}

function pyprojectDependencies(text: string): Dependency[] {
	const out: Dependency[] = [];
	let table = '';
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].replace(/\s+#.*$/, '').trim();
		const header = /^\[([^\]]+)\]$/.exec(line);
		if (header) {
			table = header[1].trim();
			continue;
		}
		const array = /^([\w.-]+|"[^"]+")\s*=\s*\[(.*)$/.exec(line);
		if (array && ((table === 'project' && array[1] === 'dependencies') || table === 'project.optional-dependencies' || (table === 'dependency-groups'))) {
			let body = array[2];
			while (!body.includes(']') && i + 1 < lines.length) {
				body += ' ' + lines[++i].replace(/\s+#.*$/, '');
			}
			for (const m of body.matchAll(/"([^"]+)"|'([^']+)'/g)) {
				const dep = pythonRequirement(m[1] ?? m[2]);
				if (dep) {
					out.push(dep);
				}
			}
			continue;
		}
		const poetry = /^(?:tool\.poetry\.(?:dev-)?dependencies|tool\.poetry\.group\.[\w-]+\.dependencies)$/.test(table) && /^("?)([A-Za-z0-9][A-Za-z0-9._-]*)\1\s*=\s*(.*)$/.exec(line);
		if (poetry && poetry[2].toLowerCase() !== 'python') {
			const value = poetry[3];
			const plain = /^"([^"]*)"/.exec(value)?.[1] ?? /\bversion\s*=\s*"([^"]*)"/.exec(value)?.[1];
			if (plain === undefined && /\b(path|git|url)\s*=/.test(value)) {
				continue;
			}
			const exact = plain && /^=?=?\s*(\d[\w.+!-]*)$/.test(plain.trim()) ? plain.trim().replace(/^=+\s*/, '') : undefined;
			out.push({ ecosystem: 'PyPI', name: pypiName(poetry[2]), version: exact });
		}
	}
	return out;
}

/** The dependencies a manifest declares. */
export function parseDependencies(relPath: string, text: string): Dependency[] {
	const base = relPath.slice(relPath.lastIndexOf('/') + 1).toLowerCase();
	if (base === 'package.json') {
		return npmDependencies(text);
	}
	if (base === 'pyproject.toml') {
		return pyprojectDependencies(text);
	}
	return manifestEcosystem(relPath) === 'PyPI' ? requirementsDependencies(text) : [];
}

const depKey = (d: Dependency) => `${d.ecosystem}\0${d.name}\0${d.version ?? ''}`;

/** The dependencies of `after` that are new or changed compared with `before`: only these are checked before a commit. */
export function changedDependencies(before: readonly Dependency[], after: readonly Dependency[]): Dependency[] {
	const known = new Set(before.map(depKey));
	const seen = new Set<string>();
	return after.filter((d) => !known.has(depKey(d)) && !seen.has(depKey(d)) && !!seen.add(depKey(d)));
}

export type JsonFetcher = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * JetBrains' "Check malicious dependencies": asks the OSV.dev batch API about the dependencies and returns those with
 * an advisory for a malicious package (MAL-…). Throws when the service cannot be reached.
 */
export async function findMaliciousPackages(deps: readonly Dependency[], fetcher: JsonFetcher, base = 'https://api.osv.dev'): Promise<MaliciousPackage[]> {
	const found: MaliciousPackage[] = [];
	for (let i = 0; i < deps.length; i += 1000) {
		const batch = deps.slice(i, i + 1000);
		const res = await fetcher(`${base.replace(/\/+$/, '')}/v1/querybatch`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ queries: batch.map((d) => ({ package: { name: d.name, ecosystem: d.ecosystem }, ...(d.version ? { version: d.version } : {}) })) }),
		});
		if (!res.ok) {
			throw new Error(`OSV.dev answered ${res.status}`);
		}
		const results = ((await res.json()) as { results?: { vulns?: { id?: string }[] }[] })?.results ?? [];
		batch.forEach((dependency, n) => {
			const advisories = (results[n]?.vulns ?? []).map((v) => v.id ?? '').filter((id) => id.startsWith('MAL-'));
			if (advisories.length) {
				found.push({ dependency, advisories });
			}
		});
	}
	return found;
}
