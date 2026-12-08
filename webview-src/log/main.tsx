import '../common/base.css';
import './style.css';
import { render } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { collapseLinearBranches, GraphRow, layoutGraph, linearRuns } from '../../src/shared/graph';
import { CENTER_MIN_WIDTH, fitPanes } from '../../src/shared/paneLayout';
import { Icon, IconButton, PopupMenu, Toolbar, useSplitter } from '../common/components';
import { formatDate, fullDate } from '../common/format';
import { call, getState, on, patchState } from '../common/rpc';
import { BranchesPane } from './branches';
import { DetailsPane, IssueText, setIssuePreviewDelay } from './details';
import { GraphCell, graphColor, ROW_HEIGHT } from './graph';
import type { CommitInfo, Details, Filters, InitData, RefLabel, RefsPayload } from './types';
import { plural, t } from '../common/l10n';
import { mountDialogLayer, setDialogPreviewRenderer } from '../common/dialog';
import { DiffPreview, PreviewData } from '../common/diffPreview';
import type { FileChange } from '../../src/shared/types';

interface ViewOptions {
	showBranches: boolean;
	showDetails: boolean;
	showHash: boolean;
	highlightCurrent: boolean;
	highlightMine: boolean;
	collapseLinear: boolean;
	topo?: boolean;
	commitTimestamp: boolean;
	refsLeft: boolean;
	showAuthorCol: boolean;
	showDateCol: boolean;
	highlightMerges: boolean;
	highlightNotPicked: boolean;
	firstParent: boolean;
	noMerges: boolean;
	rootNames: boolean;
	longEdges: boolean;
	compactRefs: boolean;
	tagNames: boolean;
	showDiffPreview: boolean;
	previewBottom: boolean;
	showCommitDetails: boolean;
	mergeSeparately: boolean;
	dateFormat: 'relative' | 'absolute';
	colAuthor: number;
	colDate: number;
	colHash: number;
}

function buildLabels(p: RefsPayload): Map<string, RefLabel[]> {
	const map = new Map<string, RefLabel[]>();
	const add = (hash: string, l: RefLabel, front = false) => {
		const arr = map.get(hash) ?? [];
		if (front) {
			arr.unshift(l);
		} else {
			arr.push(l);
		}
		map.set(hash, arr);
	};
	const remotes = new Map(p.refs.filter((r) => r.type === 'remote').map((r) => [r.shortName, r]));
	const consumed = new Set<string>();
	for (const h of p.refs.filter((r) => r.type === 'head')) {
		let text = h.shortName;
		let title = t('Local branch {0}', h.shortName);
		if (h.upstream) {
			const u = remotes.get(h.upstream);
			if (u && u.hash === h.hash && u.shortName === `${u.remote}/${h.shortName}`) {
				text = `${u.remote} & ${h.shortName}`;
				title = t('Local branch {0} and {1}', h.shortName, u.shortName);
				consumed.add(u.shortName);
			}
		}
		add(h.hash, { text, kind: h.current ? 'current' : 'local', title, ref: h }, h.current);
	}
	for (const r of remotes.values()) {
		if (!consumed.has(r.shortName)) {
			add(r.hash, { text: r.shortName, kind: 'remote', title: t('Remote branch {0}', r.shortName), ref: r });
		}
	}
	for (const item of p.refs.filter((r) => r.type === 'tag')) {
		add(item.hash, { text: item.shortName, kind: 'tag', title: t('Tag {0}', item.shortName), ref: item });
	}
	if (p.detached && p.head) {
		add(p.head, { text: 'HEAD', kind: 'head', title: t('Detached HEAD') }, true);
	}
	return map;
}

const check = (on: boolean, label: string) => `${on ? '✓ ' : '   '}${label}`;

function reachableFrom(head: string | undefined, commits: CommitInfo[]): Set<string> {
	const set = new Set<string>();
	if (!head) {
		return set;
	}
	const byHash = new Map(commits.map((c) => [c.hash, c]));
	const stack = [head];
	while (stack.length) {
		const h = stack.pop()!;
		if (set.has(h)) {
			continue;
		}
		set.add(h);
		const c = byHash.get(h);
		if (c) {
			stack.push(...c.parents);
		}
	}
	return set;
}

/** View options a History tab shares with the other History tabs (JetBrains keeps them per tool window, not per tab). */
const HISTORY_OPTIONS: (keyof ViewOptions)[] = ['showDetails', 'showHash', 'commitTimestamp', 'showAuthorCol', 'showDateCol', 'showDiffPreview', 'previewBottom', 'showCommitDetails', 'dateFormat', 'colAuthor', 'colDate', 'colHash'];

function FilterButton(props: { label: string; icon: string; compact: boolean; value?: string; onClick: () => void; onClear: () => void }) {
	return (
		<span class={`filter-btn${props.value ? ' active' : ''}`} data-overflow={1}>
			<button class="filter-main" onClick={props.onClick} title={props.value ? `${props.label}: ${props.value}` : t('Filter by {0}', props.label)}>
				{props.compact ? <Icon name={props.icon} /> : props.label}
				{props.value && !props.compact ? `: ${props.value}` : ''} <Icon name="chevron-down" />
			</button>
			{props.value && (
				<button class="filter-clear" title={t('Clear')} onClick={props.onClear}>
					<Icon name="close" />
				</button>
			)}
		</span>
	);
}

function App() {
	const [init, setInit] = useState<InitData | null>(null);
	const [refs, setRefs] = useState<RefsPayload>({ refs: [] });
	const [filters, setFilters] = useState<Filters>({});
	const [text, setText] = useState('');
	const [recentSearches, setRecentSearches] = useState<string[]>([]);
	const [searchMenu, setSearchMenu] = useState<{ x: number; y: number } | null>(null);
	const [allCommits, setCommits] = useState<CommitInfo[]>([]);
	const [hasMore, setHasMore] = useState(false);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | undefined>();
	const [selected, setSelected] = useState<string[]>([]);
	const [details, setDetails] = useState<Details | undefined>();
	const [parentIndex, setParentIndex] = useState(-1);
	const [detailsLoading, setDetailsLoading] = useState(false);
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const saved = getState<ViewOptions>();
	const [opts, setOpts] = useState<ViewOptions>({
		showBranches: saved.showBranches ?? true,
		showDetails: saved.showDetails ?? true,
		showHash: saved.showHash ?? false,
		highlightCurrent: saved.highlightCurrent ?? false,
		highlightMine: saved.highlightMine ?? false,
		collapseLinear: saved.collapseLinear ?? false,
		topo: saved.topo ?? (saved as { intelliSort?: boolean }).intelliSort,
		commitTimestamp: saved.commitTimestamp ?? false,
		refsLeft: saved.refsLeft ?? false,
		showAuthorCol: saved.showAuthorCol ?? true,
		showDateCol: saved.showDateCol ?? true,
		highlightMerges: saved.highlightMerges ?? false,
		highlightNotPicked: saved.highlightNotPicked ?? false,
		firstParent: saved.firstParent ?? false,
		noMerges: saved.noMerges ?? false,
		rootNames: saved.rootNames ?? false,
		longEdges: saved.longEdges ?? false,
		compactRefs: saved.compactRefs ?? false,
		tagNames: saved.tagNames ?? false,
		showDiffPreview: saved.showDiffPreview ?? false,
		previewBottom: saved.previewBottom ?? false,
		showCommitDetails: saved.showCommitDetails ?? true,
		mergeSeparately: saved.mergeSeparately ?? false,
		dateFormat: saved.dateFormat ?? 'relative',
		colAuthor: saved.colAuthor ?? 130,
		colDate: saved.colDate ?? 130,
		colHash: saved.colHash ?? 80,
	});
	const [branchWidth, onBranchSplit] = useSplitter('branches', 200, { min: 120, max: 600 });
	const [detailsWidth, onDetailsSplit] = useSplitter('details', 340, { min: 180, max: 900, invert: true });
	const [previewWidth, onPreviewSplit] = useSplitter('preview', 560, { min: 240, max: 1600, invert: true });
	const [previewHeight, onPreviewHSplit] = useSplitter('previewBottom', 260, { vertical: true, invert: true, min: 80, max: 1200 });
	const [previewFile, setPreviewFile] = useState<FileChange | undefined>(undefined);
	const [preview, setPreview] = useState<PreviewData | undefined>(undefined);
	const [previewLoading, setPreviewLoading] = useState(false);
	const tableRef = useRef<HTMLDivElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const [checks, setChecks] = useState<Record<string, { state: string; url?: string }>>({});
	const asked = useRef(new Set<string>());
	const checkTimer = useRef(0);
	const visibleHashes = useRef<string[]>([]);
	const [signatures, setSignatures] = useState<Record<string, { status: string; signer: string }>>({});
	const askedSigs = useRef(new Set<string>());
	const sigTimer = useRef(0);
	const sigHashes = useRef<string[]>([]);
	useEffect(() => {
		const wanted = sigHashes.current.filter((h) => !askedSigs.current.has(h));
		if (!wanted.length) {
			return;
		}
		window.clearTimeout(sigTimer.current);
		sigTimer.current = window.setTimeout(() => {
			wanted.forEach((h) => askedSigs.current.add(h));
			call<Record<string, { status: string; signer: string }>>('signatures', { hashes: wanted }).then((found) => setSignatures((prev) => ({ ...prev, ...found })), () => undefined);
		}, 200);
	});
	useEffect(() => {
		const wanted = visibleHashes.current.filter((h) => !asked.current.has(h));
		if (!wanted.length) {
			return;
		}
		window.clearTimeout(checkTimer.current);
		checkTimer.current = window.setTimeout(() => {
			wanted.forEach((h) => asked.current.add(h));
			call<Record<string, { state: string; url?: string }>>('checks', { hashes: wanted }).then((found) => setChecks((prev) => ({ ...prev, ...found })), () => undefined);
		}, 300);
	});
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.altKey && e.shiftKey && e.code === 'KeyA' && isHistoryRef.current) {
				e.preventDefault();
				void call('command', { command: 'changeline.history.showAllAffectedFiles', args: [{ logId: idRef.current }] });
				return;
			}
			if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) {
				return;
			}
			if (e.key === 'F5') {
				e.preventDefault();
				void loadRef.current(filtersRef.current, false, []);
			} else if (e.key === 'f') {
				e.preventDefault();
				void call('goTo');
			} else if (e.key === 'l') {
				e.preventDefault();
				rootRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);
	const [totalWidth, setTotalWidth] = useState(window.innerWidth);
	const [scrollTop, setScrollTop] = useState(0);
	const [viewport, setViewport] = useState(400);
	const anchor = useRef<string | undefined>(undefined);
	const pendingSelect = useRef<string | undefined>(undefined);
	const loadToken = useRef(0);
	const detailsTimer = useRef<number | undefined>(undefined);

	const isHistory = init?.scope.kind === 'history';
	const pageSize = init?.settings.pageSize ?? 1000;
	const topo = opts.topo ?? init?.settings.order === 'topo';
	const orderRef = useRef<{ order?: 'date' | 'topo'; firstParent: boolean; noMerges: boolean }>({ firstParent: false, noMerges: false });
	orderRef.current = { order: opts.topo === undefined ? undefined : opts.topo ? 'topo' : 'date', firstParent: opts.firstParent, noMerges: opts.noMerges };

	const setOpt = (patch: Partial<ViewOptions>) => {
		const next = { ...opts, ...patch };
		setOpts(next);
		patchState(patch);
		const shared = Object.fromEntries(Object.entries(patch).filter(([k]) => HISTORY_OPTIONS.includes(k as keyof ViewOptions)));
		if (isHistory && Object.keys(shared).length) {
			void call('saveHistoryOptions', { options: shared });
		}
	};

	const [filteredGraph, setFilteredGraph] = useState(false);
	const load = useCallback(async (f: Filters, append: boolean, current: CommitInfo[]) => {
		const token = ++loadToken.current;
		setLoading(true);
		try {
			const skipByRoot: Record<string, number> = {};
			if (append) {
				for (const c of current) {
					if (c.root) {
						skipByRoot[c.root] = (skipByRoot[c.root] ?? 0) + 1;
					}
				}
			}
			const res = await call<{ commits: CommitInfo[]; hasMore: boolean; filteredGraph?: boolean }>('load', { filters: f, skip: append ? current.length : 0, limit: pageSize, skipByRoot, ...orderRef.current });
			setFilteredGraph(!!res.filteredGraph);
			if (token !== loadToken.current) {
				return;
			}
			const next = append ? [...current, ...res.commits] : res.commits;
			setCommits(next);
			setHasMore(res.hasMore);
			setError(undefined);
			const want = pendingSelect.current;
			if (want) {
				const found = next.find((c) => c.hash.startsWith(want));
				if (found) {
					pendingSelect.current = undefined;
					select([found.hash], next);
					scrollToHash(found.hash);
				} else if (res.hasMore && next.length < pageSize * 10) {
					void load(f, true, next);
					return;
				}
			}
		} catch (e) {
			if (token === loadToken.current) {
				setError(String((e as Error).message ?? e));
			}
		} finally {
			if (token === loadToken.current) {
				setLoading(false);
			}
		}
	}, [pageSize]);

	useEffect(() => {
		call<InitData>('init').then((d) => {
			setInit(d);
			setRecentSearches(d.recentSearches ?? []);
			setRefs(d);
			setIssuePreviewDelay(d.settings.issuePreviewDelay ?? 0);
			const f: Filters = d.scope.filters ?? {};
			setFilters(f);
			setText(f.text ?? '');
			setOpts((o) => {
				const own = getState<ViewOptions>();
				const next = { ...o, dateFormat: own.dateFormat ?? d.settings.dateFormat ?? 'relative' };
				if (d.scope.kind !== 'history') {
					return next;
				}
				const shared = { showDiffPreview: true, ...(d.historyOptions ?? {}) } as Partial<ViewOptions>;
				for (const key of HISTORY_OPTIONS) {
					if (own[key] === undefined && shared[key] !== undefined) {
						(next as Record<string, unknown>)[key] = shared[key];
					}
				}
				return { ...next, showBranches: false };
			});
			void load(f, false, []);
		});
	}, []);

	const filtersRef = useRef(filters);
	filtersRef.current = filters;
	const loadRef = useRef(load);
	loadRef.current = load;
	const isHistoryRef = useRef(false);
	isHistoryRef.current = init?.scope.kind === 'history';
	const idRef = useRef('');
	idRef.current = init?.id ?? '';
	const selectedRef = useRef(selected);
	selectedRef.current = selected;
	const commitsRef = useRef(allCommits);
	commitsRef.current = allCommits;
	const mergeSeparatelyRef = useRef(opts.mergeSeparately);
	mergeSeparatelyRef.current = opts.mergeSeparately;

	useEffect(() => {
		const offs = [
			on('refresh', async () => {
				setRefs(await call<RefsPayload>('refs'));
				pendingSelect.current = pendingSelect.current ?? selectedRef.current[0];
				void load(filtersRef.current, false, []);
			}),
			on<{ hash: string }>('select', ({ hash }) => {
				const cs = commitsRef.current;
				const found = cs.find((c) => c.hash.startsWith(hash));
				if (found) {
					pendingSelect.current = undefined;
					anchor.current = found.hash;
					select([found.hash], cs);
					scrollToHash(found.hash);
				} else {
					pendingSelect.current = hash;
					void load(filtersRef.current, false, []);
				}
			}),
			on<Filters>('filters', (f) => {
				setFilters(f);
				setText(f.text ?? '');
				void load(f, false, []);
			}),
			on<{ repos: InitData['repos']; repoRoot?: string }>('repos', (r) => setInit((i) => (i ? { ...i, ...r } : i))),
		];
		return () => offs.forEach((o) => o());
	}, [load]);

	const applyFilters = (patch: Partial<Filters>) => {
		const next = { ...filters, ...patch };
		setFilters(next);
		void load(next, false, []);
		if (patch.text) {
			void call<string[]>('rememberSearch', { text: patch.text }).then(setRecentSearches);
		}
	};

	useEffect(() => {
		if (!init || (filters.text ?? '') === text) {
			return;
		}
		const entry = window.setTimeout(() => applyFilters({ text: text || undefined }), 450);
		return () => window.clearTimeout(entry);
	}, [text]);

	const graphEnabled = filteredGraph || (!filters.users?.length && !filters.text && !filters.since && !filters.until);
	const labels = useMemo(() => buildLabels(refs), [refs]);
	const [expandedRuns, setExpandedRuns] = useState<Set<string>>(new Set());
	const [collapsedRuns, setCollapsedRuns] = useState<Set<string>>(new Set());
	const runs = useMemo(() => (graphEnabled ? linearRuns(allCommits, labels, refs.head) : []), [allCommits, labels, refs.head, graphEnabled]);
	const collapsed = useMemo(
		() => (graphEnabled && (opts.collapseLinear || collapsedRuns.size) ? collapseLinearBranches(allCommits, labels, refs.head, expandedRuns, opts.collapseLinear ? undefined : collapsedRuns) : undefined),
		[allCommits, labels, refs.head, opts.collapseLinear, graphEnabled, expandedRuns, collapsedRuns],
	);
	/** Collapses or expands the linear branch a commit belongs to, like a click on a branch of the JetBrains graph. */
	const toggleRun = (hash: string): boolean => {
		const run = runs.find((r) => r.includes(hash));
		if (!run) {
			return false;
		}
		const top = run[0];
		const isCollapsed = !!collapsed?.counts.has(top);
		const without = (set: Set<string>) => new Set([...set].filter((h) => h !== top));
		if (opts.collapseLinear) {
			setExpandedRuns(isCollapsed ? new Set([...expandedRuns, top]) : without(expandedRuns));
		} else {
			setCollapsedRuns(isCollapsed ? without(collapsedRuns) : new Set([...collapsedRuns, top]));
		}
		return true;
	};
	const commits = useMemo(() => (collapsed ? collapsed.visible : allCommits), [collapsed, allCommits]);
	const graph = useMemo<GraphRow[]>(() => (graphEnabled ? layoutGraph(commits, { longEdges: opts.longEdges }) : []), [commits, graphEnabled, opts.longEdges]);
	const visibleRef = useRef(commits);
	visibleRef.current = commits;
	const inHead = useMemo(() => (commits.some((c) => c.inHead !== undefined) ? new Set(commits.filter((c) => c.inHead).map((c) => c.hash)) : reachableFrom(refs.head, commits)), [refs.head, commits]);
	const [notPicked, setNotPicked] = useState<Set<string> | undefined>(undefined);
	const pickedBranch = opts.highlightNotPicked && filters.branches?.length === 1 ? filters.branches[0] : undefined;
	useEffect(() => {
		setNotPicked(undefined);
		if (pickedBranch) {
			call<string[]>('notCherryPicked', { branch: pickedBranch }).then((list) => setNotPicked(new Set(list)), () => undefined);
		}
	}, [pickedBranch, refs.head]);
	const authors = useMemo(() => [...new Set(commits.map((c) => c.author))], [commits]);
	const index = useMemo(() => new Map(commits.map((c, i) => [c.hash, i])), [commits]);

	const select = (hashes: string[], list = commits) => {
		pendingSelect.current = undefined;
		setSelected(hashes);
		const sel = hashes.map((h) => list.find((c) => c.hash === h)).filter(Boolean) as CommitInfo[];
		sel.sort((a, b) => list.indexOf(a) - list.indexOf(b));
		void call('selection', { hashes: sel.map((c) => c.hash), commits: sel });
		window.clearTimeout(detailsTimer.current);
		if (!sel.length) {
			setDetails(undefined);
			return;
		}
		setDetailsLoading(true);
		const parent = mergeSeparatelyRef.current ? -2 : -1;
		setParentIndex(parent);
		detailsTimer.current = window.setTimeout(async () => {
			try {
				const d = await call<Details>('details', { hashes: sel.map((c) => c.hash), root: sel[0].root, parentIndex: parent });
				setDetails(d);
			} catch (e) {
				setDetails(undefined);
			} finally {
				setDetailsLoading(false);
			}
		}, 120);
	};

	useEffect(() => {
		if (!opts.showDiffPreview || !previewFile || !details) {
			setPreview(undefined);
			return;
		}
		let stale = false;
		setPreviewLoading(true);
		call<PreviewData | undefined>('fileDiff', { hashes: details.commits.map((c) => c.hash), path: previewFile.path, origPath: previewFile.origPath, status: previewFile.status, parentIndex: (previewFile as { parent?: number }).parent ?? parentIndex, root: details.root })
			.then((d) => !stale && setPreview(d), () => !stale && setPreview(undefined))
			.finally(() => !stale && setPreviewLoading(false));
		return () => {
			stale = true;
		};
	}, [opts.showDiffPreview, previewFile, details, parentIndex]);

	/** Scrolls to a commit by hash, using the currently visible (possibly collapsed) list. */
	const scrollToHash = (hash: string) => {
		requestAnimationFrame(() => {
			const i = visibleRef.current.findIndex((c) => c.hash === hash);
			if (i >= 0) {
				scrollTo(i);
			}
		});
	};

	const scrollTo = (i: number) => {
		requestAnimationFrame(() => {
			const el = tableRef.current;
			if (!el || i < 0) {
				return;
			}
			const top = i * ROW_HEIGHT;
			if (top < el.scrollTop || top + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
				el.scrollTop = Math.max(0, top - el.clientHeight / 3);
			}
		});
	};

	useLayoutEffect(() => {
		const el = tableRef.current;
		const root = rootRef.current;
		if (!el || !root) {
			return;
		}
		const ro = new ResizeObserver(() => {
			setViewport(el.clientHeight);
			setTotalWidth(root.clientWidth);
		});
		ro.observe(el);
		ro.observe(root);
		setViewport(el.clientHeight);
		setTotalWidth(root.clientWidth);
		return () => ro.disconnect();
	}, [init]);

	const onScroll = (e: Event) => {
		const el = e.target as HTMLDivElement;
		setScrollTop(el.scrollTop);
		if (hasMore && !loading && el.scrollTop + el.clientHeight > el.scrollHeight - ROW_HEIGHT * 20) {
			void load(filters, true, allCommits);
		}
	};

	const rowClick = (c: CommitInfo, e: MouseEvent) => {
		if (e.shiftKey && anchor.current && index.has(anchor.current)) {
			const a = index.get(anchor.current)!;
			const b = index.get(c.hash)!;
			const [lo, hi] = a < b ? [a, b] : [b, a];
			select(commits.slice(lo, hi + 1).map((x) => x.hash));
		} else if (e.metaKey || e.ctrlKey) {
			anchor.current = c.hash;
			select(selected.includes(c.hash) ? selected.filter((h) => h !== c.hash) : [...selected, c.hash]);
		} else {
			anchor.current = c.hash;
			select([c.hash]);
		}
	};

	const onKeyDown = (e: KeyboardEvent) => {
		if (!commits.length) {
			return;
		}
		const cur = selected.length ? index.get(selected[selected.length - 1]) ?? 0 : -1;
		let next = cur;
		const page = Math.max(1, Math.floor(viewport / ROW_HEIGHT) - 1);
		switch (e.key) {
			case 'ArrowDown':
				next = Math.min(commits.length - 1, cur + 1);
				break;
			case 'ArrowUp':
				next = Math.max(0, cur - 1);
				break;
			case 'PageDown':
				next = Math.min(commits.length - 1, cur + page);
				break;
			case 'PageUp':
				next = Math.max(0, cur - page);
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = commits.length - 1;
				break;
			case 'Enter':
				if (isHistory && selected[0]) {
					void call('openCommitDiffForPath', { hash: selected[0], path: commits.find((c) => c.hash === selected[0])?.path });
				}
				return;
			case 'a':
				if (e.metaKey || e.ctrlKey) {
					e.preventDefault();
					select(commits.map((c) => c.hash));
				}
				return;
			case 'ArrowLeft':
			case 'ArrowRight':
				if (selected.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
					e.preventDefault();
					void call('command', { command: e.key === 'ArrowLeft' ? 'changeline.log.goToParent' : 'changeline.log.goToChild', args: [{ logId: init?.id, hash: selected[0] }] });
				}
				return;
			case 'F2':
				if (selected.length === 1) {
					e.preventDefault();
					void call('command', { command: 'changeline.log.editMessage', args: [{ logId: init?.id, hash: selected[0] }] });
				}
				return;
			case 'd':
				if ((e.metaKey || e.ctrlKey) && selected.length) {
					e.preventDefault();
					void call('command', { command: 'changeline.log.showDiff', args: [{ logId: init?.id, hash: selected[0] }] });
				}
				return;
			default:
				return;
		}
		e.preventDefault();
		if (e.shiftKey && anchor.current && index.has(anchor.current)) {
			const a = index.get(anchor.current)!;
			const [lo, hi] = a < next ? [a, next] : [next, a];
			select(commits.slice(lo, hi + 1).map((x) => x.hash));
		} else {
			anchor.current = commits[next].hash;
			select([commits[next].hash]);
		}
		scrollTo(next);
	};

	const navigateTo = async (ref: string) => {
		const hash = await call<string | undefined>('branchClick', { ref });
		if (!hash) {
			return;
		}
		const i = index.get(hash);
		if (i !== undefined) {
			anchor.current = hash;
			select([hash]);
			scrollTo(i);
		} else {
			pendingSelect.current = hash;
			void load(filters, true, allCommits);
		}
	};

	const colResize = (key: 'colAuthor' | 'colDate' | 'colHash') => (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		const startX = e.clientX;
		const start = opts[key];
		let cur = start;
		const move = (ev: MouseEvent) => {
			cur = Math.max(50, Math.min(500, start - (ev.clientX - startX)));
			setOpts((o) => ({ ...o, [key]: cur }));
		};
		const up = () => {
			window.removeEventListener('mousemove', move);
			window.removeEventListener('mouseup', up);
			patchState({ [key]: cur });
		};
		window.addEventListener('mousemove', move);
		window.addEventListener('mouseup', up);
	};

	if (!init) {
		return <div class="jg-empty">{t('Loading…')}</div>;
	}
	if (!init.repoRoot) {
		return <div class="jg-empty">{t('No Git repository found in the workspace.')}</div>;
	}

	const total = commits.length;
	const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 15);
	const last = Math.min(total, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + 15);
	const visible = commits.slice(first, last);
	const showChecks = !!init.checks && init.repoRoot !== '*';
	visibleHashes.current = showChecks ? visible.map((c) => c.hash) : [];
	sigHashes.current = init.signatures && init.repoRoot !== '*' ? visible.map((c) => c.hash) : [];
	const showSigs = !!init.signatures && init.repoRoot !== '*' && Object.values(signatures).some((x) => x.status !== 'N');
	const selectedSet = new Set(selected);
	const me = init.user.name;
	const showBranches = opts.showBranches && !isHistory;
	const showPreview = opts.showDetails && opts.showDiffPreview;
	const panes = fitPanes(totalWidth, {
		branches: showBranches ? Math.min(branchWidth, Math.max(120, totalWidth * 0.24)) : 0,
		details: opts.showDetails ? Math.min(detailsWidth, Math.max(180, totalWidth * 0.36)) : 0,
		preview: showPreview && !opts.previewBottom ? Math.min(previewWidth, Math.max(240, totalWidth * 0.45)) : 0,
	});
	const bw = panes.branches;
	const dw = panes.details;
	const pw = panes.preview;
	const previewRight = showPreview && !opts.previewBottom && pw > 0;
	const previewBelow = showPreview && !previewRight;
	const centerWidth = totalWidth - (showBranches ? bw : 0) - (opts.showDetails ? dw : 0) - (previewRight ? pw : 0);
	const minWidth = (showBranches ? bw : 0) + CENTER_MIN_WIDTH + (opts.showDetails ? dw : 0) + (previewRight ? pw : 0);
	const showAuthor = opts.showAuthorCol && centerWidth > 470;
	const showDate = opts.showDateCol && centerWidth > 360;
	const showHashCol = opts.showHash && centerWidth > 600;
	const allRepos = init.repoRoot === '*';
	const rootIndex = new Map(init.repos.map((r, i) => [r.root, i]));
	const rootName = new Map(init.repos.map((r) => [r.root, r.name]));
	const showRootCol = allRepos && opts.rootNames;
	const compact = centerWidth < 640;
	const rootStrip = allRepos && !showRootCol;
	const showPathCol = new Set(commits.map((c) => c.path).filter(Boolean)).size > 1;
	const gridCols = `${showRootCol ? '110px ' : rootStrip ? '4px ' : ''}minmax(0, 1fr)${showSigs ? ' 20px' : ''}${showChecks ? ' 20px' : ''}${showPathCol ? ' minmax(80px, 0.6fr)' : ''}${showAuthor ? ` ${opts.colAuthor}px` : ''}${showDate ? ` ${opts.colDate}px` : ''}${showHashCol ? ` ${opts.colHash}px` : ''}`;
	const branchLabel = filters.branches?.length ? filters.branches.map((b) => (b === '*' ? t('All') : b)).join(', ') : undefined;
	const datePattern = init.settings.datePattern?.trim() || undefined;

	const labelsOf = (rowLabels: RefLabel[] | undefined) =>
		rowLabels && (
			<span class={`labels${opts.compactRefs ? ' compact' : ''}${opts.refsLeft ? ' left' : ''}`}>
				{rowLabels.map((l) => {
					const named = l.kind === 'tag' ? opts.tagNames && !opts.compactRefs : !opts.compactRefs || l.kind === 'current' || l.kind === 'head';
					const ctx = l.ref
						? JSON.stringify({
								webviewSection: 'branch',
								logId: init.id,
								ref: l.ref.shortName,
								refType: l.ref.type,
								isCurrent: !!l.ref.current,
								isLocal: l.ref.type === 'head',
								isRemote: l.ref.type === 'remote',
								isTag: l.ref.type === 'tag',
								hasUpstream: !!l.ref.upstream,
								inWorktree: l.ref.type === 'head' && !!refs.worktreeBranches?.includes(l.ref.shortName),
								preventDefaultContextMenuItems: true,
							})
						: undefined;
					return (
						<span class={`ref-label ${l.kind}${named ? '' : ' icon-only'}`} title={l.title} data-vscode-context={ctx}>
							<Icon name={l.kind === 'tag' ? 'tag' : l.kind === 'head' ? 'target' : 'git-branch'} />
							{named && <span class="ref-text">{l.text}</span>}
						</span>
					);
				})}
			</span>
		);

	return (
		<div class="log-view" ref={rootRef}>
			<div class="jg-split-h" style={{ minWidth: `${minWidth}px` }}>
				{showBranches && (
					<>
						<div class="left-pane" style={{ width: `${bw}px` }}>
							<BranchesPane
								refs={refs}
								logId={init.id}
								selected={filters.branches?.length === 1 ? filters.branches[0] : undefined}
								onClick={(ref) => (refs.clickAction === 'filter' ? applyFilters({ branches: [ref] }) : void navigateTo(ref))}
								onDoubleClick={(ref) => (refs.clickAction === 'filter' ? void navigateTo(ref) : applyFilters({ branches: [ref] }))}
								onCommand={(command, args) => void call('command', { command, args })}
							/>
						</div>
						<div class="jg-splitter-v" onMouseDown={onBranchSplit as any} />
					</>
				)}
				<div class="center-pane">
					<Toolbar class="filter-bar">
						{!isHistory && (
							<IconButton icon="layout-sidebar-left" title={t('Show Branches')} active={opts.showBranches} overflow={3} onClick={() => setOpt({ showBranches: !opts.showBranches })} />
						)}
						{init.repos.length > 1 && !isHistory && (
							<select
								class="repo-select"
								data-overflow={1}
								value={init.repoRoot}
								title={t('Repository')}
								onChange={async (e) => {
									const root = (e.target as HTMLSelectElement).value;
									window.clearTimeout(detailsTimer.current);
									setInit({ ...init, repoRoot: root });
									setRefs(await call<RefsPayload>('setRepo', { root }));
									setSelected([]);
									setDetails(undefined);
									void load(filtersRef.current, false, []);
								}}
							>
								<option value="*">{t('All Repositories')}</option>
								{init.repos.map((r) => (
									<option value={r.root}>{r.name}</option>
								))}
							</select>
						)}
						{isHistory && (
							<span class="history-title" title={init.scope.path} data-overflow={-5}>
								<Icon name="history" /> {init.scope.title ?? init.scope.path}
							</span>
						)}
						<span class="search">
							<IconButton
								icon="search"
								className="search-history"
								title={t('Recent Searches')}
								onClick={(e) => {
									const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
									setSearchMenu({ x: r.left, y: r.bottom + 2 });
								}}
							/>
							<input
								type="search"
								placeholder={t('Text or hash')}
								value={text}
								onInput={(e) => setText((e.target as HTMLInputElement).value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter') {
										applyFilters({ text: (e.target as HTMLInputElement).value || undefined });
									} else if (e.key === 'ArrowDown' && e.altKey) {
										e.preventDefault();
										const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
										setSearchMenu({ x: r.left, y: r.bottom + 2 });
									}
								}}
							/>
							<IconButton icon="regex" title={t('Regex')} active={!!filters.regex} onClick={() => applyFilters({ regex: !filters.regex })} />
							<IconButton icon="case-sensitive" title={t('Match Case')} active={!!filters.matchCase} onClick={() => applyFilters({ matchCase: !filters.matchCase })} />
						</span>
						{(!init.scope.revisions || !isHistory) && (
							<FilterButton
								label={t('Branch')}
								icon="git-branch"
								compact={compact}
								value={branchLabel}
								onClick={async () => {
									const r = await call<string[] | undefined>('pickBranches', { current: filters.branches });
									if (r) {
										applyFilters({ branches: r.length ? r : undefined });
									}
								}}
								onClear={() => applyFilters({ branches: undefined })}
							/>
						)}
						<FilterButton
							label={t('User')}
							icon="person"
							compact={compact}
							value={filters.users?.length ? filters.users.join(', ') : undefined}
							onClick={async () => {
								const r = await call<string[] | undefined>('pickUsers', { current: filters.users, authors });
								if (r) {
									applyFilters({ users: r.length ? r : undefined });
								}
							}}
							onClear={() => applyFilters({ users: undefined })}
						/>
						<FilterButton
							label={t('Date')}
							icon="calendar"
							compact={compact}
							value={filters.dateLabel}
							onClick={async () => {
								const r = await call<{ since?: string; until?: string; label?: string } | undefined>('pickDate');
								if (r) {
									applyFilters({ since: r.since, until: r.until, dateLabel: r.label });
								}
							}}
							onClear={() => applyFilters({ since: undefined, until: undefined, dateLabel: undefined })}
						/>
						{!isHistory && allRepos && (
							<FilterButton
								label={t('Roots')}
								icon="repo"
								compact={compact}
								value={filters.roots?.length ? filters.roots.map((r) => init.repos.find((x) => x.root === r)?.name ?? r).join(', ') : undefined}
								onClick={async () => {
									const r = await call<string[] | undefined>('pickRoots', { current: filters.roots });
									if (r) {
										applyFilters({ roots: r.length ? r : undefined });
									}
								}}
								onClear={() => applyFilters({ roots: undefined })}
							/>
						)}
						{!isHistory && (
							<FilterButton
								label={t('Paths')}
								icon="folder"
								compact={compact}
								value={filters.paths?.length ? filters.paths.join(', ') : undefined}
								onClick={async () => {
									const r = await call<string[] | undefined>('pickPaths', { current: filters.paths });
									if (r) {
										applyFilters({ paths: r.length ? r : undefined });
									}
								}}
								onClear={() => applyFilters({ paths: undefined })}
							/>
						)}
						<span class="spacer" />
						{loading && <span class="codicon codicon-loading codicon-modifier-spin" title={t('Loading')} data-overflow={-6} />}
						<IconButton icon="refresh" title={t('Refresh (Ctrl+F5)')} onClick={() => void load(filters, false, [])} />
						{init.panel && <IconButton icon="add" title={t('Open Another Log Tab')} onClick={() => call('command', { command: 'changeline.showLogInNewTab', args: [{ logId: init.id }] })} />}
						<IconButton icon="go-to-search" title={t('Go to Hash/Branch/Tag (Ctrl+F)')} onClick={() => call('goTo')} />
						<IconButton
							icon="git-pull-request-go-to-changes"
							title="Cherry-Pick"
							disabled={!selected.length || selected.every((h) => inHead.has(h))}
							onClick={() => call('command', { command: 'changeline.log.cherryPick', args: [{ logId: init.id }] })}
						/>
						<IconButton
							icon="settings-gear"
							title={t('View Options')}
							overflow={2}
							onClick={(e) => {
								const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
								setMenu({ x: Math.max(0, r.right - 240), y: r.bottom + 2 });
							}}
						/>
						<IconButton icon="layout-sidebar-right" title={t('Show Details')} active={opts.showDetails} overflow={2} onClick={() => setOpt({ showDetails: !opts.showDetails })} />
					</Toolbar>
					{error && <div class="banner jg-error">{error}</div>}
					<div class="table-header" style={{ gridTemplateColumns: gridCols }}>
						{showRootCol && <div class="th">{t('Repository')}</div>}
						{rootStrip && <div class="th root-strip" />}
						<div class="th">{t('Subject')}</div>
						{showSigs && <div class="th" title={t('Signature')} />}
						{showChecks && <div class="th" title={t('CI status')} />}
						{showPathCol && <div class="th">{t('Path')}</div>}
						{showAuthor && (
							<div class="th">
								<span class="resizer" onMouseDown={colResize('colAuthor') as any} />
								{t('Author')}
							</div>
						)}
						{showDate && (
							<div class="th">
								<span class="resizer" onMouseDown={colResize('colDate') as any} />
								{t('Date')}
							</div>
						)}
						{showHashCol && (
							<div class="th">
								<span class="resizer" onMouseDown={colResize('colHash') as any} />
								{t('Hash')}
							</div>
						)}
					</div>
					<div ref={tableRef} class="table-body jg-focus-within" tabIndex={0} onScroll={onScroll} onKeyDown={onKeyDown as any}>
						{!loading && total === 0 && <div class="jg-empty">{Object.values(filters).some(Boolean) ? t('No commits matching filters') : t('No commits')}</div>}
						<div style={{ height: `${total * ROW_HEIGHT}px`, position: 'relative' }}>
							{visible.map((c, k) => {
								const i = first + k;
								const row = graph[i];
								const isSel = selectedSet.has(c.hash);
								const onCurrent = opts.highlightCurrent && refs.head !== undefined && inHead.has(c.hash);
								const mine = opts.highlightMine && !!me && c.author === me;
								const mergeDim = opts.highlightMerges && c.parents.length > 1;
								const picked = notPicked ? (notPicked.has(c.hash) ? ' not-picked' : ' picked') : '';
								const rowLabels = labels.get(c.hash);
								const ctx = JSON.stringify({
									webviewSection: 'commit',
									logId: init.id,
									hash: c.hash,
									isHead: c.hash === refs.head,
									inHead: inHead.has(c.hash),
									isMerge: c.parents.length > 1,
									isRoot: c.parents.length === 0,
									hasRefs: !!rowLabels?.some((l) => l.ref),
									multiple: selected.length > 1 && isSel,
									selectedCount: isSel ? selected.length : 1,
									isHistory,
									...(isHistory ? { path: c.path ?? init.scope.path, status: 'M' } : {}),
									preventDefaultContextMenuItems: true,
								});
								return (
									<div
										key={c.hash}
										class={`commit-row${isSel ? ' selected' : ''}${mergeDim ? ' dim' : ''}${onCurrent ? ' current-branch' : ''}${mine ? ' mine' : ''}${picked}`}
										style={{ top: `${i * ROW_HEIGHT}px`, gridTemplateColumns: gridCols }}
										data-vscode-context={ctx}
										onMouseDown={(e) => {
											if (e.button === 2 && !isSel) {
												anchor.current = c.hash;
												select([c.hash]);
											}
										}}
										onClick={(e) => rowClick(c, e as unknown as MouseEvent)}
										onDblClick={() => isHistory && call('openCommitDiffForPath', { hash: c.hash, path: c.path })}
										title={`${c.subject}\n${c.hash}\n${c.author} <${c.authorEmail}>\n${fullDate(c.authorDate)}`}
									>
										{showRootCol && <div class="td root">{rootName.get(c.root ?? '') ?? ''}</div>}
										{rootStrip && <div class="td root-strip" title={`${rootName.get(c.root ?? '') ?? ''}\n${c.root ?? ''}`} style={{ background: `var(--vscode-changeline-logRoot${((rootIndex.get(c.root ?? '') ?? 0) % 12) + 1}, ${graphColor((rootIndex.get(c.root ?? '') ?? 0) + 3)})` }} />}
										<div class="td subject">
											{row && <GraphCell row={row} isHead={c.hash === refs.head} onJump={(hash) => (select([hash]), scrollToHash(hash))} onNodeClick={isHistory ? undefined : () => toggleRun(c.hash)} />}
											{!row && <span class="no-graph-dot" />}
											{opts.refsLeft && labelsOf(rowLabels)}
											<span class="text">{init.issueRules?.length ? <IssueText text={c.subject} rules={init.issueRules} /> : c.subject}</span>
											{collapsed?.counts.has(c.hash) && (
												<button
													class="collapsed-marker"
													title={t('Expand the collapsed linear branch')}
													onClick={(e) => {
														e.stopPropagation();
														toggleRun(c.hash);
													}}
												>
													+{collapsed.counts.get(c.hash)}
												</button>
											)}
											{!opts.refsLeft && labelsOf(rowLabels)}
										</div>
										{showSigs && (
											<div class={`td sig sig-${signatures[c.hash]?.status ?? 'unknown'}`} title={signatures[c.hash] ? signatureTitle(signatures[c.hash]) : ''}>
												{signatures[c.hash] && signatures[c.hash].status !== 'N' && <Icon name={signatures[c.hash].status === 'G' ? 'verified-filled' : signatures[c.hash].status === 'U' ? 'verified' : 'unverified'} />}
											</div>
										)}
										{showChecks && (
											<div class={`td ci ci-${checks[c.hash]?.state ?? 'unknown'}`} title={checks[c.hash] ? checkTitle(checks[c.hash].state) : ''} onClick={(e) => (e.stopPropagation(), checks[c.hash]?.url && call('openUrl', { url: checks[c.hash].url }))}>
												{checks[c.hash] && checks[c.hash].state !== 'none' && <Icon name={checks[c.hash].state === 'success' ? 'pass-filled' : checks[c.hash].state === 'failure' ? 'error' : 'clock'} />}
											</div>
										)}
										{showPathCol && <div class="td path" title={c.path}>{c.path}</div>}
										{showAuthor && (
											<div class="td author" title={c.committer && (c.committer !== c.author || c.committerEmail !== c.authorEmail) ? t('Committed by {0} <{1}>', c.committer, c.committerEmail) : undefined}>
												{c.author}
												{c.committer && (c.committer !== c.author || c.committerEmail !== c.authorEmail) ? ' *' : ''}
											</div>
										)}
										{showDate && <div class="td date">{formatDate(opts.commitTimestamp ? c.commitDate : c.authorDate, opts.dateFormat, datePattern)}</div>}
										{showHashCol && <div class="td hash">{c.hash.slice(0, 8)}</div>}
									</div>
								);
							})}
						</div>
					</div>
					{previewBelow && (
						<>
							<div class="jg-splitter-h" onMouseDown={onPreviewHSplit as any} />
							<div class="preview-pane bottom" style={{ height: `${previewHeight}px` }}>
								<DiffPreview data={preview} loading={previewLoading} />
							</div>
						</>
					)}
				</div>
				{opts.showDetails && (
					<>
						<div class="jg-splitter-v" onMouseDown={onDetailsSplit as any} />
						<div class="right-pane" style={{ width: `${dw}px` }}>
							<DetailsPane
								details={details}
								loading={detailsLoading}
								logId={init.id}
								rootName={init.repoRoot === '*' && details?.root ? init.repos.find((r) => r.root === details.root)?.name : undefined}
								highlightPath={isHistory ? init.scope.path : undefined}
								affectedPaths={isHistory ? undefined : filters.paths}
								parentIndex={parentIndex}
								onParentChange={async (i) => {
									setParentIndex(i);
									setDetails(await call<Details>('details', { hashes: selected, parentIndex: i, root: details?.root }));
								}}
								onNavigate={(hash) => {
									const i = index.get(hash);
									if (i !== undefined) {
										anchor.current = hash;
										select([hash]);
										scrollTo(i);
									} else {
										pendingSelect.current = hash;
										void load(filters, true, allCommits);
									}
								}}
								onFileSelect={opts.showDiffPreview ? setPreviewFile : undefined}
								issueRules={init.issueRules}
								showMessage={opts.showCommitDetails}
								diffPreview={opts.showDiffPreview}
								onToggleDiffPreview={() => setOpt({ showDiffPreview: !opts.showDiffPreview })}
							/>
						</div>
						{previewRight && (
							<>
								<div class="jg-splitter-v" onMouseDown={onPreviewSplit as any} />
								<div class="preview-pane" style={{ width: `${pw}px` }}>
									<DiffPreview data={preview} loading={previewLoading} />
								</div>
							</>
						)}
					</>
				)}
			</div>
			{searchMenu && (
				<PopupMenu
					x={searchMenu.x}
					y={searchMenu.y}
					onClose={() => setSearchMenu(null)}
					items={
						recentSearches.length
							? [
									{ heading: t('Recent Searches') },
									...recentSearches.map((x) => ({
										label: x,
										onClick: () => {
											setText(x);
											applyFilters({ text: x });
										},
									})),
									'sep' as const,
									{ label: t('Clear Recent Searches'), onClick: () => void call<string[]>('clearSearches').then(setRecentSearches) },
								]
							: [{ heading: t('No Recent Searches') }]
					}
				/>
			)}
			{menu && (
				<PopupMenu
					x={menu.x}
					y={menu.y}
					onClose={() => setMenu(null)}
					items={[
						{ heading: t('Show') },
						{ label: check(opts.commitTimestamp, t('Commit Timestamp')), onClick: () => setOpt({ commitTimestamp: !opts.commitTimestamp }) },
						{ label: check(opts.tagNames, t('Tag Names')), onClick: () => setOpt({ tagNames: !opts.tagNames }) },
						{ label: check(opts.compactRefs, t('Compact References View')), onClick: () => setOpt({ compactRefs: !opts.compactRefs }) },
						{ label: check(opts.refsLeft, t('References on the Left')), onClick: () => setOpt({ refsLeft: !opts.refsLeft }) },
						{ label: check(opts.showAuthorCol, t('Author Column')), onClick: () => setOpt({ showAuthorCol: !opts.showAuthorCol }) },
						{ label: check(opts.showDateCol, t('Date Column')), onClick: () => setOpt({ showDateCol: !opts.showDateCol }) },
						{ label: check(opts.showHash, t('Hash Column')), onClick: () => setOpt({ showHash: !opts.showHash }) },
						...(allRepos ? [{ label: check(opts.rootNames, t('Root Names')), onClick: () => setOpt({ rootNames: !opts.rootNames }) }] : []),
						{ label: check(opts.dateFormat === 'relative', t('Relative Dates')), onClick: () => setOpt({ dateFormat: opts.dateFormat === 'relative' ? 'absolute' : 'relative' }) },
						{ label: check(opts.showCommitDetails, t('Commit Details')), onClick: () => setOpt({ showCommitDetails: !opts.showCommitDetails }) },
						{ label: check(opts.mergeSeparately, t('Changes to Each Merged Commit Separately')), onClick: () => setOpt({ mergeSeparately: !opts.mergeSeparately }) },
						{ heading: t('Diff Preview') },
						{ label: check(opts.showDiffPreview, t('Show Diff Preview')), onClick: () => setOpt({ showDiffPreview: !opts.showDiffPreview, showDetails: opts.showDetails || !opts.showDiffPreview }) },
						{ label: check(!opts.previewBottom, t('Right')), onClick: () => setOpt({ previewBottom: false }) },
						{ label: check(opts.previewBottom, t('Bottom')), onClick: () => setOpt({ previewBottom: true }) },
						{ heading: t('Highlight') },
						{ label: check(opts.highlightMine, t('My Commits')), onClick: () => setOpt({ highlightMine: !opts.highlightMine }) },
						{ label: check(opts.highlightMerges, t('Merge Commits')), onClick: () => setOpt({ highlightMerges: !opts.highlightMerges }) },
						{ label: check(opts.highlightCurrent, t('Current Branch')), onClick: () => setOpt({ highlightCurrent: !opts.highlightCurrent }) },
						{ label: check(opts.highlightNotPicked, t('Not Cherry-Picked Commits')), onClick: () => setOpt({ highlightNotPicked: !opts.highlightNotPicked }) },
						{ heading: t('Graph Options') },
						{ label: check(!topo, t('Sort by Commit Date')), onClick: () => {
							orderRef.current = { ...orderRef.current, order: 'date' };
							setOpt({ topo: false });
							void load(filters, false, []);
						} },
						{ label: check(topo, t('Sort Topologically')), onClick: () => {
							orderRef.current = { ...orderRef.current, order: 'topo' };
							setOpt({ topo: true });
							void load(filters, false, []);
						} },
						{ label: check(opts.longEdges, t('Long Edges')), onClick: () => setOpt({ longEdges: !opts.longEdges }) },
						{ label: check(opts.firstParent, t('Show First Parent')), onClick: () => {
							orderRef.current = { ...orderRef.current, firstParent: !opts.firstParent };
							setOpt({ firstParent: !opts.firstParent });
							void load(filters, false, []);
						} },
						{ label: check(opts.noMerges, t('No Merges')), onClick: () => {
							orderRef.current = { ...orderRef.current, noMerges: !opts.noMerges };
							setOpt({ noMerges: !opts.noMerges });
							void load(filters, false, []);
						} },
						{ label: `   ${t('Collapse Linear Branches')}`, onClick: () => {
							setExpandedRuns(new Set());
							setCollapsedRuns(new Set());
							setOpt({ collapseLinear: true });
						} },
						{ label: `   ${t('Expand Linear Branches')}`, onClick: () => {
							setExpandedRuns(new Set());
							setCollapsedRuns(new Set());
							setOpt({ collapseLinear: false });
						} },
						'sep',
						{ label: t('Go to Hash/Branch/Tag...'), onClick: () => call('goTo') },
					]}
				/>
			)}
			<div class="status-line jg-muted">
				{plural(total, '{0} commit', '{0} commits')}
				{hasMore ? '+' : ''}
				{selected.length > 1 ? ' · ' + t('{0} selected', selected.length) : ''}
				{!graphEnabled && ' · ' + t('graph hidden while filtering by text, user or date')}
			</div>
		</div>
	);
}

render(<App />, document.getElementById('app')!);
setDialogPreviewRenderer((props) => <DiffPreview {...props} />);
mountDialogLayer();

/** Tooltip of the signature column, from git's %G? status. */
function signatureTitle(sig: { status: string; signer: string }): string {
	const by = sig.signer ? ` · ${sig.signer}` : '';
	switch (sig.status) {
		case 'G':
			return t('Verified signature') + by;
		case 'U':
			return t('Good signature with unknown validity') + by;
		case 'X':
		case 'Y':
			return t('Good signature, but the key or signature has expired') + by;
		case 'R':
			return t('Good signature made by a revoked key') + by;
		case 'E':
			return t('The signature cannot be checked (missing key)') + by;
		case 'B':
			return t('Bad signature') + by;
		default:
			return t('Not signed');
	}
}

function checkTitle(state: string): string {
	return state === 'success' ? t('Checks passed') : state === 'failure' ? t('Checks failed') : state === 'pending' ? t('Checks pending') : t('No checks');
}
