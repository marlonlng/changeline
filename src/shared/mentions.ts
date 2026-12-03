export interface MentionUser {
	login: string;
	name?: string;
}

/**
 * The users matching the term typed after "@", like JetBrains' mention popup that searches by username or full name:
 * logins starting with the term first, then names with a word starting with it, then logins or names containing it.
 */
export function filterMentions(users: MentionUser[], term: string, limit = 8): MentionUser[] {
	const q = term.toLowerCase();
	const rank = (u: MentionUser): number => {
		const login = u.login.toLowerCase();
		const name = (u.name ?? '').toLowerCase();
		if (login.startsWith(q)) {
			return 0;
		}
		if (name.startsWith(q) || name.split(/[\s.\-_]+/).some((w) => w.startsWith(q))) {
			return 1;
		}
		if (login.includes(q) || name.includes(q)) {
			return 2;
		}
		return -1;
	};
	return users
		.map((u, i) => ({ u, i, r: rank(u) }))
		.filter((x) => x.r >= 0)
		.sort((a, b) => a.r - b.r || a.i - b.i)
		.slice(0, limit)
		.map((x) => x.u);
}

/** Joins mention lists, keeping the first entry of each login and adding a name a later list knows. */
export function mergeMentions(...lists: MentionUser[][]): MentionUser[] {
	const out = new Map<string, MentionUser>();
	for (const u of lists.flat()) {
		const known = out.get(u.login);
		if (!known) {
			out.set(u.login, { login: u.login, ...(u.name ? { name: u.name } : {}) });
		} else if (!known.name && u.name) {
			known.name = u.name;
		}
	}
	return [...out.values()];
}
