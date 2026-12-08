import { useMemo, useState } from 'preact/hooks';
import { Icon, IconButton, PopupMenu, Toolbar } from '../common/components';
import { getState, patchState } from '../common/rpc';
import type { RefInfo, RefsPayload } from './types';
import { t } from '../common/l10n';

interface Node {
	key: string;
	label: string;
	depth: number;
	kind: 'section' | 'folder' | 'ref' | 'head';
	ref?: RefInfo;
	count?: number;
}

function folderTree(refs: RefInfo[], prefix: string, depth: number, collapsed: Set<string>, nameOf: (r: RefInfo) => string, group: boolean): Node[] {
	if (!group) {
		return refs.map((r) => ({ key: r.name, label: nameOf(r), depth, kind: 'ref', ref: r }));
	}
	const folders = new Map<string, RefInfo[]>();
	const leaves: RefInfo[] = [];
	for (const r of refs) {
		const name = nameOf(r);
		const i = name.indexOf('/');
		if (i > 0) {
			const f = name.slice(0, i);
			const arr = folders.get(f) ?? [];
			arr.push(r);
			folders.set(f, arr);
		} else {
			leaves.push(r);
		}
	}
	const out: Node[] = [];
	for (const [f, list] of [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		const key = `${prefix}/${f}`;
		out.push({ key, label: f, depth, kind: 'folder', count: list.length });
		if (!collapsed.has(key)) {
			out.push(...folderTree(list, key, depth + 1, collapsed, (r) => nameOf(r).slice(f.length + 1), group));
		}
	}
	for (const r of leaves.sort((a, b) => nameOf(a).localeCompare(nameOf(b)))) {
		out.push({ key: r.name, label: nameOf(r), depth, kind: 'ref', ref: r });
	}
	return out;
}

export function BranchesPane(props: {
	refs: RefsPayload;
	logId: string;
	selected?: string;
	onClick: (ref: string) => void;
	onDoubleClick: (ref: string) => void;
	onCommand: (cmd: string, args?: unknown[]) => void;
}) {
	const saved = getState<{ branchCollapsed: string[]; branchGroup: boolean; myBranches: boolean; branchTags: boolean }>();
	const [collapsed, setCollapsed] = useState<Set<string>>(new Set(saved.branchCollapsed ?? ['tags']));
	const [group, setGroup] = useState<boolean>(saved.branchGroup ?? true);
	const [mineOnly, setMineOnly] = useState<boolean>(saved.myBranches ?? false);
	const [showTags, setShowTags] = useState<boolean>(saved.branchTags ?? true);
	const [settingsMenu, setSettingsMenu] = useState<{ x: number; y: number } | null>(null);
	const [filter, setFilter] = useState('');
	const [multi, setMulti] = useState<string[]>([]);
	const [focused, setFocused] = useState<RefInfo | undefined>(undefined);
	const refArgs = (r: RefInfo) => ({ logId: props.logId, ref: r.shortName, refType: r.type });
	const selectedRefs = () =>
		multi.length > 1
			? multi.map((m) => props.refs.refs.find((r) => (r.type === 'tag' ? `refs/tags/${r.shortName}` : r.shortName) === m)).filter((r): r is RefInfo => !!r)
			: focused
				? [focused]
				: [];
	const forSelected = (command: string) => {
		const list = selectedRefs();
		if (list.length) {
			props.onCommand(command, [{ ...refArgs(list[0]), selectedRefs: list.length > 1 ? list.map((r) => ({ ref: r.shortName, refType: r.type })) : undefined }]);
		}
	};
	const favorites = new Set(props.refs.favorites ?? []);
	const mine = new Set(props.refs.mine ?? []);
	const setAllCollapsed = (keys: string[]) => {
		const next = new Set(keys);
		setCollapsed(next);
		patchState({ branchCollapsed: keys });
	};

	const toggle = (key: string) => {
		const next = new Set(collapsed);
		if (next.has(key)) {
			next.delete(key);
		} else {
			next.add(key);
		}
		setCollapsed(next);
		patchState({ branchCollapsed: [...next] });
	};

	const nodes = useMemo(() => {
		const f = filter.trim().toLowerCase();
		const match = (r: RefInfo) => (!f || r.shortName.toLowerCase().includes(f)) && (!mineOnly || r.type === 'tag' || !!r.current || mine.has(r.shortName));
		const sortFav = (a: RefInfo, b: RefInfo) => Number(favorites.has(b.shortName)) - Number(favorites.has(a.shortName)) || a.shortName.localeCompare(b.shortName);
		const out: Node[] = [{ key: 'HEAD', label: props.refs.detached ? t('HEAD (detached)') : t('HEAD (Current Branch)'), depth: 0, kind: 'head' }];
		const local = props.refs.refs.filter((r) => r.type === 'head' && match(r)).sort(sortFav);
		const remote = props.refs.refs.filter((r) => r.type === 'remote' && match(r)).sort(sortFav);
		const tags = showTags ? props.refs.refs.filter((r) => r.type === 'tag' && match(r)) : [];
		out.push({ key: 'local', label: t('Local'), depth: 0, kind: 'section', count: local.length });
		if (!collapsed.has('local') || f) {
			const favs = local.filter((r) => favorites.has(r.shortName));
			const rest = local.filter((r) => !favorites.has(r.shortName));
			out.push(...favs.map((r) => ({ key: r.name, label: r.shortName, depth: 1, kind: 'ref' as const, ref: r })));
			out.push(...folderTree(rest, 'local', 1, collapsed, (r) => r.shortName, group && !f));
		}
		out.push({ key: 'remote', label: t('Remote'), depth: 0, kind: 'section', count: remote.length });
		if (!collapsed.has('remote') || f) {
			const remotes = new Map<string, RefInfo[]>();
			for (const r of remote) {
				const arr = remotes.get(r.remote ?? '') ?? [];
				arr.push(r);
				remotes.set(r.remote ?? '', arr);
			}
			for (const [name, list] of remotes) {
				const key = `remote/${name}`;
				out.push({ key, label: name, depth: 1, kind: 'folder', count: list.length });
				if (!collapsed.has(key) || f) {
					out.push(...folderTree(list, key, 2, collapsed, (r) => r.shortName.slice(name.length + 1), group && !f));
				}
			}
		}
		if (tags.length) {
			out.push({ key: 'tags', label: t('Tags'), depth: 0, kind: 'section', count: tags.length });
			if (!collapsed.has('tags') || f) {
				out.push(...tags.sort((a, b) => b.shortName.localeCompare(a.shortName, undefined, { numeric: true })).map((r) => ({ key: r.name, label: r.shortName, depth: 1, kind: 'ref' as const, ref: r })));
			}
		}
		return out;
	}, [props.refs, collapsed, filter, group, mineOnly, showTags]);

	return (
		<div class="branches-pane">
			<Toolbar>
				<IconButton
					icon="add"
					title={focused ? t('New Branch from \'{0}\'...', focused.shortName) : t('New Branch...')}
					onClick={() => props.onCommand('changeline.newBranch', focused ? [{ ...refArgs(focused), startPoint: focused.type === 'tag' ? `refs/tags/${focused.shortName}` : focused.shortName }] : undefined)}
				/>
				<IconButton icon="arrow-down" title={t('Update Selected')} disabled={!selectedRefs().some((r) => r.type === 'head' && r.upstream)} onClick={() => forSelected('changeline.logBranch.update')} />
				<IconButton icon="trash" title={t('Delete Branch')} disabled={!selectedRefs().some((r) => !r.current)} onClick={() => forSelected('changeline.logBranch.delete')} />
				<IconButton icon="git-compare" title={t('Compare with Current')} disabled={!focused || focused.current} onClick={() => focused && props.onCommand('changeline.logBranch.compare', [refArgs(focused)])} />
				<IconButton
					icon="account"
					title={t('Show My Branches')}
					active={mineOnly}
					onClick={() => {
						setMineOnly(!mineOnly);
						patchState({ myBranches: !mineOnly });
					}}
				/>
				<IconButton icon="repo-fetch" title={t('Fetch')} onClick={() => props.onCommand('changeline.fetch')} />
				<IconButton icon="star-empty" title={t('Mark / Unmark as Favorite')} disabled={!focused || focused.type === 'tag'} onClick={() => focused && props.onCommand('changeline.logBranch.favorite', [refArgs(focused)])} />
				<IconButton icon="go-to-search" title={t('Navigate Log to Selected Branch Head')} disabled={!focused} onClick={() => focused && props.onClick(focused.type === 'tag' ? `refs/tags/${focused.shortName}` : focused.shortName)} />
				<IconButton icon="expand-all" title={t('Expand All')} onClick={() => setAllCollapsed([])} />
				<IconButton icon="collapse-all" title={t('Collapse All')} onClick={() => setAllCollapsed(nodes.filter((n) => n.kind === 'section' || n.kind === 'folder').map((n) => n.key))} />
				<span class="spacer" />
				<IconButton
					icon="settings-gear"
					title={t('Branches Pane Settings')}
					overflow={9}
					onClick={(e) => {
						const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
						setSettingsMenu({ x: r.left, y: r.bottom + 2 });
					}}
				/>
			</Toolbar>
			<div class="branch-search">
				<input type="search" class="branch-filter" placeholder={t('Search branches')} value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
			</div>
			<div
				class="jg-scroll branch-list jg-focus-within"
				tabIndex={0}
				onKeyDown={(e) => {
					if (!focused) {
						return;
					}
					if (e.key === ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && focused.type !== 'tag') {
						e.preventDefault();
						props.onCommand('changeline.logBranch.favorite', [refArgs(focused)]);
					} else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
						e.preventDefault();
						props.onCommand('changeline.copyText', [focused.shortName]);
					}
				}}
			>
				{nodes.map((n) => {
					const isRef = n.kind === 'ref' && n.ref;
					const ref = n.ref;
					const refName = n.kind === 'head' ? 'HEAD' : ref?.type === 'tag' ? `refs/tags/${ref.shortName}` : ref?.shortName;
					const multiSelected = !!refName && multi.length > 1 && multi.includes(refName);
					const remoteName = n.kind === 'folder' && n.depth === 1 && n.key.startsWith('remote/') ? n.key.slice(7) : undefined;
					const ctx = isRef || n.kind === 'head'
						? JSON.stringify({
							webviewSection: 'branch',
							logId: props.logId,
							ref: n.kind === 'head' ? 'HEAD' : ref!.shortName,
							refType: n.kind === 'head' ? 'head' : ref!.type,
							isCurrent: n.kind === 'head' || !!ref?.current,
							isLocal: ref?.type === 'head',
							isRemote: ref?.type === 'remote',
							isTag: ref?.type === 'tag',
							hasUpstream: !!ref?.upstream,
							inWorktree: ref?.type === 'head' && !!props.refs.worktreeBranches?.includes(ref.shortName),
							multipleRefs: multiSelected,
							selectedRefs: multiSelected ? multi.map((m) => ({ ref: m.replace(/^refs\/tags\//, ''), refType: m.startsWith('refs/tags/') ? 'tag' : props.refs.refs.find((r) => r.shortName === m && r.type !== 'tag')?.type ?? 'head' })) : undefined,
							preventDefaultContextMenuItems: true,
						})
						: remoteName
							? JSON.stringify({ webviewSection: 'remote', logId: props.logId, remote: remoteName, preventDefaultContextMenuItems: true })
							: undefined;
					return (
						<div
							key={n.key}
							class={`jg-row${(props.selected && refName === props.selected) || multiSelected ? ' selected' : ''}${n.kind === 'section' ? ' section' : ''}`}
							style={{ paddingLeft: `${4 + n.depth * 14}px` }}
							data-vscode-context={ctx}
							onClick={(e) => {
								if (n.kind === 'section' || n.kind === 'folder') {
									toggle(n.key);
								} else if (refName && (e.metaKey || e.ctrlKey)) {
									setMulti(multi.includes(refName) ? multi.filter((m) => m !== refName) : [...(multi.length ? multi : props.selected ? [props.selected] : []), refName]);
								} else if (refName) {
									setMulti([]);
									setFocused(ref);
									props.onClick(refName);
								}
							}}
							onDblClick={() => refName && props.onDoubleClick(refName)}
							title={ref ? `${ref.shortName}${ref.upstream ? ` → ${ref.upstream}` : ''}` : n.label}
						>
							{n.kind === 'section' || n.kind === 'folder' ? (
								<>
									<Icon name={collapsed.has(n.key) && !filter ? 'chevron-right' : 'chevron-down'} className="twisty" />
									{n.kind === 'folder' && <Icon name={n.depth === 1 && n.key.startsWith('remote/') ? 'cloud' : 'folder'} />}
									<span class="name">{n.label}</span>
								</>
							) : n.kind === 'head' ? (
								<>
									<span class="twisty" />
									<Icon name="target" />
									<span class="name">{n.label}</span>
								</>
							) : (
								<>
									<span class="twisty" />
									{favorites.has(ref!.shortName) && ref!.type !== 'tag' ? (
										<Icon name="star-full" className="fav" title={t('Favorite')} />
									) : (
										<Icon name={ref!.type === 'tag' ? 'tag' : ref!.current ? 'git-branch' : 'git-branch'} className={ref!.current ? 'current-icon' : 'ref-icon'} />
									)}
									<span class={`name${ref!.current ? ' current' : ''}`}>{n.label}</span>
									{ref!.type === 'head' && (ref!.ahead || ref!.behind) ? (
										<span class="track">
											{ref!.behind ? <span class="incoming">↓{ref!.behind}</span> : null}
											{ref!.ahead ? <span class="outgoing">↑{ref!.ahead}</span> : null}
										</span>
									) : null}
									{ref!.upstreamGone && <span class="detail">{t('gone')}</span>}
								</>
							)}
						</div>
					);
				})}
			</div>
			{settingsMenu && (
				<PopupMenu
					x={settingsMenu.x}
					y={settingsMenu.y}
					onClose={() => setSettingsMenu(null)}
					items={[
						{
							label: `${showTags ? '✓ ' : '   '}${t('Show Tags')}`,
							onClick: () => {
								setShowTags(!showTags);
								patchState({ branchTags: !showTags });
							},
						},
						{
							label: `${group ? '✓ ' : '   '}${t('Group by Directory')}`,
							onClick: () => {
								setGroup(!group);
								patchState({ branchGroup: !group });
							},
						},
					]}
				/>
			)}
		</div>
	);
}
