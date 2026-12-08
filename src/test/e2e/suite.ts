import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ChangelineApi } from '../../extension';
import type { DialogResult } from '../../shared/types';
import { EXTENSION_ID, removeTree, runAll, test, waitFor } from './harness';

const ws = process.env['CHANGELINE_E2E_WORKSPACE']!;
let api: ChangelineApi;

test('activates and finds the repository', async () => {
	const ext = vscode.extensions.getExtension(EXTENSION_ID)!;
	api = (await ext.activate()) as ChangelineApi;
	assert.ok(api, 'API returned');
	const repos = api.repositories();
	assert.equal(repos.length, 1);
	assert.equal(fs.realpathSync.native(repos[0].root), fs.realpathSync.native(ws));
	assert.equal(repos[0].branch, 'main');
	const all = await vscode.commands.getCommands(true);
	for (const id of ['changeline.branches', 'changeline.commit', 'changeline.push', 'changeline.updateProject', 'changeline.showLog', 'changeline.annotate', 'changeline.log.cherryPick', 'changeline.logBranch.checkout', 'changeline.shelf.unshelve', 'changeline.stash.pop']) {
		assert.ok(all.includes(id), `command ${id} registered`);
	}
});

test('local changes appear in the default changelist and are included', async () => {
	fs.writeFileSync(path.join(ws, 'a.txt'), 'ONE\ntwo\nthree\nfour\nFIVE\n');
	fs.writeFileSync(path.join(ws, 'new.txt'), 'new file\n');
	await vscode.commands.executeCommand('changeline.changes.refresh');
	const view = api._test.changesView;
	const file = await waitFor(() => view.allFiles().find((f) => f.change.path === 'a.txt'), 'a.txt in Local Changes');
	assert.equal(file.group, 'changelist');
	assert.equal(file.change.status, 'M');
	const unversioned = await waitFor(() => view.allFiles().find((f) => f.change.path === 'new.txt'), 'new.txt as unversioned');
	assert.equal(unversioned.group, 'unversioned');
	assert.deepEqual(view.includedFiles().map((f) => f.change.path), ['a.txt']);
});

test('partial commit of the first chunk only', async () => {
	const view = api._test.changesView;
	const commit = api._test.commit;
	const file = view.allFiles().find((f) => f.change.path === 'a.txt')!;
	const { diffLines, splitLines, chunkKey } = await import('../../shared/diff');
	const head = 'one\ntwo\nthree\nfour\nfive\n';
	const work = fs.readFileSync(path.join(ws, 'a.txt'), 'utf8');
	const ol = splitLines(head);
	const nl = splitLines(work);
	const chunks = diffLines(ol, nl);
	assert.equal(chunks.length, 2);
	const services = api._test.services;
	services().changelists.setChunkIncluded(file.abs, chunkKey(chunks[1], ol, nl), false, chunks.map((c) => chunkKey(c, ol, nl)));
	const ok = await commit.commit({ message: 'partial commit', amend: false, push: false, options: commit.options });
	assert.equal(ok, true);
	const repo = services().repos.repositories[0];
	assert.equal((await repo.getContent('HEAD', 'a.txt')).toString(), 'ONE\ntwo\nthree\nfour\nfive\n');
	assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'ONE\ntwo\nthree\nfour\nFIVE\n', 'working tree untouched');
	await repo.refresh();
	assert.deepEqual(repo.state.changes.map((c) => c.path), ['a.txt']);
});

test('new changelist and moving files', async () => {
	const services = api._test.services;
	const cl = services().changelists;
	const list = cl.create('Feature work');
	const view = api._test.changesView;
	const file = view.allFiles().find((f) => f.change.path === 'a.txt')!;
	cl.move([file.abs], list.id);
	await waitFor(() => view.groups.find((g) => g.list?.id === list.id)?.files.length === 1, 'file moved');
	cl.remove(list.id);
	await waitFor(() => view.groups.every((g) => g.list?.id !== list.id), 'list removed');
});

test('diff panel and log view open without errors', async () => {
	const view = api._test.changesView;
	const file = view.allFiles().find((f) => f.change.path === 'a.txt')!;
	await vscode.commands.executeCommand('changeline.changes.open', file);
	await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label.startsWith('Diff: a.txt'))), 'diff tab');
	await vscode.commands.executeCommand('changeline.showLog');
	await waitFor(() => api._test.logView.current, 'log controller', 15000);
	await api._test.logView.current!.ready;
});

test('shelve and unshelve restore the change', async () => {
	const services = api._test.services;
	const s = services();
	const repo = s.repos.repositories[0];
	await repo.refresh();
	const change = repo.state.changes.find((c) => c.path === 'a.txt')!;
	const list = await s.shelf.shelve('shelved work', [{ repo, change }]);
	assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'ONE\ntwo\nthree\nfour\nfive\n', 'reverted after shelving');
	fs.writeFileSync(path.join(ws, 'a.txt'), 'ONE\ntwo\nTHREE\nfour\nfive\n');
	const result = await s.shelf.unshelve(list, (root) => s.repos.getByRoot(root));
	assert.equal(result.conflicts.length, 0);
	assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'ONE\ntwo\nTHREE\nfour\nFIVE\n');
});

test('merge with conflict is detected and resolvable', async () => {
	const services = api._test.services;
	const repo = services().repos.repositories[0];
	await repo.rollback(repo.state.changes, true);
	fs.rmSync(path.join(ws, 'new.txt'), { force: true });
	fs.writeFileSync(path.join(ws, 'b.txt'), 'bee main\n');
	await repo.stage(['b.txt']);
	await repo.commit({ message: 'main change' });
	const outcome = await repo.merge('feature');
	assert.equal(outcome.conflicts, true);
	await repo.refresh();
	assert.equal(repo.state.conflicts.length, 1);
	await repo.runOp(['checkout', '--theirs', '--', 'b.txt']);
	await repo.add(['b.txt']);
	await repo.refresh();
	assert.equal(repo.state.conflicts.length, 0);
	assert.equal(fs.readFileSync(path.join(ws, 'b.txt'), 'utf8'), 'bee feature\n');
	await repo.continueOperation();
	await repo.refresh();
	assert.equal(repo.state.operation, 'none');
});

test('annotate decorates the editor', async () => {
	const doc = await vscode.workspace.openTextDocument(path.join(ws, 'a.txt'));
	const editor = await vscode.window.showTextDocument(doc);
	await vscode.commands.executeCommand('changeline.annotate');
	assert.equal(api._test.blame.isActive(editor.document.uri), true);
	await vscode.commands.executeCommand('changeline.annotate.close');
	assert.equal(api._test.blame.isActive(editor.document.uri), false);
});

test('annotate gutter: commands per line, hide and restore a revision, blame options', async () => {
	const repo = mainRepo();
	const first = await commitFile('ann.txt', 'alpha\nbeta\ngamma\n', 'ann first');
	const second = await commitFile('ann.txt', 'alpha\nBETA\ngamma\n', 'ann second');
	const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(path.join(ws, 'ann.txt')));
	const uri = editor.document.uri;
	const blame = api._test.blame;
	try {
		await vscode.commands.executeCommand('changeline.annotate');
		await waitFor(() => blame.lineCommit(uri, 1)?.hash === second, 'line 2 annotated with the second commit');
		assert.equal(blame.currentRevision(uri), second, 'lines of the current revision are bold with an asterisk');
		await vscode.commands.executeCommand('changeline.annotate.copyRevision', { lineNumber: 2, uri });
		assert.equal(await vscode.env.clipboard.readText(), second);
		await vscode.commands.executeCommand('changeline.annotate.hideRevision', { lineNumber: 2, uri });
		await waitFor(() => blame.lineCommit(uri, 1)?.hash === first, 'hidden revision skipped (git blame --ignore-rev)');
		assert.equal(blame.hasHidden(uri), true);
		const lenses = await waitFor(async () => {
			const all = (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri)) ?? [];
			return all.some((l) => l.command?.title.includes('Hidden revisions:')) && all;
		}, 'code lens listing the hidden revisions');
		const listed = lenses.find((l) => l.command?.title.includes('Hidden revisions:'))!;
		assert.ok(listed.command!.title.includes(second.slice(0, 7)), listed.command!.title);
		assert.equal(listed.range.start.line, 0, 'on the first line, like the notification panel at the top of the editor');
		const restoreLens = lenses.find((l) => l.command?.command === 'changeline.annotate.restoreHidden')!;
		assert.ok(restoreLens, 'Restore next to the list');
		await vscode.commands.executeCommand(restoreLens.command!.command, ...(restoreLens.command!.arguments ?? []));
		await waitFor(() => blame.lineCommit(uri, 1)?.hash === second, 'hidden revisions restored');
		assert.deepEqual(blame.hiddenLenses(uri), [], 'no code lens without hidden revisions');
		await setting('annotate.detectMovementsWithinFile', true);
		await setting('annotate.detectMovementsAcrossFiles', true);
		await blame.refreshAll();
		assert.equal(blame.lineCommit(uri, 1)?.hash, second, 'blame with -M and -C still works');
		await setting('annotate.showCommitNumber', true);
		await blame.refreshAll();
		await waitFor(() => blame.commitNumber(uri, second) === 2 && blame.commitNumber(uri, first) === 1, 'commit numbers in the history of the file');
		await vscode.commands.executeCommand('changeline.annotate.revision', { lineNumber: 2, uri });
		await waitFor(() => vscode.window.activeTextEditor?.document.uri.scheme === 'changeline', 'file at the annotated revision');
		const atRevision = vscode.window.activeTextEditor!.document;
		await waitFor(() => blame.isActive(atRevision.uri), 'the revision is annotated');
		assert.equal(atRevision.getText(), 'alpha\nBETA\ngamma\n');
	} finally {
		await setting('annotate.showCommitNumber', undefined);
		await setting('annotate.detectMovementsWithinFile', undefined);
		await setting('annotate.detectMovementsAcrossFiles', undefined);
		await vscode.commands.executeCommand('changeline.annotate.close');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.refresh();
	}
});

test('partial changelists: chunks of one file in two changelists are committed separately', async () => {
	const services = api._test.services;
	const s = services();
	const repo = s.repos.repositories[0];
	const head = (await repo.getContent('HEAD', 'a.txt')).toString();
	const lines = head.split('\n');
	const edited = ['FIRST ' + lines[0], ...lines.slice(1, -2), 'LAST ' + lines[lines.length - 2], ''].join('\n');
	fs.writeFileSync(path.join(ws, 'a.txt'), edited);
	await repo.refresh();
	const view = api._test.changesView;
	const file = await waitFor(() => view.allFiles().find((f) => f.change.path === 'a.txt' && f.group === 'changelist'), 'a.txt changed');
	const { diffLines, splitLines, chunkKey } = await import('../../shared/diff');
	const ol = splitLines(head);
	const nl = splitLines(edited);
	const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
	assert.equal(keys.length, 2);
	const cl = s.changelists;
	const second = cl.create('Second');
	cl.setIncluded([file.abs], true);
	cl.moveChunk(file.abs, keys[1], second.id);
	await waitFor(() => view.groups.find((g) => g.list?.id === second.id)?.files.some((f) => f.abs === file.abs) && view.groups.find((g) => g.list?.id === cl.active.id)?.files.some((f) => f.abs === file.abs), 'file in both lists');
	assert.equal(cl.isPartIncluded(file.abs, second.id), false, 'parts of other lists start unchecked');
	const commit = api._test.commit;
	assert.equal(await commit.commit({ message: 'first chunk only', amend: false, push: false, options: commit.options }), true);
	const after1 = (await repo.getContent('HEAD', 'a.txt')).toString();
	assert.ok(after1.startsWith('FIRST '), 'first chunk committed');
	assert.ok(!after1.includes('LAST '), 'second chunk not committed');
	await repo.refresh();
	await waitFor(() => view.groups.find((g) => g.list?.id === second.id)?.files.some((f) => f.abs === file.abs), 'remaining chunk in Second');
	cl.setPartIncluded(file.abs, cl.listOf(file.abs).id, false);
	cl.move([file.abs], second.id);
	cl.setIncluded([file.abs], true);
	assert.equal(await commit.commit({ message: 'second chunk', amend: false, push: false, options: commit.options }), true);
	assert.ok((await repo.getContent('HEAD', 'a.txt')).toString().includes('LAST '));
	cl.remove(second.id);
});

test('partial changelists: a chunk moved to another changelist stays there when a late refresh brings an older chunk layout', async () => {
	const cl = api._test.services().changelists;
	const abs = path.join(ws, 'late-layout.txt');
	const second = cl.create('Late Layout');
	try {
		cl.trackChunks(abs, [{ key: 'first', oldStart: 0, oldEnd: 1 }]);
		cl.moveChunk(abs, 'last', second.id);
		cl.trackChunks(abs, [
			{ key: 'first', oldStart: 0, oldEnd: 1 },
			{ key: 'last', oldStart: 9, oldEnd: 10 },
		]);
		assert.equal(cl.chunkListOf(abs, 'last'), second.id, 'the explicit move wins over the layout of the watcher');
		cl.trackChunks(abs, [
			{ key: 'first', oldStart: 0, oldEnd: 1 },
			{ key: 'last', oldStart: 9, oldEnd: 10 },
			{ key: 'middle', oldStart: 5, oldEnd: 6 },
		]);
		assert.equal(cl.chunkListOf(abs, 'middle'), cl.active.id, 'a new chunk still goes to the active changelist');
	} finally {
		cl.remove(second.id);
	}
});

test('partial changelists with core.autocrlf: a file with LF on disk keeps its chunks, only the first chunk is committed', async () => {
	const cp = await import('child_process');
	const s = api._test.services();
	const repo = s.repos.repositories[0];
	const lines = Array.from({ length: 10 }, (_, i) => `crlf line ${i + 1}\n`);
	await commitFile('crlf.txt', lines.join(''), 'add crlf.txt');
	cp.execFileSync('git', ['config', 'core.autocrlf', 'true'], { cwd: ws });
	const cl = s.changelists;
	let second: { id: string } | undefined;
	try {
		assert.ok((await repo.getContentOrEmpty('HEAD', 'crlf.txt', { filters: true }))!.toString().includes('\r\n'), 'the checkout of HEAD has CRLF');
		const edited = ['FIRST ' + lines[0], ...lines.slice(1, -1), 'LAST ' + lines[9]].join('');
		fs.writeFileSync(path.join(ws, 'crlf.txt'), edited);
		await repo.refresh();
		const view = api._test.changesView;
		const file = await waitFor(() => view.allFiles().find((f) => f.change.path === 'crlf.txt' && f.group === 'changelist'), 'crlf.txt changed');
		const { diffLines, splitLines, chunkKey } = await import('../../shared/diff');
		const ol = splitLines(lines.join(''));
		const nl = splitLines(edited);
		const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
		assert.equal(keys.length, 2);
		second = cl.create('Second CRLF');
		cl.setIncluded([file.abs], true);
		cl.moveChunk(file.abs, keys[1], second.id);
		const commit = api._test.commit;
		assert.equal(await commit.commit({ message: 'first crlf chunk', amend: false, push: false, options: commit.options }), true);
		const committed = cp.execFileSync('git', ['show', 'HEAD:crlf.txt'], { cwd: ws, encoding: 'utf8' });
		assert.ok(committed.startsWith('FIRST '), 'first chunk committed');
		assert.ok(!committed.includes('LAST '), 'second chunk not committed');
		assert.ok(!committed.includes('\r'), 'Git stores LF');
		await repo.refresh();
		cl.move([file.abs], second.id);
		cl.setIncluded([file.abs], true);
		await waitFor(() => view.includedFiles().some((f) => f.abs === file.abs), 'crlf.txt included for the second commit');
		assert.equal(await commit.commit({ message: 'second crlf chunk', amend: false, push: false, options: commit.options }), true);
	} finally {
		cp.execFileSync('git', ['config', '--unset', 'core.autocrlf'], { cwd: ws });
		if (second) {
			cl.remove(second.id);
		}
		await repo.refresh();
	}
});

test('Select Opened File in Changes View selects the file of the active editor and of the changed side of a diff', async () => {
	const repo = api._test.services().repos.repositories[0];
	const view = api._test.changesView;
	const tree = (view as any).treeView as vscode.TreeView<{ abs?: string }>;
	const before = read('b.txt');
	try {
		fs.writeFileSync(path.join(ws, 'b.txt'), before + 'selected from the editor\n');
		await repo.refresh();
		const node = await waitFor(() => view.allFiles().find((f) => f.change.path === 'b.txt' && f.group === 'changelist'), 'b.txt changed');
		await vscode.window.showTextDocument(vscode.Uri.file(path.join(ws, 'a.txt')));
		await vscode.commands.executeCommand('changeline.changes.selectOpenedFile');
		assert.ok(!tree.selection.some((n) => n.abs === node.abs), 'an unchanged file selects nothing');
		await vscode.window.showTextDocument(vscode.Uri.file(node.abs));
		await vscode.commands.executeCommand('changeline.changes.selectOpenedFile');
		await waitFor(() => tree.selection.length === 1 && tree.selection[0].abs === node.abs, 'the file of the editor selected');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.commands.executeCommand('changeline.changes.focus');
		await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(path.join(ws, 'a.txt')), vscode.Uri.file(node.abs), 'a ↔ b');
		await tree.reveal(view.groups[0] as any, { select: true, focus: false });
		await waitFor(() => !tree.selection.some((n) => n.abs === node.abs), 'another node selected');
		await vscode.commands.executeCommand('changeline.changes.selectOpenedFile');
		await waitFor(() => tree.selection.length === 1 && tree.selection[0].abs === node.abs, 'the changed side of the diff selected');
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		fs.writeFileSync(path.join(ws, 'b.txt'), before);
		await repo.refresh();
	}
});

test('global state: a newer value of the diff settings survives the echo of an earlier write', async () => {
	const { globalValue, setGlobalValue, globalValueSettled } = api._test.globalState;
	const state = api._test.services().context.globalState;
	const key = 'changeline.test.echo';
	try {
		await setGlobalValue(key, { whitespace: 'formatting' });
		const newer = setGlobalValue(key, { whitespace: 'none' });
		await state.update(key, { whitespace: 'formatting' });
		assert.deepEqual(globalValue(key, {}), { whitespace: 'none' }, 'readers get the newest value while the store still has the old one');
		await newer;
		await globalValueSettled(key);
		assert.deepEqual(state.get(key), { whitespace: 'none' }, 'the newest value is written again');
		assert.deepEqual(globalValue(key, {}), { whitespace: 'none' });
	} finally {
		await state.update(key, undefined);
	}
});

test('GitLab: Log In to Custom Server through the browser (OAuth with PKCE); the token is renewed when it expired', async () => {
	const http = await import('http');
	const s = api._test.services();
	const requests: { path: string; auth?: string; body?: any }[] = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (d: Buffer) => chunks.push(d));
		req.on('end', () => {
			const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
			requests.push({ path: req.url!, auth: req.headers.authorization, body });
			const json = (status: number, v: unknown) => (res.writeHead(status, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(v)));
			if (req.url === '/oauth/token' && body?.grant_type === 'authorization_code') {
				return json(body.code === 'the-code' && body.code_verifier && body.client_id === 'client-1' ? 200 : 400, { access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 7200 });
			}
			if (req.url === '/oauth/token' && body?.grant_type === 'refresh_token') {
				return json(body.refresh_token === 'ref-1' && body.code_verifier ? 200 : 400, { access_token: 'acc-2', refresh_token: 'ref-2', expires_in: 7200 });
			}
			if (req.url === '/api/v4/user') {
				return json(req.headers.authorization === 'Bearer acc-1' ? 200 : 401, { username: 'oauth-user' });
			}
			json(404, {});
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	const port = (server.address() as { port: number }).port;
	const origin = `http://127.0.0.1:${port}`;
	const env = vscode.env as any;
	const openExternal = env.openExternal;
	const authorize: URL[] = [];
	env.openExternal = async (u: vscode.Uri) => {
		const url = new URL(u.toString(true));
		authorize.push(url);
		setTimeout(() => void api._test.handleToolUri(vscode.Uri.parse(`${vscode.env.uriScheme}://marlonlange.changeline/gitlab-oauth?code=the-code&state=${url.searchParams.get('state')}`)), 100);
		return true;
	};
	await setting('gitlab.oauthApplications', [`${origin}=client-1`]);
	const host = `127.0.0.1:${port}`;
	try {
		const account = await api._test.hosting.logInToGitLabAccount(origin);
		assert.deepEqual(account, { kind: 'gitlab', host, login: 'oauth-user' });
		const page = authorize[0];
		assert.equal(page.origin + page.pathname, `${origin}/oauth/authorize`, 'the authorization page of the server opened in the browser');
		assert.deepEqual([page.searchParams.get('client_id'), page.searchParams.get('code_challenge_method'), page.searchParams.get('redirect_uri')], ['client-1', 'S256', `${vscode.env.uriScheme}://marlonlange.changeline/gitlab-oauth`]);
		assert.ok(api._test.hosting.accounts().some((a) => a.host === host && a.login === 'oauth-user'), 'stored as an account');
		assert.equal(await api._test.hosting.tokenOfAccount('gitlab', host, 'oauth-user'), 'acc-1');
		const key = `changeline.token.gitlab.${host}.oauth-user`;
		const stored = JSON.parse((await s.context.secrets.get(key))!);
		await s.context.secrets.store(key, JSON.stringify({ ...stored, expires: 0 }));
		assert.equal(await api._test.hosting.tokenOfAccount('gitlab', host, 'oauth-user'), 'acc-2', 'an expired token is renewed with the refresh token');
		assert.equal(JSON.parse((await s.context.secrets.get(key))!).refresh, 'ref-2', 'the new refresh token is stored');
		assert.ok(requests.some((r) => r.path === '/oauth/token' && r.body?.grant_type === 'refresh_token'));
	} finally {
		env.openExternal = openExternal;
		const a = api._test.hosting.accounts().find((x) => x.host === host);
		if (a) {
			await api._test.hosting.removeAccount(a);
		}
		await setting('gitlab.oauthApplications', undefined);
		server.close();
	}
});

test('keymap parity: Close Unmodified Tabs, Remove from VCS, Unshelve and Remove', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const view = api._test.changesView;
	await commitFile('km-keep.txt', 'keep\n', 'keymap files');
	await commitFile('km-tracked.txt', 'tracked\n', 'keymap tracked');
	try {
		fs.writeFileSync(repo.absolutePath('km-keep.txt'), 'keep changed\n');
		await repo.refresh();
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('km-keep.txt')), { preview: false });
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('km-tracked.txt')), { preview: false });
		await vscode.commands.executeCommand('changeline.closeUnmodifiedTabs');
		const labels = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((t) => t.label);
		await waitFor(() => !labels().includes('km-tracked.txt'), 'the tab of the unmodified file closed');
		assert.ok(labels().includes('km-keep.txt'), 'the tab of the changed file stays');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		fs.writeFileSync(repo.absolutePath('km-tracked.txt'), 'tracked changed\n');
		await repo.refresh();
		const node = await waitFor(() => view.allFiles().find((f) => f.change.path === 'km-tracked.txt' && f.group === 'changelist'), 'km-tracked.txt changed');
		const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Remove') });
		try {
			await vscode.commands.executeCommand('changeline.changes.removeFromVcs', node);
		} finally {
			restore();
		}
		await waitFor(async () => (await repo.refresh(), repo.state.untracked.some((c) => c.path === 'km-tracked.txt')), 'Remove from VCS keeps the file as an unversioned file');
		assert.equal(read('km-tracked.txt'), 'tracked changed\n', 'the file stays on disk');
		await repo.run(['reset', '-q', 'HEAD', '--', 'km-tracked.txt']);
		await repo.run(['checkout', '--', 'km-tracked.txt']);
		await repo.refresh();

		const change = repo.state.changes.find((c) => c.path === 'km-keep.txt')!;
		const list = await s.shelf.shelve('unshelve and remove', [{ repo, change }]);
		assert.equal(read('km-keep.txt'), 'keep\n', 'shelved');
		await vscode.commands.executeCommand('changeline.shelf.unshelveAndRemove', { type: 'list', list });
		await waitFor(() => read('km-keep.txt') === 'keep changed\n', 'unshelved');
		await waitFor(async () => !(await s.shelf.list()).some((l) => l.id === list.id && !l.deleted && l.repos.some((r) => r.files.length)), 'and removed from the shelf');
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['checkout', '--', 'km-keep.txt', 'km-tracked.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('keymap parity: Compare with Latest Repository Version, Run Commit Checks, Commit All when Nothing Is Staged', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const os = await import('os');
	const original = repo.state.branch!;
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-latest-'));
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('latestremote', bare);
	try {
		await commitFile('latest.txt', 'v1\n', 'latest v1');
		const v1 = (await repo.revParse('HEAD'))!;
		await repo.run(['checkout', '-q', '-b', 'latest-tmp']);
		await commitFile('latest.txt', 'v2 upstream\n', 'latest v2');
		await repo.run(['push', '-q', 'latestremote', 'HEAD:refs/heads/latest-up']);
		await repo.run(['checkout', '-q', '-b', 'latest-local', v1]);
		await repo.run(['branch', '-D', 'latest-tmp']);
		await repo.run(['fetch', '-q', 'latestremote']);
		await repo.run(['branch', '--set-upstream-to=latestremote/latest-up']);
		await repo.refresh();
		await waitFor(() => repo.state.upstream === 'latestremote/latest-up', 'tracked branch known');
		await vscode.commands.executeCommand('changeline.compareWithLatestRepositoryVersion', vscode.Uri.file(repo.absolutePath('latest.txt')));
		const panel = await waitFor(() => api._test.diffPanel(), 'diff with the latest repository version');
		const d = (await panel.request('ready')) as { left: string; right: string; leftTitle: string };
		assert.deepEqual([d.left, d.right, d.leftTitle], ['v2 upstream\n', 'v1\n', 'latestremote/latest-up']);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		const commit = api._test.commit;
		fs.writeFileSync(repo.absolutePath('latest.txt'), 'v1\n// TODO keymap check\n');
		await repo.refresh();
		const node = await waitFor(() => api._test.changesView.allFiles().find((f) => f.change.path === 'latest.txt' && f.group === 'changelist'), 'latest.txt changed');
		s.changelists.includeOnly([node.abs]);
		await commit.setOptions({ checkTodo: true, runTests: false, analyzeCode: false });
		const shown: string[] = [];
		const restore = stubWindow({ warning: (m) => (shown.push(m), undefined), info: (m) => (shown.push(m), undefined) });
		try {
			const problems = await commit.runCommitChecks();
			assert.equal(problems.length, 1, 'Run Commit Checks finds the new TODO');
			assert.match(problems[0], /TODO/);
			assert.equal((await repo.getCommit('HEAD')).subject, 'latest v1', 'nothing committed');
		} finally {
			restore();
			await commit.setOptions({ checkTodo: false });
		}

		await setting('commit.useStagingArea', true);
		await setting('commit.commitAllWhenNothingStaged', true);
		await waitFor(() => api._test.changesView.stagingMode, 'staging area mode');
		await repo.refresh();
		assert.equal(repo.state.staged.length, 0, 'nothing staged');
		assert.equal(await commit.commit({ message: 'commit all when nothing is staged', amend: false, push: false, options: commit.options }), true);
		assert.equal((await repo.getCommit('HEAD')).subject, 'commit all when nothing is staged');
		assert.equal((await repo.getContent('HEAD', 'latest.txt')).toString(), 'v1\n// TODO keymap check\n', 'the tracked change was committed');
	} finally {
		await setting('commit.useStagingArea', undefined);
		await setting('commit.commitAllWhenNothingStaged', undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['checkout', '-q', '-f', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'latest-local']).catch(() => undefined);
		await repo.run(['branch', '-D', 'latest-tmp']).catch(() => undefined);
		await repo.removeRemote('latestremote').catch(() => undefined);
		await repo.refresh();
		await removeTree(bare);
	}
});

test('keymap parity: Switch to a File, Switch to Blank Editor and Switch to Recent in the blank diff', async () => {
	const repo = mainRepo();
	const w = vscode.window as any;
	const open = w.showOpenDialog;
	const pick = w.showQuickPick;
	try {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.workspace.openTextDocument(vscode.Uri.file(repo.absolutePath('b.txt')));
		await vscode.commands.executeCommand('changeline.blankDiff');
		const diff = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff | undefined;
		await waitFor(() => diff() instanceof vscode.TabInputTextDiff, 'blank diff');
		w.showOpenDialog = async () => [vscode.Uri.file(repo.absolutePath('a.txt'))];
		await vscode.commands.executeCommand('changeline.blankDiff.switchToFile');
		await waitFor(() => diff()?.modified.fsPath === vscode.Uri.file(repo.absolutePath('a.txt')).fsPath && diff()?.original.scheme === 'untitled', 'the focused side shows the chosen file');
		w.showQuickPick = async (items: any) => (await items).find((i: any) => i.label === 'b.txt');
		await vscode.commands.executeCommand('changeline.blankDiff.switchToRecent');
		await waitFor(() => diff()?.modified.fsPath === vscode.Uri.file(repo.absolutePath('b.txt')).fsPath, 'switched to a recent file');
		await vscode.commands.executeCommand('changeline.blankDiff.switchToBlank');
		await waitFor(() => diff()?.modified.scheme === 'untitled', 'back to a blank editor');
	} finally {
		w.showOpenDialog = open;
		w.showQuickPick = pick;
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('compare with clipboard, log in a new tab and ignored files', async () => {
	const services = api._test.services;
	const repo = services().repos.repositories[0];
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await vscode.env.clipboard.writeText('clipboard text\n');
	await vscode.commands.executeCommand('changeline.compareWithClipboard', vscode.Uri.file(path.join(ws, 'b.txt')));
	await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Diff: b.txt')), 'clipboard diff tab');
	await vscode.commands.executeCommand('changeline.showLogInNewTab', { repo: repo.root, branches: ['main'] });
	await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Log: main')), 'log tab');
	fs.writeFileSync(path.join(ws, '.gitignore'), 'ignored.log\n');
	fs.writeFileSync(path.join(ws, 'ignored.log'), 'x\n');
	await vscode.commands.executeCommand('changeline.changes.toggleIgnored');
	await repo.refresh();
	await waitFor(() => api._test.changesView.groups.some((g) => g.group === 'ignored' && g.files.some((f) => f.change.path === 'ignored.log')), 'ignored files node');
	await vscode.commands.executeCommand('changeline.changes.toggleIgnored');
	fs.rmSync(path.join(ws, 'ignored.log'));
	fs.rmSync(path.join(ws, '.gitignore'));
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
});

test('synchronous branch control checks out a common branch in all repositories', async () => {
	const cp = await import('child_process');
	const sub = path.join(ws, 'sub');
	fs.mkdirSync(sub, { recursive: true });
	const git = (...args: string[]) => cp.execFileSync('git', args, { cwd: sub, stdio: 'pipe' });
	git('init', '-q', '-b', 'main');
	git('config', 'user.name', 'E2E');
	git('config', 'user.email', 'e2e@example.com');
	fs.writeFileSync(path.join(sub, 's.txt'), 's\n');
	git('add', '.');
	git('commit', '-qm', 'sub initial');
	git('branch', 'feature');
	await vscode.commands.executeCommand('changeline.refresh');
	const services = api._test.services;
	const repos = [...services().repos.repositories];
	assert.equal(repos.length, 2, 'nested repository found');
	const common = await api._test.multi.commonRefs(repos);
	const feature = common.find((c) => c.type === 'head' && c.name === 'feature');
	assert.ok(feature, 'feature is a common branch');
	assert.ok(!common.some((c) => c.name === 'nonexistent'));
	await api._test.multi.runCommonAction(repos, feature!, 'checkout');
	for (const r of repos) {
		await r.refresh();
		assert.equal(r.state.branch, 'feature', `${r.name} switched`);
	}
	await api._test.multi.runCommonAction(repos, common.find((c) => c.type === 'head' && c.name === 'main')!, 'checkout');
	for (const r of repos) {
		await r.refresh();
		assert.equal(r.state.branch, 'main');
	}

	fs.writeFileSync(path.join(sub, 's.txt'), 's changed\n');
	fs.writeFileSync(path.join(ws, 'b.txt'), fs.readFileSync(path.join(ws, 'b.txt'), 'utf8') + 'grouped\n');
	await Promise.all(repos.map((r) => r.refresh()));
	const view = api._test.changesView;
	const repoNodes = await waitFor(() => {
		const group = view.groups.find((g) => g.list?.id === services().changelists.active.id);
		const nodes = group ? view.getChildren(group) : [];
		return nodes.length === 2 && nodes.every((n) => n.type === 'repo') && nodes;
	}, 'repository nodes');
	assert.deepEqual(repoNodes.map((n) => (n as { repo: { name: string } }).repo.name).sort(), [path.basename(ws), 'sub'].sort());
	await vscode.commands.executeCommand('changeline.changes.groupByDirectory');
	const subNode = repoNodes.find((n) => (n as { repo: { name: string } }).repo.name === 'sub')!;
	await waitFor(() => {
		const group = view.groups.find((g) => g.list?.id === services().changelists.active.id)!;
		const node = view.getChildren(group).find((n) => n.type === 'repo' && n.id === subNode.id);
		return node && view.getChildren(node).some((c) => c.type === 'file');
	}, 'files below the repository node');
	await vscode.commands.executeCommand('changeline.changes.groupByNone');
	for (const r of repos) {
		await r.restore([r === repos.find((x) => x.name === 'sub') ? 's.txt' : 'b.txt']);
	}
});

test('log branches: In All Repositories with synchronous branch control, Open Worktree of a branch checked out elsewhere', async () => {
	const repo = mainRepo();
	const services = api._test.services;
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	const savedRoot = c.repoRoot;
	c.repoRoot = repo.root;
	const repos = [...services().repos.repositories];
	const fixture = repos.length < 2;
	const sub = path.join(ws, 'sub');
	if (fixture) {
		const cp = await import('child_process');
		fs.mkdirSync(sub, { recursive: true });
		const git = (...args: string[]) => cp.execFileSync('git', args, { cwd: sub, stdio: 'pipe' });
		git('init', '-q', '-b', 'main');
		fs.writeFileSync(path.join(sub, 's.txt'), 's\n');
		git('add', '.');
		git('commit', '-qm', 'sub initial');
		git('branch', 'feature');
		await vscode.commands.executeCommand('changeline.refresh');
		await waitFor(() => services().repos.repositories.length === 2, 'second repository');
	}
	const all = [...services().repos.repositories];
	const os = await import('os');
	const wt = path.join(fs.realpathSync.native(os.tmpdir()), `changeline-wt-open-${Date.now()}`);
	const cmds = vscode.commands as any;
	const exec = cmds.executeCommand;
	try {
		let offered: string[] = [];
		let restore = stubWindow({ quickPick: (items) => ((offered = items.map((i: any) => i.label)), undefined) });
		try {
			c.setSelection([await repo.getCommit((await repo.revParse('feature'))!)]);
			await vscode.commands.executeCommand('changeline.log.branchesAtCommit', { logId: c.id });
		} finally {
			restore();
			c.setSelection([]);
		}
		assert.ok(offered.includes('$(repo) In All Repositories...'), `the branch submenu offers In All Repositories: ${offered.join(' | ')}`);
		restore = stubWindow({ quickPick: (items) => items.find((i: any) => i.id === 'checkout') });
		try {
			await vscode.commands.executeCommand('changeline.logBranch.inAllRepos', { logId: c.id, ref: 'feature', refType: 'head' });
		} finally {
			restore();
		}
		for (const r of all) {
			await r.refresh();
			assert.equal(r.state.branch, 'feature', `${r.name} checked out from the log in all repositories`);
		}
		const main = (await api._test.multi.commonRefs(all)).find((x) => x.type === 'head' && x.name === 'main')!;
		await api._test.multi.runCommonAction(all, main, 'checkout');

		await repo.run(['worktree', 'add', '-q', '-b', 'wt-open', wt]);
		await repo.refresh();
		const opened: string[] = [];
		cmds.executeCommand = async (id: string, ...rest: unknown[]) => (id === 'vscode.openFolder' ? void opened.push((rest[0] as vscode.Uri).fsPath) : exec.call(cmds, id, ...rest));
		await vscode.commands.executeCommand('changeline.logBranch.openWorktree', { logId: c.id, ref: 'wt-open', refType: 'head' });
		assert.deepEqual(opened.map((p) => fs.realpathSync.native(p)), [fs.realpathSync.native(wt)], 'the worktree of the branch opened');
	} finally {
		cmds.executeCommand = exec;
		c.repoRoot = savedRoot;
		await repo.run(['worktree', 'remove', '--force', wt]).catch(() => undefined);
		await repo.run(['branch', '-D', 'wt-open']).catch(() => undefined);
		for (const r of all) {
			await r.refresh();
		}
		if (fixture) {
			await removeTree(sub);
			await vscode.commands.executeCommand('changeline.refresh');
		}
	}
});

test('log tabs: another tab keeps the range, the title and all repositories; history of several folders; Create Patch of the history file', async () => {
	const repo = mainRepo();
	fs.mkdirSync(path.join(ws, 'hd1'), { recursive: true });
	fs.mkdirSync(path.join(ws, 'hd2'), { recursive: true });
	await commitFile('hd1/x.txt', 'x\n', 'history dir one');
	const base = await commitFile('hd2/y.txt', 'y\n', 'history dir two');
	fs.writeFileSync(path.join(ws, 'hd1/x.txt'), 'x2\n');
	fs.writeFileSync(path.join(ws, 'hd2/y.txt'), 'y2\n');
	await repo.stage(['hd1/x.txt', 'hd2/y.txt']);
	await repo.commit({ message: 'history two files' });
	await repo.refresh();
	const both = (await repo.revParse('HEAD'))!;
	const before = new Set(api._test.logControllers());
	const fresh = () => api._test.logControllers().filter((x) => !before.has(x));
	await vscode.commands.executeCommand('changeline.showLog');
	const view = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	const saved = { root: view.repoRoot, filters: view.currentFilters };
	try {
		const d1 = vscode.Uri.file(path.join(ws, 'hd1'));
		const d2 = vscode.Uri.file(path.join(ws, 'hd2'));
		await vscode.commands.executeCommand('changeline.showHistory', d1, [d1, d2]);
		const dirs = await waitFor(() => fresh().find((x) => x.scope.filters?.paths?.length === 2), 'one log tab for the selected folders');
		assert.equal(dirs.scope.kind, 'log');
		assert.deepEqual(dirs.scope.filters?.paths, ['hd1', 'hd2']);
		await waitFor(() => hasTab('History: hd1, hd2'), 'titled after the folders');

		await vscode.commands.executeCommand('changeline.showLog', { repo: repo.root, revisions: [`${base}..${both}`], title: 'Range tab' });
		const range = await waitFor(() => fresh().find((x) => x.scope.title === 'Range tab'), 'log tab of a range');
		await vscode.commands.executeCommand('changeline.showLogInNewTab', { logId: range.id });
		const copy = await waitFor(() => fresh().find((x) => x !== range && x.scope.title === 'Range tab'), 'another tab with the range');
		assert.deepEqual(copy.scope.revisions, [`${base}..${both}`]);
		assert.equal(copy.repoRoot, repo.root);
		assert.equal(copy.panel, true, 'the new tab has a + of its own');

		await waitFor(() => view.currentFilters !== undefined, 'the log view loaded');
		view.repoRoot = '*';
		view.currentFilters = { roots: [repo.root] };
		await vscode.commands.executeCommand('changeline.showLogInNewTab', { logId: view.id });
		const allTab = await waitFor(() => fresh().find((x) => x !== view && x.repoRoot === '*'), 'new tab of the log of all repositories');
		assert.deepEqual(allTab.scope.filters?.roots, [repo.root], 'the Roots filter is kept');

		await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(path.join(ws, 'hd1/x.txt')));
		const hist = await waitFor(() => fresh().find((x) => x.scope.kind === 'history' && x.scope.path === 'hd1/x.txt'), 'file history');
		hist.setSelection([await repo.getCommit(both)]);
		api._test.setDialogResponder((spec) => (spec.title === 'Create Patch' ? { button: 'ok', values: { target: 'clip', base: repo.root, reverse: false, encoding: 'UTF-8' } } : undefined));
		await vscode.commands.executeCommand('changeline.log.createPatch', { logId: hist.id, hash: both });
		const patch = await vscode.env.clipboard.readText();
		assert.match(patch, /hd1\/x\.txt/);
		assert.doesNotMatch(patch, /hd2\/y\.txt/, 'only the file of the history');
	} finally {
		api._test.setDialogResponder(undefined);
		view.repoRoot = saved.root;
		view.currentFilters = saved.filters;
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('Git console: Create Gist of what the console shows (network stubbed)', async () => {
	const ctx = api._test.services().context;
	const g = globalThis as any;
	const realFetch = g.fetch;
	const requests: { url: string; body?: any }[] = [];
	g.fetch = async (url: string, init?: { body?: string }) => {
		requests.push({ url: String(url), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
		return new Response(JSON.stringify(String(url).endsWith('/gists') ? { html_url: 'https://gist.github.com/me/2' } : { message: 'not stubbed' }), { status: String(url).endsWith('/gists') ? 201 : 404, headers: { 'Content-Type': 'application/json' } });
	};
	await api._test.globalState.setGlobalValue('changeline.accounts', [{ kind: 'github', host: 'github.com', login: 'first' }]);
	await ctx.secrets.store('changeline.token.github.github.com.first', 'tok-first');
	const restore = stubWindow({ info: () => undefined });
	try {
		api._test.hosting.forgetHosting();
		await mainRepo().runOp(['tag', 'console-gist-mark']);
		await mainRepo().runOp(['tag', '-d', 'console-gist-mark']);
		api._test.setDialogResponder((spec) => (spec.title === 'Create Gist' ? { button: 'ok', values: { name: 'git-console.log', description: 'console', secret: true, open: false } } : undefined));
		await vscode.commands.executeCommand('changeline.console.createGist');
		const gist = await waitFor(() => requests.find((r) => r.url.endsWith('/gists')), 'gist created');
		const content: string = gist.body.files['git-console.log'].content;
		assert.match(content, /tag console-gist-mark/, 'the commands the console shows');
		assert.equal(gist.body.public, false);
		assert.equal(await vscode.env.clipboard.readText(), 'https://gist.github.com/me/2');
	} finally {
		restore();
		g.fetch = realFetch;
		api._test.setDialogResponder(undefined);
		await api._test.globalState.setGlobalValue('changeline.accounts', undefined);
		await ctx.secrets.delete('changeline.token.github.github.com.first');
		api._test.hosting.forgetHosting();
	}
});

test('synchronous branch control: rollback where it succeeded when New Branch, Rename, Delete, Merge, Rebase or Pull fail in a repository', async () => {
	const s = api._test.services();
	const main = mainRepo();
	const original = main.state.branch!;
	const sub = path.join(ws, 'rbsub');
	const os = await import('os');
	const bares = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-rb-'));
	const git = (dir: string, ...args: string[]) => s.git.exec(dir, args);
	const lock = (rel: string) => path.join(sub, '.git', rel);
	const asked: string[] = [];
	const restore = stubWindow({ warning: (m, items) => (asked.push(m), items.find((i) => ['Rollback', 'Delete', 'Delete Anyway'].includes(i))), info: () => undefined });
	const w = vscode.window as any;
	const input = w.showInputBox;
	try {
		fs.mkdirSync(sub, { recursive: true });
		await git(sub, 'init', '-q', '-b', original);
		fs.writeFileSync(path.join(sub, 'r.txt'), 'r\n');
		await git(sub, 'add', 'r.txt');
		await git(sub, '-c', 'user.name=E2E', '-c', 'user.email=e@example.com', 'commit', '-q', '-m', 'rbsub base');
		await s.repos.scan();
		const other = await waitFor(() => s.repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(sub)), 'second repository');
		const repos = [main, other];
		for (const [r, dir] of [[main, ws], [other, sub]] as const) {
			await git(dir, 'branch', 'rb-common');
			await git(dir, 'checkout', '-q', 'rb-common');
			fs.writeFileSync(path.join(dir, 'rb-common.txt'), 'common\n');
			await git(dir, 'add', 'rb-common.txt');
			await git(dir, '-c', 'user.name=E2E', '-c', 'user.email=e@example.com', 'commit', '-q', '-m', 'rb common');
			await git(dir, 'checkout', '-q', original);
			await r.refresh();
		}
		const common = async (name: string, type = 'head') => (await api._test.multi.commonRefs(repos)).find((c) => c.type === type && c.name === name)!;
		const before = main.state.head;
		const rolledBack = async (op: string, what: RegExp) => {
			fs.writeFileSync(lock('index.lock'), '');
			try {
				await api._test.multi.runCommonAction(repos, await common(op === 'pullMerge' ? 'rbr/rb-common' : 'rb-common', op === 'pullMerge' ? 'remote' : 'head'), op);
			} finally {
				fs.rmSync(lock('index.lock'), { force: true });
			}
			assert.match(asked.at(-1) ?? '', what);
			await main.refresh();
			assert.equal(main.state.head, before, `${op} rolled back in ${main.name}`);
		};
		await rolledBack('merge', /^Merge of rb-common failed in rbsub\. Roll it back in /);
		await rolledBack('rebaseOnto', /^Rebase onto rb-common failed in rbsub\./);
		for (const [r, dir] of [[main, ws], [other, sub]] as const) {
			const bare = path.join(bares, r.name);
			await git(bares, 'init', '-q', '--bare', bare);
			await git(dir, 'remote', 'add', 'rbr', bare);
			await git(dir, 'push', '-q', 'rbr', 'rb-common');
			await git(dir, 'fetch', '-q', 'rbr');
			await r.getRefs();
		}
		await rolledBack('pullMerge', /^Pull of rbr\/rb-common failed in rbsub\./);

		w.showInputBox = async () => 'rb-renamed';
		fs.writeFileSync(lock('refs/heads/rb-renamed.lock'), '');
		await api._test.multi.runCommonAction(repos, await common('rb-common'), 'rename');
		fs.rmSync(lock('refs/heads/rb-renamed.lock'), { force: true });
		assert.match(asked.at(-1) ?? '', /^Rename of rb-common failed in rbsub\./);
		assert.ok(await main.refExists('refs/heads/rb-common') && !(await main.refExists('refs/heads/rb-renamed')), 'renamed back');

		const hash = await main.revParse('rb-common');
		fs.writeFileSync(lock('refs/heads/rb-common.lock'), '');
		await api._test.multi.runCommonAction(repos, await common('rb-common'), 'delete');
		fs.rmSync(lock('refs/heads/rb-common.lock'), { force: true });
		assert.match(asked.at(-1) ?? '', /^Delete of rb-common failed in rbsub\./);
		assert.equal(await main.revParse('rb-common'), hash, 'the deleted branch is restored');

		api._test.setDialogResponder((spec) => (spec.title.startsWith('Create New Branch in') ? { button: 'ok', values: { name: 'rb-new', checkout: true, overwrite: false } } : undefined));
		fs.writeFileSync(lock('refs/heads/rb-new.lock'), '');
		await api._test.multi.newBranchInAll(repos);
		fs.rmSync(lock('refs/heads/rb-new.lock'), { force: true });
		assert.match(asked.at(-1) ?? '', /^New branch rb-new failed in rbsub\./);
		await main.refresh();
		assert.equal(main.state.branch, original, 'back on the previous branch');
		assert.ok(!(await main.refExists('refs/heads/rb-new')), 'the new branch is deleted again');
	} finally {
		restore();
		w.showInputBox = input;
		api._test.setDialogResponder(undefined);
		await main.run(['checkout', '-q', original]).catch(() => undefined);
		await main.run(['branch', '-D', 'rb-common', 'rb-renamed', 'rb-new']).catch(() => undefined);
		await main.removeRemote('rbr').catch(() => undefined);
		await removeTree(sub);
		await s.repos.scan();
		await removeTree(bares);
	}
});

test('merge requests: list, fetch the head and add a review line comment (GitLab API mock + git server)', async () => {
	const http = await import('http');
	const cp = await import('child_process');
	const services = api._test.services;
	const repo = services().repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(ws))!;
	const srv = fs.mkdtempSync(path.join(require('os').tmpdir(), 'changeline-git-server-'));
	const bare = path.join(srv, 'group', 'project.git');
	fs.mkdirSync(path.dirname(bare), { recursive: true });
	cp.execFileSync('git', ['clone', '-q', '--bare', ws, bare]);
	const scratch = path.join(srv, 'scratch');
	cp.execFileSync('git', ['clone', '-q', bare, scratch]);
	const sg = (...a: string[]) => cp.execFileSync('git', ['-c', 'user.name=Rev', '-c', 'user.email=r@x', ...a], { cwd: scratch }).toString().trim();
	fs.writeFileSync(path.join(scratch, 'a.txt'), 'one\ntwo\nTHREE from MR\nfour\nfive\n');
	sg('commit', '-qam', 'MR change');
	const head = sg('rev-parse', 'HEAD');
	const baseSha = sg('rev-parse', 'HEAD~1');
	sg('push', '-q', 'origin', `HEAD:refs/merge-requests/1/head`);
	const posted: any[] = [];
	const mr = { iid: 1, title: 'Shout three', state: 'opened', author: { username: 'rev' }, created_at: '2026-10-20T10:00:00Z', updated_at: '2026-10-20T10:00:00Z', web_url: 'http://x/mr/1', source_branch: 'shout', target_branch: 'main', sha: head, labels: [], description: 'Please review', diff_refs: { base_sha: baseSha, start_sha: baseSha, head_sha: head } };
	const server = http.createServer((req, res) => {
		const url = new URL(req.url!, 'http://x');
		let body = '';
		req.on('data', (d) => (body += d));
		req.on('end', () => {
			if (url.pathname.startsWith('/group/project.git')) {
				const child = cp.spawn('git', ['http-backend'], { env: { ...process.env, GIT_PROJECT_ROOT: srv, GIT_HTTP_EXPORT_ALL: '1', REQUEST_METHOD: req.method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), CONTENT_TYPE: req.headers['content-type'] ?? '', GIT_PROTOCOL: (req.headers['git-protocol'] as string) ?? '' } });
				child.stdin.end(body);
				const out: Buffer[] = [];
				child.stdout.on('data', (d) => out.push(d));
				child.on('close', () => {
					const buf = Buffer.concat(out);
					const sep = buf.indexOf('\r\n\r\n');
					const headers: Record<string, string> = {};
					let status = 200;
					for (const line of buf.slice(0, sep).toString().split('\r\n')) {
						const i = line.indexOf(':');
						if (line.slice(0, i).toLowerCase() === 'status') {
							status = parseInt(line.slice(i + 1), 10);
						} else if (i > 0) {
							headers[line.slice(0, i)] = line.slice(i + 1).trim();
						}
					}
					res.writeHead(status, headers);
					res.end(buf.slice(sep + 4));
				});
				return;
			}
			assert.equal(req.headers['private-token'], 'e2e-token');
			const json = (o: unknown) => {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(o));
			};
			const p = url.pathname.replace('/api/v4/projects/group%2Fproject', '');
			if (p === '/merge_requests' && req.method === 'GET') {
				return json([mr]);
			}
			if (p === '/merge_requests/1') {
				return json(mr);
			}
			if (p === '/merge_requests/1/commits') {
				return json([{ id: head, message: 'MR change', author_name: 'Rev', created_at: '2026-10-20T10:00:00Z' }]);
			}
			if (p === '/merge_requests/1/changes') {
				return json({ changes: [{ new_path: 'a.txt', old_path: 'a.txt', diff: '-three\n+THREE from MR\n' }] });
			}
			if (p === '/merge_requests/1/notes') {
				return json([{ id: 50, author: { username: 'rev' }, created_at: '2026-10-20T11:00:00Z', body: 'Is this loud enough?' }]);
			}
			if (p === '/merge_requests/1/discussions' && req.method === 'GET') {
				return json([{ id: 'disc1', notes: [{ id: 50, position: { new_path: 'a.txt', new_line: 3 } }] }]);
			}
			if (p === '/merge_requests/1/discussions' && req.method === 'POST') {
				posted.push(JSON.parse(body));
				return json({});
			}
			if (p === '/merge_requests/1/discussions/disc1/notes' && req.method === 'POST') {
				posted.push({ reply: true, ...JSON.parse(body) });
				return json({});
			}
			if (p === '/merge_requests/1/approvals') {
				return json({ approved_by: [] });
			}
			if (p === '/merge_requests/1/approve' && req.method === 'POST') {
				posted.push({ approve: true });
				return json({});
			}
			if (p === '/merge_requests/1/discussions/disc1' && req.method === 'PUT') {
				posted.push({ resolve: JSON.parse(body) });
				return json({});
			}
			res.writeHead(404);
			res.end('{}');
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	const port = (server.address() as { port: number }).port;
	try {
		await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', ['127.0.0.1'], vscode.ConfigurationTarget.Global);
		await services().context.secrets.store('changeline.token.gitlab.127.0.0.1', 'e2e-token');
		await repo.addRemote('origin', `http://127.0.0.1:${port}/group/project.git`);
		api._test.hosting.forgetHosting();
		const h = await api._test.hosting.hostingFor(repo, false);
		assert.ok(h, 'GitLab detected');
		assert.equal(h!.target.kind, 'gitlab');
		const list = await h!.provider.list('open');
		assert.deepEqual(list.map((m) => m.title), ['Shout three']);
		const { targets } = await api._test.pullRequests.reviewTargets(1);
		assert.equal(targets.length, 1);
		assert.deepEqual((await api._test.pullRequests.commitFiles(1, head)).map((f) => f.path), ['a.txt'], 'files of one commit of the request');
		const t = targets[0];
		assert.equal(t.review?.comments.length, 1);
		assert.equal(t.review?.comments[0].line, 3);
		assert.equal(await repo.revParse('refs/changeline/pr/1'), head, 'merge request head fetched');
		const content = (await repo.getContent(head, 'a.txt')).toString();
		assert.match(content, /THREE from MR/);
		await t.review!.submit({ line: 3, side: 'RIGHT', body: 'Yes, LGTM' });
		assert.equal(posted.length, 1);
		assert.equal(posted[0].body, 'Yes, LGTM');
		assert.equal(posted[0].position.new_line, 3);
		assert.equal(posted[0].position.head_sha, head);
		await t.review!.submit({ line: 3, side: 'RIGHT', body: 'Reply', inReplyTo: t.review!.comments[0].thread });
		assert.deepEqual(posted[1], { reply: true, body: 'Reply' });

		const pendingComments = await t.review!.submit({ line: 2, side: 'RIGHT', body: 'Pending one' }, 'review');
		assert.equal(posted.length, 2, 'a review comment waits until the review is submitted');
		assert.equal(t.review!.pending(), 1);
		assert.ok(pendingComments.some((c) => c.pending && c.body === 'Pending one'));
		await api._test.pullRequests.submitReview(1, 'approve', '');
		assert.equal(posted[2].body, 'Pending one');
		assert.deepEqual(posted[3], { approve: true });
		assert.equal(t.review!.pending(), 0, 'submitted reviews leave nothing pending');
		await t.review!.resolve!('d:disc1', true);
		assert.deepEqual(posted[4], { resolve: { resolved: true } });
	} finally {
		server.close();
		await repo.removeRemote('origin').catch(() => undefined);
		await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', undefined, vscode.ConfigurationTarget.Global);
		try {
			await removeTree(srv);
		} catch {
			console.log(`  (could not remove ${srv}; it is in the system temp folder)`);
		}
	}
});


test('branch action Checkout and Update checks out a tracked branch and pulls its upstream', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-upd-'));
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('updremote', bare);
	try {
		await repo.run(['push', '-q', 'updremote', 'HEAD:refs/heads/upd']);
		const base = (await repo.revParse('HEAD'))!;
		await repo.run(['checkout', '-q', '-b', 'upd-tmp']);
		const newer = await commitFile('upd.txt', 'remote change\n', 'remote change');
		await repo.run(['push', '-q', 'updremote', 'HEAD:refs/heads/upd']);
		await repo.run(['checkout', '-q', original]);
		await repo.run(['branch', '-D', 'upd-tmp']);
		await repo.run(['fetch', '-q', 'updremote']);
		await repo.run(['branch', 'upd', base]);
		await repo.run(['branch', '--set-upstream-to=updremote/upd', 'upd']);
		await repo.refresh();
		await repo.getRefs();
		await setting('update.method', 'merge');
		await vscode.commands.executeCommand('changeline.showLog');
		const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
		const restore = stubWindow({ info: () => undefined, warning: () => undefined });
		try {
			await vscode.commands.executeCommand('changeline.logBranch.checkoutUpdate', { logId: c.id, ref: 'upd', refType: 'head' });
		} finally {
			restore();
		}
		await waitFor(async () => (await repo.refresh(), repo.state.branch === 'upd' && (await repo.revParse('HEAD')) === newer), 'checked out and updated from updremote/upd', 20000);
	} finally {
		await setting('update.method', undefined);
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'upd']).catch(() => undefined);
		await repo.removeRemote('updremote').catch(() => undefined);
		await repo.refresh();
		try {
			await removeTree(bare);
		} catch {
			console.log(`  (could not remove ${bare})`);
		}
	}
});

test('branches and remotes: rename with unset upstream, tag at a commit, update by reset, rebase with autosquash, worktree include files', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-br-'));
	const wtDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-wt-')), 'wt');
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('brremote', bare);
	const answers: Record<string, (spec: any) => any> = {};
	api._test.setDialogResponder((spec) => {
		const key = Object.keys(answers).find((k) => spec.title.startsWith(k));
		return key ? answers[key](spec) : undefined;
	});
	const restore = stubWindow({ info: () => undefined, warning: (_m, items) => items.find((i) => i === 'Reset') ?? items[0] });
	try {
		await repo.run(['checkout', '-q', '-b', 'ren-src']);
		await repo.run(['push', '-q', '-u', 'brremote', 'ren-src']);
		await repo.refresh();
		await repo.getRefs();
		answers['Rename Branch'] = () => ({ button: 'ok', values: { name: 'ren dst', unsetUpstream: true } });
		await vscode.commands.executeCommand('changeline.renameBranch', repo);
		await repo.refresh();
		assert.equal(repo.state.branch, 'ren_dst', 'the space became the cleanup symbol');
		assert.equal(await repo.getConfig('branch.ren_dst.remote'), undefined, 'upstream unset');

		const parent = (await repo.revParse('HEAD~1'))!;
		answers['Create New Tag'] = () => ({ button: 'ok', values: { name: 'at-parent', force: false, commit: 'HEAD~1', message: '' } });
		await vscode.commands.executeCommand('changeline.newTag', repo);
		assert.equal(await repo.revParse('refs/tags/at-parent^{commit}'), parent, 'tag created at the commit of the dialog');

		await repo.run(['branch', '--set-upstream-to=brremote/ren-src', 'ren_dst']);
		const remoteHead = (await repo.revParse('HEAD'))!;
		await commitFile('reset-me.txt', 'local only\n', 'local commit to drop');
		await repo.refresh();
		await setting('update.method', 'ask');
		let updateSpec: any;
		answers['Update Project'] = (spec) => ((updateSpec = spec), { button: 'reset', values: { method: 'merge', remember: false } });
		await vscode.commands.executeCommand('changeline.updateProject');
		await waitFor(async () => (await repo.refresh(), (await repo.revParse('HEAD')) === remoteHead), 'Reset to the Remote Branch of the Update Project dialog dropped the local commit', 20000);
		assert.deepEqual(updateSpec.fields.find((f: any) => f.id === 'method').options.map((o: any) => o.value), ['merge', 'rebase'], 'Merge and Rebase as in JetBrains');
		assert.deepEqual(updateSpec.extraButtons.map((b: any) => b.label), ['Reset to the Remote Branch']);
		assert.equal(vscode.workspace.getConfiguration('changeline').get('update.method'), 'ask', 'the reset is not remembered as the update method');

		const target = await commitFile('squash.txt', 'one\n', 'squash target');
		await commitFile('squash.txt', 'one\ntwo\n', 'fixup! squash target');
		answers['Rebase'] = () => ({ button: 'ok', values: { onto: parent, autosquash: true, interactive: false, root: false, useOnto: false, otherBranch: false } });
		await vscode.commands.executeCommand('changeline.rebase', repo);
		await repo.refresh();
		assert.equal((await repo.getCommit('HEAD')).subject, 'squash target', 'fixup folded by --autosquash');
		assert.notEqual(await repo.revParse('HEAD'), target);
		assert.equal((await repo.getContent('HEAD', 'squash.txt')).toString(), 'one\ntwo\n');

		fs.writeFileSync(path.join(ws, '.worktreeinclude'), '.env.local\n');
		fs.writeFileSync(path.join(ws, '.env.local'), 'SECRET=1\n');
		fs.appendFileSync(path.join(ws, '.git', 'info', 'exclude'), '\n.env.local\n.worktreeinclude\n');
		answers['Create Worktree'] = () => ({ button: 'ok', values: { ref: 'ren_dst', createBranch: true, branch: 'wt-branch', dir: wtDir } });
		await vscode.commands.executeCommand('changeline.showLog');
		const log = await waitFor(() => api._test.logView.current, 'log controller', 15000);
		await repo.getRefs();
		await vscode.commands.executeCommand('changeline.logBranch.worktree', { logId: log.id, ref: 'ren_dst', refType: 'head' });
		await waitFor(() => fs.existsSync(path.join(wtDir, '.env.local')), 'files of .worktreeinclude copied into the new worktree', 15000);
		assert.equal(fs.readFileSync(path.join(wtDir, '.env.local'), 'utf8'), 'SECRET=1\n');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await setting('update.method', undefined);
		await repo.run(['worktree', 'remove', '--force', wtDir]).catch(() => undefined);
		await repo.run(['branch', '-D', 'wt-branch']).catch(() => undefined);
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'ren_dst', 'ren-src']).catch(() => undefined);
		await repo.run(['tag', '-d', 'at-parent']).catch(() => undefined);
		await repo.removeRemote('brremote').catch(() => undefined);
		fs.rmSync(path.join(ws, '.worktreeinclude'), { force: true });
		fs.rmSync(path.join(ws, '.env.local'), { force: true });
		await repo.refresh();
		await removeTree(bare);
	}
});

test('log changed files: drop selected changes and extract selected changes to a separate commit', async () => {
	const repo = mainRepo();
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	fs.writeFileSync(repo.absolutePath('x1.txt'), 'x1\n');
	fs.writeFileSync(repo.absolutePath('y1.txt'), 'y1\n');
	await repo.stage(['x1.txt', 'y1.txt']);
	await repo.commit({ message: 'two files' });
	const two = (await repo.revParse('HEAD'))!;
	await commitFile('after.txt', 'after\n', 'after two files');
	const w = vscode.window as any;
	const inputBox = w.showInputBox;
	w.showInputBox = async () => 'p2 only';
	const restore = stubWindow({ warning: (_m, items) => items[0], info: () => undefined });
	try {
		await vscode.commands.executeCommand('changeline.logFile.dropSelectedChanges', { logId: c.id, hash: two, path: 'y1.txt', status: 'A' });
		await repo.refresh();
		assert.equal((await repo.getCommit('HEAD')).subject, 'after two files');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'two files');
		assert.equal(await repo.hasFile('HEAD~1', 'x1.txt'), true);
		assert.equal(await repo.hasFile('HEAD~1', 'y1.txt'), false, 'the dropped file is gone from the commit');
		assert.ok(!fs.existsSync(repo.absolutePath('y1.txt')));

		fs.writeFileSync(repo.absolutePath('p1.txt'), 'p1\n');
		fs.writeFileSync(repo.absolutePath('p2.txt'), 'p2\n');
		await repo.stage(['p1.txt', 'p2.txt']);
		await repo.commit({ message: 'pair' });
		const pair = (await repo.revParse('HEAD'))!;
		await vscode.commands.executeCommand('changeline.logFile.extractSelectedChanges', { logId: c.id, hash: pair, path: 'p2.txt', status: 'A' });
		await repo.refresh();
		assert.equal((await repo.getCommit('HEAD')).subject, 'p2 only', 'the selected changes are in a commit of their own');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'pair');
		assert.equal(await repo.hasFile('HEAD~1', 'p2.txt'), false);
		assert.equal(await repo.hasFile('HEAD~1', 'p1.txt'), true);
		assert.equal(await repo.hasFile('HEAD', 'p2.txt'), true);
		assert.equal(read('p2.txt'), 'p2\n');
	} finally {
		restore();
		w.showInputBox = inputBox;
		await repo.refresh();
	}
});

test('partial changelists: new changes go to the active changelist, edited chunks keep theirs', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	const { chunkKey, diffLines, splitLines } = await import('../../shared/diff');
	const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
	await commitFile('track.txt', lines.join('\n') + '\n', 'add track');
	const abs = repo.absolutePath('track.txt');
	const other = cl.create('Other track');
	const write = async (edit: (l: string[]) => void) => {
		const next = [...lines];
		edit(next);
		fs.writeFileSync(abs, next.join('\n') + '\n');
		await repo.refresh();
		return next;
	};
	const keyOf = (next: string[], line: number) => {
		const o = splitLines(lines.join('\n') + '\n');
		const n = splitLines(next.join('\n') + '\n');
		const c = diffLines(o, n).find((x) => x.newStart <= line && line < Math.max(x.newEnd, x.newStart + 1))!;
		return chunkKey(c, o, n);
	};
	try {
		await write((l) => (l[1] = 'line 2 changed'));
		await waitFor(() => api._test.changesView.allFiles().some((f) => f.abs === abs), 'track.txt changed');
		cl.move([abs], other.id);
		await new Promise((r) => setTimeout(r, 400));
		await repo.refresh();
		await new Promise((r) => setTimeout(r, 400));
		const next = await write((l) => {
			l[1] = 'line 2 changed';
			l[9] = 'line 10 new change';
		});
		await waitFor(() => cl.chunkListOf(abs, keyOf(next, 9)) === cl.active.id, 'the new change went to the active changelist', 10000);
		assert.equal(cl.chunkListOf(abs, keyOf(next, 1)), other.id, 'the earlier change stayed in its changelist');
		const edited = await write((l) => {
			l[1] = 'line 2 changed again';
			l[9] = 'line 10 new change';
		});
		await waitFor(() => cl.chunkListOf(abs, keyOf(edited, 1)) === other.id && cl.chunkListOf(abs, keyOf(edited, 9)) === cl.active.id, 'edited chunks keep their changelists', 10000);

		await setting('changelists.allowPartial', false);
		await write((l) => (l[1] = 'line 2 changed'));
		cl.move([abs], other.id);
		await new Promise((r) => setTimeout(r, 400));
		await repo.refresh();
		await new Promise((r) => setTimeout(r, 400));
		const whole = await write((l) => {
			l[1] = 'line 2 changed';
			l[9] = 'line 10 without partial changelists';
		});
		await new Promise((r) => setTimeout(r, 800));
		assert.equal(cl.chunkListOf(abs, keyOf(whole, 9)), other.id, 'without partial changelists a new change stays in the changelist of its file');
		assert.equal(cl.hasPartialLists(abs), false);
	} finally {
		await setting('changelists.allowPartial', undefined);
		await repo.restore(['track.txt']);
		await repo.refresh();
		cl.remove(other.id);
	}
});

test('restore workspace on branch switching reopens the editors and breakpoints of a branch', async () => {
	const repo = mainRepo();
	const original = repo.state.branch!;
	await setting('branches.restoreWorkspace', true);
	const labels = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => t.label)).sort();
	const bp = (file: string, line: number) => new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(repo.absolutePath(file)), new vscode.Position(line, 0)));
	const breakpoints = () => vscode.debug.breakpoints.filter((b): b is vscode.SourceBreakpoint => b instanceof vscode.SourceBreakpoint).map((b) => `${path.basename(b.location.uri.fsPath)}:${b.location.range.start.line}`).sort();
	vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
	try {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('a.txt')), { preview: false });
		vscode.debug.addBreakpoints([bp('a.txt', 0)]);
		await repo.run(['checkout', '-q', '-b', 'ws-branch']);
		await repo.refresh();
		await waitFor(() => repo.state.branch === 'ws-branch', 'on ws-branch');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('b.txt')), { preview: false });
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		vscode.debug.addBreakpoints([bp('b.txt', 0)]);
		await repo.run(['checkout', '-q', original]);
		await repo.refresh();
		await waitFor(() => JSON.stringify(labels()) === JSON.stringify(['a.txt']), `editors of ${original} restored`, 10000).catch((e) => {
			throw new Error(`${(e as Error).message}: ${JSON.stringify(labels())} ${JSON.stringify(breakpoints())}`);
		});
		await waitFor(() => JSON.stringify(breakpoints()) === JSON.stringify(['a.txt:0']), `breakpoints of ${original} restored: ${breakpoints()}`, 10000);
		await repo.run(['checkout', '-q', 'ws-branch']);
		await repo.refresh();
		await waitFor(() => JSON.stringify(labels()) === JSON.stringify(['b.txt']), 'editors of ws-branch restored', 10000);
		await waitFor(() => JSON.stringify(breakpoints()) === JSON.stringify(['b.txt:0']), `breakpoints of ws-branch restored: ${breakpoints()}`, 10000);
	} finally {
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		await setting('branches.restoreWorkspace', undefined);
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'ws-branch']).catch(() => undefined);
		await repo.refresh();
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('generate commit message: prompt with the diff and recent messages, streamed answer', async () => {
	const { commitDiff, generateCommitMessage } = await import('../../generateMessage');
	const repo = mainRepo();
	await commitFile('gen.txt', 'one\n', 'Add gen file');
	fs.writeFileSync(repo.absolutePath('gen.txt'), 'one\ntwo\n');
	fs.writeFileSync(repo.absolutePath('gen-new.txt'), 'brand new\n');
	await repo.refresh();
	try {
		const diff = await commitDiff(repo, ['gen.txt', 'gen-new.txt']);
		assert.match(diff, /\+two/);
		assert.match(diff, /New file gen-new\.txt:\nbrand new/);
		let prompt = '';
		const seen: string[] = [];
		const model = {
			sendRequest: async (messages: vscode.LanguageModelChatMessage[]) => {
				prompt = messages
					.map((m) => {
						const content = (m as unknown as { content: string | { value?: string }[] }).content;
						return typeof content === 'string' ? content : content.map((p) => p.value ?? '').join('');
					})
					.join('\n');
				return { text: (async function* () {
					yield '```\nAdd second line';
					yield ' to gen\n```';
				})() } as unknown as vscode.LanguageModelChatResponse;
			},
		};
		const text = await generateCommitMessage(model, diff, ['Add gen file', 'Fix typo'], (t) => seen.push(t));
		assert.equal(text, 'Add second line to gen');
		assert.deepEqual(seen, ['Add second line', 'Add second line to gen\n']);
		assert.match(prompt, /Recent commit messages:\n- Add gen file\n- Fix typo/);
		assert.match(prompt, /\+two/);
	} finally {
		await repo.restore(['gen.txt']);
		fs.rmSync(repo.absolutePath('gen-new.txt'), { force: true });
		await repo.refresh();
	}
});

test('smart checkout with the shelve policy puts local changes on the shelf and brings them back', async () => {
	const repo = mainRepo();
	const original = repo.state.branch!;
	await commitFile('smart.txt', '1\n2\n3\n4\n5\n6\n', 'add smart');
	await repo.run(['checkout', '-q', '-b', 'smart-br']);
	await commitFile('smart.txt', 'X\n2\n3\n4\n5\n6\n', 'smart on branch');
	await repo.run(['checkout', '-q', original]);
	await repo.refresh();
	fs.writeFileSync(repo.absolutePath('smart.txt'), '1\n2\n3\n4\n5\nY\n');
	await repo.refresh();
	await setting('saveChanges', 'shelve');
	const shelfBefore = (await api._test.services().shelf.list()).length;
	const restore = stubWindow({ warning: (_m, items) => items.find((i) => i.startsWith('Smart')), info: () => undefined });
	try {
		await vscode.commands.executeCommand('changeline.showLog');
		const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
		await repo.getRefs();
		await vscode.commands.executeCommand('changeline.logBranch.checkout', { logId: c.id, ref: 'smart-br', refType: 'head' });
		await waitFor(async () => (await repo.refresh(), repo.state.branch === 'smart-br'), 'checked out', 15000);
		await waitFor(() => read('smart.txt') === 'X\n2\n3\n4\n5\nY\n', 'local change merged back from the shelf', 15000);
		assert.ok((await api._test.services().shelf.list()).length >= shelfBefore, 'the changes went through the shelf');
		assert.ok((await api._test.services().shelf.list()).some((l) => /Uncommitted changes before checkout/.test(l.name)), 'shelf entry named after the operation');
	} finally {
		restore();
		await setting('saveChanges', undefined);
		await repo.run(['checkout', '-q', '--force', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'smart-br']).catch(() => undefined);
		await repo.refresh();
	}
});

test('compare with branch keeps the excluded chunks of a partially included file', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const base = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
	await commitFile('keep.txt', base, 'add keep');
	await repo.run(['branch', 'keep-br']);
	const head = base.replace('line 6\n', 'line six\n');
	await commitFile('keep.txt', head, 'middle change');
	const edited = head.replace('line 1\n', 'FIRST\n').replace('line 12\n', 'LAST\n');
	fs.writeFileSync(repo.absolutePath('keep.txt'), edited);
	await repo.refresh();
	const { diffLines, splitLines, chunkKey } = await import('../../shared/diff');
	const ol = splitLines(head);
	const nl = splitLines(edited);
	const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
	assert.equal(keys.length, 2);
	const abs = repo.absolutePath('keep.txt');
	s.changelists.setIncluded([abs], true);
	s.changelists.setChunkInclusion(abs, keys[1], false, keys);
	assert.ok(s.changelists.getExcludedChunks(abs).has(keys[1]));
	const restore = stubWindow({ quickPick: (items) => items.find((i) => i.name === 'keep-br') });
	try {
		await vscode.commands.executeCommand('changeline.compareWithBranch', vscode.Uri.file(abs));
		const panel = await waitFor(() => api._test.diffPanel(), 'diff panel');
		const data = (await panel.request('ready')) as { mode: string; capabilities: { include: boolean; revert: boolean } };
		assert.equal(data.mode, 'compare');
		assert.equal(data.capabilities.include, false, 'no include checkboxes against a branch');
		assert.equal(data.capabilities.revert, true, 'changes can still be taken from the branch');
		assert.ok(s.changelists.getExcludedChunks(abs).has(keys[1]), 'the excluded chunk is kept');
	} finally {
		restore();
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['checkout', '--', 'keep.txt']).catch(() => undefined);
		await repo.run(['branch', '-D', 'keep-br']).catch(() => undefined);
		await repo.refresh();
	}
});

test('changelists: commit message draft per changelist, empty inactive changelist removed silently', async () => {
	const s = api._test.services();
	const cl = s.changelists;
	const commit = api._test.commit;
	const first = cl.active;
	const other = cl.create('Draft list');
	try {
		commit.setMessage('Draft for the first list');
		cl.setActive(other.id);
		await waitFor(() => cl.get(first.id)?.comment === 'Draft for the first list', 'draft kept as the comment of the previous changelist');
		assert.equal(commit.message, 'Draft list', 'a changelist without a comment offers its name as message');
		cl.setActive(first.id);
		await waitFor(() => commit.message === 'Draft for the first list', 'draft restored with its changelist');
		await setting('changelists.removeEmptyInactive', 'silently');
		cl.setActive(other.id);
		cl.setActive(first.id);
		await waitFor(() => !cl.get(other.id), 'the empty changelist was removed when it became inactive');
	} finally {
		await setting('changelists.removeEmptyInactive', undefined);
		if (cl.get(other.id)) {
			cl.setActive(first.id);
			cl.remove(other.id);
		}
		cl.edit(first.id, first.name, undefined);
		commit.setMessage('');
	}
});

test('apply patch from the clipboard into a changelist with message and author of git format-patch', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const cl = s.changelists;
	const h = await commitFile('patched.txt', 'patched content\n', 'Added patched file\n\nWith a body.');
	const patch = await repo.formatPatch([h]);
	await repo.run(['reset', '--keep', 'HEAD~1']);
	await repo.refresh();
	await vscode.env.clipboard.writeText(patch);
	api._test.setDialogResponder((spec) => (spec.fields.some((f) => f.id === 'threeWay') ? { button: 'ok', values: { files: ['patched.txt'], changelist: 'Patched', threeWay: true, index: false } } : undefined));
	try {
		await vscode.commands.executeCommand('changeline.applyPatchFromClipboard', repo);
		assert.equal(read('patched.txt'), 'patched content\n');
		await repo.refresh();
		assert.equal(cl.listOf(repo.absolutePath('patched.txt')).name, 'Patched', 'the files went to the chosen changelist');
		assert.equal(api._test.commit.message, 'Added patched file\n\nWith a body.', 'message from the patch');
		assert.equal(api._test.commit.options.author, 'E2E Tester <e2e@example.com>', 'author from the patch');
	} finally {
		api._test.setDialogResponder(undefined);
		await api._test.commit.setOptions({ author: '' });
		api._test.commit.setMessage('');
		fs.rmSync(repo.absolutePath('patched.txt'), { force: true });
		const list = cl.findByName('Patched');
		if (list) {
			cl.remove(list.id);
		}
		await repo.refresh();
	}
});

test('shelf: Show Diff with Local compares the shelved file with the local one', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	await commitFile('shelfdiff.txt', 'base\n', 'shelfdiff base');
	fs.writeFileSync(repo.absolutePath('shelfdiff.txt'), 'shelved\n');
	await repo.refresh();
	const change = repo.state.changes.find((c) => c.path === 'shelfdiff.txt')!;
	const list = await s.shelf.shelve('diff with local', [{ repo, change }]);
	fs.writeFileSync(repo.absolutePath('shelfdiff.txt'), 'local\n');
	try {
		await vscode.commands.executeCommand('changeline.shelf.showDiffWithLocal', { type: 'file', list, repoIndex: 0, file: list.repos[0].files[0] });
		const panel = await waitFor(() => api._test.diffPanel(), 'diff panel');
		const data = (await panel.request('ready')) as { left: string; right: string; leftTitle: string };
		assert.equal(data.left, 'local\n');
		assert.equal(data.right, 'shelved\n');
		assert.equal(data.leftTitle, 'Local');
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await s.shelf.delete(list);
		await repo.run(['checkout', '--', 'shelfdiff.txt']);
		await repo.refresh();
	}
});

test('amend a specific earlier commit with the included changes (fixup and autosquash)', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const target = await commitFile('amend-a.txt', 'a\n', 'amend target');
	await commitFile('amend-b.txt', 'b\n', 'amend later');
	fs.writeFileSync(repo.absolutePath('amend-a.txt'), 'a amended\n');
	fs.writeFileSync(repo.absolutePath('amend-b.txt'), 'b local only\n');
	await repo.refresh();
	await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'amend-a.txt'), 'change listed');
	s.changelists.includeOnly([repo.absolutePath('amend-a.txt')]);
	try {
		assert.equal(await api._test.commit.amendSpecific(repo, target), true);
		const head = await repo.getCommit('HEAD');
		assert.equal(head.subject, 'amend later', 'the later commit stays on top');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'amend target', 'no fixup commit left');
		assert.equal((await repo.getContent('HEAD~1', 'amend-a.txt')).toString(), 'a amended\n', 'the change went into the earlier commit');
		assert.equal(read('amend-b.txt'), 'b local only\n', 'other local changes survived the rebase');
	} finally {
		await repo.run(['checkout', '--', 'amend-b.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('Amend with an earlier commit chosen next to the checkbox: Amend Commit folds the changes in, an edited message replaces the old one', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const commit = api._test.commit;
	const target = await commitFile('amend-t.txt', 't\n', 'amend target two');
	await commitFile('amend-u.txt', 'u\n', 'amend later two');
	try {
		fs.writeFileSync(repo.absolutePath('amend-t.txt'), 't amended\n');
		await repo.refresh();
		await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'amend-t.txt'), 'change listed');
		s.changelists.includeOnly([repo.absolutePath('amend-t.txt')]);
		commit.setMessage('');
		await commit.setAmendTarget(repo, target);
		assert.equal(commit.amend, true, 'choosing a commit checks Amend');
		assert.equal(commit.amendTarget?.subject, 'amend target two');
		assert.equal(commit.message.trim(), 'amend target two', 'its message is loaded');
		assert.equal(await commit.commit({ message: commit.message, amend: true, push: false, options: commit.options }), true);
		assert.equal((await repo.getCommit('HEAD')).subject, 'amend later two', 'the later commit stays on top');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'amend target two');
		assert.equal((await repo.getContent('HEAD~1', 'amend-t.txt')).toString(), 't amended\n', 'the change went into the chosen commit');
		assert.equal(commit.amend, false);
		assert.equal(commit.amendTarget, undefined, 'back to the last commit');

		fs.writeFileSync(repo.absolutePath('amend-t.txt'), 't amended twice\n');
		await repo.refresh();
		await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'amend-t.txt'), 'second change listed');
		s.changelists.includeOnly([repo.absolutePath('amend-t.txt')]);
		await commit.setAmendTarget(repo, (await repo.revParse('HEAD~1'))!);
		assert.equal(await commit.commit({ message: 'amend target renamed', amend: true, push: false, options: commit.options }), true);
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'amend target renamed', 'the edited message replaced the old one');
		assert.equal((await repo.getContent('HEAD~1', 'amend-t.txt')).toString(), 't amended twice\n');
		assert.equal((await repo.getCommit('HEAD')).subject, 'amend later two');

		await commit.setAmendTarget(repo, (await repo.revParse('HEAD'))!);
		assert.equal(commit.amendTarget, undefined, 'the last commit is the plain Amend');
		await commit.setAmend(false);
	} finally {
		await commit.setAmend(false);
		commit.setMessage('');
		await repo.refresh();
	}
});

test('drag and drop between Local Changes and the shelf shelves and unshelves into a changelist', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	await commitFile('dnd.txt', 'base\n', 'dnd base');
	fs.writeFileSync(repo.absolutePath('dnd.txt'), 'dragged\n');
	await repo.refresh();
	const file = await waitFor(() => api._test.changesView.allFiles().find((f) => f.change.path === 'dnd.txt'), 'dnd.txt listed');
	const before = (await s.shelf.list()).length;
	const w = vscode.window as any;
	const inputBox = w.showInputBox;
	let offeredName: string | undefined;
	w.showInputBox = async (o: vscode.InputBoxOptions) => ((offeredName = o.value), 'Dragged to the shelf');
	try {
		await vscode.commands.executeCommand('changeline.changes.shelveFiles', [file.id]);
		assert.equal(read('dnd.txt'), 'base\n', 'dropping on the shelf shelved the change');
		await waitFor(async () => (await s.shelf.list()).some((l) => !l.deleted && l.name === 'Dragged to the shelf'), 'the name can be edited after the drop');
		assert.ok(offeredName, 'the default name is offered');
	} finally {
		w.showInputBox = inputBox;
	}
	const list = (await s.shelf.list()).find((l) => !l.deleted && l.repos.some((r) => r.files.some((f) => f.path === 'dnd.txt')))!;
	assert.ok(list && (await s.shelf.list()).length > before);
	const target = s.changelists.create('Dropped here');
	try {
		await vscode.commands.executeCommand('changeline.shelf.unshelveDropped', [{ type: 'list', list }], target.id);
		assert.equal(read('dnd.txt'), 'dragged\n', 'dropping on Local Changes unshelved it');
		await repo.refresh();
		assert.equal(s.changelists.listOf(repo.absolutePath('dnd.txt')).id, target.id, 'into the changelist it was dropped on');
	} finally {
		await repo.run(['checkout', '--', 'dnd.txt']).catch(() => undefined);
		s.changelists.remove(target.id);
		await repo.refresh();
	}
});

test('compare two files of the project and a file with the editor', async () => {
	const repo = mainRepo();
	fs.writeFileSync(repo.absolutePath('cmp-a.txt'), 'one\ntwo\n');
	fs.writeFileSync(repo.absolutePath('cmp-b.txt'), 'one\nTWO\n');
	try {
		await vscode.commands.executeCommand('changeline.compareFiles', vscode.Uri.file(repo.absolutePath('cmp-a.txt')), [vscode.Uri.file(repo.absolutePath('cmp-a.txt')), vscode.Uri.file(repo.absolutePath('cmp-b.txt'))]);
		const panel = await waitFor(() => api._test.diffPanel(), 'diff panel');
		const data = (await panel.request('ready')) as { left: string; right: string; mode: string; capabilities: { acceptLeft?: boolean; revert: boolean } };
		assert.deepEqual([data.left, data.right, data.mode], ['one\ntwo\n', 'one\nTWO\n', 'compare']);
		assert.deepEqual([data.capabilities.revert, data.capabilities.acceptLeft], [true, true], 'chevrons in both directions');
		const { chunkKey, diffLines, splitLines } = await import('../../shared/diff');
		const keyOf = (l: string, r: string) => {
			const o = splitLines(l);
			const n = splitLines(r);
			return chunkKey(diffLines(o, n)[0], o, n);
		};
		await panel.request('acceptLeftChunk', { key: keyOf('one\ntwo\n', 'one\nTWO\n'), whitespace: 'none', append: true });
		assert.equal(read('cmp-a.txt'), 'one\ntwo\nTWO\n', '« with Ctrl appends the right lines on the left');
		await panel.request('revertChunk', { key: keyOf('one\ntwo\nTWO\n', 'one\nTWO\n'), whitespace: 'none', append: true });
		assert.equal(read('cmp-b.txt'), 'one\ntwo\nTWO\n', '» with Ctrl appends the left lines (the deleted "two") on the right');
		fs.writeFileSync(repo.absolutePath('cmp-a.txt'), 'one\ntwo\n');
		fs.writeFileSync(repo.absolutePath('cmp-b.txt'), 'one\nTWO\n');
		await panel.request('acceptLeftChunk', { key: keyOf('one\ntwo\n', 'one\nTWO\n'), whitespace: 'none' });
		assert.equal(read('cmp-a.txt'), 'one\nTWO\n', '« replaces on the left');
		fs.writeFileSync(repo.absolutePath('cmp-a.txt'), 'one\ntwo\n');
		fs.writeFileSync(repo.absolutePath('cmp-third.txt'), 'third\n');
		const ow = vscode.window as any;
		const openDlg = ow.showOpenDialog;
		ow.showOpenDialog = async () => [vscode.Uri.file(repo.absolutePath('cmp-third.txt'))];
		try {
			await panel.request('threeSide');
		} finally {
			ow.showOpenDialog = openDlg;
		}
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label.endsWith('↔ cmp-third.txt'))), 'Switch to Three-Side Viewer loads a third file');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const untitled = await vscode.workspace.openTextDocument({ content: 'one\n' });
		await vscode.window.showTextDocument(untitled);
		await vscode.commands.executeCommand('changeline.compareWithEditor', vscode.Uri.file(repo.absolutePath('cmp-a.txt')));
		const second = await waitFor(() => api._test.diffPanel(), 'diff panel with the editor');
		const withEditor = (await second.request('ready')) as { left: string; right: string };
		assert.deepEqual([withEditor.left, withEditor.right], ['one\ntwo\n', 'one\n']);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		const w = vscode.window as any;
		const open = w.showOpenDialog;
		w.showOpenDialog = async () => [vscode.Uri.file(repo.absolutePath('cmp-b.txt'))];
		try {
			await vscode.commands.executeCommand('changeline.compareWith', vscode.Uri.file(repo.absolutePath('cmp-a.txt')));
		} finally {
			w.showOpenDialog = open;
		}
		const chosen = await waitFor(() => api._test.diffPanel(), 'diff with the chosen file');
		assert.deepEqual(((await chosen.request('ready')) as { right: string }).right, 'one\nTWO\n', 'Compare With... asks for the other file');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		fs.writeFileSync(repo.absolutePath('cmp-c.txt'), 'ONE\ntwo\n');
		const three = ['cmp-a.txt', 'cmp-b.txt', 'cmp-c.txt'].map((f) => vscode.Uri.file(repo.absolutePath(f)));
		await vscode.commands.executeCommand('changeline.compareFiles', three[0], three);
		await waitFor(() => hasTab('cmp-a.txt ↔ cmp-b.txt ↔ cmp-c.txt'), 'three files in the three-side viewer');
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		fs.rmSync(repo.absolutePath('cmp-a.txt'), { force: true });
		fs.rmSync(repo.absolutePath('cmp-b.txt'), { force: true });
		fs.rmSync(repo.absolutePath('cmp-c.txt'), { force: true });
		fs.rmSync(repo.absolutePath('cmp-third.txt'), { force: true });
		await repo.refresh();
	}
});

test('line-level partial commit: an excluded line of a chunk stays out of the commit', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	await commitFile('lines.txt', 'a\nb\nc\n', 'lines base');
	fs.writeFileSync(repo.absolutePath('lines.txt'), 'a\nB\nX\nc\n');
	await repo.refresh();
	const file = await waitFor(() => api._test.changesView.allFiles().find((f) => f.change.path === 'lines.txt'), 'lines.txt listed');
	const { chunkKey, chunkLineKey, diffLines, splitLines } = await import('../../shared/diff');
	const ol = splitLines('a\nb\nc\n');
	const nl = splitLines('a\nB\nX\nc\n');
	const key = chunkKey(diffLines(ol, nl)[0], ol, nl);
	s.changelists.includeOnly([file.abs]);
	await vscode.commands.executeCommand('changeline.changes.open', file);
	const panel = await waitFor(() => api._test.diffPanel(), 'diff panel');
	await panel.request('toggleLine', { key: chunkLineKey(key, '+', 1), included: false });
	const data = (await panel.request('ready')) as { excluded: string[] };
	assert.ok(data.excluded.includes(chunkLineKey(key, '+', 1)), 'the line is shown as excluded');
	assert.equal(await api._test.commit.commit({ message: 'only B', amend: false, push: false, options: api._test.commit.options }), true);
	assert.equal((await repo.getContent('HEAD', 'lines.txt')).toString(), 'a\nB\nc\n', 'X was not committed');
	assert.equal(read('lines.txt'), 'a\nB\nX\nc\n', 'the working file keeps it');
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await repo.run(['checkout', '--', 'lines.txt']);
	await repo.refresh();
});

test('log: rebase the current branch onto a selected commit', async () => {
	const repo = mainRepo();
	const original = repo.state.branch!;
	await repo.run(['checkout', '-q', '-b', 'onto-target']);
	const target = await commitFile('onto.txt', 'target\n', 'onto target');
	await repo.run(['checkout', '-q', original]);
	await repo.run(['checkout', '-q', '-b', 'onto-work']);
	await commitFile('onto-work.txt', 'work\n', 'onto work');
	await repo.refresh();
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	const restore = stubWindow({ warning: (_m, items) => items[0], info: () => undefined });
	try {
		await vscode.commands.executeCommand('changeline.log.rebaseOntoCommit', { logId: c.id, hash: target });
		assert.equal(await repo.revParse('HEAD~1'), target, 'onto-work now sits on the selected commit');
		assert.equal((await repo.getCommit('HEAD')).subject, 'onto work');
	} finally {
		restore();
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'onto-target', 'onto-work']).catch(() => undefined);
		await repo.refresh();
	}
});

test('review comments in the editor: threads, review comment, reply, resolve', async () => {
	const { PrEditorComments } = await import('../../views/prEditorComments');
	const repo = mainRepo();
	const calls: string[] = [];
	let pending: { body: string; line: number }[] = [];
	const editor = new PrEditorComments();
	const details = {
		number: 5, title: 'Editor review', state: 'open', draft: false, author: { login: 'a' }, createdAt: '', updatedAt: '', url: '', headRef: 'x', headSha: 'h', baseRef: 'main', labels: [],
		body: '', baseSha: 'b', reviewers: [], assignees: [], commits: [], files: [{ path: 'b.txt', status: 'M', additions: 1, deletions: 0 }],
		timeline: [
			{ id: '1', kind: 'reviewComment', author: { login: 'lea' }, createdAt: '2026-01-01T00:00:00Z', body: 'First', path: 'b.txt', line: 1, side: 'RIGHT', thread: 't1', resolved: false },
			{ id: '2', kind: 'reviewComment', author: { login: 'max' }, createdAt: '2026-01-01T01:00:00Z', body: 'Answer', path: 'b.txt', line: 1, side: 'RIGHT', thread: 't1', inReplyTo: 't1', resolved: false, reactions: { heart: 2 } },
			{ id: '3', kind: 'reviewComment', author: { login: 'lea' }, createdAt: '2026-01-01T00:00:00Z', body: 'Old side', path: 'b.txt', line: 1, side: 'LEFT', thread: 't2' },
		],
	} as any;
	const provider = {
		lineComment: async (_n: number, p: { body: string; inReplyTo?: string }) => void calls.push(`comment:${p.body}:${p.inReplyTo ?? ''}`),
		resolveThread: async (_n: number, thread: string, resolved: boolean) => void calls.push(`resolve:${thread}:${resolved}`),
		editComment: async (_n: number, c: { id: string }, body: string) => void calls.push(`edit:${c.id}:${body}`),
		deleteComment: async (_n: number, c: { id: string }) => void calls.push(`delete:${c.id}`),
		react: async (_n: number, c: { id: string }, key: string) => void calls.push(`react:${c.id}:${key}`),
	} as any;
	const review = { n: 5, repo, details, provider, me: 'max', applySuggestion: async (id: string, commit: boolean) => void calls.push(`suggest:${id}:${commit}`), pending: () => pending as any, addPending: async (c: any) => void (pending = [...pending, c]), reload: async () => editor.show(review) };
	try {
		editor.show(review);
		const threads = (editor as any).threads as vscode.CommentThread[];
		assert.equal(threads.length, 1, 'one thread on the new side');
		assert.equal(threads[0].comments.length, 2);
		assert.equal(threads[0].contextValue, 'changeline-unresolved');
		await editor.submit({ thread: threads[0], text: 'Reply here' }, 'single');
		assert.deepEqual(calls, ['comment:Reply here:t1']);
		const fresh = vscode.comments.createCommentController('changeline.e2e', 'e2e').createCommentThread(vscode.Uri.file(repo.absolutePath('b.txt')), new vscode.Range(0, 0, 0, 0), []);
		await editor.submit({ thread: fresh, text: 'Later' }, 'review');
		assert.deepEqual(pending.map((p) => [p.body, p.line]), [['Later', 1]], 'a review comment waits in the pending review');
		assert.equal(((editor as any).threads as vscode.CommentThread[]).filter((t) => t.contextValue === 'changeline-pending').length, 1);
		await editor.resolve(((editor as any).threads as vscode.CommentThread[])[0], true);
		assert.equal(calls.at(-1), 'resolve:t1:true');

		const thread = ((editor as any).threads as vscode.CommentThread[])[0];
		assert.deepEqual(thread.comments.map((c) => c.contextValue), [undefined, 'changeline-own'], 'own comments can be edited and deleted');
		assert.equal(thread.comments[1].reactions?.find((r) => r.label === '❤️')?.count, 2, 'reaction counts in the editor');
		await ((editor as any).controller as vscode.CommentController).reactionHandler!(thread.comments[0], { label: '👍', iconPath: '', count: 0, authorHasReacted: false });
		assert.equal(calls.at(-1), 'react:1:+1');
		await editor.applySuggestion(thread.comments[0] as any, true);
		assert.equal(calls.at(-1), 'suggest:1:true');
		const own = thread.comments[1] as any;
		editor.startEdit(own);
		assert.equal(thread.comments[1].mode, vscode.CommentMode.Editing);
		await editor.saveEdit({ ...thread.comments[1], body: 'Answer, edited' } as any);
		assert.equal(calls.at(-1), 'edit:2:Answer, edited');
		const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Delete') });
		try {
			await editor.delete(((editor as any).threads as vscode.CommentThread[])[0].comments[1] as any);
		} finally {
			restore();
		}
		assert.equal(calls.at(-1), 'delete:2');
	} finally {
		editor.dispose();
	}
});

type Answer = (message: string, items: string[]) => string | undefined;

/** Answers modals and pickers the extension raises (the test shares the extension's `vscode` API object). */
function stubWindow(h: { warning?: Answer; info?: Answer; quickPick?: (items: any[]) => any; inputBox?: (options: vscode.InputBoxOptions) => string | undefined }): () => void {
	const w = vscode.window as any;
	const orig = { showWarningMessage: w.showWarningMessage, showInformationMessage: w.showInformationMessage, showQuickPick: w.showQuickPick, showInputBox: w.showInputBox };
	if (h.inputBox) {
		w.showInputBox = async (options: vscode.InputBoxOptions) => h.inputBox!(options ?? {});
	}
	const strings = (rest: unknown[]) => rest.filter((r): r is string => typeof r === 'string');
	if (h.warning) {
		w.showWarningMessage = async (m: string, ...rest: unknown[]) => h.warning!(m, strings(rest));
	}
	if (h.info) {
		w.showInformationMessage = async (m: string, ...rest: unknown[]) => h.info!(m, strings(rest));
	}
	if (h.quickPick) {
		w.showQuickPick = async (items: any) => h.quickPick!(await items);
	}
	return () => Object.assign(w, orig);
}

interface FakeInputBox {
	value: string;
	title?: string;
	buttons: readonly vscode.QuickInputButton[];
	validationMessage?: string;
	accept(): void;
	hide(): void;
	trigger(index: number): Promise<void>;
}

/** Answers the Create Patch from Local Changes dialog with the preselected files. */
function localPatchAnswer(spec: import('../../shared/types').DialogSpec, message = 'Local patch'): DialogResult | undefined {
	return spec.title === 'Create Patch from Local Changes' ? { button: 'ok', values: { files: spec.fields.find((f) => f.id === 'files')!.value as string[], message } } : undefined;
}

/** Replaces vscode.window.createInputBox with a box that `script` drives once it is shown. */
function stubInputBox(script: (box: FakeInputBox) => void | Promise<void>): () => void {
	const w = vscode.window as any;
	const orig = w.createInputBox;
	w.createInputBox = () => {
		const on = { accept: [] as (() => unknown)[], hide: [] as (() => unknown)[], button: [] as ((b: unknown) => unknown)[] };
		const reg = (list: ((...a: any[]) => unknown)[]) => (f: (...a: any[]) => unknown) => (list.push(f), { dispose: () => undefined });
		const box: FakeInputBox & Record<string, unknown> = {
			value: '',
			buttons: [],
			onDidAccept: reg(on.accept),
			onDidHide: reg(on.hide),
			onDidTriggerButton: reg(on.button),
			onDidChangeValue: reg([]),
			show: () => void setTimeout(() => void script(box), 0),
			dispose: () => undefined,
			accept: () => on.accept.forEach((f) => f()),
			hide: () => on.hide.forEach((f) => f()),
			trigger: async (i: number) => {
				await Promise.all(on.button.map((f) => f(box.buttons[i])));
			},
		};
		return box;
	};
	return () => (w.createInputBox = orig);
}

function mainRepo() {
	return api._test.services().repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(ws))!;
}

async function commitFile(rel: string, content: string, message: string): Promise<string> {
	const repo = mainRepo();
	fs.writeFileSync(path.join(ws, rel), content);
	await repo.stage([rel]);
	await repo.commit({ message });
	await repo.refresh();
	return (await repo.revParse('HEAD'))!;
}

const read = (rel: string) => fs.readFileSync(path.join(ws, rel), 'utf8');

/** Waits until VS Code knows a task of .vscode/tasks.json; the file is written again when its change was not noticed. */
async function tasksPickedUp(name: string): Promise<void> {
	const file = path.join(ws, '.vscode', 'tasks.json');
	let touched = Date.now();
	await waitFor(
		async () => {
			if ((await vscode.tasks.fetchTasks()).some((t) => t.name === name)) {
				return true;
			}
			if (Date.now() - touched > 3000) {
				fs.writeFileSync(file, fs.readFileSync(file));
				touched = Date.now();
			}
			return false;
		},
		`tasks.json picked up (${name})`,
		30000,
	);
}

/** A path as the file system spells it (on Windows: long names and the drive letter in upper case), for comparisons. */
const canon = (p: string) => {
	try {
		return fs.realpathSync.native(p);
	} catch {
		return path.resolve(p);
	}
};
const hasTab = (label: string | RegExp) => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => (typeof label === 'string' ? t.label === label : label.test(t.label))));
const setting = (key: string, value: unknown, target = vscode.ConfigurationTarget.Global) => vscode.workspace.getConfiguration('changeline').update(key, value, target);

/** Modifies a tracked file and includes only it in the next commit. */
async function changeOnly(rel: string, content: string): Promise<string> {
	const repo = mainRepo();
	const abs = repo.absolutePath(rel);
	fs.writeFileSync(abs, content);
	await repo.refresh();
	await waitFor(() => {
		const status = repo.state.changes.find((c) => c.path === rel)?.status;
		return !!status && api._test.changesView.allFiles().some((f) => f.abs === abs && f.group === 'changelist' && f.change.status === status);
	}, `${rel} in Local Changes with its current status`);
	api._test.services().changelists.includeOnly([abs]);
	return abs;
}


test('before-commit checks: analyze code, check TODO, run tests, reformat, optimize imports', async () => {
	const repo = mainRepo();
	const commit = api._test.commit;
	const run = (message: string, options: Partial<typeof commit.options>) => commit.commit({ message, amend: false, push: false, options: { ...commit.options, checksAfterCommit: false, ...options } });
	const head = async (rel: string) => (await repo.getContent('HEAD', rel)).toString();
	await commitFile('chk.txt', 'x1\n', 'add chk');
	const asked: string[] = [];
	let answer: string | undefined;
	const restore = stubWindow({ warning: (m) => (asked.push(m), answer) });
	try {
		const abs = await changeOnly('chk.txt', 'x2\n');
		const dc = vscode.languages.createDiagnosticCollection('changeline-test');
		dc.set(vscode.Uri.file(abs), [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), 'broken', vscode.DiagnosticSeverity.Error)]);
		answer = 'Review';
		assert.equal(await run('analyzed', { analyzeCode: true }), false);
		assert.ok(asked.some((m) => /Code analysis found 1 error and 0 warnings/.test(m)), asked.join(' | '));
		assert.equal(await head('chk.txt'), 'x1\n');
		answer = 'Commit Anyway';
		assert.equal(await run('analyzed', { analyzeCode: true }), true);
		assert.equal(await head('chk.txt'), 'x2\n');
		dc.dispose();

		await changeOnly('chk.txt', 'x3\n// TODO later\n');
		answer = undefined;
		assert.equal(await run('todo', { checkTodo: true }), false);
		assert.ok(asked.some((m) => /1 new TODO item found:\nchk\.txt:2/.test(m)), asked.join(' | '));
		answer = 'Commit Anyway';
		assert.equal(await run('todo', { checkTodo: true }), true);

		fs.mkdirSync(path.join(ws, '.vscode'), { recursive: true });
		fs.writeFileSync(path.join(ws, '.vscode', 'tasks.json'), JSON.stringify({ version: '2.0.0', tasks: [
			{ label: 'jg-fail', type: 'shell', command: 'exit 3', presentation: { reveal: 'never' }, problemMatcher: [] },
			{ label: 'jg-ok', type: 'shell', command: 'exit 0', presentation: { reveal: 'never' }, problemMatcher: [] },
		] }));
		await tasksPickedUp('jg-ok');
		await changeOnly('chk.txt', 'x4\n');
		await setting('commit.testTask', 'jg-fail', vscode.ConfigurationTarget.Workspace);
		answer = undefined;
		assert.equal(await run('tested', { runTests: true }), false);
		assert.ok(asked.some((m) => /Tests failed \("jg-fail" exited with code 3\)/.test(m)), asked.join(' | '));
		await setting('commit.testTask', 'jg-ok', vscode.ConfigurationTarget.Workspace);
		assert.equal(await run('tested', { runTests: true }), true);
		assert.equal(await head('chk.txt'), 'x4\n');

		await changeOnly('chk.txt', 'x5\n');
		await setting('commit.testTask', 'jg-fail', vscode.ConfigurationTarget.Workspace);
		asked.length = 0;
		assert.equal(await run('post-checked', { runTests: true, checksAfterCommit: true }), true, 'advanced checks after the commit do not block it');
		assert.equal(await head('chk.txt'), 'x5\n');
		assert.match((await commit.postCommitChecks).join(), /Tests failed \("jg-fail" exited with code 3\)/);
		await waitFor(() => asked.some((m) => /Commit checks failed for "post-checked"/.test(m)), 'warning after the commit');

		await commitFile('imp.fmt', 'b\na\n', 'add imp');
		const selector = { pattern: '**/*.fmt' };
		const fmt = vscode.languages.registerDocumentFormattingEditProvider(selector, {
			provideDocumentFormattingEdits: (doc) => [vscode.TextEdit.replace(new vscode.Range(0, 0, doc.lineCount, 0), doc.getText().toUpperCase())],
		});
		const imports = vscode.languages.registerCodeActionsProvider(selector, {
			provideCodeActions: (doc) => {
				const action = new vscode.CodeAction('Sort lines', vscode.CodeActionKind.SourceOrganizeImports);
				action.edit = new vscode.WorkspaceEdit();
				action.edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), doc.getText().split('\n').filter(Boolean).sort().join('\n') + '\n');
				return [action];
			},
		}, { providedCodeActionKinds: [vscode.CodeActionKind.SourceOrganizeImports] });
		await changeOnly('imp.fmt', 'd\nc\n');
		assert.equal(await run('formatted', { reformatCode: true, optimizeImports: true }), true);
		assert.equal(await head('imp.fmt'), 'C\nD\n');
		assert.equal(read('imp.fmt'), 'C\nD\n');
		fmt.dispose();
		imports.dispose();
		const fixAll = vscode.languages.registerCodeActionsProvider(selector, {
			provideCodeActions: (doc) => {
				const action = new vscode.CodeAction('Fix all', vscode.CodeActionKind.SourceFixAll);
				action.edit = new vscode.WorkspaceEdit();
				action.edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), doc.getText().replace(/;;/g, ';'));
				return [action];
			},
		}, { providedCodeActionKinds: [vscode.CodeActionKind.SourceFixAll] });
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const impAbs = await changeOnly('imp.fmt', 'x();;\n');
		await waitFor(() => {
			const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === vscode.Uri.file(impAbs).fsPath);
			return !open || open.getText() === 'x();;\n';
		}, 'editor model caught up with the file');
		assert.equal(await run('cleaned', { cleanupCode: true }), true);
		assert.equal(await head('imp.fmt'), 'x();\n', 'Cleanup ran the fix-all code action before the commit');
		fixAll.dispose();
		const sortMembers = vscode.CodeActionKind.Source.append('sortMembers');
		const rearrange = vscode.languages.registerCodeActionsProvider(selector, {
			provideCodeActions: (doc) => {
				const action = new vscode.CodeAction('Sort members', sortMembers);
				action.edit = new vscode.WorkspaceEdit();
				action.edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), doc.getText().split('\n').filter(Boolean).reverse().join('\n') + '\n');
				return [action];
			},
		}, { providedCodeActionKinds: [sortMembers] });
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const rAbs = await changeOnly('imp.fmt', 'first\nsecond\n');
		await waitFor(() => {
			const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === vscode.Uri.file(rAbs).fsPath);
			return !open || open.getText() === 'first\nsecond\n';
		}, 'editor model caught up with the file');
		assert.equal(await run('rearranged', { rearrangeCode: true }), true);
		assert.equal(await head('imp.fmt'), 'second\nfirst\n', 'Rearrange code ran the configured code action before the commit');
		rearrange.dispose();
	} finally {
		restore();
		await setting('commit.testTask', undefined, vscode.ConfigurationTarget.Workspace);
		await removeTree(path.join(ws, '.vscode'));
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('detached HEAD and CRLF warnings before commit', async () => {
	const repo = mainRepo();
	const commit = api._test.commit;
	const asked: string[] = [];
	const restore = stubWindow({ warning: (m, items) => (asked.push(m), items.find((i) => i === 'Commit' || i === 'Commit As Is')) });
	try {
		await repo.checkout('HEAD', { detach: true });
		await changeOnly('chk.txt', 'detached\n');
		assert.equal(repo.state.detached, true);
		assert.equal(await commit.commit({ message: 'on detached head', amend: false, push: false, options: commit.options }), true);
		assert.ok(asked.some((m) => /is in detached HEAD state/.test(m)), asked.join(' | '));
		await repo.checkout('main');
		await repo.refresh();
		assert.equal(repo.state.branch, 'main');

		const autocrlf = await repo.getConfig('core.autocrlf');
		if (autocrlf !== 'true' && autocrlf !== 'input') {
			await changeOnly('chk.txt', 'windows\r\nline\r\n');
			asked.length = 0;
			assert.equal(await commit.commit({ message: 'crlf', amend: false, push: false, options: commit.options }), true);
			assert.ok(asked.some((m) => /You are about to commit CRLF line separators/.test(m) && m.includes('chk.txt') && m.includes(process.platform === 'win32' ? 'to true' : 'to input')), asked.join(' | '));
			fs.writeFileSync(path.join(ws, '.gitattributes'), 'chk.txt text eol=crlf\n');
			await changeOnly('chk.txt', 'windows\r\nagain\r\n');
			asked.length = 0;
			assert.equal(await commit.commit({ message: 'crlf with attribute', amend: false, push: false, options: commit.options }), true);
			assert.ok(!asked.some((m) => /CRLF line separators/.test(m)), 'no warning for a file with a text attribute');
			fs.rmSync(path.join(ws, '.gitattributes'));
			await repo.run(['checkout', '--', 'chk.txt']);
			await repo.refresh();
		} else {
			console.log('    (CRLF check skipped: core.autocrlf is configured on this machine)');
		}
	} finally {
		restore();
	}
});

test('log context menus on commits and changed files', async () => {
	const repo = mainRepo();
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	const logId = c.id;
	c.setSelection([]);
	fs.mkdirSync(path.join(ws, 'ctxdir'), { recursive: true });
	await commitFile('ctxdir/inner.txt', 'inner\n', 'ctx folder');
	const h1 = await commitFile('ctx.txt', 'one\n', 'ctx base');
	const h2 = await commitFile('ctx.txt', 'one\ntwo\n', 'ctx change');
	const warnings: string[] = [];
	const restore = stubWindow({
		warning: (m, items) => (warnings.push(m), items[0]),
		info: () => undefined,
		quickPick: (items) => items.find((i: any) => i.id === 'clip') ?? items.find((i: any) => i.file === 'ctx.txt'),
	});
	const onCommit = (command: string, hash: string) => vscode.commands.executeCommand(command, { logId, hash });
	const onFile = async (command: string, hash: string, file = { path: 'ctx.txt', status: 'M' }) => {
		c.setSelection([await repo.getCommit(hash)]);
		await vscode.commands.executeCommand(command, { logId, hash, ...file });
		c.setSelection([]);
	};
	const closeAll = () => vscode.commands.executeCommand('workbench.action.closeAllEditors');
	const activeDoc = () => vscode.window.activeTextEditor?.document;
	try {
		await onCommit('changeline.log.copyRevision', h2);
		assert.equal(await vscode.env.clipboard.readText(), h2);
		api._test.setDialogResponder((spec) => (spec.fields.some((f) => f.id === 'reverse') ? { button: 'ok', values: { target: 'clip', base: repo.root, reverse: false } } : undefined));
		try {
			await onCommit('changeline.log.createPatch', h2);
			assert.match(await vscode.env.clipboard.readText(), /^From [0-9a-f]{40}[\s\S]*diff --git a\/ctx\.txt b\/ctx\.txt/);
			api._test.setDialogResponder((spec) => (spec.fields.some((f) => f.id === 'reverse') ? { button: 'ok', values: { target: 'clip', base: path.dirname(repo.root), reverse: true } } : undefined));
			await onCommit('changeline.log.createPatch', h2);
			const reversed = await vscode.env.clipboard.readText();
			assert.match(reversed, new RegExp(`diff --git a/${path.basename(repo.root)}/ctx\\.txt b/${path.basename(repo.root)}/ctx\\.txt`), 'base path adds the repository folder');
			assert.match(reversed, /^-two$/m, 'reverse patch removes the added line');
		} finally {
			api._test.setDialogResponder(undefined);
		}
		await closeAll();
		await onCommit('changeline.log.showRepositoryAtRevision', h1);
		const tree = api._test.revisionTree;
		assert.equal(tree.revision?.hash, h1, 'the tree shows the revision');
		const fileNode = tree.getChildren().find((n) => n.type === 'file' && n.path === 'ctx.txt')!;
		const dirNode = tree.getChildren().find((n) => n.type === 'dir' && n.path === 'ctxdir')!;
		assert.ok(dirNode, 'folders of the revision as tree nodes');
		assert.deepEqual(tree.getChildren(dirNode).map((n) => n.path), ['ctxdir/inner.txt']);
		const item = tree.getTreeItem(fileNode);
		await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
		await waitFor(() => activeDoc()?.uri.scheme === 'changeline', 'repository file at revision');
		assert.equal(activeDoc()!.getText(), 'one\n');
		await vscode.commands.executeCommand('changeline.revision.close');
		assert.equal(tree.revision, undefined);
		await onCommit('changeline.log.compareWithLocal', h1);
		await waitFor(() => hasTab(/^Compare [0-9a-f]+ with Local$/), 'compare with local');
		await onCommit('changeline.log.showDiff', h2);
		await waitFor(() => hasTab('Diff: ctx.txt'), 'commit diff');
		await closeAll();

		await onCommit('changeline.log.goToParent', h2);
		await waitFor(() => c.selectedCommits.length === 1 && c.selectedCommits[0].hash === h1, 'parent selected in the log');
		await onCommit('changeline.log.goToChild', h1);
		await waitFor(() => c.selectedCommits.length === 1 && c.selectedCommits[0].hash === h2, 'child selected in the log');
		c.setSelection([]);

		await onCommit('changeline.log.fixup', h1);
		assert.equal(api._test.commit.message, 'fixup! ctx base');
		await onCommit('changeline.log.squashInto', h1);
		assert.equal(api._test.commit.message, 'squash! ctx base\n\n');
		api._test.commit.setMessage('');
		await onCommit('changeline.log.checkoutRevision', h1);
		await repo.refresh();
		assert.equal(repo.state.detached, true);
		assert.equal(repo.state.head, h1);
		await repo.checkout('main');
		await repo.refresh();

		const opened: string[] = [];
		const env = vscode.env as any;
		const openExternal = env.openExternal;
		env.openExternal = async (u: vscode.Uri) => (opened.push(u.toString(true)), true);
		await repo.addRemote('origin', 'https://github.com/acme/site.git');
		try {
			await onCommit('changeline.log.openInBrowser', h1);
			await onFile('changeline.logFile.openInBrowser', h2);
		} finally {
			env.openExternal = openExternal;
			await repo.removeRemote('origin');
		}
		assert.deepEqual(opened, [`https://github.com/acme/site/commit/${h1}`, `https://github.com/acme/site/blob/${h2}/ctx.txt`]);

		await onFile('changeline.logFile.showDiff', h2);
		await waitFor(() => hasTab('Diff: ctx.txt'), 'file diff');
		const shown = (await api._test.diffPanel()!.request('ready')) as { commit?: { hash: string; subject: string; author: string } };
		assert.deepEqual([shown.commit?.hash, shown.commit?.subject, shown.commit?.author], [h2, 'ctx change', 'E2E Tester'], 'the diff shows the details of the commit');
		await closeAll();
		await onFile('changeline.logFile.compareWithLocal', h1);
		await waitFor(() => hasTab('Diff: ctx.txt'), 'file compared with local');
		await closeAll();
		await onFile('changeline.logFile.openRepositoryVersion', h1);
		await waitFor(() => activeDoc()?.uri.scheme === 'changeline', 'repository version');
		assert.equal(activeDoc()!.getText(), 'one\n');
		await onFile('changeline.logFile.annotate', h2);
		await waitFor(() => activeDoc()?.uri.scheme === 'changeline' && activeDoc()!.getText() === 'one\ntwo\n', 'revision to annotate');
		assert.equal(api._test.blame.isActive(activeDoc()!.uri), true, 'revision annotated');
		await onFile('changeline.logFile.editSource', h2);
		await waitFor(() => activeDoc()?.uri.scheme === 'file' && activeDoc()!.uri.fsPath.endsWith('ctx.txt'), 'source file');
		await onFile('changeline.logFile.historyUpToHere', h2);
		await waitFor(() => hasTab('History: ctx.txt'), 'history up to here');
		await closeAll();
		await onFile('changeline.logFile.getRevision', h1);
		assert.equal(read('ctx.txt'), 'one\n', 'Get');
		await repo.restore(['ctx.txt']);
		api._test.setDialogResponder(() => undefined);
		await onFile('changeline.logFile.revertSelectedChanges', h2);
		assert.equal(read('ctx.txt'), 'one\n', 'revert selected changes');
		assert.match(api._test.commit.message, /^Revert "ctx change"/, 'a commit of the reverted changes is prepared');
		api._test.commit.setMessage('');
		await repo.restore(['ctx.txt']);

		api._test.setDialogResponder((spec): DialogResult | undefined => {
			if (spec.title.startsWith('Create New Branch')) {
				return { button: 'ok', values: { name: 'from-log', checkout: false, overwrite: false } };
			}
			if (spec.title === 'Create New Tag') {
				return { button: 'ok', values: { name: 'v-log', force: false, message: '' } };
			}
			if (spec.title.startsWith('Edit Commit Message')) {
				return { button: 'ok', values: { message: 'ctx change (reworded)\n' } };
			}
			if (spec.title === 'Squash 2 Commits') {
				return { button: 'ok', values: { message: 'squashed s1 and s2\n' } };
			}
			if (spec.title === 'Git Reset') {
				return { button: 'ok', values: { mode: 'keep' } };
			}
			if (spec.title === 'Select Target Changelist') {
				return { button: 'ok', values: { changelist: 'Undone', active: false } };
			}
			throw new Error(`unexpected dialog ${spec.title}`);
		});
		await onCommit('changeline.log.newBranch', h1);
		assert.equal(await repo.revParse('refs/heads/from-log'), h1);
		assert.equal(repo.state.branch, 'main', 'not checked out');
		await onCommit('changeline.log.newTag', h1);
		assert.equal(await repo.revParse('refs/tags/v-log'), h1);
		await onCommit('changeline.log.editMessage', h2);
		assert.equal((await repo.getCommit('HEAD')).subject, 'ctx change (reworded)');

		await repo.checkout('from-log');
		const side = await commitFile('side.txt', 'side\n', 'side commit');
		await repo.checkout('main');
		await repo.refresh();
		await onFile('changeline.logFile.cherryPickSelectedChanges', side, { path: 'side.txt', status: 'A' });
		assert.equal(read('side.txt'), 'side\n', 'cherry-pick selected changes');
		fs.rmSync(path.join(ws, 'side.txt'));
		await repo.refresh();
		await onCommit('changeline.log.cherryPick', side);
		assert.equal((await repo.getCommit('HEAD')).subject, 'side commit');
		await repo.refresh();
		await onCommit('changeline.log.revertCommit', repo.state.head!);
		assert.equal((await repo.getCommit('HEAD')).subject, 'side commit', 'revert waits for the commit like the Commit Changes dialog');
		assert.match(api._test.commit.message, /^Revert "side commit"\n\nThis reverts commit [0-9a-f]{40}\.$/);
		assert.equal(repo.state.operation, 'none');
		await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'side.txt'), 'reverted file listed');
		assert.equal(await api._test.commit.commit({ message: api._test.commit.message, amend: false, push: false, options: api._test.commit.options }), true);
		assert.equal((await repo.getCommit('HEAD')).subject, 'Revert "side commit"');
		assert.ok(!fs.existsSync(path.join(ws, 'side.txt')));
		await repo.refresh();
		const picked = (await repo.revParse('HEAD~1'))!;
		await onCommit('changeline.log.undoCommit', repo.state.head!);
		assert.equal(await repo.revParse('HEAD'), picked);
		assert.match(api._test.commit.message, /^Revert "side commit"/);
		const undone = api._test.services().changelists.findByName('Undone');
		assert.ok(undone, 'Select Target Changelist created the changelist');
		assert.equal(api._test.services().changelists.listOf(repo.absolutePath('side.txt')).id, undone!.id, 'the undone changes are in it');
		api._test.services().changelists.remove(undone!.id);
		api._test.commit.setMessage('');
		await repo.restore(['side.txt']);
		assert.equal(read('side.txt'), 'side\n');

		const d1 = await commitFile('drop1.txt', 'd1\n', 'to be dropped');
		await commitFile('keep.txt', 'k\n', 'to be kept');
		await onCommit('changeline.log.dropCommits', d1);
		assert.equal((await repo.getCommit('HEAD')).subject, 'to be kept');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'side commit');
		assert.ok(!fs.existsSync(path.join(ws, 'drop1.txt')));
		await repo.refresh();
		const s1 = await commitFile('s.txt', 's1\n', 's1');
		const s2 = await commitFile('s.txt', 's1\ns2\n', 's2');
		c.setSelection([await repo.getCommit(s2), await repo.getCommit(s1)]);
		await onCommit('changeline.log.squashCommits', s2);
		c.setSelection([]);
		assert.equal((await repo.getCommit('HEAD')).subject, 'squashed s1 and s2');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'to be kept');
		assert.equal(read('s.txt'), 's1\ns2\n');
		await repo.refresh();
		const kept = (await repo.revParse('HEAD~1'))!;
		await onCommit('changeline.log.resetToHere', kept);
		assert.equal(await repo.revParse('HEAD'), kept);
		assert.ok(!fs.existsSync(path.join(ws, 's.txt')), 'reset --keep updated the working tree');

		await repo.refresh();
		await onCommit('changeline.log.interactiveRebase', kept);
		await waitFor(() => hasTab('Rebasing main'), 'rebase dialog');
		await closeAll();
		await onCommit('changeline.log.pushUpToHere', kept);
		await waitFor(() => hasTab(/^Push Commits/), 'push dialog');
		await closeAll();
		assert.deepEqual(warnings.filter((w) => !/^(Replace the local|Revert the changes|Drop commit|Hard reset)/.test(w)), []);
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
	}
});

test('shelve silently, staging area mode, line status markers, console', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const view = api._test.changesView;
	const abs = repo.absolutePath('b.txt');
	const original = read('b.txt');

	fs.writeFileSync(abs, original + 'shelved line\n');
	await repo.refresh();
	const node = await waitFor(() => view.allFiles().find((f) => f.abs === abs), 'b.txt changed');
	const before = (await s.shelf.list()).length;
	await vscode.commands.executeCommand('changeline.changes.shelveSilently', node);
	assert.equal((await s.shelf.list()).length, before + 1);
	assert.equal(read('b.txt'), original);

	await setting('commit.useStagingArea', true);
	try {
		await waitFor(() => view.stagingMode, 'staging mode');
		fs.writeFileSync(abs, original + 'staged line\n');
		await repo.refresh();
		const unstaged = await waitFor(() => view.allFiles().find((f) => f.abs === abs && f.group === 'unstaged'), 'b.txt unstaged');
		await vscode.commands.executeCommand('changeline.changes.stage', unstaged);
		await waitFor(() => view.allFiles().some((f) => f.abs === abs && f.group === 'staged'), 'b.txt staged');
		const commit = api._test.commit;
		assert.equal(await commit.commit({ message: 'staged commit', amend: false, push: false, options: commit.options }), true);
		assert.equal((await repo.getContent('HEAD', 'b.txt')).toString(), original + 'staged line\n');
	} finally {
		await setting('commit.useStagingArea', undefined);
	}

	await setting('lineStatus.enabled', 'on');
	await waitFor(() => api._test.scm.count === s.repos.repositories.length, 'source controls');
	fs.writeFileSync(abs, 'changed for markers\n');
	await repo.refresh();
	const originalUri = await api._test.scm.originalResource(repo, vscode.Uri.file(abs));
	assert.equal(originalUri?.scheme, 'changeline');
	assert.equal(JSON.parse(originalUri!.query).ref, 'HEAD');
	assert.equal((await vscode.workspace.openTextDocument(originalUri!)).getText(), original + 'staged line\n');
	const exclude = path.join(repo.root, '.git', 'info', 'exclude');
	const excluded = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : undefined;
	fs.mkdirSync(path.dirname(exclude), { recursive: true });
	fs.appendFileSync(exclude, '\n.env.local\n');
	fs.writeFileSync(path.join(ws, '.env.local'), 'SECRET=1\n');
	try {
		await repo.refresh();
		assert.equal(await api._test.scm.originalResource(repo, vscode.Uri.file(path.join(ws, '.env.local'))), undefined, 'no line markers for an ignored file');
	} finally {
		fs.rmSync(path.join(ws, '.env.local'));
		if (excluded === undefined) {
			fs.rmSync(exclude);
		} else {
			fs.writeFileSync(exclude, excluded);
		}
	}
	await setting('lineStatus.enabled', undefined);
	await waitFor(() => api._test.scm.count === 0, 'off next to the built-in Git support');
	await repo.restore(['b.txt']);

	const logged: string[] = [];
	const info = s.console.info;
	s.console.info = (line: string, ...rest: unknown[]) => (logged.push(line), info.call(s.console, line, ...rest));
	try {
		await vscode.commands.executeCommand('changeline.showConsole');
		await repo.runOp(['tag', 'console-check']);
		assert.ok(logged.some((l) => /git tag console-check/.test(l)), logged.join(' | '));
	} finally {
		s.console.info = info;
	}
});

test('change popup in the editor gutter: copy, move to another changelist, rollback lines', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	await setting('lineStatus.enabled', 'on');
	try {
		await waitFor(() => api._test.scm.count === api._test.services().repos.repositories.length, 'source controls');
		await commitFile('gutter.txt', '1\n2\n3\n4\n5\n6\n7\n', 'add gutter');
		const abs = repo.absolutePath('gutter.txt');
		fs.writeFileSync(abs, '1\nX\n3\n4\n5\n6\n7\nY\n');
		await repo.refresh();
		const uri = vscode.Uri.file(abs);
		const doc = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(doc);
		const changes = [
			{ originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 2, modifiedEndLineNumber: 2 },
			{ originalStartLineNumber: 7, originalEndLineNumber: 0, modifiedStartLineNumber: 8, modifiedEndLineNumber: 8 },
		];

		await vscode.env.clipboard.writeText('');
		await vscode.commands.executeCommand('changeline.lineStatus.copy', uri, changes, 0);
		assert.equal(await vscode.env.clipboard.readText(), '2\n');

		const restoreBox = stubInputBox((box) => box.hide());
		try {
			await vscode.commands.executeCommand('changeline.lineStatus.commit', uri, changes, 1);
		} finally {
			restoreBox();
		}
		{
			const { chunkKey, diffLines, splitLines } = await import('../../shared/diff');
			const ol = splitLines('1\n2\n3\n4\n5\n6\n7\n');
			const nl = splitLines(doc.getText());
			const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
			assert.equal(cl.getExcludedChunks(abs).has(keys[0]), true, 'Commit this Change leaves the other change out');
			assert.equal(cl.getExcludedChunks(abs).has(keys[1]), false, 'the change of the popup is included');
			cl.setChunkInclusion(abs, keys[0], true, keys);
		}

		const list = cl.create('Gutter list');
		const { chunkKey, diffLines, splitLines } = await import('../../shared/diff');
		const oldLines = splitLines('1\n2\n3\n4\n5\n6\n7\n');
		const newLines = splitLines(doc.getText());
		const keys = diffLines(oldLines, newLines).map((c) => chunkKey(c, oldLines, newLines));
		api._test.setDialogResponder((spec) => (spec.fields.some((f) => f.id === 'changelist') ? { button: 'ok', values: { changelist: 'Gutter list', comment: '', active: false } } : undefined));
		try {
			await vscode.commands.executeCommand('changeline.lineStatus.moveToChangelist', uri, changes, 1);
		} finally {
			api._test.setDialogResponder(undefined);
		}
		assert.equal(cl.chunkListOf(abs, keys[1]), list.id, 'the added line went to the other changelist');
		assert.notEqual(cl.chunkListOf(abs, keys[0]), list.id, 'the first change stayed');

		await vscode.commands.executeCommand('changeline.lineStatus.rollback', uri, changes, 0);
		assert.equal(doc.getText(), '1\n2\n3\n4\n5\n6\n7\nY\n', 'only the first change rolled back');
		assert.ok(doc.isDirty, 'rollback edits the document like JetBrains, without saving');
		await doc.save();
		await repo.restore(['gutter.txt']);
		cl.remove(list.id);
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await setting('lineStatus.enabled', undefined);
	}
});

test('diff viewer: jump to source (F4) and open in the VS Code diff editor', async () => {
	const repo = mainRepo();
	const abs = await changeOnly('b.txt', read('b.txt') + 'jump here\n');
	const node = api._test.changesView.allFiles().find((f) => f.abs === abs)!;
	const lines = read('b.txt').split('\n').length - 1;
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await vscode.commands.executeCommand('changeline.changes.openFile', node);
	await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === vscode.Uri.file(abs).fsPath, 'F4 opens the file');
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');

	await vscode.commands.executeCommand('changeline.changes.open', node);
	const panel = await waitFor(() => api._test.diffPanel(), 'diff window');
	await panel.request('openSource', { line: lines, side: 'right' });
	const editor = await waitFor(() => vscode.window.activeTextEditor?.document.uri.scheme === 'file' && vscode.window.activeTextEditor, 'source at the line');
	assert.equal(editor.document.uri.fsPath, vscode.Uri.file(abs).fsPath);
	assert.equal(editor.selection.active.line, lines - 1);
	assert.equal(editor.document.lineAt(lines - 1).text, 'jump here');
	await panel.request('openSource', { line: 1, side: 'left' });
	await waitFor(() => vscode.window.activeTextEditor?.document.uri.scheme === 'changeline', 'left side (HEAD) as a read-only revision');

	await panel.request('openNative');
	await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, 'VS Code diff editor');
	const input = vscode.window.tabGroups.activeTabGroup.activeTab!.input as vscode.TabInputTextDiff;
	assert.equal(input.original.scheme, 'changeline');
	assert.equal(input.modified.fsPath, vscode.Uri.file(abs).fsPath);
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await repo.restore(['b.txt']);
});

test('explorer: Commit File and Rollback on a folder find the changed files inside it', async () => {
	const repo = mainRepo();
	fs.mkdirSync(path.join(ws, 'dir', 'sub'), { recursive: true });
	await commitFile('dir/sub/x.txt', 'x\n', 'add dir');
	await commitFile('dir2.txt', 'y\n', 'add dir2');
	fs.writeFileSync(path.join(ws, 'dir', 'sub', 'x.txt'), 'x changed\n');
	fs.writeFileSync(path.join(ws, 'dir2.txt'), 'y changed\n');
	await repo.refresh();
	const inside = repo.absolutePath('dir/sub/x.txt');
	const outside = repo.absolutePath('dir2.txt');
	await waitFor(() => [inside, outside].every((p) => api._test.changesView.allFiles().some((f) => f.abs === p) && api._test.services().changelists.isIncluded(p)), 'both files changed');
	const folder = vscode.Uri.file(path.join(ws, 'dir'));
	await vscode.commands.executeCommand('changeline.commitFile', folder);
	assert.deepEqual(api._test.changesView.includedFiles().map((f) => f.change.path), ['dir/sub/x.txt']);
	let offered: string[] = [];
	api._test.setDialogResponder((spec): DialogResult | undefined => {
		const list = spec.fields.find((f) => f.id === 'files') as { options: { value: string; label: string }[] };
		offered = list.options.map((o) => o.label);
		return { button: 'ok', values: { files: list.options.map((o) => o.value) } };
	});
	try {
		await vscode.commands.executeCommand('changeline.rollbackFile', folder);
	} finally {
		api._test.setDialogResponder(undefined);
	}
	assert.deepEqual(offered, ['x.txt']);
	assert.equal(read('dir/sub/x.txt'), 'x\n');
	assert.equal(read('dir2.txt'), 'y changed\n');
	await repo.restore(['dir2.txt']);
});

test('changelist conflicts without partial changelists: highlight, notification, Ignore remembered, Move Changes; dialog with Shelve', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const cl = s.changelists;
	const conflicts = api._test.conflicts;
	await commitFile('conf-a.txt', 'a\n', 'conf a');
	await commitFile('conf-b.txt', 'b\n', 'conf b');
	const a = repo.absolutePath('conf-a.txt');
	const b = repo.absolutePath('conf-b.txt');
	fs.writeFileSync(a, 'a changed\n');
	fs.writeFileSync(b, 'b changed\n');
	await repo.refresh();
	await waitFor(() => [a, b].every((p) => api._test.changesView.allFiles().some((f) => f.abs === p)), 'both files changed');
	const other = cl.create('Conflict Other');
	cl.move([a, b], other.id);
	const asked: { message: string; items: string[] }[] = [];
	let answer: string | undefined;
	const restore = stubWindow({ warning: (m, items) => (asked.push({ message: m, items }), items.find((i) => i === answer)) });
	const edit = async (abs: string) => {
		const doc = await vscode.workspace.openTextDocument(abs);
		const we = new vscode.WorkspaceEdit();
		we.insert(doc.uri, new vscode.Position(0, 0), 'x');
		await vscode.workspace.applyEdit(we);
	};
	try {
		await edit(a);
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(asked.length, 0, 'no conflicts while partial changelists are on (the JetBrains default)');
		assert.equal(conflicts.isConflict(a), false);

		await setting('changelists.allowPartial', false);
		answer = undefined;
		await edit(a);
		await waitFor(() => conflicts.isConflict(a), 'unresolved conflict highlighted');
		assert.equal(((api._test.decorations.provideFileDecoration(vscode.Uri.file(a)) as vscode.FileDecoration | undefined)?.color as { id?: string } | undefined)?.id, 'changeline.changelistConflictForeground', 'the color of its own for changelist conflicts');
		assert.match(asked[0].message, /^File from non-active changelist is modified: conf-a\.txt \('Conflict Other'\)$/);
		assert.deepEqual(asked[0].items, ['Move Changes', 'Switch Changelist', 'Ignore']);
		await setting('changelists.highlightConflicts', false);
		assert.equal(conflicts.isConflict(a), false, 'highlighting can be turned off');
		await setting('changelists.highlightConflicts', undefined);

		answer = 'Ignore';
		await edit(b);
		await waitFor(() => conflicts.ignoredFiles().length === 1, 'ignored file remembered');
		assert.equal(conflicts.isConflict(b), false, 'an ignored conflict is not highlighted');
		const count = asked.length;
		await edit(b);
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(asked.length, count, 'an ignored file is not reported again');
		await vscode.commands.executeCommand('changeline.changelists.clearIgnoredConflicts');
		assert.equal(conflicts.ignoredFiles().length, 0);

		answer = 'Move Changes';
		await setting('changelists.conflictTracking', true);
		cl.move([a], cl.active.id);
		await waitFor(() => !conflicts.isConflict(a), 'conflict gone while the file is in the active changelist');
		cl.move([a], other.id);
		await edit(a);
		await waitFor(() => cl.listOf(a).id === cl.active.id, 'Move Changes from the dialog');
		const dialog = asked[asked.length - 1];
		assert.match(dialog.message, /conf-a\.txt belongs to the changelist 'Conflict Other', which is not active/);
		assert.deepEqual(dialog.items, ['Shelve Changes', 'Move Changes', 'Switch Changelist', 'Ignore']);
		await waitFor(() => !conflicts.isConflict(a), 'resolved by moving');
	} finally {
		restore();
		await setting('changelists.allowPartial', undefined);
		await setting('changelists.conflictTracking', undefined);
		await setting('changelists.highlightConflicts', undefined);
		await conflicts.clearIgnored();
		for (const abs of [a, b]) {
			await vscode.window.showTextDocument(vscode.Uri.file(abs));
			await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		}
		await repo.restore(['conf-a.txt', 'conf-b.txt']);
		await repo.refresh();
		const list = cl.findByName('Conflict Other');
		if (list) {
			cl.remove(list.id);
		}
	}
});

test('shelf: stashes combined with the shelf as a node', async () => {
	const repo = mainRepo();
	const view = api._test.shelfView;
	await commitFile('combined.txt', 'base\n', 'combined base');
	fs.writeFileSync(repo.absolutePath('combined.txt'), 'stashed\n');
	await repo.stash({ message: 'combined stash', paths: ['combined.txt'] });
	await repo.refresh();
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		assert.ok(!(await view.getChildren()).some((n) => n.type === 'stashes'), 'no stash node by default');
		await setting('shelf.combineWithStashes', true);
		const node = await waitFor(async () => (await view.getChildren()).find((n) => n.type === 'stashes'), 'Stashes node in the shelf');
		let level = await view.getChildren(node);
		if (level.some((n) => n.type === 'stashItem' && n.node.type === 'repo')) {
			level = await view.getChildren(level.find((n) => n.type === 'stashItem' && n.node.type === 'repo' && n.node.repo === repo));
		}
		const item = level.find((n) => String(view.getTreeItem(n).label).includes('combined stash'));
		assert.ok(item, 'the stash is listed under the node');
		await vscode.commands.executeCommand('changeline.stash.pop', item);
		await waitFor(() => read('combined.txt') === 'stashed\n', 'stash popped from the shelf');
	} finally {
		restore();
		await setting('shelf.combineWithStashes', undefined);
		await repo.restore(['combined.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('apply patch: strip leading directories, base directory, Show Diff preview and Import to Shelf', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const patch = 'diff --git a/x/y/pp.txt b/x/y/pp.txt\nnew file mode 100644\n--- /dev/null\n+++ b/x/y/pp.txt\n@@ -0,0 +1 @@\n+patched line\n';
	const values = { files: ['x/y/pp.txt'], changelist: s.changelists.active.name, strip: '2', directory: 'sub', threeWay: false, index: false };
	const buttons = ['preview', 'ok'];
	api._test.setDialogResponder((spec) => (spec.fields.some((f) => f.id === 'strip') ? { button: buttons.shift() ?? 'cancel', values } : undefined));
	await vscode.env.clipboard.writeText(patch);
	try {
		await vscode.commands.executeCommand('changeline.applyPatchFromClipboard', repo);
		const panel = await waitFor(() => api._test.diffPanel(), 'preview diff');
		const data = (await panel.request('ready')) as { left: string; right: string; rightTitle: string };
		assert.equal(data.right, 'patched line\n', 'the file as it looks after the patch');
		assert.equal(data.rightTitle, 'After the patch');
		assert.equal(read('sub/y/pp.txt'), 'patched line\n', 'applied with -p2 into the base directory');
		assert.ok(!fs.existsSync(path.join(ws, 'x')), 'nothing written at the original path');

		buttons.push('shelf');
		await vscode.commands.executeCommand('changeline.applyPatchFromClipboard', repo);
		const lists = await s.shelf.list();
		const imported = lists.find((l) => l.name === 'Clipboard' && !l.deleted);
		assert.ok(imported, 'patch imported to the shelf');
		await s.shelf.delete(imported);
	} finally {
		api._test.setDialogResponder(undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(path.join(ws, 'sub'));
		await repo.refresh();
	}
});

test('log: branches at a commit and Add Commits to Remote Branch', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-addremote-'));
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('addremote', bare);
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	try {
		const base = (await repo.revParse('HEAD'))!;
		await repo.run(['push', '-q', 'addremote', 'HEAD:refs/heads/target']);
		await repo.run(['fetch', '-q', 'addremote']);
		const picked = await commitFile('addto.txt', 'added\n', 'Added to remote');
		await repo.run(['branch', 'at-commit', picked]);
		await repo.getRefs();
		const titles: string[] = [];
		const w = vscode.window as any;
		const orig = w.showQuickPick;
		w.showQuickPick = async (items: any, opts: { title?: string }) => {
			const list = await items;
			titles.push(opts?.title ?? '');
			return list.find((i: any) => i.ref?.shortName === 'at-commit') ?? list.find((i: any) => i.id === 'checkout') ?? list.find((i: any) => i.ref?.shortName === 'addremote/target');
		};
		const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Push') ?? items[0], info: () => undefined });
		try {
			await vscode.commands.executeCommand('changeline.log.branchesAtCommit', { logId: c.id, hash: picked });
			await waitFor(async () => (await repo.refresh(), repo.state.branch === 'at-commit'), 'checked out the branch at the commit');
			assert.match(titles[0], /^Branches and Tags at [0-9a-f]{7}/);
			assert.equal(titles[1], "Branch 'at-commit'", 'the branch actions of the chosen branch');
			await repo.run(['checkout', '-q', original]);
			await repo.refresh();
			await vscode.commands.executeCommand('changeline.log.addToRemoteBranch', { logId: c.id, hash: picked });
		} finally {
			restore();
			w.showQuickPick = orig;
		}
		assert.equal((await repo.run(['log', '-1', '--format=%s', 'addremote/target'])).stdout.trim(), 'Added to remote', 'commit cherry-picked and pushed');
		assert.equal((await repo.run(['rev-parse', 'addremote/target~1'])).stdout.trim(), base);
		assert.ok(!(await repo.run(['worktree', 'list', '--porcelain'])).stdout.includes('changeline-addto-'), 'temporary worktree removed');
	} finally {
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'at-commit']).catch(() => undefined);
		await repo.removeRemote('addremote').catch(() => undefined);
		await repo.refresh();
		await removeTree(bare);
	}
});

test('compare with clipboard outside a repository uses the VS Code diff editor', async () => {
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-clip-'));
	const file = path.join(dir, 'outside.txt');
	fs.writeFileSync(file, 'outside\n');
	try {
		await vscode.env.clipboard.writeText('clipboard\n');
		await vscode.commands.executeCommand('changeline.compareWithClipboard', vscode.Uri.file(file));
		await waitFor(() => hasTab('Clipboard ↔ outside.txt'), 'clipboard diff tab');
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(dir);
	}
});

test('fixup from the log, then Commit and Rebase folds the change into the commit; Edit Commit Message after committing', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const commit = api._test.commit;
	const target = await commitFile('cr-a.txt', 'a\n', 'commit and rebase target');
	await commitFile('cr-b.txt', 'b\n', 'commit and rebase later');
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	fs.writeFileSync(repo.absolutePath('cr-a.txt'), 'a fixed\n');
	await repo.refresh();
	await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'cr-a.txt'), 'change listed');
	s.changelists.includeOnly([repo.absolutePath('cr-a.txt')]);
	let edit = true;
	const restore = stubWindow({ info: (_m, items) => (edit ? items.find((i) => i === 'Edit Commit Message') : undefined), warning: () => undefined });
	api._test.setDialogResponder((spec) => (spec.title.startsWith('Edit Commit Message') ? { button: 'ok', values: { message: 'commit and rebase later, reworded' } } : undefined));
	try {
		edit = false;
		await vscode.commands.executeCommand('changeline.log.fixup', { logId: c.id, hash: target });
		assert.equal(commit.message, 'fixup! commit and rebase target');
		assert.equal(commit.pendingRebase?.hash, target, 'Commit and Rebase offered for the fixup');
		assert.equal(await commit.commit({ message: commit.message, amend: false, push: false, rebase: true, options: commit.options }), true);
		await waitFor(async () => (await repo.getCommit('HEAD')).subject === 'commit and rebase later', 'rebased');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'commit and rebase target', 'no fixup commit left');
		assert.equal((await repo.getContent('HEAD~1', 'cr-a.txt')).toString(), 'a fixed\n', 'the change went into the chosen commit');
		assert.equal(commit.pendingRebase, undefined);

		edit = true;
		fs.writeFileSync(repo.absolutePath('cr-b.txt'), 'b changed\n');
		await repo.refresh();
		await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'cr-b.txt'), 'second change listed');
		s.changelists.includeOnly([repo.absolutePath('cr-b.txt')]);
		assert.equal(await commit.commit({ message: 'commit to reword', amend: false, push: false, options: commit.options }), true);
		await waitFor(async () => (await repo.getCommit('HEAD')).subject === 'commit and rebase later, reworded', 'message edited from the notification');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await repo.refresh();
	}
});

test('log: Compare Versions of two selected commits', async () => {
	const repo = mainRepo();
	const one = await commitFile('cv.txt', 'one\n', 'compare versions one');
	await commitFile('cv-other.txt', 'x\n', 'compare versions between');
	const three = await commitFile('cv.txt', 'three\n', 'compare versions three');
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([await repo.getCommit(three), await repo.getCommit(one)]);
	try {
		await vscode.commands.executeCommand('changeline.log.compareVersions', { logId: c.id, hash: three });
		await waitFor(() => hasTab(`Compare ${one.slice(0, 8)} with ${three.slice(0, 8)}`), 'compare panel from the older to the newer commit');
	} finally {
		c.setSelection([]);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('partial changelists: Create Patch, Shelve, Move and Rollback act on the chunks of the chosen changelist only', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const cl = s.changelists;
	const view = api._test.changesView;
	const base = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n';
	await commitFile('parts.txt', base, 'parts base');
	const lines = base.split('\n');
	const edited = ['TOP', ...lines.slice(1, -2), 'BOTTOM', ''].join('\n');
	const abs = repo.absolutePath('parts.txt');
	fs.writeFileSync(abs, edited);
	await repo.refresh();
	await waitFor(() => view.allFiles().some((f) => f.abs === abs), 'parts.txt changed');
	const { diffLines, splitLines, chunkKey } = await import('../../shared/diff');
	const other = cl.create('Parts Other');
	const nodeIn = (listId: string) => view.groups.find((g) => g.list?.id === listId)?.files.find((f) => f.abs === abs);
	const split = async () => {
		await repo.refresh();
		const ol = splitLines(base);
		const nl = splitLines(read('parts.txt'));
		const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
		assert.equal(keys.length, 2);
		cl.moveChunk(abs, keys[1], other.id);
		return waitFor(() => nodeIn(other.id) && nodeIn(cl.active.id) && nodeIn(other.id), 'the file in both changelists');
	};
	api._test.setDialogResponder((spec): DialogResult | undefined =>
		localPatchAnswer(spec) ??
		(spec.fields.some((f) => f.id === 'reverse')
			? { button: 'ok', values: { target: 'clip', base: repo.root, reverse: false } }
			: spec.title.startsWith('Move')
				? { button: 'ok', values: { changelist: cl.active.name, comment: '', active: false } }
				: spec.title === 'Rollback Changes'
					? { button: 'ok', values: { files: (spec.fields.find((f) => f.id === 'files') as { options: { value: string }[] }).options.map((o) => o.value) } }
					: undefined),
	);
	try {
		let node = await split();
		await vscode.commands.executeCommand('changeline.changes.createPatch', node, [node]);
		const patch = await vscode.env.clipboard.readText();
		assert.match(patch, /^\+BOTTOM$/m, 'the chunk of the changelist is in the patch');
		assert.doesNotMatch(patch, /TOP/, 'the chunk of the other changelist is not');

		const before = new Set((await s.shelf.list()).map((l) => l.id));
		await vscode.commands.executeCommand('changeline.changes.shelveSilently', node, [node]);
		assert.equal(read('parts.txt'), ['TOP', ...lines.slice(1, -2), lines[lines.length - 2], ''].join('\n'), 'only the chunk of the changelist left the working file');
		const shelved = (await s.shelf.list()).find((l) => !before.has(l.id) && !l.deleted)!;
		assert.ok(shelved, 'shelved list created');
		await s.shelf.unshelve(shelved, (root) => s.repos.getByRoot(root));
		assert.equal(read('parts.txt'), edited, 'unshelved next to the remaining chunk');

		node = await split();
		await vscode.commands.executeCommand('changeline.changes.moveToChangelist', node, [node]);
		await waitFor(() => !cl.hasPartialLists(abs) && cl.listOf(abs).id === cl.active.id, 'the chunk moved back, the file is whole again');
		assert.equal(read('parts.txt'), edited, 'moving does not touch the file');

		node = await split();
		await vscode.commands.executeCommand('changeline.changes.rollback', node, [node]);
		assert.equal(read('parts.txt'), ['TOP', ...lines.slice(1, -2), lines[lines.length - 2], ''].join('\n'), 'rollback reverted only the chunk of the changelist');
	} finally {
		api._test.setDialogResponder(undefined);
		await repo.restore(['parts.txt']);
		await repo.refresh();
		const list = cl.findByName('Parts Other');
		if (list) {
			cl.remove(list.id);
		}
	}
});

test('commit: message stays as changelist comment, Clear initial commit message, large file and file name warnings', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const commit = api._test.commit;
	const cl = s.changelists;
	const asked: string[] = [];
	let anyway = true;
	const restore = stubWindow({ warning: (m, items) => (asked.push(m), anyway ? items.find((i) => i === 'Commit Anyway') : undefined), info: () => undefined });
	const active = cl.active;
	try {
		await commitFile('policy.txt', 'p\n', 'policy base');
		await changeOnly('policy.txt', 'p1\n');
		assert.equal(await commit.commit({ message: 'Policy one', amend: false, push: false, options: commit.options }), true);
		assert.equal(commit.message, 'Policy one', 'the message stays after the commit');
		assert.equal(cl.active.comment, 'Policy one', 'as the comment of the changelist');

		await setting('commit.clearInitialMessage', true);
		await changeOnly('policy.txt', 'p2\n');
		assert.equal(await commit.commit({ message: 'Policy two', amend: false, push: false, options: commit.options }), true);
		assert.equal(commit.message, '', 'Clear initial commit message empties the field');
		assert.equal(cl.active.comment, undefined, 'and the comment of the changelist');
		await setting('commit.clearInitialMessage', undefined);

		await setting('commit.largeFileLimit', 0.000001);
		await changeOnly('policy.txt', 'p3 with more content\n');
		anyway = false;
		assert.equal(await commit.commit({ message: 'Policy large', amend: false, push: false, options: commit.options }), false, 'cancelled at the large file warning');
		assert.match(asked.pop()!, /These files are larger than 0\.000001 MB:\npolicy\.txt/);
		anyway = true;
		assert.equal(await commit.commit({ message: 'Policy large', amend: false, push: false, options: commit.options }), true, 'Commit Anyway');
		await setting('commit.largeFileLimit', undefined);

		if (process.platform !== 'win32') {
			fs.writeFileSync(repo.absolutePath('aux.txt'), 'reserved on Windows\n');
			await repo.add(['aux.txt']);
			await repo.refresh();
			await waitFor(() => api._test.changesView.allFiles().some((f) => f.change.path === 'aux.txt' && f.group === 'changelist'), 'aux.txt added');
			cl.includeOnly([repo.absolutePath('aux.txt')]);
			anyway = false;
			asked.length = 0;
			assert.equal(await commit.commit({ message: 'Policy bad name', amend: false, push: false, options: commit.options }), false);
			assert.match(asked[0] ?? '', /might cause issues on other systems \(Windows\):\naux\.txt/);
		}
	} finally {
		restore();
		await setting('commit.clearInitialMessage', undefined);
		await setting('commit.largeFileLimit', undefined);
		await repo.run(['rm', '--cached', '-q', '--ignore-unmatch', 'aux.txt']).catch(() => undefined);
		fs.rmSync(repo.absolutePath('aux.txt'), { force: true });
		cl.edit(active.id, active.name, undefined);
		commit.setMessage('');
		await repo.refresh();
	}
});

test('cherry-pick adds the source reference only for commits on protected branches', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-pick-'));
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('pickremote', bare);
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		await repo.run(['checkout', '-q', '-b', 'pick-src']);
		const pushed = await commitFile('pick-a.txt', 'a\n', 'pick pushed to main');
		await repo.run(['push', '-q', 'pickremote', 'HEAD:refs/heads/main']);
		const local = await commitFile('pick-b.txt', 'b\n', 'pick not pushed');
		await repo.run(['fetch', '-q', 'pickremote']);
		await repo.run(['checkout', '-q', original]);
		await repo.refresh();
		await vscode.commands.executeCommand('changeline.log.cherryPick', { logId: c.id, hash: pushed });
		await waitFor(async () => (await repo.getCommit('HEAD')).subject === 'pick pushed to main', 'picked the pushed commit');
		assert.match((await repo.getCommit('HEAD')).body, new RegExp(`cherry picked from commit ${pushed}`), 'suffix for a commit on a protected branch');
		await vscode.commands.executeCommand('changeline.log.cherryPick', { logId: c.id, hash: local });
		await waitFor(async () => (await repo.getCommit('HEAD')).subject === 'pick not pushed', 'picked the local commit');
		assert.doesNotMatch((await repo.getCommit('HEAD')).body, /cherry picked from/, 'no suffix for a commit that is not on a protected branch');
	} finally {
		restore();
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'pick-src']).catch(() => undefined);
		await repo.removeRemote('pickremote').catch(() => undefined);
		await repo.refresh();
		await removeTree(bare);
	}
});

test('stash: Stash Silently, Show Diff with Local, Open Repository Version and Apply Selected Changes of a stashed file', async () => {
	const repo = mainRepo();
	await commitFile('st-a.txt', 'a\n', 'stash files a');
	await commitFile('st-b.txt', 'b\n', 'stash files b');
	fs.writeFileSync(repo.absolutePath('st-a.txt'), 'a stashed\n');
	fs.writeFileSync(repo.absolutePath('st-b.txt'), 'b stashed\n');
	await repo.refresh();
	const before = (await repo.getStashes()).length;
	try {
		await vscode.commands.executeCommand('changeline.stashSilently', repo);
		const stashes = await waitFor(async () => ((await repo.getStashes()).length === before + 1 ? repo.getStashes() : undefined), 'stashed silently');
		assert.equal(read('st-a.txt'), 'a\n', 'local changes stashed');
		const stash = stashes[0];
		const files = await repo.getStashFiles(stash);
		const node = (p: string) => ({ type: 'file' as const, repo, stash, file: files.find((f) => f.path === p)! });
		await vscode.commands.executeCommand('changeline.stash.showDiffWithLocal', node('st-a.txt'));
		const panel = await waitFor(() => api._test.diffPanel(), 'diff with local');
		const data = (await panel.request('ready')) as { left: string; right: string };
		assert.equal(data.left, 'a stashed\n');
		assert.equal(data.right, 'a\n');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.commands.executeCommand('changeline.stash.openRepositoryVersion', node('st-b.txt'));
		await waitFor(() => vscode.window.activeTextEditor?.document.getText() === 'b stashed\n', 'stashed version opened');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.commands.executeCommand('changeline.stash.applySelectedChanges', node('st-b.txt'));
		await waitFor(() => read('st-b.txt') === 'b stashed\n', 'one file applied from the stash');
		assert.equal(read('st-a.txt'), 'a\n', 'the other file stays stashed');
	} finally {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		if ((await repo.getStashes()).length > before) {
			await repo.stashDrop('stash@{0}');
		}
		await repo.run(['checkout', '--', 'st-a.txt', 'st-b.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('shelf and patches: Copy as Patch to Clipboard, already unshelved files restorable, Group by Directory, Show Recently Deleted', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const view = api._test.shelfView;
	fs.mkdirSync(repo.absolutePath('shd'), { recursive: true });
	await commitFile('shd/one.txt', '1\n', 'shelf dir one');
	await commitFile('two.txt', '2\n', 'shelf dir two');
	fs.writeFileSync(repo.absolutePath('shd/one.txt'), '1 changed\n');
	fs.writeFileSync(repo.absolutePath('two.txt'), '2 changed\n');
	await repo.refresh();
	const nodes = await waitFor(() => {
		const files = api._test.changesView.allFiles().filter((f) => f.change.path === 'shd/one.txt' || f.change.path === 'two.txt');
		return files.length === 2 ? files : undefined;
	}, 'both files changed');
	let list: Awaited<ReturnType<typeof s.shelf.shelve>> | undefined;
	try {
		await vscode.commands.executeCommand('changeline.changes.copyPatch', nodes[0], nodes);
		assert.deepEqual((await import('../../shared/patch')).patchFiles(await vscode.env.clipboard.readText()).sort(), ['shd/one.txt', 'two.txt']);
		list = await s.shelf.shelve('copy and restore', nodes.map((f) => ({ repo: f.repo, change: f.change })));
		await view.refresh();
		const children = await view.getChildren({ type: 'list', list });
		const two = children.find((n) => n.type === 'file' && n.file.path === 'two.txt')!;
		await vscode.commands.executeCommand('changeline.shelf.copyPatch', two, [two]);
		assert.deepEqual((await import('../../shared/patch')).patchFiles(await vscode.env.clipboard.readText()), ['two.txt'], 'only the selected shelved file');

		await setting('shelf.groupByDirectory', true);
		const grouped = await view.getChildren({ type: 'list', list });
		assert.deepEqual(grouped.map((n) => (n.type === 'dir' ? `dir:${n.dir}` : n.type === 'file' ? n.file.path : n.type)), ['two.txt', 'dir:shd'], 'files of a folder grouped');
		await setting('shelf.groupByDirectory', undefined);

		await setting('shelf.removeAfterUnshelve', true);
		await vscode.commands.executeCommand('changeline.shelf.unshelveSilently', two, [two]);
		await waitFor(() => read('two.txt') === '2 changed\n', 'one file unshelved');
		const lists = await s.shelf.list();
		const kept = lists.find((l) => l.id === list!.id)!;
		assert.deepEqual(kept.repos[0].files.map((f) => f.path), ['shd/one.txt'], 'the unshelved file left the list');
		const recycled = lists.find((l) => l.deleted && l.name === 'copy and restore')!;
		assert.ok(recycled, 'the unshelved file is kept under Recently Deleted');
		assert.deepEqual(recycled.repos[0].files.map((f) => f.path), ['two.txt']);
		await view.refresh();
		assert.ok((await view.getChildren()).some((n) => n.type === 'deleted'), 'Recently Deleted shown');
		await setting('shelf.showRecentlyDeleted', false);
		assert.ok(!(await view.getChildren()).some((n) => n.type === 'deleted'), 'Recently Deleted hidden');
		await setting('shelf.showRecentlyDeleted', undefined);
		await s.shelf.restore(recycled);
		await s.shelf.delete(recycled);
		await s.shelf.delete(recycled);
	} finally {
		await setting('shelf.groupByDirectory', undefined);
		await setting('shelf.removeAfterUnshelve', undefined);
		await setting('shelf.showRecentlyDeleted', undefined);
		if (list) {
			await s.shelf.delete(list);
		}
		await repo.run(['checkout', '--', 'shd/one.txt', 'two.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('Merge Conflicts node: Accept Theirs; files created outside VS Code added silently; Run tool after commit', async () => {
	const repo = mainRepo();
	const original = repo.state.branch!;
	await commitFile('mc.txt', 'base\n', 'mc base');
	await repo.run(['checkout', '-q', '-b', 'mc-theirs']);
	await commitFile('mc.txt', 'theirs\n', 'mc theirs');
	await repo.run(['checkout', '-q', original]);
	await commitFile('mc.txt', 'ours\n', 'mc ours');
	await repo.merge('mc-theirs');
	await repo.refresh();
	const marker = path.join(ws, '.vscode', 'after-commit.marker');
	try {
		const node = await waitFor(() => api._test.changesView.allFiles().find((f) => f.group === 'conflicts' && f.change.path === 'mc.txt'), 'conflict listed');
		await vscode.commands.executeCommand('changeline.changes.acceptTheirs', node, [node]);
		await waitFor(async () => (await repo.refresh(), repo.state.conflicts.length === 0), 'conflict resolved');
		assert.equal(read('mc.txt'), 'theirs\n');
		await repo.commit({ message: 'mc merged' });
		await repo.refresh();

		await setting('addNewFiles', 'silently');
		await setting('addNewFilesFromOutside', true);
		fs.writeFileSync(path.join(ws, 'outside-created.txt'), 'made by a tool\n');
		await waitFor(async () => (await repo.refresh(), repo.state.changes.some((c) => c.path === 'outside-created.txt' && c.status === 'A')), 'file created outside VS Code added to Git', 15000);

		fs.mkdirSync(path.join(ws, '.vscode'), { recursive: true });
		const tasksFile = path.join(ws, '.vscode', 'tasks.json');
		const previous = fs.existsSync(tasksFile) ? fs.readFileSync(tasksFile, 'utf8') : undefined;
		fs.writeFileSync(tasksFile, JSON.stringify({ version: '2.0.0', tasks: [{ label: 'jg-after', type: 'shell', command: `echo done > "${marker}"`, presentation: { reveal: 'never' }, problemMatcher: [] }] }));
		await tasksPickedUp('jg-after');
		await setting('commit.afterCommitTask', 'jg-after', vscode.ConfigurationTarget.Workspace);
		const commit = api._test.commit;
		api._test.services().changelists.includeOnly([repo.absolutePath('outside-created.txt')]);
		assert.equal(await commit.commit({ message: 'with tool after commit', amend: false, push: false, options: { ...commit.options, checkTodo: false } }), true);
		assert.equal(await commit.afterCommitTool, 0);
		assert.ok(fs.existsSync(marker), 'the tool ran after the commit');
		if (previous !== undefined) {
			fs.writeFileSync(tasksFile, previous);
		}
	} finally {
		await repo.abortOperation().catch(() => undefined);
		await setting('addNewFiles', undefined);
		await setting('addNewFilesFromOutside', undefined);
		await setting('commit.afterCommitTask', undefined, vscode.ConfigurationTarget.Workspace);
		await repo.run(['branch', '-D', 'mc-theirs']).catch(() => undefined);
		fs.rmSync(marker, { force: true });
		api._test.commit.setMessage('');
		await repo.refresh();
	}
});

test('staging area: When files are deleted stages the deletion of a file deleted in VS Code', async () => {
	const repo = mainRepo();
	await commitFile('del-me.txt', 'x\n', 'file to delete');
	await setting('commit.useStagingArea', true);
	await setting('removeDeletedFiles', 'silently');
	try {
		const edit = new vscode.WorkspaceEdit();
		edit.deleteFile(vscode.Uri.file(repo.absolutePath('del-me.txt')));
		await vscode.workspace.applyEdit(edit);
		await waitFor(async () => (await repo.refresh(), repo.state.staged.some((c) => c.path === 'del-me.txt' && c.status === 'D')), 'deletion staged');
	} finally {
		await setting('removeDeletedFiles', undefined);
		await setting('commit.useStagingArea', undefined);
		await repo.run(['reset', '-q', 'HEAD', '--', 'del-me.txt']).catch(() => undefined);
		await repo.run(['checkout', '--', 'del-me.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('Worktrees tab: worktrees listed, lock and unlock, delete', async () => {
	const repo = mainRepo();
	const view = api._test.worktreesView;
	const os = await import('os');
	const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-wt-')), 'wt');
	await repo.addWorktree(dir, 'HEAD', 'wt-tab-branch');
	const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Remove') ?? items[0], info: () => undefined });
	try {
		const roots = await view.getChildren();
		const level = roots.some((n) => n.type === 'repo') ? await view.getChildren(roots.find((n) => n.type === 'repo' && n.repo === repo)) : roots;
		const node = level.find((n) => n.type === 'worktree' && n.worktree.branch === 'wt-tab-branch');
		assert.ok(node, 'new worktree listed');
		assert.ok(level.some((n) => n.type === 'worktree' && n.main), 'main worktree listed');
		assert.match(String(view.getTreeItem(node!).contextValue), /^changeline:worktree(;|$)/);
		await vscode.commands.executeCommand('changeline.worktree.lock', node, [node]);
		assert.ok((await repo.listWorktrees()).find((w) => w.branch === 'wt-tab-branch')?.locked, 'locked');
		await vscode.commands.executeCommand('changeline.worktree.unlock', node, [node]);
		assert.ok(!(await repo.listWorktrees()).find((w) => w.branch === 'wt-tab-branch')?.locked, 'unlocked');
		await vscode.commands.executeCommand('changeline.worktree.remove', node, [node]);
		assert.ok(!(await repo.listWorktrees()).some((w) => w.branch === 'wt-tab-branch'), 'deleted');
	} finally {
		restore();
		await repo.run(['worktree', 'remove', '--force', dir]).catch(() => undefined);
		await repo.run(['branch', '-D', 'wt-tab-branch']).catch(() => undefined);
		await repo.refresh();
	}
});

test('update: Update info opened right away, branch of another worktree fast-forwarded there, Create Worktree options', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-upd2-'));
	const bare = path.join(base, 'remote.git');
	const other = path.join(base, 'other');
	const wt = path.join(base, 'wt');
	const wt2 = path.join(base, 'wt2');
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('upd2', bare);
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		await repo.run(['push', '-q', 'upd2', `HEAD:refs/heads/${original}`, 'HEAD:refs/heads/wt-upd']);
		await repo.run(['fetch', '-q', 'upd2']);
		await repo.run(['branch', '--set-upstream-to', `upd2/${original}`, original]);
		await repo.run(['branch', 'wt-upd', 'upd2/wt-upd']);
		await repo.run(['branch', '--set-upstream-to', 'upd2/wt-upd', 'wt-upd']);
		await repo.run(['worktree', 'add', '-q', wt, 'wt-upd']);
		await api._test.services().git.exec(base, ['clone', '-q', bare, other]);
		await api._test.services().git.exec(other, ['checkout', '-q', 'wt-upd']);
		fs.writeFileSync(path.join(other, 'remote-wt.txt'), 'remote\n');
		await api._test.services().git.exec(other, ['add', 'remote-wt.txt']);
		await api._test.services().git.exec(other, ['-c', 'user.name=Remote', '-c', 'user.email=r@example.com', 'commit', '-q', '-m', 'remote change for the worktree branch']);
		await api._test.services().git.exec(other, ['checkout', '-q', original]);
		fs.writeFileSync(path.join(other, 'remote-main.txt'), 'remote\n');
		await api._test.services().git.exec(other, ['add', 'remote-main.txt']);
		await api._test.services().git.exec(other, ['-c', 'user.name=Remote', '-c', 'user.email=r@example.com', 'commit', '-q', '-m', 'remote change for main']);
		await api._test.services().git.exec(other, ['push', '-q', 'origin', original, 'wt-upd']);
		await repo.run(['fetch', '-q', 'upd2']);
		await repo.refresh();
		await repo.getRefs();

		await vscode.commands.executeCommand('changeline.showLog');
		const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
		await vscode.commands.executeCommand('changeline.logBranch.update', { logId: c.id, ref: 'wt-upd', refType: 'head' });
		await waitFor(async () => (await api._test.services().git.exec(wt, ['log', '-1', '--format=%s'])).stdout.trim() === 'remote change for the worktree branch', 'the branch was fast-forwarded in its worktree');

		await setting('update.method', 'merge');
		await setting('update.showUpdateInfo', true);
		await vscode.commands.executeCommand('changeline.updateProject', repo);
		await waitFor(() => hasTab('Updated'), 'Update info opened without asking', 20000);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		fs.writeFileSync(path.join(ws, '.worktreeinclude'), '.env.wt\n');
		fs.writeFileSync(path.join(ws, '.env.wt'), 'secret\n');
		fs.appendFileSync(path.join(ws, '.git', 'info', 'exclude'), '\n.env.wt\n.worktreeinclude\n');
		let offered: string[] = [];
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Create Worktree') {
				return undefined;
			}
			offered = (spec.fields.find((f) => f.id === 'ref') as { options: { label: string }[] }).options.map((o) => o.label);
			return { button: 'ok', values: { ref: original, createBranch: true, branch: 'wt-dialog', dir: wt2, copyIncludes: false, runScript: false } };
		});
		await repo.run(['tag', 'wt-tag']);
		await repo.getRefs();
		await vscode.commands.executeCommand('changeline.worktree.new', { type: 'repo', repo });
		assert.ok(offered.some((l) => l.startsWith('wt-tag')), 'tags can be the source of a worktree');
		assert.ok(fs.existsSync(wt2), 'worktree created');
		assert.ok(!fs.existsSync(path.join(wt2, '.env.wt')), 'the files of .worktreeinclude are not copied when the option is off');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await setting('update.method', undefined);
		await setting('update.showUpdateInfo', undefined);
		await repo.run(['branch', '--unset-upstream', original]).catch(() => undefined);
		for (const dir of [wt, wt2]) {
			await repo.run(['worktree', 'remove', '--force', dir]).catch(() => undefined);
		}
		await repo.run(['branch', '-D', 'wt-upd', 'wt-dialog']).catch(() => undefined);
		await repo.run(['tag', '-d', 'wt-tag']).catch(() => undefined);
		await repo.removeRemote('upd2').catch(() => undefined);
		fs.rmSync(path.join(ws, '.worktreeinclude'), { force: true });
		fs.rmSync(path.join(ws, '.env.wt'), { force: true });
		await repo.refresh();
		await removeTree(base);
	}
});

test('pull and update: Git root field of the Pull dialog, a branch fast-forwarded in every worktree that has it', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-pull2-'));
	const sub = path.join(ws, 'pullsub');
	const bare = path.join(base, 'sub.git');
	const clone = path.join(base, 'clone');
	const id = ['-c', 'user.name=Remote', '-c', 'user.email=r@example.com'];
	const git = (dir: string, ...args: string[]) => s.git.exec(dir, args);
	const warnings: string[] = [];
	const restore = stubWindow({ info: () => undefined, warning: (m) => (warnings.push(m), undefined) });
	const trees = ['wt-a', 'wt-b', 'wt-c'].map((d) => path.join(base, d));
	const wtBare = path.join(base, 'wt.git');
	try {
		fs.mkdirSync(sub, { recursive: true });
		await git(sub, 'init', '-q', '-b', 'main');
		fs.writeFileSync(path.join(sub, 's.txt'), 's\n');
		await git(sub, 'add', 's.txt');
		await git(sub, ...id, 'commit', '-q', '-m', 'sub base');
		await git(base, 'init', '-q', '--bare', bare);
		await git(sub, 'remote', 'add', 'origin', bare);
		await git(sub, 'push', '-q', 'origin', 'main');
		await git(base, 'clone', '-q', bare, clone);
		fs.writeFileSync(path.join(clone, 'r.txt'), 'r\n');
		await git(clone, 'add', 'r.txt');
		await git(clone, ...id, 'commit', '-q', '-m', 'remote sub change');
		await git(clone, 'push', '-q', 'origin', 'HEAD:main');
		await s.repos.scan();
		const subRepo = await waitFor(() => s.repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(sub)), 'second repository registered');
		await subRepo.getRefs();
		let shown: any;
		api._test.setDialogResponder((spec) => {
			if (!/^Pull/.test(spec.title)) {
				return undefined;
			}
			shown = spec;
			const options = spec.fields.find((f) => f.id === 'repo')!.options!;
			const i = options.findIndex((o) => o.label.startsWith('pullsub'));
			return { button: 'ok', values: { repo: String(i), [`remote@${i}`]: 'origin', [`branch@${i}`]: 'main', rebase: false, ffonly: true, noff: false, squash: false, nocommit: false, noverify: false } };
		});
		await vscode.commands.executeCommand('changeline.pull', repo);
		assert.equal(shown.title, 'Pull Changes');
		const repoField = shown.fields.find((f: { id: string }) => f.id === 'repo');
		assert.equal(repoField.options[Number(repoField.value)].label.startsWith(path.basename(ws)), true, 'the repository of the command is preselected');
		assert.ok(shown.fields.some((f: { id: string; visibleWhen?: string }) => f.id === 'remote' && f.visibleWhen === `repo=${repoField.value}`), 'remote and branch fields per repository');
		await waitFor(async () => (await subRepo.getCommit('HEAD')).subject === 'remote sub change', 'pulled into the repository chosen in the dialog');

		await git(base, 'init', '-q', '--bare', wtBare);
		await repo.addRemote('wtff', wtBare);
		await repo.run(['branch', 'wt-ff', 'HEAD']);
		await repo.run(['push', '-q', 'wtff', 'wt-ff']);
		await repo.run(['fetch', '-q', 'wtff']);
		await repo.run(['branch', '--set-upstream-to', 'wtff/wt-ff', 'wt-ff']);
		await repo.run(['worktree', 'add', '-q', trees[0], 'wt-ff']);
		await repo.run(['worktree', 'add', '-q', '--force', trees[1], 'wt-ff']);
		await repo.run(['worktree', 'add', '-q', '--force', trees[2], 'wt-ff']);
		fs.writeFileSync(path.join(trees[2], 'incoming.txt'), 'local untracked\n');
		const other = path.join(base, 'other');
		await git(base, 'clone', '-q', '-b', 'wt-ff', wtBare, other);
		fs.writeFileSync(path.join(other, 'incoming.txt'), 'incoming\n');
		await git(other, 'add', 'incoming.txt');
		await git(other, ...id, 'commit', '-q', '-m', 'incoming for every worktree');
		await git(other, 'push', '-q', 'origin', 'wt-ff');
		await repo.getRefs();
		await vscode.commands.executeCommand('changeline.showLog');
		const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
		await vscode.commands.executeCommand('changeline.logBranch.update', { logId: c.id, ref: 'wt-ff', refType: 'head' });
		for (const dir of trees.slice(0, 2)) {
			assert.equal(fs.readFileSync(path.join(dir, 'incoming.txt'), 'utf8'), 'incoming\n', `fast-forwarded in ${dir}`);
			assert.equal((await git(dir, 'status', '--porcelain')).stdout.trim(), '', `${dir} has no local changes afterwards`);
		}
		assert.ok(warnings.some((w) => w.includes(path.basename(trees[2])) && /cannot be fast-forwarded/.test(w)), `the worktree that cannot be updated is reported: ${warnings.join(' | ')}`);
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		for (const dir of trees) {
			await repo.run(['worktree', 'remove', '--force', dir]).catch(() => undefined);
		}
		await repo.run(['branch', '-D', 'wt-ff']).catch(() => undefined);
		await repo.removeRemote('wtff').catch(() => undefined);
		await removeTree(sub);
		await s.repos.scan();
		await removeTree(base);
	}
});

test('worktrees: directory in the label, last location remembered, current worktree not locked or deleted, window setting', async () => {
	const repo = mainRepo();
	const view = api._test.worktreesView;
	const os = await import('os');
	const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-wtloc-'));
	const dir = path.join(parent, 'wt-loc');
	const cmds = vscode.commands as any;
	const exec = cmds.executeCommand;
	const opened: { dir: string; options: any }[] = [];
	const warnings: string[] = [];
	const restore = stubWindow({ info: () => undefined, warning: (m) => (warnings.push(m), undefined) });
	try {
		api._test.setDialogResponder((spec) => (spec.title === 'Create Worktree' ? { button: 'ok', values: { ref: repo.state.branch!, createBranch: true, branch: 'wt-loc', dir, copyIncludes: false, runScript: false } } : undefined));
		await vscode.commands.executeCommand('changeline.worktree.new', { type: 'repo', repo });
		assert.ok(fs.existsSync(dir), 'worktree created');
		let spec: any;
		api._test.setDialogResponder((sp) => ((spec = sp), undefined));
		await vscode.commands.executeCommand('changeline.worktree.new', { type: 'repo', repo });
		assert.equal(path.dirname(spec.fields.find((f: { id: string }) => f.id === 'dir').value), parent, 'the next worktree is suggested in the last used location');

		const roots = await view.getChildren();
		const level = roots.some((n) => n.type === 'repo') ? await view.getChildren(roots.find((n) => n.type === 'repo' && n.repo === repo)) : roots;
		const linked = level.find((n) => n.type === 'worktree' && n.worktree.branch === 'wt-loc')!;
		const main = level.find((n) => n.type === 'worktree' && n.main)!;
		assert.equal(view.getTreeItem(linked).label, `wt-loc · wt-loc`, 'directory and branch in the label, so type-to-find finds both');
		assert.match(String(view.getTreeItem(main).contextValue), /;current/);
		await vscode.commands.executeCommand('changeline.worktree.lock', main, [main]);
		await vscode.commands.executeCommand('changeline.worktree.remove', main, [main]);
		assert.ok(!(await repo.listWorktrees())[0].locked, 'the worktree open in this window is not locked');
		assert.equal(warnings.length, 2, warnings.join(' | '));

		const pkg = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON;
		const menu = pkg.contributes.menus['view/item/context'] as { command: string; when: string }[];
		for (const id of ['changeline.worktree.lock', 'changeline.worktree.remove']) {
			assert.match(menu.find((m) => m.command === id)!.when, /current/, `${id} hidden for the current worktree`);
		}
		assert.deepEqual(pkg.contributes.menus.commandPalette.filter((m: { command: string }) => m.command === 'changeline.worktree.new').map((m: { when: string }) => m.when), ['changeline.hasRepository'], 'New Worktree in the Command Palette');

		cmds.executeCommand = async (id: string, ...rest: unknown[]) => (id === 'vscode.openFolder' ? void opened.push({ dir: (rest[0] as vscode.Uri).fsPath, options: rest[1] }) : exec.call(cmds, id, ...rest));
		await vscode.workspace.getConfiguration('window').update('openFoldersInNewWindow', 'off', vscode.ConfigurationTarget.Global);
		await vscode.commands.executeCommand('changeline.worktree.open', linked, [linked]);
		await vscode.workspace.getConfiguration('window').update('openFoldersInNewWindow', 'on', vscode.ConfigurationTarget.Global);
		await vscode.commands.executeCommand('changeline.worktree.open', linked, [linked]);
		assert.deepEqual(opened.map((o) => [o.options.forceReuseWindow, o.options.forceNewWindow]), [[true, false], [false, true]], 'this window with "off", a new one otherwise');
	} finally {
		restore();
		cmds.executeCommand = exec;
		api._test.setDialogResponder(undefined);
		await vscode.workspace.getConfiguration('window').update('openFoldersInNewWindow', undefined, vscode.ConfigurationTarget.Global);
		await repo.run(['worktree', 'remove', '--force', dir]).catch(() => undefined);
		await repo.run(['branch', '-D', 'wt-loc']).catch(() => undefined);
		await repo.refresh();
		await removeTree(parent);
	}
});

test('submodules: registered below the scan depth, on a branch or detached', async () => {
	const s = api._test.services();
	const git = s.git;
	const os = await import('os');
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-sub-'));
	const bare = path.join(tmp, 'lib.git');
	const seed = path.join(tmp, 'seed');
	const host = path.join(ws, 'subhost');
	const id = ['-c', 'user.name=E2E Tester', '-c', 'user.email=e2e@example.com'];
	try {
		await git.exec(tmp, ['init', '-q', '--bare', bare]);
		await git.exec(tmp, ['init', '-q', seed]);
		fs.writeFileSync(path.join(seed, 'lib.txt'), 'lib\n');
		await git.exec(seed, ['add', 'lib.txt']);
		await git.exec(seed, [...id, 'commit', '-q', '-m', 'lib']);
		await git.exec(seed, ['push', '-q', bare, 'HEAD:refs/heads/main']);
		await git.exec(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
		fs.mkdirSync(host, { recursive: true });
		await git.exec(host, ['init', '-q']);
		fs.writeFileSync(path.join(host, 'host.txt'), 'host\n');
		await git.exec(host, ['add', 'host.txt']);
		await git.exec(host, [...id, 'commit', '-q', '-m', 'host']);
		await git.exec(host, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', bare, 'libs/deep/lib']);
		await git.exec(host, [...id, 'commit', '-q', '-m', 'add submodule']);
		await s.repos.scan();
		const sub = await waitFor(() => s.repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(path.join(host, 'libs', 'deep', 'lib'))), 'submodule registered as a repository although it is deeper than the scan depth');
		const hostRepo = s.repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(host))!;
		assert.deepEqual(await hostRepo.submodules(), [{ path: 'libs/deep/lib', initialized: true, onBranch: true }]);
		await git.exec(sub.root, ['checkout', '-q', '--detach']);
		assert.deepEqual(await hostRepo.submodules(), [{ path: 'libs/deep/lib', initialized: true, onBranch: false }], 'a detached submodule is updated with git submodule update');
	} finally {
		await removeTree(host);
		await s.repos.scan();
		await removeTree(tmp);
	}
});

test('directory mappings: unregistered root notification, Add, Remove, None and invalid roots; configurable VCS operations popup', async () => {
	const s = api._test.services();
	const real = (p: string) => fs.realpathSync.native(p);
	const registered = (dir: string) => s.repos.repositories.some((r) => real(r.root) === real(dir));
	const roots = () => vscode.workspace.getConfiguration('changeline').get<string[]>('repositories.roots');
	const hadSettings = fs.existsSync(path.join(ws, '.vscode', 'settings.json'));
	const deep = path.join(ws, 'mapdeep', 'a', 'b', 'repo');
	const near = path.join(ws, 'mapsub');
	const notices: string[] = [];
	const notice = 'Add Roots';
	const picks: ((items: any[]) => any)[] = [];
	const shown: string[][] = [];
	const restore = stubWindow({
		info: (m, items) => (m.startsWith('Unregistered VCS root') ? (notices.push(m), items.find((i) => i === (m.includes('ignoreme') ? 'Ignore' : notice))) : undefined),
		quickPick: (items) => (shown.push(items.map((i: { label: string; description?: string }) => `${i.label}${i.description ? ` | ${i.description}` : ''}`)), picks.shift()?.(items)),
	});
	const w = vscode.window as any;
	const openDialog = w.showOpenDialog;
	const byLabel = (label: string) => (items: { label: string }[]) => items.find((i) => i.label === label);
	try {
		for (const dir of [deep, near]) {
			fs.mkdirSync(dir, { recursive: true });
			await s.git.exec(dir, ['init', '-q', '-b', 'main']);
		}
		await s.repos.scan();
		await waitFor(() => registered(deep), 'Add Roots of the notification registers the repository below the scan depth', 15000);
		assert.match(notices.join('\n'), /mapdeep\/a\/b\/repo is the root of a Git repository, but it is not registered/);
		assert.deepEqual(roots(), ['mapdeep/a/b/repo'], 'stored relative to the workspace folder');
		assert.ok(registered(near), 'a repository within the scan depth is registered without asking');

		picks.push(byLabel('$(repo) mapdeep/a/b/repo'), byLabel('$(trash) Remove Mapping'));
		await vscode.commands.executeCommand('changeline.directoryMappings');
		assert.ok(shown[0].includes('$(repo) mapdeep/a/b/repo | Git · mapped'), shown[0].join('\n'));
		assert.ok(shown[0].includes('$(repo) mapsub | Git · detected'), shown[0].join('\n'));
		assert.deepEqual(roots(), [], 'Remove deletes the mapping');
		assert.ok(!registered(deep), 'the repository is no longer registered');
		assert.ok(shown[2].includes('$(circle-outline) mapdeep/a/b/repo | unregistered'), `unregistered roots are listed: ${shown[2].join('\n')}`);
		assert.equal(notices.length, 1, 'a root is offered once');

		shown.length = 0;
		picks.push(byLabel('$(repo) mapsub'), byLabel('$(circle-slash) None'), byLabel('$(circle-slash) mapsub'), byLabel('$(repo) Use Git Again'));
		await vscode.commands.executeCommand('changeline.directoryMappings');
		assert.ok(shown[2].includes('$(circle-slash) mapsub | None'), `None stores the directory as ignored: ${shown[2].join('\n')}`);
		assert.ok(registered(near), 'Use Git Again registers it again');

		await vscode.workspace.getConfiguration('changeline').update('repositories.roots', ['missing-dir'], vscode.ConfigurationTarget.Workspace);
		shown.length = 0;
		w.showOpenDialog = async () => [vscode.Uri.file(deep)];
		picks.push(byLabel('$(add) Add VCS Directory Mapping...'));
		await vscode.commands.executeCommand('changeline.directoryMappings');
		assert.ok(shown[0].includes('$(error) missing-dir | invalid: not the root of a Git repository'), shown[0].join('\n'));
		assert.ok(registered(deep), 'Add maps the chosen folder');
		assert.deepEqual(roots(), ['missing-dir', 'mapdeep/a/b/repo']);

		picks.push(byLabel('$(error) missing-dir'), byLabel('$(edit) Edit Directory...'));
		w.showOpenDialog = async () => [vscode.Uri.file(near)];
		await vscode.commands.executeCommand('changeline.directoryMappings');
		assert.deepEqual(roots(), ['mapdeep/a/b/repo', 'mapsub'], 'Edit changes the directory of a mapping');

		const ignoreme = path.join(ws, 'mapdeep', 'c', 'd', 'ignoreme');
		fs.mkdirSync(ignoreme, { recursive: true });
		await s.git.exec(ignoreme, ['init', '-q']);
		await s.repos.scan();
		const key = fs.realpathSync.native(ignoreme).toLowerCase();
		await waitFor(() => (s.context.workspaceState.get<string[]>('changeline.unregisteredRoots.ignored') ?? []).some((k) => k.toLowerCase() === key), 'Ignore remembers the root');
		assert.ok(!registered(ignoreme), 'an ignored root is not registered');
		const count = notices.length;
		await s.repos.scan();
		assert.equal(notices.length, count, 'an ignored root is not offered again');

		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await setting('vcsOperations.items', ['changeline.fetch', '-', '-Custom', 'changeline.showLog', 'changeline.showDiff', '-']);
		shown.length = 0;
		await vscode.commands.executeCommand('changeline.vcsOperations');
		assert.deepEqual(shown[0], ['$(repo-fetch) Fetch', 'Custom', '$(history) Show Git Log'], 'the configured commands; file commands only with a file, no empty sections');
	} finally {
		restore();
		w.showOpenDialog = openDialog;
		await setting('vcsOperations.items', undefined);
		await vscode.workspace.getConfiguration('changeline').update('repositories.roots', undefined, vscode.ConfigurationTarget.Workspace);
		await vscode.workspace.getConfiguration('changeline').update('repositories.ignored', undefined, vscode.ConfigurationTarget.Workspace);
		if (!hadSettings) {
			fs.rmSync(path.join(ws, '.vscode', 'settings.json'), { force: true });
		}
		await removeTree(path.join(ws, 'mapdeep'));
		await s.context.workspaceState.update('changeline.unregisteredRoots.ignored', undefined);
		await removeTree(near);
		await s.repos.scan();
	}
});

test('Review Mode marks the changes against the base of the checked out request', async () => {
	const repo = mainRepo();
	const base = await commitFile('rm.txt', 'a\nb\nc\nd\ne\n', 'review mode base');
	await commitFile('rm.txt', 'a\nB\nc\nd\ne\nf\n', 'review mode change');
	const mode = api._test.pullRequests.reviewMode;
	try {
		mode.set({ repo, baseSha: base, files: ['rm.txt'], label: '#7' });
		const editor = await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('rm.txt')));
		assert.equal(mode.active, true, 'on by default');
		assert.deepEqual(await mode.marks(editor), { changed: [1, 5], deleted: [] });
		const edit = new vscode.WorkspaceEdit();
		edit.delete(editor.document.uri, new vscode.Range(3, 0, 4, 0));
		await vscode.workspace.applyEdit(edit);
		assert.deepEqual(await mode.marks(editor), { changed: [1, 4], deleted: [2] }, 'follows the editor, a deleted line is marked below the line before it');
		await vscode.commands.executeCommand('changeline.pr.toggleReviewMode');
		assert.equal(mode.active, false, 'turned off');
		await vscode.commands.executeCommand('changeline.pr.toggleReviewMode');
		assert.equal(mode.active, true);
		const pickLabel = (needle: string) => stubWindow({ quickPick: (items) => items.find((i: { label: string }) => i.label.includes(needle)) });
		let undo = pickLabel('Show Unresolved Comments');
		await vscode.commands.executeCommand('changeline.pr.reviewModeOptions');
		undo();
		assert.equal(api._test.pullRequests.editorComments.commentFilter, 'unresolved', 'Review Mode options: only unresolved comments');
		undo = pickLabel('Review Mode');
		await vscode.commands.executeCommand('changeline.pr.reviewModeOptions');
		undo();
		assert.equal(mode.active, false, 'Review Mode switched off from the options');
		undo = pickLabel('Show All Comments');
		await vscode.commands.executeCommand('changeline.pr.reviewModeOptions');
		undo();
		assert.equal(api._test.pullRequests.editorComments.commentFilter, 'all');
		mode.toggle();
		mode.set(undefined);
		assert.equal(mode.active, false, 'ends with the request');
	} finally {
		mode.set(undefined);
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
	}
});

test('accounts, gist of several files, GitLab snippet and Share Project with an initial commit (network stubbed)', async () => {
	const s = api._test.services();
	const ctx = s.context;
	const os = await import('os');
	const g = globalThis as any;
	const realFetch = g.fetch;
	const requests: { url: string; method: string; body?: any }[] = [];
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-share-'));
	const host = path.join(ws, 'sharehost');
	g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
		const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
		requests.push({ url: String(url), method: init?.method ?? 'GET', body });
		const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
		if (String(url).endsWith('/gists')) {
			return json({ html_url: 'https://gist.github.com/me/1' }, 201);
		}
		if (String(url).endsWith('/api/v4/snippets')) {
			return json({ web_url: 'https://gitlab.com/-/snippets/9' }, 201);
		}
		if (String(url).endsWith('/user/orgs?per_page=100')) {
			return json([{ login: 'acme' }]);
		}
		if (String(url).endsWith('/user/repos')) {
			return json({ full_name: 'me/sharehost', html_url: 'https://github.com/me/sharehost', clone_url: bare, ssh_url: bare }, 201);
		}
		return json({ message: 'not stubbed' }, 404);
	};
	const accounts = [
		{ kind: 'github', host: 'github.com', login: 'first' },
		{ kind: 'github', host: 'github.com', login: 'second' },
	];
	await api._test.globalState.setGlobalValue('changeline.accounts', accounts);
	await ctx.secrets.store('changeline.token.github.github.com.first', 'tok-first');
	await ctx.secrets.store('changeline.token.github.github.com.second', 'tok-second');
	await ctx.secrets.store('changeline.token.gitlab.gitlab.com', 'gl-token');
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		const h = api._test.hosting;
		h.forgetHosting();
		assert.equal(await h.accountToken('github', 'github.com'), 'tok-first', 'the first account is the default');
		await h.setDefaultAccount(accounts[1] as any);
		assert.equal(await h.accountToken('github', 'github.com'), 'tok-second', 'Set as Default for this project');
		await h.removeAccount(accounts[1] as any);
		assert.equal(await h.accountToken('github', 'github.com'), 'tok-first', 'removed account');
		assert.equal(await h.accountToken('gitlab', 'gitlab.com'), 'gl-token', 'a token stored before accounts still works');

		fs.mkdirSync(path.join(ws, 'gistdir', 'sub'), { recursive: true });
		fs.writeFileSync(path.join(ws, 'gistdir', 'one.txt'), 'one\n');
		fs.writeFileSync(path.join(ws, 'gistdir', 'sub', 'two.txt'), 'two\n');
		api._test.setDialogResponder((spec) => (spec.title === 'Create Gist' ? { button: 'ok', values: { relative: false, description: 'two files', secret: true, open: false } } : undefined));
		const dir = vscode.Uri.file(path.join(ws, 'gistdir'));
		await vscode.commands.executeCommand('changeline.github.createGist', dir, [dir]);
		const gist = requests.find((r) => r.url.endsWith('/gists'))!;
		assert.ok(gist, 'gist created');
		assert.deepEqual(Object.keys(gist.body.files).sort(), ['one.txt', 'two.txt'], 'the files of the folder');
		assert.equal(gist.body.public, false);

		api._test.setDialogResponder((spec) => (spec.title === 'Create Snippet' ? { button: 'ok', values: { title: 'Two', description: '', visibility: 'internal', paths: 'relative', copy: true, open: false } } : undefined));
		await vscode.commands.executeCommand('changeline.gitlab.createSnippet', dir, [dir]);
		const snippet = requests.find((r) => r.url.endsWith('/api/v4/snippets'))!;
		assert.ok(snippet, 'personal snippet created');
		assert.deepEqual(snippet.body.files.map((f: { file_path: string }) => f.file_path).sort(), ['one.txt', 'sub/two.txt'], 'paths relative to the common parent');
		assert.equal(await vscode.env.clipboard.readText(), 'https://gitlab.com/-/snippets/9');
		api._test.setDialogResponder((spec) => (spec.title === 'Create Snippet' ? { button: 'ok', values: { title: 'Two', description: '', visibility: 'internal', paths: 'contentRoot', copy: false, open: false } } : undefined));
		await vscode.commands.executeCommand('changeline.gitlab.createSnippet', dir, [dir]);
		const second = requests.filter((r) => r.url.endsWith('/api/v4/snippets'))[1];
		assert.deepEqual(second.body.files.map((f: { file_path: string }) => f.file_path).sort(), ['gistdir/one.txt', 'gistdir/sub/two.txt'], 'paths relative to the content root');


		await api._test.services().git.exec(bare, ['init', '-q', '--bare']);
		fs.mkdirSync(host, { recursive: true });
		await api._test.services().git.exec(host, ['init', '-q', '-b', 'main']);
		fs.writeFileSync(path.join(host, 'readme.md'), '# share\n');
		await s.repos.scan();
		const shareRepo = await waitFor(() => s.repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(host)), 'new repository found');
		await vscode.window.showTextDocument(vscode.Uri.file(path.join(host, 'readme.md')));
		api._test.setDialogResponder((spec): DialogResult | undefined =>
			spec.title === 'Share Project on GitHub'
				? { button: 'ok', values: { name: 'sharehost', private: true, remote: 'origin', org: '', ssh: false, description: '' } }
				: spec.title === 'Add Files for Initial Commit'
					? { button: 'ok', values: { files: ['readme.md'], message: 'Initial commit' } }
					: undefined,
		);
		await vscode.commands.executeCommand('changeline.github.share');
		await waitFor(async () => (await api._test.services().git.exec(bare, ['log', '-1', '--format=%s', 'main']).catch(() => ({ stdout: '' }))).stdout.trim() === 'Initial commit', 'the initial commit was pushed to the new repository');
		const repoCall = requests.find((r) => r.url.endsWith('/user/repos'))!;
		assert.equal(repoCall.body.name, 'sharehost');
		assert.ok((await shareRepo.getRemotes()).some((r) => r.name === 'origin'), 'remote added');
	} finally {
		restore();
		g.fetch = realFetch;
		api._test.setDialogResponder(undefined);
		await api._test.globalState.setGlobalValue('changeline.accounts', undefined);
		for (const key of ['changeline.token.github.github.com.first', 'changeline.token.github.github.com.second', 'changeline.token.gitlab.gitlab.com']) {
			await ctx.secrets.delete(key);
		}
		api._test.hosting.forgetHosting();
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(path.join(ws, 'gistdir'));
		await removeTree(host);
		await s.repos.scan();
		await removeTree(bare);
	}
});

test('Create Patch saves the patch file in the chosen encoding', async () => {
	const repo = mainRepo();
	const os = await import('os');
	await commitFile('enc.txt', 'plain\n', 'encoding base');
	fs.writeFileSync(repo.absolutePath('enc.txt'), 'größer\n');
	await repo.refresh();
	const node = await waitFor(() => api._test.changesView.allFiles().find((f) => f.change.path === 'enc.txt'), 'enc.txt changed');
	const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-enc-')), 'enc.patch');
	const w = vscode.window as any;
	const save = w.showSaveDialog;
	w.showSaveDialog = async () => vscode.Uri.file(out);
	api._test.setDialogResponder((spec) => localPatchAnswer(spec) ?? (spec.title === 'Create Patch' ? { button: 'ok', values: { target: 'file', base: repo.root, reverse: false, encoding: 'UTF-16LE' } } : undefined));
	const restore = stubWindow({ info: () => undefined });
	try {
		await vscode.commands.executeCommand('changeline.changes.createPatch', node, [node]);
		const bytes = fs.readFileSync(out);
		assert.equal(bytes.toString('utf16le').includes('+größer'), true, 'patch written as UTF-16LE');
		assert.equal(bytes.includes(Buffer.from('größer', 'utf8')), false);
		fs.writeFileSync(repo.absolutePath('enc.txt'), 'かな\n');
		await repo.refresh();
		const kana = await waitFor(() => api._test.changesView.allFiles().find((f) => f.change.path === 'enc.txt'), 'enc.txt changed again');
		api._test.setDialogResponder((spec) => localPatchAnswer(spec) ?? (spec.title === 'Create Patch' ? { button: 'ok', values: { target: 'file', base: repo.root, reverse: false, encoding: 'Shift_JIS' } } : undefined));
		await vscode.commands.executeCommand('changeline.changes.createPatch', kana, [kana]);
		assert.ok(fs.readFileSync(out).includes(Buffer.from([0x2b, 0x82, 0xa9, 0x82, 0xc8])), 'patch written as Shift_JIS in the extension host');
	} finally {
		restore();
		w.showSaveDialog = save;
		api._test.setDialogResponder(undefined);
		await repo.restore(['enc.txt']);
		await repo.refresh();
		await removeTree(path.dirname(out));
	}
});

test('Drop Commits asks for confirmation only while "Ask for confirmation to drop commits" is on', async () => {
	const repo = mainRepo();
	await commitFile('noask-a.txt', 'a\n', 'noask keep');
	const dropped = await commitFile('noask-b.txt', 'b\n', 'noask drop me');
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	const warned: string[] = [];
	const restore = stubWindow({ warning: (m, items) => (warned.push(m), m.startsWith('Drop commit') ? undefined : items[0]), info: () => undefined });
	try {
		await vscode.commands.executeCommand('changeline.log.dropCommits', { logId: c.id, hash: dropped });
		assert.ok(warned.some((m) => m.startsWith('Drop commit "noask drop me"?')), `asked while the setting is on: ${warned.join(' | ')}`);
		assert.equal(await repo.revParse('HEAD'), dropped, 'nothing dropped without the answer');
		await setting('confirmDropCommits', false);
		warned.length = 0;
		await vscode.commands.executeCommand('changeline.log.dropCommits', { logId: c.id, hash: dropped });
		await waitFor(async () => (await repo.getCommit('HEAD')).subject === 'noask keep', 'dropped without asking (other questions, e.g. about local changes, answered with their first choice)', 20000, ).catch((e: Error) => {
			throw new Error(`${e.message}; asked: ${warned.join(' | ')}`);
		});
		assert.ok(!warned.some((m) => m.startsWith('Drop commit')), 'no confirmation');
	} finally {
		restore();
		await setting('confirmDropCommits', undefined);
		await repo.refresh();
	}
});

test('directory mappings: without automatic mapping detection only the workspace folder and the mapped roots are registered', async () => {
	const s = api._test.services();
	const dir = path.join(ws, 'autodetect-sub');
	fs.mkdirSync(dir, { recursive: true });
	await s.git.exec(dir, ['init', '-q', '-b', 'main']);
	const registered = () => s.repos.repositories.some((r) => canon(r.root) === canon(dir));
	try {
		await s.repos.scan();
		await waitFor(registered, 'found by the automatic detection');
		await setting('repositories.autoDetect', false);
		await s.repos.scan();
		await waitFor(() => !registered(), 'not registered without automatic detection');
		assert.ok(s.repos.repositories.some((r) => canon(r.root) === canon(ws)), 'the workspace folder stays');
		assert.deepEqual(s.repos.unregisteredRoots, [], 'nothing offered');
		await setting('repositories.roots', [dir]);
		await s.repos.scan();
		await waitFor(registered, 'a mapped root is registered without automatic detection');
	} finally {
		await setting('repositories.roots', undefined);
		await setting('repositories.autoDetect', undefined);
		await s.repos.scan();
		await removeTree(dir);
		await s.repos.scan();
	}
});

test('file status colors: Deleted from file system and Copied have colors of their own', async () => {
	const repo = mainRepo();
	const view = api._test.changesView;
	const deco = api._test.decorations;
	const colorOf = (uri: vscode.Uri | undefined) => ((uri && (deco.provideFileDecoration(uri) as vscode.FileDecoration | undefined))?.color as { id?: string } | undefined)?.id;
	await commitFile('gone.txt', 'gone\n', 'file to delete');
	const itemOf = async (rel: string) => {
		await repo.refresh();
		const node = await waitFor(() => view.allFiles().find((f) => f.change.path === rel && f.change.status === 'D'), `${rel} deleted in Local Changes`);
		return view.getTreeItem(node);
	};
	try {
		fs.rmSync(repo.absolutePath('gone.txt'));
		assert.equal(colorOf((await itemOf('gone.txt')).resourceUri), 'changeline.deletedFromFileSystemForeground', 'deleted from the file system only');
		await repo.run(['rm', '-q', '--cached', 'gone.txt']);
		await waitFor(async () => colorOf((await itemOf('gone.txt')).resourceUri) === 'changeline.deletedForeground', 'scheduled for deletion');
		assert.equal(colorOf(vscode.Uri.file(repo.absolutePath('copy.txt')).with({ scheme: 'changeline-change', query: 'status=C' })), 'changeline.copiedForeground');
	} finally {
		await repo.run(['reset', '-q', 'HEAD', '--', 'gone.txt']).catch(() => undefined);
		await repo.run(['checkout', '--', 'gone.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('Undo in the notification after dropping a commit and after editing a message', async () => {
	const repo = mainRepo();
	await commitFile('undo-a.txt', 'a\n', 'undo keep');
	const dropped = await commitFile('undo-b.txt', 'b\n', 'undo drop me');
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	const asked: string[] = [];
	const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Drop') ?? items[0], info: (m, items) => (asked.push(m), items.find((i) => i === 'Undo')) });
	try {
		await vscode.commands.executeCommand('changeline.log.dropCommits', { logId: c.id, hash: dropped });
		await waitFor(() => asked.includes('Dropped commit "undo drop me".'), 'drop notification');
		await waitFor(async () => (await repo.revParse('HEAD')) === dropped, 'Undo brought the dropped commit back');
		api._test.setDialogResponder((spec) => (spec.title.startsWith('Edit Commit Message') ? { button: 'ok', values: { message: 'undo drop me, edited' } } : undefined));
		await vscode.commands.executeCommand('changeline.log.editMessage', { logId: c.id, hash: dropped });
		await waitFor(() => asked.includes('Commit message changed.'), 'edit notification');
		await waitFor(async () => (await repo.revParse('HEAD')) === dropped, 'Undo restored the old message');
		assert.equal((await repo.getCommit('HEAD')).subject, 'undo drop me');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await repo.refresh();
	}
});

test('worktrees: Create Anyway for a branch checked out elsewhere, Delete the worktree after submitting a review', async () => {
	const s = api._test.services();
	const repo = mainRepo();
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-wtdup-'));
	const first = path.join(base, 'first');
	const second = path.join(base, 'second');
	const review = path.join(base, 'review');
	await repo.run(['branch', 'wt-dup']);
	await repo.addWorktree(first, 'wt-dup');
	let asked = '';
	const restore = stubWindow({ warning: (m, items) => ((asked = m), items.find((i) => i === 'Create Anyway')), info: (_m, items) => items.find((i) => i === 'Delete the Worktree') });
	api._test.setDialogResponder((spec) => (spec.title === 'Create Worktree' ? { button: 'ok', values: { ref: 'wt-dup', createBranch: false, dir: second, copyIncludes: false, runScript: false } } : undefined));
	const cmds = vscode.commands as any;
	const exec = cmds.executeCommand;
	const closed: string[] = [];
	try {
		await vscode.commands.executeCommand('changeline.worktree.new', { type: 'repo', repo });
		assert.match(asked, /'wt-dup' is already checked out in the worktree/);
		assert.equal((await repo.listWorktrees()).filter((w) => w.branch === 'wt-dup').length, 2, 'created anyway (--force)');

		await repo.addWorktree(review, 'HEAD', 'pr/5-feature');
		const reviewRepo = (await s.repos.openRepository(review))!;
		const view = api._test.pullRequests as any;
		const previous = view.repoRoot;
		view.repoRoot = reviewRepo.root;
		cmds.executeCommand = async (id: string, ...rest: unknown[]) => (id === 'workbench.action.closeWindow' ? void closed.push(id) : exec.call(cmds, id, ...rest));
		try {
			const removed = await waitFor(async () => {
				await s.repos.openRepository(review);
				return api._test.pullRequests.offerWorktreeRemoval(5);
			}, 'the review worktree offered for deletion (a rescan drops repositories outside the workspace, the window of a real review has it as its folder)', 15000);
			assert.equal(removed, true);
		} finally {
			view.repoRoot = previous;
		}
		assert.deepEqual(closed, ['workbench.action.closeWindow'], 'the window of the worktree closes');
		assert.ok(!(await repo.listWorktrees()).some((w) => w.branch === 'pr/5-feature'), 'the worktree of the review was deleted');
	} finally {
		cmds.executeCommand = exec;
		restore();
		api._test.setDialogResponder(undefined);
		for (const dir of [first, second, review]) {
			await repo.run(['worktree', 'remove', '--force', dir]).catch(() => undefined);
		}
		await repo.run(['branch', '-D', 'wt-dup', 'pr/5-feature']).catch(() => undefined);
		await s.repos.scan();
		await removeTree(base);
	}
});

test('Share Project on GitLab: namespace from the list, initial commit, push (network stubbed)', async () => {
	const s = api._test.services();
	const ctx = s.context;
	const os = await import('os');
	const g = globalThis as any;
	const realFetch = g.fetch;
	const requests: { url: string; method: string; body?: any }[] = [];
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-glshare-'));
	const host = path.join(ws, 'glsharehost');
	g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
		requests.push({ url: String(url), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
		const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
		if (String(url).includes('/api/v4/namespaces')) {
			return json([{ id: 1, full_path: 'me', kind: 'user' }, { id: 7, full_path: 'team', kind: 'group' }]);
		}
		if (String(url).endsWith('/api/v4/projects')) {
			return json({ http_url_to_repo: bare, ssh_url_to_repo: bare, web_url: 'https://gitlab.com/team/glsharehost', path_with_namespace: 'team/glsharehost' }, 201);
		}
		return json({ message: 'not stubbed' }, 404);
	};
	await ctx.secrets.store('changeline.token.gitlab.gitlab.com', 'gl-token');
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	let offered: string[] = [];
	api._test.setDialogResponder((spec): DialogResult | undefined => {
		if (spec.title === 'Share Project on GitLab') {
			offered = (spec.fields.find((f) => f.id === 'namespace') as { options: { value: string }[] }).options.map((o) => o.value);
			return { button: 'ok', values: { name: 'glsharehost', namespace: 'team', ssh: false, visibility: 'private', remote: 'origin', description: '' } };
		}
		return spec.title === 'Add Files for Initial Commit' ? { button: 'ok', values: { files: ['notes.md'], message: 'Initial commit' } } : undefined;
	});
	try {
		await s.git.exec(bare, ['init', '-q', '--bare']);
		fs.mkdirSync(host, { recursive: true });
		await s.git.exec(host, ['init', '-q', '-b', 'main']);
		fs.writeFileSync(path.join(host, 'notes.md'), '# notes\n');
		await s.repos.scan();
		await waitFor(() => s.repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(host)), 'new repository found');
		await vscode.window.showTextDocument(vscode.Uri.file(path.join(host, 'notes.md')));
		await vscode.commands.executeCommand('changeline.gitlab.share');
		assert.deepEqual(offered, ['me', 'team'], 'the namespaces of the account');
		const created = requests.find((r) => r.url.endsWith('/api/v4/projects') && r.method === 'POST')!;
		assert.deepEqual([created.body.name, created.body.namespace_id, created.body.visibility], ['glsharehost', 7, 'private']);
		await waitFor(async () => (await s.git.exec(bare, ['log', '-1', '--format=%s', 'main']).catch(() => ({ stdout: '' }))).stdout.trim() === 'Initial commit', 'the initial commit was pushed');
	} finally {
		restore();
		g.fetch = realFetch;
		api._test.setDialogResponder(undefined);
		await ctx.secrets.delete('changeline.token.gitlab.gitlab.com');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(host);
		await s.repos.scan();
		await removeTree(bare);
	}
});

test('Git credentials: account token, remembered password, asking again after a failed authentication', async () => {
	const { AskpassServer, markAuthenticationFailed } = await import('../../askpass/askpassServer');
	const store = new Map<string, string>();
	const secrets = { get: async (k: string) => store.get(k), store: async (k: string, v: string) => void store.set(k, v), delete: async (k: string) => void store.delete(k), onDidChange: () => ({ dispose() {} }) } as any;
	const memo = new Map<string, unknown>();
	const index = { get: (k: string, d?: unknown) => memo.get(k) ?? d, update: async (k: string, v: unknown) => void memo.set(k, v), keys: () => [...memo.keys()] } as any;
	const server = new AskpassServer(path.join(require('os').tmpdir(), 'changeline-askpass-test'), path.resolve(__dirname, '../../..'), {
		secrets,
		index,
		accountToken: async (host: string) => (host === 'github.com' ? { login: 'octo', token: 'gh-token' } : undefined),
	});
	const ask = (p: string) => (server as any).prompt(p) as Promise<string | undefined>;
	const w = vscode.window as any;
	const input = w.showInputBox;
	const typed: string[] = [];
	w.showInputBox = async (o: { prompt: string }) => (typed.push(o.prompt), 'typed-secret');
	const restore = stubWindow({ info: (_m, items) => items.find((i) => i === 'Remember') });
	try {
		assert.equal(await ask("Username for 'https://github.com': "), 'octo', 'login of the account');
		assert.equal(await ask("Password for 'https://octo@github.com': "), 'gh-token', 'token of the account');
		assert.equal(typed.length, 0, 'nothing asked');
		assert.equal(await ask("Password for 'https://me@example.com': "), 'typed-secret');
		await waitFor(() => store.get('changeline.gitPassword.example.com.me') === 'typed-secret', 'password remembered');
		assert.deepEqual(memo.get('changeline.gitPasswords'), [{ host: 'example.com', user: 'me' }], 'listed for Forget Remembered Git Passwords');
		assert.equal(await ask("Password for 'https://me@example.com': "), 'typed-secret');
		assert.equal(typed.length, 1, 'the remembered password is used');
		assert.equal(markAuthenticationFailed("fatal: Authentication failed for 'https://github.com/acme/site.git/'"), 'github.com');
		await ask("Password for 'https://octo@github.com': ");
		assert.equal(typed.length, 2, 'after a failed authentication the token is not offered again');
	} finally {
		restore();
		w.showInputBox = input;
		server.dispose();
	}
});

test('Commit Suggestion applies the suggested lines and commits them', async () => {
	const repo = mainRepo();
	await commitFile('sugg.txt', 'one\ntwo\nthree\n', 'suggestion base');
	const d = { headRef: 'other-branch', timeline: [{ id: 's1', kind: 'reviewComment', path: 'sugg.txt', line: 2, body: 'Better:\n```suggestion\nTWO\n```\n', createdAt: '' }] } as any;
	const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Apply'), info: () => undefined });
	api._test.setDialogResponder((spec) => (spec.title === 'Commit Suggestion' ? { button: 'ok', values: { message: 'Apply suggestion from code review' } } : undefined));
	try {
		await api._test.pullRequests.applySuggestion(5, d, 's1', true);
		assert.equal(read('sugg.txt'), 'one\nTWO\nthree\n');
		assert.equal((await repo.getCommit('HEAD')).subject, 'Apply suggestion from code review');
		assert.equal((await repo.getContent('HEAD', 'sugg.txt')).toString(), 'one\nTWO\nthree\n');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.refresh();
	}
});

test('history of a protected branch cannot be rewritten', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-prot-'));
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('protremote', bare);
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	c.setSelection([]);
	const warnings: string[] = [];
	const restore = stubWindow({ warning: (m) => (warnings.push(m), undefined), info: () => undefined });
	try {
		const pushed = await commitFile('prot.txt', 'p\n', 'pushed to main');
		await repo.run(['push', '-q', 'protremote', 'HEAD:refs/heads/main']);
		await repo.run(['fetch', '-q', 'protremote']);
		await vscode.commands.executeCommand('changeline.log.editMessage', { logId: c.id, hash: pushed });
		assert.match(warnings.at(-1) ?? '', /Edit Commit Message is not possible: the commits are already pushed to the protected branch protremote\/main/);
		await vscode.commands.executeCommand('changeline.log.dropCommits', { logId: c.id, hash: pushed });
		assert.match(warnings.at(-1) ?? '', /^Drop Commits is not possible/);
		assert.equal((await repo.getCommit('HEAD')).subject, 'pushed to main', 'nothing rewritten');
	} finally {
		restore();
		await repo.removeRemote('protremote').catch(() => undefined);
		await repo.refresh();
		await removeTree(bare);
	}
});

test('Git settings: Download Git, forget remembered passwords, protected branches as regular expressions and from GitLab', async () => {
	const repo = mainRepo();
	const s = api._test.services();
	const w = vscode.window as any;
	const env = vscode.env as any;
	const original = { error: w.showErrorMessage, open: env.openExternal, fetch: (globalThis as any).fetch };
	let errorText = '';
	let opened = '';
	w.showErrorMessage = async (m: string, ...items: string[]) => ((errorText = m), items.find((i) => i === 'Download Git'));
	env.openExternal = async (uri: vscode.Uri) => ((opened = uri.toString()), true);
	try {
		const { showGitNotFound } = await import('../../extension');
		await showGitNotFound('darwin');
		assert.equal(opened, 'https://git-scm.com/downloads', 'Download Git opens the download page');
		assert.match(errorText, /xcode-select --install/, 'macOS mentions the Command Line Tools');
		await showGitNotFound('linux');
		assert.doesNotMatch(errorText, /xcode-select/);
	} finally {
		w.showErrorMessage = original.error;
		env.openExternal = original.open;
	}

	const { rememberPassword } = await import('../../askpass/askpassServer');
	await rememberPassword(s.context.secrets, s.context.globalState, 'git.example.com', 'me', 'pw1');
	await rememberPassword(s.context.secrets, s.context.globalState, 'other.example.com', '', 'pw2');
	let offered: string[] = [];
	let choice = '$(key) me@git.example.com';
	const restorePick = stubWindow({ quickPick: (items) => ((offered = items.map((i: { label: string }) => i.label)), items.find((i: { label: string }) => i.label === choice)), info: () => undefined });
	try {
		await vscode.commands.executeCommand('changeline.forgetGitPasswords');
		assert.ok(offered.includes('$(key) other.example.com'), offered.join(', '));
		assert.equal(await s.context.secrets.get('changeline.gitPassword.git.example.com.me'), undefined, 'the chosen password is forgotten');
		assert.equal(await s.context.secrets.get('changeline.gitPassword.other.example.com.'), 'pw2', 'the other one is kept');
		choice = '$(trash) All Remembered Passwords';
		await vscode.commands.executeCommand('changeline.forgetGitPasswords');
		assert.equal(await s.context.secrets.get('changeline.gitPassword.other.example.com.'), undefined, 'All forgets every remembered password');
		assert.deepEqual(s.context.globalState.get('changeline.gitPasswords'), []);
	} finally {
		restorePick();
	}

	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	const warnings: string[] = [];
	const restore = stubWindow({ warning: (m) => (warnings.push(m), undefined), info: () => undefined });
	api._test.setDialogResponder(() => undefined);
	(globalThis as any).fetch = async (url: string) => {
		const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
		if (url.endsWith('/api/v4/user')) {
			return json({ username: 'tester', name: 'Tester' });
		}
		if (url.includes('/protected_branches')) {
			return json([{ name: 'stable-*' }]);
		}
		return new Response('{}', { status: 404 });
	};
	try {
		await setting('push.protectedBranches', ['release-\\d+']);
		const pushed = await commitFile('prot-re.txt', 'r\n', 'pushed to a release branch');
		await repo.run(['update-ref', 'refs/remotes/protre/release-12', pushed]);
		await vscode.commands.executeCommand('changeline.log.editMessage', { logId: c.id, hash: pushed });
		assert.match(warnings.at(-1) ?? '', /pushed to the protected branch protre\/release-12/, 'a regular expression protects release-12');
		await repo.run(['update-ref', '-d', 'refs/remotes/protre/release-12']);
		await setting('push.protectedBranches', undefined);

		await repo.addRemote('protgl', 'https://gitlab.example.com/acme/proj.git');
		await repo.run(['update-ref', 'refs/remotes/protgl/stable-1', pushed]);
		api._test.hosting.forgetHosting();
		const before = warnings.length;
		await vscode.commands.executeCommand('changeline.log.editMessage', { logId: c.id, hash: pushed });
		assert.equal(warnings.length, before, 'without an account the rules of GitLab are not loaded');
		const account = await api._test.hosting.addAccount('gitlab', 'gitlab.example.com', 'tok');
		api._test.hosting.forgetHosting();
		try {
			await vscode.commands.executeCommand('changeline.log.editMessage', { logId: c.id, hash: pushed });
			assert.match(warnings.at(-1) ?? '', /pushed to the protected branch protgl\/stable-1/, 'the rules of GitLab are loaded for a server with an account');
		} finally {
			await api._test.hosting.removeAccount(account);
		}
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		(globalThis as any).fetch = original.fetch;
		await setting('push.protectedBranches', undefined);
		await repo.run(['update-ref', '-d', 'refs/remotes/protre/release-12']).catch(() => undefined);
		await repo.removeRemote('protgl').catch(() => undefined);
		api._test.hosting.forgetHosting();
		await repo.refresh();
	}
});

test('Rebase dialog with --interactive and --rebase-merges: the todo list of git as text keeps the merges', async () => {
	const repo = mainRepo();
	const original = repo.state.branch!;
	const base = (await repo.revParse('HEAD'))!;
	let todo = '';
	const restore = stubWindow({
		info: (m, items) => (m.startsWith('The commits contain merges') ? ((todo = vscode.window.activeTextEditor?.document.getText() ?? ''), items.find((i) => i === 'Start Rebasing')) : undefined),
		warning: (_m, items) => items.find((i) => i === 'Shelve and Rebase' || i === 'Stash and Rebase'),
	});
	try {
		await repo.run(['checkout', '-q', '-b', 'rm-onto']);
		await commitFile('rm-onto.txt', 'o\n', 'rm onto');
		await repo.run(['checkout', '-q', '-b', 'rm-side', base]);
		await commitFile('rm-side.txt', 's\n', 'rm side');
		await repo.run(['checkout', '-q', '-b', 'rm-feat', base]);
		await commitFile('rm-feat.txt', 'f\n', 'rm feat');
		await repo.run(['merge', '-q', '--no-ff', 'rm-side', '-m', 'rm merge']);
		await commitFile('rm-after.txt', 'a\n', 'rm after');
		await repo.refresh();
		api._test.setDialogResponder((spec) => (spec.title === 'Rebase rm-feat' ? { button: 'ok', values: { onto: 'rm-onto', interactive: true, rebaseMerges: true } } : undefined));
		fs.writeFileSync(path.join(ws, 'rm-feat.txt'), 'local change\n');
		await repo.refresh();
		await vscode.commands.executeCommand('changeline.rebase', repo);
		assert.equal(read('rm-feat.txt'), 'local change\n', 'local changes are put aside and brought back');
		assert.match(todo, /^merge -C [0-9a-f]+ .*rm merge/m, `the todo list of git opens as text: ${todo}`);
		await waitFor(async () => (await repo.run(['merge-base', '--is-ancestor', 'rm-onto', 'HEAD']).then(() => true, () => false)), 'rebased onto rm-onto');
		assert.equal((await repo.getCommit('HEAD~1')).subject, 'rm merge');
		assert.equal((await repo.getCommit('HEAD~1')).parents.length, 2, 'the merge commit is kept');
		assert.ok(!vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'git-rebase-todo')), 'the todo list is closed');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		if (repo.state.operation !== 'none') {
			await repo.run(['rebase', '--abort']).catch(() => undefined);
		}
		await repo.run(['checkout', '-q', '-f', original]);
		await repo.run(['branch', '-D', 'rm-onto', 'rm-side', 'rm-feat']).catch(() => undefined);
		await repo.refresh();
	}
});

test('connection timeout, Pull dialog memory and the VCS operations popup', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const g = globalThis as any;
	const realFetch = g.fetch;
	g.fetch = (_url: string, init?: { signal?: AbortSignal }) =>
		new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
	await setting('hosting.connectionTimeout', 0.3);
	try {
		await assert.rejects(api._test.hosting.addAccount('gitlab', 'slow.example.com', 'tok'), /Connection to slow\.example\.com timed out after 0\.3 seconds/);
	} finally {
		g.fetch = realFetch;
		await setting('hosting.connectionTimeout', undefined);
	}

	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-pull-'));
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('pullremote', bare);
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		await repo.run(['push', '-q', 'pullremote', 'HEAD:refs/heads/pulled']);
		await repo.run(['fetch', '-q', 'pullremote']);
		await repo.refresh();
		api._test.setDialogResponder((spec) => (/^Pull (to|Changes)/.test(spec.title) ? { button: 'ok', values: { remote: 'pullremote', branch: 'pulled', rebase: false, ffonly: true, noff: false, squash: false, nocommit: false, noverify: false } } : undefined));
		await vscode.commands.executeCommand('changeline.pull', repo);
		let shown: any;
		api._test.setDialogResponder((spec) => ((shown = spec), undefined));
		await vscode.commands.executeCommand('changeline.pull', repo);
		const value = (id: string) => shown.fields.find((f: { id: string }) => f.id === id)?.value;
		assert.equal(value('remote'), 'pullremote', 'the remote of the last pull');
		assert.equal(value('branch'), 'pulled', 'the branch of the last pull');
		assert.equal(value('ffonly'), true, 'the options of the last pull');

		let labels: string[] = [];
		const restorePick = stubWindow({ quickPick: (items) => ((labels = items.map((i: { label: string }) => i.label)), undefined) });
		try {
			await vscode.commands.executeCommand('changeline.vcsOperations');
		} finally {
			restorePick();
		}
		for (const l of ['$(repo) Create Snippet...', '$(account) Manage Accounts...']) {
			assert.ok(labels.includes(l), `${l} in ${labels.join(', ')}`);
		}
		assert.ok(!labels.includes('$(cloud-download) Unshallow Repository'), 'Unshallow only for shallow repositories');

		let dialog: vscode.OpenDialogOptions | undefined;
		const w = vscode.window as any;
		const open = w.showOpenDialog;
		w.showOpenDialog = async (o: vscode.OpenDialogOptions) => ((dialog = o), undefined);
		try {
			await vscode.commands.executeCommand('changeline.init');
		} finally {
			w.showOpenDialog = open;
		}
		assert.equal(dialog?.title, 'Select directory for git init', 'Create Git Repository asks for the directory');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await repo.removeRemote('pullremote').catch(() => undefined);
		await repo.refresh();
		await removeTree(bare);
	}
});

test('Worktrees: pull request title and Open Review, Choose Worktree to Open, .worktreeinclude from the dialog, setup script', async () => {
	const repo = mainRepo();
	const view = api._test.worktreesView;
	const s = api._test.services();
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-wt2-'));
	const [one, two, three] = ['one', 'two', 'three'].map((d) => path.join(base, d));
	const original = { prs: s.openPullRequests, show: s.showPullRequest };
	const shown: number[] = [];
	const warnings: string[] = [];
	const cmds = vscode.commands as any;
	const exec = cmds.executeCommand;
	const opened: string[] = [];
	const restore = stubWindow({ warning: (m, items) => (warnings.push(m), items.find((i) => i === 'Create Anyway')), info: (_m, items) => items.find((i) => i === 'Continue') });
	try {
		await repo.run(['branch', 'wt-choose', 'HEAD']);
		await repo.run(['worktree', 'add', '-q', one, 'wt-choose']);
		await repo.run(['worktree', 'add', '-q', '--force', two, 'wt-choose']);
		s.openPullRequests = async () => new Map([['wt-choose', { number: 7, title: 'Choose PR' }]]);
		s.showPullRequest = async (_r, n) => void shown.push(n);
		await vscode.commands.executeCommand('changeline.worktree.refresh');
		const level = async () => {
			const roots = await view.getChildren();
			return roots.some((n) => n.type === 'repo') ? view.getChildren(roots.find((n) => n.type === 'repo' && n.repo === repo)) : roots;
		};
		const node = await waitFor(async () => (await level()).find((n) => n.type === 'worktree' && n.worktree.path === path.normalize(fs.realpathSync.native(one)) && !!n.pr), 'pull request of the worktree loaded');
		const item = view.getTreeItem(node);
		assert.match(String(item.description), /Choose PR/, 'the title of the pull request next to the branch');
		assert.match(String(item.contextValue), /;pr/);
		await vscode.commands.executeCommand('changeline.worktree.openReview', node, [node]);
		assert.deepEqual(shown, [7], 'Open Review shows the pull request');

		cmds.executeCommand = async (id: string, ...rest: unknown[]) => (id === 'vscode.openFolder' ? void opened.push((rest[0] as vscode.Uri).fsPath) : exec.call(cmds, id, ...rest));
		let chooser: string | undefined;
		const restorePick = stubWindow({
			quickPick: (items) => {
				const refItem = items.find((i: { ref?: { shortName: string } }) => i.ref?.shortName === 'wt-choose');
				if (refItem) {
					return refItem;
				}
				const open = items.find((i: { id?: string }) => i.id === 'openWorktree');
				if (open) {
					return open;
				}
				chooser = items.map((i: { description?: string }) => i.description).join(',');
				return items.find((i: { dir?: string }) => i.dir === path.normalize(fs.realpathSync.native(two)));
			},
		});
		try {
			await vscode.commands.executeCommand('changeline.showLog');
			const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
			await vscode.commands.executeCommand('changeline.log.branchesAtCommit', { logId: c.id, hash: await repo.revParse('HEAD') });
		} finally {
			restorePick();
			cmds.executeCommand = exec;
		}
		assert.ok(chooser?.includes(path.basename(one)) && chooser.includes(path.basename(two)), `Choose Worktree to Open lists both worktrees: ${chooser}`);
		assert.deepEqual(opened.map(canon), [canon(two)], 'the chosen worktree opened');

		const script = path.join(base, process.platform === 'win32' ? 'setup.cmd' : 'setup.sh');
		fs.writeFileSync(script, process.platform === 'win32' ? '@echo %~1> setup-ran.txt\r\n@exit /b 3\r\n' : '#!/bin/sh\necho "$1" > setup-ran.txt\nexit 3\n', { mode: 0o755 });
		let round = 0;
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Create Worktree') {
				return undefined;
			}
			round++;
			const extra = spec.extraButtons?.[0];
			if (round === 1) {
				assert.equal(extra?.label, 'Create .worktreeinclude');
				return { button: 'includes', values: { ref: 'wt-choose', createBranch: true, branch: 'wt-three', dir: three, copyIncludes: true, runScript: true, script } };
			}
			assert.equal(extra?.label, 'Edit .worktreeinclude', 'the file exists now');
			assert.equal(spec.fields.find((f) => f.id === 'branch')?.value, 'wt-three', 'the dialog comes back with the values entered before');
			return { button: 'ok', values: { ref: 'wt-choose', createBranch: true, branch: 'wt-three', dir: three, copyIncludes: true, runScript: true, script } };
		});
		await vscode.commands.executeCommand('changeline.worktree.new', { type: 'repo', repo });
		assert.equal(round, 2);
		assert.ok(fs.readFileSync(path.join(ws, '.worktreeinclude'), 'utf8').split('\n').includes('.env.local'), 'suggested patterns');
		assert.equal(fs.readFileSync(path.join(three, 'setup-ran.txt'), 'utf8').trim(), three, 'the script ran in the worktree with its path as argument');
		assert.ok(warnings.some((w) => /The setup script failed with exit code 3\. The worktree was kept\./.test(w)), warnings.join(' | '));
		assert.ok(fs.existsSync(three), 'worktree kept');
	} finally {
		restore();
		cmds.executeCommand = exec;
		s.openPullRequests = original.prs;
		s.showPullRequest = original.show;
		api._test.setDialogResponder(undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		for (const dir of [one, two, three]) {
			await repo.run(['worktree', 'remove', '--force', dir]).catch(() => undefined);
		}
		await repo.run(['branch', '-D', 'wt-choose', 'wt-three']).catch(() => undefined);
		fs.rmSync(path.join(ws, '.worktreeinclude'), { force: true });
		await repo.refresh();
		await removeTree(base);
	}
});

test('branch delete: an unmerged branch is deleted right away, View Commits and Restore in the notification', async () => {
	const repo = mainRepo();
	const original = repo.state.branch!;
	const messages: string[] = [];
	let answer = 'View Commits';
	const restore = stubWindow({ info: (m, items) => (messages.push(m), items.includes(answer) ? answer : undefined), quickPick: (items) => items.find((i: { label: string }) => i.label === 'del-unmerged') });
	try {
		await repo.run(['checkout', '-q', '-b', 'del-unmerged']);
		const lost = await commitFile('del-unmerged.txt', 'x\n', 'only on the deleted branch');
		await repo.run(['checkout', '-q', original]);
		await repo.refresh();
		await vscode.commands.executeCommand('changeline.deleteBranch', repo);
		await repo.refresh();
		assert.ok(!repo.refs.some((r) => r.shortName === 'del-unmerged'), 'deleted without asking');
		assert.ok(messages.includes('Deleted branch del-unmerged. Unmerged commits were discarded.'), messages.join(' | '));
		await waitFor(() => hasTab('Unmerged commits of del-unmerged'), 'View Commits opened the log of the discarded commits');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['branch', 'del-unmerged', lost]);
		await repo.refresh();
		answer = 'Restore';
		await vscode.commands.executeCommand('changeline.deleteBranch', repo);
		await waitFor(async () => (await repo.getRefs()).find((r) => r.shortName === 'del-unmerged')?.hash === lost, 'Restore brings the branch back');
	} finally {
		restore();
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'del-unmerged']).catch(() => undefined);
		await repo.refresh();
	}
});

test('accounts: Generate opens the token page with the scopes of the integration', async () => {
	const { generateTokenUrl } = await import('../../hosting/accounts');
	assert.equal(generateTokenUrl('github', 'github.com'), 'https://github.com/settings/tokens/new?scopes=repo,workflow,gist,read:org,read:user,user:email&description=Changeline');
	assert.equal(generateTokenUrl('github', 'git.example.com'), 'https://git.example.com/settings/tokens/new?scopes=repo,workflow,gist,read:org,read:user,user:email&description=Changeline');
	assert.equal(generateTokenUrl('gitlab', 'gitlab.com'), 'https://gitlab.com/-/user_settings/personal_access_tokens?name=Changeline&scopes=api,read_user');
});

test('status bar: incoming arrow when the remote has commits that are not fetched', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-in-'));
	const other = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-in-clone-'));
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('inremote', bare);
	try {
		await repo.run(['push', '-q', 'inremote', `HEAD:refs/heads/${original}`]);
		await repo.run(['fetch', '-q', 'inremote']);
		await repo.run(['branch', '--set-upstream-to', `inremote/${original}`, original]);
		await repo.refresh();
		await api._test.services().git.exec(other, ['clone', '-q', '-b', original, bare, '.']);
		await api._test.services().git.exec(other, ['-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '--allow-empty', '-m', 'remote only']);
		await api._test.services().git.exec(other, ['push', '-q', 'origin', original]);
		await setting('update.checkIncoming', true);
		const bar = api._test.statusBar;
		await bar.checkIncoming();
		await waitFor(() => / ↓$/.test(bar.text), `incoming arrow in "${bar.text}"`);
		await repo.run(['fetch', '-q', 'inremote']);
		await repo.refresh();
		await waitFor(() => / ↓1$/.test(bar.text), `fetched: the count of incoming commits in "${bar.text}"`);
	} finally {
		await setting('update.checkIncoming', undefined);
		await repo.run(['branch', '--unset-upstream', original]).catch(() => undefined);
		await repo.removeRemote('inremote').catch(() => undefined);
		await repo.refresh();
		await removeTree(bare);
		await removeTree(other);
	}
});

test('Apply Patch: Strip Directory and Set Base Directory for a directory of the patch', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-patch-'));
	fs.mkdirSync(repo.absolutePath('base-target'), { recursive: true });
	await commitFile('base-target/strip.txt', 'one\ntwo\n', 'patch base dir');
	const patch = path.join(dir, 'dirs.patch');
	fs.writeFileSync(patch, 'diff --git a/sub/deeper/strip.txt b/sub/deeper/strip.txt\n--- a/sub/deeper/strip.txt\n+++ b/sub/deeper/strip.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n');
	const w = vscode.window as any;
	const open = w.showOpenDialog;
	const pick = w.showQuickPick;
	const buttons = ['stripDir', 'baseDir', 'ok'];
	const offered: string[][] = [];
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Apply Patch') {
				return undefined;
			}
			offered.push((spec.fields.find((f) => f.id === 'files') as { options: { label: string }[] }).options.map((o) => o.label));
			return { button: buttons.shift()!, values: { files: ['sub/deeper/strip.txt'], strip: '1', directory: '', threeWay: true, index: false } };
		});
		const dirs = ['sub', 'deeper'];
		let picked = 0;
		w.showQuickPick = async (items: any) => {
			const wanted = dirs[picked++];
			return (await items).filter((i: any) => i.dir === wanted);
		};
		w.showOpenDialog = async () => [vscode.Uri.file(repo.absolutePath('base-target'))];
		await vscode.commands.executeCommand('changeline.applyPatch', vscode.Uri.file(patch));
		assert.deepEqual(offered.map((o) => o[0]), ['sub/deeper/strip.txt', 'sub/deeper/strip.txt → deeper/strip.txt', 'sub/deeper/strip.txt → base-target/strip.txt']);
		assert.equal(read('base-target/strip.txt'), 'one\nTWO\n', 'applied to the file below the base directory');
	} finally {
		restore();
		w.showOpenDialog = open;
		w.showQuickPick = pick;
		api._test.setDialogResponder(undefined);
		await repo.run(['checkout', '--', 'base-target/strip.txt']).catch(() => undefined);
		await removeTree(dir);
	}
});

test('Apply Patch: from a .patch file, dropped on Local Changes, Map File to another file', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-patch-'));
	await commitFile('patch-src.txt', 'one\ntwo\n', 'patch source');
	await commitFile('patch-target.txt', 'one\ntwo\n', 'patch target');
	const patch = path.join(dir, 'change.patch');
	fs.writeFileSync(patch, 'diff --git a/patch-src.txt b/patch-src.txt\n--- a/patch-src.txt\n+++ b/patch-src.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n');
	const w = vscode.window as any;
	const open = w.showOpenDialog;
	const labels: string[] = [];
	let round = 0;
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Apply Patch') {
				return undefined;
			}
			round++;
			labels.push(...((spec.fields.find((f) => f.id === 'files') as { options: { label: string }[] }).options.map((o) => o.label)));
			return { button: round === 1 ? 'map' : 'ok', values: { files: ['patch-src.txt'], strip: '1', directory: '', threeWay: true, index: false } };
		});
		w.showOpenDialog = async () => [vscode.Uri.file(repo.absolutePath('patch-target.txt'))];
		await vscode.commands.executeCommand('changeline.applyPatch', vscode.Uri.file(patch));
		assert.equal(round, 2, 'the dialog comes back after Map File');
		assert.ok(labels.includes('patch-src.txt → patch-target.txt'), labels.join(' | '));
		assert.equal(read('patch-target.txt'), 'one\nTWO\n', 'applied to the mapped file');
		assert.equal(read('patch-src.txt'), 'one\ntwo\n', 'the file of the patch is untouched');

		await repo.run(['checkout', '--', 'patch-target.txt']);
		await commitFile('patch-conflict.txt', 'one\ntwo\nthree\n', 'patch conflict base');
		fs.writeFileSync(repo.absolutePath('patch-conflict.txt'), 'one\nTWO\nthree\n');
		const conflictPatch = path.join(dir, 'conflict.patch');
		fs.writeFileSync(conflictPatch, (await repo.run(['diff', '--full-index', '--', 'patch-conflict.txt'])).stdout);
		fs.writeFileSync(repo.absolutePath('patch-conflict.txt'), 'one\n2\nthree\n');
		let previewed = false;
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Apply Patch' || previewed) {
				return undefined;
			}
			previewed = true;
			return { button: 'preview', values: { files: ['patch-conflict.txt'], strip: '1', directory: '', threeWay: true, index: false } };
		});
		await vscode.commands.executeCommand('changeline.applyPatch', vscode.Uri.file(conflictPatch));
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Apply Patch: patch-conflict.txt')), 'Show Diff of a conflicting patch opens the merge window');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['checkout', '--', 'patch-conflict.txt']);
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Apply Patch') {
				return undefined;
			}
			round++;
			return { button: round === 1 ? 'map' : 'ok', values: { files: ['patch-src.txt'], strip: '1', directory: '', threeWay: true, index: false } };
		});
		round = 1;
		const data = new vscode.DataTransfer();
		data.set('text/uri-list', new vscode.DataTransferItem(vscode.Uri.file(patch).toString()));
		await api._test.changesView.handleDrop(undefined, data);
		await waitFor(() => read('patch-src.txt') === 'one\nTWO\n', 'a .patch file dropped on Local Changes is applied');
	} finally {
		restore();
		w.showOpenDialog = open;
		api._test.setDialogResponder(undefined);
		await repo.run(['checkout', '--', 'patch-src.txt', 'patch-target.txt']).catch(() => undefined);
		await repo.refresh();
		await removeTree(dir);
	}
});

test('gutter: hollow markers for staged changes, a different color for whitespace-only modifications', async () => {
	const repo = mainRepo();
	await commitFile('staged-marks.txt', 'one\ntwo\nthree\nfour\n', 'staged marks base');
	await setting('commit.useStagingArea', true);
	try {
		fs.writeFileSync(repo.absolutePath('staged-marks.txt'), 'one\nTWO\nthree\nfour\nfive\n');
		await repo.stage(['staged-marks.txt']);
		fs.writeFileSync(repo.absolutePath('staged-marks.txt'), 'zero\none\nTWO\nthree\nfour\nfive\n');
		await repo.refresh();
		const editor = await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('staged-marks.txt')));
		const marks = await api._test.stagedMarkers.render(editor);
		assert.deepEqual(marks, { added: [5], modified: [2], deleted: [] }, 'staged lines in the coordinates of the editor');
		await vscode.commands.executeCommand('changeline.stagedMarkers.unstage', editor.document.uri.toString(), 2);
		assert.equal((await repo.getContent('', 'staged-marks.txt')).toString(), 'one\ntwo\nthree\nfour\nfive\n', 'Unstage on the hollow marker: only the staged change of the line left the index');
		assert.deepEqual(await api._test.stagedMarkers.render(editor), { added: [5], modified: [], deleted: [] });
		await setting('commit.useStagingArea', false);
		assert.deepEqual(await api._test.stagedMarkers.render(editor), { added: [], modified: [], deleted: [] }, 'no hollow markers without the staging area');
		await repo.run(['reset', '-q', '--', 'staged-marks.txt']);
		fs.writeFileSync(repo.absolutePath('staged-marks.txt'), 'one\n  two\nTHREE\nfour\n');
		await repo.refresh();
		await waitFor(() => editor.document.getText() === 'one\n  two\nTHREE\nfour\n', 'editor reloaded');
		assert.deepEqual(await api._test.stagedMarkers.renderWhitespace(editor), [], 'off by default');
		await setting('gutter.whitespaceOnlyColor', true);
		assert.deepEqual(await api._test.stagedMarkers.renderWhitespace(editor), [1], 'the line with a whitespace-only modification');
	} finally {
		await setting('commit.useStagingArea', undefined);
		await setting('gutter.whitespaceOnlyColor', undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['reset', '-q', '--', 'staged-marks.txt']);
		await repo.run(['checkout', '--', 'staged-marks.txt']);
		await repo.refresh();
	}
});

test('code author above or on the right, files changed in the last days, annotations on open', async () => {
	const repo = mainRepo();
	await commitFile('author-vision.txt', 'function a() {\n  return 1;\n}\n', 'code author base');
	const name = (await repo.getConfig('user.name'))!;
	const reg = vscode.languages.registerDocumentSymbolProvider({ pattern: '**/author-vision.txt' }, { provideDocumentSymbols: () => [new vscode.DocumentSymbol('a', '', vscode.SymbolKind.Function, new vscode.Range(0, 0, 2, 1), new vscode.Range(0, 9, 0, 10))] });
	const uri = vscode.Uri.file(repo.absolutePath('author-vision.txt'));
	try {
		const editor = await vscode.window.showTextDocument(uri);
		await waitFor(async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri))?.some((l) => l.command?.title === `$(account) ${name}`), 'code author lens above the declaration');
		await setting('codeVision.authorPosition', 'right');
		assert.ok(!(await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri))?.some((l) => l.command?.title.includes(name)), 'no lens when the hint is on the right');
		const right = await api._test.codeAuthor.renderRight(editor);
		assert.equal(right.length, 1);
		assert.equal(right[0].renderOptions?.after?.contentText, name);
		assert.equal(right[0].range.start.line, 0);

		const deco = api._test.decorations;
		await setting('decorations.recentDays', 3);
		await deco.updateRecent();
		assert.ok(deco.isRecent(uri.fsPath), 'committed just now');
		assert.equal((deco.provideFileDecoration(uri)?.color as unknown as { id: string } | undefined)?.id, 'changeline.recentlyChangedForeground');
		await setting('decorations.recentDays', undefined);
		await deco.updateRecent();
		assert.ok(!deco.isRecent(uri.fsPath));

		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await setting('annotate.onOpen', true);
		await vscode.window.showTextDocument(uri);
		await waitFor(() => api._test.blame.isActive(uri), 'annotated when opened');
	} finally {
		reg.dispose();
		await setting('codeVision.authorPosition', undefined);
		await setting('decorations.recentDays', undefined);
		await setting('annotate.onOpen', undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('Explorer folders: immediate changed children and changed descendants get their own colors', async () => {
	const repo = mainRepo();
	const deco = api._test.decorations;
	const colorOf = (rel: string) => (deco.provideFileDecoration(vscode.Uri.file(repo.absolutePath(rel)))?.color as unknown as { id: string } | undefined)?.id;
	fs.mkdirSync(repo.absolutePath('deco-dir/inner'), { recursive: true });
	await commitFile('deco-dir/inner/deep.txt', 'x\n', 'deco dir');
	fs.writeFileSync(repo.absolutePath('deco-dir/inner/deep.txt'), 'changed\n');
	await repo.refresh();
	await setting('decorations.explorer', true);
	await setting('decorations.highlightDirectories', true);
	try {
		await waitFor(() => colorOf('deco-dir/inner') === 'changeline.immediateChangedChildrenForeground', 'the folder of the changed file');
		assert.equal(colorOf('deco-dir'), 'changeline.changedDescendantsForeground', 'a folder with the change further below');
		assert.equal(colorOf('deco-dir/inner/deep.txt'), 'changeline.modifiedForeground');
		await setting('decorations.highlightDirectories', undefined);
		await waitFor(() => colorOf('deco-dir/inner') === undefined, 'no folder colors without the setting');
	} finally {
		await setting('decorations.explorer', undefined);
		await setting('decorations.highlightDirectories', undefined);
		await repo.run(['checkout', '--', 'deco-dir/inner/deep.txt']);
		await repo.refresh();
	}
});

test('Shelve Changes dialog: changelist selector, Group by Directory, Revert, Show Differences and Refresh', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	await commitFile('shelve-a.txt', 'a\n', 'shelve a');
	await commitFile('shelve-b.txt', 'b\n', 'shelve b');
	await commitFile('shelve-c.txt', 'c\n', 'shelve c');
	await commitFile('shelve-d.txt', 'd\n', 'shelve d');
	fs.writeFileSync(repo.absolutePath('shelve-a.txt'), 'a changed\n');
	fs.writeFileSync(repo.absolutePath('shelve-b.txt'), 'b changed\n');
	fs.writeFileSync(repo.absolutePath('shelve-c.txt'), 'c changed\n');
	await repo.refresh();
	const other = cl.create('Shelve other');
	cl.move([repo.absolutePath('shelve-b.txt'), repo.absolutePath('shelve-c.txt')], other.id);
	const view = api._test.changesView;
	await waitFor(() => view.groups.some((g) => g.listId === other.id && g.files.length === 2), 'second changelist with its files');
	const rounds: string[] = [];
	let changelists: string[] = [];
	let grouped = false;
	let refreshed = false;
	let statuses = false;
	const restore = stubWindow({ info: () => undefined, warning: (_m, items) => items.find((i) => i === 'Revert') });
	try {
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Shelve Changes') {
				return undefined;
			}
			const select = spec.fields.find((f) => f.id === 'changelist') as { options: { value: string; label: string }[] } | undefined;
			changelists = select?.options.map((o) => o.label) ?? [];
			const gi = select ? select.options.findIndex((o) => o.value === other.id) : -1;
			const files = spec.fields.find((f) => f.id === `files${gi}`) as { options: { value: string; label: string; group?: string }[] };
			const value = (name: string) => files.options.find((o) => o.label.endsWith(name))!.value;
			const button = ['group', 'revert', 'diff', 'refresh', 'ok'][rounds.length];
			if (rounds.length === 1) {
				grouped = files.options.every((o) => o.group === '' && !o.label.includes('/'));
				statuses = (files.options as { status?: string }[]).every((o) => o.status === 'M');
			}
			if (button === 'refresh') {
				fs.writeFileSync(repo.absolutePath('shelve-d.txt'), 'd changed\n');
				cl.move([repo.absolutePath('shelve-d.txt')], other.id);
			}
			if (button === 'ok') {
				refreshed = files.options.some((o) => o.label.endsWith('shelve-d.txt'));
			}
			rounds.push(button);
			return { button, values: { name: 'From other', changelist: other.id, [`files${gi}`]: [value(button === 'revert' ? 'shelve-c.txt' : 'shelve-b.txt')], keep: false } };
		});
		await vscode.commands.executeCommand('changeline.changes.shelve', view.groups.find((g) => g.listId === cl.active.id)!);
		assert.deepEqual(rounds, ['group', 'revert', 'diff', 'refresh', 'ok']);
		assert.ok(grouped, 'files grouped by directory');
		assert.ok(statuses, 'the files carry their status for the summary');
		assert.ok(refreshed, 'Refresh lists a file changed while the dialog was open');
		assert.ok(changelists.includes('Shelve other') && changelists.length >= 2, changelists.join(', '));
		assert.equal(read('shelve-c.txt'), 'c\n', 'Revert rolled back the file');
		await waitFor(() => api._test.diffPanel(), 'Show Differences opened the diff');
		const shelved = (await api._test.services().shelf.list()).find((l) => l.name === 'From other');
		assert.ok(shelved, 'shelved');
		assert.deepEqual(shelved!.repos.flatMap((r) => r.files.map((f) => f.path)), ['shelve-b.txt'], 'the files of the chosen changelist');
		assert.equal(read('shelve-b.txt'), 'b\n');
		assert.equal(read('shelve-a.txt'), 'a changed\n', 'the other changelist stays');
		await api._test.services().shelf.delete(shelved!);
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.run(['checkout', '--', 'shelve-a.txt', 'shelve-b.txt', 'shelve-c.txt', 'shelve-d.txt']).catch(() => undefined);
		cl.remove(other.id);
		await repo.refresh();
	}
});

test('Shelve base revisions: Unshelve merges with local changes when the commit of the shelf is gone', async () => {
	const repo = mainRepo();
	const s = api._test.services();
	await commitFile('shelf-base.txt', 'a\nb\nc\nd\ne\n', 'shelf base');
	fs.writeFileSync(repo.absolutePath('shelf-base.txt'), 'A\nb\nc\nd\ne\n');
	await repo.refresh();
	const cfg = vscode.workspace.getConfiguration('changeline');
	await cfg.update('shelf.shelveBaseRevisions', true, vscode.ConfigurationTarget.Global);
	let list: Awaited<ReturnType<typeof s.shelf.shelve>> | undefined;
	try {
		const change = repo.state.changes.find((c) => c.path === 'shelf-base.txt')!;
		list = await s.shelf.shelve('with base revisions', [{ repo, change }]);
		assert.equal(read('shelf-base.txt'), 'a\nb\nc\nd\ne\n');
		list.repos[0].base = 'f'.repeat(40);
		fs.writeFileSync(repo.absolutePath('shelf-base.txt'), 'a\nb\nc\nd\nE\n');
		const result = await s.shelf.unshelve(list, (root) => s.repos.getByRoot(root));
		assert.equal(result.conflicts.length, 0, 'the stored base revision allows the merge');
		assert.equal(read('shelf-base.txt'), 'A\nb\nc\nd\nE\n');
	} finally {
		await cfg.update('shelf.shelveBaseRevisions', undefined, vscode.ConfigurationTarget.Global);
		await repo.run(['checkout', '--', 'shelf-base.txt']);
		if (list) {
			await s.shelf.delete(list);
		}
		await repo.refresh();
	}
});

test('New Changelist moves the selected changes with changelists.moveChangesOnCreate', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	await commitFile('move-on-create.txt', 'x\n', 'move on create');
	fs.writeFileSync(repo.absolutePath('move-on-create.txt'), 'x changed\n');
	await repo.refresh();
	const view = api._test.changesView;
	const file = await waitFor(() => view.allFiles().find((f) => f.change.path === 'move-on-create.txt'), 'file listed');
	const cfg = vscode.workspace.getConfiguration('changeline');
	const names = ['Created empty', 'Created with the selection', 'Created with an unversioned file'];
	api._test.setDialogResponder((spec) => (spec.title === 'New Changelist' ? { button: 'ok', values: { name: names.shift()!, comment: '', active: false, trackContext: false } } : undefined));
	const unversionedAbs = repo.absolutePath('move-on-create-new.txt');
	try {
		await vscode.commands.executeCommand('changeline.changes.newChangelist', file, [file]);
		assert.equal(cl.listOf(repo.absolutePath('move-on-create.txt')).id, cl.active.id, 'off by default: the file stays');
		await cfg.update('changelists.moveChangesOnCreate', true, vscode.ConfigurationTarget.Global);
		await vscode.commands.executeCommand('changeline.changes.newChangelist', file, [file]);
		assert.equal(cl.listOf(repo.absolutePath('move-on-create.txt')).name, 'Created with the selection');
		fs.writeFileSync(unversionedAbs, 'new\n');
		await repo.refresh();
		const unversioned = await waitFor(() => view.allFiles().find((f) => f.abs === unversionedAbs && f.group === 'unversioned'), 'unversioned file listed');
		const tracked = await waitFor(() => view.allFiles().find((f) => f.change.path === 'move-on-create.txt'), 'file listed');
		await vscode.commands.executeCommand('changeline.changes.newChangelist', tracked, [tracked, unversioned]);
		await repo.refresh();
		assert.ok(repo.state.changes.some((c) => c.path === 'move-on-create-new.txt' && c.status === 'A'), 'the unversioned file was added');
		assert.equal(cl.listOf(unversionedAbs).name, 'Created with an unversioned file', 'and moved with the modified file');
		assert.equal(cl.listOf(repo.absolutePath('move-on-create.txt')).name, 'Created with an unversioned file');
		const menu = (vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.menus['view/item/context'] as { command: string; when: string }[]).filter((m) => m.command === 'changeline.changes.newChangelist');
		assert.ok(menu.some((m) => m.when.includes('^changeline:(file|dir)')), 'New Changelist is in the context menu of files');
	} finally {
		api._test.setDialogResponder(undefined);
		await cfg.update('changelists.moveChangesOnCreate', undefined, vscode.ConfigurationTarget.Global);
		await repo.run(['checkout', '--', 'move-on-create.txt']);
		await repo.run(['rm', '-q', '--cached', '--ignore-unmatch', 'move-on-create-new.txt']).catch(() => undefined);
		fs.rmSync(unversionedAbs, { force: true });
		for (const name of ['Created empty', 'Created with the selection', 'Created with an unversioned file']) {
			const l = cl.findByName(name);
			if (l) {
				cl.remove(l.id);
			}
		}
		await repo.refresh();
	}
});

test('Toggle commit controls: checkboxes appear with Commit and go away after the commit', async () => {
	const repo = mainRepo();
	const view = api._test.changesView;
	await commitFile('toggle-controls.txt', 'x\n', 'toggle controls base');
	fs.writeFileSync(repo.absolutePath('toggle-controls.txt'), 'x changed\n');
	await repo.refresh();
	const file = await waitFor(() => view.allFiles().find((f) => f.change.path === 'toggle-controls.txt'), 'file listed');
	const cfg = vscode.workspace.getConfiguration('changeline');
	await cfg.update('commit.toggleControls', true, vscode.ConfigurationTarget.Global);
	try {
		assert.equal(view.getTreeItem(file).checkboxState, undefined, 'no checkboxes before Commit');
		await vscode.commands.executeCommand('changeline.commit');
		assert.notEqual(view.getTreeItem(file).checkboxState, undefined, 'Commit shows the checkboxes');
		api._test.services().changelists.includeOnly([file.abs]);
		assert.equal(await api._test.commit.commit({ message: 'toggle controls', amend: false, push: false, options: api._test.commit.options }), true);
		assert.equal(view.commitControlsShown, false, 'hidden again after the commit');
	} finally {
		await cfg.update('commit.toggleControls', undefined, vscode.ConfigurationTarget.Global);
		view.setCommitControls(false);
	}
	assert.equal(view.commitControlsShown, true, 'always shown without the setting');
});

test('changelists with Track context bring back their editors and breakpoints', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	const ctx = api._test.changelistContext;
	const original = cl.active.id;
	const labels = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => t.label)).sort();
	const a = cl.create('Context A', undefined, false, true);
	const b = cl.create('Context B', undefined, false, true);
	vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
	try {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		cl.setActive(a.id);
		await ctx.settled();
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('a.txt')), { preview: false });
		vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(repo.absolutePath('a.txt')), new vscode.Position(0, 0)))]);
		cl.setActive(b.id);
		await ctx.settled();
		assert.deepEqual(labels(), ['a.txt'], 'a changelist without a saved context keeps the editors');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('b.txt')), { preview: false });
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		cl.setActive(a.id);
		await ctx.settled();
		await waitFor(() => JSON.stringify(labels()) === JSON.stringify(['a.txt']), `editors of Context A back: ${labels()}`);
		await waitFor(() => vscode.debug.breakpoints.length === 1, 'breakpoint of Context A back');
		cl.setActive(b.id);
		await ctx.settled();
		await waitFor(() => JSON.stringify(labels()) === JSON.stringify(['b.txt']), `editors of Context B back: ${labels()}`);
		await waitFor(() => vscode.debug.breakpoints.length === 0, 'Context B has no breakpoints');
	} finally {
		cl.setActive(original);
		await ctx.settled();
		cl.remove(a.id);
		cl.remove(b.id);
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('difftool / mergetool links, external tools per file type with trusted exit code, commit lines highlighted on hover', async () => {
	const repo = mainRepo();
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-tool-'));
	const [left, right, base, out] = ['left.txt', 'right.txt', 'base.txt', 'out.txt'].map((n) => path.join(dir, n));
	fs.writeFileSync(left, 'one\nleft\n');
	fs.writeFileSync(right, 'one\nright\n');
	fs.writeFileSync(base, 'one\nbase\n');
	try {
		await api._test.handleToolUri(vscode.Uri.parse(`vscode://marlonlange.changeline/diff?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`));
		const linked = await waitFor(() => api._test.diffPanel(), 'diff of the two files from the difftool link');
		const shown = (await linked.request('ready')) as { left: string; right: string };
		assert.deepEqual([shown.left, shown.right], ['one\nleft\n', 'one\nright\n']);
		void api._test.handleToolUri(vscode.Uri.parse(`vscode://marlonlange.changeline/merge?base=${encodeURIComponent(base)}&local=${encodeURIComponent(left)}&remote=${encodeURIComponent(right)}&output=${encodeURIComponent(out)}`));
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Merge: out.txt')), 'merge window from the mergetool link');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		const tools = await import('../../externalTools');
		await setting('externalMerge.tools', [{ pattern: '*.md;*.txt', command: 'cp $LEFT $OUTPUT' }]);
		await setting('externalMerge.trustExitCode', true);
		assert.equal(tools.toolFor('externalMerge', 'notes.txt'), 'cp $LEFT $OUTPUT');
		assert.equal(tools.toolFor('externalMerge', 'image.png'), '');
		assert.equal(await tools.runExternalMerge('notes.txt', 'b', 'from the tool', 'r'), 'from the tool', 'exit code 0 resolves without asking');
		await setting('externalMerge.tools', [{ pattern: '*.txt', command: 'false' }]);
		const restore = stubWindow({ warning: () => undefined });
		try {
			assert.equal(await tools.runExternalMerge('notes.txt', 'b', 'l', 'r'), undefined, 'a failing tool leaves the file unresolved');
		} finally {
			restore();
		}

		await commitFile('hover-blame.txt', 'a\nb\n', 'hover one');
		fs.writeFileSync(repo.absolutePath('hover-blame.txt'), 'a\nb\nc\nd\n');
		await repo.stage(['hover-blame.txt']);
		await repo.commit({ message: 'hover two' });
		const editor = await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('hover-blame.txt')));
		await vscode.commands.executeCommand('changeline.annotate', editor.document.uri);
		await waitFor(() => api._test.blame.isActive(editor.document.uri), 'annotated');
		api._test.blame.highlightCommitAt(editor.document, 0);
		assert.deepEqual(api._test.blame.lastHighlight, [0, 1], 'the lines of the first commit');
		api._test.blame.highlightCommitAt(editor.document, 3);
		assert.deepEqual(api._test.blame.lastHighlight, [2, 3], 'the lines of the second commit');
	} finally {
		await setting('externalMerge.tools', undefined);
		await setting('externalMerge.trustExitCode', undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(dir);
	}
});

test('Create Pull Request: another head branch, reviewers and assignees picked from the project members (network stubbed)', async () => {
	const repo = mainRepo();
	const s = api._test.services();
	const os = await import('os');
	const g = globalThis as any;
	const realFetch = g.fetch;
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-prc-'));
	const posted: { url: string; body: any }[] = [];
	const original = repo.state.branch!;
	await repo.run(['init', '--bare', '-q', bare]);
	await repo.addRemote('upstream', 'https://github.com/acme/site.git');
	await repo.addRemote('fork', bare);
	await api._test.globalState.setGlobalValue('changeline.accounts', [{ kind: 'github', host: 'github.com', login: 'me' }]);
	await s.context.secrets.store('changeline.token.github.github.com.me', 'tok');
	g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
		const u = String(url);
		const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) });
		if ((init?.method ?? 'GET') !== 'GET') {
			posted.push({ url: u, body: init?.body ? JSON.parse(init.body) : undefined });
			return json(u.endsWith('/pulls') ? { number: 42, title: 'T', state: 'open', html_url: 'https://github.com/acme/site/pull/42', user: { login: 'me' }, head: { ref: 'pr-head', sha: 'x' }, base: { ref: 'main', sha: 'y' }, labels: [] } : {});
		}
		if (u.includes('/assignees')) {
			return json([{ login: 'lea' }, { login: 'jonas' }]);
		}
		return json([]);
	};
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	let fields: string[] = [];
	try {
		api._test.hosting.forgetHosting();
		await repo.run(['branch', 'pr-head', 'HEAD']);
		await repo.refresh();
		api._test.setDialogResponder((spec) => {
			if (!/^Create Pull Request/.test(spec.title)) {
				return undefined;
			}
			fields = spec.fields.map((f) => `${f.id}:${f.type}`);
			return { button: 'ok', values: { base: 'main', head: 'pr-head', pushRemote: 'fork', title: 'From another branch', body: '', reviewers: ['lea'], assignees: ['jonas'], labels: [], draft: false } };
		});
		await vscode.commands.executeCommand('changeline.pullRequests.create', repo);
		await waitFor(() => posted.some((p) => p.url.endsWith('/pulls')), 'pull request created');
		assert.ok(fields.includes('head:combo') && fields.includes('reviewers:checklist') && fields.includes('assignees:checklist'), fields.join(', '));
		const created = posted.find((p) => p.url.endsWith('/pulls'))!;
		assert.match(created.body.head, /:pr-head$/, 'the chosen head branch, from the fork');
		assert.deepEqual(posted.find((p) => p.url.endsWith('/requested_reviewers'))?.body, { reviewers: ['lea'] });
		assert.deepEqual(posted.find((p) => p.url.endsWith('/assignees'))?.body, { assignees: ['jonas'] });
		assert.ok((await api._test.services().git.exec(bare, ['rev-parse', '--verify', 'refs/heads/pr-head']).catch(() => undefined))?.stdout.trim(), 'the chosen branch was pushed');
	} finally {
		restore();
		g.fetch = realFetch;
		api._test.setDialogResponder(undefined);
		await api._test.globalState.setGlobalValue('changeline.accounts', undefined);
		await s.context.secrets.delete('changeline.token.github.github.com.me');
		await repo.removeRemote('upstream').catch(() => undefined);
		await repo.removeRemote('fork').catch(() => undefined);
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'pr-head']).catch(() => undefined);
		api._test.hosting.forgetHosting();
		await repo.refresh();
		await removeTree(bare);
	}
});

/** A hosting server on 127.0.0.1: Git over HTTP (with push) for the bare repositories below `root`, `api` for every other path (undefined answers 404). */
async function hostingServer(root: string, api: (method: string, url: URL, body: any) => unknown): Promise<{ port: number; close: () => void }> {
	const http = await import('http');
	const cp = await import('child_process');
	const server = http.createServer((req, res) => {
		const url = new URL(req.url!, 'http://x');
		const chunks: Buffer[] = [];
		req.on('data', (d: Buffer) => chunks.push(d));
		req.on('end', () => {
			const raw = Buffer.concat(chunks);
			if (/\.git(\/|$)/.test(url.pathname)) {
				const env = { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: 'e2e', REQUEST_METHOD: req.method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), CONTENT_TYPE: req.headers['content-type'] ?? '', CONTENT_LENGTH: String(raw.length), HTTP_CONTENT_ENCODING: (req.headers['content-encoding'] as string) ?? '', GIT_PROTOCOL: (req.headers['git-protocol'] as string) ?? '' };
				const child = cp.spawn('git', ['http-backend'], { env });
				child.stdin.end(raw);
				const out: Buffer[] = [];
				child.stdout.on('data', (d: Buffer) => out.push(d));
				child.on('close', () => {
					const buf = Buffer.concat(out);
					const sep = buf.indexOf('\r\n\r\n');
					const headers: Record<string, string> = {};
					let status = 200;
					for (const line of buf.subarray(0, sep).toString().split('\r\n')) {
						const i = line.indexOf(':');
						if (line.slice(0, i).toLowerCase() === 'status') {
							status = parseInt(line.slice(i + 1), 10);
						} else if (i > 0) {
							headers[line.slice(0, i)] = line.slice(i + 1).trim();
						}
					}
					res.writeHead(status, headers);
					res.end(buf.subarray(sep + 4));
				});
				return;
			}
			let body: any;
			try {
				body = raw.length ? JSON.parse(raw.toString()) : undefined;
			} catch {
				body = undefined;
			}
			const answer = api(req.method!, url, body);
			res.writeHead(answer === undefined ? 404 : 200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(answer ?? { message: '404 Not Found' }));
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	return { port: (server.address() as { port: number }).port, close: () => server.close() };
}

test('merge requests: base repository choice, offer after a push, delete and restore the head branch, Open in Worktree (GitLab API mock + git server)', async () => {
	const cp = await import('child_process');
	const os = await import('os');
	const s = api._test.services();
	const repo = mainRepo();
	const view = api._test.pullRequests as any;
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-glhost-'));
	const up = path.join(root, 'group', 'project.git');
	const fork = path.join(root, 'me', 'project.git');
	for (const b of [up, fork]) {
		fs.mkdirSync(b, { recursive: true });
		cp.execFileSync('git', ['init', '-q', '--bare', b]);
		cp.execFileSync('git', ['--git-dir', b, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
	}
	const bareHas = (b: string, ref: string) => {
		try {
			cp.execFileSync('git', ['--git-dir', b, 'rev-parse', '--verify', '-q', ref], { stdio: 'pipe' });
			return true;
		} catch {
			return false;
		}
	};
	const head = (await repo.revParse('HEAD'))!;
	await repo.run(['push', '-q', up, 'HEAD:refs/heads/main', `${head}:refs/merge-requests/3/head`]);
	await repo.run(['push', '-q', fork, 'HEAD:refs/heads/main', 'HEAD:refs/heads/dev']);
	const mr = (iid: number, branch: string, state: string) => ({ iid, title: `MR ${iid}`, state, author: { username: 'rev' }, created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z', web_url: `http://x/${iid}`, source_branch: branch, target_branch: 'main', sha: head, labels: [], description: '', diff_refs: { base_sha: head, start_sha: head, head_sha: head } });
	const created: any[] = [];
	const server = await hostingServer(root, (method, url, body) => {
		const p = url.pathname;
		if (method === 'POST' && p === '/api/v4/projects/me%2Fproject/merge_requests') {
			created.push(body);
			return mr(7, body.source_branch, 'opened');
		}
		const branch = /^\/api\/v4\/projects\/group%2Fproject\/repository\/branches\/(.+)$/.exec(p);
		if (branch) {
			return bareHas(up, `refs/heads/${decodeURIComponent(branch[1])}`) ? { name: decodeURIComponent(branch[1]) } : undefined;
		}
		const routes: Record<string, unknown> = {
			'/api/v4/projects/group%2Fproject/merge_requests': url.searchParams.get('source_branch') === 'has-mr' ? [mr(5, 'has-mr', 'opened')] : [],
			'/api/v4/projects/group%2Fproject/merge_requests/3': mr(3, 'gone-branch', 'merged'),
			'/api/v4/projects/group%2Fproject/merge_requests/3/commits': [],
			'/api/v4/projects/group%2Fproject/merge_requests/3/changes': { changes: [] },
			'/api/v4/projects/group%2Fproject/merge_requests/3/notes': [],
			'/api/v4/projects/group%2Fproject/merge_requests/3/approvals': { approved_by: [] },
			'/api/v4/projects/group%2Fproject/merge_requests/3/discussions': [],
			'/api/v4/projects/group%2Fproject/merge_requests/3/reviewers': [],
			'/api/v4/projects/group%2Fproject/members/all': [],
			'/api/v4/projects/group%2Fproject/labels': [],
			'/api/v4/user': { username: 'me' },
		};
		return method === 'GET' ? routes[p] : undefined;
	});
	const original = { root: view.repoRoot, show: s.showPullRequest };
	const cmds = vscode.commands as any;
	const exec = cmds.executeCommand;
	const infos: string[] = [];
	let answer: (message: string, items: string[]) => string | undefined = () => undefined;
	const restore = stubWindow({ info: (m, items) => (infos.push(m), answer(m, items)), warning: () => undefined });
	try {
		await setting('gitlab.hosts', ['127.0.0.1']);
		await s.context.secrets.store('changeline.token.gitlab.127.0.0.1', 'e2e-token');
		await repo.addRemote('upstream', `http://127.0.0.1:${server.port}/group/project.git`);
		await repo.addRemote('glfork', `http://127.0.0.1:${server.port}/me/project.git`);
		await repo.run(['branch', 'gone-branch', head]);
		await repo.run(['push', '-q', '-u', 'upstream', 'gone-branch']);
		await repo.fetch('upstream');
		await repo.fetch('glfork');
		await repo.getRefs();
		api._test.hosting.forgetHosting();
		view.repoRoot = repo.root;
		view.details.clear();

		const offer = (branch: string) => api._test.requestOffer(repo, { remote: 'upstream', source: 'HEAD', remoteBranch: branch });
		const view5 = await offer('has-mr');
		assert.equal(view5?.label, 'View Merge Request', 'a pushed branch with an open request');
		assert.equal((await offer('gone-branch'))?.label, 'Create Merge Request...', 'a branch that already existed on the remote, without a request');
		assert.equal(await offer('main'), undefined, 'nothing for the default branch');
		const shown: number[] = [];
		s.showPullRequest = async (_r, n) => void shown.push(n);
		await view5!.run();
		assert.deepEqual(shown, [5], 'View Merge Request shows the request');

		await repo.run(['branch', 'mr-feature', head]);
		let fields: any[] = [];
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Create Merge Request') {
				return undefined;
			}
			fields = spec.fields;
			return { button: 'ok', values: { baseRemote: 'glfork', 'base:upstream': 'main', 'base:glfork': 'dev', head: 'mr-feature', pushRemote: 'glfork', title: 'Into the fork', body: '', reviewers: '', assignees: '', draft: false, squash: false, removeSource: false } };
		});
		await vscode.commands.executeCommand('changeline.pullRequests.create', repo);
		const options = (id: string) => (fields.find((f) => f.id === id)?.options ?? []).map((o: { value: string }) => o.value);
		assert.deepEqual(options('baseRemote'), ['upstream', 'glfork'], 'the remotes on the server are the base repositories');
		assert.ok(options('base:glfork').includes('dev') && !options('base:upstream').includes('dev'), 'base branches of each remote');
		assert.equal(fields.find((f) => f.id === 'base:glfork')?.visibleWhen, 'baseRemote=glfork');
		assert.deepEqual([created[0]?.target_branch, created[0]?.source_branch, created[0]?.target_project_id], ['dev', 'mr-feature', undefined], 'created in the chosen base repository');
		assert.ok(bareHas(fork, 'refs/heads/mr-feature'), 'the head branch was pushed');

		answer = (m, items) => (m === 'Deleted branch gone-branch.' ? items.find((i) => i === 'Restore') : undefined);
		await view.deleteHeadBranch(3, false);
		await waitFor(() => infos.includes('Restored branch gone-branch.'), 'Restore after Delete Branch');
		assert.ok(bareHas(up, 'refs/heads/gone-branch'), 'the branch is back on the remote');
		await repo.getRefs();
		assert.equal(repo.refs.find((r) => r.type === 'head' && r.shortName === 'gone-branch')?.upstream, 'upstream/gone-branch', 'the deleted local branch is back with its upstream');

		answer = () => undefined;
		await view.deleteHeadBranch(3, false);
		assert.ok(!bareHas(up, 'refs/heads/gone-branch'), 'deleted on the remote');
		assert.equal((await view.loadDetails(3)).headBranchExists, false, 'the details know the head branch is gone');
		await view.restoreHeadBranch(3);
		assert.ok(bareHas(up, 'refs/heads/gone-branch'), 'Restore Branch from the details');
		await repo.getRefs();
		assert.ok(!repo.refs.some((r) => r.type === 'head' && r.shortName === 'gone-branch'), 'no local branch without one deleted before');
		assert.equal((await view.loadDetails(3)).headBranchExists, true);

		const opened: string[] = [];
		cmds.executeCommand = async (id: string, ...rest: any[]) => (id === 'vscode.openFolder' ? void opened.push(rest[0].fsPath) : exec.call(cmds, id, ...rest));
		fs.writeFileSync(repo.absolutePath('.worktreeinclude'), '.env.pr\n');
		fs.writeFileSync(repo.absolutePath('.env.pr'), 'SECRET=1\n');
		const setupScript = path.join(root, 'setup.sh');
		fs.writeFileSync(setupScript, '#!/bin/sh\ntouch "$1/setup-ran"\n', { mode: 0o755 });
		await setting('worktrees.setupScript', setupScript);
		await view.openInWorktree(3);
		const wt = (await repo.listWorktrees()).find((w) => w.branch === 'pr/3-gone-branch');
		assert.ok(wt, 'worktree of the request');
		assert.ok(!fs.existsSync(path.join(wt!.path, '.env.pr')), 'no files of .worktreeinclude copied for a request');
		assert.ok(!fs.existsSync(path.join(wt!.path, 'setup-ran')), 'no setup script run for a request');
		assert.equal(path.dirname(wt!.path), path.join(fs.realpathSync.native(os.tmpdir()), 'changeline-worktrees'), 'in the temp directory');
		assert.deepEqual(opened.map(canon), [canon(wt!.path)], 'opened in a new window');
		await api._test.globalState.globalValueSettled('changeline.pullRequests.openOnStart');
		assert.deepEqual(s.context.globalState.get('changeline.pullRequests.openOnStart'), { path: wt!.path, number: 3 });
		const wtRepo = (await s.repos.openRepository(wt!.path))!;
		const reviews: [string, number, boolean][] = [];
		view.showReview = async (r: { root: string }, n: number, composer: boolean) => void reviews.push([r.root, n, composer]);
		await view.openPendingReview();
		assert.deepEqual(reviews, [[wtRepo.root, 3, false]], 'the new window shows the request');
		await api._test.globalState.globalValueSettled('changeline.pullRequests.openOnStart');
		assert.equal(s.context.globalState.get('changeline.pullRequests.openOnStart'), undefined, 'the pending review is consumed (also after the echo of the earlier write)');
	} finally {
		restore();
		cmds.executeCommand = exec;
		delete view.showReview;
		view.repoRoot = original.root;
		s.showPullRequest = original.show;
		api._test.setDialogResponder(undefined);
		await s.context.globalState.update('changeline.pullRequests.openOnStart', undefined);
		await setting('worktrees.setupScript', undefined);
		fs.rmSync(repo.absolutePath('.worktreeinclude'), { force: true });
		fs.rmSync(repo.absolutePath('.env.pr'), { force: true });
		for (const w of await repo.listWorktrees()) {
			if (w.branch === 'pr/3-gone-branch') {
				await repo.run(['worktree', 'remove', '--force', w.path]).catch(() => undefined);
			}
		}
		await repo.run(['branch', '-D', 'pr/3-gone-branch', 'gone-branch', 'mr-feature']).catch(() => undefined);
		await repo.removeRemote('upstream').catch(() => undefined);
		await repo.removeRemote('glfork').catch(() => undefined);
		await setting('gitlab.hosts', undefined);
		await s.context.secrets.delete('changeline.token.gitlab.127.0.0.1');
		api._test.hosting.forgetHosting();
		server.close();
		await s.repos.scan();
		await repo.refresh();
		await removeTree(root);
	}
});

test('editor review threads: edit and delete pending comments, Upload File and Comment, @-mention completion by full name', async () => {
	const { PrEditorComments } = await import('../../views/prEditorComments');
	const os = await import('os');
	const repo = mainRepo();
	const calls: string[] = [];
	let pending: any[] = [{ body: 'Draft', path: 'b.txt', line: 1, side: 'RIGHT', commitSha: 'h', baseSha: 'b' }];
	const editor = new PrEditorComments();
	const details = { number: 6, title: 'Pending', state: 'open', draft: false, author: { login: 'a' }, createdAt: '', updatedAt: '', url: '', headRef: 'x', headSha: 'h', baseRef: 'main', labels: [], body: '', baseSha: 'b', reviewers: [], assignees: [], commits: [], files: [{ path: 'b.txt', status: 'M', additions: 1, deletions: 0 }], timeline: [] } as any;
	const provider = { lineComment: async (_n: number, p: { body: string }) => void calls.push(`comment:${p.body}`), uploadFile: async (name: string, data: Uint8Array) => `![${name}](/uploads/${data.length})` } as any;
	const review: any = {
		n: 6, repo, details, provider, me: 'max',
		pending: () => pending,
		addPending: async (c: any) => void (pending = [...pending, c]),
		editPending: async (i: number, body: string) => void (pending = pending.map((c, j) => (j === i ? { ...c, body } : c))),
		removePending: async (i: number) => void (pending = pending.filter((_, j) => j !== i)),
		reload: async () => editor.show(review),
	};
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-upload-'));
	fs.writeFileSync(path.join(tmp, 'shot.png'), Buffer.from([1, 2, 3]));
	const w = vscode.window as any;
	const openDialog = w.showOpenDialog;
	const pr = api._test.pullRequests as any;
	const previousReview = pr.editorComments.review;
	try {
		editor.show(review);
		const pendingThread = () => ((editor as any).threads as vscode.CommentThread[]).find((t) => t.contextValue === 'changeline-pending');
		const first = pendingThread()!.comments[0] as any;
		assert.equal(first.contextValue, 'changeline-own;changeline-pending', 'Edit and Delete for a pending comment');
		assert.equal(first.label, 'Pending');
		editor.startEdit(first);
		assert.equal(pendingThread()!.comments[0].mode, vscode.CommentMode.Editing);
		editor.cancelEdit(pendingThread()!.comments[0] as any);
		assert.equal(pendingThread()!.comments[0].mode, vscode.CommentMode.Preview);
		await editor.saveEdit({ ...pendingThread()!.comments[0], body: 'Draft, edited' } as any);
		assert.equal(pending[0].body, 'Draft, edited', 'saved in the pending review');
		assert.equal((pendingThread()!.comments[0].body as vscode.MarkdownString).value, 'Draft, edited');
		const restore = stubWindow({ warning: (_m, items) => items.find((i) => i === 'Delete') });
		try {
			await editor.delete(pendingThread()!.comments[0] as any);
		} finally {
			restore();
		}
		assert.deepEqual(pending, [], 'deleted from the pending review');
		assert.equal(pendingThread(), undefined);

		w.showOpenDialog = async () => [vscode.Uri.file(path.join(tmp, 'shot.png'))];
		const fresh = vscode.comments.createCommentController('changeline.e2e.upload', 'e2e').createCommentThread(vscode.Uri.file(repo.absolutePath('b.txt')), new vscode.Range(0, 0, 0, 0), []);
		await editor.uploadAndComment({ thread: fresh, text: 'See the screenshot' });
		assert.deepEqual(calls, ['comment:See the screenshot\n![shot.png](/uploads/3)'], 'the text with the Markdown of the uploaded file');
		const menus = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.menus['comments/commentThread/context'] as { command: string; when: string }[];
		assert.match(menus.find((m) => m.command === 'changeline.pr.uploadAndComment')?.when ?? '', /changeline\.prCanUpload/);

		pr.editorComments.review = { n: 6 };
		const terms: (string | undefined)[] = [];
		pr.mentionCandidates = async (_n: number, term?: string) => (terms.push(term), [{ login: 'lea', name: 'Lea Mayer' }, { login: 'max' }]);
		const list = await pr.mentionCompletions('Ask @le', 0);
		const item = list.items[0] as vscode.CompletionItem;
		assert.deepEqual([item.label, item.detail, item.filterText, item.insertText], [{ label: 'lea', description: 'Lea Mayer' }, 'Lea Mayer', 'lea Lea Mayer', 'lea']);
		assert.equal((item.range as vscode.Range).start.character, 5);
		assert.equal(list.isIncomplete, true, 'asked again once three characters are typed');
		const byName = await pr.mentionCompletions('@mayer', 0);
		assert.deepEqual(byName.items.map((i: vscode.CompletionItem) => i.insertText), ['lea'], 'found by the full name');
		assert.equal(byName.isIncomplete, false);
		assert.deepEqual(terms, ['le', 'mayer']);
		assert.equal(await pr.mentionCompletions('no mention', 0), undefined);
	} finally {
		w.showOpenDialog = openDialog;
		pr.editorComments.review = previousReview;
		delete pr.mentionCandidates;
		editor.dispose();
		await removeTree(tmp);
	}
});

test('Sync Fork: refuses another upstream, reuses the remote of the original, rebases onto the default branch of the API (GitHub API mock)', async () => {
	const cp = await import('child_process');
	const os = await import('os');
	const s = api._test.services();
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-sync-')));
	const parent = path.join(root, 'parent.git');
	const work = path.join(root, 'work');
	const seed = path.join(root, 'seed');
	const g = (cwd: string, ...a: string[]) => cp.execFileSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...a], { cwd, stdio: 'pipe' }).toString().trim();
	fs.mkdirSync(work);
	g(root, 'init', '-q', '--bare', parent);
	g(work, 'init', '-q', '-b', 'feature');
	fs.writeFileSync(path.join(work, 'a.txt'), 'a\n');
	g(work, 'add', '.');
	g(work, 'commit', '-qm', 'base');
	g(work, 'push', '-q', parent, 'feature:refs/heads/develop', 'feature:refs/heads/main');
	g(root, 'clone', '-q', '-b', 'develop', parent, seed);
	fs.writeFileSync(path.join(seed, 'p.txt'), 'p\n');
	g(seed, 'add', '.');
	g(seed, 'commit', '-qm', 'parent work');
	g(seed, 'push', '-q', 'origin', 'develop');
	fs.writeFileSync(path.join(work, 'w.txt'), 'w\n');
	g(work, 'add', '.');
	g(work, 'commit', '-qm', 'fork work');
	const server = await hostingServer(root, (method, url) =>
		method === 'GET' && url.pathname === '/api/v3/repos/me/fork' ? { full_name: 'me/fork', parent: { full_name: 'acme/site', clone_url: parent, ssh_url: parent, default_branch: 'develop' } } : undefined,
	);
	g(work, 'remote', 'add', 'origin', `http://127.0.0.1:${server.port}/me/fork.git`);
	g(work, 'remote', 'add', 'upstream', 'https://example.com/other/repo.git');
	const w = vscode.window as any;
	const showError = w.showErrorMessage;
	const errors: string[] = [];
	w.showErrorMessage = async (m: string) => void errors.push(m);
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	try {
		await setting('github.enterpriseHosts', ['127.0.0.1']);
		await setting('update.method', 'merge');
		await s.context.secrets.store('changeline.token.github.127.0.0.1', 'gh-token');
		const repo = (await s.repos.openRepository(work))!;
		api._test.hosting.forgetHosting();
		await vscode.commands.executeCommand('changeline.github.syncFork', repo);
		assert.match(errors[0] ?? '', /The remote "upstream" points to https:\/\/example\.com\/other\/repo\.git, not to acme\/site/, 'an upstream with another URL is an error');
		assert.equal(g(work, 'log', '-1', '--format=%s'), 'fork work', 'nothing synced');
		g(work, 'remote', 'remove', 'upstream');
		g(work, 'remote', 'add', 'original', parent);
		await vscode.commands.executeCommand('changeline.github.syncFork', repo);
		assert.deepEqual((await repo.getRemotes()).map((r) => r.name).sort(), ['origin', 'original'], 'the remote that points to the original is reused');
		assert.equal(g(work, 'log', '-2', '--format=%s'), 'fork work\nparent work', 'rebased onto develop, the default branch the API reports');
		assert.equal(g(work, 'rev-list', '--merges', 'HEAD'), '', 'rebased although the update method is merge');
	} finally {
		restore();
		w.showErrorMessage = showError;
		server.close();
		await setting('github.enterpriseHosts', undefined);
		await setting('update.method', undefined);
		await s.context.secrets.delete('changeline.token.github.127.0.0.1');
		api._test.hosting.forgetHosting();
		await removeTree(root);
		await s.repos.scan();
	}
});

test('New GitHub Workflow and Action files in .github/workflows and .github/actions', async () => {
	const dir = path.join(ws, '.github');
	fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true });
	fs.mkdirSync(path.join(dir, 'actions'), { recursive: true });
	const w = vscode.window as any;
	const original = { input: w.showInputBox, error: w.showErrorMessage };
	const errors: string[] = [];
	let asked: any;
	w.showInputBox = async (o: any) => ((asked = o), 'ci');
	w.showErrorMessage = async (m: string) => void errors.push(m);
	try {
		const menus = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.menus['explorer/context'] as { command: string; when: string }[];
		assert.match(menus.find((m) => m.command === 'changeline.github.newWorkflow')?.when ?? '', /resourceFilename == workflows/);
		assert.match(menus.find((m) => m.command === 'changeline.github.newAction')?.when ?? '', /resourceFilename == actions/);
		await vscode.commands.executeCommand('changeline.github.newWorkflow', vscode.Uri.file(path.join(dir, 'workflows')));
		assert.equal(asked.title, 'New GitHub Workflow File');
		assert.equal(asked.validateInput('a/b'), 'The name must not contain a path');
		assert.equal(asked.validateInput(''), 'Enter a file name');
		assert.match(read('.github/workflows/ci.yml'), /^name: ci\n[\s\S]*\njobs:\n/);
		assert.ok(vscode.window.activeTextEditor?.document.uri.fsPath.endsWith(path.join('workflows', 'ci.yml')), 'opened');
		await vscode.commands.executeCommand('changeline.github.newWorkflow', vscode.Uri.file(path.join(dir, 'workflows')));
		assert.deepEqual(errors, ['ci.yml already exists.']);
		w.showInputBox = async (o: any) => ((asked = o), 'setup.yaml');
		await vscode.commands.executeCommand('changeline.github.newAction', vscode.Uri.file(path.join(dir, 'actions')));
		assert.equal(asked.title, 'New GitHub Action File');
		assert.match(read('.github/actions/setup.yaml'), /^name: 'setup'\n[\s\S]*using: 'composite'/);
	} finally {
		w.showInputBox = original.input;
		w.showErrorMessage = original.error;
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(dir);
		await mainRepo().refresh();
	}
});

test('GitHub login choice without an account, account choice of Share Project, GitLab project pages and Share on GitLab account (network stubbed)', async () => {
	const s = api._test.services();
	const ctx = s.context;
	const g = globalThis as any;
	const realFetch = g.fetch;
	const requests: { url: string; method: string; auth?: string; body?: any }[] = [];
	g.fetch = async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
		const u = String(url);
		const headers = init?.headers ?? {};
		requests.push({ url: u, method: init?.method ?? 'GET', auth: headers.Authorization ?? headers['PRIVATE-TOKEN'], body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
		const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
		if (u === 'https://api.github.com/user') {
			const auth = headers.Authorization ?? '';
			return json({ login: auth === 'Bearer tok-first' ? 'first' : auth === 'Bearer tok-second' ? 'second' : 'newbie' });
		}
		if (u.endsWith('/gists')) {
			return json({ html_url: 'https://gist.github.com/newbie/1' }, 201);
		}
		if (u.includes('/user/orgs')) {
			return json([]);
		}
		const page = /\/api\/v4\/projects\?membership=true.*[?&]page=(\d+)/.exec(u);
		if (page) {
			return json(Array.from({ length: page[1] === '1' ? 100 : 3 }, (_, i) => ({ path_with_namespace: `team/p${page[1]}-${i}`, http_url_to_repo: `https://gitlab.com/team/p${page[1]}-${i}.git`, ssh_url_to_repo: `git@gitlab.com:team/p${page[1]}-${i}.git`, visibility: 'private' })));
		}
		if (u.includes('/api/v4/namespaces')) {
			return json([{ id: 1, full_path: 'me', kind: 'user' }]);
		}
		return json({ message: 'not stubbed' }, 404);
	};
	const w = vscode.window as any;
	const auth = vscode.authentication as any;
	const original = { quickPick: w.showQuickPick, inputBox: w.createInputBox, getSession: auth.getSession };
	const picks: { title?: string; labels: string[] }[] = [];
	let choose: (labels: string[], title?: string) => string | undefined = () => undefined;
	w.showQuickPick = async (items: any, opts?: { title?: string }) => {
		const list = await items;
		const labels = list.map((i: any) => (typeof i === 'string' ? i : i.label));
		picks.push({ title: opts?.title, labels });
		const label = choose(labels, opts?.title);
		return list.find((i: any) => (typeof i === 'string' ? i : i.label) === label);
	};
	w.createInputBox = () => {
		const on: Record<string, () => void> = {};
		const box: any = { value: 'gh-new-token', buttons: [], onDidTriggerButton: () => ({ dispose() {} }), onDidAccept: (f: () => void) => ((on.accept = f), { dispose() {} }), onDidHide: (f: () => void) => ((on.hide = f), { dispose() {} }), show: () => setTimeout(() => on.accept()), hide: () => on.hide?.(), dispose: () => undefined };
		return box;
	};
	const sessions: unknown[] = [];
	auth.getSession = async (_id: string, _scopes: string[], options: unknown) => void sessions.push(options);
	const restore = stubWindow({ info: () => undefined, warning: () => undefined });
	const file = path.join(ws, 'gist-login.txt');
	fs.writeFileSync(file, 'gist\n');
	try {
		await api._test.globalState.setGlobalValue('changeline.accounts', undefined);
		api._test.hosting.forgetHosting();
		choose = (labels) => labels.find((l) => l.includes('Log In with Token'));
		api._test.setDialogResponder((spec) => (spec.title === 'Create Gist' ? { button: 'ok', values: { name: 'gist-login.txt', description: '', secret: true, open: false } } : undefined));
		await vscode.commands.executeCommand('changeline.github.createGist', vscode.Uri.file(file));
		const login = picks.find((p) => p.title === 'Log In to GitHub');
		assert.deepEqual(login?.labels, ['$(github) Log In via GitHub...', '$(add) Log In with Token...'], 'the login choice of JetBrains');
		assert.deepEqual(sessions, [{ silent: true }], 'no browser sign-in without asking');
		assert.equal(requests.find((r) => r.url.endsWith('/gists'))?.auth, 'Bearer gh-new-token', 'the gist is created with the new token');
		assert.deepEqual(api._test.hosting.accounts().map((a) => `${a.kind}:${a.host}:${a.login}`), ['github:github.com:newbie'], 'the token became an account');

		await api._test.globalState.setGlobalValue('changeline.accounts', [
			{ kind: 'github', host: 'github.com', login: 'first' },
			{ kind: 'github', host: 'github.com', login: 'second' },
			{ kind: 'gitlab', host: 'gitlab.com', login: 'gl1' },
			{ kind: 'gitlab', host: 'gitlab.com', login: 'gl2' },
		]);
		for (const [login, token] of [['github.github.com.first', 'tok-first'], ['github.github.com.second', 'tok-second'], ['gitlab.gitlab.com.gl1', 'gl1-token'], ['gitlab.gitlab.com.gl2', 'gl2-token']]) {
			await ctx.secrets.store(`changeline.token.${login}`, token);
		}
		api._test.hosting.forgetHosting();
		choose = (labels, title) => (title === 'Account for github.com' ? labels.find((l) => l.endsWith('second')) : title === 'Account for gitlab.com' ? labels.find((l) => l.endsWith('gl2')) : undefined);
		const shareBy: { value: unknown; options: string[] }[] = [];
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Share Project on GitHub') {
				return undefined;
			}
			const field = spec.fields.find((f) => f.id === 'account');
			shareBy.push({ value: field?.value, options: (field?.options ?? []).map((o) => o.value) });
			return shareBy.length === 1 ? { button: 'ok', values: { name: 'shared', private: true, remote: 'github', account: 'first', org: '', ssh: false, description: '' } } : undefined;
		});
		await vscode.commands.executeCommand('changeline.github.share');
		assert.deepEqual(shareBy, [{ value: 'second', options: ['second', 'first'] }, { value: 'first', options: ['first', 'second'] }], 'Share by shows the account and switches to another one');
		const offered = picks.find((p) => p.title === 'Account for github.com')?.labels ?? [];
		assert.deepEqual([...offered].sort(), ['$(github) first', '$(github) second'], 'the accounts of the server');
		assert.equal(offered[0], `$(github) ${api._test.hosting.defaultAccount('github', 'github.com')?.login}`, 'the default account first');
		assert.deepEqual(requests.filter((r) => r.url.includes('/user/orgs')).map((r) => r.auth).slice(-2), ['Bearer tok-second', 'Bearer tok-first'], 'the organizations of the chosen account, then of the account chosen in Share by');
		api._test.setDialogResponder(() => undefined);
		await vscode.commands.executeCommand('changeline.gitlab.share');
		assert.equal(requests.filter((r) => r.url.includes('/api/v4/namespaces')).at(-1)?.auth, 'gl2-token', 'the chosen GitLab account shares the project');

		await api._test.globalState.setGlobalValue('changeline.accounts', undefined);
		await ctx.secrets.store('changeline.token.gitlab.gitlab.com', 'gl-token');
		choose = (labels, title) => (title === 'Clone from GitLab' ? labels.find((l) => l.endsWith('team/p2-1')) : labels.find((l) => l === 'HTTPS'));
		const url = await api._test.hosting.pickGitLabProject();
		assert.equal(url, 'https://gitlab.com/team/p2-1.git');
		assert.equal(picks.find((p) => p.title === 'Clone from GitLab')?.labels.length, 103, 'the projects of all pages');
		assert.deepEqual(requests.filter((r) => r.url.includes('/api/v4/projects?membership=true')).map((r) => new URL(r.url).searchParams.get('page')), ['1', '2']);
	} finally {
		restore();
		g.fetch = realFetch;
		Object.assign(w, { showQuickPick: original.quickPick, createInputBox: original.inputBox });
		auth.getSession = original.getSession;
		api._test.setDialogResponder(undefined);
		await api._test.globalState.setGlobalValue('changeline.accounts', undefined);
		for (const key of ['github.github.com.newbie', 'github.github.com.first', 'github.github.com.second', 'gitlab.gitlab.com.gl1', 'gitlab.gitlab.com.gl2', 'gitlab.gitlab.com']) {
			await ctx.secrets.delete(`changeline.token.${key}`);
		}
		api._test.hosting.forgetHosting();
		fs.rmSync(file, { force: true });
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await mainRepo().refresh();
	}
});

test('diff viewer parity: HEAD commit above the left pane, caret for F4, read-only files, Disable editing, line separators, selected lines, help', async () => {
	const repo = mainRepo();
	const head = await commitFile('parity.txt', 'one\ntwo\nthree\nfour\n', 'parity base');
	const abs = repo.absolutePath('parity.txt');
	const env = vscode.env as any;
	const openExternal = env.openExternal;
	const opened: string[] = [];
	try {
		fs.writeFileSync(abs, 'one\nTWO\nthree\nfour\nfive\nsix\n');
		await repo.refresh();
		await vscode.commands.executeCommand('changeline.showDiff', vscode.Uri.file(abs));
		const panel = await waitFor(() => api._test.diffPanel(), 'diff of the local change');
		type Data = { editable: boolean; locked: boolean; lockable: boolean; readOnly: { left: boolean; right: boolean }; separators?: { left?: string; right?: string }; capabilities: { revert: boolean }; revisions?: { left?: { hash: string; subject: string; author: string } } };
		const ready = async () => (await panel.request('ready')) as Data;
		const data = await ready();
		assert.equal(data.revisions?.left?.hash, head, 'HEAD resolved to its commit for the hash above the left pane');
		assert.equal(data.revisions?.left?.subject, 'parity base');
		assert.ok(data.editable && data.capabilities.revert && data.lockable && !data.locked);

		await panel.request('openSource', { line: 2, column: 2, side: 'right' });
		const editor = await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === vscode.Uri.file(abs).fsPath && vscode.window.activeTextEditor, 'source opened');
		assert.deepEqual([editor.selection.active.line, editor.selection.active.character], [1, 2], 'Jump to Source keeps line and column');
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');

		const locked = (await panel.request('setLocked', { locked: true })) as Data;
		assert.ok(locked.locked && !locked.editable && !locked.capabilities.revert, 'Disable Editing turns off typing and the chevrons');
		await assert.rejects(Promise.resolve(panel.request('editText', { text: 'x\n' })), 'no writes while locked');
		await panel.request('setLocked', { locked: false });

		const { chunkKey, chunkLineKey, diffLines, splitLines } = await import('../../shared/diff');
		const ol = splitLines('one\ntwo\nthree\nfour\n');
		const nl = splitLines('one\nTWO\nthree\nfour\nfive\nsix\n');
		const chunks = diffLines(ol, nl);
		const added = chunkKey(chunks[1], ol, nl);
		await panel.request('includeLines', { include: true, chunks: [{ key: added, lines: [{ key: chunkLineKey(added, '+', 0), selected: true }, { key: chunkLineKey(added, '+', 1), selected: false }] }] });
		const excluded = api._test.services().changelists.getExcludedChunks(abs);
		assert.ok(excluded.has(chunkLineKey(added, '+', 1)) && !excluded.has(chunkLineKey(added, '+', 0)) && !excluded.has(added), 'Split Chunks and Include Selected Lines into Commit');
		await panel.request('includeLines', { include: false, chunks: [{ key: added, lines: [{ key: chunkLineKey(added, '+', 0), selected: true }] }] });
		assert.ok(api._test.services().changelists.getExcludedChunks(abs).has(chunkLineKey(added, '+', 0)), 'Exclude Selected Lines from Commit');
		await panel.request('toggleChunk', { key: added, included: true, whitespace: 'none' });

		fs.writeFileSync(abs, 'one\r\nTWO\r\nthree\r\nfour\r\n');
		const crlf = await waitFor(async () => {
			const d = await ready();
			return d.separators?.right === 'CRLF' && d;
		}, 'line separators of both sides');
		assert.deepEqual(crlf.separators, { left: 'LF', right: 'CRLF' });

		fs.chmodSync(abs, 0o444);
		const ro = await waitFor(async () => {
			const d = await ready();
			return d.readOnly.right && d;
		}, 'read-only marker');
		assert.ok(!ro.editable && !ro.capabilities.revert, 'a read-only file is not edited and gets no chevrons');
		await assert.rejects(Promise.resolve(panel.request('editText', { text: 'x\n' })));
		fs.chmodSync(abs, 0o644);

		env.openExternal = async (u: vscode.Uri) => (opened.push(u.toString(true)), true);
		assert.equal(await panel.request('help'), 'https://github.com/marlonlng/changeline/blob/main/FEATURES.md#diff-and-merge');
		assert.deepEqual(opened, ['https://github.com/marlonlng/changeline/blob/main/FEATURES.md#diff-and-merge'], 'Help (F1) opens the documentation');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		const shelveTarget = (await import('../../diff')).localChangeTarget(repo, { path: 'parity.txt', status: 'M' }, 'changelist');
		await api._test.openDiff({ targets: [shelveTarget], index: 0, lockEditing: true });
		const lockedPanel = await waitFor(() => api._test.diffPanel(), 'diff opened locked');
		const fromDialog = (await lockedPanel.request('ready')) as Data;
		assert.ok(fromDialog.locked && !fromDialog.editable, 'diffs from the Shelve and Commit dialogs start with editing disabled');
	} finally {
		env.openExternal = openExternal;
		fs.chmodSync(abs, 0o644);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.restore(['parity.txt']);
		await repo.refresh();
	}
});

test('parity: Update copyright, Check malicious dependencies, Check TODO after the commit, TODO filter, test task and Run tool', async () => {
	const repo = mainRepo();
	const commit = api._test.commit;
	const run = (message: string, options: Partial<typeof commit.options>) => commit.commit({ message, amend: false, push: false, options: { ...commit.options, checkTodo: false, checksAfterCommit: false, updateCopyright: false, checkMaliciousDependencies: false, ...options } });
	const head = async (rel: string) => (await repo.getContent('HEAD', rel)).toString();
	const g = globalThis as any;
	const realFetch = g.fetch;
	const queries: any[] = [];
	let offline = false;
	g.fetch = async (url: string, init?: { body?: string }) => {
		if (!String(url).startsWith('https://api.osv.dev/')) {
			return realFetch(url, init);
		}
		if (offline) {
			throw new TypeError('fetch failed');
		}
		const body = JSON.parse(init!.body!);
		queries.push(body);
		const results = body.queries.map((q: { package: { name: string } }) => (q.package.name === 'evil-pkg' ? { vulns: [{ id: 'MAL-2025-1' }] } : {}));
		return new Response(JSON.stringify({ results }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	};
	const asked: string[] = [];
	let answer: string | undefined;
	let input: string | undefined;
	let picked: string | undefined;
	const restore = stubWindow({ warning: (m) => (asked.push(m), answer), inputBox: () => input, quickPick: (items) => items.find((i: { label: string }) => i.label === picked) });
	const tasksFile = path.join(ws, '.vscode', 'tasks.json');
	try {
		await setting('commit.copyrightNotice', 'Copyright (c) $years Changeline Test');
		await setting('commit.copyrightScope', 'parity-*.ts');
		await commitFile('parity-copyright.ts', '/*\n * Copyright (c) 2019 Changeline Test\n */\nexport const a = 1;\n', 'copyright base');
		await commitFile('parity-plain.md', '# Plain\n', 'plain base');
		const year = new Date().getFullYear();
		const ts = await changeOnly('parity-copyright.ts', '/*\n * Copyright (c) 2019 Changeline Test\n */\nexport const a = 2;\n');
		const md = await changeOnly('parity-plain.md', '# Plain changed\n');
		api._test.services().changelists.includeOnly([ts, md]);
		await waitFor(() => api._test.changesView.includedFiles().length === 2, 'both files included');
		assert.equal(await run('copyright', { updateCopyright: true }), true);
		assert.equal(await head('parity-copyright.ts'), `/*\n * Copyright (c) 2019-${year} Changeline Test\n */\nexport const a = 2;\n`, 'the notice of the file was updated');
		assert.equal(await head('parity-plain.md'), '# Plain changed\n', 'a file outside the scope keeps its content');

		fs.mkdirSync(path.join(ws, 'deps'), { recursive: true });
		await commitFile('deps/package.json', JSON.stringify({ dependencies: { 'left-pad': '1.3.0' } }, null, 2) + '\n', 'deps base');
		await changeOnly('deps/package.json', JSON.stringify({ dependencies: { 'left-pad': '1.3.0', 'evil-pkg': '1.0.0' } }, null, 2) + '\n');
		answer = undefined;
		assert.equal(await run('evil', { checkMaliciousDependencies: true }), false, 'a malicious dependency stops the commit');
		assert.ok(asked.some((m) => /1 malicious dependency found:\nevil-pkg@1\.0\.0 \(npm\): MAL-2025-1/.test(m)), asked.join(' | '));
		assert.deepEqual(queries.at(-1), { queries: [{ package: { name: 'evil-pkg', ecosystem: 'npm' }, version: '1.0.0' }] }, 'only the added dependency is looked up');
		offline = true;
		asked.length = 0;
		assert.equal(await run('evil offline', { checkMaliciousDependencies: true }), true, 'without a connection the check is skipped');
		assert.equal(asked.length, 0, asked.join(' | '));
		offline = false;

		await commitFile('parity-todo.txt', 'x\n', 'todo base');
		await changeOnly('parity-todo.txt', 'x\n// TODO after the commit\n');
		asked.length = 0;
		assert.equal(await run('todo after', { checkTodo: true, checksAfterCommit: true }), true, 'Check TODO does not block with advanced checks after the commit');
		assert.ok(!asked.some((m) => /TODO item found/.test(m)), asked.join(' | '));
		assert.match((await commit.postCommitChecks).join(), /1 new TODO item was committed: parity-todo\.txt:2/);

		input = 'FIXME|XXX';
		assert.equal(await commit.configureTodoFilter(), 'FIXME|XXX');
		assert.equal(vscode.workspace.getConfiguration('changeline').get('commit.todoPattern'), 'FIXME|XXX', 'Configure sets the TODO filter');

		fs.mkdirSync(path.dirname(tasksFile), { recursive: true });
		fs.writeFileSync(tasksFile, JSON.stringify({ version: '2.0.0', tasks: [{ label: 'jg-parity-tests', type: 'shell', command: 'exit 0', presentation: { reveal: 'never' }, problemMatcher: [] }] }));
		await tasksPickedUp('jg-parity-tests');
		picked = 'jg-parity-tests';
		assert.equal(await commit.chooseTestTask(), 'jg-parity-tests');
		assert.equal(vscode.workspace.getConfiguration('changeline').get('commit.testTask'), 'jg-parity-tests', 'Choose task sets the test task');
		assert.ok((await commit.taskNames()).includes('jg-parity-tests'), 'Run tool offers the tasks');
		await commit.setAfterCommitTask('jg-parity-tests');
		assert.equal(vscode.workspace.getConfiguration('changeline').get('commit.afterCommitTask'), 'jg-parity-tests');
		await commit.setAfterCommitTask('');
		assert.equal(vscode.workspace.getConfiguration('changeline').inspect('commit.afterCommitTask')?.workspaceValue, undefined, 'None runs no tool');
	} finally {
		restore();
		g.fetch = realFetch;
		for (const key of ['commit.copyrightNotice', 'commit.copyrightScope', 'commit.todoPattern']) {
			await setting(key, undefined);
		}
		await setting('commit.testTask', undefined, vscode.ConfigurationTarget.Workspace);
		await setting('commit.afterCommitTask', undefined, vscode.ConfigurationTarget.Workspace);
		fs.rmSync(tasksFile, { force: true });
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.refresh();
	}
});

test('compare files outside the repository are editable; Compare With without a file; blank diff in the three-side viewer', async () => {
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-outside-'));
	const left = path.join(dir, 'left.txt');
	const right = path.join(dir, 'right.txt');
	fs.writeFileSync(left, 'one\ntwo\nthree\n');
	fs.writeFileSync(right, 'one\nTWO\nthree\n');
	const w = vscode.window as any;
	const openDialog = w.showOpenDialog;
	try {
		await vscode.commands.executeCommand('changeline.compareFiles', vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
		const panel = await waitFor(() => api._test.diffPanel(), 'diff of two files outside the repository');
		type Data = { mode: string; editable: boolean; capabilities: { revert: boolean; acceptLeft?: boolean; remove?: boolean } };
		const data = (await panel.request('ready')) as Data;
		assert.equal(data.mode, 'compare');
		assert.ok(data.editable && data.capabilities.revert && data.capabilities.acceptLeft && data.capabilities.remove, 'both sides are editable files');
		const { chunkKey, diffLines, splitLines } = await import('../../shared/diff');
		const keyOf = (l: string, r: string) => {
			const o = splitLines(l);
			const n = splitLines(r);
			return chunkKey(diffLines(o, n)[0], o, n);
		};
		await panel.request('revertChunk', { key: keyOf('one\ntwo\nthree\n', 'one\nTWO\nthree\n'), whitespace: 'none', append: true });
		assert.equal(fs.readFileSync(right, 'utf8'), 'one\nTWO\ntwo\nthree\n', 'Insert writes the right file');
		await panel.request('removeChunk', { key: keyOf('one\ntwo\nthree\n', 'one\nTWO\ntwo\nthree\n'), side: 'right', whitespace: 'none' });
		assert.equal(fs.readFileSync(right, 'utf8'), 'one\ntwo\nthree\n', 'Remove deletes the change from the right file');
		fs.writeFileSync(right, 'one\nTWO\nthree\n');
		await panel.request('removeChunk', { key: keyOf('one\ntwo\nthree\n', 'one\nTWO\nthree\n'), side: 'left', whitespace: 'none' });
		assert.equal(fs.readFileSync(left, 'utf8'), 'one\nthree\n', 'Remove deletes the change from the left file');
		await panel.request('editText', { text: 'typed\n' });
		assert.equal(fs.readFileSync(right, 'utf8'), 'typed\n', 'typing writes the right file');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		const untitled = await vscode.workspace.openTextDocument({ content: 'from the editor\n' });
		await vscode.window.showTextDocument(untitled);
		w.showOpenDialog = async () => [vscode.Uri.file(left)];
		await vscode.commands.executeCommand('changeline.compareWith');
		const withEditor = await waitFor(() => api._test.diffPanel(), 'Compare With... from the active editor');
		const both = (await withEditor.request('ready')) as { left: string; right: string };
		assert.deepEqual([both.left, both.right], ['one\nthree\n', 'from the editor\n'], 'the chosen file and the active editor');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const second = await vscode.workspace.openTextDocument({ content: 'second\n' });
		await vscode.window.showTextDocument(second);
		await vscode.commands.executeCommand('changeline.compareWithEditor');
		const withEditor2 = await waitFor(async () => {
			const p = api._test.diffPanel();
			return p && ((await p.request('ready')) as { right: string }).right === 'second\n' && p;
		}, 'Compare File with Editor without a file asks for it');
		assert.equal(((await withEditor2.request('ready')) as { left: string }).left, 'one\nthree\n');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		await vscode.commands.executeCommand('changeline.blankDiff');
		const input = await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff && (vscode.window.tabGroups.activeTabGroup.activeTab.input as vscode.TabInputTextDiff), 'blank diff');
		for (const [uri, text] of [[input.original, 'left text\n'], [input.modified, 'right text\n']] as const) {
			const doc = await vscode.workspace.openTextDocument(uri);
			const edit = new vscode.WorkspaceEdit();
			edit.insert(uri, new vscode.Position(0, 0), text);
			await vscode.workspace.applyEdit(edit);
			assert.equal(doc.getText().replace(/\r\n/g, '\n'), text, 'typed into the blank side (an untitled document has CRLF on Windows)');
		}
		await vscode.env.clipboard.writeText('third text\n');
		const restore = stubWindow({ quickPick: (items) => items.find((i: { source: string }) => i.source === 'clipboard') });
		try {
			await vscode.commands.executeCommand('changeline.blankDiff.threeSide');
		} finally {
			restore();
		}
		const merge = await waitFor(() => api._test.mergePanel(), 'three-side viewer of the blank diff');
		const three = (await merge.request('ready')) as { left: string; base: string; right: string; readonly?: unknown };
		assert.deepEqual([three.left, three.base, three.right].map((t) => t.replace(/\r\n/g, '\n')).concat([String(!!three.readonly)]), ['left text\n', 'right text\n', 'third text\n', 'true']);
	} finally {
		w.showOpenDialog = openDialog;
		await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor').then(undefined, () => undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(dir);
	}
});

test('external diff tools: names in the tooltip, chosen by name, Test Diff and Test Three-Side Diff', async () => {
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-test-diff-'));
	const tools = await import('../../externalTools');
	try {
		await setting('externalDiff.tools', [
			{ name: 'Alpha', pattern: '*.txt', command: `cp $LEFT ${dir}/alpha-left.txt` },
			{ name: 'Beta', pattern: '*.txt', command: `cp $LEFT ${dir}/beta-left.txt && cp $RIGHT ${dir}/beta-right.txt && cp $BASE ${dir}/beta-base.txt` },
		]);
		assert.deepEqual(tools.toolNames('externalDiff', 'a.txt'), ['Alpha', 'Beta']);
		const restore = stubWindow({ quickPick: (items) => items.find((i: { label: string }) => i.label === 'Beta') });
		try {
			await vscode.commands.executeCommand('changeline.externalDiff.testThreeSide');
		} finally {
			restore();
		}
		await waitFor(() => fs.existsSync(path.join(dir, 'beta-base.txt')), 'Test Three-Side Diff runs the tool chosen by name with $BASE');
		assert.ok(!fs.existsSync(path.join(dir, 'alpha-left.txt')));
		assert.match(fs.readFileSync(path.join(dir, 'beta-left.txt'), 'utf8'), /Changeline/);
		await setting('externalDiff.tools', [{ name: 'Alpha', pattern: '*', command: `cp $RIGHT ${dir}/test-diff.txt` }]);
		await vscode.commands.executeCommand('changeline.externalDiff.test');
		await waitFor(() => fs.existsSync(path.join(dir, 'test-diff.txt')), 'Test Diff starts the only tool right away');

		const repo = mainRepo();
		await changeOnly('a.txt', read('a.txt') + 'tool\n');
		await vscode.commands.executeCommand('changeline.showDiff', vscode.Uri.file(repo.absolutePath('a.txt')));
		const panel = await waitFor(() => api._test.diffPanel(), 'diff');
		const data = (await panel.request('ready')) as { externalDiff: boolean; externalDiffNames: string[] };
		assert.deepEqual([data.externalDiff, data.externalDiffNames], [true, ['Alpha']], 'the tool name for the tooltip');
		await repo.restore(['a.txt']);
	} finally {
		await setting('externalDiff.tools', undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(dir);
	}
});

test('command line: folders, three files, blank diff, merge without base, exit codes for the launcher, external tool for a file of the folder diff, launchers and Git settings', async () => {
	const os = await import('os');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-cli-'));
	const { toolQuery } = await import('../../shared/toolCommand');
	const link = (kind: string, params: Record<string, string>) => vscode.Uri.parse(`vscode://marlonlange.changeline/${kind}?${toolQuery(params)}`);
	const da = path.join(dir, 'a dir');
	const db = path.join(dir, 'b&dir');
	fs.mkdirSync(da);
	fs.mkdirSync(db);
	fs.writeFileSync(path.join(da, 'x.txt'), 'left\n');
	fs.writeFileSync(path.join(db, 'x.txt'), 'right\n');
	const done = path.join(dir, 'done');
	const doneCode = () => (fs.existsSync(done) ? fs.readFileSync(done, 'utf8').trim() : undefined);
	const git = api._test.services().git;
	try {
		await api._test.handleToolUri(link('diff', { left: da, right: db, done }));
		const folder = await waitFor(() => api._test.dirDiffPanel(), 'folder diff from the command line');
		assert.deepEqual(folder.folders, { left: da, right: db }, 'two folders open the folder diff');
		await setting('externalDiff.command', `cp $LEFT '${dir}/ext-left.txt'`);
		await folder.request('externalFile', { path: 'x.txt' });
		await waitFor(() => fs.existsSync(path.join(dir, 'ext-left.txt')), 'Show Diff in External Tool for the selected file of the folder diff');
		assert.equal(doneCode(), undefined, 'the launcher waits while the folder diff is open');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await waitFor(() => doneCode() === '0', 'exit code 0 once the folder diff is closed');
		fs.rmSync(done);

		const names = ['one+&%#.txt', 'two #2.txt', 'three%41.txt'].map((n) => path.join(dir, n));
		names.forEach((n, i) => fs.writeFileSync(n, `line\nfile ${i}\n`));
		await api._test.handleToolUri(link('diff', { left: names[0], right: names[1], third: names[2] }));
		const three = await waitFor(() => api._test.mergePanel(), 'three-side diff from the command line');
		const shown = (await three.request('ready')) as { left: string; base: string; right: string; readonly?: unknown };
		assert.deepEqual([shown.left, shown.base, shown.right, !!shown.readonly], ['line\nfile 0\n', 'line\nfile 1\n', 'line\nfile 2\n', true], 'paths with + & % # arrive intact');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		await api._test.handleToolUri(vscode.Uri.parse('vscode://marlonlange.changeline/diff'));
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label.startsWith('Blank Diff'))), 'without paths the blank diff opens');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		const [local, remote, out] = ['local.txt', 'remote.txt', 'out.txt'].map((n) => path.join(dir, n));
		fs.writeFileSync(local, 'one\nlocal\n');
		fs.writeFileSync(remote, 'one\nremote\n');
		fs.writeFileSync(out, 'one\nbase\n');
		await setting('externalMerge.tools', [{ name: 'Meld', pattern: '*.txt', command: 'true' }]);
		const merging = api._test.handleToolUri(link('merge', { local, remote, output: out, done }));
		const merge = await waitFor(() => api._test.mergePanel(), 'merge window from the command line');
		const data = (await merge.request('ready')) as { base: string; left: string; right: string; externalNames: string[] };
		assert.deepEqual([data.base, data.left, data.right], ['one\nbase\n', 'one\nlocal\n', 'one\nremote\n'], 'without a base the output file is the base');
		assert.deepEqual(data.externalNames, ['Meld'], 'the name of the merge tool for the tooltip');
		await merge.request('apply', { result: 'merged\n', unresolved: 0 });
		await merging;
		assert.equal(fs.readFileSync(out, 'utf8'), 'merged\n');
		assert.equal(doneCode(), '0', 'Apply: exit code 0');
		fs.rmSync(done);
		const cancelling = api._test.handleToolUri(link('merge', { local, remote, output: out, done }));
		const again = await waitFor(() => api._test.mergePanel(), 'merge window again');
		await again.request('cancel', { changed: false });
		await cancelling;
		assert.equal(doneCode(), '1', 'Cancel: exit code 1');
		fs.rmSync(done);
		fs.writeFileSync(out, '');
		const twoWay = api._test.handleToolUri(link('merge', { local, remote, output: out, done }));
		const empty = await waitFor(() => api._test.mergePanel(), 'merge window with an empty output file');
		assert.equal(((await empty.request('ready')) as { base: string }).base, 'one\n', 'an empty output file gives a two-way merge: the lines both sides share');
		await empty.request('cancel', { changed: false });
		await twoWay;

		const restore = stubWindow({ info: (_m, items) => items.find((i) => i === 'Set') });
		try {
			await vscode.commands.executeCommand('changeline.installLauncher');
			const bin = path.join(api._test.services().context.globalStorageUri.fsPath, 'bin');
			const script = fs.readFileSync(path.join(bin, 'changeline-merge'), 'utf8');
			assert.ok(script.includes(`'${vscode.env.uriScheme}://marlonlange.changeline/merge?'`), 'the link of this VS Code');
			const cli = /^'([^']+)' --open-url/m.exec(script)?.[1];
			assert.ok(cli && fs.existsSync(cli), `the VS Code command line exists: ${cli}`);
			assert.ok(process.platform === 'win32' || fs.statSync(path.join(bin, 'changeline-diff')).mode & 0o100, 'executable (Windows has no execute bit)');
			await vscode.commands.executeCommand('changeline.useAsGitTool');
			assert.equal((await git.exec(ws, ['config', '--global', 'merge.tool'])).stdout.trim(), 'changeline');
			assert.equal((await git.exec(ws, ['config', '--global', 'mergetool.changeline.trustExitCode'])).stdout.trim(), 'true');
			assert.match((await git.exec(ws, ['config', '--global', 'difftool.changeline.cmd'])).stdout, /changeline-diff(\.cmd)?" "\$LOCAL" "\$REMOTE"/, 'the launcher (changeline-diff.cmd on Windows) as diff tool');
		} finally {
			restore();
		}
	} finally {
		await setting('externalDiff.command', undefined);
		await setting('externalMerge.tools', undefined);
		for (const key of ['diff.tool', 'merge.tool', 'difftool.changeline.cmd', 'mergetool.changeline.cmd', 'mergetool.changeline.trustExitCode']) {
			await git.exec(ws, ['config', '--global', '--unset', key]).catch(() => undefined);
		}
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await removeTree(dir);
	}
});

test('Show Diff in Separate Window moves new diffs into a window of their own', async () => {
	const repo = mainRepo();
	await changeOnly('a.txt', read('a.txt') + 'window\n');
	try {
		await setting('diff.showInSeparateWindow', true);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.commands.executeCommand('changeline.showDiff', vscode.Uri.file(repo.absolutePath('a.txt')));
		const panel = await waitFor(() => api._test.diffPanel(), 'diff');
		await waitFor(() => panel.separateWindow, 'moved to a new window');
		assert.equal(((await panel.request('ready')) as { separateWindow: boolean }).separateWindow, true, 'the radio item in Diff Settings');
		await panel.request('showInSeparateWindow', { on: false });
		assert.equal(vscode.workspace.getConfiguration('changeline').get('diff.showInSeparateWindow'), false, 'Show Diff in Editor Tab turns the setting off');
	} finally {
		await setting('diff.showInSeparateWindow', undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.restore(['a.txt']);
	}
});

test('parity: Commit this Change asks for the message inline with Amend; Move Lines to Another Changelist and Rollback Lines at the caret', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	const commit = api._test.commit;
	await commitFile('inline.txt', '1\n2\n3\n4\n5\n6\n7\n8\n', 'add inline');
	const abs = repo.absolutePath('inline.txt');
	const uri = vscode.Uri.file(abs);
	const dialogs: string[] = [];
	let restoreBox = () => undefined as unknown;
	try {
		fs.writeFileSync(abs, '1\nX\n3\n4\n5\n6\n7\nY\n');
		await repo.refresh();
		await waitFor(() => api._test.changesView.allFiles().some((f) => f.abs === abs), 'inline.txt changed');
		const doc = await vscode.workspace.openTextDocument(uri);
		const editor = await vscode.window.showTextDocument(doc);
		const changes = [
			{ originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 2, modifiedEndLineNumber: 2 },
			{ originalStartLineNumber: 8, originalEndLineNumber: 8, modifiedStartLineNumber: 8, modifiedEndLineNumber: 8 },
		];
		const titles: string[] = [];
		restoreBox = stubInputBox((box) => {
			titles.push(box.title ?? '');
			box.value = 'Inline commit';
			box.accept();
		});
		await vscode.commands.executeCommand('changeline.lineStatus.commit', uri, changes, 1);
		restoreBox();
		assert.deepEqual(titles, ['Commit this Change']);
		assert.equal((await repo.getCommit('HEAD')).subject, 'Inline commit', 'committed right from the input box');
		assert.equal((await repo.getContent('HEAD', 'inline.txt')).toString(), '1\n2\n3\n4\n5\n6\n7\nY\n', 'only the change of the popup');

		restoreBox = stubInputBox(async (box) => {
			box.value = '';
			await box.trigger(0);
			titles.push(box.title ?? '', box.value);
			box.value = 'Inline amended';
			box.accept();
		});
		await vscode.commands.executeCommand('changeline.lineStatus.commit', uri, [changes[0]], 0);
		restoreBox();
		assert.deepEqual([titles[1], titles[2].trim()], ['Amend Commit with this Change', 'Inline commit'], 'Amend fills in the last message');
		const [last, before] = await repo.log({ limit: 2 });
		assert.equal(last.subject, 'Inline amended');
		assert.equal(before.subject, 'add inline', 'the last commit was amended');
		assert.equal((await repo.getContent('HEAD', 'inline.txt')).toString(), '1\nX\n3\n4\n5\n6\n7\nY\n');

		fs.writeFileSync(abs, '1\nA\n3\n4\n5\nB\n7\nY\n');
		await repo.refresh();
		await waitFor(() => doc.getText() === '1\nA\n3\n4\n5\nB\n7\nY\n', 'editor reloaded');
		const list = cl.create('Lines list');
		api._test.setDialogResponder((spec) => (spec.fields.some((f) => f.id === 'changelist') ? (dialogs.push(spec.title), { button: 'ok', values: { changelist: 'Lines list', comment: '', active: false } }) : spec.title === 'Rollback Changes' ? (dialogs.push(spec.title), undefined) : undefined));
		const caretAt = async (line: number, from: number, to: number) => {
			await vscode.window.showTextDocument(doc, { selection: new vscode.Range(line, from, line, to), preserveFocus: false });
			await waitFor(() => vscode.window.activeTextEditor?.document === doc && vscode.window.activeTextEditor.selection.start.line === line, `caret in line ${line + 1} of the active editor`);
		};
		await caretAt(1, 0, 1);
		await vscode.commands.executeCommand('changeline.moveLinesToChangelist');
		const { chunkKey, diffLines, splitLines } = await import('../../shared/diff');
		const oldLines = splitLines('1\nX\n3\n4\n5\n6\n7\nY\n');
		const newLines = splitLines(doc.getText());
		const keys = diffLines(oldLines, newLines).map((c) => chunkKey(c, oldLines, newLines));
		assert.equal(cl.chunkListOf(abs, keys[0]), list.id, 'the change at the selection moved');
		assert.notEqual(cl.chunkListOf(abs, keys[1]), list.id, 'the other change stayed');

		await caretAt(5, 1, 1);
		await vscode.commands.executeCommand('changeline.rollbackLines');
		assert.equal(doc.getText(), '1\nA\n3\n4\n5\n6\n7\nY\n', 'Rollback Lines reverted only the change at the caret');
		await caretAt(3, 0, 0);
		await vscode.commands.executeCommand('changeline.rollbackLines');
		assert.deepEqual(dialogs, ['Move Change to Another Changelist', 'Rollback Changes'], 'without a change at the caret the file is rolled back');
		const bindings = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.keybindings as { command: string; key: string; when: string }[];
		assert.ok(bindings.some((k) => k.command === 'changeline.rollbackLines' && k.key === 'ctrl+alt+z' && /editorTextFocus/.test(k.when)), 'Ctrl+Alt+Z in the editor runs Rollback Lines');
		await doc.save();
		cl.remove(list.id);
	} finally {
		restoreBox();
		api._test.setDialogResponder(undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.restore(['inline.txt']).catch(() => undefined);
		commit.setMessage('');
		await repo.refresh();
	}
});

test('parity: changelists created automatically for Revert Commit and a conflicted cherry-pick; Revert Selected Changes asks for the changelist and prepares a commit', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	const commit = api._test.commit;
	await vscode.commands.executeCommand('changeline.showLog');
	const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	const logId = c.id;
	c.setSelection([]);
	const original = repo.state.branch!;
	const restore = stubWindow({ info: () => undefined, warning: (_m, items) => items[0] });
	const asked: string[] = [];
	try {
		await setting('changelists.createAutomatically', true);
		await commitFile('auto-rv.txt', 'a\n', 'auto rv base');
		const reverted = await commitFile('auto-rv.txt', 'b\n', 'auto rv change');
		await vscode.commands.executeCommand('changeline.log.revertCommit', { logId, hash: reverted });
		const rvList = await waitFor(() => cl.findByName('Revert "auto rv change"'), 'changelist of the reverted commit');
		assert.equal(cl.listOf(repo.absolutePath('auto-rv.txt')).id, rvList.id);
		assert.match(commit.message, /^Revert "auto rv change"/);
		await repo.restore(['auto-rv.txt'], 'HEAD', { staged: true, worktree: true });
		cl.remove(rvList.id);

		await commitFile('auto-cp.txt', 'base\n', 'auto cp base');
		await repo.run(['checkout', '-q', '-b', 'auto-cp-side']);
		const side = await commitFile('auto-cp.txt', 'side\n', 'auto cp side');
		await repo.run(['checkout', '-q', original]);
		await commitFile('auto-cp.txt', 'main\n', 'auto cp main');
		await vscode.commands.executeCommand('changeline.log.cherryPick', { logId, hash: side });
		const cpList = await waitFor(() => cl.findByName('auto cp side'), 'changelist of the conflicted cherry-pick');
		assert.equal(cl.listOf(repo.absolutePath('auto-cp.txt')).id, cpList.id);
		await repo.abortOperation();
		await repo.refresh();
		cl.remove(cpList.id);

		await setting('changelists.createAutomatically', undefined);
		await commitFile('auto-rs.txt', 'one\n', 'auto rs base');
		const changed = await commitFile('auto-rs.txt', 'one\ntwo\n', 'auto rs change');
		api._test.setDialogResponder((spec) => (spec.title === 'Select Target Changelist' ? (asked.push(String(spec.fields[0].value)), { button: 'ok', values: { changelist: 'Reverted here', comment: '', active: false, trackContext: false } }) : undefined));
		c.setSelection([await repo.getCommit(changed)]);
		await vscode.commands.executeCommand('changeline.logFile.revertSelectedChanges', { logId, hash: changed, path: 'auto-rs.txt', status: 'M' });
		c.setSelection([]);
		assert.deepEqual(asked, ['Revert "auto rs change"'], 'the target changelist is asked for when reverting too');
		assert.equal(read('auto-rs.txt'), 'one\n');
		const abs = repo.absolutePath('auto-rs.txt');
		assert.equal(cl.listOf(abs).name, 'Reverted here');
		assert.equal(commit.message, `Revert "auto rs change"\n\nThis reverts the changes to auto-rs.txt made in commit ${changed}.`);
		await waitFor(() => api._test.changesView.includedFiles().map((f) => f.abs).join() === abs, 'only the reverted file is included').catch((e: Error) => {
			throw new Error(`${e.message}: ${api._test.changesView.includedFiles().map((f) => f.change.path).join(', ')}`);
		});
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		await setting('changelists.createAutomatically', undefined);
		await repo.abortOperation().catch(() => undefined);
		await repo.run(['checkout', '-q', original]).catch(() => undefined);
		await repo.run(['branch', '-D', 'auto-cp-side']).catch(() => undefined);
		await repo.restore(['auto-rs.txt']).catch(() => undefined);
		for (const name of ['Reverted here', 'auto cp side', 'Revert "auto rv change"']) {
			const l = cl.findByName(name);
			if (l) {
				cl.remove(l.id);
			}
		}
		commit.setMessage('');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.refresh();
	}
});

test('parity: gutter colors from the color customizations, added and modified files of inactive changelists, ignored files in the Explorer', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	const deco = api._test.decorations;
	const workbenchCfg = () => vscode.workspace.getConfiguration('workbench');
	const theme = workbenchCfg().get<string>('colorTheme', '');
	const colorOf = (abs: string) => ((deco.provideFileDecoration(vscode.Uri.file(abs)) as vscode.FileDecoration | undefined)?.color as { id?: string } | undefined)?.id;
	const list = cl.create('Inactive colors');
	const gitignore = path.join(ws, '.gitignore');
	const ignoreBefore = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8') : undefined;
	try {
		const before = await api._test.stagedMarkers.colors();
		await workbenchCfg().update('colorCustomizations', { 'changeline.gutterStagedModified': '#123456', [`[${theme}]`]: { 'changeline.gutterWhitespaceModified': '#654321' } }, vscode.ConfigurationTarget.Global);
		const after = await api._test.stagedMarkers.colors();
		assert.equal(after.modified, '#123456', 'the customized staged marker color');
		assert.equal(after.whitespace, '#654321', 'the color customized for the active theme');
		assert.equal(after.added, before.added, 'other markers keep their color');

		await commitFile('inactive-mod.txt', 'a\n', 'inactive base');
		fs.writeFileSync(repo.absolutePath('inactive-mod.txt'), 'b\n');
		fs.writeFileSync(repo.absolutePath('inactive-add.txt'), 'new\n');
		await repo.add(['inactive-add.txt']);
		await repo.refresh();
		await setting('changelists.highlightInactive', true);
		cl.move([repo.absolutePath('inactive-mod.txt'), repo.absolutePath('inactive-add.txt')], list.id);
		await waitFor(() => colorOf(repo.absolutePath('inactive-add.txt')) === 'changeline.addedInactiveChangelistForeground', 'added in not active changelist');
		assert.equal(colorOf(repo.absolutePath('inactive-mod.txt')), 'changeline.modifiedInactiveChangelistForeground', 'modified in not active changelist');

		fs.writeFileSync(gitignore, `${ignoreBefore ?? ''}\n*.parity-log\nparity-ignored-dir/\n`);
		fs.mkdirSync(path.join(ws, 'parity-ignored-dir', 'sub'), { recursive: true });
		fs.writeFileSync(path.join(ws, 'parity-ignored-dir', 'sub', 'x.txt'), 'x\n');
		fs.writeFileSync(path.join(ws, 'build.parity-log'), 'log\n');
		await repo.refresh();
		await deco.updateIgnored();
		assert.equal(colorOf(path.join(ws, 'build.parity-log')), undefined, 'off without Explorer decorations');
		await setting('decorations.explorer', true);
		await deco.updateIgnored();
		await waitFor(() => colorOf(path.join(ws, 'build.parity-log')) === 'changeline.ignoredForeground', 'an ignored file');
		assert.equal(colorOf(path.join(ws, 'parity-ignored-dir', 'sub', 'x.txt')), 'changeline.ignoredForeground', 'a file in an ignored folder');
		assert.equal(colorOf(path.join(ws, 'parity-ignored-dir')), 'changeline.ignoredForeground', 'the ignored folder');
		assert.notEqual(colorOf(path.join(ws, 'a.txt')), 'changeline.ignoredForeground', 'a tracked file is not ignored');
	} finally {
		await workbenchCfg().update('colorCustomizations', undefined, vscode.ConfigurationTarget.Global);
		await setting('changelists.highlightInactive', undefined);
		await setting('decorations.explorer', undefined);
		cl.remove(list.id);
		if (ignoreBefore === undefined) {
			fs.rmSync(gitignore, { force: true });
		} else {
			fs.writeFileSync(gitignore, ignoreBefore);
		}
		await removeTree(path.join(ws, 'parity-ignored-dir'));
		fs.rmSync(path.join(ws, 'build.parity-log'), { force: true });
		await repo.run(['rm', '-q', '-f', '--cached', '--ignore-unmatch', 'inactive-add.txt']);
		fs.rmSync(repo.absolutePath('inactive-add.txt'), { force: true });
		await repo.run(['checkout', '--', 'inactive-mod.txt']);
		await repo.refresh();
	}
});

test('parity: Shelve Silently per changelist, Save to Shelf, Unshelve Silently, Restore single files, Stash from Local Changes, diff pane and Ctrl+D of the Shelve dialog', async () => {
	const repo = mainRepo();
	const s = api._test.services();
	const cl = s.changelists;
	const view = api._test.changesView;
	const pkg = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.menus;
	const listA = cl.create('Shelf list A');
	const infos: string[] = [];
	const restore = stubWindow({ info: (m) => (infos.push(m), undefined) });
	const created: string[] = [];
	try {
		api._test.commit.setMessage('');
		await commitFile('shelf-a.txt', 'a\n', 'shelf a');
		await commitFile('shelf-b.txt', 'b\n', 'shelf b');
		fs.writeFileSync(repo.absolutePath('shelf-a.txt'), 'a changed\n');
		fs.writeFileSync(repo.absolutePath('shelf-b.txt'), 'b changed\n');
		await repo.refresh();
		cl.move([repo.absolutePath('shelf-a.txt')], listA.id);
		const a = await waitFor(() => view.allFiles().find((f) => f.change.path === 'shelf-a.txt' && f.listId === listA.id), 'shelf-a.txt in list A');
		const b = await waitFor(() => view.allFiles().find((f) => f.change.path === 'shelf-b.txt'), 'shelf-b.txt listed');

		let spec: import('../../shared/types').DialogSpec | undefined;
		let preview: ((field: string, value: string) => Promise<import('../../shared/types').DiffPreviewData | undefined>) | undefined;
		api._test.setDialogResponder((sp, p) => ((spec = sp), (preview = p), undefined));
		await vscode.commands.executeCommand('changeline.changes.shelve', a, [a, b]);
		assert.equal(spec?.extraButtons?.find((x) => x.id === 'diff')?.key, 'Ctrl+D', 'Show Differences on Ctrl+D');
		assert.ok(spec?.fields.some((f) => f.type === 'diffPreview'), 'a diff pane in the dialog');
		const list = spec!.fields.find((f) => f.type === 'checklist' && f.options?.some((o) => o.label.endsWith('shelf-b.txt')))!;
		const shown = await preview!(list.id, list.options!.find((o) => o.label.endsWith('shelf-b.txt'))!.value);
		assert.deepEqual([shown?.path, shown?.left, shown?.right], ['shelf-b.txt', 'b\n', 'b changed\n'], 'the pane shows the diff of the file');
		api._test.setDialogResponder(undefined);

		const before = new Set((await s.shelf.list()).map((l) => l.id));
		await vscode.commands.executeCommand('changeline.changes.saveToShelf', a, [a]);
		const saved = (await s.shelf.list()).filter((l) => !before.has(l.id));
		created.push(...saved.map((l) => l.id));
		assert.deepEqual(saved.map((l) => l.name), ['Shelf list A'], 'Save to Shelf names the shelf after the changelist');
		assert.equal(read('shelf-a.txt'), 'a changed\n', 'Save to Shelf keeps the local changes');

		const before2 = new Set((await s.shelf.list()).map((l) => l.id));
		await vscode.commands.executeCommand('changeline.changes.shelveSilently', a, [a, b]);
		const shelved = (await s.shelf.list()).filter((l) => !before2.has(l.id));
		created.push(...shelved.map((l) => l.id));
		assert.deepEqual(shelved.map((l) => l.name).sort(), [cl.active.name, 'Shelf list A'].sort(), 'one shelf per changelist of the files');
		assert.equal(read('shelf-a.txt'), 'a\n');
		assert.equal(read('shelf-b.txt'), 'b\n');

		await vscode.commands.executeCommand('changeline.shelf.unshelveSilently');
		assert.ok(infos.some((m) => /Select shelved changes/.test(m)), 'the toolbar button without a selection');
		const fromA = shelved.find((l) => l.name === 'Shelf list A')!;
		await vscode.commands.executeCommand('changeline.shelf.unshelveSilently', { type: 'list', list: fromA });
		assert.equal(read('shelf-a.txt'), 'a changed\n', 'Unshelve Silently');

		fs.writeFileSync(repo.absolutePath('shelf-c.txt'), 'c\n');
		const both = await s.shelf.shelve('Two files', [
			{ repo, change: { path: 'shelf-a.txt', status: 'M' } },
			{ repo, change: { path: 'shelf-c.txt', status: '?' } },
		]);
		created.push(both.id);
		await s.shelf.delete(both);
		const deleted = (await s.shelf.get(both.id))!;
		const file = deleted.repos[0].files.find((f) => f.path === 'shelf-c.txt')!;
		const before3 = new Set((await s.shelf.list()).map((l) => l.id));
		await vscode.commands.executeCommand('changeline.shelf.restore', { type: 'file', list: deleted, repoIndex: 0, file });
		const restored = (await s.shelf.list()).filter((l) => !before3.has(l.id));
		created.push(...restored.map((l) => l.id));
		assert.equal(restored.length, 1);
		assert.equal(restored[0].deleted, false, 'the file is back on the shelf');
		assert.deepEqual(restored[0].repos[0].files.map((f) => f.path), ['shelf-c.txt']);
		assert.match(await s.shelf.readPatch(restored[0]), /shelf-c\.txt/);
		assert.doesNotMatch(await s.shelf.readPatch(restored[0]), /shelf-a\.txt/, 'the patch of the restored list has only its file');
		assert.deepEqual((await s.shelf.get(both.id))!.repos[0].files.map((f) => f.path), ['shelf-a.txt'], 'the other file stays deleted');
		assert.ok((pkg['view/item/context'] as { command: string; when: string }[]).some((m) => m.command === 'changeline.shelf.restore' && m.when.includes('shelf(List|File|Dir);deleted')), 'Restore on files and folders');

		fs.writeFileSync(repo.absolutePath('shelf-b.txt'), 'b stashed\n');
		await repo.refresh();
		const bNode = await waitFor(() => view.allFiles().find((f) => f.change.path === 'shelf-b.txt'), 'shelf-b.txt changed');
		const stashes = (await repo.getStashes()).length;
		await vscode.commands.executeCommand('changeline.stashSilently', bNode);
		assert.equal((await repo.getStashes()).length, stashes + 1, 'Stash Silently from the context menu of Local Changes');
		await repo.stashApply('stash@{0}', { pop: true });
		assert.equal(read('shelf-b.txt'), 'b stashed\n');
		const items = pkg['view/item/context'] as { command: string; when: string }[];
		for (const id of ['changeline.stashChanges', 'changeline.stashSilently', 'changeline.changes.saveToShelf']) {
			assert.ok(items.some((m) => m.command === id && m.when.includes('view == changeline.changes')), `${id} in the Local Changes context menu`);
		}
		assert.ok((pkg['view/title'] as { command: string; when: string }[]).some((m) => m.command === 'changeline.changes.shelveSilently' && m.when === 'view == changeline.changes'), 'Shelve Silently on the Local Changes toolbar');
		assert.ok((pkg['view/title'] as { command: string; when: string }[]).some((m) => m.command === 'changeline.shelf.unshelveSilently' && m.when === 'view == changeline.shelf'), 'Unshelve Silently on the Shelf toolbar');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		for (const id of created) {
			const l = await s.shelf.get(id);
			if (l) {
				l.deleted = true;
				await s.shelf.delete(l);
			}
		}
		cl.remove(listA.id);
		await repo.run(['checkout', '--', 'shelf-a.txt', 'shelf-b.txt']).catch(() => undefined);
		fs.rmSync(repo.absolutePath('shelf-c.txt'), { force: true });
		await repo.refresh();
	}
});

test('parity: Create Patch from Local Changes with files and commit message; Apply Patch with Remove All and Restore Leading Directory, Ctrl+D', async () => {
	const repo = mainRepo();
	const cl = api._test.services().changelists;
	const view = api._test.changesView;
	const os = await import('os');
	const out = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-cp-'));
	const w = vscode.window as any;
	const save = w.showSaveDialog;
	let suggested = '';
	w.showSaveDialog = async (o: vscode.SaveDialogOptions) => ((suggested = path.basename(o.defaultUri!.fsPath)), vscode.Uri.file(path.join(out, suggested)));
	const restore = stubWindow({ info: () => undefined });
	const specs: import('../../shared/types').DialogSpec[] = [];
	try {
		await commitFile('cp-one.txt', 'one\n', 'cp one');
		await commitFile('cp-two.txt', 'two\n', 'cp two');
		fs.writeFileSync(repo.absolutePath('cp-one.txt'), 'one changed\n');
		fs.writeFileSync(repo.absolutePath('cp-two.txt'), 'two changed\n');
		await repo.refresh();
		const one = await waitFor(() => view.allFiles().find((f) => f.change.path === 'cp-one.txt'), 'cp-one.txt listed');
		const two = await waitFor(() => view.allFiles().find((f) => f.change.path === 'cp-two.txt'), 'cp-two.txt listed');
		cl.includeOnly([one.abs]);
		await waitFor(() => view.includedFiles().length === 1, 'only cp-one.txt included');
		let shown: import('../../shared/types').DiffPreviewData | undefined;
		api._test.setDialogResponder((spec, preview): DialogResult | undefined => {
			specs.push(spec);
			if (spec.title === 'Create Patch from Local Changes') {
				void preview?.('files', two.id).then((d) => (shown = d));
				return { button: 'ok', values: { files: [one.id, two.id], message: 'Fix both files\n\nWith a body' } };
			}
			return spec.title === 'Create Patch' ? { button: 'ok', values: { target: 'file', base: repo.root, reverse: false, encoding: 'UTF-8' } } : undefined;
		});
		await vscode.commands.executeCommand('changeline.changes.createPatch');
		const dialog = specs.find((s) => s.title === 'Create Patch from Local Changes')!;
		const files = dialog.fields.find((f) => f.id === 'files')!;
		assert.ok(files.options!.some((o) => o.value === two.id), 'every change is listed');
		assert.ok((files.value as string[]).includes(one.id) && !(files.value as string[]).includes(two.id), 'the included changes are checked');
		assert.ok(dialog.fields.some((f) => f.id === 'message' && f.type === 'textarea'), 'a commit message field');
		assert.equal(suggested, 'Fix_both_files.patch', 'the first line of the message names the patch file');
		const written = fs.readFileSync(path.join(out, suggested), 'utf8');
		assert.match(written, /\+one changed/);
		assert.match(written, /\+two changed/, 'the checked files are in the patch');
		await waitFor(() => shown?.right === 'two changed\n', 'the diff pane of the dialog');

		specs.length = 0;
		const patch = 'diff --git a/deep/dir/pa.txt b/deep/dir/pa.txt\nnew file mode 100644\n--- /dev/null\n+++ b/deep/dir/pa.txt\n@@ -0,0 +1 @@\n+leading dirs\n';
		const buttons = ['removeAllDirs', 'restoreDir', 'removeAllDirs', 'ok'];
		api._test.setDialogResponder((spec) => {
			if (spec.title !== 'Apply Patch') {
				return undefined;
			}
			specs.push(spec);
			return { button: buttons.shift() ?? 'cancel', values: { files: ['deep/dir/pa.txt'], changelist: cl.active.name, strip: '1', directory: '', threeWay: false, index: false } };
		});
		await vscode.env.clipboard.writeText(patch);
		await vscode.commands.executeCommand('changeline.applyPatchFromClipboard', repo);
		const labels = specs.map((s) => s.fields.find((f) => f.id === 'files')!.options![0].label);
		assert.deepEqual(labels, ['deep/dir/pa.txt', 'deep/dir/pa.txt → pa.txt', 'deep/dir/pa.txt', 'deep/dir/pa.txt → pa.txt']);
		assert.deepEqual(specs.map((s) => s.extraButtons!.some((b) => b.id === 'restoreDir')), [false, true, false, true], 'Restore Leading Directory undoes one step');
		assert.equal(specs[0].extraButtons!.find((b) => b.id === 'preview')?.key, 'Ctrl+D', 'Show Diff on Ctrl+D');
		assert.equal(read('pa.txt'), 'leading dirs\n', 'applied without the leading directories');
		assert.ok(!fs.existsSync(path.join(ws, 'deep')));
	} finally {
		restore();
		w.showSaveDialog = save;
		api._test.setDialogResponder(undefined);
		await removeTree(out);
		fs.rmSync(path.join(ws, 'pa.txt'), { force: true });
		await repo.run(['checkout', '--', 'cp-one.txt', 'cp-two.txt']).catch(() => undefined);
		await repo.refresh();
	}
});

test('parity: Configure Issue Navigation lists the links, adds JIRA and YouTrack patterns, adds, edits and removes a link with a preview', async () => {
	const rules = () => vscode.workspace.getConfiguration('changeline').get<{ pattern: string; link: string }[]>('issueNavigation', []);
	const picks: ((items: vscode.QuickPickItem[]) => vscode.QuickPickItem | string | undefined)[] = [];
	const byLabel = (text: string) => (items: any[]) => items.find((i) => (typeof i === 'string' ? i : i.label).includes(text));
	const inputs: string[] = [];
	const restore = stubWindow({ quickPick: (items) => picks.shift()?.(items), inputBox: () => inputs.shift() });
	const hints: string[] = [];
	try {
		picks.push(byLabel('Add JIRA Pattern'), () => undefined);
		inputs.push('https://jira.example.com/');
		await vscode.commands.executeCommand('changeline.configureIssueNavigation');
		assert.deepEqual(rules(), [{ pattern: '\\b[A-Z][A-Z0-9_]+-\\d+\\b', link: 'https://jira.example.com/browse/$0' }]);

		picks.push(byLabel('Add YouTrack Pattern'), byLabel('Add Issue Navigation Link'), () => undefined);
		inputs.push('https://yt.example.com');
		api._test.setDialogResponder((spec, _p, validate) => {
			if (spec.title !== 'Add Issue Navigation Link') {
				return undefined;
			}
			const values = { pattern: 'BUG(\\d+)', link: 'https://bugs.example.com/$1', example: 'Fix BUG42 and BUG7' };
			void Promise.resolve(validate?.(values, 'ok')).then((e) => hints.push(String(e?.['hint:example'])));
			return { button: 'ok', values };
		});
		await vscode.commands.executeCommand('changeline.configureIssueNavigation');
		assert.deepEqual(rules().map((r) => r.link), ['https://jira.example.com/browse/$0', 'https://yt.example.com/issue/$0', 'https://bugs.example.com/$1']);
		await waitFor(() => hints.length === 1, 'preview of the link');
		assert.equal(hints[0], 'BUG42 → https://bugs.example.com/42\nBUG7 → https://bugs.example.com/7', 'the dialog previews the links of the example');

		let listed: string[] = [];
		picks.push((items) => ((listed = items.filter((i) => i.kind !== vscode.QuickPickItemKind.Separator).map((i) => `${i.label}|${i.description ?? ''}`)), items.find((i) => i.label === 'BUG(\\d+)')), byLabel('Edit'), () => undefined);
		api._test.setDialogResponder((spec) => (spec.title === 'Edit Issue Navigation Link' ? { button: 'ok', values: { pattern: 'BUG-(\\d+)', link: 'https://bugs.example.com/$1', example: '' } } : undefined));
		await vscode.commands.executeCommand('changeline.configureIssueNavigation');
		assert.ok(listed.includes('BUG(\\d+)|https://bugs.example.com/$1'), `the links are listed: ${listed.join(', ')}`);
		assert.equal(rules()[2].pattern, 'BUG-(\\d+)', 'Edit');

		picks.push(byLabel('BUG-('), byLabel('Remove'), () => undefined);
		await vscode.commands.executeCommand('changeline.configureIssueNavigation');
		assert.equal(rules().length, 2, 'Remove');
	} finally {
		restore();
		api._test.setDialogResponder(undefined);
		const cfg = vscode.workspace.getConfiguration('changeline');
		await cfg.update('issueNavigation', undefined, vscode.ConfigurationTarget.Workspace);
		await cfg.update('issueNavigation', undefined, vscode.ConfigurationTarget.Global);
	}
});

test('parity: Add asks to force-add ignored files (Cancel skips only them), from the Explorer and Local Changes; Ctrl+Alt+A in the Explorer', async () => {
	const repo = mainRepo();
	const view = api._test.changesView;
	const exclude = path.join(repo.commonDir, 'info', 'exclude');
	const excludeBefore = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : undefined;
	const asked: string[] = [];
	let answer: string | undefined;
	const restore = stubWindow({ warning: (m) => (asked.push(m), answer) });
	const files = ['add-plain.txt', 'add-one.parity-ign', 'add-two.parity-ign', 'add-three.parity-ign', 'add-keyed.txt'];
	const staged = async () => (await repo.run(['diff', '--cached', '--name-only'])).stdout.split('\n').filter(Boolean);
	try {
		fs.mkdirSync(path.dirname(exclude), { recursive: true });
		fs.writeFileSync(exclude, `${excludeBefore ?? ''}\n*.parity-ign\n`);
		for (const f of files) {
			fs.writeFileSync(repo.absolutePath(f), `${f}\n`);
		}
		await repo.refresh();
		answer = undefined;
		await vscode.commands.executeCommand('changeline.addFile', vscode.Uri.file(repo.absolutePath('add-plain.txt')), [vscode.Uri.file(repo.absolutePath('add-plain.txt')), vscode.Uri.file(repo.absolutePath('add-one.parity-ign'))]);
		assert.ok(asked.some((m) => /1 file is ignored by Git\. Add it anyway\?/.test(m)), asked.join(' | '));
		assert.deepEqual((await staged()).filter((f) => files.includes(f)), ['add-plain.txt'], 'Cancel skipped only the ignored file');
		answer = 'Add Anyway';
		await vscode.commands.executeCommand('changeline.addFile', vscode.Uri.file(repo.absolutePath('add-one.parity-ign')), [vscode.Uri.file(repo.absolutePath('add-one.parity-ign'))]);
		assert.ok((await staged()).includes('add-one.parity-ign'), 'Add Anyway force-added the ignored file');

		await setting('changes.showIgnored', true);
		for (const r of api._test.services().repos.repositories) {
			r.showIgnored = true;
		}
		await repo.refresh();
		const two = await waitFor(() => view.allFiles().find((f) => f.group === 'ignored' && f.change.path === 'add-two.parity-ign'), 'ignored file listed');
		const three = await waitFor(() => view.allFiles().find((f) => f.group === 'ignored' && f.change.path === 'add-three.parity-ign'), 'second ignored file listed');
		asked.length = 0;
		answer = undefined;
		await vscode.commands.executeCommand('changeline.changes.addToVcs', two, [two]);
		assert.ok(asked.some((m) => /1 file is ignored by Git/.test(m)), 'Local Changes asks too');
		assert.ok(!(await staged()).includes('add-two.parity-ign'));
		answer = 'Add Anyway';
		await vscode.commands.executeCommand('changeline.changes.addToVcs', two, [two, three]);
		assert.ok(asked.some((m) => /2 files are ignored by Git\. Add them anyway\?/.test(m)), asked.join(' | '));
		assert.deepEqual((await staged()).filter((f) => f.endsWith('.parity-ign')).sort(), ['add-one.parity-ign', 'add-three.parity-ign', 'add-two.parity-ign']);

		const bindings = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.keybindings as { command: string; key: string; when: string; args?: { explorerSelection?: boolean } }[];
		assert.ok(bindings.some((k) => k.command === 'changeline.addFile' && k.key === 'ctrl+alt+a' && /filesExplorerFocus/.test(k.when) && k.args?.explorerSelection), 'Ctrl+Alt+A in the Explorer');
		await vscode.env.clipboard.writeText('kept clipboard');
		await vscode.window.showTextDocument(vscode.Uri.file(repo.absolutePath('add-keyed.txt')));
		await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(repo.absolutePath('add-keyed.txt')));
		await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer');
		await vscode.commands.executeCommand('changeline.addFile', { explorerSelection: true });
		assert.ok((await staged()).includes('add-keyed.txt'), 'the file selected in the Explorer was added');
		assert.equal(await vscode.env.clipboard.readText(), 'kept clipboard', 'the clipboard is restored');
	} finally {
		restore();
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await setting('changes.showIgnored', undefined);
		for (const r of api._test.services().repos.repositories) {
			r.showIgnored = false;
		}
		await repo.run(['rm', '-q', '-f', '--cached', '--ignore-unmatch', ...files]).catch(() => undefined);
		for (const f of files) {
			fs.rmSync(repo.absolutePath(f), { force: true });
		}
		if (excludeBefore === undefined) {
			fs.rmSync(exclude, { force: true });
		} else {
			fs.writeFileSync(exclude, excludeBefore);
		}
		await repo.refresh();
	}
});

test('parity: Ctrl+D in the Explorer compares the selected file with a chosen one', async () => {
	const repo = mainRepo();
	const a = repo.absolutePath('ctrl-d-a.txt');
	const b = repo.absolutePath('ctrl-d-b.txt');
	fs.writeFileSync(a, 'one\n');
	fs.writeFileSync(b, 'two\n');
	const w = vscode.window as any;
	const open = w.showOpenDialog;
	w.showOpenDialog = async () => [vscode.Uri.file(b)];
	try {
		const bindings = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.keybindings as { command: string; key: string; when: string; args?: { explorerSelection?: boolean } }[];
		assert.ok(bindings.some((k) => k.command === 'changeline.compareFiles' && k.key === 'ctrl+d' && /filesExplorerFocus/.test(k.when) && k.args?.explorerSelection), 'Ctrl+D in the Explorer');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.window.showTextDocument(vscode.Uri.file(a));
		await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(a));
		await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer');
		await vscode.commands.executeCommand('changeline.compareFiles', { explorerSelection: true });
		const panel = await waitFor(() => api._test.diffPanel(), 'diff of the file selected in the Explorer and the chosen one');
		assert.ok(panel, 'diff opened');
	} finally {
		w.showOpenDialog = open;
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		fs.rmSync(a, { force: true });
		fs.rmSync(b, { force: true });
		await repo.refresh();
	}
});

export function run(): Promise<void> {
	return runAll();
}
