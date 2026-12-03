import { useEffect, useState } from 'preact/hooks';
import { FileTree, Icon, IconButton, useSplitter } from '../common/components';
import { fullDate } from '../common/format';
import { call, getState, patchState } from '../common/rpc';
import type { Details } from './types';
import { IssueRule, linkIssues } from '../../src/shared/issueLinks';
import type { FileChange } from '../../src/shared/types';
import { plural, t, tx } from '../common/l10n';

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
					<a class="jg-link issue-link" title={p.url} onClick={() => call('openUrl', { url: p.url })}>
						{p.text}
					</a>
				) : (
					hashes(p.text)
				),
			)}
		</>
	);
}

export function DetailsPane(props: { details?: Details; loading: boolean; logId: string; rootName?: string; highlightPath?: string; parentIndex: number; onParentChange: (index: number) => void; onNavigate: (hash: string) => void; onFileSelect?: (file: FileChange | undefined) => void; issueRules?: IssueRule[]; diffPreview?: boolean; onToggleDiffPreview?: () => void }) {
	const [groupByDir, setGroupByDir] = useState<boolean>(getState<{ detailsGroup: boolean }>().detailsGroup ?? true);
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
	return (
		<div class="details-pane">
			<div class="jg-toolbar">
				<span class="details-title">{single ? plural(d.files.length, '{0} file changed', '{0} files changed') : `${plural(d.commits.length, '{0} commit selected', '{0} commits selected')} · ${plural(d.files.length, '{0} file', '{0} files')}`}</span>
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
				<IconButton icon="diff" title={t('Show Diff')} disabled={!selected.length} onClick={() => runOnSelection('changeline.logFile.showDiff')} />
				<IconButton icon="discard" title={t('Revert Selected Changes')} disabled={!selected.length || !single} onClick={() => runOnSelection('changeline.logFile.revertSelectedChanges')} />
				<IconButton icon="history" title={t('History Up to Here')} disabled={selected.length !== 1 || !single} onClick={() => runOnSelection('changeline.logFile.historyUpToHere')} />
				{groupByDir && <IconButton icon="expand-all" title={t('Expand All')} onClick={() => setCollapseAll({ all: false, n: (collapseAll?.n ?? 0) + 1 })} />}
				{groupByDir && <IconButton icon="collapse-all" title={t('Collapse All')} onClick={() => setCollapseAll({ all: true, n: (collapseAll?.n ?? 0) + 1 })} />}
				{props.onToggleDiffPreview && <IconButton icon="diff-single" title={t('Show Diff Preview')} active={props.diffPreview} onClick={props.onToggleDiffPreview} />}
				<IconButton
					icon="list-tree"
					title={t('Group by Directory')}
					active={groupByDir}
					onClick={() => {
						setGroupByDir(!groupByDir);
						patchState({ detailsGroup: !groupByDir });
					}}
				/>
			</div>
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
								files={g.files}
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
				) : (
					<FileTree
						files={d.files}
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
			<div class="jg-splitter-h" onMouseDown={onSplit as any} />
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
		</div>
	);
}

function checksText(c: { state: string; total?: number }): string {
	const n = c.total ? ` (${c.total})` : '';
	return c.state === 'success' ? t('Checks passed{0}', n) : c.state === 'failure' ? t('Checks failed{0}', n) : t('Checks running{0}', n);
}
