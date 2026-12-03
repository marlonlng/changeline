import * as vscode from 'vscode';
import type { Repository } from './git/repository';
import { detectHosting } from './hosting/detect';
import { hostingIssueRules, IssueRule, jiraRule, previewIssueRule, youTrackRule } from './shared/issueLinks';
import { config } from './util';
import { showDialog } from './webviews/dialogPanel';

const hosted = new Map<string, IssueRule[]>();

/** Issue navigation rules of a repository: the configured changeline.issueNavigation plus #123 links for GitHub and GitLab remotes. */
export async function issueRules(repo: Repository | undefined): Promise<IssueRule[]> {
	const configured = config<IssueRule[]>('issueNavigation', []).filter((r) => r && typeof r.pattern === 'string' && typeof r.link === 'string' && r.pattern && r.link);
	if (!repo) {
		return configured;
	}
	let rules = hosted.get(repo.root);
	if (!rules) {
		const hosts = (await import('./hosting/service')).knownHosts();
		const target = detectHosting(await repo.getRemotes().catch(() => []), hosts.github, hosts.gitlab);
		rules = target ? hostingIssueRules(target.kind, target.webUrl) : [];
		hosted.set(repo.root, rules);
	}
	return [...configured, ...rules];
}

/** Forgets the rules derived from the remotes, after remotes or settings changed. */
export function forgetIssueRules(): void {
	hosted.clear();
}

/** Saves the rules where the setting is defined: the workspace when it has a value there or a folder is open, else the user settings. */
async function saveRules(rules: IssueRule[]): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('changeline');
	const where = cfg.inspect('issueNavigation');
	const target = where?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : where?.globalValue !== undefined || !vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
	await cfg.update('issueNavigation', rules, target);
}

/** JetBrains' Add / Edit Issue Navigation Link dialog: the issue ID pattern, the link and a preview of both on an example. */
async function editRule(rule?: IssueRule): Promise<IssueRule | undefined> {
	const result = await showDialog(
		{
			title: rule ? vscode.l10n.t('Edit Issue Navigation Link') : vscode.l10n.t('Add Issue Navigation Link'),
			fields: [
				{ id: 'pattern', type: 'text', label: vscode.l10n.t('Issue ID:'), value: rule?.pattern ?? '', placeholder: '[A-Z]+-\\d+', required: true, focus: true, monospace: true, description: vscode.l10n.t('Regular expression of the issue IDs in commit messages') },
				{ id: 'link', type: 'text', label: vscode.l10n.t('Issue link:'), value: rule?.link ?? '', placeholder: 'https://tracker.example.com/issue/$0', required: true, monospace: true, description: vscode.l10n.t('$0 is the whole issue ID, $1… its groups') },
				{ id: 'example', type: 'text', label: vscode.l10n.t('Example:'), value: 'ABC-123', description: vscode.l10n.t('A commit message to try the rule on') },
			],
			okLabel: 'OK',
			width: 600,
			liveValidation: true,
		},
		(v) => {
			const pattern = String(v.pattern ?? '');
			const links = previewIssueRule(String(v.example ?? ''), { pattern, link: String(v.link ?? '') });
			if (!links) {
				return { pattern: vscode.l10n.t('Invalid regular expression') };
			}
			if (!pattern || !String(v.link ?? '').trim()) {
				return {};
			}
			return { 'hint:example': links.length ? links.map((l) => `${l.text} → ${l.url}`).join('\n') : vscode.l10n.t('No issue ID found in the example') };
		},
	);
	return result ? { pattern: String(result.values.pattern).trim(), link: String(result.values.link).trim() } : undefined;
}

/** Asks for the URL of a JIRA or YouTrack server. */
async function serverUrl(title: string): Promise<string | undefined> {
	return vscode.window.showInputBox({
		title,
		prompt: vscode.l10n.t('URL of the server'),
		placeHolder: 'https://tracker.example.com',
		validateInput: (v) => (/^https?:\/\/\S+$/i.test(v.trim()) ? undefined : vscode.l10n.t('Enter a URL starting with http:// or https://')),
	});
}

/**
 * JetBrains' Settings › Version Control › Issue Navigation: the configured rules (`changeline.issueNavigation`) with
 * Add, Edit and Remove, and Add JIRA Pattern / Add YouTrack Pattern that only ask for the server.
 */
export async function configureIssueNavigation(): Promise<void> {
	for (;;) {
		const rules = config<IssueRule[]>('issueNavigation', []).filter((r) => r && typeof r.pattern === 'string' && typeof r.link === 'string');
		type Item = vscode.QuickPickItem & { action: 'add' | 'jira' | 'youtrack' | 'rule'; index?: number };
		const items: Item[] = [
			{ label: vscode.l10n.t('$(add) Add Issue Navigation Link...'), action: 'add' },
			{ label: vscode.l10n.t('$(add) Add JIRA Pattern...'), action: 'jira' },
			{ label: vscode.l10n.t('$(add) Add YouTrack Pattern...'), action: 'youtrack' },
			...(rules.length ? [{ label: vscode.l10n.t('Issue ID → Issue link'), kind: vscode.QuickPickItemKind.Separator, action: 'rule' as const }] : []),
			...rules.map((r, index) => ({ label: r.pattern, description: r.link, action: 'rule' as const, index })),
		];
		const pick = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Issue Navigation'), placeHolder: rules.length ? vscode.l10n.t('Choose a link to edit or remove it') : vscode.l10n.t('No issue navigation links yet') });
		if (!pick) {
			return;
		}
		if (pick.action === 'add') {
			const rule = await editRule();
			if (rule) {
				await saveRules([...rules, rule]);
			}
		} else if (pick.action === 'jira' || pick.action === 'youtrack') {
			const url = await serverUrl(pick.action === 'jira' ? vscode.l10n.t('Add JIRA Pattern') : vscode.l10n.t('Add YouTrack Pattern'));
			if (url) {
				await saveRules([...rules, pick.action === 'jira' ? jiraRule(url) : youTrackRule(url)]);
			}
		} else if (pick.index !== undefined) {
			const edit = vscode.l10n.t('$(edit) Edit...');
			const remove = vscode.l10n.t('$(trash) Remove');
			const choice = await vscode.window.showQuickPick([edit, remove], { title: `${pick.label} → ${pick.description}` });
			if (choice === edit) {
				const rule = await editRule(rules[pick.index]);
				if (rule) {
					await saveRules(rules.map((r, i) => (i === pick.index ? rule : r)));
				}
			} else if (choice === remove) {
				await saveRules(rules.filter((_, i) => i !== pick.index));
			}
		}
	}
}
