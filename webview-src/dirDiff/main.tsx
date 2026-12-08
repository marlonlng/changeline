import '../common/base.css';
import '../diff/style.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { defaultOp, mirrorOp, pathFilter, SyncOp, syncOpsFor } from '../../src/shared/dirDiff';
import { Icon, IconButton, PopupMenu, Toolbar, useKeys } from '../common/components';
import { call, on } from '../common/rpc';
import { plural, t } from '../common/l10n';
import { DiffRpc, DiffViewer } from '../diff/viewer';

/** The differences pane talks to the folder diff's diff session through prefixed requests and events. */
const paneRpc: DiffRpc = {
	call: (method, params) => call(`pane.${method}`, params),
	on: (name, handler) => on(`pane.${name}`, handler),
};

type State = 'left' | 'right' | 'different' | 'equal';

interface Entry {
	path: string;
	state: State;
	leftSize?: number;
	rightSize?: number;
	leftTime?: number;
	rightTime?: number;
}

interface Data {
	left: string;
	right: string;
	entries: Entry[];
	truncated: boolean;
	compareBy: string;
	warnWhenDelete: boolean;
	externalDiff: boolean;
	externalDiffNames: string[];
}

const ICON: Record<State, { icon: string; label: () => string }> = {
	left: { icon: 'arrow-left', label: () => t('Only on the left') },
	right: { icon: 'arrow-right', label: () => t('Only on the right') },
	different: { icon: 'diff-modified', label: () => t('Different') },
	equal: { icon: 'check', label: () => t('Equal') },
};

const OPS: Record<SyncOp, { icon: string; label: () => string }> = {
	copyRight: { icon: 'arrow-right', label: () => t('Copy to the right') },
	copyLeft: { icon: 'arrow-left', label: () => t('Copy to the left') },
	delete: { icon: 'trash', label: () => t('Delete') },
	none: { icon: 'blank', label: () => t('Do nothing') },
};

/** Actions a row can get: copying needs the file on the source side, Delete a file on one side only. */
function opsFor(e: Entry): SyncOp[] {
	return syncOpsFor(e.state);
}

function size(n?: number): string {
	return n === undefined ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function date(ms?: number): string {
	return ms === undefined ? '' : new Date(ms).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function App() {
	const [data, setData] = useState<Data | null>(null);
	const [show, setShow] = useState<Record<State, boolean>>({ left: true, right: true, different: true, equal: false });
	const [filter, setFilter] = useState('');
	const [selected, setSelected] = useState<string[]>([]);
	const [ops, setOps] = useState<Map<string, SyncOp>>(new Map());
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const [excluded, setExcluded] = useState<Set<string>>(new Set());
	const [pane, setPane] = useState<string | null>(null);

	useEffect(() => {
		call<Data>('ready').then(setData);
		return on<{ path: string }>('selected', (p) => {
			setSelected([p.path]);
			setTimeout(() => document.querySelector(`.entry[data-path="${CSS.escape(p.path)}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
		});
	}, []);

	const byPath = useMemo(() => new Map((data?.entries ?? []).map((e) => [e.path, e])), [data]);
	const opOf = (e: Entry) => ops.get(e.path) ?? defaultOp(e.state);
	const focused = selected.length === 1 ? byPath.get(selected[0]) : undefined;

	const run = async (method: string, params?: unknown) => setData(await call<Data>(method, params));
	const setOp = (paths: string[], op: SyncOp | undefined) => {
		const next = new Map(ops);
		for (const p of paths) {
			const e = byPath.get(p);
			if (!e) {
				continue;
			}
			if (op === undefined || op === defaultOp(e.state)) {
				next.delete(p);
			} else if (opsFor(e).includes(op)) {
				next.set(p, op);
			}
		}
		setOps(next);
	};
	const cycle = (paths: string[]) => {
		for (const p of paths) {
			const e = byPath.get(p);
			if (e) {
				const list = opsFor(e);
				setOp([p], list[(list.indexOf(opOf(e)) + 1) % list.length]);
			}
		}
	};
	const synchronize = (entries: Entry[]) => {
		void run('syncActions', { ops: entries.map((e) => ({ path: e.path, op: opOf(e) })) }).then(() => setOps(new Map()));
	};

	const matches = useMemo(() => pathFilter(filter), [filter]);
	const shown = (data?.entries ?? []).filter((e) => show[e.state] && matches(e.path) && !excluded.has(e.path));
	const differing = shown.filter((e) => e.state !== 'equal').map((e) => e.path);

	useEffect(() => {
		if (!focused || focused.state === 'equal') {
			setPane(null);
			return;
		}
		void call('select', { path: focused.path, paths: differing.includes(focused.path) ? differing : [focused.path] }).then(() => setPane(focused.path));
	}, [focused?.path, focused?.state, differing.join('\n')]);
	const mirror = (to: 'right' | 'left') => {
		const next = new Map(ops);
		for (const e of shown) {
			const op = mirrorOp(e.state, to);
			if (op === defaultOp(e.state)) {
				next.delete(e.path);
			} else {
				next.set(e.path, op);
			}
		}
		setOps(next);
	};
	/** F7 / Shift+F7: the next or previous file that differs, with its preview. */
	const step = (delta: number) => {
		const list = shown.filter((e) => e.state !== 'equal');
		if (!list.length) {
			return;
		}
		const at = list.findIndex((e) => e.path === selected[0]);
		const next = list[at < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + delta))];
		setSelected([next.path]);
		setTimeout(() => document.querySelector(`.entry[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
	};
	const pair = selected.map((p) => byPath.get(p)).filter((e): e is Entry => !!e);
	const newPair = pair.length === 2 && pair.some((e) => e.state === 'left') && pair.some((e) => e.state === 'right') ? { left: pair.find((e) => e.state === 'left')!.path, right: pair.find((e) => e.state === 'right')!.path } : undefined;

	useKeys((e) => {
		const el = e.target as HTMLElement;
		if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
			return;
		}
		if (e.key === 'Tab' && e.ctrlKey && !e.shiftKey) {
			e.preventDefault();
			const table = document.querySelector<HTMLElement>('.dir-diff .rows');
			const inPane = !!document.activeElement?.closest('.preview');
			const target = inPane ? table : document.querySelector<HTMLElement>('.preview .pane.r, .preview .pane');
			target?.focus();
			return;
		}
		const inViewer = !!el.closest?.('.preview');
		if (pane && (e.key === 'F7' || e.key === 'F4' || e.key === 'F1' || (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) || ((e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key)))) {
			return;
		}
		if (inViewer) {
			return;
		}
		if (e.key === 'F1') {
			e.preventDefault();
			void call('help');
		} else if (e.key === 'F7') {
			e.preventDefault();
			step(e.shiftKey ? -1 : 1);
		} else if (e.key === 'F4' && selected.length) {
			e.preventDefault();
			void call('editSource', { path: selected[0] });
		} else if (e.key === ' ' && selected.length) {
			e.preventDefault();
			cycle(selected);
		} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			synchronize(shown);
		} else if (e.key === 'Enter' && selected.length) {
			e.preventDefault();
			synchronize(pair);
		}
	});

	if (!data) {
		return <div class="jg-empty">{t('Comparing folders…')}</div>;
	}
	const counts = (s: State) => data.entries.filter((e) => e.state === s).length;

	return (
		<div class="dir-diff">
			<Toolbar>
				{(Object.keys(ICON) as State[]).map((s) => (
					<IconButton icon={ICON[s].icon} title={`${ICON[s].label()} (${counts(s)})`} overflow={1} active={show[s]} onClick={() => setShow({ ...show, [s]: !show[s] })} />
				))}
				<span class="sep" />
				<input type="search" placeholder={t('Filter: *.ts & !*.test.ts | docs')} title={t('Wildcards * and ?, ! negates, & and | combine')} value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
				<select title={t('Compare by')} data-overflow={1} value={data.compareBy} onChange={(e) => run('compareBy', { by: (e.target as HTMLSelectElement).value })}>
					<option value="contents">{t('Compare by contents')}</option>
					<option value="text">{t('Compare by text (ignore line separators)')}</option>
					<option value="size">{t('Compare by size')}</option>
					<option value="timestamp">{t('Compare by timestamp')}</option>
					<option value="sizeTimestamp">{t('Compare by size and timestamp')}</option>
				</select>
				<span class="spacer" />
				<IconButton icon="arrow-swap" title={t('Swap Sides')} onClick={() => run('swap')} />
				<IconButton icon="git-compare" title={t('Compare New Files with Each Other')} disabled={!newPair} onClick={() => newPair && call('compareNew', newPair)} />
				<span class="sep" />
				<IconButton icon="arrow-right" title={t('Synchronize Selected to the Right')} disabled={!selected.length} onClick={() => run('sync', { paths: selected, to: 'right' })} />
				<IconButton icon="arrow-left" title={t('Synchronize Selected to the Left')} disabled={!selected.length} onClick={() => run('sync', { paths: selected, to: 'left' })} />
				<IconButton icon="check" title={t('Synchronize Selected (Enter)')} overflow={2} disabled={!selected.length} onClick={() => synchronize(pair)} />
				<IconButton icon="check-all" title={t('Synchronize All (Ctrl+Enter)')} overflow={2} disabled={!shown.some((e) => opOf(e) !== 'none')} onClick={() => synchronize(shown)} />
				<IconButton icon="arrow-circle-right" title={t('Mirror to Right')} disabled={!shown.length} onClick={() => mirror('right')} />
				<IconButton icon="arrow-circle-left" title={t('Mirror to Left')} disabled={!shown.length} onClick={() => mirror('left')} />
				<IconButton icon="warning" title={t('Warn When Delete')} active={data.warnWhenDelete} onClick={() => run('setWarnWhenDelete', { on: !data.warnWhenDelete })} />
				{data.externalDiff && <IconButton overflow={-1} icon="link-external" title={data.externalDiffNames.length ? t('Compare with External Tool ({0})', data.externalDiffNames.join(', ')) : t('Compare with External Tool')} onClick={() => call('external')} />}
				<IconButton
					icon="refresh"
					title={t('Refresh')}
					overflow={1}
					onClick={() => {
						setExcluded(new Set());
						void run('refresh');
					}}
				/>
				<IconButton icon="question" title={t('Help (F1)')} overflow={-1} onClick={() => call('help')} />
			</Toolbar>
			<div class="heads">
				<span class="head-path" title={data.left}>
					<input
						class="path-input"
						key={data.left}
						defaultValue={data.left}
						title={t('Folder (Enter to compare)')}
						onKeyDown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								void run('setPath', { side: 'left', path: (e.target as HTMLInputElement).value });
							}
						}}
					/>
					<button class="jg-link browse" title={t('Choose the left folder')} onClick={() => run('browse', { side: 'left' })}>
						…
					</button>
				</span>
				<span class="col-size">{t('Size')}</span>
				<span class="col-date">{t('Date')}</span>
				<span />
				<span class="head-path" title={data.right}>
					<input
						class="path-input"
						key={data.right}
						defaultValue={data.right}
						title={t('Folder (Enter to compare)')}
						onKeyDown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								void run('setPath', { side: 'right', path: (e.target as HTMLInputElement).value });
							}
						}}
					/>
					<button class="jg-link browse" title={t('Choose the right folder')} onClick={() => run('browse', { side: 'right' })}>
						…
					</button>
				</span>
				<span class="col-size">{t('Size')}</span>
				<span class="col-date">{t('Date')}</span>
			</div>
			<div class="jg-scroll rows jg-focus-within" tabIndex={0}>
				{!shown.length && <div class="jg-empty">{t('No files match the filters')}</div>}
				{shown.map((e) => {
					const op = opOf(e);
					return (
						<div
							key={e.path}
							data-path={e.path}
							class={`jg-row entry ${e.state}${selected.includes(e.path) ? ' selected' : ''}`}
							title={ICON[e.state].label()}
							onClick={(ev) => setSelected(ev.metaKey || ev.ctrlKey ? (selected.includes(e.path) ? selected.filter((p) => p !== e.path) : [...selected, e.path]) : [e.path])}
							onDblClick={() => call('open', { path: e.path })}
							onContextMenu={(ev) => {
								ev.preventDefault();
								if (!selected.includes(e.path)) {
									setSelected([e.path]);
								}
								setMenu({ x: ev.clientX, y: ev.clientY });
							}}
						>
							<span class="side">{e.state !== 'right' ? e.path : ''}</span>
							<span class="col-size jg-muted">{size(e.leftSize)}</span>
							<span class="col-date jg-muted">{date(e.leftTime)}</span>
							<span
								class={`op op-${op}`}
								title={`${ICON[e.state].label()} · ${OPS[op].label()}`}
								onClick={(ev) => {
									ev.stopPropagation();
									cycle([e.path]);
								}}
							>
								<Icon name={op === 'none' ? ICON[e.state].icon : OPS[op].icon} className={`state ${e.state}`} />
							</span>
							<span class="side">{e.state !== 'left' ? e.path : ''}</span>
							<span class="col-size jg-muted">{size(e.rightSize)}</span>
							<span class="col-date jg-muted">{date(e.rightTime)}</span>
						</div>
					);
				})}
			</div>
			{pane && focused && focused.state !== 'equal' && (
				<div class="preview">
					<DiffViewer rpc={paneRpc} embedded />
				</div>
			)}
			<div class="footer jg-muted">
				{plural(shown.length, '{0} file', '{0} files')}
				{data.truncated && ` · ${t('Only the first 20000 files of each folder are compared.')}`}
			</div>
			{menu && (
				<PopupMenu
					x={menu.x}
					y={menu.y}
					onClose={() => setMenu(null)}
					items={[
						{ label: t('Set Copy to Right'), icon: 'arrow-right', onClick: () => setOp(selected, 'copyRight') },
						{ label: t('Set Copy to Left'), icon: 'arrow-left', onClick: () => setOp(selected, 'copyLeft') },
						...(pair.some((e) => opsFor(e).includes('delete')) ? [{ label: t('Set Delete'), icon: 'trash', onClick: () => setOp(selected, 'delete') }] : []),
						{ label: t('Set Do Nothing'), icon: 'blank', onClick: () => setOp(selected, 'none') },
						{ label: t('Set Default'), icon: 'discard', onClick: () => setOp(selected, undefined) },
						'sep',
						{ label: t('Mirror to Right'), icon: 'arrow-circle-right', onClick: () => mirror('right') },
						{ label: t('Mirror to Left'), icon: 'arrow-circle-left', onClick: () => mirror('left') },
						{ label: t('Edit Source (F4)'), icon: 'go-to-file', onClick: () => void call('editSource', { path: selected[0] }) },
						...(data.externalDiff && selected.length === 1 ? [{ label: t('Show Diff in External Tool'), icon: 'link-external', onClick: () => void call('externalFile', { path: selected[0] }) }] : []),
						'sep',
						{ label: t('Synchronize Selected (Enter)'), icon: 'check', onClick: () => synchronize(pair) },
						{
							label: t('Exclude from Results'),
							icon: 'eye-closed',
							onClick: () => {
								setExcluded(new Set([...excluded, ...selected]));
								setSelected([]);
							},
						},
						...(newPair ? [{ label: t('Compare New Files with Each Other'), icon: 'git-compare', onClick: () => void call('compareNew', newPair) }] : []),
					]}
				/>
			)}
		</div>
	);
}

render(<App />, document.getElementById('app')!);
