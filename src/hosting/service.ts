import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { config } from '../util';
import { detectHosting, HostingTarget } from './detect';
import { GitHubProvider } from './github';
import { GitLabProvider } from './gitlab';
import type { Fetcher, HostingProvider } from './types';

export interface Hosting {
	provider: HostingProvider;
	target: HostingTarget;
}

const fetcher: Fetcher = (url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetcher>;
const cache = new Map<string, Hosting | null>();

function tokenKey(target: HostingTarget): string {
	return `changeline.token.${target.kind}.${target.host}`;
}

export async function setToken(target: HostingTarget, token: string | undefined): Promise<void> {
	const secrets = services().context.secrets;
	if (token) {
		await secrets.store(tokenKey(target), token);
	} else {
		await secrets.delete(tokenKey(target));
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
	await setToken(target, token.trim());
	return token.trim();
}

function tokenGetter(target: HostingTarget, interactive: boolean): () => Promise<string> {
	return async () => {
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
		const stored = await services().context.secrets.get(tokenKey(target));
		if (stored) {
			return stored;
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
	const host = await vscode.window.showInputBox({ title: vscode.l10n.t('Clone from GitLab'), prompt: vscode.l10n.t('GitLab server'), value: 'gitlab.com', ignoreFocusOut: true });
	if (!host?.trim()) {
		return undefined;
	}
	const server = host.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
	const target: HostingTarget = { kind: 'gitlab', host: server, path: '', remote: '', webUrl: `https://${server}`, apiUrl: `https://${server}/api/v4` };
	const token = await hostingToken(target);
	const projects = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Loading your GitLab projects...') }, async () => {
		const res = await fetch(`${target.apiUrl}/projects?membership=true&per_page=100&order_by=last_activity_at&simple=true`, { headers: { 'PRIVATE-TOKEN': token } });
		if (!res.ok) {
			throw new Error(vscode.l10n.t('GitLab answered {0}', String(res.status)));
		}
		return (await res.json()) as { path_with_namespace: string; description?: string; http_url_to_repo: string; ssh_url_to_repo: string; visibility?: string }[];
	});
	const pick = await vscode.window.showQuickPick(
		projects.map((p) => ({ label: `${p.visibility === 'public' ? '$(repo)' : '$(lock)'} ${p.path_with_namespace}`, description: p.description ?? undefined, project: p })),
		{ title: vscode.l10n.t('Clone from GitLab'), matchOnDescription: true, placeHolder: vscode.l10n.t('Select a repository') },
	);
	if (!pick) {
		return undefined;
	}
	const protocol = await vscode.window.showQuickPick([{ label: 'HTTPS', url: pick.project.http_url_to_repo }, { label: 'SSH', url: pick.project.ssh_url_to_repo }], { placeHolder: vscode.l10n.t('Clone with') });
	return protocol?.url;
}

/** Pull request service of a repository, or undefined when its remote is not GitHub/GitLab. */
export async function hostingFor(repo: Repository, interactive = true): Promise<Hosting | undefined> {
	if (cache.has(repo.root)) {
		return cache.get(repo.root) ?? undefined;
	}
	const target = detectHosting(await repo.getRemotes(), config<string[]>('github.enterpriseHosts', []), config<string[]>('gitlab.hosts', []));
	if (!target) {
		cache.set(repo.root, null);
		return undefined;
	}
	const token = tokenGetter(target, interactive);
	let provider: HostingProvider;
	if (target.kind === 'github') {
		const [owner, ...rest] = target.path.split('/');
		provider = new GitHubProvider(target.apiUrl, target.webUrl, owner, rest.join('/'), token, fetcher);
	} else {
		provider = new GitLabProvider(target.apiUrl, target.webUrl, target.path, token, fetcher);
	}
	const hosting = { provider, target };
	cache.set(repo.root, hosting);
	return hosting;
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
	const result = await (await import('../webviews/dialogPanel')).showDialog({
		title: vscode.l10n.t('Share Project on GitLab'),
		fields: [
			{ id: 'server', type: 'text', label: vscode.l10n.t('Server:'), value: 'gitlab.com', required: true },
			{ id: 'name', type: 'text', label: vscode.l10n.t('Project name:'), value: name, required: true, focus: true },
			{ id: 'namespace', type: 'text', label: vscode.l10n.t('Namespace:'), placeholder: vscode.l10n.t('empty = your account') },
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
	const server = String(v.server).trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
	const target: HostingTarget = { kind: 'gitlab', host: server, path: '', remote: '', webUrl: `https://${server}`, apiUrl: `https://${server}/api/v4` };
	try {
		const created = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Sharing project on GitLab...') }, async () => {
			const token = await hostingToken(target);
			const headers = { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' };
			let namespaceId: number | undefined;
			const ns = String(v.namespace ?? '').trim();
			if (ns) {
				const res = await fetch(`${target.apiUrl}/namespaces/${encodeURIComponent(ns)}`, { headers });
				namespaceId = res.ok ? ((await res.json()) as { id: number }).id : undefined;
			}
			const res = await fetch(`${target.apiUrl}/projects`, { method: 'POST', headers, body: JSON.stringify({ name: String(v.name).trim(), visibility: v.visibility, description: String(v.description ?? ''), namespace_id: namespaceId }) });
			if (!res.ok) {
				throw new Error(vscode.l10n.t('GitLab answered {0}', `${res.status} ${await res.text()}`));
			}
			const p = (await res.json()) as { http_url_to_repo: string; web_url: string; path_with_namespace: string };
			await repo!.addRemote(String(v.remote).trim(), p.http_url_to_repo);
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
