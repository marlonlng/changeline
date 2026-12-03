export interface TodoCommit {
	hash: string;
	subject: string;
}

const PREFIX = /^(fixup|squash|amend)! /;

/**
 * `git rebase --autosquash` for the interactive rebase dialog: each `fixup! X`, `squash! X` or `amend! X` commit moves
 * right after the commit it is meant for (X is its subject, the start of its subject or its hash) and gets the fixup or
 * squash action. `commits` and the result are oldest first.
 */
export function autosquash<T extends TodoCommit>(commits: readonly T[]): { order: T[]; actions: Record<string, 'fixup' | 'squash'> } {
	const actions: Record<string, 'fixup' | 'squash'> = {};
	const root = new Map<number, number>();
	const followers = new Map<number, number[]>();
	commits.forEach((c, i) => {
		const m = PREFIX.exec(c.subject);
		if (!m) {
			return;
		}
		const p = c.subject.slice(m[0].length);
		let rest = p;
		while (PREFIX.test(rest)) {
			rest = rest.replace(PREFIX, '');
		}
		const earlier = commits.slice(0, i);
		let target = /^[0-9a-f]{4,}$/i.test(p) ? earlier.findIndex((t) => t.hash.startsWith(p.toLowerCase())) : -1;
		if (target < 0) {
			target = earlier.findIndex((t) => t.subject === p);
		}
		if (target < 0) {
			target = earlier.findIndex((t) => !PREFIX.test(t.subject) && (t.subject === rest || t.subject.startsWith(rest)));
		}
		if (target < 0) {
			return;
		}
		const head = root.get(target) ?? target;
		root.set(i, head);
		followers.set(head, [...(followers.get(head) ?? []), i]);
		actions[c.hash] = m[1] === 'squash' ? 'squash' : 'fixup';
	});
	const order: T[] = [];
	commits.forEach((c, i) => {
		if (root.has(i)) {
			return;
		}
		order.push(c, ...(followers.get(i) ?? []).map((k) => commits[k]));
	});
	return { order, actions };
}
