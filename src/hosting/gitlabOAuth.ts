import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { services } from '../services';
import { config } from '../util';
import { hostFetch } from './http';
import { authorizeUrl, markOAuthToken, OAuthSecret, parseOAuthApplications, pkcePair, serverOrigin } from './oauthToken';

const pending = new Map<string, (code: string | undefined) => void>();

/** The callback of the browser login: `<scheme>://<extension>/gitlab-oauth?code=…&state=…`. */
export function handleOAuthUri(uri: vscode.Uri): boolean {
	if (uri.path !== '/gitlab-oauth') {
		return false;
	}
	const q = new URLSearchParams(uri.query);
	const done = pending.get(q.get('state') ?? '');
	done?.(q.get('code') ?? undefined);
	return true;
}

/** The redirect URI to register in the OAuth application of a GitLab server. */
export function oauthRedirectUri(): string {
	return `${vscode.env.uriScheme}://${services().context.extension.id}/gitlab-oauth`;
}

async function tokenRequest(origin: string, body: Record<string, string>): Promise<{ access_token: string; refresh_token: string; expires_in?: number }> {
	const res = await hostFetch(`${origin}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
	if (!res.ok) {
		throw new Error(vscode.l10n.t('{0} did not accept the login ({1}).', origin, String(res.status)));
	}
	return (await res.json()) as { access_token: string; refresh_token: string; expires_in?: number };
}

const expiry = (expiresIn?: number) => Date.now() + (expiresIn ?? 7200) * 1000;

/** The access token of an OAuth account, refreshed when it is about to expire; `save` stores the renewed secret. */
export async function freshOAuthToken(secret: OAuthSecret, save: (s: OAuthSecret) => Thenable<void>): Promise<string> {
	let current = secret;
	if (current.expires - 60_000 < Date.now()) {
		const t = await tokenRequest(current.server, { client_id: current.clientId, refresh_token: current.refresh, grant_type: 'refresh_token', redirect_uri: current.redirectUri, code_verifier: current.verifier });
		current = { ...current, access: t.access_token, refresh: t.refresh_token ?? current.refresh, expires: expiry(t.expires_in) };
		await save(current);
	}
	markOAuthToken(current.access);
	return current.access;
}

/** The client ID of the OAuth application registered for a server (`changeline.gitlab.oauthApplications`), asked for when there is none. */
async function clientIdFor(origin: string): Promise<string | undefined> {
	const known = parseOAuthApplications(config<string[]>('gitlab.oauthApplications', [])).get(origin);
	if (known) {
		return known;
	}
	const enter = vscode.l10n.t('Enter Client ID...');
	const open = vscode.l10n.t('Open Applications Page');
	const choice = await vscode.window.showInformationMessage(
		vscode.l10n.t('No OAuth application is configured for {0}. Register one there (non-confidential, scopes api and read_user) with the redirect URI {1}, then enter its client ID.', origin, oauthRedirectUri()),
		{ modal: true },
		enter,
		open,
	);
	if (choice === open) {
		await vscode.env.openExternal(vscode.Uri.parse(`${origin}/-/user_settings/applications`));
	}
	if (!choice) {
		return undefined;
	}
	const id = (await vscode.window.showInputBox({ title: vscode.l10n.t('Client ID of the OAuth application on {0}', origin), ignoreFocusOut: true, validateInput: (v) => (v.trim() ? undefined : vscode.l10n.t('Enter the client ID')) }))?.trim();
	if (id) {
		const entries = config<string[]>('gitlab.oauthApplications', []).filter((e) => serverOrigin(e.slice(0, Math.max(0, e.lastIndexOf('=')))) !== origin);
		await vscode.workspace.getConfiguration('changeline').update('gitlab.oauthApplications', [...entries, `${origin}=${id}`], vscode.ConfigurationTarget.Global);
	}
	return id;
}

/**
 * JetBrains' Log In to gitlab.com / Log In to Custom Server: the browser login of GitLab (OAuth 2.0 with PKCE). The
 * authorization page opens in the browser and returns to VS Code; the account keeps a refresh token.
 */
export async function logInToGitLab(server?: string): Promise<{ origin: string; login: string; secret: OAuthSecret } | undefined> {
	const input =
		server ??
		(await vscode.window.showInputBox({
			title: vscode.l10n.t('Log In to Custom Server'),
			prompt: vscode.l10n.t('Server URL'),
			placeHolder: 'https://gitlab.example.com',
			ignoreFocusOut: true,
			validateInput: (v) => (serverOrigin(v) ? undefined : vscode.l10n.t('Enter the URL of the GitLab server')),
		}));
	const origin = input ? serverOrigin(input) : undefined;
	if (!origin) {
		return undefined;
	}
	const clientId = await clientIdFor(origin);
	if (!clientId) {
		return undefined;
	}
	const { verifier, challenge } = pkcePair();
	const state = randomBytes(16).toString('hex');
	const redirectUri = oauthRedirectUri();
	const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Log in to {0} in the browser...', origin), cancellable: true }, async (_p, token) => {
		const result = new Promise<string | undefined>((resolve) => {
			pending.set(state, resolve);
			token.onCancellationRequested(() => resolve(undefined));
			setTimeout(() => resolve(undefined), 5 * 60_000);
		});
		await vscode.env.openExternal(vscode.Uri.parse(authorizeUrl(origin, clientId, redirectUri, state, challenge), true));
		try {
			return await result;
		} finally {
			pending.delete(state);
		}
	});
	if (!code) {
		return undefined;
	}
	const t = await tokenRequest(origin, { client_id: clientId, code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: verifier });
	const me = await hostFetch(`${origin}/api/v4/user`, { headers: { Authorization: `Bearer ${t.access_token}` } });
	if (!me.ok) {
		throw new Error(vscode.l10n.t('{0} did not accept the login ({1}).', origin, String(me.status)));
	}
	const user = (await me.json()) as { username?: string };
	const secret: OAuthSecret = { type: 'oauth', server: origin, clientId, redirectUri, verifier, access: t.access_token, refresh: t.refresh_token, expires: expiry(t.expires_in) };
	markOAuthToken(secret.access);
	return { origin, login: String(user.username ?? 'unknown'), secret };
}
