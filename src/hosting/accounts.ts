import * as vscode from 'vscode';
import { config, showError } from '../util';
import { Account, accounts, addAccount, defaultAccount, logInToGitLabAccount, removeAccount, setDefaultAccount } from './service';

/** JetBrains' Version Control › GitHub / GitLab accounts: Log In with Token, several accounts, Set as Default for the project. */
export async function manageAccounts(): Promise<void> {
	for (;;) {
		const list = accounts();
		const remove = { iconPath: new vscode.ThemeIcon('trash'), tooltip: vscode.l10n.t('Remove Account') };
		const makeDefault = { iconPath: new vscode.ThemeIcon('star-empty'), tooltip: vscode.l10n.t('Set as Default for this project') };
		const label = (a: Account) => `${a.kind === 'gitlab' ? '$(gitlab)' : '$(github)'} ${a.login}`;
		const items: (vscode.QuickPickItem & { account?: Account; add?: boolean; viaGitHub?: boolean; gitlab?: 'gitlab.com' | 'custom'; credentialHelper?: boolean })[] = list.map((a) => {
			const isDefault = defaultAccount(a.kind, a.host)?.login === a.login;
			return { label: label(a), description: a.host, detail: isDefault ? vscode.l10n.t('Default account for {0} in this project', a.host) : undefined, account: a, buttons: isDefault ? [remove] : [makeDefault, remove] };
		});
		items.push(
			{ label: vscode.l10n.t('$(github) Log In via GitHub...'), viaGitHub: true },
			{ label: vscode.l10n.t('$(gitlab) Log In to gitlab.com...'), gitlab: 'gitlab.com' },
			{ label: vscode.l10n.t('$(gitlab) Log In to Custom Server...'), gitlab: 'custom' },
			{ label: vscode.l10n.t('$(add) Log In with Token...'), add: true },
		);
		if (config('useCredentialHelper', true)) {
			items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: vscode.l10n.t('$(warning) Git credential helper is enabled, so these accounts are not used for Git operations'), detail: vscode.l10n.t('Select to change changeline.useCredentialHelper'), credentialHelper: true });
		}
		const qp = vscode.window.createQuickPick<(typeof items)[number]>();
		qp.title = vscode.l10n.t('GitHub and GitLab Accounts');
		qp.items = items;
		const action = await new Promise<{ type: 'add' | 'github' | 'gitlab.com' | 'custom' | 'helper' | 'remove' | 'default'; account?: Account } | undefined>((resolve) => {
			qp.onDidAccept(() => {
				const it = qp.selectedItems[0];
				resolve(it?.add ? { type: 'add' } : it?.viaGitHub ? { type: 'github' } : it?.gitlab ? { type: it.gitlab } : it?.credentialHelper ? { type: 'helper' } : it?.account ? { type: 'default', account: it.account } : undefined);
				qp.hide();
			});
			qp.onDidTriggerItemButton((e) => {
				resolve({ type: e.button === remove ? 'remove' : 'default', account: e.item.account });
				qp.hide();
			});
			qp.onDidHide(() => resolve(undefined));
			qp.show();
		});
		qp.dispose();
		if (!action) {
			return;
		}
		if (action.type === 'remove' && action.account) {
			await removeAccount(action.account);
		} else if (action.type === 'default' && action.account) {
			await setDefaultAccount(action.account);
		} else if (action.type === 'add') {
			await logInWithToken();
		} else if (action.type === 'github') {
			await logInViaGitHub();
		} else if (action.type === 'gitlab.com' || action.type === 'custom') {
			try {
				const account = await logInToGitLabAccount(action.type === 'gitlab.com' ? 'https://gitlab.com' : undefined);
				if (account) {
					void vscode.window.showInformationMessage(vscode.l10n.t('Logged in to {0} as {1}.', account.host, account.login));
				}
			} catch (e) {
				showError(e);
			}
		} else if (action.type === 'helper') {
			await vscode.commands.executeCommand('workbench.action.openSettings', 'changeline.useCredentialHelper');
		}
	}
}

async function logInWithToken(): Promise<void> {
	const choice = await vscode.window.showQuickPick(
		[
			{ label: '$(github) GitHub', service: 'github' as const, host: 'github.com' },
			{ label: '$(github) GitHub Enterprise', service: 'github' as const, host: '' },
			{ label: '$(gitlab) GitLab', service: 'gitlab' as const, host: '' },
		],
		{ title: vscode.l10n.t('Log In with Token') },
	);
	if (!choice) {
		return;
	}
	const host = choice.host || (await vscode.window.showInputBox({ title: vscode.l10n.t('Log In with Token'), prompt: vscode.l10n.t('Server'), value: choice.service === 'gitlab' ? 'gitlab.com' : '', ignoreFocusOut: true }))?.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
	if (!host) {
		return;
	}
	await logInWithTokenFor(choice.service, host);
}

/** JetBrains' Log In with Token for a server: the token box with Generate, then the account the token belongs to. */
export async function logInWithTokenFor(service: 'github' | 'gitlab', host: string): Promise<Account | undefined> {
	const token = await askToken(service, host);
	if (!token?.trim()) {
		return undefined;
	}
	try {
		const account = await addAccount(service, host, token.trim());
		void vscode.window.showInformationMessage(vscode.l10n.t('Logged in to {0} as {1}.', host, account.login));
		return account;
	} catch (e) {
		await showError(e, vscode.l10n.t('Log in failed'));
		return undefined;
	}
}

/** Scopes JetBrains asks for: GitHub repo, workflow, gist, read:org, read:user and user:email; GitLab api and read_user. */
export function tokenScopes(service: 'github' | 'gitlab'): string[] {
	return service === 'gitlab' ? ['api', 'read_user'] : ['repo', 'workflow', 'gist', 'read:org', 'read:user', 'user:email'];
}

/** The page that creates a token with these scopes (the Generate link of JetBrains' token dialog). */
export function generateTokenUrl(service: 'github' | 'gitlab', host: string): string {
	const scopes = tokenScopes(service).join(',');
	return service === 'gitlab'
		? `https://${host}/-/user_settings/personal_access_tokens?name=Changeline&scopes=${scopes}`
		: `https://${host}/settings/tokens/new?scopes=${scopes}&description=Changeline`;
}

/** The token box with a Generate button that opens the token page of the server with the needed scopes. */
async function askToken(service: 'github' | 'gitlab', host: string): Promise<string | undefined> {
	const box = vscode.window.createInputBox();
	const generate = { iconPath: new vscode.ThemeIcon('link-external'), tooltip: vscode.l10n.t('Generate...') };
	box.title = vscode.l10n.t('Log In with Token');
	box.prompt = vscode.l10n.t('Personal access token for {0} with the scopes {1}', host, tokenScopes(service).join(', '));
	box.password = true;
	box.ignoreFocusOut = true;
	box.buttons = [generate];
	return new Promise<string | undefined>((resolve) => {
		box.onDidTriggerButton((b) => b === generate && void vscode.env.openExternal(vscode.Uri.parse(generateTokenUrl(service, host))));
		box.onDidAccept(() => {
			resolve(box.value);
			box.hide();
		});
		box.onDidHide(() => {
			resolve(undefined);
			box.dispose();
		});
		box.show();
	});
}

/**
 * JetBrains' Log In via GitHub: the GitHub account of VS Code (browser sign-in) with the scopes the integration needs;
 * VS Code lets the user pick another GitHub account, so several github.com accounts can be added.
 */
export async function logInViaGitHub(): Promise<Account | undefined> {
	try {
		const session = await vscode.authentication.getSession('github', tokenScopes('github'), { createIfNone: true, clearSessionPreference: true });
		const account = await addAccount('github', 'github.com', session.accessToken);
		void vscode.window.showInformationMessage(vscode.l10n.t('Logged in to {0} as {1}.', 'github.com', account.login));
		return account;
	} catch (e) {
		await showError(e, vscode.l10n.t('Log in failed'));
		return undefined;
	}
}
