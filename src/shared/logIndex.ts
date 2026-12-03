/** A commit as the log index keeps it: what the filters and the graph need. */
export interface IndexedCommit {
	hash: string;
	parents: string[];
	author: string;
	authorEmail: string;
	authorDate: number;
	committer: string;
	committerEmail: string;
	commitDate: number;
	subject: string;
	message: string;
}

export interface IndexFilter {
	text?: string;
	regex?: boolean;
	matchCase?: boolean;
	users?: string[];
	since?: number;
	until?: number;
	/** Hashes the commits must be reachable from (the branch filter); all commits when missing. */
	reachableFrom?: string[];
	noMerges?: boolean;
}

/** The record separator and the format of `git log` the index is built from. */
export const INDEX_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%s%x1f%B%x1e';

export function parseIndexLog(out: string): IndexedCommit[] {
	const result: IndexedCommit[] = [];
	for (const record of out.split('\x1e')) {
		const f = record.replace(/^\n/, '').split('\x1f');
		if (f.length < 10 || !f[0]) {
			continue;
		}
		result.push({
			hash: f[0],
			parents: f[1] ? f[1].split(' ') : [],
			author: f[2],
			authorEmail: f[3],
			authorDate: Number(f[4]),
			committer: f[5],
			committerEmail: f[6],
			commitDate: Number(f[7]),
			subject: f[8],
			message: f.slice(9).join('\x1f'),
		});
	}
	return result;
}

/**
 * JetBrains' Git log index: the whole history in memory, so the log filters by text, user and date without asking git,
 * keeps the graph of the matching commits and lets the commit search look through every message.
 */
export class LogIndexData {
	private readonly byHash = new Map<string, IndexedCommit>();
	private ordered: IndexedCommit[] = [];

	get size(): number {
		return this.byHash.size;
	}

	has(hash: string): boolean {
		return this.byHash.has(hash);
	}

	get(hash: string): IndexedCommit | undefined {
		return this.byHash.get(hash);
	}

	private readonly seq = new Map<string, number>();

	/** Adds commits in the order `git log --date-order` printed them. */
	add(commits: IndexedCommit[]): void {
		let added = false;
		for (const c of commits) {
			if (!this.byHash.has(c.hash)) {
				this.byHash.set(c.hash, c);
				this.seq.set(c.hash, this.seq.size);
				added = true;
			}
		}
		if (added) {
			this.ordered = this.dateOrder();
		}
	}

	/** Like git's --date-order: no parent before all its children, otherwise newest commit date first. */
	private dateOrder(): IndexedCommit[] {
		const children = new Map<string, number>();
		for (const c of this.byHash.values()) {
			for (const p of c.parents) {
				if (this.byHash.has(p)) {
					children.set(p, (children.get(p) ?? 0) + 1);
				}
			}
		}
		const before = (a: IndexedCommit, b: IndexedCommit) => b.commitDate - a.commitDate || this.seq.get(a.hash)! - this.seq.get(b.hash)!;
		const heap: IndexedCommit[] = [];
		const push = (c: IndexedCommit) => {
			heap.push(c);
			let i = heap.length - 1;
			while (i > 0) {
				const parent = (i - 1) >> 1;
				if (before(heap[i], heap[parent]) >= 0) {
					break;
				}
				[heap[i], heap[parent]] = [heap[parent], heap[i]];
				i = parent;
			}
		};
		const pop = (): IndexedCommit => {
			const top = heap[0];
			const last = heap.pop()!;
			if (heap.length) {
				heap[0] = last;
				let i = 0;
				for (;;) {
					const l = i * 2 + 1;
					const r = l + 1;
					let m = i;
					if (l < heap.length && before(heap[l], heap[m]) < 0) {
						m = l;
					}
					if (r < heap.length && before(heap[r], heap[m]) < 0) {
						m = r;
					}
					if (m === i) {
						break;
					}
					[heap[i], heap[m]] = [heap[m], heap[i]];
					i = m;
				}
			}
			return top;
		};
		for (const c of this.byHash.values()) {
			if (!children.get(c.hash)) {
				push(c);
			}
		}
		const out: IndexedCommit[] = [];
		while (heap.length) {
			const c = pop();
			out.push(c);
			for (const p of c.parents) {
				const left = children.get(p);
				if (left !== undefined) {
					children.set(p, left - 1);
					if (left === 1) {
						push(this.byHash.get(p)!);
					}
				}
			}
		}
		return out;
	}

	/** The matching commits, newest first, like `git log --date-order` with --grep, --author, --since and --until. */
	filter(f: IndexFilter): IndexedCommit[] {
		let text: ((c: IndexedCommit) => boolean) | undefined;
		if (f.text) {
			if (f.regex) {
				const re = new RegExp(f.text, f.matchCase ? 'm' : 'mi');
				text = (c) => re.test(c.message);
			} else {
				const needle = f.matchCase ? f.text : f.text.toLowerCase();
				text = (c) => (f.matchCase ? c.message : c.message.toLowerCase()).includes(needle);
			}
		}
		const users = f.users?.map((u) => u.toLowerCase());
		const reachable = f.reachableFrom ? this.reachable(f.reachableFrom) : undefined;
		return this.ordered.filter(
			(c) =>
				(!reachable || reachable.has(c.hash)) &&
				(!f.noMerges || c.parents.length < 2) &&
				(f.since === undefined || c.commitDate >= f.since) &&
				(f.until === undefined || c.commitDate <= f.until) &&
				(!users || users.some((u) => `${c.author} <${c.authorEmail}>`.toLowerCase().includes(u))) &&
				(!text || text(c)),
		);
	}

	/** Commits reachable from the given tips (the branch filter of the log). */
	reachable(tips: string[]): Set<string> {
		const seen = new Set<string>();
		const stack = tips.filter((t) => this.byHash.has(t));
		while (stack.length) {
			const h = stack.pop()!;
			if (seen.has(h)) {
				continue;
			}
			seen.add(h);
			for (const p of this.byHash.get(h)?.parents ?? []) {
				if (!seen.has(p)) {
					stack.push(p);
				}
			}
		}
		return seen;
	}

	/**
	 * Parents of the matching commits for the graph of a filtered log: the nearest matching ancestors along each parent,
	 * skipping the commits the filter hides (JetBrains shows the graph of the matching commits too).
	 */
	visibleParents(matching: readonly IndexedCommit[]): Map<string, string[]> {
		const match = new Set(matching.map((c) => c.hash));
		const memo = new Map<string, string[]>();
		const nearest = (start: string): string[] => {
			const stack: { hash: string; expanded: boolean }[] = [{ hash: start, expanded: false }];
			while (stack.length) {
				const top = stack[stack.length - 1];
				if (memo.has(top.hash)) {
					stack.pop();
					continue;
				}
				const c = this.byHash.get(top.hash);
				if (!c) {
					memo.set(top.hash, []);
					stack.pop();
					continue;
				}
				if (!top.expanded) {
					top.expanded = true;
					for (const p of c.parents) {
						if (!match.has(p) && !memo.has(p)) {
							stack.push({ hash: p, expanded: false });
						}
					}
					continue;
				}
				const out: string[] = [];
				for (const p of c.parents) {
					for (const h of match.has(p) ? [p] : memo.get(p) ?? []) {
						if (!out.includes(h) && out.length < 8) {
							out.push(h);
						}
					}
				}
				memo.set(top.hash, out);
				stack.pop();
			}
			return memo.get(start) ?? [];
		};
		const result = new Map<string, string[]>();
		for (const c of matching) {
			const parents: string[] = [];
			for (const p of c.parents) {
				for (const h of match.has(p) ? [p] : nearest(p)) {
					if (!parents.includes(h)) {
						parents.push(h);
					}
				}
			}
			result.set(c.hash, parents);
		}
		return result;
	}

	/** The names of all authors, the most active first (the user filter of the log lists them). */
	authors(): string[] {
		const counts = new Map<string, number>();
		for (const c of this.ordered) {
			counts.set(c.author, (counts.get(c.author) ?? 0) + 1);
		}
		return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
	}

	/** Commits whose hash starts with the text or whose message or author contains it, for the commit search. */
	search(text: string, limit: number): IndexedCommit[] {
		const q = text.trim().toLowerCase();
		if (!q) {
			return this.ordered.slice(0, limit);
		}
		const out: IndexedCommit[] = [];
		for (const c of this.ordered) {
			if (c.hash.startsWith(q) || c.message.toLowerCase().includes(q) || c.author.toLowerCase().includes(q)) {
				out.push(c);
				if (out.length >= limit) {
					break;
				}
			}
		}
		return out;
	}
}
