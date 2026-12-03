import * as path from 'path';
import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { config, plural, showError } from '../util';
import { showDialog } from '../webviews/dialogPanel';
import { githubApiUrl, HostingTarget } from './detect';
import { createGist, createGitHubRepository, listUserRepositories } from './github';
import { accounts, accountToken, chooseAccountToken, hostingToken, knownHosts, tokenOfAccount } from './service';
import { filesToShare, SharedFile, sharedNames } from './sharedFiles';
import type { Fetcher } from './types';
import { hostFetch, hostFetcher } from './http';

const fetcher: Fetcher = hostFetcher;

interface GitHubServer {
	host: string;
	api: string;
	token: (scopes: string[]) => Promise<string>;
}

/**
 * github.com, or with `changeline.github.enterpriseHosts` the server the user picks (JetBrains: the GitHub account to
 * use). With `chooseAccount` and several accounts on the server the user picks the account (Share Project's account field).
 */
async function pickServer(title: string, chooseAccount = false): Promise<GitHubServer | undefined> {
	const hosts = [...new Set(['github.com', ...knownHosts().github])];
	const host = hosts.length === 1 ? hosts[0] : (await vscode.window.showQuickPick(hosts, { title, placeHolder: vscode.l10n.t('GitHub server') }));
	if (!host) {
		return undefined;
	}
	const target: HostingTarget = { kind: 'github', host, path: '', remote: '', webUrl: `https://${host}`, apiUrl: githubApiUrl(host) };
	const token = host === 'github.com' ? (scopes: string[]) => gitHubComToken(scopes) : () => hostingToken(target);
	if (chooseAccount && accounts().filter((a) => a.kind === 'github' && a.host === host).length > 1) {
		const chosen = await chooseAccountToken(target);
		return chosen ? { host, api: target.apiUrl, token: async () => chosen } : undefined;
	}
	return { host, api: target.apiUrl, token };
}

/**
 * The token for github.com: of the account for the server, else of VS Code's GitHub session; with neither, the login
 * choice of JetBrains' Log In to GitHub dialog: Log In via GitHub (browser) or Log In with Token (with Generate).
 */
async function gitHubComToken(scopes: string[]): Promise<string> {
	const fromAccount = await accountToken('github', 'github.com', true);
	if (fromAccount) {
		return fromAccount;
	}
	const session = await vscode.authentication.getSession('github', scopes, { silent: true });
	if (session) {
		return session.accessToken;
	}
	const viaGitHub = vscode.l10n.t('$(github) Log In via GitHub...');
	const withToken = vscode.l10n.t('$(add) Log In with Token...');
	const pick = await vscode.window.showQuickPick([viaGitHub, withToken], { title: vscode.l10n.t('Log In to GitHub'), placeHolder: vscode.l10n.t('No GitHub account is set up yet') });
	const { logInViaGitHub, logInWithTokenFor } = await import('./accounts');
	const account = pick === viaGitHub ? await logInViaGitHub() : pick === withToken ? await logInWithTokenFor('github', 'github.com') : undefined;
	const token = account && (await accountToken('github', 'github.com'));
	if (!token) {
		throw new vscode.CancellationError();
	}
	return token;
}

/** The token of a server for a flow, undefined when the user cancelled the login. */
async function tokenOrCancel(server: GitHubServer, scopes: string[]): Promise<string | undefined> {
	try {
		return await server.token(scopes);
	} catch (e) {
		if (e instanceof vscode.CancellationError) {
			return undefined;
		}
		throw e;
	}
}

/** JetBrains "Share Project on GitHub". */
export async function shareOnGitHub(repo: Repository | undefined): Promise<void> {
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
	const server = await pickServer(vscode.l10n.t('Share Project on GitHub'), true);
	if (!server) {
		return;
	}
	const first = await tokenOrCancel(server, ['repo', 'read:org']).catch(async (e) => void (await showError(e, vscode.l10n.t('Sharing on GitHub failed'))));
	if (!first) {
		return;
	}
	let token: string = first;
	const remotes = await repo.getRemotes();
	const get = <T>(url: string, tok: string, fallback: T) =>
		hostFetch(url, { headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json' } })
			.then(async (res) => (res.ok ? ((await res.json()) as T) : fallback))
			.catch(() => fallback);
	let previous: Record<string, unknown> = {};
	let result: Awaited<ReturnType<typeof showDialog>>;
	for (;;) {
		const login: string = (await get<{ login?: string }>(`${server.api}/user`, token, {})).login ?? '';
		const logins = [...new Set([login, ...accounts().filter((a) => a.kind === 'github' && a.host === server.host).map((a) => a.login)].filter(Boolean))];
		const orgs = (await get<{ login: string }[]>(`${server.api}/user/orgs?per_page=100`, token, [])).map((o) => o.login);
		result = await showDialog({
			title: vscode.l10n.t('Share Project on GitHub'),
			fields: [
				{ id: 'name', type: 'text', label: vscode.l10n.t('Repository name:'), value: String(previous.name ?? path.basename(repo.root)), required: true, focus: true, pattern: '^[A-Za-z0-9._-]+$', patternMessage: vscode.l10n.t('Letters, digits, ".", "_" and "-" only') },
				{ id: 'private', type: 'checkbox', label: vscode.l10n.t('Private'), value: previous.private !== false },
				{ id: 'remote', type: 'text', label: vscode.l10n.t('Remote:'), value: String(previous.remote ?? (remotes.some((r) => r.name === 'origin') ? 'github' : 'origin')), required: true },
				{ id: 'account', type: 'select', label: vscode.l10n.t('Share by:'), value: login, options: logins.map((l) => ({ value: l, label: l })) },
				{ id: 'org', type: 'combo', label: vscode.l10n.t('Organization:'), value: '', options: [{ value: '', label: vscode.l10n.t('(your account)') }, ...orgs.map((o) => ({ value: o, label: o }))] },
				{ id: 'ssh', type: 'checkbox', label: vscode.l10n.t('Clone and push using SSH'), value: previous.ssh === undefined ? config('github.cloneUsingSsh', false) : previous.ssh === true },
				{ id: 'description', type: 'textarea', label: vscode.l10n.t('Description:'), rows: 3, value: String(previous.description ?? '') },
			],
			okLabel: vscode.l10n.t('Share'),
			width: 560,
		});
		if (!result) {
			return;
		}
		const chosen: string = String(result.values.account ?? login);
		const other: string | undefined = chosen && chosen !== login ? await tokenOfAccount('github', server.host, chosen) : undefined;
		if (!other) {
			break;
		}
		token = other;
		previous = result.values;
	}
	const v = result.values;
	if (!(await initialCommit(repo))) {
		return;
	}
	try {
		const created = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Sharing project on GitHub...') }, async () => {
			const r = await createGitHubRepository(server.api, token, fetcher, {
				name: String(v.name).trim(),
				description: String(v.description ?? ''),
				private: v.private === true,
				org: String(v.org ?? '').trim() || undefined,
			});
			await repo!.addRemote(String(v.remote).trim(), v.ssh === true ? r.sshUrl : r.cloneUrl);
			if (repo!.state.head && repo!.state.branch) {
				await repo!.push({ remote: String(v.remote).trim(), source: 'HEAD', remoteBranch: repo!.state.branch, setUpstream: true });
			}
			return r;
		});
		const hasCommits = !!repo.state.head;
		const choice = await vscode.window.showInformationMessage(
			hasCommits ? vscode.l10n.t('Successfully shared project on GitHub: {0}', created.fullName) : vscode.l10n.t('Created {0}. Commit your files and push to publish them.', created.fullName),
			vscode.l10n.t('Open in Browser'),
		);
		if (choice) {
			await vscode.env.openExternal(vscode.Uri.parse(created.htmlUrl));
		}
	} catch (e) {
		await showError(e, vscode.l10n.t('Sharing on GitHub failed'));
	}
}

/** JetBrains "Create Gist..." for the selection or file of the editor, or for files and folders of the explorer. */
export async function createGistFromEditor(uri?: vscode.Uri, uris?: readonly vscode.Uri[]): Promise<void> {
	await createGistOf(await filesToShare(uri, uris));
}

/** "Create Gist" of text that is not a file, e.g. the content of the Git console. */
export async function createGistFromText(name: string, content: string): Promise<void> {
	if (!content.trim()) {
		void vscode.window.showInformationMessage(vscode.l10n.t('There is nothing to share.'));
		return;
	}
	await createGistOf([{ name, relative: name, project: name, file: '', content }]);
}

async function createGistOf(files: SharedFile[]): Promise<void> {
	if (!files.length) {
		return;
	}
	const server = await pickServer(vscode.l10n.t('Create Gist'));
	if (!server) {
		return;
	}
	const token = await tokenOrCancel(server, ['gist']).catch(async (e) => void (await showError(e, vscode.l10n.t('Creating the gist failed'))));
	if (!token) {
		return;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Create Gist'),
		description: files.length > 1 ? plural(files.length, '{0} file', '{0} files') : undefined,
		fields: [
			...(files.length === 1 ? [{ id: 'name', type: 'text' as const, label: vscode.l10n.t('File name:'), value: files[0].name, required: true }] : [{ id: 'relative', type: 'checkbox' as const, label: vscode.l10n.t('Use the relative paths as file names'), value: false }]),
			{ id: 'description', type: 'text', label: vscode.l10n.t('Description:'), focus: true },
			{ id: 'secret', type: 'checkbox', label: vscode.l10n.t('Secret'), value: true },
			{ id: 'open', type: 'checkbox', label: vscode.l10n.t('Open in browser'), value: true },
		],
		okLabel: vscode.l10n.t('Create'),
		width: 520,
	});
	if (!result) {
		return;
	}
	try {
		const names = files.length === 1 ? [String(result.values.name).trim()] : sharedNames(files, result.values.relative === true);
		const url = await createGist(server.api, token, fetcher, {
			files: Object.fromEntries(files.map((f, i) => [names[i], f.content])),
			description: String(result.values.description ?? ''),
			public: result.values.secret !== true,
		});
		await vscode.env.clipboard.writeText(url);
		if (result.values.open) {
			await vscode.env.openExternal(vscode.Uri.parse(url));
		}
		void vscode.window.showInformationMessage(vscode.l10n.t('Gist created; the URL was copied to the clipboard: {0}', url));
	} catch (e) {
		await showError(e, vscode.l10n.t('Creating the gist failed'));
	}
}

/** Repository picker of the "Get from Version Control → GitHub" tab. */
export async function pickGitHubRepository(): Promise<string | undefined> {
	const server = await pickServer(vscode.l10n.t('Clone from GitHub'));
	if (!server) {
		return undefined;
	}
	const token = await tokenOrCancel(server, ['repo', 'read:user']);
	if (!token) {
		return undefined;
	}
	const repos = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Loading your GitHub repositories...') }, () => listUserRepositories(server.api, token, fetcher));
	const pick = await vscode.window.showQuickPick(
		repos.map((r) => ({ label: `${r.private ? '$(lock)' : '$(repo)'} ${r.fullName}`, description: r.description, detail: vscode.l10n.t('updated {0}', new Date(r.updatedAt).toLocaleDateString(vscode.env.language)), repo: r })),
		{ title: vscode.l10n.t('Clone from GitHub'), matchOnDescription: true, placeHolder: vscode.l10n.t('Select a repository') },
	);
	if (!pick) {
		return undefined;
	}
	if (config('github.cloneUsingSsh', false)) {
		return pick.repo.sshUrl;
	}
	const protocol = await vscode.window.showQuickPick([{ label: 'HTTPS', url: pick.repo.cloneUrl }, { label: 'SSH', url: pick.repo.sshUrl }], { placeHolder: vscode.l10n.t('Clone with') });
	return protocol?.url;
}

/**
 * JetBrains' "Add Files for Initial Commit" when a project without commits is shared: the untracked files to commit
 * and the message. Returns false when the user cancels.
 */
export async function initialCommit(repo: Repository): Promise<boolean> {
	if (repo.state.head) {
		return true;
	}
	await repo.refresh();
	const untracked = repo.state.untracked.map((u) => u.path);
	if (!untracked.length) {
		return true;
	}
	const result = await showDialog({
		title: vscode.l10n.t('Add Files for Initial Commit'),
		fields: [
			{ id: 'files', type: 'checklist', label: plural(untracked.length, '{0} file', '{0} files'), value: untracked, options: untracked.map((f) => ({ value: f, label: f })) },
			{ id: 'message', type: 'textarea', label: vscode.l10n.t('Commit message:'), value: vscode.l10n.t('Initial commit'), rows: 3, required: true },
		],
		okLabel: vscode.l10n.t('Commit'),
		width: 620,
	});
	if (!result) {
		return false;
	}
	const chosen = (result.values.files as string[]) ?? [];
	if (chosen.length) {
		await repo.add(chosen);
		await repo.commit({ message: String(result.values.message).trim() });
		await repo.refresh();
	}
	return true;
}
