import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CommitFile, Repository } from './git/repository';
import { hostFetch } from './hosting/http';
import { services } from './services';
import { workingChunks } from './chunks';
import { commentStyle, inScope, updateCopyright } from './shared/copyright';
import { changedDependencies, Dependency, findMaliciousPackages, manifestEcosystem, parseDependencies } from './shared/dependencies';
import { applyLines, chunkKey, chunkLineKey, DiffChunk, diffLines, isBinary, splitLines } from './shared/diff';
import { config, pathKey, plural, showError } from './util';
import type { ChangesView, FileNode } from './views/changesView';
import { showDialog } from './webviews/dialogPanel';
import { matchBranch } from './shared/branchPattern';
import { protectedBranches, pushWithProgress } from './webviews/pushPanel';

export interface CommitOptions {
	signOff: boolean;
	runHooks: boolean;
	author: string;
	analyzeCode: boolean;
	checkTodo: boolean;
	cleanupWhitespace: boolean;
	reformatCode: boolean;
	optimizeImports: boolean;
	rearrangeCode: boolean;
	cleanupCode: boolean;
	gpgSign: boolean;
	runTests: boolean;
	checksAfterCommit: boolean;
	updateCopyright: boolean;
	checkMaliciousDependencies: boolean;
}

export interface CommitRequest {
	message: string;
	amend: boolean;
	push: boolean;
	options: CommitOptions;
	/** "Commit and Rebase" after Fixup / Squash Into: folds the new commit into its target with an autosquash rebase. */
	rebase?: boolean;
}

const HISTORY_KEY = 'changeline.commitMessageHistory';
const DRAFT_KEY = 'changeline.commitMessageDraft';

export class CommitController implements vscode.Disposable {
	private _message: string;
	private _amend = false;
	private amendedFrom?: string;
	private rebaseTarget?: { repo: Repository; hash: string };
	private _amendTarget?: { repo: Repository; hash: string; subject: string };
	private readonly onDidChangeEmitter = new vscode.EventEmitter<{ message?: boolean }>();
	readonly onDidChange = this.onDidChangeEmitter.event;
	private readonly onDidCommitEmitter = new vscode.EventEmitter<void>();
	/** Fired after a successful commit. */
	readonly onDidCommit = this.onDidCommitEmitter.event;
	busy = false;

	constructor(private readonly view: ChangesView) {
		this._message = services().context.workspaceState.get<string>(DRAFT_KEY, '');
		const cl = services().changelists;
		let lastActive = cl.active.id;
		this.subscription = cl.onDidChange(() => {
			if (cl.active.id === lastActive) {
				return;
			}
			const previous = cl.get(lastActive);
			lastActive = cl.active.id;
			const draft = this._message.trim();
			if (previous && draft !== (previous.comment ?? '').trim()) {
				cl.edit(previous.id, previous.name, draft || undefined);
			}
			this.setMessage(messageForList(cl.active));
		});
	}

	private subscription: vscode.Disposable;

	/** Prefills the message from git's commit.template, like JetBrains IDEs do. */
	async loadTemplate(replace = false): Promise<void> {
		const repo = services().repos.current();
		const file = repo && (await repo.getConfig('commit.template'));
		if (!repo || !file) {
			return;
		}
		const resolved = file.startsWith('~') ? path.join(os.homedir(), file.slice(1)) : path.isAbsolute(file) ? file : path.join(repo.root, file);
		try {
			const text = (await fs.promises.readFile(resolved, 'utf8')).replace(/^#.*$\n?/gm, '').trimEnd();
			if (text && (replace || !this._message)) {
				this.setMessage(text);
			}
		} catch {
		}
	}

	get message(): string {
		return this._message;
	}

	setMessage(message: string, fromView = false): void {
		this._message = message;
		void services().context.workspaceState.update(DRAFT_KEY, message);
		this.onDidChangeEmitter.fire({ message: !fromView });
	}

	get amend(): boolean {
		return this._amend;
	}

	/** The commit chosen with Fixup / Squash Into in the log, while the message still starts with "fixup!" or "squash!". */
	get pendingRebase(): { repo: Repository; hash: string } | undefined {
		return this.rebaseTarget && /^(fixup|squash|amend)! /.test(this._message) ? this.rebaseTarget : undefined;
	}

	setRebaseTarget(repo: Repository, hash: string): void {
		this.rebaseTarget = { repo, hash };
		this.onDidChangeEmitter.fire({});
	}

	/** The earlier commit chosen in the "last commit" chooser next to Amend; undefined for the last commit. */
	get amendTarget(): { repo: Repository; hash: string; subject: string } | undefined {
		return this._amend ? this._amendTarget : undefined;
	}

	/** Chooses the commit that Amend changes, like the chooser next to JetBrains' Amend checkbox; its message is loaded for editing. */
	async setAmendTarget(repo: Repository, hash: string): Promise<void> {
		const target = await repo.getCommit(hash);
		const editable = !this._message.trim() || this._message === this.amendedFrom;
		this._amendTarget = target.hash === repo.state.head ? undefined : { repo, hash: target.hash, subject: target.subject };
		this._amend = true;
		if (editable) {
			this.amendedFrom = target.body;
			this.setMessage(target.body);
		}
		this.onDidChangeEmitter.fire({});
	}

	async setAmend(amend: boolean): Promise<void> {
		this._amend = amend;
		if (!amend) {
			this._amendTarget = undefined;
		}
		if (amend && !this._message.trim()) {
			const repo = this.targetRepositories()[0] ?? services().repos.current();
			if (repo && repo.state.head) {
				try {
					const c = await repo.getCommit('HEAD');
					this.amendedFrom = c.body;
					this.setMessage(c.body);
				} catch {
				}
			}
		} else if (!amend && this.amendedFrom !== undefined && this._message === this.amendedFrom) {
			this.setMessage('');
			this.amendedFrom = undefined;
		}
		this.onDidChangeEmitter.fire({});
	}

	get options(): CommitOptions {
		const st = services().context.workspaceState;
		return {
			signOff: st.get('changeline.commit.signOff', config('commit.signOff', false)),
			runHooks: st.get('changeline.commit.runHooks', config('commit.runHooks', true)),
			author: st.get('changeline.commit.author', ''),
			analyzeCode: st.get('changeline.commit.analyzeCode', config('commit.analyzeCode', false)),
			checkTodo: st.get('changeline.commit.checkTodo', config('commit.checkTodo', true)),
			cleanupWhitespace: st.get('changeline.commit.cleanupWhitespace', false),
			reformatCode: st.get('changeline.commit.reformatCode', config('commit.reformatCode', false)),
			optimizeImports: st.get('changeline.commit.optimizeImports', config('commit.optimizeImports', false)),
			rearrangeCode: st.get('changeline.commit.rearrangeCode', false),
			cleanupCode: st.get('changeline.commit.cleanupCode', false),
			gpgSign: st.get('changeline.commit.gpgSign', false),
			runTests: st.get('changeline.commit.runTests', false),
			checksAfterCommit: st.get('changeline.commit.checksAfterCommit', config('commit.checksAfterCommit', true)),
			updateCopyright: st.get('changeline.commit.updateCopyright', config('commit.updateCopyright', false)),
			checkMaliciousDependencies: st.get('changeline.commit.checkMaliciousDependencies', config('commit.checkMaliciousDependencies', true)),
		};
	}

	async setOptions(o: Partial<CommitOptions>): Promise<void> {
		const st = services().context.workspaceState;
		for (const [k, v] of Object.entries(o)) {
			await st.update(`changeline.commit.${k}`, v);
		}
		this.onDidChangeEmitter.fire({});
	}

	/** Repositories that would receive a commit right now. */
	targetRepositories(): Repository[] {
		const repos = new Set<Repository>();
		if (this.view.stagingMode) {
			for (const r of services().repos.repositories) {
				if (r.state.staged.length) {
					repos.add(r);
				}
			}
		} else {
			for (const f of this.view.includedFiles()) {
				repos.add(f.repo);
			}
		}
		return [...repos];
	}

	summary(): { text: string; count: number; total: number } {
		if (this.view.stagingMode) {
			const staged = services().repos.repositories.reduce((n, r) => n + r.state.staged.length, 0);
			const total = services().repos.repositories.reduce((n, r) => n + r.state.unstaged.length + r.state.staged.length + r.state.untracked.length, 0);
			return { text: staged ? plural(staged, '{0} file staged', '{0} files staged') : vscode.l10n.t('Nothing staged'), count: staged, total };
		}
		const included = this.view.includedFiles();
		const total = new Set(this.view.allFiles().filter((f) => f.group === 'changelist' || f.group === 'unversioned').map((f) => f.abs)).size;
		const added = included.filter((f) => f.change.status === 'A' || f.change.status === '?').length;
		const deleted = included.filter((f) => f.change.status === 'D').length;
		const modified = included.length - added - deleted;
		const parts: string[] = [];
		if (modified) {
			parts.push(vscode.l10n.t('{0} modified', modified));
		}
		if (added) {
			parts.push(vscode.l10n.t('{0} added', added));
		}
		if (deleted) {
			parts.push(vscode.l10n.t('{0} deleted', deleted));
		}
		return { text: included.length ? parts.join(', ') : total ? vscode.l10n.t('No files selected') : vscode.l10n.t('No changes'), count: included.length, total };
	}

	messageHistory(): string[] {
		return services().context.globalState.get<string[]>(HISTORY_KEY, []);
	}

	private async remember(message: string): Promise<void> {
		const history = this.messageHistory().filter((m) => m !== message);
		history.unshift(message);
		await services().context.globalState.update(HISTORY_KEY, history.slice(0, 40));
	}

	async showMessageHistory(): Promise<void> {
		const history = this.messageHistory();
		if (!history.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No recent commit messages.'));
			return;
		}
		const pick = await vscode.window.showQuickPick(
			history.map((m) => ({ label: m.split('\n')[0], detail: m.includes('\n') ? m.split('\n').slice(1).join(' ').trim().slice(0, 200) : undefined, message: m })),
			{ placeHolder: vscode.l10n.t('Choose Message'), matchOnDetail: true },
		);
		if (pick) {
			this.setMessage(pick.message);
		}
	}

	async commit(req: CommitRequest): Promise<boolean> {
		if (this.busy) {
			return false;
		}
		const target = req.amend ? this.amendTarget : undefined;
		if (target) {
			return this.amendSpecific(target.repo, target.hash, req.message);
		}
		const message = req.message.trim() ? req.message.replace(/\s+$/, '') + '\n' : '';
		const rebase = req.rebase && this.rebaseTarget && /^(fixup|squash|amend)! /.test(message) ? this.rebaseTarget : undefined;
		if (!message.trim()) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Specify a commit message.'), { modal: false });
			return false;
		}
		const s = services();
		const staging = this.view.stagingMode;
		let repos: Repository[];
		let filesByRepo = new Map<Repository, FileNode[]>();
		if (staging) {
			repos = req.amend ? this.amendTargets() : this.targetRepositories();
			if (!repos.length && !req.amend && config('commit.commitAllWhenNothingStaged', false)) {
				for (const r of s.repos.repositories.filter((x) => x.state.unstaged.some((c) => c.status !== '?'))) {
					await r.run(['add', '-u']);
					await r.refresh();
				}
				repos = this.targetRepositories();
			}
		} else {
			filesByRepo = groupByRepo(this.view.includedFiles());
			repos = [...filesByRepo.keys()];
			if (req.amend && !repos.length) {
				repos = this.amendTargets();
			}
		}
		if (!repos.length) {
			void vscode.window.showWarningMessage(staging ? vscode.l10n.t('No changes staged for commit.') : vscode.l10n.t('No changes selected for commit.'));
			return false;
		}
		const unresolved = repos.filter((r) => r.state.conflicts.length);
		if (unresolved.length) {
			const choice = await vscode.window.showWarningMessage(vscode.l10n.t('Unresolved merge conflicts must be resolved before committing.'), vscode.l10n.t('Resolve...'));
			if (choice) {
				void vscode.commands.executeCommand('changeline.resolveConflicts');
			}
			return false;
		}

		for (const repo of repos) {
			if (!(await ensureUser(repo))) {
				return false;
			}
		}

		const warnState = config('commit.warnInDetachedHeadOrRebase', true);
		const rebasing = warnState ? repos.filter((r) => r.state.operation === 'rebase') : [];
		if (rebasing.length) {
			const choice = await vscode.window.showWarningMessage(
				vscode.l10n.t('{0} is being rebased. The commit is added to the branch that is being rebased.', rebasing.map((r) => r.name).join(', ')),
				{ modal: true },
				vscode.l10n.t('Commit'),
			);
			if (choice !== vscode.l10n.t('Commit')) {
				return false;
			}
		}
		const detached = warnState ? repos.filter((r) => r.state.detached && r.state.operation === 'none') : [];
		if (detached.length) {
			const choice = await vscode.window.showWarningMessage(
				vscode.l10n.t(
					detached.length === 1
						? '{0} is in detached HEAD state. The commit will not belong to any branch and may be lost after the next checkout.'
						: '{0} are in detached HEAD state. The commit will not belong to any branch and may be lost after the next checkout.',
					detached.map((r) => r.name).join(', '),
				),
				{ modal: true },
				vscode.l10n.t('Commit'),
				vscode.l10n.t('Create Branch...'),
			);
			if (choice === vscode.l10n.t('Create Branch...')) {
				await vscode.commands.executeCommand('changeline.newBranch', detached[0]);
				return false;
			}
			if (choice !== vscode.l10n.t('Commit')) {
				return false;
			}
		}

		this.busy = true;
		this.onDidChangeEmitter.fire({});
		try {
			await this.prepareFiles([...filesByRepo.values()].flat(), req.options);
			await this.saveDocuments([...filesByRepo.values()].flat());
			if (!(await this.checkLineSeparators(repos, [...filesByRepo.values()].flat()))) {
				return false;
			}
			if (!(await this.checkFiles([...filesByRepo.values()].flat()))) {
				return false;
			}
			if (req.options.checkMaliciousDependencies && !(await this.checkDependencies([...filesByRepo.values()].flat()))) {
				return false;
			}
			const after = req.options.checksAfterCommit && !req.push && (req.options.runTests || req.options.analyzeCode || req.options.checkTodo);
			if (!(await this.runChecks([...filesByRepo.values()].flat(), after ? { ...req.options, runTests: false, analyzeCode: false, checkTodo: false } : req.options))) {
				return false;
			}
			const bases = new Map(repos.map((r) => [r, r.state.head]));
			const committed: { repo: Repository; count: number }[] = [];
			for (const repo of repos) {
				const files = filesByRepo.get(repo) ?? [];
				const params = {
					message,
					amend: req.amend,
					signOff: req.options.signOff,
					noVerify: !req.options.runHooks,
					author: req.options.author.trim() || undefined,
					gpgSign: req.options.gpgSign,
				};
				if (staging) {
					await repo.commit(params);
					committed.push({ repo, count: repo.state.staged.length });
				} else {
					const commitFiles = await this.toCommitFiles(repo, files);
					await repo.commit({ ...params, files: commitFiles, useRealIndex: repo.state.operation !== 'none' });
					committed.push({ repo, count: commitFiles.length });
				}
			}
			await this.remember(message.trim());
			this.amendedFrom = undefined;
			this._amend = false;
			this._amendTarget = undefined;
			const cl = services().changelists;
			const active = cl.active;
			if (config('commit.clearInitialMessage', false)) {
				this.setMessage('');
				if (active.comment) {
					cl.edit(active.id, active.name, undefined);
				}
			} else {
				cl.edit(active.id, active.name, message.trim());
				this.setMessage(message.trim());
				await this.loadTemplate(true);
			}
			const subject = message.split('\n')[0];
			const count = committed.reduce((n, c) => n + c.count, 0);
			const editLabel = vscode.l10n.t('Edit Commit Message');
			const single = committed.length === 1 ? { repo: committed[0].repo, hash: await committed[0].repo.revParse('HEAD') } : undefined;
			void Promise.resolve(vscode.window.showInformationMessage(vscode.l10n.t(count === 1 ? '{0} file committed: {1}' : '{0} files committed: {1}', count, subject), ...(single?.hash ? [editLabel] : []))).then(async (choice) => {
				if (choice === editLabel && single?.hash) {
					const { editCommitMessage } = await import('./commands/history');
					await editCommitMessage(single.repo, single.hash);
				}
			});
			this.rebaseTarget = undefined;
			if (rebase) {
				await this.autosquash(rebase.repo, await rebase.repo.getCommit(rebase.hash));
			}
			const tool = config<string>('commit.afterCommitTask', '');
			if (tool) {
				this.afterCommitTool = this.runTool(tool);
			}
			if (after) {
				this.postCommitChecks = this.runChecksAfterCommit([...filesByRepo.values()].flat(), req.options, subject, bases);
			}
			await this.cleanupChangelists();
			this.onDidCommitEmitter.fire();
			if (req.push && !(committed.length === 1 && (await pushWithoutDialog(committed[0].repo)))) {
				await vscode.commands.executeCommand('changeline.push', committed.length === 1 ? committed[0].repo : undefined);
			}
			return true;
		} catch (e) {
			await showError(e, vscode.l10n.t('Commit failed'));
			return false;
		} finally {
			this.busy = false;
			this.onDidChangeEmitter.fire({});
		}
	}

	private amendTargets(): Repository[] {
		const r = services().repos.current();
		return r ? [r] : [];
	}

	/** Builds the commit file list; files with excluded chunks get partial content. */
	async toCommitFiles(repo: Repository, files: FileNode[]): Promise<CommitFile[]> {
		const cl = services().changelists;
		const result: CommitFile[] = [];
		for (const f of files) {
			const c = f.change;
			const excluded = cl.getExcludedChunks(f.abs);
			if ((excluded.size || cl.hasPartialLists(f.abs)) && c.status === 'M') {
				const fc = await workingChunks(repo, c.path);
				if (fc) {
					const take = (chunk: DiffChunk) => {
						const key = chunkKey(chunk, fc.oldLines, fc.newLines);
						return cl.isPartIncluded(f.abs, cl.chunkListOf(f.abs, key)) && !excluded.has(key);
					};
					const lineExcluded = (chunk: DiffChunk, side: '-' | '+', offset: number) => excluded.has(chunkLineKey(chunkKey(chunk, fc.oldLines, fc.newLines), side, offset));
					const someLine = (chunk: DiffChunk) => {
						for (let k = 0; k < chunk.oldEnd - chunk.oldStart; k++) {
							if (!lineExcluded(chunk, '-', k)) {
								return true;
							}
						}
						for (let k = 0; k < chunk.newEnd - chunk.newStart; k++) {
							if (!lineExcluded(chunk, '+', k)) {
								return true;
							}
						}
						return false;
					};
					if (!fc.chunks.some((chunk) => take(chunk) && someLine(chunk))) {
						continue;
					}
					const content = applyLines(fc.oldLines, fc.newLines, fc.chunks, take, lineExcluded);
					result.push({ path: c.path, origPath: c.origPath, status: c.status, content });
					continue;
				}
			}
			result.push({ path: c.path, origPath: c.origPath, status: c.status === '?' ? 'A' : c.status });
		}
		return result;
	}

	/** "Update copyright", "Reformat code", "Rearrange code", "Optimize imports" and "Cleanup" before commit, for fully included text files. */
	private async prepareFiles(files: FileNode[], options: CommitOptions): Promise<void> {
		if (!options.reformatCode && !options.optimizeImports && !options.cleanupCode && !options.rearrangeCode && !options.updateCopyright) {
			return;
		}
		const notice = options.updateCopyright ? config<string>('commit.copyrightNotice', '') : '';
		if (options.updateCopyright && !notice.trim()) {
			const open = vscode.l10n.t('Open Settings');
			void vscode.window.showWarningMessage(vscode.l10n.t('Update copyright is on, but no copyright notice is configured.'), open).then((c) => c === open && vscode.commands.executeCommand('workbench.action.openSettings', 'changeline.commit.copyrightNotice'));
		}
		const cl = services().changelists;
		for (const f of files) {
			if (f.change.status === 'D' || cl.getExcludedChunks(f.abs).size) {
				continue;
			}
			const uri = vscode.Uri.file(f.abs);
			let doc: vscode.TextDocument;
			try {
				doc = await vscode.workspace.openTextDocument(uri);
			} catch {
				continue;
			}
			const sourceAction = async (kind: vscode.CodeActionKind) => {
				const range = new vscode.Range(0, 0, doc.lineCount, 0);
				const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', uri, range, kind.value);
				const action = actions?.find((a) => a.kind && kind.contains(a.kind));
				if (action?.edit) {
					await vscode.workspace.applyEdit(action.edit);
				} else if (action?.command) {
					await vscode.commands.executeCommand(action.command.command, ...(action.command.arguments ?? []));
				}
			};
			if (notice.trim() && commentStyle(f.change.path) && inScope(f.change.path, config('commit.copyrightScope', ''))) {
				const text = doc.getText();
				const next = updateCopyright(text, f.change.path, notice, new Date().getFullYear());
				if (next !== text) {
					const we = new vscode.WorkspaceEdit();
					we.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), next);
					await vscode.workspace.applyEdit(we);
				}
			}
			if (options.cleanupCode) {
				await sourceAction(vscode.CodeActionKind.SourceFixAll);
			}
			if (options.rearrangeCode) {
				await sourceAction(vscode.CodeActionKind.Empty.append(config('commit.rearrangeCodeAction', 'source.sortMembers')));
			}
			if (options.optimizeImports) {
				await sourceAction(vscode.CodeActionKind.SourceOrganizeImports);
			}
			if (options.reformatCode) {
				const editorConfig = vscode.workspace.getConfiguration('editor', uri);
				const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', uri, {
					tabSize: editorConfig.get<number>('tabSize', 4),
					insertSpaces: editorConfig.get<boolean>('insertSpaces', true),
				});
				if (edits?.length) {
					const we = new vscode.WorkspaceEdit();
					we.set(uri, edits);
					await vscode.workspace.applyEdit(we);
				}
			}
			if (doc.isDirty) {
				await doc.save();
			}
		}
	}

	/** JetBrains warns on Windows when CRLF line separators are about to be committed. */
	private async checkLineSeparators(repos: Repository[], files: FileNode[]): Promise<boolean> {
		if (!(config<boolean | null>('commit.warnAboutCrlf', true) ?? true)) {
			return true;
		}
		const recommended = process.platform === 'win32' ? 'true' : 'input';
		for (const repo of repos) {
			const autocrlf = (await repo.getConfig('core.autocrlf'))?.toLowerCase();
			if (autocrlf === 'true' || autocrlf === 'input') {
				continue;
			}
			const candidates: string[] = [];
			for (const f of files.filter((x) => x.repo === repo && x.change.status !== 'D')) {
				const buf = await repo.readWorkingFile(f.change.path);
				if (buf && !isBinary(buf) && buf.includes('\r\n')) {
					candidates.push(f.change.path);
				}
			}
			const crlf = candidates.length ? await withoutTextAttribute(repo, candidates) : [];
			if (!crlf.length) {
				continue;
			}
			const fix = vscode.l10n.t('Fix and Commit');
			const asIs = vscode.l10n.t('Commit As Is');
			const never = vscode.l10n.t("Don't Warn Again");
			const choice = await vscode.window.showWarningMessage(
				vscode.l10n.t('You are about to commit CRLF line separators to {0}:\n{1}{2}\n\nIt is recommended to set core.autocrlf to {3} so line separators are converted on commit.', repo.name, crlf.slice(0, 8).join('\n'), crlf.length > 8 ? '\n…' : '', recommended),
				{ modal: true },
				fix,
				asIs,
				never,
			);
			if (choice === fix) {
				await repo.git.exec(repo.root, ['config', '--global', 'core.autocrlf', recommended], { log: true });
			} else if (choice === never) {
				await vscode.workspace.getConfiguration('changeline').update('commit.warnAboutCrlf', false, vscode.ConfigurationTarget.Global);
			} else if (choice !== asIs) {
				return false;
			}
		}
		return true;
	}

	/**
	 * Git settings "Warn when committing files larger than [50] MB" and "Warn when committing files with names that
	 * might cause issues on other systems" (not checked on Windows, where such files cannot exist).
	 */
	private async checkFiles(files: FileNode[]): Promise<boolean> {
		const limit = config('commit.largeFileLimit', 50);
		const large: string[] = [];
		const badNames: string[] = [];
		for (const f of files.filter((x) => x.change.status !== 'D')) {
			if (limit > 0) {
				const size = await fs.promises.stat(f.abs).then((st) => st.size, () => 0);
				if (size > limit * 1024 * 1024) {
					large.push(`${f.change.path} (${(size / 1024 / 1024).toFixed(1)} MB)`);
				}
			}
			if (process.platform !== 'win32' && config('commit.warnAboutBadFileNames', true) && problematicFileName(f.change.path)) {
				badNames.push(f.change.path);
			}
		}
		const ask = async (message: string, names: string[]) => {
			const commit = vscode.l10n.t('Commit Anyway');
			return (await vscode.window.showWarningMessage(`${message}\n${names.slice(0, 10).join('\n')}${names.length > 10 ? '\n…' : ''}`, { modal: true }, commit)) === commit;
		};
		if (large.length && !(await ask(vscode.l10n.t('These files are larger than {0} MB:', limit), large))) {
			return false;
		}
		if (badNames.length && !(await ask(vscode.l10n.t('These file names might cause issues on other systems (Windows):'), badNames))) {
			return false;
		}
		return true;
	}

	private async saveDocuments(files: FileNode[]): Promise<void> {
		const paths = new Set(files.map((f) => pathKey(f.abs)));
		for (const doc of vscode.workspace.textDocuments) {
			if (doc.isDirty && doc.uri.scheme === 'file' && (paths.has(pathKey(doc.uri.fsPath)) || this.view.stagingMode)) {
				await doc.save();
			}
		}
	}

	/** Checks running after the last commit (JetBrains: "Run advanced checks after a commit is done"); tests can await them. */
	postCommitChecks: Promise<string[]> = Promise.resolve([]);

	/** Runs tests, code analysis and Check TODO after the commit in the background and reports problems without blocking the commit. */
	private async runChecksAfterCommit(files: FileNode[], options: CommitOptions, subject: string, bases: Map<Repository, string | undefined>): Promise<string[]> {
		return vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Running commit checks...') }, async () => {
			const problems: string[] = [];
			if (options.checkTodo) {
				const todos = await this.findTodos(files, (repo) => ({ from: bases.get(repo), to: 'HEAD' }));
				if (todos.length) {
					problems.push(plural(todos.length, '{0} new TODO item was committed:', '{0} new TODO items were committed:') + ` ${todos.slice(0, 10).join(', ')}${todos.length > 10 ? ', …' : ''}`);
				}
			}
			if (options.runTests) {
				const result = await this.testTask();
				if (result && result.exitCode !== 0) {
					problems.push(vscode.l10n.t('Tests failed ("{0}" exited with code {1}).', result.label, result.exitCode ?? '?'));
				}
			}
			if (options.analyzeCode) {
				const { errors, warnings } = this.diagnostics(files);
				if (errors || warnings) {
					problems.push(vscode.l10n.t('Code analysis found {0} and {1} in the files to commit.', plural(errors, '{0} error', '{0} errors'), plural(warnings, '{0} warning', '{0} warnings')));
				}
			}
			if (problems.length) {
				void vscode.window.showWarningMessage(vscode.l10n.t('Commit checks failed for "{0}": {1}', subject, problems.join(' ')), vscode.l10n.t('Show Problems')).then((choice) => {
					if (choice) {
						void vscode.commands.executeCommand('workbench.actions.view.problems');
					}
				});
			} else {
				vscode.window.setStatusBarMessage(vscode.l10n.t('Commit checks passed'), 5000);
			}
			return problems;
		});
	}

	/**
	 * JetBrains' Run Commit Checks: the advanced commit checks (TODO, tests, code analysis) on the changes to commit,
	 * without committing. Returns the problems found.
	 */
	async runCommitChecks(): Promise<string[]> {
		const files = this.view.stagingMode ? this.view.allFiles().filter((f) => f.group === 'staged') : this.view.includedFiles();
		if (!files.length) {
			void vscode.window.showWarningMessage(this.view.stagingMode ? vscode.l10n.t('No changes staged for commit.') : vscode.l10n.t('No changes selected for commit.'));
			return [];
		}
		const options = this.options;
		if (!options.checkTodo && !options.runTests && !options.analyzeCode) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No advanced commit checks are turned on in the commit options.'));
			return [];
		}
		return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Running commit checks...') }, async () => {
			const problems: string[] = [];
			if (options.checkTodo) {
				const todos = await this.findTodos(files);
				if (todos.length) {
					problems.push(plural(todos.length, '{0} new TODO item found:', '{0} new TODO items found:') + ` ${todos.slice(0, 10).join(', ')}${todos.length > 10 ? ', …' : ''}`);
				}
			}
			if (options.runTests) {
				const result = await this.testTask();
				if (result && result.exitCode !== 0) {
					problems.push(vscode.l10n.t('Tests failed ("{0}" exited with code {1}).', result.label, result.exitCode ?? '?'));
				}
			}
			if (options.analyzeCode) {
				const { errors, warnings } = this.diagnostics(files);
				if (errors || warnings) {
					problems.push(vscode.l10n.t('Code analysis found {0} and {1} in the files to commit.', plural(errors, '{0} error', '{0} errors'), plural(warnings, '{0} warning', '{0} warnings')));
				}
			}
			if (problems.length) {
				void vscode.window.showWarningMessage(vscode.l10n.t('Commit checks found problems: {0}', problems.join(' ')), vscode.l10n.t('Show Problems')).then((choice) => {
					if (choice) {
						void vscode.commands.executeCommand('workbench.actions.view.problems');
					}
				});
			} else {
				void vscode.window.showInformationMessage(vscode.l10n.t('Commit checks passed'));
			}
			return problems;
		});
	}

	private diagnostics(files: FileNode[]): { errors: number; warnings: number } {
		let errors = 0;
		let warnings = 0;
		for (const f of files) {
			for (const d of vscode.languages.getDiagnostics(vscode.Uri.file(f.abs))) {
				if (d.severity === vscode.DiagnosticSeverity.Error) {
					errors++;
				} else if (d.severity === vscode.DiagnosticSeverity.Warning) {
					warnings++;
				}
			}
		}
		return { errors, warnings };
	}

	/** "Run Tests" before commit: runs a VS Code task and asks to continue when it fails. */
	private async runTestTask(): Promise<boolean> {
		const result = await this.testTask();
		if (!result) {
			return false;
		}
		if (result.exitCode === 0) {
			return true;
		}
		const choice = await vscode.window.showWarningMessage(vscode.l10n.t('Tests failed ("{0}" exited with code {1}).', result.label, result.exitCode ?? '?'), { modal: true }, vscode.l10n.t('Commit Anyway'));
		return choice === vscode.l10n.t('Commit Anyway');
	}

	/** The "Run tool" of the commit options after the last commit, for tests. */
	afterCommitTool?: Promise<number | undefined>;

	/** JetBrains' "Run tool" after commit: a VS Code task by its label (`changeline.commit.afterCommitTask`). */
	private async runTool(label: string): Promise<number | undefined> {
		const task = (await vscode.tasks.fetchTasks()).find((t) => t.name === label || `${t.source}: ${t.name}` === label);
		if (!task) {
			void vscode.window.showWarningMessage(vscode.l10n.t('The task "{0}" to run after the commit was not found.', label));
			return undefined;
		}
		const execution = await vscode.tasks.executeTask(task);
		return new Promise<number | undefined>((resolve) => {
			const sub = vscode.tasks.onDidEndTaskProcess((e) => {
				if (e.execution === execution) {
					sub.dispose();
					resolve(e.exitCode);
				}
			});
		});
	}

	/** JetBrains' "Choose configuration" of the Run tests check: picks the VS Code task that runs the tests (`changeline.commit.testTask`). */
	async chooseTestTask(tasks?: vscode.Task[]): Promise<string | undefined> {
		const all = tasks ?? (await vscode.tasks.fetchTasks());
		const current = config<string>('commit.testTask', '');
		const pick = await vscode.window.showQuickPick(
			all.map((t) => ({ label: t.name, description: t.source, picked: t.name === current })),
			{ title: vscode.l10n.t('Run Tests before Commit'), placeHolder: vscode.l10n.t('Select the task that runs your tests (saved in changeline.commit.testTask)') },
		);
		if (!pick) {
			return undefined;
		}
		await vscode.workspace.getConfiguration('changeline').update('commit.testTask', pick.label, vscode.ConfigurationTarget.Workspace);
		this.onDidChangeEmitter.fire({});
		return pick.label;
	}

	/** The Configure link of Check TODO: edits the TODO filter (`changeline.commit.todoPattern`). */
	async configureTodoFilter(): Promise<string | undefined> {
		const pattern = await vscode.window.showInputBox({
			title: vscode.l10n.t('TODO Filter'),
			prompt: vscode.l10n.t('Regular expression of the TODO items Check TODO looks for (case-insensitive)'),
			value: config('commit.todoPattern', '\\b(TODO|FIXME)\\b'),
			validateInput: (v) => {
				try {
					new RegExp(v);
					return v.trim() ? undefined : vscode.l10n.t('Enter a regular expression');
				} catch {
					return vscode.l10n.t('Invalid regular expression');
				}
			},
		});
		if (pattern === undefined) {
			return undefined;
		}
		await vscode.workspace.getConfiguration('changeline').update('commit.todoPattern', pattern, vscode.ConfigurationTarget.Global);
		this.onDidChangeEmitter.fire({});
		return pattern;
	}

	/** The tasks the "Run tool" of the commit options can run after a commit. */
	async taskNames(): Promise<string[]> {
		return [...new Set((await vscode.tasks.fetchTasks()).map((t) => t.name))].sort((a, b) => a.localeCompare(b));
	}

	/** Chooses the "Run tool" after commit (`changeline.commit.afterCommitTask`); an empty name runs none. */
	async setAfterCommitTask(name: string): Promise<void> {
		await vscode.workspace.getConfiguration('changeline').update('commit.afterCommitTask', name || undefined, vscode.ConfigurationTarget.Workspace);
		this.onDidChangeEmitter.fire({});
	}

	/** Runs the test task (asking for it once); undefined when no task was chosen. */
	private async testTask(): Promise<{ label: string; exitCode: number | undefined } | undefined> {
		const tasks = await vscode.tasks.fetchTasks();
		let label = config<string>('commit.testTask', '');
		let task = tasks.find((t) => t.name === label || `${t.source}: ${t.name}` === label);
		if (!task) {
			label = (await this.chooseTestTask(tasks)) ?? '';
			task = tasks.find((t) => t.name === label);
			if (!task) {
				return undefined;
			}
		}
		const execution = await vscode.tasks.executeTask(task);
		const exitCode = await new Promise<number | undefined>((resolve) => {
			const sub = vscode.tasks.onDidEndTaskProcess((e) => {
				if (e.execution === execution) {
					sub.dispose();
					resolve(e.exitCode);
				}
			});
		});
		return { label, exitCode };
	}

	private async runChecks(files: FileNode[], options: CommitOptions): Promise<boolean> {
		if (options.runTests && !(await this.runTestTask())) {
			return false;
		}
		if (options.analyzeCode) {
			const { errors, warnings } = this.diagnostics(files);
			if (errors || warnings) {
				const choice = await vscode.window.showWarningMessage(
					vscode.l10n.t('Code analysis found {0} and {1} in the files to commit.', plural(errors, '{0} error', '{0} errors'), plural(warnings, '{0} warning', '{0} warnings')),
					{ modal: true },
					vscode.l10n.t('Commit Anyway'),
					vscode.l10n.t('Review'),
				);
				if (choice === vscode.l10n.t('Review')) {
					void vscode.commands.executeCommand('workbench.actions.view.problems');
					return false;
				}
				if (choice !== vscode.l10n.t('Commit Anyway')) {
					return false;
				}
			}
		}
		if (options.checkTodo) {
			const todos = await this.findTodos(files);
			if (todos.length) {
				const choice = await vscode.window.showWarningMessage(
					plural(todos.length, '{0} new TODO item found:', '{0} new TODO items found:') + `\n${todos.slice(0, 10).join('\n')}${todos.length > 10 ? '\n…' : ''}`,
					{ modal: true },
					vscode.l10n.t('Commit Anyway'),
				);
				if (choice !== vscode.l10n.t('Commit Anyway')) {
					return false;
				}
			}
		}
		return true;
	}

	/**
	 * The lines matching the TODO filter that the files add: the working files against HEAD, or, after a commit, the
	 * committed versions against the commit before it (`refs`).
	 */
	private async findTodos(files: FileNode[], refs?: (repo: Repository) => { from?: string; to: string }): Promise<string[]> {
		const todos: string[] = [];
		const todoPattern = todoRegex();
		for (const f of files) {
			if (f.change.status === 'D') {
				continue;
			}
			const r = refs?.(f.repo);
			const [before, after] = r
				? await Promise.all([r.from ? f.repo.getContentOrEmpty(r.from, f.change.origPath ?? f.change.path, { filters: true }) : Promise.resolve(Buffer.alloc(0)), f.repo.getContentOrEmpty(r.to, f.change.path, { filters: true })])
				: await Promise.all([f.change.status === 'M' ? f.repo.getContentOrEmpty('HEAD', f.change.path, { filters: true }) : Promise.resolve(Buffer.alloc(0)), f.repo.readWorkingFile(f.change.path)]);
			if (!after || isBinary(after)) {
				continue;
			}
			const oldLines = splitLines(before?.toString('utf8') ?? '');
			const newLines = splitLines(after.toString('utf8'));
			for (const chunk of diffLines(oldLines, newLines)) {
				for (let i = chunk.newStart; i < chunk.newEnd; i++) {
					if (todoPattern.test(newLines[i])) {
						todos.push(`${f.change.path}:${i + 1}`);
					}
				}
			}
		}
		return todos;
	}

	/**
	 * JetBrains' "Check malicious dependencies": the dependencies that the changed package.json, requirements*.txt and
	 * pyproject.toml files add or change are looked up in OSV.dev; advisories of malicious packages (MAL-…) ask whether
	 * to commit anyway. Without a connection to OSV.dev the check is skipped.
	 */
	private async checkDependencies(files: FileNode[]): Promise<boolean> {
		const deps: Dependency[] = [];
		for (const f of files) {
			if (f.change.status === 'D' || !manifestEcosystem(f.change.path)) {
				continue;
			}
			const [head, work] = await Promise.all([
				f.change.status === 'M' || f.change.status === 'R' ? f.repo.getContentOrEmpty('HEAD', f.change.origPath ?? f.change.path, { filters: true }) : Promise.resolve(undefined),
				f.repo.readWorkingFile(f.change.path),
			]);
			if (work) {
				deps.push(...changedDependencies(head ? parseDependencies(f.change.path, head.toString('utf8')) : [], parseDependencies(f.change.path, work.toString('utf8'))));
			}
		}
		if (!deps.length) {
			return true;
		}
		let found: Awaited<ReturnType<typeof findMaliciousPackages>>;
		try {
			found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Checking dependencies...') }, () => findMaliciousPackages(deps, (url, init) => hostFetch(url, init)));
		} catch {
			vscode.window.setStatusBarMessage(vscode.l10n.t('Dependencies not checked: OSV.dev cannot be reached.'), 6000);
			return true;
		}
		if (!found.length) {
			return true;
		}
		const list = found.map((m) => `${m.dependency.name}${m.dependency.version ? `@${m.dependency.version}` : ''} (${m.dependency.ecosystem}): ${m.advisories.join(', ')}`);
		const commit = vscode.l10n.t('Commit Anyway');
		const choice = await vscode.window.showWarningMessage(
			plural(found.length, '{0} malicious dependency found:', '{0} malicious dependencies found:') + `\n${list.slice(0, 10).join('\n')}${list.length > 10 ? '\n…' : ''}`,
			{ modal: true },
			commit,
		);
		return choice === commit;
	}

	/**
	 * Amends an earlier commit of the current branch with the included changes: commits them as "fixup!" and folds
	 * them into the chosen commit with a non-interactive autosquash rebase (other local changes are stashed meanwhile).
	 */
	async amendSpecific(repo: Repository, hash: string, message?: string): Promise<boolean> {
		const target = await repo.getCommit(hash);
		if (target.hash === repo.state.head) {
			this.setAmend(true);
			return true;
		}
		const edited = message?.trim() && message.trim() !== target.body.trim() && services().git.versionAtLeast(2, 32);
		if (!(await this.commit({ message: edited ? `amend! ${target.subject}\n\n${message!.trim()}` : `fixup! ${target.subject}`, amend: false, push: false, options: this.options }))) {
			return false;
		}
		this._amendTarget = undefined;
		this.amendedFrom = undefined;
		this.setMessage('');
		if (!(await this.autosquash(repo, target))) {
			return false;
		}
		void vscode.window.showInformationMessage(vscode.l10n.t('Amended commit "{0}".', target.subject));
		return true;
	}

	/** Folds the "fixup!" / "squash!" commits into their targets with a non-interactive autosquash rebase from the parent of `target`. */
	private async autosquash(repo: Repository, target: { hash: string; parents: string[] }): Promise<boolean> {
		const outcome = this.outcomeOf(await repo.runOp(['rebase', '-i', '--autosquash', '--autostash', target.parents[0] ?? '--root'], { env: { GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' }, acceptExitCodes: [1] }));
		await repo.refresh();
		if (!outcome) {
			void vscode.commands.executeCommand('changeline.resolveConflicts');
			return false;
		}
		return true;
	}

	private outcomeOf(r: { exitCode: number }): boolean {
		return r.exitCode === 0;
	}

	/** Offers to delete changelists that became empty, like JetBrains does. */
	private async cleanupChangelists(): Promise<void> {
		const cl = services().changelists;
		if (!config('commit.offerDeleteEmptyChangelist', true)) {
			return;
		}
		const active = cl.active;
		if (active.id === 'default' || this.view.stagingMode) {
			return;
		}
		const stillUsed = services().repos.repositories.some((r) => r.state.changes.some((c) => cl.listOf(r.absolutePath(c.path)).id === active.id));
		if (!stillUsed) {
			const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Changelist \'{0}\' is empty. Delete it?', active.name), vscode.l10n.t('Delete'), vscode.l10n.t('Keep'));
			if (choice === vscode.l10n.t('Delete')) {
				cl.remove(active.id);
			}
		}
	}

	dispose(): void {
		this.subscription.dispose();
		this.onDidChangeEmitter.dispose();
	}
}

export function groupByRepo(files: FileNode[]): Map<Repository, FileNode[]> {
	const map = new Map<Repository, FileNode[]>();
	for (const f of files) {
		const arr = map.get(f.repo) ?? [];
		arr.push(f);
		map.set(f.repo, arr);
	}
	return map;
}


/**
 * JetBrains' "Show Push dialog for Commit and Push" turned off (or on only for protected branches): pushes the
 * current branch to its upstream right away. Returns false when the dialog is needed after all.
 */
async function pushWithoutDialog(repo: Repository): Promise<boolean> {
	const branch = repo.state.branch;
	const upstream = repo.state.upstream;
	if (!branch || !upstream) {
		return false;
	}
	const remotes = (await repo.getRemotes()).map((r) => r.name).sort((a, b) => b.length - a.length);
	const remote = remotes.find((r) => upstream.startsWith(`${r}/`));
	if (!remote) {
		return false;
	}
	const remoteBranch = upstream.slice(remote.length + 1);
	const isProtected = (await protectedBranches([repo])).some((p) => matchBranch(p, remoteBranch));
	if (config('commit.showPushDialog', true) && (!config('commit.showPushDialogOnlyForProtected', false) || isProtected)) {
		return false;
	}
	await pushWithProgress(repo, { remote, source: branch, remoteBranch });
	return true;
}

/**
 * JetBrains asks for the Git user before the first commit when user.name or user.email are not defined, and sets
 * them for this repository or globally. Returns false when the commit is cancelled.
 */
async function ensureUser(repo: Repository): Promise<boolean> {
	const user = await repo.getUser();
	if (user.name && user.email) {
		return true;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Git User Name Is Not Defined'),
		description: vscode.l10n.t('Your name and email address are recorded in each commit of {0}.', repo.name),
		fields: [
			{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), value: user.name ?? '', required: true, focus: !user.name },
			{ id: 'email', type: 'text', label: vscode.l10n.t('Email:'), value: user.email ?? '', required: true, focus: !!user.name },
			{ id: 'global', type: 'checkbox', label: vscode.l10n.t('Set properties globally'), value: true },
		],
		okLabel: vscode.l10n.t('Set and Commit'),
		width: 480,
	});
	if (!result) {
		return false;
	}
	const scope = result.values.global === true ? ['--global'] : [];
	await repo.runOp(['config', ...scope, 'user.name', String(result.values.name).trim()]);
	await repo.runOp(['config', ...scope, 'user.email', String(result.values.email).trim()]);
	return true;
}

/** The TODO filter of "Check TODO" (`changeline.commit.todoPattern`), falling back to TODO and FIXME when it is not a valid regular expression. */
function todoRegex(): RegExp {
	try {
		return new RegExp(config('commit.todoPattern', '\\b(TODO|FIXME)\\b'), 'i');
	} catch {
		return /\b(TODO|FIXME)\b/;
	}
}

/** A path segment that Windows cannot create: reserved device names, forbidden characters, trailing dots or spaces. */
export function problematicFileName(relPath: string): boolean {
	return relPath.split('/').some((seg) => /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.[^.]*)?$/i.test(seg) || /[<>:"\\|?*\x00-\x1f]/.test(seg) || /[. ]$/.test(seg));
}

/** JetBrains' message for a changelist: its comment, else its name unless it is the default "Changes". */
function messageForList(list: { name: string; comment?: string }): string {
	if (list.comment?.trim()) {
		return list.comment;
	}
	return list.name === vscode.l10n.t('Changes') || list.name === 'Changes' ? '' : list.name;
}

/** The files without a `text`, `eol` or `crlf` gitattribute: only those get JetBrains' CRLF warning. */
async function withoutTextAttribute(repo: Repository, paths: string[]): Promise<string[]> {
	const out = (await repo.run(['check-attr', 'text', 'crlf', 'eol', '--', ...paths]).catch(() => ({ stdout: '' }))).stdout;
	const marked = new Set<string>();
	for (const line of out.split('\n')) {
		const m = /^(.*): (text|crlf|eol): (.*)$/.exec(line);
		if (m && m[3] !== 'unspecified') {
			marked.add(m[1]);
		}
	}
	return paths.filter((p) => !marked.has(p));
}
