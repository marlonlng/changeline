import { createHash, randomBytes } from 'crypto';

/** A GitLab account that logged in through the browser (OAuth 2.0 with PKCE), as stored in the secret storage. */
export interface OAuthSecret {
	type: 'oauth';
	server: string;
	clientId: string;
	redirectUri: string;
	verifier: string;
	access: string;
	refresh: string;
	expires: number;
}

/** The OAuth secret of an account, or undefined for an account that stores a plain access token. */
export function parseOAuthSecret(stored: string | undefined): OAuthSecret | undefined {
	if (!stored || !stored.startsWith('{')) {
		return undefined;
	}
	try {
		const v = JSON.parse(stored) as Partial<OAuthSecret>;
		return v.type === 'oauth' && typeof v.access === 'string' && typeof v.server === 'string' ? (v as OAuthSecret) : undefined;
	} catch {
		return undefined;
	}
}

const oauthTokens = new Set<string>();

/** Remembers that a token came from an OAuth login, so GitLab gets it as a bearer token. */
export function markOAuthToken(token: string): void {
	oauthTokens.add(token);
}

/** The authentication header for the GitLab API: personal access tokens as PRIVATE-TOKEN, OAuth tokens as bearer. */
export function gitLabAuthHeaders(token: string | undefined): Record<string, string> {
	if (!token) {
		return {};
	}
	return oauthTokens.has(token) ? { Authorization: `Bearer ${token}` } : { 'PRIVATE-TOKEN': token };
}

const base64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A PKCE code verifier and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
	const verifier = base64url(randomBytes(48));
	return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
}

/** A server URL without path and trailing slash, for matching (https when no scheme is given). */
export function serverOrigin(server: string): string | undefined {
	try {
		return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(server.trim()) ? server.trim() : `https://${server.trim()}`).origin;
	} catch {
		return undefined;
	}
}

/** JetBrains' Custom Server OAuth Applications: one `https://gitlab.example.com=client_id` per entry. */
export function parseOAuthApplications(entries: readonly string[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const entry of entries) {
		const i = entry.lastIndexOf('=');
		const origin = i > 0 ? serverOrigin(entry.slice(0, i)) : undefined;
		const id = i > 0 ? entry.slice(i + 1).trim() : '';
		if (origin && id) {
			out.set(origin, id);
		}
	}
	return out;
}

/** The authorization page of a GitLab server for the PKCE flow. */
export function authorizeUrl(origin: string, clientId: string, redirectUri: string, state: string, challenge: string): string {
	const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', state, scope: 'api read_user', code_challenge: challenge, code_challenge_method: 'S256' });
	return `${origin}/oauth/authorize?${q.toString()}`;
}
