import MarkdownIt from 'markdown-it';
import { chunkKey, chunkLineKey, DiffChunk, diffLines, diffWords, HighlightMode, rangesInLine, splitChunks, splitLines, stripEol, WhitespaceMode } from '../../src/shared/diff';
import type { LineChange } from '../../src/shared/lineChanges';
import type { IssueRule } from '../../src/shared/issueLinks';
import { highlightLines, languageFor, renderSegments, Segment } from './highlight';
import { language, plural, t } from './l10n';

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

export interface ReviewComment {
	id: string;
	author: string;
	createdAt: string;
	body: string;
	line: number;
	side: 'LEFT' | 'RIGHT';
	thread?: string;
	resolved?: boolean;
	pending?: boolean;
	/** Written by the signed-in user: can be edited and deleted. */
	own?: boolean;
	reactions?: Record<string, number>;
}

const EMOJI: Record<string, string> = { '+1': '👍', '-1': '👎', laugh: '😄', hooray: '🎉', confused: '😕', heart: '❤️', rocket: '🚀', eyes: '👀' };

export type Threads = Map<string, ReviewComment[]>;

export function buildThreads(comments: ReviewComment[] | undefined): Threads {
	const map: Threads = new Map();
	for (const c of comments ?? []) {
		const key = `${c.side}:${c.line}`;
		const arr = map.get(key) ?? [];
		arr.push(c);
		map.set(key, arr);
	}
	return map;
}

export function threadHtml(item: Threads, side: 'LEFT' | 'RIGHT', from: number, to: number): string {
	const parts: string[] = [];
	for (let line = from; line <= to; line++) {
		const list = item.get(`${side}:${line}`);
		if (!list) {
			continue;
		}
		const threads = new Map<string, ReviewComment[]>();
		for (const c of list) {
			const key = c.thread ?? c.id;
			threads.set(key, [...(threads.get(key) ?? []), c]);
		}
		for (const [thread, comments] of threads) {
			const pending = comments.every((c) => c.pending);
			const resolvable = comments.some((c) => c.resolved !== undefined);
			const resolved = comments.some((c) => c.resolved);
			const items = comments
				.map((c) => {
					const badge = c.pending ? `<span class="badge pending">${escapeHtml(t('Pending'))}</span> ` : '';
					const suggestion =
						!c.pending && /```suggestion\b/.test(c.body)
							? `<button class="jg-link apply-suggestion" data-suggest="${escapeHtml(c.id)}">${escapeHtml(t('Apply Suggestion'))}</button> <button class="jg-link apply-suggestion" data-suggest="${escapeHtml(c.id)}" data-commit="1">${escapeHtml(t('Commit Suggestion'))}</button>`
							: '';
					const own = c.own || c.pending ? `<button class="jg-link" data-edit-comment="${escapeHtml(c.id)}">${escapeHtml(t('Edit'))}</button> <button class="jg-link" data-delete-comment="${escapeHtml(c.id)}">${escapeHtml(t('Delete'))}</button>` : '';
					const reactions = c.pending
						? ''
						: `<span class="cmt-reactions">${Object.entries(c.reactions ?? {})
								.filter(([, n]) => n > 0)
								.map(([key, n]) => `<button class="reaction" data-react="${escapeHtml(c.id)}" data-reaction="${escapeHtml(key)}">${EMOJI[key] ?? key} ${n}</button>`)
								.join('')}<button class="jg-link add-reaction" data-react-menu="${escapeHtml(c.id)}" title="${escapeHtml(t('Add Reaction'))}">☺+</button></span>`;
					return `<div class="cmt${c.pending ? ' pending' : ''}" data-comment="${escapeHtml(c.id)}"><div class="cmt-head"><b>${escapeHtml(c.author)}</b> ${badge}<span class="cmt-meta">${escapeHtml(t('line {0}', c.line))} · ${escapeHtml(new Date(c.createdAt).toLocaleString(language))}</span> <span class="cmt-actions">${own}</span></div><div class="cmt-body">${linkMentions(md.render(c.body))}</div>${suggestion}${reactions}</div>`;
				})
				.join('');
			const reply = `<button class="jg-link reply" data-reply="${escapeHtml(thread)}" data-rline="${line}" data-rside="${side}">${escapeHtml(t('Reply'))}</button>`;
			const resolve = resolvable ? `<button class="jg-link resolve" data-resolve="${escapeHtml(thread)}" data-resolved="${resolved ? '0' : '1'}">${escapeHtml(resolved ? t('Unresolve') : t('Resolve'))}</button>` : '';
			const actions = pending ? '' : `<div class="thread-actions">${reply}${resolve}</div>`;
			if (resolved) {
				const first = comments[0];
				parts.push(`<details class="thread resolved"><summary>${escapeHtml(t('Resolved'))} · <b>${escapeHtml(first.author)}</b>: ${escapeHtml(first.body.split('\n')[0].slice(0, 120))}</summary>${items}${actions}</details>`);
			} else {
				parts.push(`<div class="thread${pending ? ' pending' : ''}">${items}${actions}</div>`);
			}
		}
	}
	return parts.join('');
}

/** Links @mentions in rendered Markdown to the profile (JetBrains: clicking a mention opens the profile). */
export function linkMentions(html: string): string {
	return html.replace(/(^|[\s(>])@([A-Za-z0-9][\w.-]*[A-Za-z0-9_]|[A-Za-z0-9])(?=[\s.,:;!?)<]|$)/g, (_m, pre: string, login: string) => `${pre}<a class="mention" data-mention="${login}">@${login}</a>`);
}

export function escapeHtml(s: string): string {
	return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export interface Annotation {
	author: string;
	date: number;
	hash: string;
	summary: string;
}

export interface Annotations {
	left?: Annotation[];
	right?: Annotation[];
}

function annHtml(a: Annotation | undefined, on: boolean): string {
	if (!on) {
		return '';
	}
	if (!a) {
		return '<span class="ann"></span>';
	}
	const date = a.date ? new Date(a.date * 1000).toLocaleDateString(language) : '';
	const committed = !/^0+$/.test(a.hash);
	const days = (Date.now() / 1000 - a.date) / 86400;
	const age = !committed || !a.date ? '' : ` age-${days < 1 ? 0 : days < 7 ? 1 : days < 31 ? 2 : days < 183 ? 3 : days < 365 ? 4 : 5}`;
	return `<span class="ann${age}"${committed ? ` data-hash="${a.hash}"` : ''} title="${escapeHtml(`${a.hash.slice(0, 8)} ${a.author}\n${a.summary}`)}">${escapeHtml(`${date} ${a.author}`)}</span>`;
}

export interface Settings {
	whitespace: WhitespaceMode;
	sideBySide: boolean;
	softWrap: boolean;
	syncScroll?: boolean;
	lineNumbers?: boolean;
	showWhitespace?: boolean;
	annotate?: boolean;
	alignChanges?: boolean;
	collapse: boolean;
	highlight: HighlightMode;
	context: number;
	goToNextFile?: boolean;
	indentGuides?: boolean;
	allInOne?: boolean;
	errorsOnly?: boolean;
	codeLens?: boolean;
	problemsLevel?: 'none' | 'errors' | 'all';
}

/** A commit shown above a pane (its hash links to the log). */
export interface RevisionInfo {
	hash: string;
	subject: string;
	body: string;
	author: string;
	authorEmail: string;
	authorDate: number;
}

export interface Problem {
	line: number;
	endLine: number;
	severity: 'error' | 'warning';
	message: string;
}

export interface DiffData {
	path: string;
	repoName: string;
	leftTitle: string;
	rightTitle: string;
	status: string;
	left: string | null;
	right: string | null;
	leftMissing: boolean;
	rightMissing: boolean;
	binary: boolean;
	tooLarge: boolean;
	mode: 'local' | 'staged' | 'unstaged' | 'compare' | 'readonly';
	/** `remove`: both sides are files, so a change can also be removed from either side (Replace / Insert / Remove). */
	capabilities: { revert: boolean; include: boolean; stage: boolean; unstage: boolean; source: boolean; acceptLeft?: boolean; remove?: boolean };
	/** JetBrains' Disable editing: a side could be edited, `locked` turns typing and »/« off. */
	lockable?: boolean;
	locked?: boolean;
	readOnly?: { left: boolean; right: boolean };
	/** Line separators of the sides, when they differ. */
	separators?: { left?: string; right?: string };
	externalDiffNames?: string[];
	/** `changeline.diff.showInSeparateWindow`. */
	separateWindow?: boolean;
	revisions?: { left?: RevisionInfo; right?: RevisionInfo };
	included: boolean;
	excluded: string[];
	fileIndex: number;
	files: { path: string; status: string }[];
	settings: Settings;
	externalDiff?: boolean;
	/** `compact`: less horizontal space around the threads (JetBrains' Keep increased margins for Diff threads off). */
	review?: { title: string; comments: ReviewComment[]; pending: number; canUpload?: boolean; compact?: boolean };
	fileList?: string;
	chunkLists?: Record<string, string>;
	/** Partial changelists are off: changes are moved with their whole file, not per chunk. */
	noChunkMove?: boolean;
	/** The right side is the local file and can be edited in the viewer, like in JetBrains IDEs. */
	editable?: boolean;
	focus?: { change: LineChange; id: number };
	/** Errors and warnings of the local file (right side). */
	problems?: Problem[];
	/** Two zip archives (.zip, .jar, …): their entries compared like a folder. */
	archive?: { name: string; state: 'left' | 'right' | 'different' | 'equal'; leftSize?: number; rightSize?: number }[];
	commit?: { hash: string; subject: string; body: string; author: string; authorEmail: string; authorDate: number; issueRules: IssueRule[] };
}

/** The same diff with the sides exchanged, like JetBrains' Swap Sides; changes are not applied from this view. */
export function swapSides(d: DiffData): DiffData {
	return {
		...d,
		left: d.right,
		right: d.left,
		leftTitle: d.rightTitle,
		rightTitle: d.leftTitle,
		leftMissing: d.rightMissing,
		rightMissing: d.leftMissing,
		mode: 'readonly',
		editable: false,
		lockable: false,
		readOnly: d.readOnly && { left: d.readOnly.right, right: d.readOnly.left },
		separators: d.separators && { left: d.separators.right, right: d.separators.left },
		revisions: d.revisions && { left: d.revisions.right, right: d.revisions.left },
		capabilities: { ...d.capabilities, revert: false, include: false, stage: false, unstage: false, acceptLeft: false, remove: false },
		excluded: [],
		chunkLists: undefined,
		review: undefined,
		focus: undefined,
	};
}

export interface Model {
	showWhitespace?: boolean;
	oldLines: string[];
	newLines: string[];
	chunks: DiffChunk[];
	keys: string[];
	hlOld: Segment[][];
	hlNew: Segment[][];
	words: Map<number, { oldRanges: { start: number; end: number }[]; newRanges: { start: number; end: number }[]; oldOffsets: number[]; newOffsets: number[] }>;
}

export function buildModel(d: DiffData, s: Settings): Model {
	const oldLines = splitLines(d.left ?? '');
	const newLines = splitLines(d.right ?? '');
	const lineChunks = diffLines(oldLines, newLines, { whitespace: s.whitespace });
	const chunks = s.highlight === 'split' ? splitChunks(lineChunks) : lineChunks;
	const keys = chunks.map((c) => chunkKey(c, oldLines, newLines));
	const lang = languageFor(d.path);
	const hlOld = highlightLines(d.left ?? '', lang, oldLines.length);
	const hlNew = highlightLines(d.right ?? '', lang, newLines.length);
	const words: Model['words'] = new Map();
	if (s.highlight === 'words' || s.highlight === 'split' || s.highlight === 'chars') {
		chunks.forEach((c, i) => {
			if (c.oldEnd === c.oldStart || c.newEnd === c.newStart || c.oldEnd - c.oldStart + c.newEnd - c.newStart > 400) {
				return;
			}
			const oldPart = oldLines.slice(c.oldStart, c.oldEnd).map(stripEol);
			const newPart = newLines.slice(c.newStart, c.newEnd).map(stripEol);
			const offsets = (lines: string[]) => {
				const out: number[] = [];
				let pos = 0;
				for (const l of lines) {
					out.push(pos);
					pos += l.length + 1;
				}
				return out;
			};
			const r = diffWords(oldPart.join('\n'), newPart.join('\n'), s.whitespace !== 'none', s.highlight === 'chars');
			words.set(i, { ...r, oldOffsets: offsets(oldPart), newOffsets: offsets(newPart) });
		});
	}
	return { oldLines, newLines, chunks, keys, hlOld, hlNew, words, showWhitespace: s.showWhitespace };
}

export const markClass = (el: HTMLElement) => ['ins', 'del', 'mod', 'excluded', 'current'].filter((c) => el.classList.contains(c)).join(' ');

export function chunkKind(c: DiffChunk): 'ins' | 'del' | 'mod' {
	if (c.oldStart === c.oldEnd) {
		return 'ins';
	}
	if (c.newStart === c.newEnd) {
		return 'del';
	}
	return 'mod';
}

export function lineHtml(m: Model, side: 'old' | 'new', lineIndex: number, chunkIndex?: number): string {
	const segs = side === 'old' ? m.hlOld[lineIndex] ?? [] : m.hlNew[lineIndex] ?? [];
	let marks: { start: number; end: number }[] = [];
	if (chunkIndex !== undefined) {
		const w = m.words.get(chunkIndex);
		if (w) {
			const c = m.chunks[chunkIndex];
			const k = side === 'old' ? lineIndex - c.oldStart : lineIndex - c.newStart;
			const offsets = side === 'old' ? w.oldOffsets : w.newOffsets;
			const lines = side === 'old' ? m.oldLines : m.newLines;
			const start = offsets[k];
			marks = rangesInLine(side === 'old' ? w.oldRanges : w.newRanges, start, start + stripEol(lines[lineIndex]).length);
		}
	}
	const html = renderSegments(segs, marks, 'wd', m.showWhitespace);
	return html || '&#8203;';
}

/** The code cell of a line; its indentation width (tabs count four columns) feeds "Show Indent Guides". */
function codeHtml(m: Model, side: 'old' | 'new', lineIndex: number, chunkIndex?: number): string {
	const text = (side === 'old' ? m.oldLines : m.newLines)[lineIndex] ?? '';
	const unit = indentUnit(m);
	const cols = indentColumns(text);
	const guides = Math.floor(cols / unit) * unit;
	return `<span class="code"${guides ? ` style="--ind:${guides}ch;--unit:${unit}ch"` : ''}>${lineHtml(m, side, lineIndex, chunkIndex)}</span>`;
}

function indentColumns(text: string): number {
	return [.../^[ \t]*/.exec(text)![0]].reduce((n, ch) => (ch === '\t' ? n + 4 - (n % 4) : n + 1), 0);
}

const units = new WeakMap<Model, number>();

/** The indentation step of a file for the indent guides: the smallest indentation of its lines, 2 to 8 columns. */
function indentUnit(m: Model): number {
	let unit = units.get(m);
	if (unit === undefined) {
		const steps = [...m.oldLines, ...m.newLines].map(indentColumns).filter((n) => n > 0);
		unit = Math.min(8, Math.max(2, steps.length ? Math.min(...steps.slice(0, 2000)) : 4));
		units.set(m, unit);
	}
	return unit;
}

export type Block = { type: 'equal'; oldStart: number; newStart: number; oldCount: number; newCount: number } | { type: 'fold'; oldStart: number; newStart: number; count: number } | { type: 'chunk'; index: number };

export function buildBlocks(m: Model, collapse: boolean, context: number, expanded: Set<number>): Block[] {
	const blocks: Block[] = [];
	let oldPos = 0;
	let newPos = 0;
	const pushEqual = (oldCount: number, newCount: number, atStart: boolean, atEnd: boolean) => {
		if (oldCount <= 0 && newCount <= 0) {
			return;
		}
		const count = oldCount;
		const head = atStart ? 0 : context;
		const tail = atEnd ? 0 : context;
		if (!collapse || oldCount !== newCount || count <= head + tail + 2 || expanded.has(oldPos)) {
			blocks.push({ type: 'equal', oldStart: oldPos, newStart: newPos, oldCount, newCount });
		} else {
			if (head) {
				blocks.push({ type: 'equal', oldStart: oldPos, newStart: newPos, oldCount: head, newCount: head });
			}
			const hidden = count - head - tail;
			blocks.push({ type: 'fold', oldStart: oldPos, newStart: newPos, count: hidden });
			if (tail) {
				blocks.push({ type: 'equal', oldStart: oldPos + head + hidden, newStart: newPos + head + hidden, oldCount: tail, newCount: tail });
			}
		}
		oldPos += oldCount;
		newPos += newCount;
	};
	m.chunks.forEach((c, i) => {
		pushEqual(c.oldStart - oldPos, c.newStart - newPos, oldPos === 0, false);
		oldPos = c.oldEnd;
		newPos = c.newEnd;
		blocks.push({ type: 'chunk', index: i });
	});
	pushEqual(m.oldLines.length - oldPos, m.newLines.length - newPos, oldPos === 0, true);
	return blocks;
}

/**
 * A chevron that applies a change; while Ctrl / Cmd is held it shows the append glyph and tooltip, like JetBrains'
 * append chevrons.
 */
function applyButton(action: string, key: string, title: string, appendTitle: string, glyph: string, appendGlyph = '<span class="codicon codicon-insert"></span>', removeTitle?: string): string {
	const remove = removeTitle ? ` data-remove-title="${escapeHtml(removeTitle)}"` : '';
	return `<button class="act" data-action="${action}" data-key="${key}" title="${escapeHtml(title)}" data-title="${escapeHtml(title)}" data-append-title="${escapeHtml(appendTitle)}"${remove}><span class="g-apply">${glyph}</span><span class="g-append">${appendGlyph}</span>${removeTitle ? '<span class="g-remove codicon codicon-close"></span>' : ''}</button>`;
}

/** Sets the tooltips of the chevrons for the append mode (Ctrl / Cmd held) and the remove mode (Shift held). */
export function applyAppendMode(): void {
	const append = document.body.classList.contains('append-mode');
	const remove = document.body.classList.contains('remove-mode');
	for (const el of document.querySelectorAll<HTMLElement>('.act[data-append-title]')) {
		el.title = (remove && el.dataset.removeTitle ? el.dataset.removeTitle : append ? el.dataset.appendTitle : el.dataset.title) ?? el.title;
	}
}

/**
 * Follows the modifier keys: while Ctrl / Cmd is held the chevrons turn into append chevrons, while Shift is held
 * (both sides editable) into remove buttons. Returns the cleanup.
 */
export function watchAppendMode(): () => void {
	const set = (append: boolean, remove: boolean) => {
		const body = document.body.classList;
		if (body.contains('append-mode') !== append || body.contains('remove-mode') !== remove) {
			body.toggle('append-mode', append);
			body.toggle('remove-mode', remove);
			applyAppendMode();
		}
	};
	const follow = (e: KeyboardEvent | MouseEvent) => set(e.ctrlKey || e.metaKey, e.shiftKey && !e.ctrlKey && !e.metaKey);
	const off = () => set(false, false);
	window.addEventListener('keydown', follow);
	window.addEventListener('keyup', follow);
	window.addEventListener('mousemove', follow);
	window.addEventListener('blur', off);
	return () => {
		window.removeEventListener('keydown', follow);
		window.removeEventListener('keyup', follow);
		window.removeEventListener('mousemove', follow);
		window.removeEventListener('blur', off);
	};
}

export interface SidesHtml {
	left: string;
	right: string;
	actions: string;
	bands: Map<number, string>;
}

export function renderSides(m: Model, blocks: Block[], d: DiffData, s: Settings, current: number, ann?: Annotations): SidesHtml {
	const left: string[] = [];
	const right: string[] = [];
	const actions: string[] = [];
	const bands = new Map<number, string>();
	const threads = buildThreads(d.review?.comments);
	const caps = d.capabilities;
	const excluded = new Set(d.excluded);
	const includeEnabled = caps.include && s.whitespace === 'none' && s.highlight !== 'split';
	const filler = `<div class="line filler">${annHtml(undefined, !!ann)}<span class="ln"></span><span class="code">&#8203;</span></div>`;
	const pad = (n: number) => (s.alignChanges && n > 0 ? filler.repeat(n) : '');
	for (const b of blocks) {
		if (b.type === 'equal') {
			if (s.alignChanges && b.oldCount !== b.newCount) {
				(b.oldCount < b.newCount ? left : right).push(pad(Math.abs(b.newCount - b.oldCount)));
			}
			for (let o = b.oldStart; o < b.oldStart + b.oldCount; o++) {
				left.push(`<div class="line">${annHtml(ann?.left?.[o], !!ann)}<span class="ln" data-oline="${o + 1}">${o + 1}</span>${codeHtml(m, 'old', o)}</div>`);
				if (threads.size) {
					left.push(threadHtml(threads, 'LEFT', o + 1, o + 1));
				}
			}
			for (let n = b.newStart; n < b.newStart + b.newCount; n++) {
				right.push(`<div class="line">${annHtml(ann?.right?.[n], !!ann)}<span class="ln" data-line="${n + 1}">${n + 1}</span>${codeHtml(m, 'new', n)}</div>`);
				if (threads.size) {
					right.push(threadHtml(threads, 'RIGHT', n + 1, n + 1));
				}
			}
		} else if (b.type === 'fold') {
			const fold = `<div class="fold" data-fold="${b.oldStart}"><span class="fold-label"><span class="codicon codicon-unfold"></span> ${escapeHtml(plural(b.count, '{0} unchanged line', '{0} unchanged lines'))}</span></div>`;
			left.push(fold);
			right.push(fold);
		} else {
			const c = m.chunks[b.index];
			const key = m.keys[b.index];
			const isExcluded = includeEnabled && (!d.included || excluded.has(key));
			const cls = `ch ${chunkKind(c)}${isExcluded ? ' excluded' : ''}${b.index === current ? ' current' : ''}`;
			bands.set(b.index, `band ${chunkKind(c)}${isExcluded ? ' excluded' : ''}${b.index === current ? ' current' : ''}`);
			const lineBox = (side: '-' | '+', offset: number) => {
				if (!includeEnabled || isExcluded) {
					return '';
				}
				const lk = chunkLineKey(key, side, offset);
				return `<input type="checkbox" class="line-inc" data-line-key="${lk}" title="${escapeHtml(t('Include this line into commit'))}" ${excluded.has(lk) ? '' : 'checked'}>`;
			};
			const oldLines: string[] = [];
			for (let i = c.oldStart; i < c.oldEnd; i++) {
				const off = excluded.has(chunkLineKey(key, '-', i - c.oldStart)) ? ' line-off' : '';
				oldLines.push(`<div class="line${off}">${annHtml(ann?.left?.[i], !!ann)}<span class="ln" data-oline="${i + 1}">${lineBox('-', i - c.oldStart)}${i + 1}</span>${codeHtml(m, 'old', i, b.index)}</div>`);
			}
			const newLines: string[] = [];
			for (let i = c.newStart; i < c.newEnd; i++) {
				const off = excluded.has(chunkLineKey(key, '+', i - c.newStart)) ? ' line-off' : '';
				newLines.push(`<div class="line${off}">${annHtml(ann?.right?.[i], !!ann)}<span class="ln" data-line="${i + 1}">${lineBox('+', i - c.newStart)}${i + 1}</span>${codeHtml(m, 'new', i, b.index)}</div>`);
			}
			const partial = !isExcluded && includeEnabled && [...excluded].some((k) => k.startsWith(`${key}#`));
			const listName = d.chunkLists?.[key];
			const listLabel = listName && listName !== d.fileList ? `<div class="chunk-cl"><span class="codicon codicon-list-unordered"></span> ${escapeHtml(listName)}</div>` : '';
			left.push(`<div class="${cls}" data-chunk="${b.index}">${oldLines.join('')}${pad(newLines.length - oldLines.length)}</div>`);
			right.push(`<div class="${cls}${listLabel ? ' other-list' : ''}" data-chunk="${b.index}">${listLabel}${newLines.join('')}${pad(oldLines.length - newLines.length)}</div>`);
			if (threads.size) {
				left.push(threadHtml(threads, 'LEFT', c.oldStart + 1, c.oldEnd));
				right.push(threadHtml(threads, 'RIGHT', c.newStart + 1, c.newEnd));
			}
			const leftActs: string[] = [];
			const rightActs: string[] = [];
			if (caps.revert) {
				leftActs.push(applyButton('revert', key, t('Revert (Ctrl/Cmd+click: Append)'), t('Append on the right'), '&raquo;', undefined, caps.remove ? t('Remove from the left') : undefined));
			}
			if (caps.acceptLeft) {
				rightActs.push(applyButton('acceptLeft', key, t('Replace on the left (Ctrl/Cmd+click: Append)'), t('Append on the left'), '&laquo;', undefined, caps.remove ? t('Remove from the right') : undefined));
			}
			if (caps.stage) {
				leftActs.push(`<button class="act" data-action="stage" data-key="${key}" title="${escapeHtml(t('Stage this change'))}"><span class="codicon codicon-add"></span></button>`);
			}
			if (caps.unstage) {
				leftActs.push(`<button class="act" data-action="unstage" data-key="${key}" title="${escapeHtml(t('Unstage this change'))}"><span class="codicon codicon-remove"></span></button>`);
			}
			if (includeEnabled) {
				rightActs.push(`<input type="checkbox" class="inc${partial ? ' partial' : ''}" data-key="${key}" title="${escapeHtml(t('Include into commit'))}" ${isExcluded ? '' : 'checked'}>`);
			}
			if (caps.include && !d.noChunkMove) {
				rightActs.push(`<button class="act move" data-action="move" data-key="${key}" title="${escapeHtml(listName ? t('Move to Another Changelist (now: {0})', listName) : t('Move to Another Changelist'))}"><span class="codicon codicon-arrow-swap"></span></button>`);
			}
			if (leftActs.length) {
				actions.push(`<div class="acts l" data-acts="${b.index}" data-pane="0">${leftActs.join('')}</div>`);
			}
			if (rightActs.length) {
				actions.push(`<div class="acts r" data-acts="${b.index}" data-pane="1">${rightActs.join('')}</div>`);
			}
		}
	}
	return { left: `<div class="content">${left.join('')}</div>`, right: `<div class="content">${right.join('')}</div>`, actions: actions.join(''), bands };
}

export function renderUnified(m: Model, blocks: Block[], d: DiffData, s: Settings, current: number, ann?: Annotations): string {
	const out: string[] = [];
	const threads = buildThreads(d.review?.comments);
	const caps = d.capabilities;
	const excluded = new Set(d.excluded);
	const includeEnabled = caps.include && s.whitespace === 'none' && s.highlight !== 'split';
	for (const b of blocks) {
		if (b.type === 'equal') {
			for (let k = 0; k < b.newCount; k++) {
				const o = b.oldStart + k;
				const n = b.newStart + k;
				const oldNumber = b.oldCount === b.newCount ? `<span class="ln" data-oline="${o + 1}">${o + 1}</span>` : '<span class="ln"></span>';
				out.push(`<div class="u-line eq">${annHtml(ann?.right?.[n], !!ann)}${oldNumber}<span class="ln" data-line="${n + 1}">${n + 1}</span>${codeHtml(m, 'new', n)}</div>`);
				if (threads.size) {
					out.push(threadHtml(threads, 'LEFT', o + 1, o + 1) + threadHtml(threads, 'RIGHT', n + 1, n + 1));
				}
			}
		} else if (b.type === 'fold') {
			out.push(`<div class="fold" data-fold="${b.oldStart}"><span class="fold-label"><span class="codicon codicon-unfold"></span> ${escapeHtml(plural(b.count, '{0} unchanged line', '{0} unchanged lines'))}</span></div>`);
		} else {
			const c = m.chunks[b.index];
			const key = m.keys[b.index];
			const isExcluded = includeEnabled && (!d.included || excluded.has(key));
			const actions: string[] = [];
			if (caps.revert) {
				actions.push(applyButton('revert', key, t('Revert'), t('Append on the right'), `&raquo; ${escapeHtml(t('Revert'))}`, `&raquo; ${escapeHtml(t('Append'))}`, caps.remove ? t('Remove from the left') : undefined));
			}
			if (caps.acceptLeft) {
				actions.push(applyButton('acceptLeft', key, t('Replace on the left (Ctrl/Cmd+click: Append)'), t('Append on the left'), `&laquo; ${escapeHtml(t('Accept'))}`, `&laquo; ${escapeHtml(t('Append'))}`, caps.remove ? t('Remove from the right') : undefined));
			}
			if (caps.stage) {
				actions.push(`<button class="act" data-action="stage" data-key="${key}" title="${escapeHtml(t('Stage this change'))}">+ ${escapeHtml(t('Stage'))}</button>`);
			}
			if (caps.unstage) {
				actions.push(`<button class="act" data-action="unstage" data-key="${key}" title="${escapeHtml(t('Unstage this change'))}">− ${escapeHtml(t('Unstage'))}</button>`);
			}
			if (includeEnabled) {
				const partialChunk = !isExcluded && [...excluded].some((k) => k.startsWith(`${key}#`));
				actions.push(`<label class="inc-label"><input type="checkbox" class="inc${partialChunk ? ' partial' : ''}" data-key="${key}" ${isExcluded ? '' : 'checked'}> ${escapeHtml(t('Include'))}</label>`);
			}
			if (caps.include && !d.noChunkMove) {
				const listName = d.chunkLists?.[key];
				actions.push(`<button class="act" data-action="move" data-key="${key}" title="${escapeHtml(t('Move to Another Changelist'))}">⇄ ${listName ? escapeHtml(listName) : escapeHtml(t('Changelist'))}</button>`);
			}
			const lineBox = (side: '-' | '+', offset: number) => {
				if (!includeEnabled || isExcluded) {
					return '';
				}
				const lk = chunkLineKey(key, side, offset);
				return `<input type="checkbox" class="line-inc" data-line-key="${lk}" title="${escapeHtml(t('Include this line into commit'))}" ${excluded.has(lk) ? '' : 'checked'}>`;
			};
			const off = (side: '-' | '+', offset: number) => (excluded.has(chunkLineKey(key, side, offset)) ? ' line-off' : '');
			const lines: string[] = [];
			for (let i = c.oldStart; i < c.oldEnd; i++) {
				lines.push(`<div class="u-line del${off('-', i - c.oldStart)}">${annHtml(ann?.left?.[i], !!ann)}<span class="ln" data-oline="${i + 1}">${lineBox('-', i - c.oldStart)}${i + 1}</span><span class="ln"></span>${codeHtml(m, 'old', i, b.index)}</div>`);
				lines.push(threadHtml(threads, 'LEFT', i + 1, i + 1));
			}
			for (let i = c.newStart; i < c.newEnd; i++) {
				lines.push(`<div class="u-line ins${off('+', i - c.newStart)}">${annHtml(ann?.right?.[i], !!ann)}<span class="ln"></span><span class="ln" data-line="${i + 1}">${lineBox('+', i - c.newStart)}${i + 1}</span>${codeHtml(m, 'new', i, b.index)}</div>`);
				lines.push(threadHtml(threads, 'RIGHT', i + 1, i + 1));
			}
			out.push(
				`<div class="u-chunk ${chunkKind(c)}${isExcluded ? ' excluded' : ''}${b.index === current ? ' current' : ''}" data-chunk="${b.index}">` +
					(actions.length ? `<div class="u-actions">${actions.join('')}</div>` : '') +
					lines.join('') +
					`</div>`,
			);
		}
	}
	return `<div class="content">${out.join('')}</div>`;
}
