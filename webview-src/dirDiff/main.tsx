import '../common/base.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Icon, IconButton } from '../common/components';
import { call } from '../common/rpc';
import { plural, t } from '../common/l10n';

type State = 'left' | 'right' | 'different' | 'equal';

interface Entry {
	path: string;
	state: State;
	leftSize?: number;
	rightSize?: number;
}

interface Data {
	left: string;
	right: string;
	entries: Entry[];
	truncated: boolean;
	compareBy: string;
}

const ICON: Record<State, { icon: string; label: () => string }> = {
	left: { icon: 'arrow-left', label: () => t('Only on the left') },
	right: { icon: 'arrow-right', label: () => t('Only on the right') },
	different: { icon: 'diff-modified', label: () => t('Different') },
	equal: { icon: 'check', label: () => t('Equal') },
};

function App() {
	const [data, setData] = useState<Data | null>(null);
	const [show, setShow] = useState<Record<State, boolean>>({ left: true, right: true, different: true, equal: false });
	const [filter, setFilter] = useState('');
	const [selected, setSelected] = useState<string[]>([]);

	useEffect(() => {
		call<Data>('ready').then(setData);
	}, []);

	if (!data) {
		return <div class="jg-empty">{t('Comparing folders…')}</div>;
	}
	const f = filter.trim().toLowerCase();
	const shown = data.entries.filter((e) => show[e.state] && (!f || e.path.toLowerCase().includes(f)));
	const counts = (s: State) => data.entries.filter((e) => e.state === s).length;
	const run = async (method: string, params?: unknown) => setData(await call<Data>(method, params));

	return (
		<div class="dir-diff">
			<div class="jg-toolbar">
				{(Object.keys(ICON) as State[]).map((s) => (
					<IconButton icon={ICON[s].icon} title={`${ICON[s].label()} (${counts(s)})`} active={show[s]} onClick={() => setShow({ ...show, [s]: !show[s] })} />
				))}
				<span class="sep" />
				<input type="search" placeholder={t('Filter by name')} value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
				<select title={t('Compare by')} value={data.compareBy} onChange={(e) => run('compareBy', { by: (e.target as HTMLSelectElement).value })}>
					<option value="contents">{t('Compare by contents')}</option>
					<option value="size">{t('Compare by size')}</option>
					<option value="timestamp">{t('Compare by timestamp')}</option>
				</select>
				<span class="spacer" />
				<IconButton icon="arrow-right" title={t('Synchronize Selected to the Right')} disabled={!selected.length} onClick={() => run('sync', { paths: selected, to: 'right' })} />
				<IconButton icon="arrow-left" title={t('Synchronize Selected to the Left')} disabled={!selected.length} onClick={() => run('sync', { paths: selected, to: 'left' })} />
				<IconButton icon="refresh" title={t('Refresh')} onClick={() => run('refresh')} />
			</div>
			<div class="heads">
				<span title={data.left}>{data.left}</span>
				<span />
				<span title={data.right}>{data.right}</span>
			</div>
			<div class="jg-scroll rows jg-focus-within" tabIndex={0}>
				{!shown.length && <div class="jg-empty">{t('No files match the filters')}</div>}
				{shown.map((e) => (
					<div
						class={`jg-row entry ${e.state}${selected.includes(e.path) ? ' selected' : ''}`}
						title={ICON[e.state].label()}
						onClick={(ev) => setSelected(ev.metaKey || ev.ctrlKey ? (selected.includes(e.path) ? selected.filter((p) => p !== e.path) : [...selected, e.path]) : [e.path])}
						onDblClick={() => call('open', { path: e.path })}
					>
						<span class="side">{e.state !== 'right' ? e.path : ''}</span>
						<Icon name={ICON[e.state].icon} className={`state ${e.state}`} />
						<span class="side">{e.state !== 'left' ? e.path : ''}</span>
					</div>
				))}
			</div>
			<div class="footer jg-muted">
				{plural(shown.length, '{0} file', '{0} files')}
				{data.truncated && ` · ${t('Only the first 20000 files of each folder are compared.')}`}
			</div>
		</div>
	);
}

render(<App />, document.getElementById('app')!);
