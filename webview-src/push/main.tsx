import '../common/base.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { CommitInfo, FileChange } from '../../src/shared/types';
import { Checkbox, FileTree, Icon, IconButton, PopupMenu, Toolbar, useKeys, useSplitter } from '../common/components';
import { formatDate } from '../common/format';
import { call } from '../common/rpc';
import { isProtectedBranch } from '../../src/shared/branchPattern';
import { plural, t } from '../common/l10n';

interface Target {
	root: string;
	name: string;
	branch?: string;
	source: string;
	sourceLabel: string;
	remotes: string[];
	remoteBranches?: Record<string, string[]>;
	userEmail?: string;
	remote?: string;
	remoteBranch: string;
	exists: boolean;
	hasUpstream: boolean;
	commits: CommitInfo[];
	selected: boolean;
	error?: string;
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

interface Data {
	targets: Target[];
	protectedBranches: string[];
	pushTags: 'none' | 'all' | 'follow';
	runHooks: boolean;
}

function App() {
	const [data, setData] = useState<Data | null>(null);
	const [targets, setTargets] = useState<Target[]>([]);
	const [selectedCommit, setSelectedCommit] = useState<{ root: string; hash: string } | null>(null);
	const [selectedRange, setSelectedRange] = useState<{ root: string; from: string; to: string; count: number } | null>(null);
	const [details, setDetails] = useState<(CommitInfo & { body: string }) | null>(null);
	const [files, setFiles] = useState<FileChange[]>([]);
	const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
	const [editing, setEditing] = useState<string | null>(null);
	const [tagsEnabled, setTagsEnabled] = useState(false);
	const [tags, setTags] = useState<'all' | 'follow'>('all');
	const [runHooks, setRunHooks] = useState(true);
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const [fileMenu, setFileMenu] = useState<{ x: number; y: number; path: string } | null>(null);
	const [groupByDir, setGroupByDir] = useState(true);
	const [collapseAll, setCollapseAll] = useState<{ all: boolean; n: number } | undefined>();
	const [busy, setBusy] = useState(false);
	const [leftWidth, onSplit] = useSplitter('push', 480, { min: 260 });

	useEffect(() => {
		call<Data>('ready').then((d) => {
			setData(d);
			setTargets(d.targets);
			setTagsEnabled(d.pushTags !== 'none');
			setTags(d.pushTags === 'follow' ? 'follow' : 'all');
			setRunHooks(d.runHooks);
			const first = d.targets.find((target) => target.commits.length);
			if (first) {
				selectCommit(first.root, first.commits[0].hash);
			}
		});
	}, []);

	const selectCommit = async (root: string, hash: string) => {
		setSelectedRange(null);
		setSelectedCommit({ root, hash });
		setFiles(await call<FileChange[]>('files', { root, hash }));
	};

	/** The repository/branch line: the changes of all commits to push, as one diff (JetBrains selects the root node). */
	const selectTarget = async (target: Target) => {
		if (!target.commits.length) {
			return;
		}
		const range = { root: target.root, from: target.commits[target.commits.length - 1].parents[0] ?? EMPTY_TREE, to: target.commits[0].hash, count: target.commits.length };
		setSelectedCommit(null);
		setSelectedRange(range);
		setFiles(await call<FileChange[]>('targetFiles', range));
	};

	const update = (target: Target) => setTargets((ts) => ts.map((x) => (x.root === target.root ? target : x)));

	const retarget = async (target: Target, remote: string, remoteBranch: string) => {
		setEditing(null);
		update(await call<Target>('retarget', { root: target.root, remote, remoteBranch }));
	};

	const defineRemote = async (target: Target) => {
		setEditing(null);
		const nt = await call<Target | undefined>('defineRemote', { root: target.root });
		if (nt) {
			update(nt);
		}
	};

	const editRemote = async (target: Target, remote: string) => {
		setEditing(null);
		const nt = await call<Target | undefined>('editRemote', { root: target.root, remote, remoteBranch: target.remoteBranch });
		if (nt) {
			update(nt);
		}
	};

	/** Show Diff (Ctrl+D) of a changed file: of the selected commit or of all commits of the selected branch line. */
	const showDiff = (path: string | undefined) => {
		if (!path) {
			return;
		}
		if (selectedRange) {
			void call('targetDiff', { ...selectedRange, path });
		} else if (selectedCommit) {
			void call('diff', { root: selectedCommit.root, hash: selectedCommit.hash, path });
		}
	};

	/** Edit Source (F4): the file in the working tree. */
	const editSource = (path: string | undefined) => {
		const root = selectedRange?.root ?? selectedCommit?.root;
		if (path && root) {
			void call('editSource', { root, path });
		}
	};

	const push = async (force?: 'lease') => {
		setBusy(true);
		try {
			await call('push', {
				targets: targets.map((target) => ({ root: target.root, remote: target.remote, remoteBranch: target.remoteBranch, selected: target.selected && !!target.remote })),
				force,
				tags: tagsEnabled ? tags : 'none',
				runHooks,
			});
		} finally {
			setBusy(false);
		}
	};

	useKeys((e) => {
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			void push();
		} else if (e.key === 'Escape' && details) {
			e.preventDefault();
			setDetails(null);
		} else if (e.key === 'Escape' && !editing) {
			void call('cancel');
		} else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !editing && (e.target as HTMLElement).tagName !== 'INPUT' && (e.target as HTMLElement).tagName !== 'BUTTON' && (e.target as HTMLElement).tagName !== 'SELECT' && !(e.target as HTMLElement).closest?.('.right')) {
			const root = selectedRange?.root ?? selectedCommit?.root ?? targets[0]?.root;
			if (root && targets.find((x) => x.root === root)?.remote) {
				e.preventDefault();
				setEditing(root);
			}
		} else if (((e.ctrlKey && e.key.toLowerCase() === 'q') || e.key === 'F1') && selectedCommit) {
			e.preventDefault();
			void call<CommitInfo & { body: string }>('commitDetails', selectedCommit).then(setDetails);
		}
	});

	if (!data) {
		return <div class="jg-empty">{t('Loading…')}</div>;
	}
	const anySelected = targets.some((target) => target.selected && target.remote);
	const isProtected = (name: string) => isProtectedBranch(data.protectedBranches, name);
	const forceBlocked = targets.some((target) => target.selected && isProtected(target.remoteBranch));

	return (
		<div class="push-view">
			<div class="jg-split-h body">
				<div class="left" style={{ width: `${leftWidth}px` }}>
					{targets.map((target) => (
						<div class="target">
							<div
								class={`target-head${selectedRange?.root === target.root ? ' selected' : ''}`}
								onClick={(e) => !(e.target as HTMLElement).closest('a, input, button, .jg-checkbox, .target-editor') && void selectTarget(target)}
							>
								<Checkbox checked={target.selected} disabled={!target.remote} onChange={(v) => update({ ...target, selected: v })} />
								<Icon name="repo" />
								{targets.length > 1 && <span class="repo-name">{target.name}</span>}
								<span class="branch">{target.sourceLabel}</span>
								<span class="arrow">→</span>
								{editing === target.root ? (
									<TargetEditor target={target} onDone={(r, b) => retarget(target, r, b)} onCancel={() => setEditing(null)} onDefine={() => defineRemote(target)} onEdit={(r) => editRemote(target, r)} />
								) : target.remote ? (
									<a class="jg-link target-link" title={t('Click to edit the push target')} onClick={() => setEditing(target.root)}>
										{target.remote} : {target.remoteBranch}
									</a>
								) : (
									<a class="jg-link" onClick={() => defineRemote(target)}>
										{t('Define remote')}
									</a>
								)}
								{target.remote && !target.exists && <span class="new-badge">{t('New')}</span>}
							</div>
							{target.error && <div class="jg-error target-error">{target.error}</div>}
							{target.commits.length === 0 && target.remote && !target.error && <div class="jg-muted no-commits">{target.exists ? t('Nothing to push') : t('No new commits; the branch will be created on the remote')}</div>}
							<div class="commits jg-focus-within" tabIndex={0}>
								{target.commits.map((c) => (
									<div
										class={`jg-row commit${selectedCommit?.hash === c.hash ? ' selected' : ''}`}
										onClick={() => selectCommit(target.root, c.hash)}
										title={`${c.hash}\n${c.author}\n${new Date(c.authorDate * 1000).toLocaleString()}`}
									>
										<Icon name="git-commit" />
										<span class="name">{c.subject}</span>
										{target.userEmail && c.authorEmail && c.authorEmail.toLowerCase() !== target.userEmail ? (
											<span class="detail other-author" title={t('Committed by another author: {0} <{1}>', c.author, c.authorEmail)}>
												{c.author} *
											</span>
										) : (
											<span class="detail">{c.author}</span>
										)}
										<span class="detail">{formatDate(c.authorDate, 'relative')}</span>
									</div>
								))}
							</div>
						</div>
					))}
				</div>
				<div class="jg-splitter-v" onMouseDown={onSplit as any} />
				<div
					class="right"
					onKeyDown={(e) => {
						if (e.key.toLowerCase() === 'd' && (e.metaKey || e.ctrlKey) && selectedFiles.length) {
							e.preventDefault();
							showDiff(selectedFiles[0]);
						} else if (e.key === 'F4' && selectedFiles.length) {
							e.preventDefault();
							editSource(selectedFiles[0]);
						}
					}}
				>
					<Toolbar class="files-toolbar">
						<IconButton icon="diff" title={t('Show Diff (Ctrl+D)')} disabled={!selectedFiles.length} onClick={() => showDiff(selectedFiles[0])} />
						<IconButton icon="go-to-file" title={t('Edit Source (F4)')} disabled={!selectedFiles.length} onClick={() => editSource(selectedFiles[0])} />
						<span class="sep" />
						<IconButton icon="expand-all" title={t('Expand All')} disabled={!groupByDir} onClick={() => setCollapseAll({ all: false, n: (collapseAll?.n ?? 0) + 1 })} />
						<IconButton icon="collapse-all" title={t('Collapse All')} disabled={!groupByDir} onClick={() => setCollapseAll({ all: true, n: (collapseAll?.n ?? 0) + 1 })} />
						<IconButton icon="list-tree" title={t('Group by Directory')} active={groupByDir} onClick={() => setGroupByDir(!groupByDir)} />
					</Toolbar>
					<div class="files jg-scroll">
						{selectedRange && <div class="jg-muted range-head">{plural(selectedRange.count, 'All changes of {0} commit', 'All changes of {0} commits')}</div>}
						{selectedCommit || selectedRange ? (
							<FileTree
								files={files}
								groupByDir={groupByDir}
								collapseAll={collapseAll}
								selected={selectedFiles}
								onSelect={setSelectedFiles}
								onOpen={(f) => showDiff(f.path)}
								onEnter={(f) => editSource(f.path)}
								hoverActions={[{ icon: 'go-to-file', title: t('Edit Source (F4)'), run: (f) => editSource(f.path) }]}
								onContextMenu={(f, e) => setFileMenu({ x: e.clientX, y: e.clientY, path: f.path })}
							/>
						) : (
							<div class="jg-empty">{t('Select a commit to see its changes')}</div>
						)}
					</div>
				</div>
			</div>
			{fileMenu && (
				<PopupMenu
					x={fileMenu.x}
					y={fileMenu.y}
					onClose={() => setFileMenu(null)}
					items={[
						{ label: t('Show Diff (Ctrl+D)'), icon: 'diff', onClick: () => showDiff(fileMenu.path) },
						{ label: t('Edit Source (F4)'), icon: 'go-to-file', onClick: () => editSource(fileMenu.path) },
					]}
				/>
			)}
			{details && (
				<div class="details-popup jg-menu" role="dialog" onClick={() => setDetails(null)}>
					<div class="details-hash">
						<code>{details.hash}</code>
					</div>
					<div>
						{details.author} &lt;{details.authorEmail}&gt; · {formatDate(details.authorDate, 'absolute')}
					</div>
					{(details.committer !== details.author || details.committerEmail !== details.authorEmail) && (
						<div class="jg-muted">{t('Committed by {0} <{1}> · {2}', details.committer, details.committerEmail, formatDate(details.commitDate, 'absolute'))}</div>
					)}
					<div class="details-message">
						<b>{details.subject}</b>
						{details.body.trim() && <pre>{details.body.trim()}</pre>}
					</div>
				</div>
			)}
			<div class="footer">
				<Checkbox checked={tagsEnabled} onChange={setTagsEnabled} label={t('Push tags:')} />
				<select disabled={!tagsEnabled} value={tags} onChange={(e) => setTags((e.target as HTMLSelectElement).value as 'all' | 'follow')}>
					<option value="all">{t('All')}</option>
					<option value="follow">{t('Current Branch')}</option>
				</select>
				<Checkbox checked={runHooks} onChange={setRunHooks} label={t('Run Git hooks')} />
				<span class="spacer" />
				{targets.length > 1 && (
					<a
						class="jg-link"
						onClick={async () => {
							const all = await call<Target[] | undefined>('editAllTargets');
							if (all) {
								setTargets(all);
							}
						}}
					>
						{t('Edit all targets')}
					</a>
				)}
				<button class="jg-btn" disabled={busy} onClick={() => call('cancel')}>
					{t('Cancel')}
				</button>
				<span class="jg-split-btn">
					<button class="jg-btn primary" disabled={busy || !anySelected} onClick={() => push()} title={t('Push (⌘↩)')}>
						{t('Push')}
					</button>
					<button
						class="jg-btn primary"
						disabled={busy || !anySelected}
						title={t('More push options')}
						onClick={(e) => {
							const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
							setMenu({ x: r.right - 200, y: r.top - 40 });
						}}
					>
						<Icon name="chevron-down" />
					</button>
				</span>
			</div>
			{menu && (
				<PopupMenu
					x={menu.x}
					y={menu.y}
					onClose={() => setMenu(null)}
					items={[
						forceBlocked
							? { label: t('Force Push (blocked for protected branch)'), onClick: () => undefined }
							: { label: t('Force Push (--force-with-lease)'), icon: 'warning', onClick: () => push('lease') },
					]}
				/>
			)}
		</div>
	);
}

const DEFINE_REMOTE = ':define';
const EDIT_REMOTE = ':edit';

function TargetEditor(props: { target: Target; onDone: (remote: string, branch: string) => void; onCancel: () => void; onDefine: () => void; onEdit: (remote: string) => void }) {
	const [remote, setRemote] = useState(props.target.remote ?? props.target.remotes[0] ?? 'origin');
	const [branch, setBranch] = useState(props.target.remoteBranch);
	const leaves = (e: FocusEvent) => !(e.relatedTarget instanceof HTMLElement && e.relatedTarget.closest('.target-editor'));
	return (
		<span class="target-editor">
			<select
				value={remote}
				title={t('Remote')}
				onChange={(e) => {
					const v = (e.target as HTMLSelectElement).value;
					if (v === DEFINE_REMOTE) {
						props.onDefine();
					} else if (v === EDIT_REMOTE) {
						props.onEdit(remote);
					} else {
						setRemote(v);
					}
				}}
				onKeyDown={(e) => {
					if (e.key === 'Escape') {
						e.stopPropagation();
						props.onCancel();
					}
				}}
				onBlur={(e) => leaves(e as unknown as FocusEvent) && props.onDone(remote, branch.trim())}
			>
				{props.target.remotes.map((r) => (
					<option value={r}>{r}</option>
				))}
				<option disabled>──────</option>
				<option value={EDIT_REMOTE}>{t('Edit Remote \'{0}\'...', remote)}</option>
				<option value={DEFINE_REMOTE}>{t('Define Remote...')}</option>
			</select>
			<span>:</span>
			<datalist id={`branches-${props.target.root}`}>
				{(props.target.remoteBranches?.[remote] ?? []).map((b) => (
					<option value={b} />
				))}
			</datalist>
			<input
				type="text"
				list={`branches-${props.target.root}`}
				value={branch}
				ref={(el) => {
					if (el && !el.dataset.focused) {
						el.dataset.focused = '1';
						setTimeout(() => el.focus(), 0);
					}
				}}
				onInput={(e) => setBranch((e.target as HTMLInputElement).value)}
				onKeyDown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						e.stopPropagation();
						props.onDone(remote, branch.trim());
					} else if (e.key === 'Escape') {
						e.stopPropagation();
						props.onCancel();
					}
				}}
				onBlur={(e) => leaves(e as unknown as FocusEvent) && props.onDone(remote, branch.trim())}
			/>
		</span>
	);
}

render(<App />, document.getElementById('app')!);
