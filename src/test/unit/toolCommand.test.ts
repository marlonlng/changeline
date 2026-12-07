import { strict as assert } from 'node:assert';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { gitToolConfig, launcherScripts, matchesToolPattern, parseToolQuery, toolCommand, toolQuery } from '../../shared/toolCommand';

/** The query as the URI handler gets it: VS Code decodes the query of a link once (like Uri.parse). */
const received = (url: string) => decodeURIComponent(url.slice(url.indexOf('?') + 1));

test('tool links survive paths with + & % # and spaces', () => {
	const tricky = '/tmp/a b+c&d=e%20f#g.txt';
	assert.deepEqual(parseToolQuery(received(`vscode://x.y/diff?${toolQuery({ left: tricky, right: '/tmp/r.txt', third: undefined })}`)), { left: tricky, right: '/tmp/r.txt' });
	assert.deepEqual(parseToolQuery('left=/tmp/plain+name.txt&right=/tmp/100%.txt'), { left: '/tmp/plain+name.txt', right: '/tmp/100%.txt' }, 'hand-written links with plain paths');
	assert.deepEqual(parseToolQuery(''), {});
});

test('launchers encode absolute paths, pass them to the VS Code CLI and exit with the code of the result', { skip: process.platform === 'win32' }, () => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-launcher-')));
	try {
		const capture = path.join(dir, 'url.txt');
		const fake = path.join(dir, 'fake-code');
		const js = path.join(dir, 'fake.js');
		fs.writeFileSync(js, `const fs = require('fs'); const url = process.argv[3]; fs.writeFileSync(${JSON.stringify(capture)}, url); const q = decodeURIComponent(url.slice(url.indexOf('?') + 1)); const done = decodeURIComponent(q.split('&').find((p) => p.startsWith('done=')).slice(5)); setTimeout(() => fs.writeFileSync(done, '3\\n'), 200);`);
		fs.writeFileSync(fake, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(js)} "$@"\n`, { mode: 0o755 });
		const scripts = launcherScripts(fake, 'vscode://marlonlange.changeline', process.platform);
		assert.deepEqual(Object.keys(scripts).sort(), ['changeline-diff', 'changeline-merge']);
		for (const [name, text] of Object.entries(scripts)) {
			fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 });
		}
		const name = 'a b+c&d%e#f ä.txt';
		const diff = cp.spawnSync(path.join(dir, 'changeline-diff'), [name, '/abs/right.txt', 'third.txt'], { cwd: dir, env: { ...process.env, PWD: dir } });
		assert.equal(diff.status, 3, `exit code of the result: ${diff.stderr}`);
		const url = fs.readFileSync(capture, 'utf8');
		assert.ok(url.startsWith('vscode://marlonlange.changeline/diff?done='));
		const params = parseToolQuery(received(url));
		assert.deepEqual([params.left, params.right, params.third], [path.join(dir, name), '/abs/right.txt', path.join(dir, 'third.txt')]);
		assert.ok(!fs.existsSync(params.done), 'the done file is removed');

		const merge = cp.spawnSync(path.join(dir, 'changeline-merge'), ['l.txt', 'r.txt', 'out.txt'], { cwd: dir, env: { ...process.env, PWD: dir } });
		assert.equal(merge.status, 3);
		const m = parseToolQuery(received(fs.readFileSync(capture, 'utf8')));
		assert.deepEqual([m.local, m.remote, m.base, m.output], [path.join(dir, 'l.txt'), path.join(dir, 'r.txt'), undefined, path.join(dir, 'out.txt')], 'without a base');
		assert.equal(cp.spawnSync(path.join(dir, 'changeline-merge'), ['only-one'], { cwd: dir }).status, 2, 'usage error');
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

const powershell = ['pwsh', 'powershell'].find((exe) => cp.spawnSync(exe, ['-NoProfile', '-Command', 'exit 0']).status === 0);

test('Windows launchers run: the PowerShell script (and on Windows the .cmd files) encode the paths and pass on the exit code', { skip: process.platform !== 'win32' && !powershell ? 'no PowerShell on this machine' : false }, () => {
	const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-winlauncher-')));
	try {
		const capture = path.join(dir, 'url.txt');
		const js = path.join(dir, 'fake.js');
		fs.writeFileSync(js, `const fs = require('fs'); const url = process.argv[3]; fs.writeFileSync(${JSON.stringify(capture)}, url); const q = decodeURIComponent(url.slice(url.indexOf('?') + 1)); const done = decodeURIComponent(q.split('&').find((p) => p.startsWith('done=')).slice(5)); setTimeout(() => fs.writeFileSync(done, '4\\n'), 200);`);
		const fake = path.join(dir, process.platform === 'win32' ? 'fake-code.cmd' : 'fake-code');
		fs.writeFileSync(fake, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(js)} "$@"\n`, { mode: 0o755 });
		const scripts = launcherScripts(fake, 'vscode://marlonlange.changeline', 'win32');
		for (const [name, text] of Object.entries(scripts)) {
			fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 });
		}
		const name = 'a b+c&d%e#f ä.txt';
		const run = (kind: 'diff' | 'merge', args: string[]) =>
			process.platform === 'win32'
				? cp.spawnSync('cmd.exe', ['/d', '/c', path.join(dir, `changeline-${kind}.cmd`), ...args], { cwd: dir })
				: cp.spawnSync(powershell!, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'changeline-tool.ps1'), kind, ...args], { cwd: dir });
		const diff = run('diff', [name, 'right.txt']);
		assert.equal(diff.status, 4, `exit code of the result: ${diff.stderr}`);
		const params = parseToolQuery(received(fs.readFileSync(capture, 'utf8')));
		assert.deepEqual([params.left, params.right], [path.join(dir, name), path.join(dir, 'right.txt')]);
		assert.ok(!fs.existsSync(params.done), 'the done file is removed');
		const merge = run('merge', ['l.txt', 'r.txt', 'b.txt', 'out.txt']);
		assert.equal(merge.status, 4);
		const m = parseToolQuery(received(fs.readFileSync(capture, 'utf8')));
		assert.deepEqual([m.local, m.remote, m.base, m.output], ['l.txt', 'r.txt', 'b.txt', 'out.txt'].map((f) => path.join(dir, f)));
		assert.equal(run('merge', ['only-one']).status, 2, 'usage error');
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('launchers for Windows and the Git settings for difftool and mergetool', () => {
	const win = launcherScripts('C:\\Program Files\\Code\\bin\\code.cmd', 'vscode://marlonlange.changeline', 'win32');
	assert.ok(win['changeline-diff.cmd'].includes('changeline-tool.ps1" diff %*'));
	assert.ok(win['changeline-tool.ps1'].includes("$cli = 'C:\\Program Files\\Code\\bin\\code.cmd'"));
	assert.ok(win['changeline-tool.ps1'].includes(`'" --open-url "' + $url + '""'`), 'cmd.exe gets the link in quotes, so & does not split it');
	const cfg = Object.fromEntries(gitToolConfig('/home/me/bin', 'linux'));
	assert.deepEqual([cfg['diff.tool'], cfg['merge.tool'], cfg['mergetool.changeline.trustExitCode']], ['changeline', 'changeline', 'true']);
	assert.equal(cfg['mergetool.changeline.cmd'], '"/home/me/bin/changeline-merge" "$LOCAL" "$REMOTE" "$BASE" "$MERGED"');
	assert.equal(Object.fromEntries(gitToolConfig('C:\\x', 'win32'))['difftool.changeline.cmd'], '"C:/x/changeline-diff.cmd" "$LOCAL" "$REMOTE"');
});

test('toolCommand fills and quotes the placeholders of an external tool', () => {
	assert.equal(toolCommand('tool $LEFT $RIGHT --title $LEFT_TITLE', { LEFT: '/tmp/a b', RIGHT: "/tmp/it's", LEFT_TITLE: 'HEAD' }, 'linux'), `tool '/tmp/a b' '/tmp/it'\\''s' --title 'HEAD'`);
	assert.equal(toolCommand('merge $BASE $OUTPUT', { BASE: 'C:\\x "y"', OUTPUT: 'o' }, 'win32'), 'merge "C:\\x ""y""" "o"');
});

test('matchesToolPattern: wildcards and several patterns', () => {
	assert.ok(matchesToolPattern('logo.PNG', '*.png;*.jpg'));
	assert.ok(matchesToolPattern('a.jpg', '*.png, *.jpg'));
	assert.ok(!matchesToolPattern('a.txt', '*.png;*.jpg'));
	assert.ok(matchesToolPattern('data1.csv', 'data?.csv'));
	assert.ok(!matchesToolPattern('data10.csv', 'data?.csv'));
});
