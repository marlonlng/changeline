/**
 * Whether a branch name matches an entry of the protected branches: a regular expression for the whole name
 * (JetBrains, e.g. `release-\d+`), or a name with `*` wildcards (e.g. `release/*`).
 */
export function matchBranch(pattern: string, name: string): boolean {
	const p = pattern.trim();
	if (!p) {
		return false;
	}
	const wildcard = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
	if (wildcard.test(name)) {
		return true;
	}
	try {
		return new RegExp(`^(?:${p})$`).test(name);
	} catch {
		return false;
	}
}

/** Whether one of the protected branch entries matches the branch name. */
export function isProtectedBranch(patterns: readonly string[], name: string): boolean {
	return patterns.some((p) => matchBranch(p, name));
}
