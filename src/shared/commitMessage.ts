/** JetBrains' "Wrap when typing reaches right margin": breaks the line at the caret at its last space before the margin. The subject line is left alone. */
export function wrapTyping(text: string, caret: number, margin: number): { text: string; caret: number } | undefined {
	if (margin <= 0) {
		return undefined;
	}
	const lineStart = text.lastIndexOf('\n', caret - 1) + 1;
	if (lineStart === 0) {
		return undefined;
	}
	const lineEnd = text.indexOf('\n', caret) === -1 ? text.length : text.indexOf('\n', caret);
	const line = text.slice(lineStart, lineEnd);
	if (line.length <= margin) {
		return undefined;
	}
	const space = line.lastIndexOf(' ', margin);
	if (space <= 0) {
		return undefined;
	}
	const at = lineStart + space;
	return { text: `${text.slice(0, at)}\n${text.slice(at + 1)}`, caret };
}

/** The partial word before the caret that completion replaces: letters, digits and the characters of file paths. */
export function wordAt(text: string, caret: number): { start: number; word: string } {
	let start = caret;
	while (start > 0 && /[\w./-]/.test(text[start - 1])) {
		start--;
	}
	return { start, word: text.slice(start, caret) };
}

/** Completion items for a prefix: changed file names and paths, best matches first. */
export function completeWord(word: string, candidates: readonly string[], limit = 12): string[] {
	if (!word) {
		return candidates.slice(0, limit);
	}
	const w = word.toLowerCase();
	const scored: { c: string; score: number }[] = [];
	for (const c of new Set(candidates)) {
		const l = c.toLowerCase();
		if (l === w) {
			continue;
		}
		const base = l.slice(l.lastIndexOf('/') + 1);
		const score = base.startsWith(w) ? 0 : l.startsWith(w) ? 1 : base.includes(w) ? 2 : -1;
		if (score >= 0) {
			scored.push({ c, score });
		}
	}
	return scored.sort((a, b) => a.score - b.score || a.c.length - b.c.length || a.c.localeCompare(b.c)).slice(0, limit).map((s) => s.c);
}

/** The quick-fix "Reformat" of the body length inspection: wraps body lines longer than the margin at word boundaries. */
export function wrapBody(message: string, margin: number): string {
	const lines = message.split('\n');
	const out = lines.slice(0, 2);
	for (const line of lines.slice(2)) {
		if (line.length <= margin) {
			out.push(line);
			continue;
		}
		const indent = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?/.exec(line)![0];
		const hang = ' '.repeat(indent.length);
		let current = indent;
		let words = 0;
		for (const word of line.slice(indent.length).split(/\s+/).filter(Boolean)) {
			if (words && current.length + 1 + word.length > margin) {
				out.push(current);
				current = hang + word;
			} else {
				current = words ? `${current} ${word}` : current + word;
			}
			words++;
		}
		out.push(current);
	}
	return out.join('\n');
}

/** The quick-fix of the blank line inspection: inserts the blank line between subject and body. */
export function addBlankLine(message: string): string {
	const lines = message.split('\n');
	return lines.length > 1 && lines[1].trim() !== '' ? [lines[0], '', ...lines.slice(1)].join('\n') : message;
}

/** The commit message inspections that can be turned on and off one by one (JetBrains: Commit message inspections). */
export interface MessageInspections {
	subjectLength: boolean;
	blankLine: boolean;
	bodyLineLength: boolean;
}

export type MessageProblem = { kind: 'subjectLength'; length: number; limit: number } | { kind: 'blankLine' } | { kind: 'bodyLineLength'; line: number; limit: number };

/** The inspections of `changeline.commit.messageInspections`: an object with one switch per inspection, or the older boolean for all of them. */
export function messageInspections(value: unknown): MessageInspections {
	if (typeof value === 'boolean') {
		return { subjectLength: value, blankLine: value, bodyLineLength: value };
	}
	const v = value && typeof value === 'object' ? (value as Partial<Record<keyof MessageInspections, unknown>>) : {};
	return { subjectLength: v.subjectLength !== false, blankLine: v.blankLine !== false, bodyLineLength: v.bodyLineLength !== false };
}

/** The severity of a commit message inspection (JetBrains: Severity of each inspection): how its problems are shown. */
export type InspectionSeverity = 'error' | 'warning' | 'weakWarning' | 'info';

const SEVERITIES: readonly InspectionSeverity[] = ['error', 'warning', 'weakWarning', 'info'];

/** The severities of `changeline.commit.messageInspectionSeverity`, Warning where nothing (valid) is set. */
export function inspectionSeverities(value: unknown): Record<keyof MessageInspections, InspectionSeverity> {
	const v = value && typeof value === 'object' ? (value as Partial<Record<keyof MessageInspections, unknown>>) : {};
	const pick = (s: unknown): InspectionSeverity => (SEVERITIES.includes(s as InspectionSeverity) ? (s as InspectionSeverity) : 'warning');
	return { subjectLength: pick(v.subjectLength), blankLine: pick(v.blankLine), bodyLineLength: pick(v.bodyLineLength) };
}

/** The problems the enabled inspections find in a commit message; a limit of 0 turns its length inspection off. */
export function messageProblems(message: string, inspections: MessageInspections, subjectLimit: number, bodyLimit: number): MessageProblem[] {
	const problems: MessageProblem[] = [];
	const lines = message.split('\n');
	if (inspections.subjectLength && subjectLimit > 0 && lines[0].length > subjectLimit) {
		problems.push({ kind: 'subjectLength', length: lines[0].length, limit: subjectLimit });
	}
	if (inspections.blankLine && lines.length > 1 && lines[1].trim() !== '') {
		problems.push({ kind: 'blankLine' });
	}
	if (inspections.bodyLineLength && bodyLimit > 0) {
		const long = lines.slice(2).findIndex((l) => l.length > bodyLimit);
		if (long >= 0) {
			problems.push({ kind: 'bodyLineLength', line: long + 3, limit: bodyLimit });
		}
	}
	return problems;
}
