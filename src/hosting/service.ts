import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { config } from '../util';
import { detectHosting, detectHostingTargets, githubApiUrl, HostingTarget } from './detect';
import { GitHubProvider } from './github';
import { GitLabProvider } from './gitlab';
import type { Fetcher, HostingProvider } from './types';
import { hostFetch, hostFetcher } from './http';
import { freshOAuthToken, logInToGitLab } from './gitlabOAuth';
import { gitLabAuthHeaders, OAuthSecret, parseOAuthSecret } from './oauthToken';

export interface Hosting {
	provider: HostingProvider;
	target: HostingTarget;
}

const fetcher: Fetcher = hostFetcher;
const cache = new Map<string, Hosting | null>();

function tokenKey(target: { kind: string; host: string }): string {
	return `changeline.token.${target.kind}.${target.host}`;
}

/** An account of a hosting server that signed in with a token (JetBrains: Log In with Token). */
export interface Account {
	kind: 'github' | 'gitlab';
	host: string;
	login: string;
}

const ACCOUNTS_KEY = 'changeline.accounts';

export function accounts(): Account[] {
	return services().context.globalState.get<Account[]>(ACCOUNTS_KEY, []);
}

/** Extra GitHub and GitLab hosts: the settings plus the servers of the accounts (a Log In makes a server known). */
export function knownHosts(): { github: string[]; gitlab: string[] } {
	const list = accounts();
	return {
		github: [...config<string[]>('github.enterpriseHosts', []), ...list.filter((a) => a.kind === 'github').map((a) => a.host)],
		gitlab: [...config<string[]>('gitlab.hosts', []), ...list.filter((a) => a.kind === 'gitlab').map((a) => a.host)],
	};
}

const accountKey = (a: Account) => `${tokenKey(a)}.${a.login}`;

/** The access token of an account: a stored token, or the token of a browser login (renewed when it expired). */
async function accountSecretToken(a: Account): Promise<string | undefined> {
	const secrets = services().context.secrets;
	const stored = await secrets.get(accountKey(a));
	const oauth = parseOAuthSecret(stored);
	return oauth ? freshOAuthToken(oauth, (s) => secrets.store(accountKey(a), JSON.stringify(s))) : stored || undefined;
}

/** JetBrains' Log In to gitlab.com / Log In to Custom Server: the browser login, stored as an account. */
export async function logInToGitLabAccount(server?: string): Promise<Account | undefined> {
	const result = await logInToGitLab(server);
	return result && addOAuthAccount(result.origin, result.login, result.secret);
}

/** Stores the account of a browser login to GitLab (JetBrains: Log In to gitlab.com / Log In to Custom Server). */
export async function addOAuthAccount(origin: string, login: string, secret: OAuthSecret): Promise<Account> {
	const account: Account = { kind: 'gitlab', host: new URL(origin).host, login };
	await services().context.secrets.store(accountKey(account), JSON.stringify(secret));
	const list = accounts().filter((a) => !(a.kind === account.kind && a.host === account.host && a.login === account.login));
	await services().context.globalState.update(ACCOUNTS_KEY, [...list, account]);
	cache.clear();
	return account;
}
const defaultKey = (kind: string, host: string) => `changeline.defaultAccount.${kind}.${host}`;

/** The account used for a server in this workspace: the one set as default, else the first one. */
export function defaultAccount(kind: string, host: string): Account | undefined {
	const list = accounts().filter((a) => a.kind === kind && a.host === host);
	const login = services().context.workspaceState.get<string>(defaultKey(kind, host));
	return list.find((a) => a.login === login) ?? list[0];
}

export async function setDefaultAccount(a: Account): Promise<void> {
	await services().context.workspaceState.update(defaultKey(a.kind, a.host), a.login);
	cache.clear();
}

/** Token of the default account of a server, or of the token stored for it before accounts existed. */
/**
 * Token of the account for a server. With several accounts and none set as default for the project, `interactive`
 * asks which one to use and remembers the choice as the default (JetBrains asks unless an account is the default).
 */
export async function accountToken(kind: string, host: string, interactive = false): Promise<string | undefined> {
	const list = accounts().filter((x) => x.kind === kind && x.host === host);
	if (interactive && list.length > 1 && !services().context.workspaceState.get<string>(defaultKey(kind, host))) {
		const pick = await vscode.window.showQuickPick(
			list.map((x) => ({ label: `${kind === 'gitlab' ? '$(gitlab)' : '$(github)'} ${x.login}`, description: host, account: x })),
			{ title: vscode.l10n.t('Choose the account for {0}', host), placeHolder: vscode.l10n.t('The choice becomes the default account of this project') },
		);
		if (pick) {
			await setDefaultAccount(pick.account);
		}
	}
	const a = defaultAccount(kind, host);
	const secrets = services().context.secrets;
	return (a && (await accountSecretToken(a))) || (await secrets.get(tokenKey({ kind, host }))) || undefined;
}

/**
 * The token for sharing a project: with several accounts on the server the user chooses the account (the default one
 * first), like the account field of JetBrains' Share Project dialog; otherwise `fallback`, or the token of the server.
 */
/** The stored token of one account of a server (e.g. the account chosen in a Share by field). */
export async function tokenOfAccount(kind: string, host: string, login: string): Promise<string | undefined> {
	const a = accounts().find((x) => x.kind === kind && x.host === host && x.login === login);
	return a ? accountSecretToken(a) : undefined;
}

export async function chooseAccountToken(target: HostingTarget, fallback?: () => Promise<string>): Promise<string | undefined> {
	const list = accounts().filter((a) => a.kind === target.kind && a.host === target.host);
	if (list.length < 2) {
		return (fallback ? fallback() : hostingToken(target)).catch((e) => {
			if (fallback && !(e instanceof vscode.CancellationError)) {
				throw e;
			}
			return undefined;
		});
	}
	const preferred = defaultAccount(target.kind, target.host);
	const pick = await vscode.window.showQuickPick(
		[...list].sort((a, b) => Number(b.login === preferred?.login) - Number(a.login === preferred?.login)).map((a) => ({ label: `${target.kind === 'gitlab' ? '$(gitlab)' : '$(github)'} ${a.login}`, description: a.login === preferred?.login ? vscode.l10n.t('default') : undefined, account: a })),
		{ title: vscode.l10n.t('Account for {0}', target.host), placeHolder: vscode.l10n.t('The account that shares the project') },
	);
	return pick ? accountSecretToken(pick.account) : undefined;
}

/** Checks a token against the server and stores it as an account; returns the account. */
export async function addAccount(kind: 'github' | 'gitlab', host: string, token: string): Promise<Account> {
	const api = kind === 'gitlab' ? `https://${host}/api/v4/user` : `${githubApiUrl(host)}/user`;
	const res = await hostFetch(api, { headers: kind === 'gitlab' ? { 'PRIVATE-TOKEN': token } : { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
	if (!res.ok) {
		throw new Error(vscode.l10n.t('The token was not accepted by {0} ({1}).', host, String(res.status)));
	}
	const me = (await res.json()) as { login?: string; username?: string };
	const account: Account = { kind, host, login: String(me.login ?? me.username ?? 'unknown') };
	await services().context.secrets.store(accountKey(account), token);
	const list = accounts().filter((a) => !(a.kind === kind && a.host === host && a.login === account.login));
	await services().context.globalState.update(ACCOUNTS_KEY, [...list, account]);
	cache.clear();
	return account;
}

export async function removeAccount(a: Account): Promise<void> {
	await services().context.secrets.delete(accountKey(a));
	await services().context.globalState.update(ACCOUNTS_KEY, accounts().filter((x) => !(x.kind === a.kind && x.host === a.host && x.login === a.login)));
	cache.clear();
}

export async function setToken(target: HostingTarget, token: string | undefined): Promise<void> {
	const secrets = services().context.secrets;
	if (token) {
		await secrets.store(tokenKey(target), token);
	} else {
		await secrets.delete(tokenKey(target));
		const a = defaultAccount(target.kind, target.host);
		if (a) {
			await removeAccount(a);
		}
	}
}

async function promptToken(target: HostingTarget): Promise<string> {
	const createUrl = target.kind === 'gitlab' ? `https://${target.host}/-/user_settings/personal_access_tokens?name=Changeline&scopes=api` : `https://${target.host}/settings/tokens/new?description=Changeline&scopes=repo`;
	const token = await vscode.window.showInputBox({
		title: vscode.l10n.t('{0} access token for {1}', target.kind === 'gitlab' ? 'GitLab' : 'GitHub Enterprise', target.host),
		prompt: vscode.l10n.t('Personal access token with {0} scope. Create one at {1}', target.kind === 'gitlab' ? '"api"' : '"repo"', createUrl),
		password: true,
		ignoreFocusOut: true,
	});
	if (!token) {
		throw new vscode.CancellationError();
	}
	await addAccount(target.kind, target.host, token.trim()).catch(() => setToken(target, token.trim()));
	return token.trim();
}

function tokenGetter(target: HostingTarget, interactive: boolean): () => Promise<string> {
	return async () => {
		const fromAccount = await accountToken(target.kind, target.host, interactive);
		if (fromAccount) {
			return fromAccount;
		}
		if (target.kind === 'github' && target.host === 'github.com') {
			const session = await vscode.authentication.getSession('github', ['repo', 'read:user'], interactive ? { createIfNone: true } : { silent: true });
			if (!session) {
				throw new Error(vscode.l10n.t('Not signed in to GitHub.'));
			}
			return session.accessToken;
		}
		if (target.kind === 'github') {
			const gheUri = vscode.workspace.getConfiguration('github-enterprise').get<string>('uri');
			if (gheUri && new URL(gheUri).host === target.host) {
				const session = await vscode.authentication.getSession('github-enterprise', ['repo', 'read:user'], interactive ? { createIfNone: true } : { silent: true });
				if (session) {
					return session.accessToken;
				}
			}
		}
		if (!interactive) {
			throw new Error(vscode.l10n.t('No access token for {0}.', target.host));
		}
		return promptToken(target);
	};
}

/** Access token for a hosting service, asking for it when it is not stored yet. */
export function hostingToken(target: HostingTarget, interactive = true): Promise<string> {
	return tokenGetter(target, interactive)();
}

/** JetBrains' "Get from Version Control" → GitLab: the projects of the user on a GitLab instance. */
export async function pickGitLabProject(): Promise<string | undefined> {
	const server = await pickGitLabServer(vscode.l10n.t('Clone from GitLab'));
	if (!server) {
		return undefined;
	}
	const target: HostingTarget = { kind: 'gitlab', host: server, path: '', remote: '', webUrl: `https://${server}`, apiUrl: `https://${server}/api/v4` };
	const token = await hostingToken(target);
	const projects = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Loading your GitLab projects...') }, async () => {
		const all: { path_with_namespace: string; description?: string; http_url_to_repo: string; ssh_url_to_repo: string; visibility?: string }[] = [];
		for (let page = 1; page <= 20; page++) {
			const res = await hostFetch(`${target.apiUrl}/projects?membership=true&per_page=100&page=${page}&order_by=last_activity_at&simple=true`, { headers: gitLabAuthHeaders(token) });
			if (!res.ok) {
				throw new Error(vscode.l10n.t('GitLab answered {0}', String(res.status)));
			}
			const list = (await res.json()) as typeof all;
			all.push(...list);
			if (list.length < 100) {
				break;
			}
		}
		return all;
	});
	const pick = await vscode.window.showQuickPick(
		projects.map((p) => ({ label: `${p.visibility === 'public' ? '$(repo)' : '$(lock)'} ${p.path_with_namespace}`, description: p.description ?? undefined, project: p })),
		{ title: vscode.l10n.t('Clone from GitLab'), matchOnDescription: true, placeHolder: vscode.l10n.t('Select a repository') },
	);
	if (!pick) {
		return undefined;
	}
	if (config('gitlab.cloneUsingSsh', false)) {
		return pick.project.ssh_url_to_repo;
	}
	const protocol = await vscode.window.showQuickPick([{ label: 'HTTPS', url: pick.project.http_url_to_repo }, { label: 'SSH', url: pick.project.ssh_url_to_repo }], { placeHolder: vscode.l10n.t('Clone with') });
	return protocol?.url;
}

/** The GitLab server to work with: gitlab.com, the servers of `changeline.gitlab.hosts` and of the accounts, or another one. */
export async function pickGitLabServer(title: string): Promise<string | undefined> {
	const known = [...new Set(['gitlab.com', ...config<string[]>('gitlab.hosts', []), ...accounts().filter((a) => a.kind === 'gitlab').map((a) => a.host)])];
	const other = vscode.l10n.t('Other Server...');
	const pick = known.length === 1 ? known[0] : await vscode.window.showQuickPick([...known, other], { title, placeHolder: vscode.l10n.t('GitLab server') });
	if (pick !== other) {
		return pick;
	}
	const host = await vscode.window.showInputBox({ title, prompt: vscode.l10n.t('GitLab server'), value: 'gitlab.example.com', ignoreFocusOut: true });
	return host?.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') || undefined;
}

/** Pull request service of a repository, or undefined when its remote is not GitHub/GitLab. */
export async function hostingFor(repo: Repository, interactive = true): Promise<Hosting | undefined> {
	if (cache.has(repo.root)) {
		return cache.get(repo.root) ?? undefined;
	}
	const hosts = knownHosts();
	const target = detectHosting(await repo.getRemotes(), hosts.github, hosts.gitlab);
	if (!target) {
		cache.set(repo.root, null);
		return undefined;
	}
	const hosting = { provider: providerFor(target, interactive), target };
	cache.set(repo.root, hosting);
	return hosting;
}

/** The client for the repository of a remote on GitHub or GitLab. */
export function providerFor(target: HostingTarget, interactive = true): HostingProvider {
	const token = tokenGetter(target, interactive);
	if (target.kind === 'github') {
		const [owner, ...rest] = target.path.split('/');
		return new GitHubProvider(target.apiUrl, target.webUrl, owner, rest.join('/'), token, fetcher);
	}
	return new GitLabProvider(target.apiUrl, target.webUrl, target.path, token, fetcher);
}

/** All remotes of a repository on GitHub or GitLab ("upstream" and "origin" first). */
export async function hostingTargets(repo: Repository): Promise<HostingTarget[]> {
	const hosts = knownHosts();
	return detectHostingTargets(await repo.getRemotes(), hosts.github, hosts.gitlab);
}

export function forgetHosting(repo?: Repository): void {
	if (repo) {
		cache.delete(repo.root);
	} else {
		cache.clear();
	}
}

/** Makes the commits of a pull request available locally. Returns the local ref. */
export async function fetchPullRequest(repo: Repository, hosting: Hosting, n: number): Promise<string> {
	const local = `refs/changeline/pr/${n}`;
	await repo.run(['fetch', '--no-tags', hosting.target.remote, `+${hosting.provider.headRefSpec(n)}:${local}`], { log: true });
	return local;
}

/** JetBrains' "Share Project on GitLab": creates a project on a GitLab server, adds it as remote and pushes the current branch. */
export async function shareOnGitLab(repo: Repository | undefined): Promise<void> {
	const s = services();
	if (!repo) {
		const folder = vscode.workspace.workspaceFolders?.[0];
		if (!folder) {
			return;
		}
		await s.git.exec(folder.uri.fsPath, ['init'], { log: true });
		repo = await s.repos.openRepository(folder.uri.fsPath);
		if (!repo) {
			return;
		}
	}
	const remotes = await repo.getRemotes();
	const name = repo.root.split(/[\\/]/).pop() ?? 'project';
	const server = await pickGitLabServer(vscode.l10n.t('Share Project on GitLab'));
	if (!server) {
		return;
	}
	const target: HostingTarget = { kind: 'gitlab', host: server, path: '', remote: '', webUrl: `https://${server}`, apiUrl: `https://${server}/api/v4` };
	const token = await chooseAccountToken(target);
	if (!token) {
		return;
	}
	const namespaces = await hostFetch(`${target.apiUrl}/namespaces?per_page=100`, { headers: gitLabAuthHeaders(token) })
		.then(async (res) => (res.ok ? ((await res.json()) as { id: number; full_path: string; kind: string }[]) : []))
		.catch(() => []);
	const result = await (await import('../webviews/dialogPanel')).showDialog({
		title: vscode.l10n.t('Share Project on GitLab'),
		description: server,
		fields: [
			{ id: 'name', type: 'text', label: vscode.l10n.t('Project name:'), value: name, required: true, focus: true },
			{ id: 'namespace', type: 'combo', label: vscode.l10n.t('Namespace:'), value: namespaces.find((n) => n.kind === 'user')?.full_path ?? '', options: namespaces.map((n) => ({ value: n.full_path, label: n.full_path })) },
			{ id: 'ssh', type: 'checkbox', label: vscode.l10n.t('Clone and push using SSH'), value: config('gitlab.cloneUsingSsh', false) },
			{
				id: 'visibility',
				type: 'radio',
				label: vscode.l10n.t('Visibility:'),
				value: 'private',
				options: [
					{ value: 'private', label: vscode.l10n.t('Private') },
					{ value: 'internal', label: vscode.l10n.t('Internal') },
					{ value: 'public', label: vscode.l10n.t('Public') },
				],
			},
			{ id: 'remote', type: 'text', label: vscode.l10n.t('Remote:'), value: remotes.some((r) => r.name === 'origin') ? 'gitlab' : 'origin', required: true },
			{ id: 'description', type: 'textarea', label: vscode.l10n.t('Description:'), rows: 3 },
		],
		okLabel: vscode.l10n.t('Share'),
		width: 560,
	});
	if (!result) {
		return;
	}
	const v = result.values;
	const { initialCommit } = await import('./githubAccount');
	if (!(await initialCommit(repo))) {
		return;
	}
	try {
		const created = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Sharing project on GitLab...') }, async () => {
			const headers = { ...gitLabAuthHeaders(token), 'Content-Type': 'application/json' };
			const ns = String(v.namespace ?? '').trim();
			let namespaceId = namespaces.find((n) => n.full_path === ns)?.id;
			if (ns && namespaceId === undefined) {
				const res = await hostFetch(`${target.apiUrl}/namespaces/${encodeURIComponent(ns)}`, { headers });
				namespaceId = res.ok ? ((await res.json()) as { id: number }).id : undefined;
			}
			const res = await hostFetch(`${target.apiUrl}/projects`, { method: 'POST', headers, body: JSON.stringify({ name: String(v.name).trim(), visibility: v.visibility, description: String(v.description ?? ''), namespace_id: namespaceId }) });
			if (!res.ok) {
				throw new Error(vscode.l10n.t('GitLab answered {0}', `${res.status} ${await res.text()}`));
			}
			const p = (await res.json()) as { http_url_to_repo: string; ssh_url_to_repo: string; web_url: string; path_with_namespace: string };
			await repo!.addRemote(String(v.remote).trim(), v.ssh === true ? p.ssh_url_to_repo : p.http_url_to_repo);
			if (repo!.state.head && repo!.state.branch) {
				await repo!.push({ remote: String(v.remote).trim(), source: 'HEAD', remoteBranch: repo!.state.branch, setUpstream: true });
			}
			return p;
		});
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Successfully shared project on GitLab: {0}', created.path_with_namespace), vscode.l10n.t('Open in Browser'));
		if (choice) {
			await vscode.env.openExternal(vscode.Uri.parse(created.web_url));
		}
	} catch (e) {
		if (!(e instanceof vscode.CancellationError)) {
			void vscode.window.showErrorMessage(`${vscode.l10n.t('Sharing on GitLab failed')}: ${(e as Error).message}`);
		}
	}
}
