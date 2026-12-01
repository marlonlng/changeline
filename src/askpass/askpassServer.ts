import * as path from 'path';
import * as vscode from 'vscode';
import { AskpassCore, classifyPrompt } from './askpassCore';

/** Where the credentials for Git remotes come from, set up by the extension (accounts and the secret storage). */
export interface CredentialSource {
	/** Token and login of a GitHub / GitLab account for a host, if one is signed in. */
	accountToken(host: string): Promise<{ login: string; token: string } | undefined>;
	secrets: vscode.SecretStorage;
}

const passwordKey = (host: string, user: string) => `changeline.gitPassword.${host}.${user}`;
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
					await this.credentials!.secrets.store(passwordKey(hostname, user), value);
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
