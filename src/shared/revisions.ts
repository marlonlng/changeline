/**
 * Restricts the revisions of a log tab with a revision range (Update Info: `before..after`) to the commits of branches,
 * like JetBrains' Branch filter in the Update Info tab: the commits of the range that are reachable from one of the
 * branches. The common ancestors of the range end and a branch are the ancestors of their merge bases, so the result is
 * the merge bases with the start of the range excluded. Undefined when the range and the branches share no commit.
 */
export async function restrictRange(revisions: readonly string[], branches: readonly string[], mergeBases: (a: string, b: string) => Promise<string[]>): Promise<string[] | undefined> {
	const include: string[] = [];
	const exclude: string[] = [];
	for (const rev of revisions) {
		const m = /^(.*?)\.\.(?!\.)(.*)$/.exec(rev);
		if (m) {
			if (m[1]) {
				exclude.push(`^${m[1]}`);
			}
			include.push(m[2] || 'HEAD');
		} else if (rev.startsWith('^')) {
			exclude.push(rev);
		} else {
			include.push(rev);
		}
	}
	const bases = new Set<string>();
	for (const tip of include) {
		for (const branch of branches) {
			(await mergeBases(tip, branch)).forEach((b) => bases.add(b));
		}
	}
	return bases.size ? [...bases, ...exclude] : undefined;
}
