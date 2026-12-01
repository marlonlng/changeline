import * as path from 'path';
import * as vscode from 'vscode';
import type { Repository } from '../git/repository';
import { services } from '../services';
import { config, plural, showError } from '../util';
import { showDialog } from '../webviews/dialogPanel';
import type { HostingTarget } from './detect';
import { createGist, createGitHubRepository, listUserRepositories } from './github';
import { accountToken, hostingToken } from './service';
import { filesToShare, sharedNames } from './sharedFiles';
import type { Fetcher } from './types';

const fetcher: Fetcher = (url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetcher>;

interface GitHubServer {
	host: string;
	api: string;
	token: (scopes: string[]) => Promise<string>;
}

/** github.com, or with `changeline.github.enterpriseHosts` the server the user picks (JetBrains: the GitHub account to use). */
async function pickServer(title: string): Promise<GitHubServer | undefined> {
	const hosts = ['github.com', ...config<string[]>('github.enterpriseHosts', [])];
	const host = hosts.length === 1 ? hosts[0] : (await vscode.window.showQuickPick(hosts, { title, placeHolder: vscode.l10n.t('GitHub server') }));
	if (!host) {
		return undefined;
	}
	if (host === 'github.com') {
		return {
			host,
			api: 'https://api.github.com',
			token: async (scopes) => (await accountToken('github', host)) ?? (await vscode.authentication.getSession('github', scopes, { createIfNone: true })).accessToken,
		};
	}
	const target: HostingTarget = { kind: 'github', host, path: '', remote: '', webUrl: `https://${host}`, apiUrl: `https://${host}/api/v3` };
	return { host, api: target.apiUrl, token: () => hostingToken(target) };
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
	const server = await pickServer(vscode.l10n.t('Share Project on GitHub'));
	if (!server) {
		return;
	}
	const remotes = await repo.getRemotes();
	const orgs = await server
		.token(['repo', 'read:org'])
		.then((tok) => fetch(`${server.api}/user/orgs?per_page=100`, { headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json' } }))
		.then(async (res) => (res.ok ? ((await res.json()) as { login: string }[]).map((o) => o.login) : []))
		.catch(() => [] as string[]);
	const result = await showDialog({
		title: vscode.l10n.t('Share Project on GitHub'),
		fields: [
			{ id: 'name', type: 'text', label: vscode.l10n.t('Repository name:'), value: path.basename(repo.root), required: true, focus: true, pattern: '^[A-Za-z0-9._-]+$', patternMessage: vscode.l10n.t('Letters, digits, ".", "_" and "-" only') },
			{ id: 'private', type: 'checkbox', label: vscode.l10n.t('Private'), value: true },
			{ id: 'remote', type: 'text', label: vscode.l10n.t('Remote:'), value: remotes.some((r) => r.name === 'origin') ? 'github' : 'origin', required: true },
			{ id: 'org', type: 'combo', label: vscode.l10n.t('Organization:'), value: '', options: [{ value: '', label: vscode.l10n.t('(your account)') }, ...orgs.map((o) => ({ value: o, label: o }))] },
			{ id: 'ssh', type: 'checkbox', label: vscode.l10n.t('Clone and push using SSH'), value: config('github.cloneUsingSsh', false) },
			{ id: 'description', type: 'textarea', label: vscode.l10n.t('Description:'), rows: 3 },
		],
		okLabel: vscode.l10n.t('Share'),
		width: 560,
	});
	if (!result) {
		return;
	}
	const v = result.values;
	if (!(await initialCommit(repo))) {
		return;
	}
	try {
		const created = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Sharing project on GitHub...') }, async () => {
			const r = await createGitHubRepository(server.api, await server.token(['repo']), fetcher, {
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
	const files = await filesToShare(uri, uris);
	if (!files.length) {
		return;
	}
	const server = await pickServer(vscode.l10n.t('Create Gist'));
	if (!server) {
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
		const url = await createGist(server.api, await server.token(['gist']), fetcher, {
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
	const repos = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Loading your GitHub repositories...') }, async () => listUserRepositories(server.api, await server.token(['repo', 'read:user']), fetcher));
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
