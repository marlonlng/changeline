import '../common/base.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { addBlankLine, completeWord, wordAt, wrapBody, wrapTyping } from '../../src/shared/commitMessage';
import { IssueRule, linkIssues } from '../../src/shared/issueLinks';
import { Checkbox, IconButton } from '../common/components';
import { call, on, send } from '../common/rpc';
import { t } from '../common/l10n';
import { mountDialogLayer } from '../common/dialog';

interface Options {
	signOff: boolean;
	runHooks: boolean;
	author: string;
	analyzeCode: boolean;
	checkTodo: boolean;
	reformatCode: boolean;
	optimizeImports: boolean;
	rearrangeCode: boolean;
	cleanupCode: boolean;
	gpgSign: boolean;
	runTests: boolean;
	checksAfterCommit: boolean;
}

interface ViewState {
	message?: string;
	amend: boolean;
	rebaseTarget?: string;
	options: Options;
	summary: string;
	count: number;
	staging: boolean;
	busy: boolean;
	hasRepository: boolean;
	branch?: string;
	operation?: string;
	conflicts: number;
	subjectLimit: number;
	bodyLimit: number;
	showInspections: boolean;
	wrapMargin: number;
	completions: string[];
	issueRules: IssueRule[];
	canGenerate: boolean;
	generating: boolean;
	/** The files to commit, only in the commit dialog. */
	files?: { id: string; path: string; status: string; group: string; included: boolean; toggle: boolean }[];
}

const DIALOG = !!(window as unknown as { __CHANGELINE_INITIAL__?: { dialog?: boolean } }).__CHANGELINE_INITIAL__?.dialog;

interface Popup {
	items: string[];
	index: number;
	start: number;
	x: number;
	y: number;
}

/** Position of the caret inside a textarea, measured with a mirror element of the same style. */
function caretPoint(el: HTMLTextAreaElement, pos: number): { x: number; y: number } {
	const mirror = document.createElement('div');
	const style = getComputedStyle(el);
	for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderLeftWidth', 'boxSizing', 'tabSize'] as const) {
		(mirror.style as any)[p] = style[p];
	}
	mirror.style.position = 'absolute';
	mirror.style.visibility = 'hidden';
	mirror.style.whiteSpace = 'pre-wrap';
	mirror.style.overflowWrap = 'break-word';
	mirror.style.width = `${el.clientWidth}px`;
	mirror.textContent = el.value.slice(0, pos);
	const marker = document.createElement('span');
	marker.textContent = '\u200b';
	mirror.appendChild(marker);
	document.body.appendChild(mirror);
	const rect = el.getBoundingClientRect();
	const point = { x: rect.left + marker.offsetLeft - el.scrollLeft, y: rect.top + marker.offsetTop - el.scrollTop + parseFloat(style.lineHeight || '18') };
	mirror.remove();
	return point;
}

interface Problem {
	text: string;
	fix?: { label: string; apply: (message: string) => string };
}

function inspect(message: string, subjectLimit: number, bodyLimit: number): Problem[] {
	const problems: Problem[] = [];
	const lines = message.split('\n');
	if (subjectLimit > 0 && lines[0].length > subjectLimit) {
		problems.push({ text: t('Subject line is too long: {0} > {1} characters', lines[0].length, subjectLimit) });
	}
	if (lines.length > 1 && lines[1].trim() !== '') {
		problems.push({ text: t('Missing blank line between subject and body'), fix: { label: t('Add Blank Line'), apply: addBlankLine } });
	}
	if (bodyLimit > 0) {
		const long = lines.slice(2).findIndex((l) => l.length > bodyLimit);
		if (long >= 0) {
			problems.push({ text: t('Body line {0} is longer than {1} characters', long + 3, bodyLimit), fix: { label: t('Reformat'), apply: (m) => wrapBody(m, bodyLimit) } });
		}
	}
	return problems;
}

function App() {
	const [st, setSt] = useState<ViewState | null>(null);
	const [message, setMessage] = useState('');
	const [showOptions, setShowOptions] = useState(false);
	const [popup, setPopup] = useState<Popup | null>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const sendTimer = useRef<number | undefined>(undefined);

	useEffect(() => {
		const apply = (s: ViewState) => {
			setSt(s);
			if (s.message !== undefined) {
				setMessage(s.message);
			}
		};
		const offState = on<ViewState>('state', apply);
		const offFocus = on('focus', () => textarea.current?.focus());
		call<ViewState>('ready').then(apply);
		return () => {
			offState();
			offFocus();
		};
	}, []);

	const updateMessage = (m: string) => {
		setMessage(m);
		window.clearTimeout(sendTimer.current);
		sendTimer.current = window.setTimeout(() => send('setMessage', { message: m }), 250);
	};

	const problems = useMemo(() => (st && st.showInspections ? inspect(message, st.subjectLimit, st.bodyLimit) : []), [message, st?.subjectLimit, st?.bodyLimit, st?.showInspections]);
	const issues = useMemo(() => (st?.issueRules.length ? linkIssues(message, st.issueRules).filter((p) => p.url) : []), [message, st?.issueRules]);

	const popupWord = useRef('');
	const closePopup = () => {
		popupWord.current = '\0';
		setPopup(null);
	};

	const openPopup = (el: HTMLTextAreaElement, explicit: boolean) => {
		const caret = el.selectionStart;
		const { start, word } = wordAt(el.value, caret);
		popupWord.current = word;
		const files = st && (explicit || word.length >= 2) ? completeWord(word, st.completions) : [];
		const p = caretPoint(el, start);
		setPopup(files.length ? { items: files, index: 0, start, x: p.x, y: p.y } : null);
		if (explicit || word.length >= 2) {
			call<string[]>('symbols', { word }).then((symbols) => {
				if (popupWord.current !== word || !symbols.length) {
					return;
				}
				setPopup((cur) => {
					const items = [...new Set([...symbols, ...(cur?.items ?? files)])].slice(0, 20);
					return { items, index: 0, start, x: p.x, y: p.y };
				});
			}, () => undefined);
		}
	};

	const accept = (item: string) => {
		const el = textarea.current;
		if (!el || !popup) {
			return;
		}
		const caret = el.selectionStart;
		const next = el.value.slice(0, popup.start) + item + el.value.slice(caret);
		updateMessage(next);
		closePopup();
		requestAnimationFrame(() => {
			el.focus();
			el.selectionStart = el.selectionEnd = popup.start + item.length;
		});
	};

	if (!st) {
		return null;
	}
	if (!st.hasRepository) {
		return <div class="jg-empty">{t('No Git repository')}</div>;
	}
	const canCommit = !st.busy && (st.count > 0 || st.amend || !!st.operation) && message.trim().length > 0;
	const commit = (push: boolean, rebase = false) => {
		if (!canCommit) {
			return;
		}
		window.clearTimeout(sendTimer.current);
		send('setMessage', { message });
		send('commit', { message, amend: st.amend, push, rebase });
	};
	const showRebase = !!st.rebaseTarget && !st.amend && /^(fixup|squash|amend)! /.test(message);
	const setOption = (k: keyof Options, v: unknown) => send('setOptions', { [k]: v });

	const groups = [...new Set((st.files ?? []).map((f) => f.group))];

	return (
		<div class={`commit-view${DIALOG ? ' dialog' : ''}`}>
			{DIALOG && (
				<div class="dialog-files">
					<div class="dialog-files-head">
						<Checkbox
							checked={!!st.files?.length && st.files.every((f) => f.included)}
							indeterminate={!!st.files?.some((f) => f.included) && !st.files.every((f) => f.included)}
							disabled={!st.files?.some((f) => f.toggle)}
							onChange={(v) => st.files?.filter((f) => f.toggle && f.included !== v).forEach((f) => send('toggleFile', { id: f.id, included: v }))}
							label={t('Changes')}
						/>
					</div>
					<div class="dialog-files-list">
						{groups.map((g) => (
							<>
								{groups.length > 1 && <div class="dialog-files-group">{g}</div>}
								{st.files!
									.filter((f) => f.group === g)
									.map((f) => (
										<div class={`jg-row dialog-file${groups.length > 1 ? ' in-group' : ''}`} onDblClick={() => send('showFileDiff', { id: f.id })}>
											<Checkbox checked={f.included} disabled={!f.toggle} onChange={(v) => send('toggleFile', { id: f.id, included: v })} label={<span class={`status-${f.status === '?' ? 'unversioned' : f.status}`}>{f.path}</span>} />
										</div>
									))}
							</>
						))}
						{!st.files?.length && <div class="jg-empty">{t('No changes')}</div>}
					</div>
				</div>
			)}
			{st.operation && (
				<div class="op-banner">
					<span class="codicon codicon-git-merge" />
					<span class="op-text">{st.operation}</span>
					{st.conflicts > 0 && (
						<button class="jg-link" onClick={() => send('resolve')}>
							{t('Resolve conflicts')}
						</button>
					)}
					{st.conflicts === 0 && /Rebasing|Cherry|Revert/.test(st.operation) && (
						<button class="jg-link" onClick={() => send('continue')}>
							{t('Continue')}
						</button>
					)}
					<button class="jg-link" onClick={() => send('abort')}>
						{t('Abort')}
					</button>
				</div>
			)}
			<div class="top-row">
				<Checkbox checked={st.amend} onChange={(v) => send('setAmend', { amend: v })} label={t('Amend')} title={t('Amend the last commit (replace it)')} />
				<IconButton icon="chevron-down" title={t('Amend Specific Commit...')} disabled={st.busy || st.count === 0} onClick={() => send('amendSpecific')} />
				<span class="spacer" />
				{st.canGenerate && <IconButton icon={st.generating ? 'loading' : 'sparkle'} title={t('Generate Commit Message')} disabled={st.generating} onClick={() => send('generate')} />}
				<IconButton icon="history" title={t('Show Commit Message History (⌘M)')} onClick={() => send('history')} />
				<IconButton icon="discard" title={t('Rollback...')} onClick={() => send('rollback')} />
				<IconButton icon="gear" title={t('Commit Options (Ctrl+O)')} active={showOptions} onClick={() => setShowOptions(!showOptions)} />
			</div>
			<textarea
				ref={textarea}
				class={`message jg-code${problems.length ? ' has-problems' : ''}`}
				style={{ '--limit': `${st.subjectLimit}ch` } as any}
				placeholder={st.amend ? t('Commit message (amend)') : t('Commit Message')}
				value={message}
				spellcheck={true}
				onInput={(e) => {
					const el = e.target as HTMLTextAreaElement;
					const wrapped = st.wrapMargin && (e as InputEvent).inputType?.startsWith('insert') ? wrapTyping(el.value, el.selectionStart, st.wrapMargin) : undefined;
					if (wrapped) {
						el.value = wrapped.text;
						el.selectionStart = el.selectionEnd = wrapped.caret;
					}
					updateMessage(el.value);
					if ((e as InputEvent).inputType?.startsWith('insert')) {
						openPopup(el, false);
					} else {
						closePopup();
					}
				}}
				onBlur={() => setTimeout(closePopup, 150)}
				onKeyDown={(e) => {
					if (popup && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key) && !e.metaKey && !e.ctrlKey) {
						e.preventDefault();
						if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
							setPopup({ ...popup, index: (popup.index + (e.key === 'ArrowDown' ? 1 : popup.items.length - 1)) % popup.items.length });
						} else if (e.key === 'Escape') {
							closePopup();
						} else {
							accept(popup.items[popup.index]);
						}
						return;
					}
					if (e.key === ' ' && e.ctrlKey) {
						e.preventDefault();
						openPopup(e.currentTarget as HTMLTextAreaElement, true);
						return;
					}
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						commit(e.altKey || e.shiftKey);
					} else if (e.key.toLowerCase() === 'm' && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						send('history');
					} else if (e.key.toLowerCase() === 'o' && e.ctrlKey && !e.metaKey) {
						e.preventDefault();
						setShowOptions(!showOptions);
					} else if (e.key === 'Escape' && !popup) {
						send(DIALOG ? 'cancel' : 'hideControls');
					}
				}}
			/>
			{popup && (
				<div class="completion jg-menu" style={{ left: `${Math.min(popup.x, window.innerWidth - 220)}px`, top: `${popup.y}px` }}>
					{popup.items.map((item, i) => (
						<div
							class={`item${i === popup.index ? ' active' : ''}`}
							onMouseDown={(e) => {
								e.preventDefault();
								accept(item);
							}}
						>
							<span class={`codicon codicon-${st.completions.includes(item) ? 'file' : 'symbol-class'}`} /> {item}
						</div>
					))}
				</div>
			)}
			{issues.length > 0 && (
				<div class="issue-links">
					{issues.map((p) => (
						<button class="jg-link" title={p.url} onClick={() => send('openUrl', { url: p.url })}>
							<span class="codicon codicon-link-external" /> {p.text}
						</button>
					))}
				</div>
			)}
			{problems.length > 0 && (
				<div class="problems">
					{problems.map((p) => (
						<div class="problem">
							<span class="codicon codicon-warning" /> {p.text}
							{p.fix && (
								<button class="jg-link fix" onClick={() => updateMessage(p.fix!.apply(message))}>
									{p.fix.label}
								</button>
							)}
						</div>
					))}
				</div>
			)}
			{showOptions && (
				<div class="options">
					<div class="options-title">{t('Commit Options')}</div>
					<label class="field">
						<span>{t('Author:')}</span>
						<input type="text" placeholder={t('Name <email>')} value={st.options.author} onChange={(e) => setOption('author', (e.target as HTMLInputElement).value)} />
					</label>
					<Checkbox checked={st.options.signOff} onChange={(v) => setOption('signOff', v)} label={t('Sign-off commit')} />
					<Checkbox checked={st.options.runHooks} onChange={(v) => setOption('runHooks', v)} label={t('Run Git hooks')} />
					<Checkbox checked={st.options.gpgSign} onChange={(v) => setOption('gpgSign', v)} label={t('Sign commit with GPG key')} />
					<div class="options-title">{t('Before Commit')}</div>
					<Checkbox checked={st.options.reformatCode} onChange={(v) => setOption('reformatCode', v)} label={t('Reformat code')} />
					<Checkbox checked={st.options.rearrangeCode} onChange={(v) => setOption('rearrangeCode', v)} label={t('Rearrange code')} />
					<Checkbox checked={st.options.optimizeImports} onChange={(v) => setOption('optimizeImports', v)} label={t('Optimize imports')} />
					<Checkbox checked={st.options.cleanupCode} onChange={(v) => setOption('cleanupCode', v)} label={t('Cleanup (fix all)')} />
					<Checkbox checked={st.options.analyzeCode} onChange={(v) => setOption('analyzeCode', v)} label={t('Analyze code (problems in changed files)')} />
					<Checkbox checked={st.options.checkTodo} onChange={(v) => setOption('checkTodo', v)} label={t('Check TODO')} />
					<Checkbox checked={st.options.runTests} onChange={(v) => setOption('runTests', v)} label={t('Run tests (VS Code task)')} />
					<Checkbox checked={st.options.checksAfterCommit} onChange={(v) => setOption('checksAfterCommit', v)} label={t('Run advanced checks after a commit is done')} />
				</div>
			)}
			<div class="footer">
				<div class="buttons">
					<button class="jg-btn primary" disabled={!canCommit} onClick={() => commit(false)} title={t('Commit (⌘↩)')}>
						{st.busy ? t('Committing…') : st.amend ? t('Amend Commit') : t('Commit')}
					</button>
					<button class="jg-btn" disabled={!canCommit} onClick={() => commit(true)} title={t('Commit and Push (⌥⌘↩)')}>
						{st.amend ? t('Amend and Push…') : t('Commit and Push…')}
					</button>
					{showRebase && (
						<button class="jg-btn" disabled={!canCommit} onClick={() => commit(false, true)} title={t('Commit, then fold the commit into {0} with an autosquash rebase', st.rebaseTarget!)}>
							{t('Commit and Rebase')}
						</button>
					)}
				</div>
				{DIALOG && (
					<div class="buttons">
						<button class="jg-btn" onClick={() => send('cancel')}>
							{t('Cancel')}
						</button>
					</div>
				)}
				<div class="summary jg-muted" title={st.branch ? t('Branch: {0}', st.branch) : undefined}>
					{st.summary}
					{st.branch && <span class="branch"> · {st.branch}</span>}
				</div>
			</div>
		</div>
	);
}

render(<App />, document.getElementById('app')!);
mountDialogLayer();
