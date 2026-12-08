import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getState, patchState } from './rpc';
import { basename, dirname } from './format';
import { plural, t } from './l10n';

export function Icon({ name, className, title, style }: { name: string; className?: string; title?: string; style?: JSX.CSSProperties }) {
	return <i class={`codicon codicon-${name}${className ? ' ' + className : ''}`} title={title} style={style} />;
}

export function IconButton(props: { icon: string; title: string; onClick?: (e: MouseEvent) => void; disabled?: boolean; active?: boolean; className?: string; overflow?: number | 'never' }) {
	return (
		<button
			class={`jg-icon-btn${props.active ? ' active' : ''}${props.className ? ' ' + props.className : ''}`}
			title={props.title}
			aria-label={props.title}
			aria-pressed={props.active}
			disabled={props.disabled}
			data-overflow={props.overflow}
			onClick={(e) => props.onClick?.(e as unknown as MouseEvent)}
		>
			<Icon name={props.icon} />
		</button>
	);
}

export function Checkbox(props: { checked: boolean; onChange: (v: boolean) => void; label?: ComponentChildren; disabled?: boolean; title?: string; indeterminate?: boolean; overflow?: number | 'never' }) {
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (ref.current) {
			ref.current.indeterminate = !!props.indeterminate;
		}
	}, [props.indeterminate]);
	return (
		<label class="jg-check" title={props.title} data-overflow={props.overflow}>
			<input ref={ref} type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />
			{props.label}
		</label>
	);
}

/**
 * Persistent resizable size for split panes. Returns the size and a
 * mousedown handler for the splitter element.
 */
export function useSplitter(key: string, initial: number, opts: { min?: number; max?: number; vertical?: boolean; invert?: boolean } = {}) {
	const saved = (getState<Record<string, number>>() as Record<string, number>)[`split:${key}`];
	const [size, setSize] = useState<number>(typeof saved === 'number' ? saved : initial);
	const onMouseDown = (e: MouseEvent) => {
		e.preventDefault();
		const start = opts.vertical ? e.clientY : e.clientX;
		const startSize = size;
		let current = startSize;
		const move = (ev: MouseEvent) => {
			const delta = (opts.vertical ? ev.clientY : ev.clientX) - start;
			current = Math.max(opts.min ?? 80, Math.min(opts.max ?? 4000, startSize + (opts.invert ? -delta : delta)));
			setSize(current);
		};
		const up = () => {
			window.removeEventListener('mousemove', move);
			window.removeEventListener('mouseup', up);
			document.body.style.cursor = '';
			patchState({ [`split:${key}`]: current });
		};
		document.body.style.cursor = opts.vertical ? 'row-resize' : 'col-resize';
		window.addEventListener('mousemove', move);
		window.addEventListener('mouseup', up);
	};
	return [size, onMouseDown] as const;
}

export interface FileItem {
	path: string;
	origPath?: string;
	status: string;
}

interface TreeRow {
	kind: 'dir' | 'file';
	key: string;
	label: string;
	depth: number;
	file?: FileItem;
	count?: number;
	detail?: string;
}

function buildRows(files: FileItem[], groupByDir: boolean, collapsed: Set<string>): TreeRow[] {
	const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
	if (!groupByDir) {
		return sorted.map((f) => ({ kind: 'file', key: f.path, label: basename(f.path), depth: 0, file: f, detail: dirname(f.path) }));
	}
	interface Node {
		dirs: Map<string, Node>;
		files: FileItem[];
	}
	const root: Node = { dirs: new Map(), files: [] };
	for (const f of sorted) {
		const segs = f.path.split('/');
		segs.pop();
		let n = root;
		for (const s of segs) {
			let next = n.dirs.get(s);
			if (!next) {
				next = { dirs: new Map(), files: [] };
				n.dirs.set(s, next);
			}
			n = next;
		}
		n.files.push(f);
	}
	const count = (n: Node): number => n.files.length + [...n.dirs.values()].reduce((a, d) => a + count(d), 0);
	const rows: TreeRow[] = [];
	const walk = (n: Node, prefix: string, depth: number) => {
		for (const [name, sub] of [...n.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
			let label = name;
			let node = sub;
			let key = prefix ? `${prefix}/${name}` : name;
			while (node.files.length === 0 && node.dirs.size === 1) {
				const [cn, c] = [...node.dirs.entries()][0];
				label += '/' + cn;
				key += '/' + cn;
				node = c;
			}
			rows.push({ kind: 'dir', key: 'dir:' + key, label, depth, count: count(node) });
			if (!collapsed.has('dir:' + key)) {
				walk(node, key, depth + 1);
			}
		}
		for (const f of n.files) {
			rows.push({ kind: 'file', key: f.path, label: basename(f.path), depth, file: f });
		}
	};
	walk(root, '', 0);
	return rows;
}

export function FileTree(props: {
	files: FileItem[];
	groupByDir: boolean;
	selected: string[];
	highlight?: string;
	onSelect: (paths: string[]) => void;
	onOpen: (file: FileItem) => void;
	/** Enter on a file when it does something else than a double-click (JetBrains' Push dialog: Enter edits the file). */
	onEnter?: (file: FileItem) => void;
	context?: (file: FileItem) => Record<string, unknown>;
	emptyText?: string;
	checked?: (file: FileItem) => boolean | undefined;
	onCheck?: (file: FileItem, checked: boolean) => void;
	checkTitle?: string;
	/** Expand All / Collapse All: a new `n` applies `all` (true collapses every folder). */
	collapseAll?: { all: boolean; n: number };
	/** A counter shown after the file name, e.g. the review comments of the file. */
	badge?: (file: FileItem) => string | undefined;
	badgeTitle?: string;
	/** A dot before the file name, e.g. for files of a pull request that are not viewed yet. */
	dot?: (file: FileItem) => boolean;
	dotTitle?: string;
	/** Buttons shown when the pointer is over a file row, e.g. Edit Source. */
	hoverActions?: { icon: string; title: string; run: (file: FileItem) => void }[];
	/** A context menu for the file rows (the file under the pointer and the selection). */
	onContextMenu?: (file: FileItem, e: MouseEvent) => void;
}) {
	const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
	useEffect(() => {
		if (props.collapseAll) {
			setCollapsed(props.collapseAll.all ? new Set(buildRows(props.files, props.groupByDir, new Set()).filter((r) => r.kind === 'dir').map((r) => r.key)) : new Set());
		}
	}, [props.collapseAll?.n]);
	const rows = useMemo(() => buildRows(props.files, props.groupByDir, collapsed), [props.files, props.groupByDir, collapsed]);
	const anchor = useRef<string | undefined>(undefined);
	const selected = new Set(props.selected);
	const fileRows = rows.filter((r) => r.kind === 'file');

	const click = (row: TreeRow, e: MouseEvent) => {
		if (row.kind === 'dir') {
			const next = new Set(collapsed);
			if (next.has(row.key)) {
				next.delete(row.key);
			} else {
				next.add(row.key);
			}
			setCollapsed(next);
			return;
		}
		const path = row.file!.path;
		if (e.shiftKey && anchor.current) {
			const a = fileRows.findIndex((r) => r.key === anchor.current);
			const b = fileRows.findIndex((r) => r.key === path);
			const [lo, hi] = a < b ? [a, b] : [b, a];
			props.onSelect(fileRows.slice(lo, hi + 1).map((r) => r.key));
		} else if (e.metaKey || e.ctrlKey) {
			const next = new Set(selected);
			if (next.has(path)) {
				next.delete(path);
			} else {
				next.add(path);
			}
			anchor.current = path;
			props.onSelect([...next]);
		} else {
			anchor.current = path;
			props.onSelect([path]);
		}
	};

	const onKeyDown = (e: KeyboardEvent) => {
		if (!fileRows.length) {
			return;
		}
		const idx = fileRows.findIndex((r) => r.key === props.selected[props.selected.length - 1]);
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const next = fileRows[Math.max(0, Math.min(fileRows.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
			anchor.current = next.key;
			props.onSelect([next.key]);
		} else if (e.key === 'Enter' && idx >= 0) {
			(props.onEnter ?? props.onOpen)(fileRows[idx].file!);
		}
	};

	if (!props.files.length) {
		return <div class="jg-empty">{props.emptyText ?? t('No changes')}</div>;
	}
	return (
		<div class="jg-file-tree jg-focus-within" tabIndex={0} onKeyDown={onKeyDown as any}>
			{rows.map((row) => {
				const isSel = row.kind === 'file' && selected.has(row.key);
				const ctx = row.kind === 'file' && props.context ? JSON.stringify({ ...props.context(row.file!), preventDefaultContextMenuItems: true }) : undefined;
				return (
					<div
						key={row.key}
						class={`jg-row${isSel ? ' selected' : ''}${row.file && row.file.path === props.highlight ? ' highlighted' : ''}`}
						style={{ paddingLeft: `${6 + row.depth * 14}px` }}
						title={row.file ? row.file.path : row.label}
						data-vscode-context={ctx}
						onMouseDown={(e) => {
							if (e.button === 2 && row.kind === 'file' && !selected.has(row.key)) {
								props.onSelect([row.key]);
							}
						}}
						onClick={(e) => click(row, e as unknown as MouseEvent)}
						onDblClick={() => row.file && props.onOpen(row.file)}
						onContextMenu={(e) => {
							if (row.file && props.onContextMenu) {
								e.preventDefault();
								if (!selected.has(row.key)) {
									props.onSelect([row.key]);
								}
								props.onContextMenu(row.file, e as unknown as MouseEvent);
							}
						}}
					>
						{row.kind === 'dir' ? (
							<>
								<Icon name={collapsed.has(row.key) ? 'chevron-right' : 'chevron-down'} className="twisty" />
								<Icon name="folder" />
								<span class="name">{row.label}</span>
								<span class="detail">{plural(row.count ?? 0, '{0} file', '{0} files')}</span>
							</>
						) : (
							<>
								{props.groupByDir && <span class="twisty" />}
								{props.checked && props.checked(row.file!) !== undefined && (
									<input
										type="checkbox"
										class="file-check"
										title={props.checkTitle}
										checked={props.checked(row.file!)}
										onClick={(e) => e.stopPropagation()}
										onChange={(e) => props.onCheck?.(row.file!, (e.target as HTMLInputElement).checked)}
									/>
								)}
								<Icon name={fileIcon(row.file!.status)} className={`st-${row.file!.status}`} />
								{props.dot?.(row.file!) && <span class="unseen-dot" title={props.dotTitle} />}
								<span class={`name st-${row.file!.status}`}>{row.label}</span>
								{row.file!.origPath && <span class="detail">← {row.file!.origPath}</span>}
								{row.detail && <span class="detail">{row.detail}</span>}
								{props.hoverActions && (
									<span class="hover-actions">
										{props.hoverActions.map((a) => (
											<button
												class="jg-link"
												title={a.title}
												onClick={(e) => {
													e.stopPropagation();
													a.run(row.file!);
												}}
											>
												<Icon name={a.icon} />
											</button>
										))}
									</span>
								)}
								{props.badge?.(row.file!) && (
									<span class="file-badge" title={props.badgeTitle}>
										<Icon name="comment" /> {props.badge(row.file!)}
									</span>
								)}
							</>
						)}
					</div>
				);
			})}
		</div>
	);
}

function fileIcon(status: string): string {
	switch (status) {
		case 'A':
		case '?':
			return 'diff-added';
		case 'D':
			return 'diff-removed';
		case 'R':
			return 'diff-renamed';
		case 'U':
			return 'warning';
		default:
			return 'diff-modified';
	}
}

export type MenuItem = { label: string; onClick: () => void; icon?: string; disabled?: boolean } | { heading: string } | 'sep';

/** Small popup menu anchored at a position (for split buttons and dropdowns); it stays inside the window and scrolls when it is taller. */
export function PopupMenu(props: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
	const ref = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const m = ref.current;
		if (!m) {
			return;
		}
		m.style.left = `${props.x}px`;
		m.style.top = `${props.y}px`;
		m.style.maxHeight = `${Math.max(80, window.innerHeight - 8)}px`;
		const r = m.getBoundingClientRect();
		if (r.bottom > window.innerHeight - 4) {
			m.style.top = `${Math.max(4, window.innerHeight - 4 - r.height)}px`;
		}
		if (r.right > window.innerWidth - 4) {
			m.style.left = `${Math.max(4, window.innerWidth - 4 - r.width)}px`;
		}
	});
	useEffect(() => {
		const close = () => props.onClose();
		const key = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
		setTimeout(() => window.addEventListener('mousedown', close), 0);
		window.addEventListener('keydown', key);
		window.addEventListener('blur', close);
		return () => {
			window.removeEventListener('mousedown', close);
			window.removeEventListener('keydown', key);
			window.removeEventListener('blur', close);
		};
	}, []);
	return (
		<div class="jg-menu" ref={ref} style={{ left: `${props.x}px`, top: `${props.y}px` }} onMouseDown={(e) => e.stopPropagation()}>
			{props.items.map((it, i) =>
				it === 'sep' ? (
					<div key={i} class="sep" />
				) : 'heading' in it ? (
					<div key={i} class="heading">
						{it.heading}
					</div>
				) : (
					<div
						key={i}
						class={`item${it.disabled ? ' disabled' : ''}`}
						onClick={() => {
							if (it.disabled) {
								return;
							}
							props.onClose();
							it.onClick();
						}}
					>
						{it.icon && <Icon name={it.icon} />}
						{it.label}
					</div>
				),
			)}
		</div>
	);
}

const FIELD = 'input[type="search"], input[type="text"], input:not([type]), textarea';

/** The menu entries that stand for a toolbar item moved into the overflow menu. */
function overflowEntries(el: HTMLElement): MenuItem[] {
	if (el.classList.contains('sep') || el.classList.contains('spacer') || el.hidden) {
		return [];
	}
	const select = el.matches('select') ? (el as HTMLSelectElement) : el.querySelector('select');
	if (select && !el.querySelector('button')) {
		const heading = select.getAttribute('title') || select.getAttribute('aria-label');
		return [
			...(heading ? [{ heading }] : []),
			...[...select.options].map((o) => ({
				label: `${o.selected ? '✓ ' : '   '}${o.textContent ?? ''}`,
				disabled: select.disabled || o.disabled,
				onClick: () => {
					select.value = o.value;
					select.dispatchEvent(new Event('input', { bubbles: true }));
					select.dispatchEvent(new Event('change', { bubbles: true }));
				},
			})),
		];
	}
	const check = el.matches('label') ? el.querySelector<HTMLInputElement>('input[type="checkbox"]') : null;
	if (check) {
		return [{ label: `${check.checked ? '✓ ' : '   '}${(el.textContent ?? '').trim()}`, disabled: check.disabled, onClick: () => check.click() }];
	}
	const button = el.matches('button') ? (el as HTMLButtonElement) : el.querySelector('button');
	if (!button) {
		return [];
	}
	const label = button.getAttribute('aria-label') || button.getAttribute('title') || (button.textContent ?? '').trim();
	const icon = [...(button.querySelector('.codicon')?.classList ?? [])].find((c) => c.startsWith('codicon-') && !c.startsWith('codicon-modifier'))?.slice(8);
	const pressed = button.getAttribute('aria-pressed') === 'true';
	return [{ label: pressed ? `✓ ${label}` : label, icon, disabled: button.disabled, onClick: () => button.click() }];
}

/**
 * Toolbar row whose items move into a "More Actions" menu at its end when they do not fit, first the items with the
 * lowest `data-overflow` priority, then from the end; `data-overflow="never"` keeps an item (fields shrink instead).
 */
export function Toolbar(props: { class?: string; children: ComponentChildren }) {
	const ref = useRef<HTMLDivElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
	useLayoutEffect(() => {
		const bar = ref.current;
		if (!bar) {
			return;
		}
		let frame = 0;
		const layout = () => {
			frame = 0;
			const button = more.current!;
			const items = ([...bar.children] as HTMLElement[]).filter((c) => c !== button && c.getAttribute('role') !== 'menu' && !c.classList.contains('jg-menu'));
			for (const i of [...items, button]) {
				i.removeAttribute('data-overflowed');
			}
			const cs = getComputedStyle(bar);
			const gap = parseFloat(cs.columnGap) || 0;
			const room = bar.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
			const width = (i: HTMLElement) => {
				if (i.classList.contains('spacer')) {
					return 0;
				}
				const s = getComputedStyle(i);
				const margins = (parseFloat(s.marginLeft) || 0) + (parseFloat(s.marginRight) || 0);
				if (s.display === 'none') {
					return -gap;
				}
				if (s.flexShrink !== '0' && (s.minWidth.endsWith('px') || s.overflow !== 'visible')) {
					return (parseFloat(s.minWidth) || 0) + margins;
				}
				return i.getBoundingClientRect().width + margins;
			};
			const widths = new Map(items.map((i) => [i, width(i)]));
			let need = items.reduce((sum, i) => sum + widths.get(i)! + gap, -gap);
			const moreWidth = button.getBoundingClientRect().width + gap;
			if (need <= room + 0.5) {
				button.setAttribute('data-overflowed', '');
				return;
			}
			const rank = (i: HTMLElement) => Number(i.dataset['overflow'] ?? 0) || 0;
			const candidates = items
				.map((i, index) => ({ i, index }))
				.filter(({ i }) => !i.classList.contains('spacer') && !i.hidden && i.dataset['overflow'] !== 'never' && !i.matches(FIELD) && !i.querySelector(FIELD))
				.sort((a, b) => rank(a.i) - rank(b.i) || b.index - a.index);
			for (const { i } of candidates) {
				if (need + moreWidth <= room + 0.5) {
					break;
				}
				i.setAttribute('data-overflowed', '');
				need -= widths.get(i)! + gap;
			}
			const shown = items.filter((i) => !i.hasAttribute('data-overflowed') && !i.classList.contains('spacer'));
			shown.forEach((i, n) => {
				if (i.classList.contains('sep') && (n === 0 || n === shown.length - 1 || shown[n + 1]?.classList.contains('sep'))) {
					i.setAttribute('data-overflowed', '');
				}
			});
		};
		const schedule = () => {
			if (!frame) {
				frame = requestAnimationFrame(layout);
			}
		};
		const ro = new ResizeObserver(schedule);
		ro.observe(bar);
		const mo = new MutationObserver(schedule);
		mo.observe(bar, { childList: true, subtree: true, characterData: true });
		layout();
		return () => {
			ro.disconnect();
			mo.disconnect();
			cancelAnimationFrame(frame);
		};
	}, []);
	return (
		<div class={`jg-toolbar${props.class ? ' ' + props.class : ''}`} ref={ref}>
			{props.children}
			<button
				ref={more}
				class="jg-icon-btn jg-overflow-btn"
				title={t('More Actions')}
				aria-label={t('More Actions')}
				aria-haspopup="menu"
				onClick={(e) => {
					const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
					const hidden = ([...ref.current!.children] as HTMLElement[]).filter((c) => c !== more.current && c.hasAttribute('data-overflowed'));
					setMenu(menu ? null : { x: r.left, y: r.bottom + 2, items: hidden.flatMap(overflowEntries) });
				}}
			>
				<Icon name="ellipsis" />
			</button>
			{menu && <PopupMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
		</div>
	);
}

/**
 * Window keyboard shortcuts. The listener always calls the handler of the
 * latest render: effects run after paint, so re-subscribing per render would
 * let a key pressed right after a click see the state from before the click.
 */
export function useKeys(handler: (e: KeyboardEvent) => void) {
	const latest = useRef(handler);
	latest.current = handler;
	useEffect(() => {
		const listener = (e: KeyboardEvent) => latest.current(e);
		window.addEventListener('keydown', listener);
		return () => window.removeEventListener('keydown', listener);
	}, []);
}
