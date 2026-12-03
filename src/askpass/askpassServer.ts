import * as path from 'path';
import * as vscode from 'vscode';
import { AskpassCore, classifyPrompt } from './askpassCore';

/** Where the credentials for Git remotes come from, set up by the extension (accounts and the secret storage). */
export interface CredentialSource {
	/** Token and login of a GitHub / GitLab account for a host, if one is signed in. */
	accountToken(host: string): Promise<{ login: string; token: string } | undefined>;
	secrets: vscode.SecretStorage;
	/** Where the list of remembered passwords is kept (the secret storage cannot list its keys). */
	index?: vscode.Memento;
}

const passwordKey = (host: string, user: string) => `changeline.gitPassword.${host}.${user}`;
const INDEX_KEY = 'changeline.gitPasswords';

/** A password remembered for a Git remote. */
export interface RememberedPassword {
	host: string;
	user: string;
}

/** The passwords remembered with "Remember", by server and user. */
export function rememberedPasswords(index: vscode.Memento): RememberedPassword[] {
	return index.get<RememberedPassword[]>(INDEX_KEY, []);
}

/** Stores a password of a Git remote in the secret storage and adds it to the list of remembered passwords. */
export async function rememberPassword(secrets: vscode.SecretStorage, index: vscode.Memento | undefined, host: string, user: string, password: string): Promise<void> {
	await secrets.store(passwordKey(host, user), password);
	if (index) {
		const list = rememberedPasswords(index).filter((p) => !(p.host === host && p.user === user));
		await index.update(INDEX_KEY, [...list, { host, user }]);
	}
}

/** Removes remembered passwords from the secret storage and from the list. */
export async function forgetPasswords(secrets: vscode.SecretStorage, index: vscode.Memento, which: RememberedPassword[]): Promise<void> {
	for (const p of which) {
		await secrets.delete(passwordKey(p.host, p.user));
	}
	await index.update(INDEX_KEY, rememberedPasswords(index).filter((p) => !which.some((w) => w.host === p.host && w.user === p.user)));
}

/**
 * JetBrains' "Clear passwords": lists the remembered Git passwords; one of them or all are removed from the secret
 * storage, so git asks again.
 */
export async function forgetPasswordsCommand(secrets: vscode.SecretStorage, index: vscode.Memento): Promise<void> {
	const list = rememberedPasswords(index);
	if (!list.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No Git passwords are remembered.'));
		return;
	}
	const pick = await vscode.window.showQuickPick(
		[
			{ label: vscode.l10n.t('$(trash) All Remembered Passwords'), description: String(list.length), which: list },
			{ label: '', kind: vscode.QuickPickItemKind.Separator, which: [] as RememberedPassword[] },
			...list.map((p) => ({ label: `$(key) ${p.user ? `${p.user}@` : ''}${p.host}`, which: [p] })),
		],
		{ title: vscode.l10n.t('Forget Remembered Git Passwords'), placeHolder: vscode.l10n.t('The password is asked again on the next fetch, pull or push') },
	);
	if (!pick?.which.length) {
		return;
	}
	await forgetPasswords(secrets, index, pick.which);
	failed.clear();
	void vscode.window.showInformationMessage(pick.which.length === 1 ? vscode.l10n.t('Forgot the Git password for {0}.', `${pick.which[0].user ? `${pick.which[0].user}@` : ''}${pick.which[0].host}`) : vscode.l10n.t('Forgot {0} Git passwords.', pick.which.length));
}
const failed = new Set<string>();

/**
 * Git's HTTPS and SSH prompts, answered like JetBrains does: with the token of a GitHub or GitLab account of the host,
 * with a remembered password, or by asking (with "Remember" to keep the password in the secret storage).
 */
export class AskpassServer implements vscode.Disposable {
	private core: AskpassCore;
	private usernames = new Map<string, string>();

	constructor(scriptsDir: string, extensionPath: string, private readonly credentials?: CredentialSource) {
		this.core = new AskpassCore(scriptsDir, path.join(extensionPath, 'dist', 'askpass-main.js'), process.execPath, (p) => this.prompt(p));
	}

	start(): Promise<void> {
		return this.core.start();
	}

	env(): Promise<NodeJS.ProcessEnv> {
		return this.core.env();
	}

	private async prompt(prompt: string): Promise<string | undefined> {
		const kind = classifyPrompt(prompt || vscode.l10n.t('Git credentials'));
		if (kind.yesNo) {
			const choice = await vscode.window.showWarningMessage(prompt, { modal: true }, vscode.l10n.t('Yes'));
			return choice ? 'yes' : 'no';
		}
		const url = parseUrl(kind.host);
		const hostname = url?.hostname;
		const account = hostname && !failed.has(hostname) ? await this.credentials?.accountToken(hostname).catch(() => undefined) : undefined;
		if (!kind.secret && kind.host) {
			if (account) {
				return account.login;
			}
			if (this.usernames.has(kind.host)) {
				return this.usernames.get(kind.host);
			}
		}
		if (kind.secret && account && url && (!url.username || url.username === account.login || url.username === 'x-access-token')) {
			return account.token;
		}
		const user = url?.username || (kind.host && this.usernames.get(kind.host)) || '';
		if (kind.secret && hostname && this.credentials) {
			const stored = await this.credentials.secrets.get(passwordKey(hostname, user));
			if (stored && !failed.has(hostname)) {
				return stored;
			}
		}
		const value = await vscode.window.showInputBox({ title: vscode.l10n.t('Git Authentication'), prompt: prompt || vscode.l10n.t('Git credentials'), password: kind.secret, ignoreFocusOut: true });
		if (value !== undefined && !kind.secret && kind.host) {
			this.usernames.set(kind.host, value);
		}
		if (value && kind.secret && hostname && this.credentials && /password/i.test(prompt)) {
			const remember = vscode.l10n.t('Remember');
			void Promise.resolve(vscode.window.showInformationMessage(vscode.l10n.t('Remember the password for {0}?', `${user ? `${user}@` : ''}${hostname}`), remember)).then(async (c) => {
				if (c === remember) {
					await rememberPassword(this.credentials!.secrets, this.credentials!.index, hostname, user, value);
					failed.delete(hostname);
				}
			});
		}
		return value;
	}

	dispose(): void {
		this.core.dispose();
	}
}

function parseUrl(host: string | undefined): URL | undefined {
	try {
		return host ? new URL(host) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * After git reported that the authentication for a remote failed: the remembered password and the account token of
 * that host are not offered again in this session, so the next attempt asks.
 */
export function markAuthenticationFailed(stderr: string): string | undefined {
	const m = /Authentication failed for '([^']+)'/.exec(stderr) ?? /unable to access '([^']+)': The requested URL returned error: 40[13]/.exec(stderr);
	const host = m && parseUrl(m[1])?.hostname;
	if (host) {
		failed.add(host);
	}
	return host ?? undefined;
}
