export interface IssueRule {
	pattern: string;
	link: string;
}

export interface TextPart {
	text: string;
	url?: string;
}

/** Splits text into plain parts and issue references linking to the tracker, like JetBrains' Issue navigation: $0 is the whole match, $1… its groups. */
export function linkIssues(text: string, rules: readonly IssueRule[]): TextPart[] {
	const found: { start: number; end: number; url: string }[] = [];
	for (const rule of rules) {
		let re: RegExp;
		try {
			re = new RegExp(rule.pattern, 'g');
		} catch {
			continue;
		}
		let m: RegExpExecArray | null;
		while ((m = re.exec(text)) && m[0]) {
			const groups = m;
			found.push({ start: m.index, end: m.index + m[0].length, url: rule.link.replace(/\$(\d)/g, (_, g: string) => groups[Number(g)] ?? '') });
		}
	}
	found.sort((a, b) => a.start - b.start || b.end - a.end);
	const parts: TextPart[] = [];
	let pos = 0;
	for (const f of found) {
		if (f.start < pos) {
			continue;
		}
		if (f.start > pos) {
			parts.push({ text: text.slice(pos, f.start) });
		}
		parts.push({ text: text.slice(f.start, f.end), url: f.url });
		pos = f.end;
	}
	if (pos < text.length) {
		parts.push({ text: text.slice(pos) });
	}
	return parts;
}

/** JetBrains' Add JIRA Pattern: issue keys such as ABC-123 link to the issue on the JIRA server. */
export function jiraRule(serverUrl: string): IssueRule {
	return { pattern: '\\b[A-Z][A-Z0-9_]+-\\d+\\b', link: `${serverUrl.trim().replace(/\/+$/, '')}/browse/$0` };
}

/** JetBrains' Add YouTrack Pattern: issue IDs such as ABC-123 link to the issue on the YouTrack server. */
export function youTrackRule(serverUrl: string): IssueRule {
	return { pattern: '\\b[A-Z][A-Z0-9_]*-\\d+\\b', link: `${serverUrl.trim().replace(/\/+$/, '')}/issue/$0` };
}

/** The links a rule makes of an example text, for the preview of the Issue Navigation dialog; undefined for an invalid pattern. */
export function previewIssueRule(example: string, rule: IssueRule): { text: string; url: string }[] | undefined {
	try {
		new RegExp(rule.pattern);
	} catch {
		return undefined;
	}
	return linkIssues(example, [rule]).filter((p): p is { text: string; url: string } => !!p.url);
}

/** Default rules for the hosting of a repository: #123 opens the issue (and !123 the merge request on GitLab), like JetBrains adds for GitHub and GitLab projects. */
export function hostingIssueRules(kind: 'github' | 'gitlab', webUrl: string): IssueRule[] {
	const base = webUrl.replace(/\/+$/, '');
	return kind === 'github'
		? [{ pattern: '(?<![\\w/])#(\\d+)\\b', link: `${base}/issues/$1` }]
		: [
				{ pattern: '(?<![\\w/])#(\\d+)\\b', link: `${base}/-/issues/$1` },
				{ pattern: '(?<![\\w/])!(\\d+)\\b', link: `${base}/-/merge_requests/$1` },
			];
}

/** The issue, pull request or merge request an issue link of the hosting points to, for the issue preview. */
export function issueReference(url: string, webUrl: string): { kind: 'issue' | 'pull' | 'mergeRequest'; number: number } | undefined {
	const base = webUrl.replace(/\/+$/, '').toLowerCase();
	const lower = url.toLowerCase();
	if (!lower.startsWith(`${base}/`)) {
		return undefined;
	}
	const m = /^\/(?:-\/)?(issues|pull|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url.slice(base.length));
	if (!m) {
		return undefined;
	}
	return { kind: m[1] === 'issues' ? 'issue' : m[1] === 'pull' ? 'pull' : 'mergeRequest', number: Number(m[2]) };
}
