import * as vscode from 'vscode';
import { services } from '../services';
import { plural, showError } from '../util';
import { showDialog } from '../webviews/dialogPanel';
import type { HostingTarget } from './detect';
import { GitLabProvider } from './gitlab';
import { hostingFor, hostingToken, pickGitLabServer } from './service';
import { filesToShare, SnippetPathMode, snippetPaths } from './sharedFiles';
import type { Fetcher } from './types';
import { hostFetch, hostFetcher } from './http';

const fetcher: Fetcher = hostFetcher;

/** JetBrains' GitLab "Create Snippet...": the selection, file or explorer files as a personal or project snippet. */
export async function createSnippet(uri?: vscode.Uri, uris?: readonly vscode.Uri[]): Promise<void> {
	const files = await filesToShare(uri, uris);
	if (!files.length) {
		return;
	}
	const repo = (uri && services().repos.getRepository(uri)) ?? services().repos.current();
	const hosting = repo ? await hostingFor(repo, false).catch(() => undefined) : undefined;
	const projectProvider = hosting?.target.kind === 'gitlab' ? (hosting.provider as GitLabProvider) : undefined;
	let provider = projectProvider;
	if (!provider) {
		const server = await pickGitLabServer(vscode.l10n.t('Create Snippet'));
		if (!server) {
			return;
		}
		const target: HostingTarget = { kind: 'gitlab', host: server, path: '', remote: '', webUrl: `https://${server}`, apiUrl: `https://${server}/api/v4` };
		provider = new GitLabProvider(target.apiUrl, target.webUrl, '', () => hostingToken(target), fetcher);
	}
	const result = await showDialog({
		title: vscode.l10n.t('Create Snippet'),
		description: plural(files.length, '{0} file', '{0} files'),
		fields: [
			{ id: 'title', type: 'text', label: vscode.l10n.t('Title:'), value: files[0].name, required: true, focus: true },
			{ id: 'description', type: 'textarea', label: vscode.l10n.t('Description:'), rows: 3 },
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
			...(projectProvider ? [{ id: 'project', type: 'checkbox' as const, label: vscode.l10n.t('Create in the project {0}', hosting!.target.path), value: true }] : []),
			{
				id: 'paths',
				type: 'select',
				label: vscode.l10n.t('Path handling:'),
				value: 'relative',
				options: [
					{ value: 'relative', label: vscode.l10n.t('Relative') },
					{ value: 'contentRoot', label: vscode.l10n.t('Content root relative') },
					{ value: 'project', label: vscode.l10n.t('Project relative') },
					{ value: 'none', label: vscode.l10n.t('No paths') },
				],
			},
			{ id: 'copy', type: 'checkbox', label: vscode.l10n.t('Copy URL'), value: true },
			{ id: 'open', type: 'checkbox', label: vscode.l10n.t('Open in browser'), value: false },
		],
		okLabel: vscode.l10n.t('Create'),
		width: 560,
	});
	if (!result) {
		return;
	}
	const v = result.values;
	try {
		const names = snippetPaths(files, v.paths as SnippetPathMode);
		const url = await provider.createSnippet({
			title: String(v.title).trim(),
			description: String(v.description ?? ''),
			visibility: v.visibility as 'private' | 'internal' | 'public',
			files: files.map((f, i) => ({ name: names[i], content: f.content })),
			inProject: !!projectProvider && v.project === true,
		});
		if (v.copy !== false) {
			await vscode.env.clipboard.writeText(url);
		}
		if (v.open === true) {
			await vscode.env.openExternal(vscode.Uri.parse(url));
		}
		void vscode.window.showInformationMessage(vscode.l10n.t('Snippet created: {0}', url));
	} catch (e) {
		await showError(e, vscode.l10n.t('Creating the snippet failed'));
	}
}
