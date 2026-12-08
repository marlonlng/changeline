import { useEffect, useRef, useState } from 'preact/hooks';
import { FileTree, Icon, IconButton, Toolbar, useSplitter } from '../common/components';
import { fullDate } from '../common/format';
import { call, getState, patchState } from '../common/rpc';
import type { Details } from './types';
import { IssueRule, linkIssues } from '../../src/shared/issueLinks';
import type { FileChange } from '../../src/shared/types';
import { plural, t, tx } from '../common/l10n';

let previewDelay = 0;

/** Milliseconds the mouse rests on an issue link before its preview shows (`changeline.log.issuePreviewDelay`; 0 = off). */
export function setIssuePreviewDelay(ms: number): void {
	previewDelay = ms;
}

interface IssueInfo {
	url: string;
	title?: string;
	state?: string;
}

function stateLabel(state: string): string {
	switch (state) {
		case 'open':
			return t('Opened');
		case 'closed':
			return t('Closed');
		case 'merged':
			return t('Merged');
		default:
			return state;
	}
}

/** An issue reference that opens the tracker; resting on it shows the title and state of the issue (JetBrains' issue preview). */
function IssueLink({ text, url }: { text: string; url: string }) {
	const [info, setInfo] = useState<{ x: number; y: number; data: IssueInfo } | undefined>(undefined);
	const timer = useRef(0);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const leave = () => {
		window.clearTimeout(timer.current);
		timer.current = 0;
		setInfo(undefined);
	};
	return (
		<a
			class="jg-link issue-link"
			title={previewDelay > 0 ? undefined : url}
			onMouseEnter={(e) => {
				if (previewDelay <= 0) {
					return;
				}
				const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
				window.clearTimeout(timer.current);
				const at = { x: Math.max(0, Math.min(r.left, window.innerWidth - 300)), y: r.bottom + 4 };
				timer.current = window.setTimeout(() => {
					call<IssueInfo>('issuePreview', { url }).then(
						(data) => timer.current && setInfo({ ...at, data: data ?? { url } }),
						() => timer.current && setInfo({ ...at, data: { url } }),
					);
				}, previewDelay);
			}}
			onMouseLeave={leave}
			onClick={() => {
				leave();
				void call('openUrl', { url });
			}}
		>
			{text}
			{info && (
				<span class="issue-preview" style={{ left: `${info.x}px`, top: `${info.y}px` }}>
					{info.data.title ? (
						<>
							{info.data.state && <span class={`issue-state ${info.data.state}`}>{stateLabel(info.data.state)}</span>}
							<span class="issue-title">{info.data.title}</span>
							<br />
						</>
					) : null}
					<span class="issue-url">{info.data.url}</span>
				</span>
			)}
		</a>
	);
}

/** Text with issue references as links to the tracker. */
export function IssueText({ text, rules, onHash }: { text: string; rules?: IssueRule[]; onHash?: (hash: string) => void }) {
	const hashes = (s: string) =>
		onHash
			? s.split(/\b([0-9a-f]{7,40})\b/).map((part, i) =>
					i % 2 ? (
						<a class="jg-link mono" title={t('Go to commit {0}', part)} onClick={() => onHash(part)}>
							{part}
						</a>
					) : (
						part
					),
				)
			: s;
	return (
		<>
			{(rules?.length ? linkIssues(text, rules) : [{ text, url: undefined }]).map((p) =>
				p.url ? (
					<IssueLink text={p.text} url={p.url} />
				) : (
					hashes(p.text)
				),
			)}
		</>
	);
}

export function DetailsPane(props: { details?: Details; loading: boolean; logId: string; rootName?: string; highlightPath?: string; parentIndex: number; onParentChange: (index: number) => void; onNavigate: (hash: string) => void; onFileSelect?: (file: FileChange | undefined) => void; issueRules?: IssueRule[]; showMessage?: boolean; diffPreview?: boolean; onToggleDiffPreview?: () => void; affectedPaths?: string[] }) {
	const [groupByDir, setGroupByDir] = useState<boolean>(getState<{ detailsGroup: boolean }>().detailsGroup ?? true);
	const [onlyAffected, setOnlyAffected] = useState<boolean>(getState<{ detailsOnlyAffected: boolean }>().detailsOnlyAffected ?? false);
	const affected = (files: FileChange[], root?: string) => {
		const prefixes = (props.affectedPaths ?? []).map((p) => (root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p).replace(/\/+$/, ''));
		if (!onlyAffected || !prefixes.length) {
			return files;
		}
		const hit = (p?: string) => !!p && prefixes.some((x) => x === '' || x === '.' || p === x || p.startsWith(`${x}/`));
		return files.filter((f) => hit(f.path) || hit(f.origPath));
	};
	const [selected, setSelected] = useState<string[]>([]);
	const [selectedGroup, setSelectedGroup] = useState(0);
	const [containing, setContaining] = useState<{ hash: string; branches: string[]; tags: string[] } | undefined>(undefined);
	const [allBranches, setAllBranches] = useState(false);
	const [collapseAll, setCollapseAll] = useState<{ all: boolean; n: number } | undefined>(undefined);
	const [verified, setVerified] = useState<{ hash: string; signature?: { status: string; signer: string }; checks?: { state: string; total?: number; url?: string } } | undefined>(undefined);
	const singleHash = props.details?.commits.length === 1 ? props.details.commits[0].hash : undefined;
	useEffect(() => {
		setVerified(undefined);
		if (singleHash) {
			call<{ signature?: { status: string; signer: string }; checks?: { state: string; total?: number; url?: string } }>('verify', { hash: singleHash, root: props.details?.root }).then(
				(v) => setVerified({ hash: singleHash, ...v }),
				() => undefined,
			);
		}
	}, [singleHash]);
	useEffect(() => {
		setContaining(undefined);
		setAllBranches(false);
		if (singleHash) {
			let stale = false;
			const timer = setTimeout(() => {
				call<{ branches: string[]; tags: string[] }>('containing', { hash: singleHash, root: props.details?.root }).then(
					(c) => !stale && setContaining({ hash: singleHash, ...c }),
					() => undefined,
				);
			}, 150);
			return () => {
				stale = true;
				clearTimeout(timer);
			};
		}
		return undefined;
	}, [singleHash]);
	const [messageHeight, onSplit] = useSplitter('details-message', 140, { vertical: true, invert: true, min: 40 });
	const d = props.details;
	const single = d && d.commits.length === 1 ? d.commits[0] : undefined;

	useEffect(() => {
		const initial = props.highlightPath ?? (props.onFileSelect ? d?.files[0]?.path : undefined);
		setSelected(initial ? [initial] : []);
		props.onFileSelect?.(initial ? d?.files.find((f) => f.path === initial) : undefined);
	}, [d, !!props.onFileSelect]);

	if (!d) {
		return <div class="details-pane"><div class="jg-empty">{props.loading ? t('Loading…') : t('Select a commit to view changes')}</div></div>;
	}
	const hashes = d.commits.map((c) => c.hash);
	const fileContext = (f: FileChange) => ({
		webviewSection: 'logFile',
		logId: props.logId,
		path: f.path,
		origPath: f.origPath,
		status: f.status,
		hash: d.commits[0].hash,
		multiple: d.commits.length > 1,
		isMergeCommit: d.commits.length === 1 && d.commits[0].parents.length > 1,
		files: selected.length > 1 && selected.includes(f.path) ? d.files.filter((x) => selected.includes(x.path)).map((x) => ({ path: x.path, origPath: x.origPath, status: x.status })) : undefined,
		multipleFiles: selected.length > 1 && selected.includes(f.path),
	});
	const runOnSelection = (command: string) => {
		const f = d.files.find((x) => x.path === selected[0]);
		if (f) {
			void call('command', { command, args: [fileContext(f)] });
		}
	};
	const title = single ? plural(d.files.length, '{0} file changed', '{0} files changed') : `${plural(d.commits.length, '{0} commit selected', '{0} commits selected')} · ${plural(d.files.length, '{0} file', '{0} files')}`;
	return (
		<div class="details-pane">
			<Toolbar>
				<span class="details-title" data-overflow="never" title={title}>
					{title}
				</span>
				<span class="spacer" />
				{single && single.parents.length > 1 && (
					<select class="parent-select" value={props.parentIndex} title={t('Merge commit: show changes relative to')} onChange={(e) => props.onParentChange(Number((e.target as HTMLSelectElement).value))}>
						<option value={-1}>{t('Merge changes (compared to all parents)')}</option>
						<option value={-2}>{t('Changes to All Parents')}</option>
						{single.parents.map((p, i) => (
							<option value={i}>
								{t('Changes to parent {0} ({1})', i + 1, p.slice(0, 8))}
							</option>
						))}
					</select>
				)}
				<IconButton icon="diff" title={t('Show Diff')} overflow={2} disabled={!selected.length} onClick={() => runOnSelection('changeline.logFile.showDiff')} />
				<IconButton icon="discard" title={t('Revert Selected Changes')} disabled={!selected.length || !single} onClick={() => runOnSelection('changeline.logFile.revertSelectedChanges')} />
				<IconButton icon="history" title={t('History Up to Here')} disabled={selected.length !== 1 || !single} onClick={() => runOnSelection('changeline.logFile.historyUpToHere')} />
				{groupByDir && <IconButton icon="expand-all" title={t('Expand All')} overflow={-1} onClick={() => setCollapseAll({ all: false, n: (collapseAll?.n ?? 0) + 1 })} />}
				{groupByDir && <IconButton icon="collapse-all" title={t('Collapse All')} overflow={-1} onClick={() => setCollapseAll({ all: true, n: (collapseAll?.n ?? 0) + 1 })} />}
				{props.onToggleDiffPreview && <IconButton icon="diff-single" title={t('Show Diff Preview')} active={props.diffPreview} onClick={props.onToggleDiffPreview} />}
				{!!props.affectedPaths?.length && (
					<IconButton
						icon="filter"
						title={t('Show Only Affected Changes')}
						active={onlyAffected}
						onClick={() => {
							setOnlyAffected(!onlyAffected);
							patchState({ detailsOnlyAffected: !onlyAffected });
						}}
					/>
				)}
				<IconButton
					icon="list-tree"
					title={t('Group by Directory')}
					active={groupByDir}
					onClick={() => {
						setGroupByDir(!groupByDir);
						patchState({ detailsGroup: !groupByDir });
					}}
				/>
			</Toolbar>
			<div
				class="jg-scroll details-files"
				onKeyDown={(e) => {
					if (e.key.toLowerCase() === 'd' && (e.metaKey || e.ctrlKey) && selected.length) {
						e.preventDefault();
						runOnSelection('changeline.logFile.showDiff');
					} else if (e.key === 'F4' && selected.length) {
						e.preventDefault();
						runOnSelection('changeline.logFile.editSource');
					} else if ((e.code === 'NumpadAdd' || e.code === 'NumpadSubtract') && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						setCollapseAll({ all: e.code === 'NumpadSubtract', n: (collapseAll?.n ?? 0) + 1 });
					}
				}}
			>
				{d.groups ? (
					d.groups.map((g, gi) => (
						<div class="parent-group">
							<div class="parent-group-head jg-muted">
								<Icon name="git-commit" /> {t('Changes to {0}', g.parent.slice(0, 8))} · {plural(g.files.length, '{0} file', '{0} files')}
							</div>
							<FileTree
								files={affected(g.files, d.root)}
								groupByDir={groupByDir}
								collapseAll={collapseAll}
								selected={selectedGroup === gi ? selected : []}
								onSelect={(paths) => {
									setSelectedGroup(gi);
									setSelected(paths);
									props.onFileSelect?.(paths.length === 1 ? g.files.find((f) => f.path === paths[0]) : undefined);
								}}
								onOpen={(f) => call('openDiff', { hashes, path: f.path, files: g.files, parentIndex: gi, root: d.root })}
								context={(f) => fileContext(f as FileChange)}
								emptyText={t('No changes')}
							/>
						</div>
					))
				) : single && single.parents.length > 1 && props.parentIndex === -1 && !d.files.length ? (
					<div class="merged-clean jg-muted">
						{t('Merged without conflicts')}
						<br />
						<a class="jg-link" onClick={() => props.onParentChange(-2)}>
							{t('Show Changes to All Parents')}
						</a>
					</div>
				) : (
					<FileTree
						files={affected(d.files, d.root)}
						groupByDir={groupByDir}
						collapseAll={collapseAll}
						selected={selected}
						highlight={props.highlightPath}
						onSelect={(paths) => {
							setSelected(paths);
							props.onFileSelect?.(paths.length === 1 ? d.files.find((f) => f.path === paths[0]) : undefined);
						}}
						onOpen={(f) =>
							single && single.parents.length === 2 && props.parentIndex === -1
								? call('command', { command: 'changeline.logFile.showThreeSideDiff', args: [fileContext(f as FileChange)] })
								: call('openDiff', { hashes, path: f.path, files: d.files, parentIndex: props.parentIndex, root: d.root })
						}
						context={(f) => fileContext(f as FileChange)}
						emptyText={t('No changes')}
					/>
				)}
			</div>
			{props.showMessage !== false && <div class="jg-splitter-h" onMouseDown={onSplit as any} />}
			{props.showMessage !== false && (
				<div class="jg-scroll details-message" style={{ height: `${messageHeight}px` }}>
					{single ? (
						<div class="commit-info">
							<div class="subject">
								<IssueText text={single.subject} rules={props.issueRules} onHash={(h) => void call('selectHash', { hash: h, root: d.root })} />
							</div>
							{single.body.split('\n').slice(1).join('\n').trim() && (
								<pre class="body">
									<IssueText text={single.body.split('\n').slice(1).join('\n').trim()} rules={props.issueRules} onHash={(h) => void call('selectHash', { hash: h, root: d.root })} />
								</pre>
							)}
							<div class="meta">
								<span class="hash" title={t('Click to copy')} onClick={() => call('command', { command: 'changeline.copyText', args: [single.hash] })}>
									{single.hash.slice(0, 8)}
								</span>{' '}
								{tx('{0} {1} on {2}', <span class="author">{single.author}</span>, <a class="jg-link jg-muted" title={t('Send an email to {0}', single.authorEmail)} onClick={() => void call('openUrl', { url: `mailto:${single.authorEmail}` })}>&lt;{single.authorEmail}&gt;</a>, fullDate(single.authorDate))}
							</div>
							{props.rootName && <div class="meta jg-muted">{t('Repository: {0}', props.rootName)}</div>}
							{(single.committer !== single.author || single.commitDate !== single.authorDate) && (
								<div class="meta jg-muted">
									{t('committed by {0} on {1}', single.committer, fullDate(single.commitDate))}
								</div>
							)}
							{verified?.hash === single.hash && verified.signature && verified.signature.status !== 'N' && (
								<div class={`meta signature sig-${verified.signature.status}`}>
									<Icon name={verified.signature.status === 'G' ? 'verified-filled' : verified.signature.status === 'N' ? 'unverified' : 'warning'} />{' '}
									{verified.signature.status === 'G'
										? t('Signed by {0}', verified.signature.signer || '?')
										: verified.signature.status === 'U'
											? t('Signed by {0} (untrusted key)', verified.signature.signer || '?')
											: verified.signature.status === 'B'
												? t('Bad signature')
												: t('Signature cannot be verified ({0})', verified.signature.status)}
								</div>
							)}
							{verified?.hash === single.hash && verified.checks && verified.checks.state !== 'none' && (
								<div class={`meta checks checks-${verified.checks.state}`}>
									<Icon name={verified.checks.state === 'success' ? 'pass-filled' : verified.checks.state === 'failure' ? 'error' : 'clock'} />{' '}
									{verified.checks.url ? (
										<a class="jg-link" onClick={() => call('openUrl', { url: verified.checks!.url })}>
											{checksText(verified.checks)}
										</a>
									) : (
										checksText(verified.checks)
									)}
								</div>
							)}
							{single.parents.length > 0 && (
								<div class="meta jg-muted">
									{single.parents.length > 1 ? t('Parents:') : t('Parent:')}{' '}
									{single.parents.map((p) => (
										<a class="jg-link mono" onClick={() => props.onNavigate(p)}>
											{p.slice(0, 8)}{' '}
										</a>
									))}
								</div>
							)}
							<div class="meta containing">
								{containing?.hash !== single.hash ? (
									<span class="jg-muted">{t('Looking for branches…')}</span>
								) : (
									<span class="jg-muted">
										{containing.branches.length === 1
											? t('In {0} branch: {1}', 1, containing.branches[0])
											: t('In {0} branches: {1}', containing.branches.length, (allBranches ? containing.branches : containing.branches.slice(0, 5)).join(', ') || '–')}
										{!allBranches && containing.branches.length > 5 && (
											<>
												{' '}
												<a class="jg-link" onClick={() => setAllBranches(true)}>
													{t('Show All')}
												</a>
											</>
										)}
										{containing.tags.length > 0 && ' · ' + t('Tags: {0}', containing.tags.join(', '))}
									</span>
								)}
							</div>
						</div>
					) : (
						<div class="commit-info">
							{d.commits.map((c) => (
								<div class="multi-row">
									<a class="jg-link mono" onClick={() => props.onNavigate(c.hash)}>
										{c.hash.slice(0, 8)}
									</a>{' '}
									{c.subject} <span class="jg-muted">— {c.author}</span>
								</div>
							))}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function checksText(c: { state: string; total?: number }): string {
	const n = c.total ? ` (${c.total})` : '';
	return c.state === 'success' ? t('Checks passed{0}', n) : c.state === 'failure' ? t('Checks failed{0}', n) : t('Checks running{0}', n);
}
