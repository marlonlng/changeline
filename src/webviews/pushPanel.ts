import * as fs from 'fs';
import * as vscode from 'vscode';
import { commitFileTarget, openDiff, revisionTarget } from '../diff';
import type { PushParams, Repository } from '../git/repository';
import { services } from '../services';
import type { CommitInfo } from '../shared/types';
import { matchBranch } from '../shared/branchPattern';
import { config, errorMessage, plural, showError } from '../util';
import { showDialog } from './dialogPanel';
import { RpcHandlers, WebviewPanelBase } from './host';

interface PushTarget {
	root: string;
	name: string;
	branch?: string;
	source: string;
	sourceLabel: string;
	remotes: string[];
	/** Branch names of each remote, for the completion of the target branch. */
	remoteBranches: Record<string, string[]>;
	/** E-mail of the Git user, to mark commits by other authors. */
	userEmail?: string;
	remote?: string;
	remoteBranch: string;
	exists: boolean;
	hasUpstream: boolean;
	commits: CommitInfo[];
	selected: boolean;
	error?: string;
}

export interface PushRequest {
	repos: Repository[];
	source?: string;
}

async function buildTarget(repo: Repository, source?: string, remote?: string, remoteBranch?: string): Promise<PushTarget> {
	const st = repo.state;
	const remotes = (await repo.getRemotes()).map((r) => r.name);
	const branch = st.branch;
	let upstreamRemote: string | undefined;
	let upstreamBranch: string | undefined;
	if (st.upstream) {
		const i = st.upstream.indexOf('/');
		upstreamRemote = st.upstream.slice(0, i);
		upstreamBranch = st.upstream.slice(i + 1);
	}
	const pushDefault = branch ? await repo.getConfig(`branch.${branch}.pushRemote`) ?? (await repo.getConfig('remote.pushDefault')) : undefined;
	const r = remote ?? pushDefault ?? upstreamRemote ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
	const rb = remoteBranch ?? (upstreamRemote === r && upstreamBranch ? upstreamBranch : branch ?? 'main');
	const target: PushTarget = {
		root: repo.root,
		name: repo.name,
		branch,
		source: source ?? 'HEAD',
		sourceLabel: source ? source.slice(0, 8) : branch ?? 'HEAD',
		remotes,
		userEmail: (await repo.getConfig('user.email'))?.toLowerCase(),
		remoteBranches: Object.fromEntries(remotes.map((name) => [name, repo.refs.filter((x) => x.type === 'remote' && x.remote === name && !x.shortName.endsWith('/HEAD')).map((x) => x.shortName.slice(name.length + 1))])),
		remote: r,
		remoteBranch: rb,
		exists: false,
		hasUpstream: !!st.upstream,
		commits: [],
		selected: true,
	};
	if (!r) {
		target.error = vscode.l10n.t('No remotes defined. Use "Define remote" to add one.');
		target.selected = false;
		return target;
	}
	target.exists = await repo.refExists(`refs/remotes/${r}/${rb}`);
	try {
		target.commits = await repo.getOutgoingCommits(target.source, r, rb);
	} catch (e) {
		target.error = errorMessage(e);
	}
	if (!target.commits.length && target.exists) {
		target.selected = false;
	}
	return target;
}

export class PushPanel extends WebviewPanelBase {
	private static current?: PushPanel;
	private targets: PushTarget[] = [];

	static async show(req: PushRequest): Promise<void> {
		PushPanel.current?.dispose();
		const targets = await Promise.all(req.repos.map((r) => buildTarget(r, req.source)));
		const current = services().repos.current();
		if (targets.length > 1 && !config('branches.syncControl', true) && current && targets.some((t) => t.root === current.root)) {
			for (const t of targets) {
				t.selected = t.selected && t.root === current.root;
			}
		}
		PushPanel.current = new PushPanel(targets);
	}

	private constructor(targets: PushTarget[]) {
		super(services().context.extensionUri, 'changeline.push', targets.length === 1 ? vscode.l10n.t('Push Commits to {0}', targets[0].name) : vscode.l10n.t('Push Commits'), 'push', null, vscode.ViewColumn.Active);
		this.targets = targets;
	}

	private repo(root: string): Repository {
		const r = services().repos.getByRoot(root);
		if (!r) {
			throw new Error(vscode.l10n.t('Repository not found'));
		}
		return r;
	}

	protected handlers(): RpcHandlers {
		return {
			ready: async () => ({
				targets: this.targets,
				protectedBranches: await protectedBranches(this.targets.map((t) => this.repo(t.root))),
				pushTags: services().context.workspaceState.get('changeline.push.tags', 'none'),
				runHooks: services().context.workspaceState.get('changeline.push.runHooks', true),
			}),
			retarget: async (p: { root: string; remote: string; remoteBranch: string }) => {
				const idx = this.targets.findIndex((t) => t.root === p.root);
				const old = this.targets[idx];
				const t = await buildTarget(this.repo(p.root), old.source === 'HEAD' ? undefined : old.source, p.remote, p.remoteBranch);
				t.selected = old.selected || t.commits.length > 0;
				this.targets[idx] = t;
				return t;
			},
			editAllTargets: async () => {
				const first = this.targets.find((t) => t.remote);
				const name = await vscode.window.showInputBox({ title: vscode.l10n.t('Edit All Targets'), prompt: vscode.l10n.t('Target branch for all repositories'), value: first?.remoteBranch ?? '' });
				if (!name?.trim()) {
					return undefined;
				}
				for (let i = 0; i < this.targets.length; i++) {
					const old = this.targets[i];
					if (old.remote) {
						const t = await buildTarget(this.repo(old.root), old.source === 'HEAD' ? undefined : old.source, old.remote, name.trim());
						t.selected = old.selected || t.commits.length > 0;
						this.targets[i] = t;
					}
				}
				return this.targets;
			},
			files: async (p: { root: string; hash: string }) => {
				const repo = this.repo(p.root);
				const c = await repo.getCommit(p.hash);
				return repo.getCommitFiles(c.hash, c.parents);
			},
			diff: async (p: { root: string; hash: string; path: string }) => {
				const repo = this.repo(p.root);
				const c = await repo.getCommit(p.hash);
				const files = await repo.getCommitFiles(c.hash, c.parents);
				await openDiff({ targets: files.map((f) => commitFileTarget(repo, c, f)), index: Math.max(0, files.findIndex((f) => f.path === p.path)) });
			},
			targetFiles: async (p: { root: string; from: string; to: string }) => this.repo(p.root).diffFiles(p.from, p.to),
			targetDiff: async (p: { root: string; from: string; to: string; path: string }) => {
				const repo = this.repo(p.root);
				const files = await repo.diffFiles(p.from, p.to);
				await openDiff({ targets: files.map((f) => revisionTarget(repo, p.from, p.to, f)), index: Math.max(0, files.findIndex((f) => f.path === p.path)) });
			},
			commitDetails: (p: { root: string; hash: string }) => this.repo(p.root).getCommit(p.hash),
			defineRemote: async (p: { root: string }) => {
				const repo = this.repo(p.root);
				const existing = (await repo.getRemotes()).map((r) => r.name);
				const result = await showDialog(
					{
						title: vscode.l10n.t('Define Remote'),
						fields: [
							{ id: 'name', type: 'text', label: vscode.l10n.t('Name:'), value: existing.includes('origin') ? '' : 'origin', required: true },
							{ id: 'url', type: 'text', label: vscode.l10n.t('URL:'), placeholder: vscode.l10n.t('https://github.com/user/repo.git or git@github.com:user/repo.git'), required: true, focus: true },
						],
						okLabel: 'OK',
						width: 560,
					},
					(v) => (existing.includes(String(v.name ?? '').trim()) ? { name: vscode.l10n.t('A remote with this name already exists.') } : {}),
				);
				const name = String(result?.values.name ?? '').trim();
				const url = String(result?.values.url ?? '').trim();
				if (!result || !name || !url) {
					return undefined;
				}
				const reachable = await repo.run(['ls-remote', '--heads', url], { acceptExitCodes: [128] }).then((r) => r.exitCode === 0, () => false);
				if (!reachable && (await vscode.window.showWarningMessage(vscode.l10n.t('Remote URL test failed: {0} cannot be reached. Define the remote anyway?', url), { modal: true }, vscode.l10n.t('Define Anyway'))) !== vscode.l10n.t('Define Anyway')) {
					return undefined;
				}
				await repo.addRemote(name, url);
				if (reachable) {
					await repo.fetch(name).catch(() => undefined);
					await repo.getRefs();
				}
				const idx = this.targets.findIndex((t) => t.root === p.root);
				this.targets[idx] = await buildTarget(repo, undefined, name);
				return this.targets[idx];
			},
			editRemote: async (p: { root: string; remote: string; remoteBranch: string }) => {
				const repo = this.repo(p.root);
				const { editRemote } = await import('../commands/remote');
				const name = await editRemote(repo, p.remote);
				if (!name) {
					return undefined;
				}
				await repo.getRefs();
				const idx = this.targets.findIndex((t) => t.root === p.root);
				const old = this.targets[idx];
				this.targets[idx] = await buildTarget(repo, old.source === 'HEAD' ? undefined : old.source, name, p.remoteBranch);
				this.targets[idx].selected = old.selected;
				return this.targets[idx];
			},
			editSource: async (p: { root: string; path: string }) => {
				const file = this.repo(p.root).absolutePath(p.path);
				if (!fs.existsSync(file)) {
					void vscode.window.showWarningMessage(vscode.l10n.t('{0} does not exist in the working tree.', p.path));
					return;
				}
				await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
			},
			push: async (p: { targets: { root: string; remote: string; remoteBranch: string; selected: boolean }[]; force?: 'lease' | 'force'; tags: 'none' | 'all' | 'follow'; runHooks: boolean }) => {
				await services().context.workspaceState.update('changeline.push.tags', p.tags);
				await services().context.workspaceState.update('changeline.push.runHooks', p.runHooks);
				const jobs = p.targets.filter((t) => t.selected).map((t) => ({ ...t, base: this.targets.find((x) => x.root === t.root)! }));
				if (!jobs.length) {
					return false;
				}
				if (p.force) {
					const protectedList = await protectedBranches(jobs.map((j) => this.repo(j.root)));
					const blocked = jobs.find((j) => protectedList.some((pb) => matchBranch(pb, j.remoteBranch)));
					if (blocked) {
						void vscode.window.showErrorMessage(vscode.l10n.t('Force push to the protected branch \'{0}\' is not allowed (setting changeline.push.protectedBranches).', blocked.remoteBranch));
						return false;
					}
					const choice = await vscode.window.showWarningMessage(
						vscode.l10n.t('Force push {0}? Commits on the remote that are not in your branch will be lost.', jobs.map((j) => `${j.base.sourceLabel} to ${j.remote}/${j.remoteBranch}`).join(', ')),
						{ modal: true },
						vscode.l10n.t('Force Push'),
					);
					if (choice !== vscode.l10n.t('Force Push')) {
						return false;
					}
				}
				this.dispose();
				for (const j of jobs) {
					const repo = this.repo(j.root);
					await pushWithProgress(repo, {
						remote: j.remote,
						source: j.base.source,
						remoteBranch: j.remoteBranch,
						force: p.force,
						setUpstream: !j.base.hasUpstream && j.base.source === 'HEAD' && !!j.base.branch,
						tags: p.tags,
						noVerify: !p.runHooks,
					}, j.base.commits.length);
				}
				return true;
			},
			cancel: () => this.dispose(),
		};
	}

	override dispose(): void {
		if (PushPanel.current === this) {
			PushPanel.current = undefined;
		}
		super.dispose();
	}
}

const loaded = new Map<string, { at: number; names: string[] }>();

/**
 * Protected branches for force push and history rewrites: `changeline.push.protectedBranches` plus the rules of
 * GitHub or GitLab (cached for ten minutes), loaded for repositories whose server has an account and for all
 * repositories with "Load branch protection rules" on.
 */
export async function protectedBranches(repos: Repository[]): Promise<string[]> {
	const names = new Set(config<string[]>('push.protectedBranches', ['master', 'main']));
	const always = config('push.loadProtectionRules', false);
	const { accounts, hostingFor } = await import('../hosting/service');
	for (const repo of repos) {
		const hosting = await hostingFor(repo, false).catch(() => undefined);
		if (!hosting || !(always || accounts().some((a) => a.kind === hosting.target.kind && a.host === hosting.target.host))) {
			continue;
		}
		const key = `${repo.root}\n${hosting.target.webUrl}`;
		let entry = loaded.get(key);
		if (!entry || Date.now() - entry.at > 600_000) {
			entry = { at: Date.now(), names: await hosting.provider.protectedBranches().catch(() => []) };
			loaded.set(key, entry);
		}
		entry.names.forEach((n) => names.add(n));
	}
	return [...names];
}

/**
 * The request offered after a push to GitHub or GitLab, like JetBrains' push notification: Create Pull Request for a
 * branch without an open request (new on the remote or not), View Pull Request for a branch that has one. Nothing
 * for the default branch of the remote.
 */
export async function requestOffer(repo: Repository, params: PushParams): Promise<{ label: string; run: () => Thenable<unknown> } | undefined> {
	const { hostingFor, hostingTargets } = await import('../hosting/service');
	const hosting = await hostingFor(repo, false);
	const pushed = hosting && (await hostingTargets(repo)).find((t) => t.remote === params.remote);
	if (!hosting || !pushed) {
		return undefined;
	}
	const head = (await repo.run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${params.remote}/HEAD`], { acceptExitCodes: [1, 128] })).stdout.trim();
	const defaultBranch = head ? head.slice(params.remote.length + 1) : undefined;
	if (params.remoteBranch === defaultBranch || (!defaultBranch && ['main', 'master'].includes(params.remoteBranch))) {
		return undefined;
	}
	const gitlab = hosting.target.kind === 'gitlab';
	const open = await hosting.provider.findOpen(params.remoteBranch, gitlab ? undefined : pushed.path.split('/')[0]);
	if (open) {
		return { label: gitlab ? vscode.l10n.t('View Merge Request') : vscode.l10n.t('View Pull Request'), run: async () => services().showPullRequest?.(repo, open.number) };
	}
	return { label: gitlab ? vscode.l10n.t('Create Merge Request...') : vscode.l10n.t('Create Pull Request...'), run: () => vscode.commands.executeCommand('changeline.pullRequests.create', repo) };
}

export async function pushWithProgress(repo: Repository, params: PushParams, commitCount?: number): Promise<boolean> {
	const target = `${params.remote}/${params.remoteBranch}`;
	try {
		const result = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Pushing to {0}', target), cancellable: false },
			async (progress) => repo.push(params, (line) => {
				const m = /(Writing objects|Compressing objects|Counting objects):\s+(\d+)%/.exec(line);
				if (m) {
					progress.report({ message: `${m[1]} ${m[2]}%` });
				}
			}),
		);
		if (result.rejected) {
			const auto = config<'ask' | 'merge' | 'rebase'>('push.autoUpdateOnReject', 'ask');
			let method: 'merge' | 'rebase' | undefined = auto !== 'ask' ? auto : undefined;
			let all = false;
			if (!method) {
				const others = services().repos.repositories.filter((r) => r !== repo && r.state.upstream);
				const answer = await showDialog({
					title: vscode.l10n.t('Push Rejected'),
					description: vscode.l10n.t('Push of {0} to {1} was rejected: the remote contains commits that you do not have locally. Update your branch first.', repo.state.branch ?? params.source, target),
					fields: [
						...(others.length ? [{ id: 'all', type: 'checkbox' as const, label: vscode.l10n.t('Update all repositories'), value: false }] : []),
						{ id: 'remember', type: 'checkbox', label: vscode.l10n.t('Remember the update method choice and silently update in the future'), value: false },
					],
					okLabel: vscode.l10n.t('Rebase'),
					extraButtons: [{ id: 'merge', label: vscode.l10n.t('Merge') }],
					width: 560,
				});
				if (!answer) {
					return false;
				}
				method = answer.button === 'merge' ? 'merge' : 'rebase';
				all = answer.values.all === true;
				if (answer.values.remember === true) {
					await vscode.workspace.getConfiguration('changeline').update('push.autoUpdateOnReject', method, vscode.ConfigurationTarget.Global);
				}
				for (const other of all ? others : []) {
					const remote = other.state.upstream!.split('/')[0];
					const outcome = await other.pull(remote, [other.state.upstream!.slice(remote.length + 1)], { rebase: method === 'rebase' });
					if (!outcome.ok && outcome.conflicts) {
						void vscode.commands.executeCommand('changeline.resolveConflicts');
					}
				}
			}
			const pull = await repo.pull(params.remote, [params.remoteBranch], { rebase: method === 'rebase' });
			if (!pull.ok) {
				if (pull.conflicts) {
					void vscode.commands.executeCommand('changeline.resolveConflicts');
				} else if (pull.error) {
					await showError(pull.error, vscode.l10n.t('Update failed'));
				}
				return false;
			}
			return pushWithProgress(repo, params, commitCount);
		}
		const upToDate = result.refs.every((r) => r.flag === '=');
		if (upToDate) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Everything is up to date ({0}).', target));
		} else {
			const what = commitCount ? plural(commitCount, '{0} commit', '{0} commits') : params.tags === 'all' ? vscode.l10n.t('tags') : vscode.l10n.t('changes');
			const branchPushed = result.refs.some((r) => !['=', '!', '-'].includes(r.flag) && r.to.startsWith('refs/heads/'));
			const offer = branchPushed ? await requestOffer(repo, params).catch(() => undefined) : undefined;
			void vscode.window.showInformationMessage(params.setUpstream ? vscode.l10n.t('Pushed {0} to {1} (new branch, tracking set up).', what, target) : vscode.l10n.t('Pushed {0} to {1}.', what, target), ...(offer ? [offer.label] : [])).then((choice) => {
				if (offer && choice === offer.label) {
					void offer.run();
				}
			});
		}
		return true;
	} catch (e) {
		await showError(e, vscode.l10n.t('Push failed'));
		return false;
	}
}
