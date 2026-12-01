import * as vscode from 'vscode';
import { showError } from '../util';
import { Account, accounts, addAccount, defaultAccount, removeAccount, setDefaultAccount } from './service';

/** JetBrains' Version Control › GitHub / GitLab accounts: Log In with Token, several accounts, Set as Default for the project. */
export async function manageAccounts(): Promise<void> {
	for (;;) {
		const list = accounts();
		const remove = { iconPath: new vscode.ThemeIcon('trash'), tooltip: vscode.l10n.t('Remove Account') };
		const makeDefault = { iconPath: new vscode.ThemeIcon('star-empty'), tooltip: vscode.l10n.t('Set as Default for this project') };
		const label = (a: Account) => `${a.kind === 'gitlab' ? '$(gitlab)' : '$(github)'} ${a.login}`;
		const items: (vscode.QuickPickItem & { account?: Account; add?: boolean })[] = list.map((a) => {
			const isDefault = defaultAccount(a.kind, a.host)?.login === a.login;
			return { label: label(a), description: a.host, detail: isDefault ? vscode.l10n.t('Default account for {0} in this project', a.host) : undefined, account: a, buttons: isDefault ? [remove] : [makeDefault, remove] };
		});
		items.push({ label: vscode.l10n.t('$(add) Log In with Token...'), add: true });
		const qp = vscode.window.createQuickPick<(typeof items)[number]>();
		qp.title = vscode.l10n.t('GitHub and GitLab Accounts');
		qp.items = items;
		const action = await new Promise<{ type: 'add' | 'remove' | 'default'; account?: Account } | undefined>((resolve) => {
			qp.onDidAccept(() => {
				const it = qp.selectedItems[0];
				resolve(it?.add ? { type: 'add' } : it?.account ? { type: 'default', account: it.account } : undefined);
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
	const token = await vscode.window.showInputBox({ title: vscode.l10n.t('Log In with Token'), prompt: vscode.l10n.t('Personal access token for {0}', host), password: true, ignoreFocusOut: true });
	if (!token?.trim()) {
		return;
	}
	try {
		const account = await addAccount(choice.service, host, token.trim());
		void vscode.window.showInformationMessage(vscode.l10n.t('Logged in to {0} as {1}.', host, account.login));
	} catch (e) {
		await showError(e, vscode.l10n.t('Log in failed'));
	}
}
