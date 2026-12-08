import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { chunkLineKey, HighlightMode, WhitespaceMode } from '../../src/shared/diff';
import { chunkForLineChange, LineChange } from '../../src/shared/lineChanges';
import { linkIssues } from '../../src/shared/issueLinks';
import { filterMentions, mergeMentions, MentionUser } from '../../src/shared/mentions';
import { Annotations, applyAppendMode, buildBlocks, buildModel, DiffData, markClass, Problem, renderSides, renderUnified, RevisionInfo, Settings, swapSides, watchAppendMode } from '../common/diffRender';
import { Checkbox, Icon, IconButton, PopupMenu, Toolbar, useKeys } from '../common/components';
import { basename, dirname, fullDate } from '../common/format';
import { plural, t } from '../common/l10n';
import { LinkedPanes } from '../common/linkedPanes';
import { measureMarks, OverviewRuler } from '../common/overview';

/** How the viewer talks to its host: the diff window, or the differences pane of the folder diff (prefixed methods). */
export interface DiffRpc {
	call<T = unknown>(method: string, params?: unknown): Promise<T>;
	on<T>(name: string, handler: (data: T) => void): () => void;
}

/** A caret position in a pane, for Jump to Source (F4) at the same place. */
interface Caret {
	side: 'left' | 'right';
	line: number;
	column: number;
}

/**
 * JetBrains' diff viewer. `embedded`: shown below the table of Compare Directories, where F7 at the last change goes on
 * to the next file right away.
 */
export function DiffViewer({ rpc, embedded }: { rpc: DiffRpc; embedded?: boolean }) {
	const call = rpc.call;
	const on = rpc.on;
	const [raw, setData] = useState<DiffData | null>(null);
	const [swapped, setSwapped] = useState(false);
	const data = useMemo(() => (raw && swapped ? swapSides(raw) : raw), [raw, swapped]);
	const [error, setError] = useState<string | null>(null);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [current, setCurrent] = useState(0);
	const [expanded, setExpanded] = useState<Set<number>>(new Set());
	const bodyRef = useRef<HTMLDivElement>(null);
	const leftRef = useRef<HTMLDivElement>(null);
	const svgRef = useRef<SVGSVGElement>(null);
	const actsRef = useRef<HTMLDivElement>(null);
	const linksRef = useRef<LinkedPanes | undefined>(undefined);
	const bandsRef = useRef<Map<number, string>>(new Map());
	const focusRef = useRef<LineChange | undefined>(undefined);
	const appliedFocus = useRef(0);
	const [busy, setBusy] = useState(false);
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const [annotations, setAnnotations] = useState<Annotations | undefined>(undefined);
	const [composer, setComposer] = useState<{ line: number; side: 'LEFT' | 'RIGHT'; inReplyTo?: string; text: string; startLine?: number } | null>(null);
	const [edit, setEdit] = useState<string | null>(null);
	const editRef = useRef<HTMLTextAreaElement | null>(null);
	const editSel = useRef<[number, number]>([0, 0]);
	const editSave = useRef<{ timer?: number; text?: string }>({});
	const reattaching = useRef(false);
	const [hint, setHint] = useState<string | null>(null);
	const [editingComment, setEditingComment] = useState<{ id: string; text: string } | null>(null);
	const [reactMenu, setReactMenu] = useState<{ x: number; y: number; id: string } | null>(null);
	const [mentions, setMentions] = useState<MentionUser[] | null>(null);
	const searchedMentions = useRef(new Set<string>());
	const [annMenu, setAnnMenu] = useState<{ x: number; y: number; hash: string; side: 'left' | 'right' } | null>(null);
	const [paneMenu, setPaneMenu] = useState<{ x: number; y: number; side: 'left' | 'right'; chunk?: string; selection?: string; lines?: { key: string; lines: { key: string; selected: boolean }[] }[] } | null>(null);
	const [problemsMenu, setProblemsMenu] = useState<{ x: number; y: number } | null>(null);
	const armed = useRef<{ delta: number; at: number } | undefined>(undefined);
	const caret = useRef<Caret | undefined>(undefined);
	const rootRef = useRef<HTMLDivElement>(null);

	useEffect(() => watchAppendMode(), []);

	useEffect(() => {
		const apply = (d: DiffData) => {
			if (d.focus && d.focus.id !== appliedFocus.current) {
				appliedFocus.current = d.focus.id;
				focusRef.current = d.focus.change;
			}
			setData((prev) => {
				if (!prev || prev.path !== d.path || prev.fileIndex !== d.fileIndex) {
					setEdit(null);
					setExpanded(new Set());
					setCurrent(0);
					caret.current = undefined;
					if (bodyRef.current) {
						bodyRef.current.scrollTop = 0;
					}
				}
				return d;
			});
			setSettings((s) => s ?? d.settings);
			setError(null);
		};
		const off1 = on<DiffData>('data', apply);
		const off2 = on<string>('error', setError);
		call<DiffData>('ready').then(apply, (e) => setError(String(e)));
		return () => {
			off1();
			off2();
		};
	}, []);

	const stored = settings ?? raw?.settings;
	const s = stored && edit !== null ? { ...stored, alignChanges: false, collapse: false } : stored;
	const eol = /\r\n/.test(raw?.right ?? '') ? '\r\n' : '\n';
	const view = useMemo(() => (data && edit !== null ? { ...data, right: edit.replace(/\n/g, eol), review: undefined, chunkLists: undefined } : data), [data, edit, eol]);
	const model = useMemo(() => (view && s && !view.binary && !view.tooLarge ? buildModel(view, s) : null), [view, s?.whitespace, s?.highlight, s?.showWhitespace]);
	const blocks = useMemo(() => (model && s ? buildBlocks(model, s.collapse, s.context, expanded) : []), [model, s?.collapse, s?.context, expanded]);
	const html = useMemo(() => {
		if (!model || !view || !s) {
			return '';
		}
		const ann = s.annotate ? (swapped ? { left: annotations?.right, right: annotations?.left } : annotations ?? {}) : undefined;
		return s.sideBySide ? renderSides(model, blocks, view, s, current, ann) : renderUnified(model, blocks, view, s, current, ann);
	}, [model, blocks, view, s?.sideBySide, current, s?.annotate, s?.alignChanges, annotations]);

	const chunkActionRef = useRef<(a: string) => void>(() => undefined);
	useEffect(() => on<string>('chunkAction', (a) => chunkActionRef.current(a)), []);
	const [allProblems, setProblems] = useState<Problem[] | undefined>(undefined);
	useEffect(() => setProblems(raw?.problems), [raw]);
	useEffect(() => on<Problem[] | undefined>('problems', setProblems), []);
	const problemsLevel = settings?.problemsLevel ?? raw?.settings.problemsLevel ?? 'all';
	const problems = useMemo(() => (problemsLevel === 'none' ? [] : problemsLevel === 'errors' ? allProblems?.filter((p) => p.severity === 'error') : allProblems), [allProblems, problemsLevel]);

	const allInOne = !!s?.allInOne && (raw?.files.length ?? 0) > 1;
	const [aioFiles, setAioFiles] = useState<AioFile[] | null>(null);
	useEffect(() => {
		if (allInOne) {
			call<AioFile[]>('allFiles').then(setAioFiles, (e) => setError(String(e)));
		} else {
			setAioFiles(null);
		}
	}, [allInOne, raw]);

	/** F7 / Shift+F7 in the All-in-One Diff: the next or previous change, across the files. */
	const aioGo = (delta: number) => {
		const box = document.querySelector<HTMLElement>('.aio');
		if (!box) {
			return;
		}
		const top = box.getBoundingClientRect().top;
		const chunks = [...box.querySelectorAll<HTMLElement>('.u-chunk')];
		const pos = (el: HTMLElement) => el.getBoundingClientRect().top - top;
		const next = delta > 0 ? chunks.find((c) => pos(c) > 8) : [...chunks].reverse().find((c) => pos(c) < -8);
		if (next) {
			chunks.forEach((c) => c.classList.toggle('current', c === next));
			box.scrollTop += pos(next) - box.clientHeight / 3;
		}
	};

	const saveEdit = (text: string, now = false) => {
		const st = editSave.current;
		window.clearTimeout(st.timer);
		st.text = text;
		const flush = () => {
			if (st.text !== undefined) {
				const value = st.text.replace(/\n/g, eol);
				st.text = undefined;
				void call('editText', { text: value });
			}
		};
		if (now) {
			flush();
		} else {
			st.timer = window.setTimeout(flush, 400);
		}
	};

	const stopEditing = () => {
		const ta = editRef.current;
		if (ta && editSave.current.text !== undefined) {
			saveEdit(ta.value, true);
		}
		ta?.remove();
		editRef.current = null;
		setEdit(null);
	};

	/** JetBrains lets the user type in the local side of the diff: a transparent textarea over the highlighted lines. */
	const startEditing = (caret: number) => {
		if (!raw) {
			return;
		}
		editSel.current = [caret, caret];
		setEdit((raw.right ?? '').replace(/\r\n/g, '\n'));
	};

	const attachEditor = (master: HTMLElement) => {
		const content = (master.querySelector('.content') as HTMLElement | null) ?? master;
		const firstCode = content.querySelector('.line .code, .u-line:not(.del) .code') as HTMLElement | null;
		if (!firstCode || edit === null) {
			return;
		}
		let ta = editRef.current;
		if (!ta) {
			ta = document.createElement('textarea');
			ta.className = 'inline-editor';
			ta.spellcheck = false;
			ta.wrap = 'off';
			ta.addEventListener('input', () => {
				editSel.current = [ta!.selectionStart, ta!.selectionEnd];
				setEdit(ta!.value);
				saveEdit(ta!.value);
			});
			ta.addEventListener('keydown', (e) => {
				if (e.key === 'Escape') {
					e.preventDefault();
					stopEditing();
				} else if (e.key === 'Tab' && !e.shiftKey) {
					e.preventDefault();
					ta!.setRangeText('\t', ta!.selectionStart, ta!.selectionEnd, 'end');
					ta!.dispatchEvent(new Event('input'));
				}
				if (e.key !== 'F7' && e.key !== 'F4') {
					e.stopPropagation();
				}
			});
			ta.addEventListener('select', () => (editSel.current = [ta!.selectionStart, ta!.selectionEnd]));
			ta.addEventListener('keyup', () => (editSel.current = [ta!.selectionStart, ta!.selectionEnd]));
			ta.addEventListener('mouseup', () => (editSel.current = [ta!.selectionStart, ta!.selectionEnd]));
			ta.addEventListener('blur', () =>
				setTimeout(() => {
					if (!reattaching.current && document.activeElement !== editRef.current) {
						stopEditing();
					}
				}, 0),
			);
			editRef.current = ta;
			ta.value = edit;
		} else if (ta.value !== edit) {
			ta.value = edit;
		}
		const row = firstCode.parentElement as HTMLElement;
		const lines = edit.split('\n').length;
		ta.style.top = `${row.offsetTop}px`;
		ta.style.left = `${firstCode.offsetLeft}px`;
		ta.style.lineHeight = `${row.offsetHeight}px`;
		ta.style.height = `${lines * row.offsetHeight}px`;
		ta.style.width = `${Math.max(content.scrollWidth, master.clientWidth) - firstCode.offsetLeft}px`;
		reattaching.current = true;
		content.appendChild(ta);
		ta.focus({ preventScroll: true });
		ta.setSelectionRange(editSel.current[0], editSel.current[1]);
		reattaching.current = false;
	};

	useEffect(() => {
		setAnnotations(undefined);
		if (s?.annotate && raw && !raw.binary && !raw.tooLarge) {
			call<Annotations>('blame').then(setAnnotations, () => undefined);
		}
	}, [s?.annotate, raw?.path, raw?.fileIndex, raw?.right, raw?.left]);

	const placeActions = () => {
		const links = linksRef.current;
		const layer = actsRef.current;
		if (!links || !layer) {
			return;
		}
		for (const el of layer.querySelectorAll<HTMLElement>('.acts')) {
			const box = links.visibleBox(Number(el.dataset.pane), Number(el.dataset.acts));
			const visible = !!box && box.top + 24 > 0 && box.top < layer.clientHeight;
			el.style.display = visible ? '' : 'none';
			if (box) {
				el.style.top = `${Math.max(0, box.top)}px`;
			}
		}
	};

	useEffect(() => {
		const master = bodyRef.current;
		if (!master) {
			return;
		}
		const top = master.scrollTop;
		if (typeof html === 'string') {
			master.innerHTML = html;
		} else {
			master.innerHTML = html.right;
			if (leftRef.current) {
				leftRef.current.innerHTML = html.left;
			}
			if (actsRef.current) {
				actsRef.current.innerHTML = html.actions;
			}
			bandsRef.current = html.bands;
		}
		master.scrollTop = top;
		if (edit !== null) {
			attachEditor(master);
		}
		for (const box of rootPartial()) {
			box.indeterminate = true;
		}
		applyAppendMode();
		linksRef.current?.refresh();
	}, [html, edit === null]);

	const problemIndex = useRef(-1);
	useEffect(() => {
		const master = bodyRef.current;
		problemIndex.current = -1;
		if (!master) {
			return;
		}
		for (const el of master.querySelectorAll<HTMLElement>('.diag-error, .diag-warning')) {
			el.classList.remove('diag-error', 'diag-warning');
			el.removeAttribute('title');
		}
		if (swapped) {
			return;
		}
		for (const p of problems ?? []) {
			for (let line = p.line; line <= Math.min(p.endLine, p.line + 50); line++) {
				const row = master.querySelector<HTMLElement>(`.ln[data-line="${line}"]`)?.parentElement;
				if (row) {
					row.classList.add(p.severity === 'error' ? 'diag-error' : 'diag-warning');
					row.title = row.title ? `${row.title}\n${p.message}` : p.message;
				}
			}
		}
	}, [html, problems, swapped]);

	/** F2 / Shift+F2: the next or previous line with an error or warning, like JetBrains' Next Highlighted Error. */
	const goToProblem = (delta: number) => {
		const master = bodyRef.current;
		if (!master) {
			return;
		}
		const rows = [...master.querySelectorAll<HTMLElement>(s?.errorsOnly ? '.diag-error' : '.diag-error, .diag-warning')];
		if (!rows.length) {
			return;
		}
		const i = problemIndex.current < 0 && delta < 0 ? rows.length - 1 : (((problemIndex.current + delta) % rows.length) + rows.length) % rows.length;
		problemIndex.current = i;
		const next = rows[i];
		const pos = (el: HTMLElement) => el.getBoundingClientRect().top - master.getBoundingClientRect().top;
		if (next) {
			master.scrollTop += pos(next) - master.clientHeight / 3;
			linksRef.current?.refresh();
			next.classList.add('flash');
			setTimeout(() => next.classList.remove('flash'), 800);
			setHint(next.title.split('\n')[0]);
		}
	};

	const rootPartial = () => [...document.querySelectorAll<HTMLInputElement>('input.inc.partial')];

	const settingsRef = useRef(s);
	settingsRef.current = s;
	useEffect(() => {
		if (linksRef.current) {
			linksRef.current.synced = s?.syncScroll !== false;
		}
	}, [s?.syncScroll]);
	const sideBySide = !!s?.sideBySide;
	const loaded = !!data && !!s;
	useEffect(() => {
		const master = bodyRef.current;
		if (!master) {
			return;
		}
		const panes = sideBySide && leftRef.current ? [leftRef.current, master] : [master];
		const dividers = sideBySide && svgRef.current ? [svgRef.current] : [];
		const links = new LinkedPanes(panes, dividers, (_k, i) => bandsRef.current.get(i), placeActions);
		links.synced = settingsRef.current?.syncScroll !== false;
		linksRef.current = links;
		links.refresh();
		return () => {
			links.dispose();
			linksRef.current = undefined;
		};
	}, [sideBySide, loaded]);

	const update = (patch: Partial<Settings>) => {
		if (patch.syncScroll !== undefined && linksRef.current) {
			linksRef.current.synced = patch.syncScroll;
		}
		const next = { ...stored!, ...patch };
		setSettings(next);
		void call('saveSettings', patch);
	};

	/** GitLab attachments pasted or dropped into the comment: uploaded and linked as Markdown. */
	const uploadInto = (files?: FileList | null) => {
		if (!files?.length || !data?.review?.canUpload) {
			return;
		}
		for (const file of [...files]) {
			void file.arrayBuffer().then(async (buf) => {
				const bytes = new Uint8Array(buf);
				let binary = '';
				for (let i = 0; i < bytes.length; i += 0x8000) {
					binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
				}
				const md = await call<string | undefined>('uploadFile', { name: file.name, data: btoa(binary) });
				if (md) {
					setComposer((c) => (c ? { ...c, text: `${c.text}${c.text && !c.text.endsWith('\n') ? '\n' : ''}${md}` } : c));
				}
			});
		}
	};

	const act = async (method: string, params: unknown) => {
		setBusy(true);
		try {
			await call(method, params);
		} catch (e) {
			setError(String((e as Error).message ?? e));
		} finally {
			setBusy(false);
		}
	};

	/** Scrolls to the next or previous review thread in either pane, like JetBrains' comment navigation. */
	const goToComment = (delta: number) => {
		const panes = [bodyRef.current, leftRef.current].filter((p): p is HTMLDivElement => !!p && p.offsetParent !== null);
		const threads = panes.flatMap((pane) => [...pane.querySelectorAll<HTMLElement>('.thread')].map((el) => ({ pane, el, top: el.offsetTop - pane.scrollTop })));
		const sorted = threads.sort((a, b) => a.top - b.top);
		const next = delta > 0 ? sorted.find((x) => x.top > 8) : [...sorted].reverse().find((x) => x.top < -8);
		if (next) {
			next.pane.scrollTop += next.top - next.pane.clientHeight / 3;
			next.el.classList.add('flash');
			setTimeout(() => next.el.classList.remove('flash'), 800);
		}
	};

	chunkActionRef.current = (a: string) => {
		const key = model?.keys[current];
		const left = a === 'acceptLeft' || a === 'appendLeft';
		if (key && data && (left ? data.capabilities.acceptLeft : data.capabilities.revert) && !swapped) {
			void act(left ? 'acceptLeftChunk' : 'revertChunk', { key, whitespace: s?.whitespace, split: s?.highlight === 'split', append: a === 'append' || a === 'appendLeft' });
		}
	};

	/** Where Jump to Source (F4) opens the file, like JetBrains at the caret: the inline editor's caret, the clicked place, else the current change. */
	const sourcePosition = (): { line: number; column?: number; side?: 'left' | 'right' } => {
		const ta = editRef.current;
		if (edit !== null && ta) {
			const before = ta.value.slice(0, ta.selectionStart).split('\n');
			return { line: before.length, column: before[before.length - 1].length, side: 'right' };
		}
		const at = caret.current;
		if (at) {
			return { line: at.line, column: at.column, side: swapped ? (at.side === 'left' ? 'right' : 'left') : at.side };
		}
		const c = model?.chunks[current];
		return { line: c ? (swapped ? c.oldStart : c.newStart) + 1 : 1 };
	};

	/**
	 * The changed lines of the selection (or the clicked line) by chunk, each line of those chunks with whether it is
	 * selected, for JetBrains' Split Chunks and Include Selected Lines into Commit.
	 */
	const selectedLines = (clicked: HTMLElement): { key: string; lines: { key: string; selected: boolean }[] }[] | undefined => {
		if (!model || swapped || !data?.capabilities.include || s?.whitespace !== 'none' || s?.highlight === 'split') {
			return undefined;
		}
		const rowSelector = '[data-chunk] .line, [data-chunk] .u-line';
		const sel = window.getSelection();
		const rows: HTMLElement[] = [];
		if (sel && sel.rangeCount && !sel.isCollapsed) {
			const range = sel.getRangeAt(0);
			rows.push(...[...document.querySelectorAll<HTMLElement>(rowSelector)].filter((row) => range.intersectsNode(row)));
		}
		const own = clicked.closest(rowSelector) as HTMLElement | null;
		if (!rows.length && own) {
			rows.push(own);
		}
		const picked = new Map<number, Set<string>>();
		for (const row of rows) {
			const index = Number((row.closest('[data-chunk]') as HTMLElement).dataset.chunk);
			const c = model.chunks[index];
			const old = row.closest('.pane.l') ? true : row.classList.contains('u-line') && row.classList.contains('del');
			const ln = row.querySelector(old ? '[data-oline]' : '[data-line]') as HTMLElement | null;
			const n = Number(old ? ln?.dataset.oline : ln?.dataset.line);
			if (!c || !n) {
				continue;
			}
			const set = picked.get(index) ?? new Set<string>();
			set.add(chunkLineKey(model.keys[index], old ? '-' : '+', n - 1 - (old ? c.oldStart : c.newStart)));
			picked.set(index, set);
		}
		const out = [...picked].map(([index, set]) => {
			const c = model.chunks[index];
			const key = model.keys[index];
			const keys = [...Array.from({ length: c.oldEnd - c.oldStart }, (_, i) => chunkLineKey(key, '-', i)), ...Array.from({ length: c.newEnd - c.newStart }, (_, i) => chunkLineKey(key, '+', i))];
			return { key, lines: keys.map((k) => ({ key: k, selected: set.has(k) })) };
		});
		return out.length ? out : undefined;
	};

	/** The line and column of a click in a pane (the side as shown). */
	const caretAt = (e: MouseEvent): Caret | undefined => {
		const target = e.target as HTMLElement;
		const row = target.closest('.line, .u-line') as HTMLElement | null;
		const code = row?.querySelector('.code') as HTMLElement | null;
		if (!row || !code || row.classList.contains('filler')) {
			return undefined;
		}
		const left = row.closest('.pane.l') ? true : row.classList.contains('u-line') ? row.classList.contains('del') : false;
		const ln = row.querySelector(left ? '[data-oline]' : '[data-line]') as HTMLElement | null;
		const line = Number(left ? ln?.dataset.oline : ln?.dataset.line);
		if (!line) {
			return undefined;
		}
		const pos = (document as any).caretRangeFromPoint?.(e.clientX, e.clientY) as Range | null;
		let column = 0;
		if (pos && code.contains(pos.startContainer)) {
			const r = document.createRange();
			r.setStart(code, 0);
			r.setEnd(pos.startContainer, pos.startOffset);
			column = r.toString().replace(/​/g, '').length;
		}
		return { side: left ? 'left' : 'right', line, column };
	};

	const scrollToChunk = (i: number) => {
		linksRef.current?.reveal(i);
	};

	const go = (delta: number) => {
		caret.current = undefined;
		if (!model) {
			return;
		}
		const next = current + delta;
		if (next < 0 || next >= model.chunks.length) {
			if (data && data.files.length > 1 && (embedded || s?.goToNextFile !== false)) {
				const f = data.fileIndex + delta;
				if (f >= 0 && f < data.files.length) {
					if (embedded || (armed.current && armed.current.delta === delta && Date.now() - armed.current.at < 4000)) {
						armed.current = undefined;
						setHint(null);
						void navigate(f);
					} else {
						armed.current = { delta, at: Date.now() };
						setHint(delta > 0 ? t('Press F7 again to go to the next file') : t('Press Shift+F7 again to go to the previous file'));
						setTimeout(() => setHint((h) => (armed.current ? h : null)), 4000);
					}
				}
			}
			return;
		}
		armed.current = undefined;
		setHint(null);
		setCurrent(next);
		setTimeout(() => scrollToChunk(next), 0);
	};

	const navigate = async (index: number) => {
		const d = await call<DiffData | undefined>('navigate', { index });
		if (d) {
			setData(d);
			setExpanded(new Set());
			setCurrent(0);
			if (bodyRef.current) {
				bodyRef.current.scrollTop = 0;
			}
		}
	};

	useEffect(() => {
		if (model && model.chunks.length) {
			setTimeout(() => scrollToChunk(Math.min(current, model.chunks.length - 1)), 0);
		}
	}, [data?.path, data?.fileIndex]);

	useEffect(() => {
		const focus = focusRef.current;
		if (!focus || !model) {
			return;
		}
		focusRef.current = undefined;
		const i = chunkForLineChange(model.chunks, focus);
		if (i >= 0) {
			setCurrent(i);
			setTimeout(() => scrollToChunk(i), 0);
		}
	}, [model]);

	useKeys(
		(e) => {
			const inText = (e.target as HTMLElement).tagName === 'TEXTAREA' || (e.target as HTMLElement).tagName === 'INPUT';
			if (!inText && edit === null && (e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'z' || (e.key.toLowerCase() === 'y' && e.ctrlKey))) {
				e.preventDefault();
				void act(e.shiftKey || e.key.toLowerCase() === 'y' ? 'redo' : 'undo', {});
				return;
			}
			if (e.key === 'F7') {
				e.preventDefault();
				if (allInOne) {
					aioGo(e.shiftKey ? -1 : 1);
				} else {
					go(e.shiftKey ? -1 : 1);
				}
			} else if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && data) {
				e.preventDefault();
				const f = data.fileIndex + (e.key === 'ArrowRight' ? 1 : -1);
				if (f >= 0 && f < data.files.length) {
					void navigate(f);
				}
			} else if (e.key.toLowerCase() === 'd' && e.shiftKey && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				const gear = document.querySelector('button[title="' + t('Diff Settings') + '"]') as HTMLElement | null;
				const r = gear?.getBoundingClientRect();
				setMenu(r ? { x: Math.max(0, r.right - 240), y: r.bottom + 2 } : { x: 40, y: 40 });
			} else if (e.key === 'Tab' && e.ctrlKey && e.shiftKey && sideBySide) {
				e.preventDefault();
				const target = document.activeElement && leftRef.current?.contains(document.activeElement) ? bodyRef.current : leftRef.current;
				target?.focus();
			} else if (e.key === 'F2' && problems?.length) {
				e.preventDefault();
				goToProblem(e.shiftKey ? -1 : 1);
			} else if (data?.review && e.altKey && (e.metaKey || e.ctrlKey) && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
				e.preventDefault();
				goToComment(e.key === 'ArrowDown' ? 1 : -1);
			} else if (e.key === 'F4' || (e.key === 'ArrowDown' && (e.metaKey || e.ctrlKey))) {
				e.preventDefault();
				void call('openSource', sourcePosition());
			} else if (e.key === 'F1') {
				e.preventDefault();
				void call('help');
			}
		},
	);

	const onBodyClick = (e: MouseEvent) => {
		const entry = e.target as HTMLElement;
		const clicked = caretAt(e);
		if (clicked) {
			caret.current = clicked;
		}
		const annotation = entry.closest('.ann[data-hash]') as HTMLElement | null;
		if (annotation) {
			void call('showInLog', { hash: annotation.dataset.hash });
			return;
		}
		if (data?.review) {
			const mention = entry.closest('[data-mention]') as HTMLElement | null;
			if (mention) {
				void call('openProfile', { login: mention.dataset.mention });
				return;
			}
			const editBtn = entry.closest('[data-edit-comment]') as HTMLElement | null;
			if (editBtn) {
				const c = data.review.comments.find((x) => x.id === editBtn.dataset.editComment);
				if (c) {
					setComposer(null);
					setEditingComment({ id: c.id, text: c.body });
				}
				return;
			}
			const deleteBtn = entry.closest('[data-delete-comment]') as HTMLElement | null;
			if (deleteBtn) {
				void act('deleteComment', { id: deleteBtn.dataset.deleteComment });
				return;
			}
			const reaction = entry.closest('[data-reaction]') as HTMLElement | null;
			if (reaction) {
				void act('reactComment', { id: reaction.dataset.react, reaction: reaction.dataset.reaction });
				return;
			}
			const reactBtn = entry.closest('[data-react-menu]') as HTMLElement | null;
			if (reactBtn) {
				setReactMenu({ x: e.clientX, y: e.clientY, id: reactBtn.dataset.reactMenu! });
				return;
			}
			const resolve = entry.closest('[data-resolve]') as HTMLElement | null;
			if (resolve) {
				void act('resolveThread', { thread: resolve.dataset.resolve, resolved: resolve.dataset.resolved === '1' });
				return;
			}
			const suggest = entry.closest('[data-suggest]') as HTMLElement | null;
			if (suggest) {
				void act('applySuggestion', { id: suggest.dataset.suggest, commit: suggest.dataset.commit === '1' });
				return;
			}
			const reply = entry.closest('[data-reply]') as HTMLElement | null;
			if (reply) {
				setComposer({ line: Number(reply.dataset.rline), side: reply.dataset.rside as 'LEFT' | 'RIGHT', inReplyTo: reply.dataset.reply, text: '' });
				return;
			}
			const ln = entry.closest('.ln') as HTMLElement | null;
			if (ln && (ln.dataset.line || ln.dataset.oline)) {
				const line = Number(ln.dataset.line ?? ln.dataset.oline);
				const side = ln.dataset.line ? 'RIGHT' : 'LEFT';
				if (e.shiftKey && composer && !composer.inReplyTo && composer.side === side) {
					const first = Math.min(composer.startLine ?? composer.line, line);
					const last = Math.max(composer.line, line);
					setComposer({ ...composer, startLine: first < last ? first : undefined, line: last });
				} else {
					setComposer({ line, side, text: '' });
				}
				return;
			}
		}
		const fold = entry.closest('[data-fold]') as HTMLElement | null;
		if (fold) {
			const next = new Set(expanded);
			next.add(Number(fold.dataset.fold));
			setExpanded(next);
			return;
		}
		const btn = entry.closest('[data-action]') as HTMLElement | null;
		if (btn && !busy) {
			const action = btn.dataset.action!;
			const key = btn.dataset.key!;
			if (action === 'move') {
				void act('moveChunk', { key });
				return;
			}
			if (e.shiftKey && btn.dataset.removeTitle) {
				void act('removeChunk', { key, side: action === 'revert' ? 'left' : 'right', whitespace: s!.whitespace, split: s!.highlight === 'split' });
				return;
			}
			const append = e.ctrlKey || e.metaKey;
			void act(action === 'revert' ? 'revertChunk' : action === 'acceptLeft' ? 'acceptLeftChunk' : action === 'stage' ? 'stageChunk' : 'unstageChunk', { key, whitespace: s!.whitespace, split: s!.highlight === 'split', append });
			return;
		}
		if (entry instanceof HTMLInputElement && entry.classList.contains('line-inc')) {
			void act('toggleLine', { key: entry.dataset.lineKey, included: entry.checked });
			return;
		}
		if (entry instanceof HTMLInputElement && entry.classList.contains('inc')) {
			void act('toggleChunk', { key: entry.dataset.key, included: entry.checked, whitespace: s!.whitespace, split: s!.highlight === 'split' });
			return;
		}
		const chunk = entry.closest('[data-chunk]') as HTMLElement | null;
		if (chunk) {
			setCurrent(Number(chunk.dataset.chunk));
		}
		const code = entry.closest('.pane.r .line .code, .diff-body.unified .u-line:not(.del) .code') as HTMLElement | null;
		if (code && edit === null && raw?.editable && !swapped && !window.getSelection()?.toString()) {
			const ln = code.parentElement?.querySelector('[data-line]') as HTMLElement | null;
			const line = Number(ln?.dataset.line ?? 0) - 1;
			if (line >= 0) {
				const lines = (raw.right ?? '').replace(/\r\n/g, '\n').split('\n');
				const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
				const pos = (document as any).caretRangeFromPoint?.(e.clientX, e.clientY) as Range | null;
				let column = lines[line]?.length ?? 0;
				if (pos && code.contains(pos.startContainer)) {
					const r = document.createRange();
					r.setStart(code, 0);
					r.setEnd(pos.startContainer, pos.startOffset);
					column = Math.min(r.toString().length, column);
				}
				startEditing(start + column);
			}
		}
	};

	const onBodyDblClick = (e: MouseEvent) => {
		const element = e.target as HTMLElement;
		if (element.tagName === 'TEXTAREA') {
			return;
		}
		const line = element.closest('.line, .u-line') as HTMLElement | null;
		const ln = line?.querySelector(swapped ? '[data-oline]' : '[data-line]') as HTMLElement | null;
		if (ln && data?.capabilities.source) {
			void call('openSource', { line: Number(ln.dataset.line ?? ln.dataset.oline) });
		}
	};

	if (error && !data) {
		return <div class="jg-empty jg-error">{error}</div>;
	}
	if (!data || !s) {
		return <div class="jg-empty">{t('Loading…')}</div>;
	}
	const chunkCount = model?.chunks.length ?? 0;
	const identical = model && chunkCount === 0;
	const eolOnly = identical && data.left !== data.right && !data.leftMissing && !data.rightMissing;
	const lineCount = Math.max(model?.oldLines.length ?? 0, model?.newLines.length ?? 0);
	const lnWidth = `${Math.max(3, String(lineCount).length) + 1 + (data.capabilities.include ? 2 : 0)}ch`;
	const file = data.files[data.fileIndex];
	/** The title of a side; for a revision a link to the commit in the log with its message, author, date and full hash. */
	const sideTitle = (side: 'left' | 'right', text: string) => {
		const rev = data.revisions?.[side];
		return rev ? (
			<a class="jg-link rev-link" title={revisionTooltip(rev)} onClick={() => void call('showInLog', { hash: rev.hash })}>
				{text}
			</a>
		) : (
			text
		);
	};
	/** JetBrains' highlighting level of the problems of the local file. */
	const levelItems = () =>
		(['none', 'errors', 'all'] as const).map((level) => ({ label: `${problemsLevel === level ? '● ' : '   '}${levelLabel(level)}`, onClick: () => update({ problemsLevel: level }) }));
	const problemsMenuItems = () => [
		{ label: `   ${t('Next Problem (F2)')}`, onClick: () => goToProblem(1) },
		{ label: `   ${t('Previous Problem (Shift+F2)')}`, onClick: () => goToProblem(-1) },
		'sep' as const,
		{ heading: t('Highlighting Level') },
		...levelItems(),
	];
	/** Read-only marker and the line separators when they differ between the sides. */
	const sideBadges = (side: 'left' | 'right') => (
		<>
			{data.readOnly?.[side] && (
				<span class="side-badge read-only" title={t('The file is read-only.')}>
					<Icon name="lock" /> {t('read-only')}
				</span>
			)}
			{data.separators?.[side] && (
				<span class="side-badge eol" title={t('Line separators: {0}', data.separators[side]!)}>
					{data.separators[side]}
				</span>
			)}
		</>
	);

	if (allInOne) {
		return (
			<div class="diff-view">
				<Toolbar>
					<IconButton icon="arrow-up" title={t('Previous Difference (Shift+F7)')} onClick={() => aioGo(-1)} />
					<IconButton icon="arrow-down" title={t('Next Difference (F7)')} onClick={() => aioGo(1)} />
					<span class="sep" />
					<IconButton icon="list-flat" title={t('All-in-One Diff')} active onClick={() => update({ allInOne: false })} />
					<select title={t('Whitespace')} data-overflow={1} value={s.whitespace} onChange={(e) => update({ whitespace: (e.target as HTMLSelectElement).value as WhitespaceMode })}>
						<option value="none">{t('Do not ignore')}</option>
						<option value="trim">{t('Trim whitespaces')}</option>
						<option value="all">{t('Ignore whitespaces')}</option>
						<option value="emptyLines">{t('Ignore whitespaces and empty lines')}</option>
						<option value="formatting">{t('Ignore formatting')}</option>
						<option value="imports">{t('Ignore imports and formatting')}</option>
					</select>
					<select title={t('Highlighting')} data-overflow={1} value={s.highlight} onChange={(e) => update({ highlight: (e.target as HTMLSelectElement).value as HighlightMode })}>
						<option value="words">{t('Highlight words')}</option>
						<option value="lines">{t('Highlight lines')}</option>
						<option value="chars">{t('Highlight characters')}</option>
						<option value="none">{t('Do not highlight')}</option>
					</select>
					<span class="spacer" />
					<span class="jg-muted counter" data-overflow={-2}>{plural(data.files.length, '{0} file', '{0} files')}</span>
				</Toolbar>
				<AllInOne
					files={aioFiles}
					settings={s}
					onOpen={(i) => {
						update({ allInOne: false });
						void navigate(i);
					}}
				/>
			</div>
		);
	}

	return (
		<div class={`diff-view${embedded ? ' embedded' : ''}`} ref={rootRef}>
			<Toolbar>
				<IconButton icon="arrow-up" title={t('Previous Difference (Shift+F7)')} overflow="never" disabled={!chunkCount && !embedded} onClick={() => go(-1)} />
				<IconButton icon="arrow-down" title={t('Next Difference (F7)')} overflow="never" disabled={!chunkCount && !embedded} onClick={() => go(1)} />
				{data.files.length > 1 && (
					<>
						<span class="sep" />
						<IconButton icon="arrow-left" title={t('Previous File (Alt+Left)')} overflow={3} disabled={data.fileIndex === 0} onClick={() => navigate(data.fileIndex - 1)} />
						<select class="file-select" title={t('File')} data-overflow={2} value={data.fileIndex} onChange={(e) => navigate(Number((e.target as HTMLSelectElement).value))}>
							{data.files.map((f, i) => (
								<option value={i}>
									{basename(f.path)} {dirname(f.path) ? `(${dirname(f.path)})` : ''}
								</option>
							))}
						</select>
						<IconButton icon="arrow-right" title={t('Next File (Alt+Right)')} overflow={3} disabled={data.fileIndex >= data.files.length - 1} onClick={() => navigate(data.fileIndex + 1)} />
						<span class="jg-muted counter" data-overflow={-2}>
							{data.fileIndex + 1}/{data.files.length}
						</span>
						<IconButton icon="list-flat" title={t('All-in-One Diff')} onClick={() => update({ allInOne: true })} />
					</>
				)}
				<span class="sep" />
				<select title={t('Viewer')} data-overflow={1} value={s.sideBySide ? 'side' : 'unified'} onChange={(e) => update({ sideBySide: (e.target as HTMLSelectElement).value === 'side' })}>
					<option value="side">{t('Side-by-side viewer')}</option>
					<option value="unified">{t('Unified viewer')}</option>
				</select>
				<select title={t('Whitespace')} data-overflow={1} value={s.whitespace} onChange={(e) => update({ whitespace: (e.target as HTMLSelectElement).value as WhitespaceMode })}>
					<option value="none">{t('Do not ignore')}</option>
					<option value="trim">{t('Trim whitespaces')}</option>
					<option value="all">{t('Ignore whitespaces')}</option>
					<option value="emptyLines">{t('Ignore whitespaces and empty lines')}</option>
					<option value="formatting">{t('Ignore formatting')}</option>
					<option value="imports">{t('Ignore imports and formatting')}</option>
				</select>
				<select title={t('Highlighting')} data-overflow={1} value={s.highlight} onChange={(e) => update({ highlight: (e.target as HTMLSelectElement).value as HighlightMode })}>
					<option value="words">{t('Highlight words')}</option>
					<option value="lines">{t('Highlight lines')}</option>
					<option value="split">{t('Highlight split changes')}</option>
					<option value="chars">{t('Highlight characters')}</option>
					<option value="none">{t('Do not highlight')}</option>
				</select>
				<IconButton icon="arrow-swap" title={t('Swap Sides')} active={swapped} onClick={() => setSwapped(!swapped)} />
				<IconButton icon="fold" title={t('Collapse unchanged fragments')} active={s.collapse} onClick={() => update({ collapse: !s.collapse })} />
				<IconButton
					icon="settings-gear"
					title={t('Diff Settings')}
					overflow={2}
					onClick={(e) => {
						const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
						setMenu({ x: Math.max(0, r.right - 240), y: r.bottom + 2 });
					}}
				/>
				<span class="spacer" />
				{data.capabilities.include && (
					<Checkbox checked={data.included} onChange={(v) => act('includeFile', { included: v })} label={t('Include into commit')} overflow={2} />
				)}
				<span class="jg-muted counter" data-overflow={-2}>{data.binary ? t('binary') : identical ? t('no differences') : plural(chunkCount, '{0} difference', '{0} differences')}</span>
				{!swapped && !!allProblems?.length && (
					<button
						class={`jg-btn problems-btn level-${problemsLevel}`}
						data-overflow={1}
						title={`${t('Next Problem (F2), Previous Problem (Shift+F2)')}\n${t('Highlighting level: {0}', levelLabel(problemsLevel))}`}
						onClick={(e) => {
							const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
							setProblemsMenu({ x: Math.max(0, r.right - 240), y: r.bottom + 2 });
						}}
					>
						{allProblems.some((p) => p.severity === 'error') && (
							<span class="diag-count error">
								<Icon name="error" /> {allProblems.filter((p) => p.severity === 'error').length}
							</span>
						)}
						{allProblems.some((p) => p.severity === 'warning') && (
							<span class="diag-count warning">
								<Icon name="warning" /> {allProblems.filter((p) => p.severity === 'warning').length}
							</span>
						)}
					</button>
				)}
				{data.lockable && !swapped && (
					<IconButton icon={data.locked ? 'lock' : 'unlock'} title={data.locked ? t('Enable Editing') : t('Disable Editing')} active={data.locked} onClick={() => void call<DiffData>('setLocked', { locked: !data.locked }).then(setData)} />
				)}
				<IconButton icon="go-to-file" title={t('Jump to Source (F4)')} disabled={!data.capabilities.source} onClick={() => call('openSource', sourcePosition())} />
				{data.review && (
					<>
						<IconButton icon="comment-unresolved" title={t('Previous Comment')} onClick={() => goToComment(-1)} />
						<IconButton icon="comment" title={t('Next Comment')} onClick={() => goToComment(1)} />
					</>
				)}
				{!!data.repoName && <IconButton icon="history" title={t('Show History')} onClick={() => call('showHistory')} />}
				<IconButton icon="split-horizontal" title={t('Open in VS Code Diff Editor')} overflow={-1} onClick={() => call('openNative')} />
				{data.externalDiff && <IconButton icon="link-external" title={data.externalDiffNames?.length ? t('Show Diff in External Tool ({0})', data.externalDiffNames.join(', ')) : t('Show Diff in External Tool')} onClick={() => call('openExternal')} />}
				<IconButton icon="question" title={t('Help (F1)')} overflow={-1} onClick={() => call('help')} />
			</Toolbar>
			{error && <div class="banner jg-error">{error}</div>}
			{data.commit && (
				<div class="diff-commit-info">
					<div class="commit-message">
						{linkIssues(data.commit.body.trim() ? `${data.commit.subject}\n\n${data.commit.body.trim()}` : data.commit.subject, data.commit.issueRules).map((p) =>
							p.url ? (
								<a class="jg-link" title={p.url} onClick={() => call('openUrl', { url: p.url })}>
									{p.text}
								</a>
							) : (
								p.text
							),
						)}
					</div>
					<div class="jg-muted commit-meta">
						<Icon name="account" /> {data.commit.author} &lt;{data.commit.authorEmail}&gt; · {fullDate(data.commit.authorDate)} · <a class="commit-hash jg-link" title={`${data.commit.subject}\n${data.commit.author} · ${fullDate(data.commit.authorDate)}\n${t('Click to show the commit in the Git log')}`} onClick={() => void call('showInLog', { hash: data.commit!.hash })}>
							{data.commit.hash}
						</a>
					</div>
				</div>
			)}
			<div class="titles" style={{ '--lnw': lnWidth } as any}>
				{s.sideBySide ? (
					<>
						<div class="title l" title={data.revisions?.left ? undefined : data.leftTitle}>
							<Icon name="git-commit" /> {sideTitle('left', data.leftMissing ? t('{0} (file did not exist)', data.leftTitle) : data.leftTitle)}
							{sideBadges('left')}
						</div>
						<div class="title gutter-title" />
						<div class="title r" title={data.revisions?.right ? undefined : file?.path}>
							<Icon name={data.mode === 'local' || data.mode === 'unstaged' || data.mode === 'compare' ? 'edit' : 'git-commit'} /> {sideTitle('right', data.rightMissing ? t('{0} (deleted)', data.rightTitle) : data.rightTitle)}
							{sideBadges('right')}
							<span class="jg-muted path"> {data.path}</span>
						</div>
					</>
				) : (
					<div class="title">
						{sideTitle('left', data.leftTitle)}
						{sideBadges('left')} → {sideTitle('right', data.rightTitle)}
						{sideBadges('right')} <span class="jg-muted path">{data.path}</span>
					</div>
				)}
			</div>
			{data.archive ? (
				<div class="archive-diff jg-scroll">
					<div class="jg-muted archive-head">
						{t('Archive contents')} · {plural(data.archive.filter((e) => e.state !== 'equal').length, '{0} entry differs', '{0} entries differ')}
					</div>
					{data.archive
						.filter((e) => e.state !== 'equal')
						.map((e) => (
							<div class={`jg-row archive-entry ${e.state}`}>
								<Icon name={e.state === 'left' ? 'arrow-left' : e.state === 'right' ? 'arrow-right' : 'diff-modified'} />
								<span class="name">{e.name}</span>
								<span class="jg-muted">{e.leftSize ?? '–'}</span>
								<span class="jg-muted">{e.rightSize ?? '–'}</span>
							</div>
						))}
				</div>
			) : data.binary || data.tooLarge ? (
				<div class="jg-empty">
					<p>{data.binary ? t('Binary files differ') : t('File is too large for the diff viewer.')}</p>
					<button class="jg-btn" onClick={() => call('openNative')}>
						{t('Open in VS Code')}
					</button>
				</div>
			) : identical ? (
				<div class="jg-empty">{eolOnly ? t('Contents are identical (only line separators differ)') : data.leftMissing && data.rightMissing ? t('No content') : t('Contents are identical')}</div>
			) : null}
			<div
				class="diff-scroll"
				style={{ display: data.binary || data.tooLarge || identical ? 'none' : undefined }}
				onClick={onBodyClick as any}
				onDblClick={onBodyDblClick as any}
				onContextMenu={(e) => {
					const el = e.target as HTMLElement;
					if (!el.closest('.pane') || el.tagName === 'TEXTAREA') {
						return;
					}
					e.preventDefault();
					const annotation = el.closest('.ann[data-hash]') as HTMLElement | null;
					if (annotation) {
						setAnnMenu({ x: e.clientX, y: e.clientY, hash: annotation.dataset.hash!, side: el.closest('.pane.l') ? 'left' : 'right' });
						return;
					}
					const chunkEl = el.closest('[data-chunk]') as HTMLElement | null;
					const key = chunkEl && model ? model.keys[Number(chunkEl.dataset.chunk)] : undefined;
					setPaneMenu({ x: e.clientX, y: e.clientY, side: el.closest('.pane.l') ? 'left' : 'right', chunk: key, selection: window.getSelection()?.toString() || undefined, lines: selectedLines(el) });
				}}
			>
				{s.sideBySide ? (
					<div class={`diff-body side jg-code${s.highlight === 'none' ? ' hl-none' : ''}${busy ? ' busy' : ''}${data.review ? ' review' : ''}${data.review?.compact ? ' compact-threads' : ''}${s.softWrap ? ' wrap' : ''}${s.lineNumbers === false ? ' no-ln' : ''}${s.showWhitespace ? ' show-ws' : ''}${s.annotate ? ' annotate' : ''}${s.indentGuides ? ' indent-guides' : ''}`} style={{ '--lnw': lnWidth } as any}>
						<div ref={leftRef} class="pane l" tabIndex={0} />
						<div class="divider">
							<svg ref={svgRef} class="bands" />
							<div ref={actsRef} class="acts-layer" />
						</div>
						<div ref={bodyRef} class="pane r" tabIndex={0} />
					</div>
				) : (
					<div ref={bodyRef} class={`diff-body unified pane jg-code${edit !== null ? ' editing' : ''}${s.highlight === 'none' ? ' hl-none' : ''}${busy ? ' busy' : ''}${data.review ? ' review' : ''}${data.review?.compact ? ' compact-threads' : ''}${s.softWrap ? ' wrap' : ''}${s.lineNumbers === false ? ' no-ln' : ''}${s.showWhitespace ? ' show-ws' : ''}${s.annotate ? ' annotate' : ''}${s.indentGuides ? ' indent-guides' : ''}`} style={{ '--lnw': lnWidth } as any} tabIndex={0} />
				)}
				<OverviewRuler
					target={bodyRef}
					revision={html}
					measure={(el) => measureMarks(el, '[data-chunk]', markClass)}
					onMark={(i) => {
						setCurrent(i);
						scrollToChunk(i);
					}}
					lens={s.codeLens !== false ? ".line, .u-line" : undefined}
				/>
			</div>
			{data.review && (
				<div class="review-bar">
					{composer ? (
						<div class="composer">
							<div class="composer-title">
								{composer.inReplyTo
									? composer.side === 'RIGHT'
										? t('Reply on line {0} (new version)', composer.line)
										: t('Reply on line {0} (old version)', composer.line)
									: composer.startLine
										? t('New comment on lines {0}–{1} (shift-click a line number to change the range)', composer.startLine, composer.line)
										: composer.side === 'RIGHT'
											? t('New comment on line {0} (new version)', composer.line)
											: t('New comment on line {0} (old version)', composer.line)}{' '}
								· {data.review.title}
							</div>
							<textarea
								rows={4}
								value={composer.text}
								ref={(el) => {
									if (el && !composer.text) {
										setTimeout(() => el.focus(), 0);
									}
								}}
								onInput={(e) => {
									const text = (e.target as HTMLTextAreaElement).value;
									setComposer({ ...composer, text });
									const typed = /(?:^|\s)@([\w./-]*)$/.exec(text)?.[1];
									if (typed !== undefined && mentions === null) {
										void call<MentionUser[]>('mentions').then((list) => setMentions((prev) => mergeMentions(prev ?? [], list)), () => setMentions((prev) => prev ?? []));
									}
									const term = typed?.toLowerCase();
									if (term && term.length >= 3 && !searchedMentions.current.has(term)) {
										searchedMentions.current.add(term);
										void call<MentionUser[]>('mentions', { term }).then((list) => setMentions((prev) => mergeMentions(prev ?? [], list)), () => undefined);
									}
								}}
								onPaste={(e) => uploadInto(e.clipboardData?.files)}
								onDrop={(e) => {
									if (e.dataTransfer?.files.length && data.review?.canUpload) {
										e.preventDefault();
										uploadInto(e.dataTransfer.files);
									}
								}}
								onKeyDown={(e) => {
									if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && composer.text.trim()) {
										e.preventDefault();
										void act('addComment', { line: composer.line, startLine: composer.startLine, side: composer.side, body: composer.text, inReplyTo: composer.inReplyTo, mode: !composer.inReplyTo && data.review!.pending ? 'review' : 'single' }).then(() => setComposer(null));
									} else if (e.key === 'Escape') {
										setComposer(null);
									}
								}}
							/>
							{(() => {
								const word = /(?:^|\s)@([\w./-]*)$/.exec(composer.text)?.[1];
								const list = word !== undefined && mentions ? filterMentions(mentions, word) : [];
								return list.length ? (
									<div class="mention-list jg-menu">
										{list.map((u) => (
											<div class="item" title={u.name ? `${u.login} (${u.name})` : u.login} onMouseDown={(ev) => (ev.preventDefault(), setComposer({ ...composer, text: composer.text.replace(/@[\w./-]*$/, `@${u.login} `) }))}>
												<Icon name="account" /> {u.login}
												{u.name && <span class="mention-name">{u.name}</span>}
											</div>
										))}
									</div>
								) : null;
							})()}
							<div class="composer-buttons">
								{data.review.canUpload && (
									<IconButton
										icon="cloud-upload"
										title={t('Upload File')}
										onClick={() =>
											void call<string | undefined>('uploadFile', {}).then((md) => md && setComposer((c) => (c ? { ...c, text: `${c.text}${c.text && !c.text.endsWith('\n') ? '\n' : ''}${md}` } : c)))
										}
									/>
								)}
								{composer.side === 'RIGHT' && !composer.inReplyTo && model && (
									<button
										class="jg-btn"
										title={t('Insert a suggested change of the commented lines')}
										onClick={() => {
											const lines = model.newLines.slice((composer.startLine ?? composer.line) - 1, composer.line).map((l) => l.replace(/\r?\n$/, ''));
											const block = '```suggestion\n' + lines.join('\n') + '\n```\n';
											setComposer({ ...composer, text: composer.text ? `${composer.text.replace(/\n*$/, '\n')}${block}` : block });
										}}
									>
										<Icon name="lightbulb" /> {t('Insert Suggestion')}
									</button>
								)}
								<button class="jg-btn" onClick={() => setComposer(null)}>
									{t('Cancel')}
								</button>
								{!composer.inReplyTo && (
									<button
										class={`jg-btn${data.review.pending ? ' primary' : ''}`}
										disabled={busy || !composer.text.trim()}
										onClick={() => act('addComment', { line: composer.line, startLine: composer.startLine, side: composer.side, body: composer.text, mode: 'review' }).then(() => setComposer(null))}
									>
										{data.review.pending ? t('Add Review Comment') : t('Start Review')}
									</button>
								)}
								<button
									class={`jg-btn${composer.inReplyTo || !data.review.pending ? ' primary' : ''}`}
									disabled={busy || !composer.text.trim()}
									onClick={() => act('addComment', { line: composer.line, startLine: composer.startLine, side: composer.side, body: composer.text, inReplyTo: composer.inReplyTo, mode: 'single' }).then(() => setComposer(null))}
								>
									{composer.inReplyTo ? t('Reply') : t('Add Single Comment')}
								</button>
							</div>
						</div>
					) : editingComment ? (
						<div class="composer">
							<div class="composer-title">{t('Edit comment')} · {data.review.title}</div>
							<textarea
								rows={4}
								value={editingComment.text}
								onInput={(e) => setEditingComment({ ...editingComment, text: (e.target as HTMLTextAreaElement).value })}
								onKeyDown={(e) => {
									if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && editingComment.text.trim()) {
										e.preventDefault();
										void act('editComment', { id: editingComment.id, body: editingComment.text }).then(() => setEditingComment(null));
									} else if (e.key === 'Escape') {
										setEditingComment(null);
									}
								}}
							/>
							<div class="composer-buttons">
								<button class="jg-btn" onClick={() => setEditingComment(null)}>
									{t('Cancel')}
								</button>
								<button class="jg-btn primary" disabled={busy || !editingComment.text.trim()} onClick={() => act('editComment', { id: editingComment.id, body: editingComment.text }).then(() => setEditingComment(null))}>
									{t('Save')}
								</button>
							</div>
						</div>
					) : (
						<span class="jg-muted">
							<Icon name="comment-discussion" /> {data.review.title} · {plural(data.review.comments.length, '{0} comment in this file', '{0} comments in this file')}
							{data.review.pending ? ` · ${plural(data.review.pending, '{0} pending review comment', '{0} pending review comments')}` : ''} · {t('click a line number to comment')}
						</span>
					)}
				</div>
			)}
			{hint && <div class="nav-hint">{hint}</div>}
			{reactMenu && (
				<PopupMenu
					x={reactMenu.x}
					y={reactMenu.y}
					onClose={() => setReactMenu(null)}
					items={Object.entries({ '+1': '👍', '-1': '👎', laugh: '😄', hooray: '🎉', confused: '😕', heart: '❤️', rocket: '🚀', eyes: '👀' }).map(([key, emoji]) => ({ label: emoji, onClick: () => void act('reactComment', { id: reactMenu.id, reaction: key }) }))}
				/>
			)}
			{annMenu && (
				<PopupMenu
					x={annMenu.x}
					y={annMenu.y}
					onClose={() => setAnnMenu(null)}
					items={[
						{ label: t('Show in Git Log'), icon: 'history', onClick: () => void call('showInLog', { hash: annMenu.hash }) },
						{ label: t('Show Diff'), icon: 'diff', onClick: () => void call('commitDiff', { hash: annMenu.hash, side: swapped ? (annMenu.side === 'left' ? 'right' : 'left') : annMenu.side }) },
						{ label: t('Annotate Revision'), icon: 'person', onClick: () => void call('annotateRevision', { hash: annMenu.hash, side: swapped ? (annMenu.side === 'left' ? 'right' : 'left') : annMenu.side }) },
						'sep' as const,
						{ label: t('Copy Revision'), icon: 'copy', onClick: () => void call('copyRevision', { hash: annMenu.hash }) },
					]}
				/>
			)}
			{paneMenu && (
				<PopupMenu
					x={paneMenu.x}
					y={paneMenu.y}
					onClose={() => setPaneMenu(null)}
					items={[
						...(data.capabilities.source && data.repoName ? [{ label: `${s.annotate ? '✓ ' : '   '}${t('Annotate with Git Blame')}`, onClick: () => update({ annotate: !s.annotate }) }] : []),
						...(paneMenu.chunk && data.capabilities.remove
							? [
									{ label: `   ${t('Replace')}`, onClick: () => void act(paneMenu.side === 'left' ? 'revertChunk' : 'acceptLeftChunk', { key: paneMenu.chunk, whitespace: s.whitespace, split: s.highlight === 'split' }) },
									{ label: `   ${t('Insert')}`, onClick: () => void act(paneMenu.side === 'left' ? 'revertChunk' : 'acceptLeftChunk', { key: paneMenu.chunk, whitespace: s.whitespace, split: s.highlight === 'split', append: true }) },
									{ label: `   ${t('Remove')}`, onClick: () => void act('removeChunk', { key: paneMenu.chunk, side: paneMenu.side, whitespace: s.whitespace, split: s.highlight === 'split' }) },
								]
							: paneMenu.chunk && (paneMenu.side === 'left' ? data.capabilities.revert : data.capabilities.acceptLeft)
								? [
										{ label: `   ${t('Accept')}`, onClick: () => void act(paneMenu.side === 'left' ? 'revertChunk' : 'acceptLeftChunk', { key: paneMenu.chunk, whitespace: s.whitespace, split: s.highlight === 'split' }) },
										{ label: `   ${t('Append')}`, onClick: () => void act(paneMenu.side === 'left' ? 'revertChunk' : 'acceptLeftChunk', { key: paneMenu.chunk, whitespace: s.whitespace, split: s.highlight === 'split', append: true }) },
									]
								: []),
						...(paneMenu.chunk && data.capabilities.include && !data.noChunkMove && !swapped ? [{ label: `   ${t('Move to Another Changelist')}`, onClick: () => void act('moveChunk', { key: paneMenu.chunk }) }] : []),
						...(paneMenu.lines
							? [
									{ label: `   ${t('Split Chunks and Include Selected Lines into Commit')}`, onClick: () => void act('includeLines', { chunks: paneMenu.lines, include: true }) },
									{ label: `   ${t('Exclude Selected Lines from Commit')}`, onClick: () => void act('includeLines', { chunks: paneMenu.lines, include: false }) },
								]
							: []),
						'sep' as const,
						{ label: `   ${t('Compare with Clipboard')}`, onClick: () => void call('compareWithClipboard', { side: swapped ? (paneMenu.side === 'left' ? 'right' : 'left') : paneMenu.side, selection: paneMenu.selection }) },
						...(data.mode === 'compare' ? [{ label: `   ${t('Switch to Three-Side Viewer')}`, onClick: () => void call('threeSide') }] : []),
						'sep' as const,
						{ label: `${s.showWhitespace ? '✓ ' : '   '}${t('Show White Spaces')}`, onClick: () => update({ showWhitespace: !s.showWhitespace }) },
						{ label: `${s.lineNumbers !== false ? '✓ ' : '   '}${t('Show Line Numbers')}`, onClick: () => update({ lineNumbers: s.lineNumbers === false }) },
						{ label: `${s.indentGuides ? '✓ ' : '   '}${t('Show Indent Guides')}`, onClick: () => update({ indentGuides: !s.indentGuides }) },
						{ label: `${s.softWrap ? '✓ ' : '   '}${t('Use soft wraps')}`, onClick: () => update({ softWrap: !s.softWrap }) },
						...(paneMenu.side === 'right' && !swapped && allProblems !== undefined ? ['sep' as const, { heading: t('Highlighting Level') }, ...levelItems()] : []),
					]}
				/>
			)}
			{menu && (
				<PopupMenu
					x={menu.x}
					y={menu.y}
					onClose={() => setMenu(null)}
					items={[
						{ label: `${s.syncScroll !== false ? '✓ ' : '   '}${t('Synchronize Scrolling')}`, onClick: () => update({ syncScroll: s.syncScroll === false }) },
						{ label: `${s.alignChanges ? '✓ ' : '   '}${t('Align Changes')}`, onClick: () => update({ alignChanges: !s.alignChanges }) },
						{ label: `${s.softWrap ? '✓ ' : '   '}${t('Use soft wraps')}`, onClick: () => update({ softWrap: !s.softWrap }) },
						{ label: `${s.lineNumbers !== false ? '✓ ' : '   '}${t('Show Line Numbers')}`, onClick: () => update({ lineNumbers: s.lineNumbers === false }) },
						{ label: `${s.showWhitespace ? '✓ ' : '   '}${t('Show White Spaces')}`, onClick: () => update({ showWhitespace: !s.showWhitespace }) },
						{ label: `${s.collapse ? '✓ ' : '   '}${t('Collapse unchanged fragments')}`, onClick: () => update({ collapse: !s.collapse }) },
						...(data.repoName ? [{ label: `${s.annotate ? '✓ ' : '   '}${t('Annotate with Git Blame')}`, onClick: () => update({ annotate: !s.annotate }) }] : []),
						{ label: `${s.goToNextFile !== false ? '✓ ' : '   '}${t('Go to the next file after reaching last change')}`, onClick: () => update({ goToNextFile: s.goToNextFile === false }) },
						{ label: `${s.indentGuides ? '✓ ' : '   '}${t('Show Indent Guides')}`, onClick: () => update({ indentGuides: !s.indentGuides }) },
						{ label: `${s.errorsOnly ? '✓ ' : '   '}${t('Go to high-priority problems only')}`, onClick: () => update({ errorsOnly: !s.errorsOnly }) },
						{ label: `${s.codeLens !== false ? '✓ ' : '   '}${t('Show code lens on scrollbar hover')}`, onClick: () => update({ codeLens: s.codeLens === false }) },
						'sep',
						{ label: `${data.separateWindow ? '   ' : '● '}${t('Show Diff in Editor Tab')}`, onClick: () => void call<DiffData>('showInSeparateWindow', { on: false }).then(setData) },
						{ label: `${data.separateWindow ? '● ' : '   '}${t('Show Diff in Separate Window')}`, onClick: () => void call<DiffData>('showInSeparateWindow', { on: true }).then(setData) },
						{ label: `   ${t('Open in New Window')}`, onClick: () => void call('newWindow') },
						'sep',
						{ label: `   ${t('Help (F1)')}`, onClick: () => void call('help') },
					]}
				/>
			)}
			{problemsMenu && (
				<PopupMenu
					x={problemsMenu.x}
					y={problemsMenu.y}
					onClose={() => setProblemsMenu(null)}
					items={problemsMenuItems()}
				/>
			)}
		</div>
	);
}

function levelLabel(level: 'none' | 'errors' | 'all'): string {
	return level === 'none' ? t('None') : level === 'errors' ? t('Errors Only') : t('All Problems');
}

/** Tooltip of a revision above a pane, like JetBrains: message, author, date and the full hash. */
function revisionTooltip(rev: RevisionInfo): string {
	const message = rev.body.trim() ? `${rev.subject}\n\n${rev.body.trim()}` : rev.subject;
	return `${message}\n\n${rev.author} <${rev.authorEmail}>\n${fullDate(rev.authorDate)}\n${rev.hash}\n\n${t('Click to show the commit in the Git log')}`;
}

interface AioFile {
	path: string;
	status: string;
	left: string | null;
	right: string | null;
	leftMissing: boolean;
	rightMissing: boolean;
	binary: boolean;
	tooLarge: boolean;
}

/** JetBrains' All-in-One Diff: the changes of all files one under the other, each file collapsible. */
function AllInOne({ files, settings, onOpen }: { files: AioFile[] | null; settings: Settings; onOpen: (index: number) => void }) {
	const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
	const rendered = useMemo(
		() =>
			(files ?? []).map((f) => {
				if (f.binary || f.tooLarge) {
					return undefined;
				}
				const d = {
					...f,
					repoName: '',
					leftTitle: '',
					rightTitle: '',
					mode: 'readonly',
					capabilities: { revert: false, include: false, stage: false, unstage: false, source: false },
					included: false,
					excluded: [],
					fileIndex: 0,
					files: [],
					settings,
				} as DiffData;
				const m = buildModel(d, settings);
				const width = `${Math.max(3, String(Math.max(m.oldLines.length, m.newLines.length)).length) + 1}ch`;
				return { count: m.chunks.length, width, html: m.chunks.length ? renderUnified(m, buildBlocks(m, true, settings.context, new Set()), d, settings, -1) : '' };
			}),
		[files, settings.whitespace, settings.highlight, settings.context, settings.showWhitespace],
	);
	if (!files) {
		return <div class="jg-empty">{t('Loading…')}</div>;
	}
	const toggle = (i: number) =>
		setCollapsed((c) => {
			const next = new Set(c);
			if (!next.delete(i)) {
				next.add(i);
			}
			return next;
		});
	return (
		<div class="aio jg-scroll">
			{files.map((f, i) => {
				const r = rendered[i];
				return (
					<section class="aio-file">
						<div class="aio-head" onClick={() => toggle(i)}>
							<Icon name={collapsed.has(i) ? 'chevron-right' : 'chevron-down'} />
							<span class={`aio-name st-${f.status}`}>{basename(f.path)}</span>
							<span class="jg-muted">{dirname(f.path)}</span>
							<span class="spacer" />
							{r && <span class="jg-muted">{plural(r.count, '{0} difference', '{0} differences')}</span>}
							<IconButton
								icon="diff"
								title={t('Show in Diff Viewer')}
								onClick={(e) => {
									e.stopPropagation();
									onOpen(i);
								}}
							/>
						</div>
						{!collapsed.has(i) &&
							(!r ? (
								<div class="jg-muted aio-note">{f.binary ? t('binary') : t('File is too large for the diff viewer.')}</div>
							) : !r.count ? (
								<div class="jg-muted aio-note">{t('no differences')}</div>
							) : (
								<div class={`diff-body unified jg-code${settings.highlight === 'none' ? ' hl-none' : ''}${settings.showWhitespace ? ' show-ws' : ''}`} style={{ '--lnw': r.width } as any} dangerouslySetInnerHTML={{ __html: r.html }} />
							))}
					</section>
				);
			})}
		</div>
	);
}

