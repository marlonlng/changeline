import { strict as assert } from 'node:assert';
import * as http from 'node:http';
import { after, before, test } from 'node:test';
import { detectHosting, githubApiUrl } from '../../hosting/detect';
import { GitHubProvider } from '../../hosting/github';
import { GitLabProvider, lineRange } from '../../hosting/gitlab';
import type { Fetcher } from '../../hosting/types';

interface Call {
	method: string;
	path: string;
	headers: http.IncomingHttpHeaders;
	body?: any;
}

const calls: Call[] = [];
let server: http.Server;
let base: string;
const routes: Record<string, (body: any) => unknown> = {};

before(async () => {
	server = http.createServer((req, res) => {
		let raw = '';
		req.on('data', (d) => (raw += d));
		req.on('end', () => {
			const url = new URL(req.url!, 'http://x');
			let body: any;
			try {
				body = raw ? JSON.parse(raw) : undefined;
			} catch {
				body = raw;
			}
			calls.push({ method: req.method!, path: url.pathname + url.search, headers: req.headers, body });
			const key = `${req.method} ${url.pathname}`;
			const handler = routes[key];
			if (!handler) {
				res.writeHead(404, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ message: `no route ${key}` }));
				return;
			}
			const out = handler(body);
			res.writeHead(out === undefined ? 204 : 200, { 'Content-Type': 'application/json' });
			res.end(out === undefined ? '' : JSON.stringify(out));
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => server.close());

const fetcher: Fetcher = (url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetcher>;

test('detects GitHub, GitHub Enterprise and GitLab remotes', () => {
	assert.deepEqual(detectHosting([{ name: 'origin', fetchUrl: 'git@github.com:acme/site.git' }])?.path, 'acme/site');
	const up = detectHosting([{ name: 'origin', fetchUrl: 'https://github.com/me/site.git' }, { name: 'upstream', fetchUrl: 'https://github.com/acme/site' }]);
	assert.equal(up?.path, 'acme/site');
	assert.equal(up?.remote, 'upstream');
	const ghe = detectHosting([{ name: 'origin', fetchUrl: 'https://git.corp.example/acme/site.git' }], ['git.corp.example']);
	assert.equal(ghe?.apiUrl, 'https://git.corp.example/api/v3');
	const gl = detectHosting([{ name: 'origin', fetchUrl: 'ssh://git@gitlab.com:2222/group/sub/project.git' }]);
	assert.equal(gl?.kind, 'gitlab');
	assert.equal(gl?.path, 'group/sub/project');
	assert.equal(gl?.apiUrl, 'https://gitlab.com/api/v4');
	assert.equal(detectHosting([{ name: 'origin', fetchUrl: 'https://bitbucket.org/a/b.git' }]), undefined);
	const cloud = detectHosting([{ name: 'origin', fetchUrl: 'https://acme.ghe.com/team/app.git' }]);
	assert.equal(cloud?.kind, 'github', 'GitHub Enterprise Cloud with data residency');
	assert.equal(cloud?.apiUrl, 'https://api.acme.ghe.com');
	assert.equal(githubApiUrl('github.com'), 'https://api.github.com');
	assert.equal(githubApiUrl('git.corp.example'), 'https://git.corp.example/api/v3');
});

test('GitHub client: list, details, create, merge, review and line comments', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	const prJson = (n: number, extra: object = {}) => ({
		number: n, title: `PR ${n}`, state: 'open', draft: false, user: { login: 'anna' }, created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-02T10:00:00Z',
		html_url: `https://github.com/acme/site/pull/${n}`, head: { ref: 'feature', sha: 'h1', repo: { full_name: 'acme/site' } }, base: { ref: 'main', sha: 'b1', repo: { full_name: 'acme/site' } },
		labels: [{ name: 'bug' }], body: 'Fixes **things**', ...extra,
	});
	routes['GET /repos/acme/site/pulls'] = () => [prJson(1), prJson(2, { state: 'closed', merged_at: '2026-01-03T00:00:00Z' })];
	const open = await gh.list('all');
	assert.deepEqual(open.map((p) => p.state), ['open', 'merged']);
	assert.equal(calls.at(-1)!.headers.authorization, 'Bearer tok');
	assert.equal((await gh.list('merged')).length, 1);

	routes['GET /repos/acme/site/pulls/1'] = () => prJson(1, { mergeable: true });
	routes['GET /repos/acme/site/pulls/1/commits'] = () => [{ sha: 'c1', commit: { message: 'Do it', author: { name: 'Anna', date: '2026-01-01T11:00:00Z' } } }];
	routes['GET /repos/acme/site/pulls/1/files'] = () => [{ filename: 'a.php', status: 'modified', additions: 3, deletions: 1 }, { filename: 'b.php', previous_filename: 'old.php', status: 'renamed', additions: 0, deletions: 0 }];
	routes['GET /repos/acme/site/issues/1/comments'] = () => [{ id: 5, user: { login: 'jonas' }, created_at: '2026-01-01T12:00:00Z', body: 'Looks good' }];
	routes['GET /repos/acme/site/pulls/1/reviews'] = () => [{ id: 6, user: { login: 'lea' }, state: 'APPROVED', submitted_at: '2026-01-01T13:00:00Z', body: '' }];
	routes['GET /repos/acme/site/pulls/1/comments'] = () => [{ id: 7, user: { login: 'lea' }, created_at: '2026-01-01T12:30:00Z', body: 'Rename this', path: 'a.php', line: 12, side: 'RIGHT', diff_hunk: '@@ -1 +1 @@' }];
	routes['GET /repos/acme/site/pulls/1/requested_reviewers'] = () => ({ users: [{ login: 'marlon' }] });
	routes['GET /repos/acme/site/commits/h1/status'] = () => ({ state: 'success', total_count: 2 });
	const d = await gh.details(1);
	assert.equal(d.files[1].status, 'R');
	assert.equal(d.files[1].origPath, 'old.php');
	assert.deepEqual(d.reviewers.map((r) => `${r.user.login}:${r.state}`).sort(), ['lea:approved', 'marlon:pending']);
	assert.deepEqual(d.timeline.map((t) => t.kind), ['commit', 'comment', 'reviewComment', 'review']);
	assert.equal(d.timeline[2].line, 12);
	assert.equal(d.checks?.state, 'success');

	routes['POST /repos/acme/site/pulls'] = (b) => prJson(3, { title: b.title });
	routes['POST /repos/acme/site/pulls/3/requested_reviewers'] = () => ({});
	const created = await gh.create({ title: 'New', body: 'Body', head: 'feature', base: 'main', draft: true, reviewers: ['lea'] });
	assert.equal(created.number, 3);
	const createCall = calls.find((c) => c.method === 'POST' && c.path === '/repos/acme/site/pulls')!;
	assert.deepEqual(createCall.body, { title: 'New', body: 'Body', head: 'feature', base: 'main', draft: true });
	assert.deepEqual(calls.at(-1)!.body, { reviewers: ['lea'] });

	routes['PUT /repos/acme/site/pulls/1/merge'] = () => ({ merged: true });
	await gh.merge(1, 'squash');
	assert.deepEqual(calls.at(-1)!.body, { merge_method: 'squash' });
	routes['PATCH /repos/acme/site/pulls/1'] = () => prJson(1);
	await gh.setState(1, 'closed');
	assert.deepEqual(calls.at(-1)!.body, { state: 'closed' });
	routes['POST /repos/acme/site/pulls/1/reviews'] = () => ({});
	await gh.review(1, 'request_changes', 'Please fix');
	assert.deepEqual(calls.at(-1)!.body, { event: 'REQUEST_CHANGES', body: 'Please fix' });
	routes['POST /repos/acme/site/pulls/1/comments'] = () => ({});
	await gh.lineComment(1, { body: 'Nit', path: 'a.php', line: 4, side: 'RIGHT', commitSha: 'h1', baseSha: 'b1' });
	assert.deepEqual(calls.at(-1)!.body, { body: 'Nit', commit_id: 'h1', path: 'a.php', line: 4, side: 'RIGHT' });
	routes['POST /repos/acme/site/pulls/1/comments/7/replies'] = () => ({});
	await gh.lineComment(1, { body: 'Done', path: 'a.php', line: 12, side: 'RIGHT', commitSha: 'h1', baseSha: 'b1', inReplyTo: '7' });
	assert.equal(calls.at(-1)!.path, '/repos/acme/site/pulls/1/comments/7/replies');
	assert.equal(gh.headRefSpec(9), 'refs/pull/9/head');

	routes['GET /user'] = () => ({ login: 'marlon', name: 'Marlon' });
	assert.equal((await gh.currentUser()).login, 'marlon');
	delete routes['GET /repos/acme/site/pulls/1'];
	await assert.rejects(() => gh.details(1), /no route/);
});

test('GitLab client: merge requests with discussions and approvals', async () => {
	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	const enc = encodeURIComponent('group/project');
	const p = `/projects/${enc}`;
	const mrJson = (iid: number, extra: object = {}) => ({
		iid, title: `MR ${iid}`, state: 'opened', author: { username: 'anna' }, created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-02T10:00:00Z',
		web_url: `https://gitlab.com/group/project/-/merge_requests/${iid}`, source_branch: 'feature', target_branch: 'main', sha: 'h1', labels: [], description: 'Desc',
		diff_refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' }, reviewers: [{ username: 'lea' }], merge_status: 'can_be_merged', head_pipeline: { status: 'failed' }, ...extra,
	});
	routes[`GET /projects/group%2Fproject/merge_requests`] = () => [mrJson(4), mrJson(5, { state: 'merged' })];
	const list = await gl.list('all');
	assert.deepEqual(list.map((m) => `${m.number}:${m.state}`), ['4:open', '5:merged']);
	assert.equal(calls.at(-1)!.headers['private-token'], 'gltok');
	assert.ok(calls.some((c) => /merge_requests\?state=all/.test(c.path)));

	routes[`GET /projects/group%2Fproject/merge_requests/4`] = () => mrJson(4);
	routes[`GET /projects/group%2Fproject/merge_requests/4/commits`] = () => [{ id: 'c1', message: 'Work', author_name: 'Anna', created_at: '2026-01-01T11:00:00Z' }];
	routes[`GET /projects/group%2Fproject/merge_requests/4/changes`] = () => ({ changes: [{ new_path: 'x.ts', old_path: 'x.ts', new_file: true, diff: '+a\n+b\n' }] });
	routes[`GET /projects/group%2Fproject/merge_requests/4/notes`] = () => [
		{ id: 11, author: { username: 'lea' }, created_at: '2026-01-01T12:00:00Z', body: 'Line note' },
		{ id: 12, author: { username: 'jonas' }, created_at: '2026-01-01T12:05:00Z', body: 'General' },
	];
	routes[`GET /projects/group%2Fproject/merge_requests/4/approvals`] = () => ({ approved_by: [{ user: { username: 'lea' } }] });
	routes[`GET /projects/group%2Fproject/merge_requests/4/discussions`] = () => [{ id: 'd1', notes: [{ id: 11, position: { new_path: 'x.ts', new_line: 2 } }] }];
	const d = await gl.details(4);
	assert.equal(d.files[0].status, 'A');
	assert.equal(d.files[0].additions, 2);
	assert.equal(d.reviewers[0].state, 'approved');
	const note = d.timeline.find((t) => t.id === '11')!;
	assert.equal(note.kind, 'reviewComment');
	assert.equal(note.line, 2);
	assert.equal(d.checks?.state, 'failure');
	assert.equal(d.mergeable, true);

	routes[`POST /projects/group%2Fproject/merge_requests`] = (b) => mrJson(6, { title: b.title });
	routes['GET /users'] = () => [{ id: 42, username: 'lea' }];
	const created = await gl.create({ title: 'New', body: 'B', head: 'feature', base: 'main', draft: true, reviewers: ['lea'] });
	assert.equal(created.title, 'Draft: New');
	assert.deepEqual(calls.at(-1)!.body.reviewer_ids, [42]);

	routes[`POST /projects/group%2Fproject/merge_requests/4/approve`] = () => ({});
	await gl.review(4, 'approve', '');
	assert.equal(calls.at(-1)!.path, `${p}/merge_requests/4/approve`.replace(enc, 'group%2Fproject'));
	routes[`PUT /projects/group%2Fproject/merge_requests/4/merge`] = () => ({});
	await gl.merge(4, 'squash');
	assert.deepEqual(calls.at(-1)!.body, { squash: true });
	routes[`POST /projects/group%2Fproject/merge_requests/4/discussions`] = () => ({});
	await gl.lineComment(4, { body: 'Hmm', path: 'x.ts', line: 1, side: 'RIGHT', commitSha: 'h1', baseSha: 'b1' });
	assert.equal(calls.at(-1)!.body.position.new_line, 1);
	assert.equal(calls.at(-1)!.body.position.start_sha, 's1');
	routes[`POST /projects/group%2Fproject/merge_requests/4/discussions/d1/notes`] = () => ({});
	await gl.lineComment(4, { body: 'Reply', path: 'x.ts', line: 2, side: 'RIGHT', commitSha: 'h1', baseSha: 'b1', inReplyTo: 'd:d1' });
	assert.match(calls.at(-1)!.path, /discussions\/d1\/notes$/);
	routes[`PUT /projects/group%2Fproject/merge_requests/4`] = () => mrJson(4);
	await gl.setState(4, 'closed');
	assert.deepEqual(calls.at(-1)!.body, { state_event: 'close' });
	assert.equal(gl.headRefSpec(4), 'refs/merge-requests/4/head');
});

test('GitHub client: review state, metadata, ready for review, resolve, viewed and pending review', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	const pr7 = { number: 7, title: 'PR 7', state: 'open', draft: true, user: { login: 'anna' }, created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-01T10:00:00Z', html_url: 'https://github.com/acme/site/pull/7', head: { ref: 'f', sha: 'h7', repo: { full_name: 'acme/site' } }, base: { ref: 'main', sha: 'b7', repo: { full_name: 'acme/site' } }, labels: [], assignees: [{ login: 'lea' }], body: '' };
	routes['GET /repos/acme/site/pulls/7'] = () => pr7;
	routes['GET /repos/acme/site/pulls/7/commits'] = () => [];
	routes['GET /repos/acme/site/pulls/7/files'] = () => [{ filename: 'a.php', status: 'modified', additions: 1, deletions: 1 }, { filename: 'b.php', status: 'modified', additions: 1, deletions: 0 }];
	routes['GET /repos/acme/site/issues/7/comments'] = () => [];
	routes['GET /repos/acme/site/pulls/7/reviews'] = () => [];
	routes['GET /repos/acme/site/pulls/7/comments'] = () => [{ id: 70, user: { login: 'lea' }, created_at: '2026-01-01T12:00:00Z', body: '```suggestion\nfoo();\n```', path: 'a.php', line: 3, start_line: 2, side: 'RIGHT' }];
	routes['GET /repos/acme/site/pulls/7/requested_reviewers'] = () => ({ users: [{ login: 'lea' }, { login: 'old' }] });
	routes['GET /repos/acme/site/commits/h7/status'] = () => ({ state: 'pending', total_count: 0 });
	const mutations: { query: string; variables: any }[] = [];
	routes['POST /graphql'] = (b) => {
		if (b.query.includes('reviewThreads')) {
			return { data: { repository: { pullRequest: { id: 'PR_7', reviewThreads: { nodes: [{ id: 'T70', isResolved: true, comments: { nodes: [{ databaseId: 70 }] } }] }, files: { nodes: [{ path: 'a.php', viewerViewedState: 'VIEWED' }, { path: 'b.php', viewerViewedState: 'UNVIEWED' }] } } } } };
		}
		mutations.push(b);
		return { data: {} };
	};
	const d = await gh.details(7);
	assert.deepEqual(d.assignees.map((u) => u.login), ['lea']);
	assert.deepEqual(d.files.map((f) => f.viewed), [true, false]);
	const rc = d.timeline.find((t) => t.kind === 'reviewComment')!;
	assert.deepEqual([rc.resolved, rc.startLine], [true, 2]);

	await gh.resolveThread(7, '70', false);
	assert.match(mutations.at(-1)!.query, /unresolveReviewThread/);
	assert.equal(mutations.at(-1)!.variables.id, 'T70');
	assert.equal(await gh.setViewed(7, 'b.php', true), true);
	assert.match(mutations.at(-1)!.query, /markFileAsViewed/);
	assert.deepEqual(mutations.at(-1)!.variables, { id: 'PR_7', path: 'b.php' });
	await gh.markReady(7);
	assert.match(mutations.at(-1)!.query, /markPullRequestReadyForReview/);

	routes['PATCH /repos/acme/site/pulls/7'] = () => pr7;
	routes['PATCH /repos/acme/site/issues/7'] = () => ({});
	routes['POST /repos/acme/site/pulls/7/requested_reviewers'] = () => ({});
	routes['DELETE /repos/acme/site/pulls/7/requested_reviewers'] = () => ({});
	const before = calls.length;
	await gh.update(7, { title: 'Better', labels: ['bug'], assignees: ['anna'], reviewers: ['lea', 'max'] });
	const made = calls.slice(before).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`);
	assert.deepEqual(made, [
		'PATCH /repos/acme/site/pulls/7 {"title":"Better"}',
		'PATCH /repos/acme/site/issues/7 {"labels":["bug"],"assignees":["anna"]}',
		'POST /repos/acme/site/pulls/7/requested_reviewers {"reviewers":["max"]}',
		'DELETE /repos/acme/site/pulls/7/requested_reviewers {"reviewers":["old"]}',
	]);

	routes['POST /repos/acme/site/pulls/7/reviews'] = () => ({});
	await gh.submitReview(7, 'request_changes', 'See comments', [{ body: 'Nit', path: 'a.php', line: 4, side: 'RIGHT', commitSha: 'h7', baseSha: 'b7' }]);
	assert.deepEqual(calls.at(-1)!.body, { event: 'REQUEST_CHANGES', body: 'See comments', commit_id: 'h7', comments: [{ path: 'a.php', line: 4, side: 'RIGHT', body: 'Nit' }] });

	routes['GET /repos/acme/site/labels'] = () => [{ name: 'bug' }, { name: 'docs' }];
	routes['GET /repos/acme/site/assignees'] = () => [{ login: 'anna' }, { login: 'lea' }];
	assert.deepEqual(await gh.candidates('labels'), ['bug', 'docs']);
	assert.deepEqual(await gh.candidates('users'), ['anna', 'lea']);
});

test('GitLab client: metadata, ready, resolve and pending review', async () => {
	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	const p = '/projects/group%2Fproject';
	routes[`PUT ${p}/merge_requests/8`] = () => ({});
	routes['GET /users'] = (b) => [{ id: 42, username: 'lea' }];
	await gl.update(8, { title: 'T', body: 'D', labels: ['a', 'b'], assignees: ['lea'], reviewers: ['lea'] });
	assert.deepEqual(calls.at(-1)!.body, { title: 'T', description: 'D', labels: 'a,b', assignee_ids: [42], reviewer_ids: [42] });
	await gl.markReady(8, 'Draft: Make it work');
	assert.deepEqual(calls.at(-1)!.body, { title: 'Make it work' });
	routes[`PUT ${p}/merge_requests/8/discussions/d9`] = () => ({});
	await gl.resolveThread(8, 'd:d9', true);
	assert.deepEqual(calls.at(-1)!.body, { resolved: true });
	assert.equal(await gl.setViewed(), false);
	routes[`GET ${p}/merge_requests/8`] = () => ({ iid: 8, diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' } });
	routes[`POST ${p}/merge_requests/8/discussions`] = () => ({});
	routes[`POST ${p}/merge_requests/8/approve`] = () => ({});
	const before = calls.length;
	await gl.submitReview(8, 'approve', '', [{ body: 'One', path: 'x.ts', line: 1, side: 'RIGHT', commitSha: 'h', baseSha: 'b' }]);
	assert.deepEqual(calls.slice(before).filter((c) => c.method === 'POST').map((c) => c.path), [`${p}/merge_requests/8/discussions`, `${p}/merge_requests/8/approve`]);
	routes[`GET ${p}/labels`] = () => [{ name: 'feature' }];
	routes[`GET ${p}/members/all`] = () => [{ username: 'anna' }];
	assert.deepEqual(await gl.candidates('labels'), ['feature']);
	assert.deepEqual(await gl.candidates('users'), ['anna']);
});

test('GitHub client: list page with review decisions, create with assignees and labels, checks, protection, reactions, revoke approval, multi-line comment', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	const mk = (n: number) => ({ number: n, title: `PR ${n}`, state: 'open', draft: false, user: { login: 'anna' }, created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-02T10:00:00Z', html_url: `https://github.com/acme/site/pull/${n}`, head: { ref: `f${n}`, sha: `h${n}` }, base: { ref: 'main' }, labels: [{ name: 'bug' }], assignees: [{ login: 'lea' }], requested_reviewers: [{ login: 'max' }] });
	routes['GET /repos/acme/site/pulls'] = () => [mk(21), mk(22)];
	routes['POST /graphql'] = () => ({ data: { repository: { p21: { reviewDecision: 'APPROVED' }, p22: { reviewDecision: 'CHANGES_REQUESTED' } } } });
	const page = await gh.list('open', 2);
	assert.match(calls.filter((c) => c.path.startsWith('/repos/acme/site/pulls?')).at(-1)!.path, /page=2/);
	assert.deepEqual(page.map((p) => [p.reviewDecision, p.assigneeLogins, p.requestedReviewers]), [['approved', ['lea'], ['max']], ['changes_requested', ['lea'], ['max']]]);

	routes['POST /repos/acme/site/pulls'] = () => mk(23);
	routes['POST /repos/acme/site/issues/23/assignees'] = () => ({});
	routes['POST /repos/acme/site/issues/23/labels'] = () => ({});
	const before = calls.length;
	await gh.create({ title: 'T', body: 'B', head: 'f23', base: 'main', draft: false, reviewers: [], assignees: ['lea'], labels: ['bug'] });
	assert.deepEqual(calls.slice(before).map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body ?? null)}`).slice(1), ['POST /repos/acme/site/issues/23/assignees {"assignees":["lea"]}', 'POST /repos/acme/site/issues/23/labels {"labels":["bug"]}']);

	routes['GET /repos/acme/site/commits/abc/check-runs'] = () => ({ check_runs: [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'failure' }] });
	routes['GET /repos/acme/site/commits/abc/status'] = () => ({ statuses: [{ state: 'success' }] });
	assert.deepEqual(await gh.commitChecks('abc'), { state: 'failure', total: 3, url: 'https://github.com/acme/site/commit/abc' });

	routes['GET /repos/acme/site/issues/12'] = () => ({ title: 'Broken link', state: 'open' });
	routes['GET /repos/acme/site/pulls/13'] = () => ({ title: 'Fix link', state: 'closed', merged_at: '2026-01-01T00:00:00Z' });
	assert.deepEqual(await gh.issueInfo('https://github.com/acme/site/issues/12'), { title: 'Broken link', state: 'open' });
	assert.deepEqual(await gh.issueInfo('https://github.com/acme/site/pull/13'), { title: 'Fix link', state: 'merged' });
	assert.equal(await gh.issueInfo('https://jira.example/browse/X-1'), undefined);

	routes['GET /repos/acme/site/branches'] = () => [{ name: 'main' }, { name: 'release/1' }];
	assert.deepEqual(await gh.protectedBranches(), ['main', 'release/1']);

	routes['POST /repos/acme/site/issues/comments/5/reactions'] = () => ({});
	await gh.react(21, { id: 'c5', kind: 'comment', createdAt: '' }, 'heart');
	assert.deepEqual([calls.at(-1)!.path, calls.at(-1)!.body], ['/repos/acme/site/issues/comments/5/reactions', { content: 'heart' }]);

	routes['GET /user'] = () => ({ login: 'me' });
	routes['GET /repos/acme/site/pulls/21/reviews'] = () => [{ id: 9, user: { login: 'me' }, state: 'APPROVED' }];
	routes['PUT /repos/acme/site/pulls/21/reviews/9/dismissals'] = () => ({});
	await gh.revokeApproval(21);
	assert.equal(calls.at(-1)!.path, '/repos/acme/site/pulls/21/reviews/9/dismissals');

	routes['POST /repos/acme/site/pulls/21/comments'] = () => ({});
	await gh.lineComment(21, { body: 'range', path: 'a.ts', line: 9, startLine: 5, side: 'RIGHT', commitSha: 'h21', baseSha: 'b' });
	assert.deepEqual(calls.at(-1)!.body, { body: 'range', commit_id: 'h21', path: 'a.ts', line: 9, side: 'RIGHT', start_line: 5, start_side: 'RIGHT' });
});

test('GitLab client: create with assignees, labels, squash and source branch removal, pipelines, revoke approval, award emoji', async () => {
	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	const p = '/projects/group%2Fproject';
	routes['GET /users'] = () => [{ id: 42, username: 'lea' }];
	routes[`POST ${p}/merge_requests`] = () => ({ iid: 31, title: 'T', state: 'opened', author: { username: 'me' }, source_branch: 'f', target_branch: 'main', labels: [] });
	await gl.create({ title: 'T', body: 'B', head: 'f', base: 'main', draft: false, reviewers: [], assignees: ['lea'], labels: ['a', 'b'], squash: true, removeSourceBranch: true });
	const body = calls.filter((c) => c.method === 'POST' && c.path === `${p}/merge_requests`).at(-1)!.body;
	assert.deepEqual([body.assignee_ids, body.labels, body.squash, body.remove_source_branch], [[42], 'a,b', true, true]);
	routes[`GET ${p}/pipelines`] = () => [{ status: 'running', web_url: 'https://gitlab.com/p/1' }];
	assert.deepEqual(await gl.commitChecks('abc'), { state: 'pending', url: 'https://gitlab.com/p/1' });
	routes[`GET ${p}/issues/5`] = () => ({ title: 'Crash', state: 'opened' });
	routes[`GET ${p}/merge_requests/6`] = () => ({ title: 'Fix crash', state: 'merged' });
	assert.deepEqual(await gl.issueInfo('https://gitlab.com/group/project/-/issues/5'), { title: 'Crash', state: 'open' });
	assert.deepEqual(await gl.issueInfo('https://gitlab.com/group/project/-/merge_requests/6'), { title: 'Fix crash', state: 'merged' });
	routes[`POST ${p}/merge_requests/31/unapprove`] = () => ({});
	await gl.revokeApproval(31);
	assert.equal(calls.at(-1)!.path, `${p}/merge_requests/31/unapprove`);
	routes[`POST ${p}/merge_requests/31/notes/77/award_emoji`] = () => ({});
	await gl.react(31, { id: '77', kind: 'comment', createdAt: '' }, '+1');
	assert.deepEqual(calls.at(-1)!.body, { name: 'thumbsup' });
	routes[`GET ${p}/protected_branches`] = () => [{ name: 'main' }];
	assert.deepEqual(await gl.protectedBranches(), ['main']);
});

test('GitLab: line ranges from the diff, approvals in the list, reaction counts in the timeline', async () => {
	const diff = '@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n';
	const range = lineRange('x.ts', diff, 'RIGHT', 2, 3) as { start: { line_code: string; new_line: number }; end: { line_code: string } };
	assert.match(range.start.line_code, /^[0-9a-f]{40}_3_2$/);
	assert.match(range.end.line_code, /^[0-9a-f]{40}_3_3$/);
	assert.equal(lineRange('x.ts', diff, 'RIGHT', 2, 9), undefined);

	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	const p = '/projects/group%2Fproject';
	const mk = (iid: number) => ({ iid, title: `MR ${iid}`, state: 'opened', author: { username: 'me' }, source_branch: `f${iid}`, target_branch: 'main', labels: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
	routes[`GET ${p}/merge_requests`] = () => [mk(41), mk(42)];
	routes[`GET ${p}/merge_requests/41/approvals`] = () => ({ approved_by: [{ user: { username: 'lea' } }] });
	routes[`GET ${p}/merge_requests/42/approvals`] = () => ({ approved_by: [] });
	assert.deepEqual((await gl.list('open')).map((m) => m.reviewDecision), ['approved', 'review_required']);
});

test('GitHub account calls: create repository, gist and list repositories', async () => {
	const { createGitHubRepository, createGist, listUserRepositories } = await import('../../hosting/github');
	routes['POST /user/repos'] = (b) => ({ clone_url: `https://github.com/me/${b.name}.git`, ssh_url: `git@github.com:me/${b.name}.git`, html_url: `https://github.com/me/${b.name}`, full_name: `me/${b.name}` });
	const r = await createGitHubRepository(base, 'tok', fetcher, { name: 'site', description: 'd', private: true });
	assert.equal(r.fullName, 'me/site');
	assert.deepEqual(calls.at(-1)!.body, { name: 'site', description: 'd', private: true, auto_init: false });
	routes['POST /orgs/acme/repos'] = (b) => ({ clone_url: `https://github.com/acme/${b.name}.git`, ssh_url: '', html_url: '', full_name: `acme/${b.name}` });
	assert.equal((await createGitHubRepository(base, 'tok', fetcher, { name: 'x', description: '', private: false, org: 'acme' })).fullName, 'acme/x');
	routes['POST /gists'] = () => ({ html_url: 'https://gist.github.com/abc' });
	assert.equal(await createGist(base, 'tok', fetcher, { files: { 'a.php': '<?php' }, description: 'snippet', public: false }), 'https://gist.github.com/abc');
	assert.deepEqual(calls.at(-1)!.body, { description: 'snippet', public: false, files: { 'a.php': { content: '<?php' } } });
	routes['GET /user/repos'] = () => [{ full_name: 'me/site', clone_url: 'c', ssh_url: 's', private: true, updated_at: '2026-01-01T00:00:00Z' }];
	const list = await listUserRepositories(base, 'tok', fetcher);
	assert.equal(list[0].fullName, 'me/site');
	assert.match(calls.at(-1)!.path, /affiliation=owner/);
});

test('GitHub and GitLab: edit and delete own comments', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	routes['PATCH /repos/acme/site/issues/comments/5'] = () => ({});
	routes['PATCH /repos/acme/site/pulls/comments/77'] = () => ({});
	routes['PUT /repos/acme/site/pulls/21/reviews/9'] = () => ({});
	routes['DELETE /repos/acme/site/pulls/comments/77'] = () => ({});
	await gh.editComment(21, { id: 'c5', kind: 'comment', createdAt: '' }, 'edited');
	assert.deepEqual([calls.at(-1)!.method, calls.at(-1)!.path, calls.at(-1)!.body], ['PATCH', '/repos/acme/site/issues/comments/5', { body: 'edited' }]);
	await gh.editComment(21, { id: '77', kind: 'reviewComment', createdAt: '' }, 'line edited');
	assert.equal(calls.at(-1)!.path, '/repos/acme/site/pulls/comments/77');
	await gh.editComment(21, { id: 'r9', kind: 'review', createdAt: '' }, 'review text');
	assert.deepEqual([calls.at(-1)!.method, calls.at(-1)!.path], ['PUT', '/repos/acme/site/pulls/21/reviews/9']);
	await gh.deleteComment(21, { id: '77', kind: 'reviewComment', createdAt: '' });
	assert.deepEqual([calls.at(-1)!.method, calls.at(-1)!.path], ['DELETE', '/repos/acme/site/pulls/comments/77']);

	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	routes['PUT /projects/group%2Fproject/merge_requests/3/notes/41'] = () => ({});
	routes['DELETE /projects/group%2Fproject/merge_requests/3/notes/41'] = () => ({});
	await gl.editComment(3, { id: '41', kind: 'comment', createdAt: '' }, 'note edited');
	assert.deepEqual([calls.at(-1)!.method, calls.at(-1)!.body], ['PUT', { body: 'note edited' }]);
	await gl.deleteComment(3, { id: '41', kind: 'comment', createdAt: '' });
	assert.equal(calls.at(-1)!.method, 'DELETE');
});

test('GitLab uploads and snippets, GitHub fork parent', async () => {
	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	routes['POST /projects/group%2Fproject/uploads'] = () => ({ markdown: '![shot](/uploads/abc/shot.png)' });
	assert.equal(await gl.uploadFile('shot.png', new Uint8Array([1, 2, 3])), '![shot](/uploads/abc/shot.png)');
	assert.equal(calls.at(-1)!.headers['private-token'], 'gltok');
	assert.match(String(calls.at(-1)!.body), /filename="shot\.png"/);
	routes['POST /snippets'] = () => ({ web_url: 'https://gitlab.com/-/snippets/7' });
	routes['POST /projects/group%2Fproject/snippets'] = () => ({ web_url: 'https://gitlab.com/group/project/-/snippets/8' });
	assert.equal(await gl.createSnippet({ title: 'T', description: 'D', visibility: 'internal', files: [{ name: 'a.ts', content: 'x' }], inProject: false }), 'https://gitlab.com/-/snippets/7');
	assert.deepEqual(calls.at(-1)!.body, { title: 'T', description: 'D', visibility: 'internal', files: [{ file_path: 'a.ts', content: 'x' }] });
	assert.equal(await gl.createSnippet({ title: 'T', description: '', visibility: 'private', files: [{ name: 'b.ts', content: 'y' }], inProject: true }), 'https://gitlab.com/group/project/-/snippets/8');
	routes['POST /projects/other%2Fthing/snippets'] = () => ({ web_url: 'https://gitlab.com/other/thing/-/snippets/9' });
	assert.equal(await gl.createSnippet({ title: 'T', description: '', visibility: 'private', files: [{ name: 'c.ts', content: 'z' }], inProject: 'other/thing' }), 'https://gitlab.com/other/thing/-/snippets/9', 'a snippet in another project');
	routes['GET /projects'] = () => [{ path_with_namespace: 'group/project' }, { path_with_namespace: 'other/thing' }];
	assert.deepEqual(await gl.memberProjects(), ['group/project', 'other/thing']);

	const gh = new GitHubProvider(base, 'https://github.com/me/fork', 'me', 'fork', async () => 'tok', fetcher);
	routes['GET /repos/me/fork'] = () => ({ full_name: 'me/fork', parent: { full_name: 'acme/site', clone_url: 'https://github.com/acme/site.git', ssh_url: 'git@github.com:acme/site.git', default_branch: 'develop' } });
	assert.deepEqual(await gh.forkParent(), { cloneUrl: 'https://github.com/acme/site.git', sshUrl: 'git@github.com:acme/site.git', defaultBranch: 'develop', fullName: 'acme/site' });
});

test('GitHub and GitLab: re-request review', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	routes['POST /repos/acme/site/pulls/4/requested_reviewers'] = () => ({});
	await gh.rerequestReview(4, ['lea', 'jonas']);
	assert.deepEqual(calls.at(-1)?.body, { reviewers: ['lea', 'jonas'] });

	const gl = new GitLabProvider(`${base}/api/v4`, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	routes['GET /api/v4/users'] = () => [{ id: 42, username: 'lea' }];
	routes['POST /api/graphql'] = () => ({ data: { mergeRequestReviewerRereview: { errors: [] } } });
	await gl.rerequestReview(7, ['lea']);
	const call = calls.at(-1)!;
	assert.equal(call.headers.authorization, 'Bearer gltok');
	assert.match(call.body.query, /mergeRequestReviewerRereview/);
	assert.deepEqual(call.body.variables, { projectPath: 'group/project', iid: '7', userId: 'gid://gitlab/User/42' });
	routes['POST /api/graphql'] = () => ({ data: { mergeRequestReviewerRereview: { errors: ['not a reviewer'] } } });
	await assert.rejects(gl.rerequestReview(7, ['lea']), /not a reviewer/);
});

test('GitHub and GitLab: list filtered and sorted by the server', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	routes['POST /graphql'] = () => ({
		data: {
			search: {
				nodes: [
					{ number: 5, title: 'Old fix', state: 'OPEN', isDraft: false, merged: false, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-02T00:00:00Z', url: 'https://github.com/acme/site/pull/5', headRefName: 'fix', headRefOid: 'h5', baseRefName: 'main', reviewDecision: 'APPROVED', author: { login: 'anna' }, headRepository: { url: 'https://github.com/acme/site', nameWithOwner: 'acme/site' }, baseRepository: { nameWithOwner: 'acme/site' }, labels: { nodes: [{ name: 'bug' }] }, comments: { totalCount: 3 }, assignees: { nodes: [{ login: 'jonas' }] }, reviewRequests: { nodes: [{ requestedReviewer: { login: 'lea' } }] } },
				],
			},
		},
	});
	const found = await gh.search('open', { author: 'anna', label: 'needs review', reviewer: 'lea', sort: 'oldest', text: 'fix' });
	const q = calls.at(-1)!.body.variables.q as string;
	for (const part of ['repo:acme/site', 'is:pr', 'is:open', 'author:anna', 'label:"needs review"', 'review-requested:lea', 'sort:created-asc', 'fix']) {
		assert.ok(q.includes(part), `${part} in ${q}`);
	}
	assert.deepEqual(found.map((p) => [p.number, p.headRef, p.labels, p.assigneeLogins, p.requestedReviewers, p.reviewDecision, p.commentsCount]), [[5, 'fix', ['bug'], ['jonas'], ['lea'], 'approved', 3]]);

	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	routes['GET /projects/group%2Fproject/merge_requests'] = () => [];
	await gl.search('merged', { author: 'anna', assignee: 'jonas', reviewer: 'lea', label: 'bug', text: 'fix', sort: 'oldest' });
	const url = new URL(calls.at(-1)!.path, 'http://x');
	assert.deepEqual(Object.fromEntries(url.searchParams), { state: 'merged', per_page: '100', order_by: 'created_at', sort: 'asc', page: '1', author_username: 'anna', labels: 'bug', assignee_username: 'jonas', reviewer_username: 'lea', search: 'fix' });
});

test('GitLab: project paging, reviewer states, merge request from a fork', async () => {
	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	routes['GET /projects'] = () => {
		const page = Number(new URL(calls.at(-1)!.path, 'http://x').searchParams.get('page'));
		return Array.from({ length: page === 1 ? 100 : 5 }, (_, i) => ({ path_with_namespace: `g/p${page}-${i}` }));
	};
	const projects = await gl.memberProjects();
	assert.equal(projects.length, 105, 'all pages of 100 projects');
	assert.deepEqual([projects[0], projects[100]], ['g/p1-0', 'g/p2-0']);
	assert.deepEqual(calls.filter((c) => c.path.startsWith('/projects?')).slice(-2).map((c) => new URL(c.path, 'http://x').searchParams.get('page')), ['1', '2']);

	const mrJson = { iid: 8, title: 'MR 8', state: 'opened', author: { username: 'anna' }, created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-01T10:00:00Z', web_url: 'https://gitlab.com/group/project/-/merge_requests/8', source_branch: 'f', target_branch: 'main', sha: 'h8', labels: [], diff_refs: { base_sha: 'b8' }, reviewers: [{ username: 'lea' }, { username: 'max' }, { username: 'ute' }, { username: 'tom' }], user: { can_merge: false } };
	routes['GET /projects/group%2Fproject/merge_requests/8'] = () => mrJson;
	routes['GET /projects/group%2Fproject/merge_requests/8/commits'] = () => [];
	routes['GET /projects/group%2Fproject/merge_requests/8/changes'] = () => ({ changes: [] });
	routes['GET /projects/group%2Fproject/merge_requests/8/notes'] = () => [];
	routes['GET /projects/group%2Fproject/merge_requests/8/approvals'] = () => ({ approved_by: [{ user: { username: 'ute' } }] });
	routes['GET /projects/group%2Fproject/merge_requests/8/discussions'] = () => [];
	routes['GET /projects/group%2Fproject/merge_requests/8/reviewers'] = () => [
		{ user: { username: 'lea' }, state: 'requested_changes' },
		{ user: { username: 'max' }, state: 'reviewed' },
		{ user: { username: 'ute' }, state: 'unreviewed' },
		{ user: { username: 'tom' }, state: 'unreviewed' },
	];
	const d = await gl.details(8);
	assert.deepEqual(d.reviewers.map((r) => `${r.user.login}:${r.state}`), ['lea:changes_requested', 'max:commented', 'ute:approved', 'tom:pending']);
	assert.deepEqual([d.canMerge, d.canUpdate], [false, false], 'merge and close need user.can_merge');

	routes['GET /projects/group%2Fproject'] = () => ({ id: 77, path_with_namespace: 'group/project' });
	routes['POST /projects/me%2Fproject/merge_requests'] = (b) => ({ ...mrJson, iid: 9, title: b.title });
	const created = await gl.create({ title: 'From fork', body: '', head: 'f', headProject: 'me/project', base: 'main', draft: false, reviewers: [] });
	assert.equal(created.number, 9);
	assert.equal(calls.at(-1)!.path, '/projects/me%2Fproject/merge_requests', 'posted to the project of the head branch');
	assert.deepEqual([calls.at(-1)!.body.target_project_id, calls.at(-1)!.body.source_branch, calls.at(-1)!.body.target_branch], [77, 'f', 'main']);
});

test('GitHub and GitLab: mention candidates with names, rights, branch existence, open request of a branch', async () => {
	const gh = new GitHubProvider(base, 'https://github.com/acme/site', 'acme', 'site', async () => 'tok', fetcher);
	routes['POST /graphql'] = (b) => {
		if (b.query.includes('mentionableUsers')) {
			return { data: { repository: { assignableUsers: { nodes: [{ login: 'lea', name: 'Lea Mayer' }] }, mentionableUsers: { nodes: [{ login: 'lea', name: 'Lea Mayer' }, { login: 'max', name: null }] } } } };
		}
		return { data: { repository: { pullRequest: { id: 'PR_3', viewerCanUpdate: true, reviewThreads: { nodes: [] }, files: { nodes: [] } } } } };
	};
	assert.deepEqual(await gh.mentionCandidates(3, 'le'), [{ login: 'lea', name: 'Lea Mayer' }, { login: 'max', name: undefined }]);
	assert.equal(calls.at(-1)!.body.variables.q, 'le', 'searched on the server');
	const pr3 = { number: 3, title: 'PR 3', state: 'open', user: { login: 'anna' }, created_at: '', updated_at: '', html_url: '', head: { ref: 'feature', sha: 'h3', repo: { full_name: 'acme/site' } }, base: { ref: 'main', sha: 'b3', repo: { full_name: 'acme/site' } }, labels: [] };
	for (const [k, v] of Object.entries({ '': pr3, '/commits': [], '/files': [], '/reviews': [], '/comments': [], '/requested_reviewers': { users: [] } })) {
		routes[`GET /repos/acme/site/pulls/3${k}`] = () => v;
	}
	routes['GET /repos/acme/site/issues/3/comments'] = () => [];
	routes['GET /repos/acme/site'] = () => ({ full_name: 'acme/site', permissions: { admin: false, maintain: false, push: false, pull: true } });
	const d = await gh.details(3);
	assert.deepEqual([d.canMerge, d.canUpdate], [false, true], 'no push access, but the author may close');
	routes['GET /repos/acme/site/branches/feature'] = () => ({ name: 'feature' });
	assert.equal(await gh.branchExists('feature'), true);
	assert.equal(await gh.branchExists('gone'), false);
	routes['GET /repos/acme/site/pulls'] = () => [pr3];
	assert.equal((await gh.findOpen('feature'))?.number, 3);
	assert.equal(new URL(calls.at(-1)!.path, 'http://x').searchParams.get('head'), 'acme:feature');

	const gl = new GitLabProvider(base, 'https://gitlab.com/group/project', 'group/project', async () => 'gltok', fetcher);
	routes['GET /projects/group%2Fproject/merge_requests/4/participants'] = () => [{ username: 'anna', name: 'Anna Berg' }];
	routes['GET /projects/group%2Fproject/members/all'] = () => [{ username: 'lea', name: 'Lea Mayer' }, { username: 'anna', name: 'Anna Berg' }];
	routes['GET /groups'] = () => [{ full_path: 'group/frontend', name: 'Frontend' }];
	assert.deepEqual((await gl.mentionCandidates(4, 'fr')).map((u) => u.login), ['anna', 'lea'], 'participants first, no groups below three characters');
	assert.ok(!calls.some((c) => c.path.startsWith('/groups')));
	assert.deepEqual(await gl.mentionCandidates(4, 'front'), [{ login: 'anna', name: 'Anna Berg', avatarUrl: undefined }, { login: 'lea', name: 'Lea Mayer', avatarUrl: undefined }, { login: 'group/frontend', name: 'Frontend' }]);
	assert.ok(calls.some((c) => c.path === '/projects/group%2Fproject/members/all?per_page=100&query=front'), 'members searched on the server');
	assert.ok(calls.some((c) => c.path === '/groups?search=front&per_page=20'), 'groups from three characters on');
	routes['GET /projects/group%2Fproject/repository/branches/feature'] = () => ({ name: 'feature' });
	assert.equal(await gl.branchExists('feature'), true);
	assert.equal(await gl.branchExists('gone'), false);
	routes['GET /projects/group%2Fproject/merge_requests'] = () => [];
	assert.equal(await gl.findOpen('feature'), undefined);
	assert.deepEqual(Object.fromEntries(new URL(calls.at(-1)!.path, 'http://x').searchParams), { state: 'opened', source_branch: 'feature', per_page: '1' });
});

test('remote URLs of one repository compare equal; every hosting remote is a base repository', async () => {
	const { detectHostingTargets, normalizeRepositoryUrl, sameRepositoryUrl } = await import('../../hosting/detect');
	assert.equal(normalizeRepositoryUrl('git@github.com:Acme/Site.git'), 'github.com/acme/site');
	assert.ok(sameRepositoryUrl('git@github.com:acme/site.git', 'https://github.com/acme/site'));
	assert.ok(sameRepositoryUrl('ssh://git@github.com:22/acme/site.git', 'https://user@github.com/acme/site.git/'));
	assert.ok(!sameRepositoryUrl('https://github.com/acme/site', 'https://github.com/me/site'));
	assert.ok(sameRepositoryUrl('/tmp/x/parent.git', '/tmp/x/parent'));
	const targets = detectHostingTargets([{ name: 'origin', fetchUrl: 'git@github.com:me/site.git' }, { name: 'mirror', fetchUrl: 'https://bitbucket.org/a/b.git' }, { name: 'upstream', fetchUrl: 'https://github.com/acme/site.git' }]);
	assert.deepEqual(targets.map((t) => `${t.remote}:${t.path}`), ['upstream:acme/site', 'origin:me/site']);
});
