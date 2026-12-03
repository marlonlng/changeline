import '../common/base.css';
import './style.css';
import MarkdownIt from 'markdown-it';
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Checkbox, FileTree, Icon, IconButton, PopupMenu, useKeys, useSplitter } from '../common/components';
import { formatDate } from '../common/format';
import { linkMentions } from '../common/diffRender';
import { call, on } from '../common/rpc';
import { plural, t, tx } from '../common/l10n';
import { filterMentions, mergeMentions, MentionUser } from '../../src/shared/mentions';

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

type PrState = 'open' | 'closed' | 'merged';

interface PrUser {
	login: string;
}

interface PullRequest {
	number: number;
	title: string;
	state: PrState;
	draft: boolean;
	author: PrUser;
	createdAt: string;
	updatedAt: string;
	url: string;
	headRef: string;
	baseRef: string;
	labels: string[];
	commentsCount?: number;
	assigneeLogins?: string[];
	requestedReviewers?: string[];
	reviewDecision?: 'approved' | 'changes_requested' | 'review_required';
	unseen?: boolean;
}

interface ListFilter {
	author?: string;
	label?: string;
	assignee?: string;
	reviewer?: string;
	review?: 'approved' | 'changes_requested' | 'review_required';
}

type SortOrder = 'updated' | 'newest' | 'oldest' | 'comments' | 'leastComments' | 'leastUpdated';

interface TimelineItem {
	id: string;
	kind: 'comment' | 'review' | 'reviewComment' | 'commit' | 'event';
	author?: PrUser;
	createdAt: string;
	body?: string;
	state?: string;
	path?: string;
	line?: number;
	diffHunk?: string;
	sha?: string;
	resolved?: boolean;
	reactions?: Record<string, number>;
}

const EMOJI: Record<string, string> = { '+1': '👍', '-1': '👎', laugh: '😄', hooray: '🎉', confused: '😕', heart: '❤️', rocket: '🚀', eyes: '👀' };

interface Details extends PullRequest {
	body: string;
	headRepoUrl?: string;
	mergeable?: boolean;
	reviewers: { user: PrUser; state: string }[];
	assignees: PrUser[];
	timeline: TimelineItem[];
	commits: { sha: string; message: string; author: string; date: string }[];
	files: { path: string; origPath?: string; status: string; additions: number; deletions: number; viewed?: boolean }[];
	pending: number;
	checks?: { state: string; total?: number; pipeline?: string };
	commentsHidden?: boolean;
	canMerge?: boolean;
	canUpdate?: boolean;
	headBranchExists?: boolean;
}

interface Init {
	repos: { root: string; name: string }[];
	repoRoot?: string;
	hosting?: { name: string; webUrl: string; kind: string };
	error?: string;
	branch?: string;
}

const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

function emptyListText(kind: string, state: PrState | 'all'): string {
	const gitlab = kind === 'gitlab';
	switch (state) {
		case 'open':
			return gitlab ? t('No open merge requests') : t('No open pull requests');
		case 'merged':
			return gitlab ? t('No merged merge requests') : t('No merged pull requests');
		case 'closed':
			return gitlab ? t('No closed merge requests') : t('No closed pull requests');
		default:
			return gitlab ? t('No merge requests') : t('No pull requests');
	}
}

function checksLabel(checks: { state: string; total?: number; pipeline?: string }): string {
	if (checks.pipeline) {
		return t('Pipeline {0}', checks.pipeline);
	}
	if (checks.total) {
		return plural(checks.total, '{0} status check', '{0} status checks');
	}
	return checks.state === 'success' ? t('Checks passed') : checks.state === 'failure' ? t('Checks failed') : t('Checks pending');
}

function stateIcon(p: PullRequest): { icon: string; cls: string; label: string } {
	if (p.state === 'merged') {
		return { icon: 'git-merge', cls: 'merged', label: t('Merged') };
	}
	if (p.state === 'closed') {
		return { icon: 'git-pull-request-closed', cls: 'closed', label: t('Closed') };
	}
	if (p.draft) {
		return { icon: 'git-pull-request-draft', cls: 'draft', label: t('Draft') };
	}
	return { icon: 'git-pull-request', cls: 'open', label: t('Opened') };
}

function Markdown({ text, profileBase }: { text: string; profileBase?: string }) {
	const html = useMemo(() => linkMentions(md.render(text || '')), [text]);
	return (
		<div
			class="markdown"
			dangerouslySetInnerHTML={{ __html: html }}
			onClick={(e) => {
				const login = (e.target as HTMLElement).closest<HTMLElement>('[data-mention]')?.dataset.mention;
				if (login && profileBase) {
					void call('open', { url: `${profileBase}/${login}` });
				}
			}}
		/>
	);
}

function App() {
	const [init, setInit] = useState<Init | null>(null);
	const [state, setState] = useState<PrState | 'all'>('open');
	const [query, setQuery] = useState('');
	const [mineOnly, setMineOnly] = useState(false);
	const [listFilter, setListFilter] = useState<ListFilter>({});
	const [sort, setSort] = useState<SortOrder>('updated');
	const [page, setPage] = useState(1);
	const [hasMore, setHasMore] = useState(false);
	const [branchMenu, setBranchMenu] = useState<{ x: number; y: number } | null>(null);
	const [reviewWorktree, setReviewWorktree] = useState<string | undefined>(undefined);
	const [deleteWorktree, setDeleteWorktree] = useState(false);
	const [listMenu, setListMenu] = useState<{ x: number; y: number; kind: 'filter' | 'sort' | 'item'; pr?: PullRequest } | null>(null);
	const [reactMenu, setReactMenu] = useState<{ x: number; y: number; id: string } | null>(null);
	const [users, setUsers] = useState<MentionUser[] | undefined>(undefined);
	const searchedMentions = useRef(new Set<string>());
	const [mention, setMention] = useState<{ start: number; word: string } | null>(null);
	const onComposerInput = (e: Event) => {
		const ta = e.target as HTMLTextAreaElement;
		setComment(ta.value);
		const before = ta.value.slice(0, ta.selectionStart);
		const m = /(^|\s)@([\w./-]*)$/.exec(before);
		if (m) {
			const word = m[2].toLowerCase();
			setMention({ start: before.length - m[2].length, word });
			if (!users) {
				call<MentionUser[]>('mentionCandidates', { number: selectedRef.current }).then((list) => setUsers((prev) => mergeMentions(prev ?? [], list)), () => setUsers((prev) => prev ?? []));
			}
			const key = `${selectedRef.current}:${word}`;
			if (word.length >= 3 && !searchedMentions.current.has(key)) {
				searchedMentions.current.add(key);
				void call<MentionUser[]>('mentionCandidates', { number: selectedRef.current, term: word }).then((list) => setUsers((prev) => mergeMentions(prev ?? [], list)), () => undefined);
			}
		} else {
			setMention(null);
		}
	};
	const insertMention = (login: string) => {
		if (mention) {
			setComment(`${comment.slice(0, mention.start)}${login} ${comment.slice(mention.start + mention.word.length)}`);
			setMention(null);
		}
	};
	const [me, setMe] = useState<string | undefined>();
	const [editingComment, setEditingComment] = useState<{ id: string; text: string } | null>(null);
	const [fileMenu, setFileMenu] = useState<{ x: number; y: number; paths: string[] } | null>(null);
	const [list, setList] = useState<PullRequest[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | undefined>();
	const [selected, setSelected] = useState<number | undefined>();
	const [details, setDetails] = useState<Details | undefined>();
	const profileBase = init?.hosting?.webUrl.replace(/^(https?:\/\/[^/]+).*$/, '$1');
	const [tab, setTab] = useState<'overview' | 'commits' | 'files'>('overview');
	const [comment, setComment] = useState('');
	const [busy, setBusy] = useState(false);
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const [selFiles, setSelFiles] = useState<string[]>([]);
	const [filesCommit, setFilesCommit] = useState<string | undefined>(undefined);
	const [commitFiles, setCommitFiles] = useState<{ path: string; origPath?: string; status: string }[] | undefined>(undefined);
	const [editing, setEditing] = useState<{ field: 'title' | 'body'; value: string } | null>(null);
	const [listWidth, onSplit] = useSplitter('prs', 380, { min: 240, max: 800 });

	const stateRef = useRef(state);
	stateRef.current = state;
	const listFilterRef = useRef(listFilter);
	listFilterRef.current = listFilter;
	const sortRef = useRef(sort);
	sortRef.current = sort;
	const queryRef = useRef(query);
	queryRef.current = query;
	const [filterValues, setFilterValues] = useState<{ users: string[]; labels: string[] }>({ users: [], labels: [] });
	const firstQuery = useRef(true);
	useEffect(() => {
		if (firstQuery.current) {
			firstQuery.current = false;
			return;
		}
		const timer = window.setTimeout(() => void load(), 400);
		return () => window.clearTimeout(timer);
	}, [listFilter.author, listFilter.label, listFilter.assignee, listFilter.reviewer, sort, query]);
	const selectedRef = useRef(selected);
	selectedRef.current = selected;

	const load = async (st = stateRef.current, more = false) => {
		setLoading(true);
		setError(undefined);
		try {
			const next = more ? page + 1 : 1;
			const lf = listFilterRef.current;
			const text = queryRef.current.trim();
			const serverQuery = { text: text && !/^#?\d+$/.test(text) ? text : undefined, author: lf.author, label: lf.label, assignee: lf.assignee, reviewer: lf.reviewer, sort: sortRef.current };
			const items = await call<PullRequest[]>('list', { state: st, page: next, query: serverQuery });
			setList((prev) => (more ? [...prev, ...items.filter((i) => !prev.some((p) => p.number === i.number))] : items));
			setPage(next);
			setHasMore(items.length >= 100);
		} catch (e) {
			setError(String((e as Error).message));
		} finally {
			setLoading(false);
		}
	};

	const loadDetails = async (n: number) => {
		setSelected(n);
		void call<string | undefined>('reviewWorktree', { number: n }).then(setReviewWorktree, () => setReviewWorktree(undefined));
		try {
			setDetails(await call<Details>('details', { number: n }));
		} catch (e) {
			setError(String((e as Error).message));
		}
	};

	const start = () =>
		call<Init>('init').then((d) => {
			setInit(d);
			if (d.hosting) {
				void load();
				call<string | undefined>('user').then(setMe);
			}
		});

	useEffect(() => {
		void start();
		const offs = [
			on('refresh', () => void start()),
			on<{ number: number; composer: boolean }>('review', (p) => {
				void loadDetails(p.number).then(() => p.composer && setTimeout(() => document.querySelector<HTMLTextAreaElement>('.composer > textarea')?.focus(), 50));
			}),
			on<number>('updated', (n) => {
				if (n === selectedRef.current) {
					void loadDetails(n);
				}
			}),
		];
		return () => offs.forEach((o) => o());
	}, []);

	useKeys((e) => {
		if ((e.key === 'F5' && e.ctrlKey) || (e.key.toLowerCase() === 'r' && e.metaKey && !e.shiftKey)) {
			e.preventDefault();
			void load();
			if (selectedRef.current) {
				void loadDetails(selectedRef.current);
			}
		}
	});

	/** GitLab attachments: files dropped or pasted into the comment are uploaded and linked as Markdown. */
	const uploadFiles = async (files: File[]) => {
		for (const file of files) {
			const bytes = new Uint8Array(await file.arrayBuffer());
			let binary = '';
			for (let i = 0; i < bytes.length; i += 0x8000) {
				binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			}
			const md = await call<string | undefined>('upload', { number: selected, name: file.name, data: btoa(binary) }).catch((e) => (setError(String((e as Error).message)), undefined));
			if (md) {
				setComment((c) => `${c}${c && !c.endsWith('\n') ? '\n' : ''}${md}`);
			}
		}
	};

	const act = async (method: string, params: unknown, reload = true) => {
		setBusy(true);
		try {
			await call(method, params);
			if (reload && selected) {
				await loadDetails(selected);
				await load();
			}
		} catch (e) {
			setError(String((e as Error).message));
		} finally {
			setBusy(false);
		}
	};

	if (!init) {
		return <div class="jg-empty">{t('Loading…')}</div>;
	}
	if (!init.repoRoot) {
		return <div class="jg-empty">{t('No Git repository.')}</div>;
	}
	if (!init.hosting) {
		return (
			<div class="jg-empty">
				<p>{init.error ?? t('This repository is not hosted on GitHub or GitLab.')}</p>
			</div>
		);
	}

	const q = query.trim().toLowerCase();
	const f = listFilter;
	const shown = list
		.filter(
			(p) =>
				(!mineOnly || p.author.login === me) &&
				(!q || p.title.toLowerCase().includes(q) || `#${p.number}`.includes(q) || p.author.login.toLowerCase().includes(q) || p.headRef.toLowerCase().includes(q)) &&
				(!f.author || p.author.login === f.author) &&
				(!f.label || p.labels.includes(f.label)) &&
				(!f.assignee || (p.assigneeLogins ?? []).includes(f.assignee)) &&
				(!f.reviewer || (p.requestedReviewers ?? []).includes(f.reviewer)) &&
				(!f.review || p.reviewDecision === f.review),
		)
		.sort((a, b) =>
			sort === 'newest'
				? b.createdAt.localeCompare(a.createdAt)
				: sort === 'oldest'
					? a.createdAt.localeCompare(b.createdAt)
					: sort === 'comments'
						? (b.commentsCount ?? 0) - (a.commentsCount ?? 0)
						: sort === 'leastComments'
							? (a.commentsCount ?? 0) - (b.commentsCount ?? 0)
							: sort === 'leastUpdated'
								? a.updatedAt.localeCompare(b.updatedAt)
								: b.updatedAt.localeCompare(a.updatedAt),
		);
	const uniq = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b));
	const filterCount = Object.values(f).filter(Boolean).length;
	const pick = (key: keyof ListFilter, values: string[], title: string) =>
		values.length ? [{ heading: title }, ...values.map((v) => ({ label: `${f[key] === v ? '✓ ' : '   '}${v}`, onClick: () => setListFilter({ ...f, [key]: f[key] === v ? undefined : v }) }))] : [];
	const filterItems = () => [
		...(me
			? [
					{ heading: t('Quick filters') },
					{ label: `${f.assignee === me ? '✓ ' : '   '}${t('Assigned to me')}`, onClick: () => setListFilter({ ...f, assignee: f.assignee === me ? undefined : me }) },
					{ label: `${f.reviewer === me ? '✓ ' : '   '}${t('Review requested from me')}`, onClick: () => setListFilter({ ...f, reviewer: f.reviewer === me ? undefined : me }) },
				]
			: []),
		...pick('author', uniq([...list.map((p) => p.author.login), ...filterValues.users]), t('Author')),
		...pick('label', uniq([...list.flatMap((p) => p.labels), ...filterValues.labels]), t('Label')),
		...pick('assignee', uniq([...list.flatMap((p) => p.assigneeLogins ?? []), ...filterValues.users]), t('Assignee')),
		...pick('reviewer', uniq([...list.flatMap((p) => p.requestedReviewers ?? []), ...filterValues.users]), t('Reviewer')),
		...(list.some((p) => p.reviewDecision)
			? [
					{ heading: t('Review state') },
					...(['review_required', 'approved', 'changes_requested'] as const).map((r) => ({
						label: `${f.review === r ? '✓ ' : '   '}${r === 'approved' ? t('Approved') : r === 'changes_requested' ? t('Changes requested') : t('Review required')}`,
						onClick: () => setListFilter({ ...f, review: f.review === r ? undefined : r }),
					})),
				]
			: []),
		'sep' as const,
		{ label: t('Clear Filters'), icon: 'clear-all', onClick: () => setListFilter({}) },
	];
	const prefix = init.hosting.kind === 'gitlab' ? '!' : '#';
	const reviewing = !!details && !!me && details.author.login !== me && (details.pending > 0 || details.reviewers.some((r) => r.user.login === me && r.state === 'pending'));
	const reviewComments = (path: string) => (details?.timeline ?? []).filter((entry) => entry.kind === 'reviewComment' && entry.path === path).length;

	return (
		<div class="pr-view">
			<div class="jg-toolbar">
				{init.repos.length > 1 && (
					<select
						value={init.repoRoot}
						onChange={async (e) => {
							const root = (e.target as HTMLSelectElement).value;
							await call('setRepo', { root });
							setDetails(undefined);
							setSelected(undefined);
							setInit(await call<Init>('init'));
							void load();
						}}
					>
						{init.repos.map((r) => (
							<option value={r.root}>{r.name}</option>
						))}
					</select>
				)}
				<select value={state} onChange={(e) => {
					const v = (e.target as HTMLSelectElement).value as PrState | 'all';
					setState(v);
					void load(v);
				}}>
					<option value="open">{t('Opened')}</option>
					<option value="merged">{t('Merged')}</option>
					<option value="closed">{t('Closed')}</option>
					<option value="all">{t('All')}</option>
				</select>
				<span class="search">
					<Icon name="search" />
					<input type="search" placeholder={t('Search title, number, author, branch')} value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
				</span>
				<IconButton icon="person" title={t('Only my pull requests')} active={mineOnly} onClick={() => setMineOnly(!mineOnly)} />
				<IconButton
					icon="filter"
					title={filterCount ? t('Filter ({0} active)', filterCount) : t('Filter')}
					active={filterCount > 0}
					onClick={(e) => {
						const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
						setListMenu({ x: r.left, y: r.bottom + 2, kind: 'filter' });
						if (!filterValues.users.length && !filterValues.labels.length) {
							void call<{ users: string[]; labels: string[] }>('filterValues').then(setFilterValues, () => undefined);
						}
					}}
				/>
				<IconButton
					icon="list-ordered"
					title={t('Sort')}
					onClick={(e) => {
						const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
						setListMenu({ x: r.left, y: r.bottom + 2, kind: 'sort' });
					}}
				/>
				<span class="spacer" />
				{loading && <span class="codicon codicon-loading codicon-modifier-spin" />}
				<IconButton icon="refresh" title={t('Refresh')} onClick={() => void load()} />
				<IconButton icon="add" title={t('Create {0} Request...', init.hosting.kind === 'gitlab' ? 'Merge' : 'Pull')} onClick={() => call('create')} />
				<IconButton icon="link-external" title={t('Open {0}', init.hosting.name)} onClick={() => call('open', { url: init.hosting!.webUrl })} />
			</div>
			{error && (
				<div class="banner jg-error">
					{error}{' '}
					{/401|403|token|sign/i.test(error) && (
						<button class="jg-link" onClick={() => act('setToken', {}, false).then(() => load())}>
							{t('Sign in again')}
						</button>
					)}
				</div>
			)}
			<div class="jg-split-h">
				<div class="pr-list jg-focus-within" tabIndex={0} style={{ width: `${listWidth}px` }}>
					{!loading && !shown.length && <div class="jg-empty">{emptyListText(init.hosting.kind, state)}</div>}
					{shown.map((p) => {
						const s = stateIcon(p);
						return (
							<div
								class={`pr-item${selected === p.number ? ' selected' : ''}${p.unseen ? ' unseen' : ''}`}
								onClick={() => {
									setList((prev) => prev.map((x) => (x.number === p.number ? { ...x, unseen: false } : x)));
									void loadDetails(p.number);
								}}
								onContextMenu={(e) => {
									e.preventDefault();
									setListMenu({ x: e.clientX, y: e.clientY, kind: 'item', pr: p });
								}}
							>
								<Icon name={s.icon} className={`state-icon ${s.cls}`} title={s.label} />
								<div class="pr-main">
									<div class="pr-title">
										{p.unseen && <span class="unseen-dot" title={t('Updated since you last looked at it')} />}
										<span class="num">{prefix}{p.number}</span> {p.title}
									</div>
									<div class="pr-meta jg-muted">
										{p.author.login} · {formatDate(unix(p.updatedAt), 'relative')} · {p.headRef} → {p.baseRef}
										{p.commentsCount ? (
											<span>
												{' '}
												· <Icon name="comment" /> {p.commentsCount}
											</span>
										) : null}
									</div>
									{p.labels.length > 0 && (
										<div class="labels">
											{p.labels.map((l) => (
												<span class="label">{l}</span>
											))}
										</div>
									)}
								</div>
							</div>
						);
					})}
					{hasMore && (
						<button class="jg-btn load-more" disabled={loading} onClick={() => void load(state, true)}>
							{t('Load More')}
						</button>
					)}
				</div>
				<div class="jg-splitter-v" onMouseDown={onSplit as any} />
				<div class="pr-details">
					{!details ? (
						<div class="jg-empty">{init.hosting.kind === 'gitlab' ? t('Select a merge request') : t('Select a pull request')}</div>
					) : (
						<>
							<div class="pr-header">
								<div class="pr-heading">
									<span class={`state-badge ${stateIcon(details).cls}`}>
										<Icon name={stateIcon(details).icon} /> {stateIcon(details).label}
									</span>
									{editing?.field === 'title' ? (
										<input
											class="title-input"
											value={editing.value}
											ref={(el) => {
												if (el) {
													setTimeout(() => el.focus(), 0);
												}
											}}
											onInput={(e) => setEditing({ field: 'title', value: (e.target as HTMLInputElement).value })}
											onKeyDown={(e) => {
												if (e.key === 'Enter' && editing.value.trim()) {
													void act('edit', { number: details.number, title: editing.value.trim() }).then(() => setEditing(null));
												} else if (e.key === 'Escape') {
													setEditing(null);
												}
											}}
										/>
									) : (
										<span class="title">{details.title}</span>
									)}
									<a class="jg-link pr-number" title={t('Open in Browser')} onClick={() => void call('open', { url: details.url })}>
										{prefix}
										{details.number}
									</a>
									{details.state === 'open' && !editing && <IconButton icon="edit" title={t('Edit Title')} onClick={() => setEditing({ field: 'title', value: details.title })} />}
								</div>
								<div class="jg-muted sub">
									{tx('{0} wants to merge {1} into {2} · opened {3}', <b>{details.author.login}</b>, <a class="jg-link head-ref" title={t('Branch Actions')} onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setBranchMenu({ x: r.left, y: r.bottom + 2 }); }}><code>{details.headRef}</code></a>, <code>{details.baseRef}</code>, formatDate(unix(details.createdAt), 'relative'))}
									{details.checks && details.checks.state !== 'none' && (
										<span class={`checks ${details.checks.state}`}>
											{' '}
											· <Icon name={details.checks.state === 'success' ? 'pass-filled' : details.checks.state === 'failure' ? 'error' : 'clock'} /> {checksLabel(details.checks)}
										</span>
									)}
								</div>
								<div class="actions">
									<button class="jg-btn" disabled={busy} onClick={() => act('checkout', { number: details.number }, false)}>
										<Icon name="git-branch" /> {t('Checkout')}
									</button>
									<button class="jg-btn" onClick={() => call('open', { url: details.url })}>
										<Icon name="link-external" /> {t('Open in Browser')}
									</button>
									{details.state === 'open' && reviewing && (
										<>
											<button class="jg-btn primary review-approve" disabled={busy} onClick={() => act(details.pending > 0 ? 'submitReview' : 'review', { number: details.number, verdict: 'approve', body: '', deleteWorktree })}>
												<Icon name="pass" /> {t('Approve')}
											</button>
											<button class="jg-btn review-request-changes" disabled={busy} onClick={() => { setTab('overview'); setTimeout(() => document.querySelector<HTMLTextAreaElement>('.composer > textarea')?.focus(), 50); }}>
												<Icon name="error" /> {t('Request Changes...')}
											</button>
											{details.canMerge !== false && (
												<button
													class="jg-btn review-more"
													disabled={busy}
													onClick={(e) => {
														const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
														setMenu({ x: r.left, y: r.bottom + 2 });
													}}
												>
													{t('More')} <Icon name="chevron-down" />
												</button>
											)}
										</>
									)}
									{details.state === 'open' && !reviewing && details.canMerge !== false && (
										<span class="jg-split-btn">
											<button class="jg-btn primary" disabled={busy || details.draft} title={details.mergeable === false ? t('Not mergeable (conflicts?)') : undefined} onClick={() => act('merge', { number: details.number, method: 'merge' })}>
												<Icon name="git-merge" /> {t('Merge')}
											</button>
											<button
												class="jg-btn primary"
												disabled={busy || details.draft}
												onClick={(e) => {
													const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
													setMenu({ x: r.left - 120, y: r.bottom + 2 });
												}}
											>
												<Icon name="chevron-down" />
											</button>
										</span>
									)}
									{details.state === 'open' && details.draft && (
										<button class="jg-btn" disabled={busy} onClick={() => act('markReady', { number: details.number })}>
											<Icon name="eye" /> {t('Ready for Review')}
										</button>
									)}
									{details.state === 'open' && !details.draft && me === details.author.login && details.reviewers.length === 0 && (
										<button class="jg-btn" disabled={busy} onClick={() => act('editList', { number: details.number, kind: 'reviewers' })}>
											<Icon name="person-add" /> {t('Request Review')}
										</button>
									)}
									{details.state === 'open' && !details.draft && me === details.author.login && details.reviewers.some((r) => r.state !== 'pending') && (
										<button class="jg-btn" disabled={busy} onClick={() => act('rerequestReview', { number: details.number })}>
											<Icon name="refresh" /> {t('Re-request Review')}
										</button>
									)}
									{details.canUpdate === false && me !== details.author.login ? null : details.state === 'open' ? (
										<button class="jg-btn" disabled={busy} onClick={() => act('setState', { number: details.number, state: 'closed' })}>
											{t('Close')}
										</button>
									) : details.state === 'closed' ? (
										<button class="jg-btn" disabled={busy} onClick={() => act('setState', { number: details.number, state: 'open' })}>
											{t('Reopen')}
										</button>
									) : null}
									{details.state === 'merged' && !details.headRepoUrl && details.headBranchExists !== false && (
										<button class="jg-btn" disabled={busy} title={t('Delete the source branch {0} on the remote and locally', details.headRef)} onClick={() => act('deleteBranch', { number: details.number })}>
											<Icon name="trash" /> {t('Delete Branch')}
										</button>
									)}
									{details.state !== 'open' && !details.headRepoUrl && details.headBranchExists === false && (
										<button class="jg-btn restore-branch" disabled={busy} title={t('Push the head commit of the request back to the deleted branch {0}', details.headRef)} onClick={() => act('restoreBranch', { number: details.number })}>
											<Icon name="history" /> {t('Restore Branch')}
										</button>
									)}
									<IconButton icon="refresh" title={t('Refresh')} onClick={() => loadDetails(details.number)} />
								</div>
								<div class="tabs">
									<button class={`tab${tab === 'overview' ? ' active' : ''}`} onClick={() => setTab('overview')}>
										{t('Overview')}
									</button>
									<button class={`tab${tab === 'commits' ? ' active' : ''}`} onClick={() => setTab('commits')}>
										{t('Commits ({0})', details.commits.length)}
									</button>
									<button class={`tab${tab === 'files' ? ' active' : ''}`} onClick={() => setTab('files')}>
										{t('Files ({0})', details.files.length)}
									</button>
								</div>
							</div>
							<div class="pr-body jg-scroll">
								{tab === 'overview' && (
									<div class="overview">
										{editing?.field === 'body' ? (
											<div class="composer">
												<textarea rows={8} value={editing.value} onInput={(e) => setEditing({ field: 'body', value: (e.target as HTMLTextAreaElement).value })} />
												<div class="composer-buttons">
													<span class="spacer" />
													<button class="jg-btn" onClick={() => setEditing(null)}>
														{t('Cancel')}
													</button>
													<button class="jg-btn primary" disabled={busy} onClick={() => act('edit', { number: details.number, body: editing.value }).then(() => setEditing(null))}>
														{t('Save')}
													</button>
												</div>
											</div>
										) : (
											<div class="description">
												{details.body.trim() ? <Markdown text={details.body} profileBase={profileBase} /> : <p class="jg-muted">{t('No description provided.')}</p>}
												{details.state === 'open' && (
													<button class="jg-link" onClick={() => setEditing({ field: 'body', value: details.body })}>
														{t('Edit Description')}
													</button>
												)}
											</div>
										)}
										<div class="reviewers">
											<div class="section-title">
												{t('Reviewers')}
												{details.state === 'open' && <IconButton icon="edit" title={t('Edit Reviewers')} onClick={() => act('editList', { number: details.number, kind: 'reviewers' })} />}
											</div>
											{details.reviewers.length === 0 && <div class="jg-muted">{t('No reviewers')}</div>}
											{details.reviewers.map((r) => (
												<div class={`reviewer ${r.state}`}>
													<Icon name={r.state === 'approved' ? 'pass-filled' : r.state === 'changes_requested' ? 'error' : r.state === 'pending' ? 'clock' : 'comment'} /> {r.user.login}{' '}
													<span class="jg-muted">{r.state.replace('_', ' ')}</span>
												</div>
											))}
											<div class="section-title">
												{t('Assignees')}
												{details.state === 'open' && <IconButton icon="edit" title={t('Edit Assignees')} onClick={() => act('editList', { number: details.number, kind: 'assignees' })} />}
											</div>
											<div class={details.assignees.length ? '' : 'jg-muted'}>{details.assignees.length ? details.assignees.map((u) => u.login).join(', ') : t('No assignees')}</div>
											<div class="section-title">
												{t('Labels')}
												{details.state === 'open' && <IconButton icon="edit" title={t('Edit Labels')} onClick={() => act('editList', { number: details.number, kind: 'labels' })} />}
											</div>
											<div class="labels">{details.labels.length ? details.labels.map((l) => <span class="label">{l}</span>) : <span class="jg-muted">{t('No labels')}</span>}</div>
										</div>
										<div class="section-title">{t('Timeline')}</div>
										{details.commentsHidden && (
											<p class="notice">
												<Icon name="info" /> {t('Comments are only visible to signed-in users. Sign in to GitLab to see and add them.')}
											</p>
										)}
										<div class="timeline">
											{details.timeline.map((timelineItem) => (
												<div class={`tl-item ${timelineItem.kind}`}>
													<div class="tl-head">
														<Icon name={timelineItem.kind === 'commit' ? 'git-commit' : timelineItem.kind === 'review' ? (timelineItem.state === 'APPROVED' ? 'pass-filled' : timelineItem.state === 'CHANGES_REQUESTED' ? 'error' : 'eye') : timelineItem.kind === 'reviewComment' ? 'comment-discussion' : timelineItem.kind === 'event' ? 'info' : 'comment'} />
														<b>{timelineItem.author?.login}</b>
														<span class="jg-muted">
															{timelineItem.kind === 'commit'
																? t('added a commit')
																: timelineItem.kind === 'review'
																	? timelineItem.state === 'APPROVED'
																		? t('approved these changes')
																		: timelineItem.state === 'CHANGES_REQUESTED'
																			? t('requested changes')
																			: t('reviewed')
																	: timelineItem.kind === 'reviewComment'
																		? t('commented on {0}', `${timelineItem.path}${timelineItem.line ? `:${timelineItem.line}` : ''}`)
																		: t('commented')}{' '}
															· {formatDate(unix(timelineItem.createdAt), 'relative')}
														</span>
														{timelineItem.resolved && <span class="badge">{t('Resolved')}</span>}
														{timelineItem.kind === 'commit' && timelineItem.sha && (
															<a class="jg-link mono" onClick={() => call('openCommit', { number: details.number, sha: timelineItem.sha })}>
																{timelineItem.sha.slice(0, 8)}
															</a>
														)}
														{timelineItem.kind === 'reviewComment' && timelineItem.path && (
															<a class="jg-link" onClick={() => call('openFile', { number: details.number, path: timelineItem.path })}>
																{t('Show in diff')}
															</a>
														)}
														{me && timelineItem.author?.login === me && (timelineItem.kind === 'comment' || timelineItem.kind === 'reviewComment' || (timelineItem.kind === 'review' && !!timelineItem.body)) && editingComment?.id !== timelineItem.id && (
															<span class="own-actions">
																<button class="jg-link" title={t('Edit Comment')} onClick={() => setEditingComment({ id: timelineItem.id, text: timelineItem.body ?? '' })}>
																	<Icon name="edit" />
																</button>
																{timelineItem.kind !== 'review' && (
																	<button class="jg-link" title={t('Delete Comment')} onClick={() => act('deleteComment', { number: details.number, id: timelineItem.id })}>
																		<Icon name="trash" />
																	</button>
																)}
															</span>
														)}
													</div>
													{editingComment?.id === timelineItem.id ? (
														<div class="comment-editor">
															<textarea
																rows={4}
																value={editingComment.text}
																onInput={(e) => setEditingComment({ id: timelineItem.id, text: (e.target as HTMLTextAreaElement).value })}
																onKeyDown={(e) => {
																	if (e.key === 'Escape') {
																		setEditingComment(null);
																	} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && editingComment.text.trim()) {
																		e.preventDefault();
																		void act('editComment', { number: details.number, id: timelineItem.id, body: editingComment.text }).then(() => setEditingComment(null));
																	}
																}}
															/>
															<div class="composer-buttons">
																<button class="jg-btn" onClick={() => setEditingComment(null)}>
																	{t('Cancel')}
																</button>
																<button class="jg-btn primary" disabled={busy || !editingComment.text.trim()} onClick={() => act('editComment', { number: details.number, id: timelineItem.id, body: editingComment.text }).then(() => setEditingComment(null))}>
																	{t('Save')}
																</button>
															</div>
														</div>
													) : timelineItem.kind === 'commit' ? (
														<div class="tl-commit">{(timelineItem.body ?? '').split('\n')[0]}</div>
													) : timelineItem.body ? (
														<Markdown text={timelineItem.body} profileBase={profileBase} />
													) : null}
													{timelineItem.diffHunk && <pre class="hunk">{timelineItem.diffHunk.split('\n').slice(-4).join('\n')}</pre>}
													{(timelineItem.kind === 'comment' || timelineItem.kind === 'reviewComment') && (
														<div class="reactions">
															{Object.entries(timelineItem.reactions ?? {}).map(([k, n]) => (
																<span class="reaction" title={k} onClick={() => act('react', { number: details.number, id: timelineItem.id, reaction: k })}>
																	{EMOJI[k] ?? k} {n}
																</span>
															))}
															<button
																class="jg-link add-reaction"
																title={t('Add Reaction')}
																onClick={(e) => {
																	const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
																	setReactMenu({ x: r.left, y: r.bottom + 2, id: timelineItem.id });
																}}
															>
																<Icon name="smiley" />
															</button>
														</div>
													)}
												</div>
											))}
										</div>
										<div class="composer">
											{details.pending > 0 && (
												<div class="pending-review">
													<Icon name="comment-draft" /> {plural(details.pending, '{0} pending review comment', '{0} pending review comments')}
													<button class="jg-link" disabled={busy} onClick={() => act('discardReview', { number: details.number })}>
														{t('Discard')}
													</button>
												</div>
											)}
											<textarea
												placeholder={details.pending > 0 ? t('Review summary (optional)') : t('Leave a comment')}
												rows={4}
												value={comment}
												onInput={onComposerInput}
												onDragOver={(e) => init.hosting?.kind === 'gitlab' && e.dataTransfer?.types.includes('Files') && e.preventDefault()}
												onDrop={(e) => {
													const files = [...(e.dataTransfer?.files ?? [])];
													if (init.hosting?.kind === 'gitlab' && files.length) {
														e.preventDefault();
														void uploadFiles(files);
													}
												}}
												onPaste={(e) => {
													const files = [...(e.clipboardData?.files ?? [])];
													if (init.hosting?.kind === 'gitlab' && files.length) {
														e.preventDefault();
														void uploadFiles(files);
													}
												}}
											/>
											{mention && users && filterMentions(users, mention.word).length > 0 && (
												<div class="mentions">
													{filterMentions(users, mention.word).map((u) => (
														<div class="jg-row" title={u.name ? `${u.login} (${u.name})` : u.login} onMouseDown={(e) => (e.preventDefault(), insertMention(u.login))}>
															<Icon name="account" /> {u.login}
															{u.name && <span class="mention-name">{u.name}</span>}
														</div>
													))}
												</div>
											)}
											{reviewWorktree && (
												<div class="delete-worktree">
													<Checkbox checked={deleteWorktree} onChange={setDeleteWorktree} label={t('Delete the worktree')} title={t('Deletes {0} and closes this window after the review is sent', reviewWorktree)} />
												</div>
											)}
											<div class="composer-buttons">
												{init.hosting?.kind === 'gitlab' && (
													<IconButton
														icon="cloud-upload"
														title={t('Upload File')}
														onClick={() =>
															void call<string | undefined>('upload', { number: details.number }).then((md) => md && setComment((c) => `${c}${c && !c.endsWith('\n') ? '\n' : ''}${md}`))
														}
													/>
												)}
												{details.pending > 0 ? (
													<button class="jg-btn" disabled={busy} onClick={() => act('submitReview', { number: details.number, verdict: 'comment', body: comment, deleteWorktree }).then(() => setComment(''))}>
														{t('Submit Review')}
													</button>
												) : (
													<button class="jg-btn" disabled={busy || !comment.trim()} onClick={() => act('comment', { number: details.number, body: comment, deleteWorktree }).then(() => setComment(''))}>
														{t('Comment')}
													</button>
												)}
												<span class="spacer" />
												<button class="jg-btn" disabled={busy} onClick={() => act(details.pending > 0 ? 'submitReview' : 'review', { number: details.number, verdict: 'request_changes', body: comment, deleteWorktree }).then(() => setComment(''))}>
													{t('Request Changes')}
												</button>
												{details.reviewers.some((r) => r.user.login === me && r.state === 'approved') ? (
													<button class="jg-btn" disabled={busy} onClick={() => act('revokeApproval', { number: details.number })}>
														{t('Revoke Approval')}
													</button>
												) : (
													<button class="jg-btn primary" disabled={busy} onClick={() => act(details.pending > 0 ? 'submitReview' : 'review', { number: details.number, verdict: 'approve', body: comment, deleteWorktree }).then(() => setComment(''))}>
														{t('Approve')}
													</button>
												)}
											</div>
										</div>
									</div>
								)}
								{tab === 'commits' && (
									<div class="commits">
										{details.commits.map((c) => (
											<div class="jg-row" onDblClick={() => call('openCommit', { number: details.number, sha: c.sha })} title={t('Double-click to show the changes')}>
												<Icon name="git-commit" />
												<span class="mono jg-muted">{c.sha.slice(0, 8)}</span>
												<span class="name">{c.message.split('\n')[0]}</span>
												<span class="detail">{c.author}</span>
												<span class="detail">{c.date ? formatDate(unix(c.date), 'relative') : ''}</span>
											</div>
										))}
									</div>
								)}
								{tab === 'files' && (
									<div
										class="files"
										onKeyDown={(e) => {
											if (e.key === 'F4' && selFiles[0]) {
												e.preventDefault();
												void call('openSource', { path: selFiles[0] });
											} else if (e.key.toLowerCase() === 'd' && (e.metaKey || e.ctrlKey) && selFiles[0]) {
												e.preventDefault();
												void call('openFile', { number: details.number, path: selFiles[0] });
											}
										}}
									>
										<div class="changes-from">
											<span class="jg-muted">{t('Changes from')}</span>
											<select
												title={t('Changes from')}
												value={filesCommit ?? ''}
												onChange={(e) => {
													const sha = (e.target as HTMLSelectElement).value || undefined;
													setFilesCommit(sha);
													setCommitFiles(undefined);
													if (sha) {
														void call<{ path: string; origPath?: string; status: string }[]>('commitFiles', { number: details.number, sha }).then(setCommitFiles);
													}
												}}
											>
												<option value="">{t('All commits')}</option>
												{details.commits.map((c) => (
													<option value={c.sha}>
														{c.sha.slice(0, 8)} {c.message.split('\n')[0]}
													</option>
												))}
											</select>
											{(['up', 'down'] as const).map((dir) => {
												const i = filesCommit ? details.commits.findIndex((c) => c.sha === filesCommit) : dir === 'up' ? details.commits.length : -1;
												const next = details.commits[dir === 'up' ? i - 1 : i + 1];
												return (
													<IconButton
														icon={dir === 'up' ? 'arrow-up' : 'arrow-down'}
														title={dir === 'up' ? t('Previous Commit') : t('Next Commit')}
														disabled={!next}
														onClick={() => {
															setFilesCommit(next.sha);
															setCommitFiles(undefined);
															void call<{ path: string; origPath?: string; status: string }[]>('commitFiles', { number: details.number, sha: next.sha }).then(setCommitFiles);
														}}
													/>
												);
											})}
										</div>
										<FileTree
											files={filesCommit ? commitFiles ?? [] : details.files.map((f) => ({ path: f.path, origPath: f.origPath, status: f.status }))}
											groupByDir={true}
											selected={selFiles}
											onSelect={setSelFiles}
											onOpen={(f) => (filesCommit ? call('openCommitFile', { number: details.number, sha: filesCommit, path: f.path }) : call('openFile', { number: details.number, path: f.path }))}
											checked={filesCommit ? undefined : (f) => details.files.find((x) => x.path === f.path)?.viewed ?? false}
											checkTitle={t('Viewed')}
											onCheck={(f, viewed) => act('setViewed', { number: details.number, path: f.path, viewed })}
											badge={(f) => (reviewComments(f.path) ? String(reviewComments(f.path)) : undefined)}
											badgeTitle={t('Review comments')}
											dot={filesCommit ? undefined : (f) => !details.files.find((x) => x.path === f.path)?.viewed}
											dotTitle={t('Not viewed yet')}
											hoverActions={[{ icon: 'go-to-file', title: t('Edit Source (F4)'), run: (f) => void call('openSource', { path: f.path }) }]}
											onContextMenu={(f, e) => setFileMenu({ x: e.clientX, y: e.clientY, paths: selFiles.includes(f.path) && selFiles.length > 1 ? selFiles : [f.path] })}
										/>
										<div class="jg-muted viewed-count">{t('{0} of {1} files viewed', details.files.filter((f) => f.viewed).length, details.files.length)}</div>
										<div class="file-stats jg-muted">
											{t('{0} additions, {1} deletions', details.files.reduce((n, f) => n + f.additions, 0), details.files.reduce((n, f) => n + f.deletions, 0))} ·{' '}
											{details.files
												.filter((f) => reviewComments(f.path))
												.map((f) => `${f.path.split('/').pop()} (${plural(reviewComments(f.path), '{0} comment', '{0} comments')})`)
												.join(', ') || t('no review comments')}{' '}
											· {t('double-click a file to review it')}
										</div>
									</div>
								)}
							</div>
						</>
					)}
				</div>
			</div>
			{fileMenu && details && (
				<PopupMenu
					x={fileMenu.x}
					y={fileMenu.y}
					onClose={() => setFileMenu(null)}
					items={[
						{ label: t('Show Diff (Ctrl+D)'), icon: 'diff', onClick: () => void call('openFile', { number: details.number, path: fileMenu.paths[0] }) },
						{ label: t('Jump to Source (F4)'), icon: 'go-to-file', onClick: () => void call('openSource', { path: fileMenu.paths[0] }) },
						'sep',
						{ label: t('Mark as Viewed'), icon: 'eye', onClick: () => void Promise.all(fileMenu.paths.map((path) => call('setViewed', { number: details.number, path, viewed: true }))).then(() => loadDetails(details.number)) },
						{ label: t('Mark as Not Viewed'), icon: 'eye-closed', onClick: () => void Promise.all(fileMenu.paths.map((path) => call('setViewed', { number: details.number, path, viewed: false }))).then(() => loadDetails(details.number)) },
					]}
				/>
			)}
			{branchMenu && details && (
				<PopupMenu
					x={branchMenu.x}
					y={branchMenu.y}
					onClose={() => setBranchMenu(null)}
					items={[
						{ label: t("Checkout '{0}'", details.headRef), icon: 'check', onClick: () => void act('checkout', { number: details.number }, false) },
						{ label: t("Show '{0}' in Git Log", details.headRef), icon: 'history', onClick: () => void act('showInLog', { number: details.number }, false) },
						{ label: t('Open in Worktree'), icon: 'repo-forked', onClick: () => void act('openInWorktree', { number: details.number }, false) },
					]}
				/>
			)}
			{reactMenu && details && (
				<PopupMenu
					x={reactMenu.x}
					y={reactMenu.y}
					onClose={() => setReactMenu(null)}
					items={Object.entries(EMOJI).map(([k, e]) => ({ label: `${e}  ${k}`, onClick: () => void act('react', { number: details.number, id: reactMenu.id, reaction: k }) }))}
				/>
			)}
			{listMenu && (
				<PopupMenu
					x={listMenu.x}
					y={listMenu.y}
					onClose={() => setListMenu(null)}
					items={
						listMenu.kind === 'filter'
							? filterItems()
							: listMenu.kind === 'sort'
								? (
										[
											['updated', t('Recently updated')],
											['newest', t('Newest')],
											['oldest', t('Oldest')],
											['comments', t('Most commented')],
											['leastComments', t('Least commented')],
											['leastUpdated', t('Least recently updated')],
										] as const
									).map(([value, label]) => ({ label: `${sort === value ? '✓ ' : '   '}${label}`, onClick: () => setSort(value) }))
								: [
										{ label: t('Open in Browser'), icon: 'link-external', onClick: () => void call('open', { url: listMenu.pr!.url }) },
										{ label: t('Copy URL'), icon: 'copy', onClick: () => void call('copyUrl', { url: listMenu.pr!.url }) },
										'sep' as const,
										{ label: t('Checkout'), icon: 'check', onClick: () => void act('checkout', { number: listMenu.pr!.number }, false) },
										{ label: t('Open in Worktree'), icon: 'repo-forked', onClick: () => void act('openInWorktree', { number: listMenu.pr!.number }, false) },
										{ label: t('Show Branch in Git Log'), icon: 'history', onClick: () => void act('showInLog', { number: listMenu.pr!.number }, false) },
										'sep' as const,
										{ label: t('Refresh List'), icon: 'refresh', onClick: () => void load() },
									]
					}
				/>
			)}
			{menu && details && (
				<PopupMenu
					x={menu.x}
					y={menu.y}
					onClose={() => setMenu(null)}
					items={[
						...(reviewing ? [{ heading: t('Merge Review') }] : []),
						{ label: t('Create a Merge Commit'), icon: 'git-merge', onClick: () => act('merge', { number: details.number, method: 'merge' }) },
						{ label: t('Squash and Merge'), icon: 'fold', onClick: () => act('merge', { number: details.number, method: 'squash' }) },
						{ label: t('Rebase and Merge'), icon: 'git-pull-request', onClick: () => act('merge', { number: details.number, method: 'rebase' }) },
					]}
				/>
			)}
		</div>
	);
}

render(<App />, document.getElementById('app')!);
