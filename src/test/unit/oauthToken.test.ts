import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { authorizeUrl, gitLabAuthHeaders, markOAuthToken, parseOAuthApplications, parseOAuthSecret, pkcePair, serverOrigin } from '../../hosting/oauthToken';

test('GitLab OAuth applications: one server=client_id per entry, matched by origin', () => {
	const apps = parseOAuthApplications(['https://gitlab.example.com=abc123', 'gitlab.other.org/=def', 'broken', '=nohost', 'http://127.0.0.1:8080=local']);
	assert.deepEqual([...apps], [
		['https://gitlab.example.com', 'abc123'],
		['https://gitlab.other.org', 'def'],
		['http://127.0.0.1:8080', 'local'],
	]);
	assert.equal(serverOrigin('https://gitlab.com/some/path/'), 'https://gitlab.com');
	assert.equal(serverOrigin('not a url ::'), undefined);
});

test('GitLab OAuth: PKCE pair, authorization URL and the stored secret', () => {
	const { verifier, challenge } = pkcePair();
	assert.ok(verifier.length >= 43 && /^[A-Za-z0-9_-]+$/.test(verifier));
	assert.equal(challenge, createHash('sha256').update(verifier).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
	const url = new URL(authorizeUrl('https://gitlab.example.com', 'cid', 'vscode://marlonlange.changeline/gitlab-oauth', 'st', challenge));
	assert.equal(url.pathname, '/oauth/authorize');
	assert.deepEqual(Object.fromEntries(url.searchParams), { client_id: 'cid', redirect_uri: 'vscode://marlonlange.changeline/gitlab-oauth', response_type: 'code', state: 'st', scope: 'api read_user', code_challenge: challenge, code_challenge_method: 'S256' });
	assert.equal(parseOAuthSecret('glpat-plain-token'), undefined, 'a plain token is no OAuth secret');
	assert.equal(parseOAuthSecret('{broken'), undefined);
	assert.equal(parseOAuthSecret(JSON.stringify({ type: 'oauth', server: 'https://g', access: 'a' }))?.access, 'a');
});

test('GitLab API authentication: personal access tokens as PRIVATE-TOKEN, OAuth tokens as bearer', () => {
	assert.deepEqual(gitLabAuthHeaders('glpat-x'), { 'PRIVATE-TOKEN': 'glpat-x' });
	markOAuthToken('oauth-access');
	assert.deepEqual(gitLabAuthHeaders('oauth-access'), { Authorization: 'Bearer oauth-access' });
	assert.deepEqual(gitLabAuthHeaders(undefined), {});
});
