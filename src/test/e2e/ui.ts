import { strict as assert } from 'assert';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ChangelineApi } from '../../extension';
import { EXTENSION_ID, removeTree, runAll, test, waitFor } from './harness';
import type { DialogOverlay } from '../../webviews/dialogOverlay';
import { assertLayout } from './layoutCheck';
import { clickAt, closeCdp, emulateFocus, pressKey, setWindowSize, Webview, webview, workbench } from './webview';


const ws = process.env['CHANGELINE_E2E_WORKSPACE']!;
let api: ChangelineApi;

const repo = () => api._test.services().repos.repositories.find((r) => fs.realpathSync.native(r.root) === fs.realpathSync.native(ws))!;
const read = (rel: string) => fs.readFileSync(path.join(ws, rel), 'utf8');
const closeAll = () => vscode.commands.executeCommand('workbench.action.closeAllEditors');

async function commitFile(rel: string, content: string, message: string): Promise<void> {
	fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
	fs.writeFileSync(path.join(ws, rel), content);
	await repo().stage([rel]);
	await repo().commit({ message });
	await repo().refresh();
}

/** Waits until Local Changes shows the file as modified (not a stale node from before a commit). */
async function changed(rel: string) {
	await repo().refresh();
	const abs = repo().absolutePath(rel);
	return waitFor(() => api._test.changesView.allFiles().find((f) => f.abs === abs && f.change.status === 'M'), `${rel} modified in Local Changes`);
}

const codeLines = (edit: (lines: string[]) => void) => {
	const lines = Array.from({ length: 40 }, (_, i) => `export const value${i} = ${i};`);
	lines[2] = 'export function greet(name: string): string { return "Hello " + name; }';
	edit(lines);
	return lines.join('\n') + '\n';
};

test('activates', async () => {
	api = (await vscode.extensions.getExtension(EXTENSION_ID)!.activate()) as ChangelineApi;
	await waitFor(() => api.repositories().length === 1, 'repository');
});

test('diff viewer: highlighting, word diff, whitespace, collapse, F7, unified, include and revert', async () => {
	await commitFile('src/code.ts', codeLines(() => undefined), 'add code');
	fs.writeFileSync(path.join(ws, 'src/code.ts'), codeLines((l) => {
		l[2] = 'export function greet(name: string): string { return "Hi " + name; }';
		l[20] = '  ' + l[20];
		l[35] = 'export const value35 = 3500;';
	}));
	const node = await changed('src/code.ts');
	await vscode.commands.executeCommand('changeline.changes.open', node);
	const w = await webview('Diff: code.ts');
	await w.waitFor(
		`document.querySelectorAll('.diff-body.side .pane.r .ch').length === 3`,
		'three chunks side by side',
		10000,
		`({ rows: document.querySelectorAll('.pane.r .ch').length, body: document.querySelector('.diff-body')?.className, counter: document.querySelector('.jg-toolbar .counter:last-of-type')?.textContent, ws: document.querySelector('select[title="Whitespace"]')?.value, lines: [...document.querySelectorAll('.pane.r .ch .code')].map((e) => e.textContent.slice(0, 40)) })`,
	);
	assert.equal(await w.text('.jg-toolbar .counter:last-of-type'), '3 differences');
	assert.ok((await w.count('.diff-body .hl-keyword')) > 0, 'syntax highlighting');
	assert.ok((await w.count('.diff-body .ch .wd')) > 0, 'changed words are highlighted');
	const wordText = await w.eval<string[]>(`[...document.querySelectorAll('.diff-body .ch[data-chunk="0"] .wd')].map((e) => e.textContent)`);
	assert.deepEqual(wordText, ['Hello', 'Hi']);

	await w.select('select[title="Highlighting"]', 'lines');
	await w.waitFor(`document.querySelectorAll('.diff-body .ch .wd').length === 0 && document.querySelectorAll('.pane.r .ch').length === 3`, 'only lines highlighted');
	await w.select('select[title="Highlighting"]', 'chars');
	await w.waitFor(`[...document.querySelectorAll('.pane.r .ch[data-chunk="0"] .wd')].map((e) => e.textContent).join('|') === 'i'`, 'characters highlighted: Hello → Hi keeps H and the rest');
	await w.select('select[title="Highlighting"]', 'none');
	await w.waitFor(`document.querySelector('.diff-body.hl-none') !== null && getComputedStyle(document.querySelector('.pane.r .ch.mod')).backgroundColor === 'rgba(0, 0, 0, 0)'`, 'no highlighting');
	await w.select('select[title="Highlighting"]', 'words');
	await w.waitFor(`document.querySelectorAll('.diff-body .ch .wd').length > 0`, 'word highlighting on');

	await w.select('select[title="Whitespace"]', 'all');
	await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'whitespace-only change ignored');
	await w.select('select[title="Whitespace"]', 'emptyLines');
	await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'whitespace and empty lines ignored');
	await w.select('select[title="Whitespace"]', 'formatting');
	await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'formatting ignored');
	await w.select('select[title="Whitespace"]', 'none');
	await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 3`, 'whitespace change shown again');

	const collapsed = async () => w.count('.pane.r .fold');
	if ((await collapsed()) === 0) {
		await w.click('button[title="Collapse unchanged fragments"]');
	}
	await w.waitFor(`document.querySelectorAll('.pane.r .fold').length > 0`, 'unchanged fragments collapsed');
	const folds = await collapsed();
	await w.click('.pane.r .fold');
	await w.waitFor(`document.querySelectorAll('.pane.r .fold').length === ${folds - 1}`, 'fold expanded on click');
	await w.click('button[title="Collapse unchanged fragments"]');
	await w.waitFor(`document.querySelectorAll('.pane.r .fold').length === 0`, 'collapse off');

	const current = () => w.eval<string>(`document.querySelector('.pane.r .ch.current')?.dataset.chunk`);
	const first = Number(await current());
	await w.key('F7');
	await waitFor(async () => Number(await current()) === (first + 1) % 3, 'F7 moves to the next difference');
	await w.key('F7', { shift: true });
	await waitFor(async () => Number(await current()) === first, 'Shift+F7 moves back');

	await w.waitFor(`document.querySelectorAll('.jg-overview .mark').length === 3`, 'a mark per change in the scrollbar');
	const marks = await w.eval<{ cls: string; top: number }[]>(`[...document.querySelectorAll('.jg-overview .mark')].map((m) => ({ cls: m.className, top: m.getBoundingClientRect().top }))`);
	assert.ok(marks.every((m) => m.cls.includes('mod')), JSON.stringify(marks));
	assert.ok(marks[0].top < marks[1].top && marks[1].top < marks[2].top, `marks in the order of the changes: ${JSON.stringify(marks)}`);
	assert.equal(await w.eval<number>(`(() => { const b = document.querySelector('.pane.r'); return b.offsetWidth - b.clientWidth; })()`), 0, 'the overview replaces the native scrollbar');
	await w.eval(`document.querySelector('.jg-overview .mark[data-mark="2"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
	await w.waitFor(`document.querySelector('.pane.r .ch.current')?.dataset.chunk === '2' && document.querySelector('.jg-overview .mark.current')?.dataset.mark === '2'`, 'clicking a mark selects its change');
	await w.waitFor(`document.querySelector('.diff-body .bands path.current') !== null`, 'a band in the divider connects the selected change on both sides');
	const scrolled = await w.eval<{ left: number; right: number }>(`({ left: document.querySelector('.pane.l').scrollTop, right: document.querySelector('.pane.r').scrollTop })`);
	assert.ok(scrolled.right > 0 && Math.abs(scrolled.left - scrolled.right) < 2, `both sides scroll together: ${JSON.stringify(scrolled)}`);
	assert.equal(await w.eval<string>(`getComputedStyle(document.querySelector('.pane.r .code')).whiteSpace`), 'pre', 'long lines scroll instead of wrapping');
	const diffSetting = async (label: string) => {
		await w.click('button[title="Diff Settings"]');
		await w.clickText('.jg-menu .item', label);
	};
	await diffSetting('Use soft wraps');
	await w.waitFor(`document.querySelector('.diff-body.side.wrap') !== null && getComputedStyle(document.querySelector('.pane.r .code')).whiteSpace === 'pre-wrap'`, 'soft wraps on');
	await diffSetting('Use soft wraps');
	await w.waitFor(`document.querySelector('.diff-body.side.wrap') === null`, 'soft wraps off');
	await diffSetting('Show White Spaces');
	await w.waitFor(`document.querySelector('.diff-body.show-ws') !== null && document.querySelectorAll('.pane.r .ws').length > 0`, 'white spaces shown');
	await diffSetting('Show White Spaces');
	await diffSetting('Show Line Numbers');
	await w.waitFor(`getComputedStyle(document.querySelector('.pane.r .ln')).display === 'none'`, 'line numbers hidden');
	await diffSetting('Show Line Numbers');
	await diffSetting('Synchronize Scrolling');
	await w.eval(`document.querySelector('.pane.r').scrollTop = 0; document.querySelector('.pane.l').scrollTop = 0;`);
	await w.eval(`document.querySelector('.pane.r').scrollTop = 120`);
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(await w.eval<number>(`document.querySelector('.pane.l').scrollTop`), 0, 'without synchronized scrolling the left side stays');
	await diffSetting('Synchronize Scrolling');
	await diffSetting('Annotate with Git Blame');
	await w.waitFor(`[...document.querySelectorAll('.pane.l .ann')].some((e) => e.textContent.includes('E2E Tester')) && [...document.querySelectorAll('.pane.r .ch .ann')].some((e) => e.textContent.includes('Not Committed Yet'))`, 'blame annotations on both sides', 15000);
	await diffSetting('Annotate with Git Blame');
	await w.waitFor(`!document.querySelector('.diff-body .ann')`, 'annotations off');

	await w.key('d', { shift: true, meta: true, ctrl: true });
	await w.waitFor(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.includes('Synchronize Scrolling'))`, 'Ctrl/Cmd+Shift+D opens the diff settings');
	await w.clickText('.jg-menu .item', 'Show Indent Guides');
	await w.waitFor(`!!document.querySelector('.diff-body.indent-guides') && [...document.querySelectorAll('.pane.r .code[style]')].some((c) => c.style.getPropertyValue('--ind') === '2ch')`, 'indent guides for the indented line');
	await w.click('button[title="Diff Settings"]');
	await w.clickText('.jg-menu .item', 'Show Indent Guides');
	await w.waitFor(`!document.querySelector('.diff-body.indent-guides')`, 'indent guides off');

	await w.select('select[title="Viewer"]', 'unified');
	await w.waitFor(`document.querySelectorAll('.diff-body.unified .u-chunk').length === 3`, 'unified viewer');
	assert.ok((await w.count('.u-line.del')) >= 3 && (await w.count('.u-line.ins')) >= 3);
	await w.waitFor(`document.querySelectorAll('.jg-overview .mark.mod').length === 3`, 'marks in the unified viewer');
	await w.select('select[title="Viewer"]', 'side');
	await w.waitFor(`document.querySelectorAll('.diff-body.side .pane.r .ch').length === 3`, 'back to side by side');

	const cl = api._test.services().changelists;
	await w.click('.acts[data-acts="2"] input.inc');
	await waitFor(() => cl.getExcludedChunks(node.abs).size === 1, 'chunk excluded on the host');
	await w.waitFor(`document.querySelector('.pane.r .ch[data-chunk="2"]').classList.contains('excluded')`, 'chunk shown as excluded');
	await w.click('.acts[data-acts="2"] input.inc');
	await waitFor(() => cl.getExcludedChunks(node.abs).size === 0, 'chunk included again');

	await waitFor(
		async () => {
			if (read('src/code.ts').includes('"Hello "')) {
				return true;
			}
			await w.click('.acts[data-acts="0"] [data-action="revert"]');
			await new Promise((r) => setTimeout(r, 2000));
			return read('src/code.ts').includes('"Hello "');
		},
		'first chunk reverted on disk (clicked again when the viewer re-rendered the chunk under the click)',
		20000,
	);
	await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'two chunks left');
	await w.waitFor(`document.querySelectorAll('.jg-overview .mark').length === 2`, 'marks follow the remaining changes');
	assert.ok(read('src/code.ts').includes('value35 = 3500'), 'other chunks untouched');
	await closeAll();
});

test('diff viewer: Show Diff in the change popup of the editor selects that change', async () => {
	const uri = vscode.Uri.file(path.join(ws, 'src/code.ts'));
	const at = (line: number) => ({ originalStartLineNumber: line, originalEndLineNumber: line, modifiedStartLineNumber: line, modifiedEndLineNumber: line });
	await waitFor(() => {
		const text = read('src/code.ts');
		return text.includes('  export const value20 = 20;') && text.includes('value35 = 3500') && !text.includes('"Hi "');
	}, 'code.ts with the two changes left by the previous test');
	await waitFor(() => (api._test.services().context.globalState.get<{ whitespace?: string }>('changeline.diff.viewSettings')?.whitespace ?? 'none') === 'none', 'whitespace mode of the previous test saved').catch((e) => {
		throw new Error(`${(e as Error).message}: ${JSON.stringify(api._test.services().context.globalState.get('changeline.diff.viewSettings'))}`);
	});
	await repo().refresh();
	await vscode.commands.executeCommand('changeline.lineStatus.showDiff', uri, [at(21), at(36)], 1);
	const w = await webview('Diff: code.ts');
	try {
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2 && document.querySelector('.pane.r .ch.current')?.dataset.chunk === '1'`, 'the change from the popup is selected');
	} catch (e) {
		const state = await w.eval(`JSON.stringify({ n: document.querySelectorAll('.pane.r .ch').length, cur: document.querySelector('.pane.r .ch.current')?.dataset.chunk, title: document.querySelector('.titles')?.textContent })`).catch((x) => String(x));
		throw new Error(`${(e as Error).message} DEBUG ${state} tabs ${JSON.stringify(vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => t.label)))}`);
	}
	await closeAll();
});

test('diff viewer: next / previous file with Alt+Right / Alt+Left', async () => {
	fs.writeFileSync(path.join(ws, 'a.txt'), 'one\nTWO\nthree\nfour\nfive\n');
	fs.writeFileSync(path.join(ws, 'b.txt'), 'bee changed\n');
	const node = await changed('a.txt');
	await changed('b.txt');
	await vscode.commands.executeCommand('changeline.changes.open', node);
	const w = await webview(/^Diff: /);
	const shown = () => w.eval<string>(`document.querySelector('.titles .title.r .path, .titles .title .path')?.textContent?.trim()`);
	await waitFor(async () => (await shown())?.endsWith('a.txt'), 'a.txt shown');
	const files = await w.eval<string[]>(`[...document.querySelectorAll('select.file-select option')].map((o) => o.textContent)`);
	assert.ok(files.length >= 3, `files to navigate: ${files.join(', ')}`);
	const index = () => w.eval<string>(`document.querySelector('select.file-select').value`);
	const start = Number(await index());
	await w.key('ArrowRight', { alt: true });
	await waitFor(async () => Number(await index()) === start + 1, 'Alt+Right opens the next file');
	await waitFor(async () => !(await shown())?.endsWith('a.txt'), 'other file shown');
	await w.key('ArrowLeft', { alt: true });
	await waitFor(async () => Number(await index()) === start, 'Alt+Left goes back');
	await waitFor(async () => (await shown())?.endsWith('a.txt'), 'a.txt shown again');
	await w.key('F7');
	await w.waitFor(`document.querySelector('.nav-hint')?.textContent === 'Press F7 again to go to the next file'`, 'hint at the last change');
	assert.equal(Number(await index()), start, 'still on the same file');
	await w.key('F7');
	await waitFor(async () => Number(await index()) === start + 1, 'F7 again goes to the next file');

	await w.click('button[title="All-in-One Diff"]');
	await w.waitFor(`document.querySelectorAll('.aio .aio-file').length === ${files.length} && [...document.querySelectorAll('.aio-name')].some((e) => e.textContent === 'b.txt') && document.querySelectorAll('.aio .u-chunk').length >= 2`, 'All-in-One Diff lists every file with its changes');
	await w.key('F7');
	await w.key('F7');
	await w.waitFor(`document.querySelectorAll('.aio .u-chunk.current').length === 1`, 'F7 moves through the changes of all files');
	await w.eval(`[...document.querySelectorAll('.aio-head')].find((h) => h.querySelector('.aio-name').textContent === 'b.txt').click()`);
	await w.waitFor(`[...document.querySelectorAll('.aio-file')].find((f) => f.querySelector('.aio-name').textContent === 'b.txt').querySelectorAll('.u-chunk').length === 0`, 'a file collapses');
	await w.eval(`[...document.querySelectorAll('.aio-file')].find((f) => f.querySelector('.aio-name').textContent === 'a.txt').querySelector('button[title="Show in Diff Viewer"]').click()`);
	await w.waitFor(`!document.querySelector('.aio') && !!document.querySelector('.diff-body')`, 'back to the diff of one file');
	await waitFor(async () => (await shown())?.endsWith('a.txt'), 'the file chosen in the All-in-One Diff');
	await closeAll();
	await repo().restore(['a.txt', 'b.txt', 'src/code.ts']);
});

test('diff viewer: errors and warnings of the local file, F2 goes to the next problem', async () => {
	await commitFile('diag.txt', 'one\ntwo\nthree\nfour\n', 'diag base');
	fs.writeFileSync(path.join(ws, 'diag.txt'), 'one\nTWO\nthree\nfour\n');
	const node = await changed('diag.txt');
	const coll = vscode.languages.createDiagnosticCollection('e2e');
	const uri = vscode.Uri.file(path.join(ws, 'diag.txt'));
	coll.set(uri, [new vscode.Diagnostic(new vscode.Range(1, 0, 1, 3), 'Bad word', vscode.DiagnosticSeverity.Error)]);
	try {
		await vscode.commands.executeCommand('changeline.changes.open', node);
		const w = await webview('Diff: diag.txt');
		await w.waitFor(`document.querySelector('.ln[data-line="2"]')?.parentElement.classList.contains('diag-error') && document.querySelector('.ln[data-line="2"]').parentElement.title === 'Bad word'`, 'the error marked on the local side');
		coll.set(uri, [new vscode.Diagnostic(new vscode.Range(1, 0, 1, 3), 'Bad word', vscode.DiagnosticSeverity.Error), new vscode.Diagnostic(new vscode.Range(3, 0, 3, 4), 'Odd line', vscode.DiagnosticSeverity.Warning)]);
		await w.waitFor(`document.querySelector('.ln[data-line="4"]')?.parentElement.classList.contains('diag-warning') && document.querySelector('.problems-btn')?.textContent.replace(/\\s+/g, '') === '11'`, 'new problems arrive while the diff is open');
		await w.key('F2');
		await w.waitFor(`document.querySelector('.nav-hint')?.textContent === 'Bad word'`, 'F2 goes to the first problem');
		await w.key('F2');
		await w.waitFor(`document.querySelector('.nav-hint')?.textContent === 'Odd line'`, 'F2 again goes to the next problem');
		await w.key('F2', { shift: true });
		await w.waitFor(`document.querySelector('.nav-hint')?.textContent === 'Bad word'`, 'Shift+F2 goes back');
	} finally {
		coll.dispose();
		await closeAll();
		await repo().restore(['diag.txt']);
	}
});

test('diff viewer: undo and redo a revert, edit in the unified viewer, annotations open the commit, code lens on the scrollbar', async () => {
	const base = Array.from({ length: 60 }, (_, i) => `line ${i + 1}\n`).join('');
	await commitFile('undo-diff.txt', base, 'undo diff base');
	const changedText = base.replace('line 2\n', 'LINE 2\n').replace('line 55\n', 'LINE 55\n');
	fs.writeFileSync(path.join(ws, 'undo-diff.txt'), changedText);
	const node = await changed('undo-diff.txt');
	await vscode.commands.executeCommand('changeline.changes.open', node);
	try {
		const w = await webview('Diff: undo-diff.txt');
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'two changes');
		await w.click('.acts[data-acts="0"] [data-action="revert"]');
		await waitFor(() => read('undo-diff.txt') === base.replace('line 55\n', 'LINE 55\n'), 'first change reverted');
		await w.key('z', { ctrl: true });
		await waitFor(() => read('undo-diff.txt') === changedText, 'Ctrl+Z undoes the revert');
		await w.key('z', { ctrl: true, shift: true });
		await waitFor(() => read('undo-diff.txt') === base.replace('line 55\n', 'LINE 55\n'), 'Ctrl+Shift+Z redoes it');
		await w.key('z', { ctrl: true });
		await waitFor(() => read('undo-diff.txt') === changedText, 'undone again');

		await w.waitFor(
			`(() => {
			const body = document.querySelector('.pane.r');
			const row = [...body.querySelectorAll('.line')].find((l) => l.textContent.includes('LINE 55'));
			const top = row.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
			const o = document.querySelector('.jg-overview');
			const r = o.getBoundingClientRect();
			o.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 5, clientY: r.top + (top / body.scrollHeight) * r.height }));
			return !!document.querySelector('.jg-lens') && document.querySelector('.jg-lens').textContent.includes('LINE 55');
		})()`,
			'code lens of the lines at that height of the scrollbar (the pointer moves there until the viewer has laid out the undone text)',
		);
		await w.eval(`document.querySelector('.jg-overview').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);

		await w.select('select[title="Viewer"]', 'unified');
		await w.waitFor(`!!document.querySelector('.diff-body.unified .u-line.ins .code')`, 'unified viewer');
		await w.eval(`document.querySelector('.diff-body.unified .u-line.ins .code').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.waitFor(`!!document.querySelector('.diff-body.unified.editing textarea.inline-editor')`, 'editing in the unified viewer', 10000, `JSON.stringify({ cls: document.querySelector('.diff-body.unified')?.className, ta: !!document.querySelector('textarea.inline-editor'), code: document.querySelector('.diff-body.unified .u-line.ins .code')?.textContent, sel: String(window.getSelection()) })`);
		await w.eval(`(() => { const ta = document.querySelector('textarea.inline-editor'); ta.value = ta.value.replace('LINE 2', 'Line Two'); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await waitFor(() => read('undo-diff.txt').includes('Line Two\n'), 'typed text saved to the file', 10000);
		await w.key('Escape', {}, 'textarea.inline-editor');
		await w.select('select[title="Viewer"]', 'side');

		await w.click('button[title="Diff Settings"]');
		await w.clickText('.jg-menu .item', 'Annotate with Git Blame');
		await w.waitFor(`(() => { const el = document.querySelector('.pane.l .ann[data-hash]'); el?.click(); return !!el; })()`, 'annotations with the commit of each line, clicked');
		await waitFor(() => api._test.logView.current?.selectedCommits[0]?.subject === 'undo diff base', 'a click on an annotation shows the commit in the Git log', 15000);
		await w.click('button[title="Diff Settings"]');
		await w.clickText('.jg-menu .item', 'Annotate with Git Blame');
	} finally {
		await closeAll();
		await repo().restore(['undo-diff.txt']);
	}
});

test('diff viewer: zip archives are compared by their entries; History for Selection opens the diff at the selected lines', async () => {
	const zip = (entries: { name: string; crc: number; size: number }[]) => {
		const parts: Buffer[] = [];
		const central: Buffer[] = [];
		let offset = 0;
		for (const e of entries) {
			const name = Buffer.from(e.name);
			const local = Buffer.alloc(30);
			local.writeUInt32LE(0x04034b50, 0);
			local.writeUInt16LE(name.length, 26);
			parts.push(local, name, Buffer.alloc(e.size));
			const head = Buffer.alloc(46);
			head.writeUInt32LE(0x02014b50, 0);
			head.writeUInt32LE(e.crc, 16);
			head.writeUInt32LE(e.size, 24);
			head.writeUInt16LE(name.length, 28);
			head.writeUInt32LE(offset, 42);
			central.push(head, name);
			offset += 30 + name.length + e.size;
		}
		const dir = Buffer.concat(central);
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(entries.length, 8);
		end.writeUInt16LE(entries.length, 10);
		end.writeUInt32LE(dir.length, 12);
		end.writeUInt32LE(offset, 16);
		return Buffer.concat([...parts, dir, end]);
	};
	fs.writeFileSync(path.join(ws, 'lib.jar'), zip([{ name: 'A.class', crc: 1, size: 2 }, { name: 'B.class', crc: 2, size: 2 }]));
	await repo().stage(['lib.jar']);
	await repo().commit({ message: 'add jar' });
	fs.writeFileSync(path.join(ws, 'lib.jar'), zip([{ name: 'A.class', crc: 1, size: 2 }, { name: 'B.class', crc: 7, size: 2 }, { name: 'C.class', crc: 3, size: 2 }]));
	const node = await changed('lib.jar');
	await vscode.commands.executeCommand('changeline.changes.open', node);
	const w = await webview('Diff: lib.jar');
	await w.waitFor(`document.querySelectorAll('.archive-entry').length === 2 && !!document.querySelector('.archive-entry.different') && !!document.querySelector('.archive-entry.right')`, 'changed and added entries of the archive');
	await closeAll();
	await repo().restore(['lib.jar']);

	await commitFile('sel-hist.txt', 'a\nb\nc\nd\ne\nf\ng\n', 'sel one');
	await commitFile('sel-hist.txt', 'a\nb\nc\nd\ne\nF\ng\n', 'sel two');
	const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(ws, 'sel-hist.txt')));
	editor.selection = new vscode.Selection(5, 0, 6, 1);
	await vscode.commands.executeCommand('changeline.showHistoryForSelection');
	const h = await webview(/^History: sel-hist\.txt:6-7/);
	await h.waitFor(`[...document.querySelectorAll('.commit-row')].some((r) => r.textContent.includes('sel two'))`, 'commits of the selection');
	await h.eval(`[...document.querySelectorAll('.commit-row')].find((r) => r.textContent.includes('sel two')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
	const panel = await waitFor(() => api._test.diffPanel(), 'diff of the commit');
	const data = (await panel.request('ready')) as { focus?: { change: { modifiedStartLineNumber: number } } };
	assert.equal(data.focus?.change.modifiedStartLineNumber, 6, 'the diff opens at the change of the selected lines');
	await closeAll();
});

test('diff viewer review threads: edit and delete pending and own comments, reactions, @-mention links and completion by name, Upload File', async () => {
	await commitFile('review-thread.txt', 'a\nb\nc\nd\n', 'review thread base');
	fs.writeFileSync(path.join(ws, 'review-thread.txt'), 'a\nB\nc\nD\n');
	const now = new Date().toISOString();
	let comments: any[] = [
		{ id: 'c1', author: 'me', createdAt: now, body: 'Own note for @lea', line: 2, side: 'RIGHT', thread: 't1', own: true, reactions: { '+1': 1 } },
		{ id: 'pending-0', author: 'me', createdAt: now, body: 'Draft remark', line: 4, side: 'RIGHT', thread: 'pending-0', pending: true },
	];
	const reacted: string[] = [];
	const review = {
		title: '#1 Review',
		comments,
		pending: () => comments.filter((c) => c.pending).length,
		submit: async () => comments,
		edit: async (id: string, body: string) => (comments = comments.map((c) => (c.id === id ? { ...c, body } : c))),
		remove: async (id: string) => (comments = comments.filter((c) => c.id !== id)),
		react: async (id: string, reaction: string) => {
			reacted.push(`${id}:${reaction}`);
			return (comments = comments.map((c) => (c.id === id ? { ...c, reactions: { ...c.reactions, [reaction]: (c.reactions?.[reaction] ?? 0) + 1 } } : c)));
		},
		mentions: async (term?: string) => [{ login: 'lea', name: 'Lea Mayer' }, { login: 'anna', name: 'Anna Berg' }, ...(term === 'fro' ? [{ login: 'group/frontend', name: 'Frontend' }] : [])],
		profileUrl: (login: string) => `https://example.com/${login}`,
		upload: async (name: string, data: Uint8Array) => `![${name}](/uploads/${data.length})`,
	};
	await api._test.openDiff({ targets: [{ repo: repo(), path: 'review-thread.txt', status: 'M', left: { kind: 'git', ref: 'HEAD', path: 'review-thread.txt' }, right: { kind: 'working', path: 'review-thread.txt' }, leftTitle: 'HEAD', rightTitle: 'Local', mode: 'readonly', review }], index: 0 });
	const w = await webview('Diff: review-thread.txt');
	await w.waitFor(`!!document.querySelector('.cmt[data-comment="c1"] [data-edit-comment]') && document.querySelector('.cmt[data-comment="c1"] .mention')?.textContent === '@lea'`, 'own comment with Edit and a linked mention');
	await w.click('.cmt[data-comment="c1"] [data-edit-comment]');
	await w.waitFor(`document.querySelector('.review-bar .composer textarea')?.value === 'Own note for @lea'`, 'the comment in the edit bar');
	await w.type('.review-bar .composer textarea', 'Own note, edited');
	await w.clickText('.review-bar .composer-buttons .jg-btn', 'Save');
	await w.waitFor(`document.querySelector('.cmt[data-comment="c1"] .cmt-body')?.textContent.trim() === 'Own note, edited'`, 'edited');
	await w.click('.cmt[data-comment="pending-0"] [data-delete-comment]');
	await w.waitFor(`!document.querySelector('.cmt[data-comment="pending-0"]')`, 'the pending comment deleted');
	await w.click('.cmt[data-comment="c1"] [data-reaction="+1"]');
	await w.waitFor(`document.querySelector('.cmt[data-comment="c1"] [data-reaction="+1"]')?.textContent.includes('2')`, 'reaction added');
	assert.deepEqual(reacted, ['c1:+1']);
	await w.eval(`document.querySelector('.pane.r [data-line="3"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
	await w.waitFor(`!!document.querySelector('.review-bar .composer textarea')`, 'composer for a new comment');
	await w.type('.review-bar .composer textarea', 'Ask @l');
	await w.waitFor(`[...document.querySelectorAll('.mention-list .item')].map((e) => e.textContent.trim()).join(',') === 'leaLea Mayer'`, '@-mention completion with the full name');
	await w.type('.review-bar .composer textarea', 'Ask @berg');
	await w.waitFor(`[...document.querySelectorAll('.mention-list .item')].map((e) => e.textContent.trim()).join(',') === 'annaAnna Berg'`, 'found by the full name');
	await w.type('.review-bar .composer textarea', 'Ask @fro');
	await w.waitFor(`[...document.querySelectorAll('.mention-list .item')].map((e) => e.textContent.trim()).join(',') === 'group/frontendFrontend'`, 'searched on the server from three characters on');
	await w.eval(`document.querySelector('.mention-list .item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
	await w.waitFor(`document.querySelector('.review-bar .composer textarea')?.value === 'Ask @group/frontend '`, 'the login inserted');
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-upload-'));
	fs.writeFileSync(path.join(tmp, 'shot.png'), Buffer.from([1, 2, 3]));
	const win = vscode.window as any;
	const openDialog = win.showOpenDialog;
	win.showOpenDialog = async () => [vscode.Uri.file(path.join(tmp, 'shot.png'))];
	try {
		await w.click('.review-bar .composer-buttons button[title="Upload File"]');
		await w.waitFor(`document.querySelector('.review-bar .composer textarea')?.value === 'Ask @group/frontend \\n![shot.png](/uploads/3)'`, 'the Markdown of the uploaded file appended');
	} finally {
		win.showOpenDialog = openDialog;
		await removeTree(tmp);
	}
	await closeAll();
	await repo().restore(['review-thread.txt']);
});

test('Compare HEAD, Staged and Local Versions: a local change is staged from the three-way viewer', async () => {
	await commitFile('three-stage.txt', 'a\nb\nc\nd\ne\nf\ng\nh\n', 'three stage base');
	fs.writeFileSync(path.join(ws, 'three-stage.txt'), 'a\nB\nc\nd\ne\nf\ng\nh\n');
	await repo().stage(['three-stage.txt']);
	fs.writeFileSync(path.join(ws, 'three-stage.txt'), 'a\nB\nc\nd\ne\nf\ng\nH\n');
	const node = await changed('three-stage.txt');
	try {
		void vscode.commands.executeCommand('changeline.changes.compareThreeVersions', node);
		const m = await webview('three-stage.txt: HEAD, Staged and Local');
		await m.waitFor(`[...document.querySelectorAll('.m-titles .title')].map((e) => e.textContent).join('|') === 'HEAD|Staged|Local'`, 'HEAD, Staged and Local');
		await m.waitFor(`!!document.querySelector('.acts button[title="Accept right change"]')`, 'the local change can be taken into the staged version');
		await m.click('.acts button[title="Accept right change"]');
		await m.clickText('.m-footer .jg-btn.primary', 'Stage');
		await waitFor(async () => (await repo().getContent('', 'three-stage.txt')).toString() === 'a\nB\nc\nd\ne\nf\ng\nH\n', 'the change of the line is in the index');
	} finally {
		await closeAll();
		await repo().run(['reset', '-q', '--', 'three-stage.txt']);
		await repo().restore(['three-stage.txt']);
	}
});

test('diff viewer: edit the local side in place, the diff follows and the file is saved', async () => {
	await commitFile('edit-in-diff.txt', 'one\ntwo\nthree\nfour\nfive\n', 'edit in diff base');
	fs.writeFileSync(path.join(ws, 'edit-in-diff.txt'), 'one\nTWO\nthree\nfour\nfive\n');
	const node = await changed('edit-in-diff.txt');
	await vscode.commands.executeCommand('changeline.changes.open', node);
	const w = await webview('Diff: edit-in-diff.txt');
	try {
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 1`, 'one change');
		await w.eval(`[...document.querySelectorAll('.pane.r .line')].find((l) => l.textContent.includes('five')).querySelector('.code').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.waitFor(`document.activeElement?.classList.contains('inline-editor')`, 'editor in the right pane');
		await w.eval(`(() => { const ta = document.activeElement; ta.setRangeText(' 3', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); })()`);
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2 && document.activeElement?.classList.contains('inline-editor')`, 'the diff follows the typing and the caret stays');
		await waitFor(() => read('edit-in-diff.txt') === 'one\nTWO\nthree\nfour\nfive 3\n', 'saved to the file');
		await w.eval(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
		await w.waitFor(`!document.querySelector('.inline-editor')`, 'edit mode left with Escape');
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'the diff of the saved file');

		await w.eval(`[...document.querySelectorAll('.pane.l .ch .line')].find((l) => l.textContent.includes('two')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await w.waitFor(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.trim() === 'Accept')`, 'Accept in the context menu of a change');
		assert.ok(await w.eval(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.includes('Show Indent Guides'))`), 'view options in the context menu');
		await w.clickText('.jg-menu .item', 'Accept');
		await waitFor(() => read('edit-in-diff.txt') === 'one\ntwo\nthree\nfour\nfive 3\n', 'the change accepted from the context menu');
		await vscode.env.clipboard.writeText('from the clipboard\n');
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 1`, 'one change left');
		await w.eval(`document.querySelector('.pane.r .line').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await w.clickText('.jg-menu .item', 'Compare with Clipboard');
		await waitFor(async () => {
			const p = api._test.diffPanel();
			return p && ((await p.request('ready')) as { left: string }).left === 'from the clipboard\n';
		}, 'the local side compared with the clipboard');
	} finally {
		await closeAll();
		await repo().run(['checkout', '--', 'edit-in-diff.txt']);
		await repo().refresh();
	}
});

test('diff viewer parity: commit link, append chevrons with Ctrl, highlighting level, code lens toggle, Disable Editing, context menu, help, F4 at the clicked place', async () => {
	await commitFile('ui-parity.txt', 'one\ntwo\nthree\nfour\n', 'ui parity base');
	fs.writeFileSync(path.join(ws, 'ui-parity.txt'), 'one\nTWO\nthree\nfour\nfive\n');
	const node = await changed('ui-parity.txt');
	const uri = vscode.Uri.file(path.join(ws, 'ui-parity.txt'));
	const coll = vscode.languages.createDiagnosticCollection('e2e-level');
	coll.set(uri, [new vscode.Diagnostic(new vscode.Range(1, 0, 1, 3), 'Bad word', vscode.DiagnosticSeverity.Error), new vscode.Diagnostic(new vscode.Range(2, 0, 2, 3), 'Odd line', vscode.DiagnosticSeverity.Warning)]);
	const env = vscode.env as any;
	const openExternal = env.openExternal;
	const opened: string[] = [];
	env.openExternal = async (u: vscode.Uri) => (opened.push(u.toString(true)), true);
	try {
		await vscode.commands.executeCommand('changeline.changes.open', node);
		const w = await webview('Diff: ui-parity.txt');
		await w.waitFor(`document.querySelectorAll('.pane.r .ch').length === 2`, 'two changes');
		await w.waitFor(`!!document.querySelector('.titles .title.l .rev-link')?.title.includes('ui parity base')`, 'the HEAD commit above the left pane with its message');
		await w.click('.titles .title.l .rev-link');
		await waitFor(() => api._test.logView.current?.selectedCommits[0]?.subject === 'ui parity base', 'a click on the hash shows the commit in the Git log', 15000);
		await w.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }))`);
		await w.waitFor(`document.body.classList.contains('append-mode') && document.querySelector('.acts [data-action="revert"]').title === 'Append on the right' && getComputedStyle(document.querySelector('.acts [data-action="revert"] .g-append')).display !== 'none' && getComputedStyle(document.querySelector('.acts [data-action="revert"] .g-apply')).display === 'none'`, 'append chevrons while Ctrl is held');
		await w.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }))`);
		await w.waitFor(`!document.body.classList.contains('append-mode') && document.querySelector('.acts [data-action="revert"]').title.startsWith('Revert')`, 'normal chevrons after Ctrl is released');

		await w.waitFor(`document.querySelectorAll('.pane.r .diag-error').length === 1 && document.querySelectorAll('.pane.r .diag-warning').length === 1`, 'all problems highlighted');
		await w.click('.problems-btn');
		await w.clickText('.jg-menu .item', 'Errors Only');
		await w.waitFor(`document.querySelectorAll('.pane.r .diag-error').length === 1 && document.querySelectorAll('.pane.r .diag-warning').length === 0`, 'highlighting level: errors only');
		await w.eval(`document.querySelector('.pane.r .line').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await w.clickText('.jg-menu .item', 'None');
		await w.waitFor(`document.querySelectorAll('.pane.r .diag-error, .pane.r .diag-warning').length === 0 && !!document.querySelector('.problems-btn.level-none')`, 'highlighting level none from the context menu');
		await w.click('.problems-btn');
		await w.clickText('.jg-menu .item', 'All Problems');
		await w.waitFor(`document.querySelectorAll('.pane.r .diag-warning').length === 1`, 'all problems again');

		await w.click('button[title="Diff Settings"]');
		await w.clickText('.jg-menu .item', 'Show code lens on scrollbar hover');
		const hover = `(() => { const o = document.querySelector('.jg-overview'); const r = o.getBoundingClientRect(); o.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 5, clientY: r.top + 10 })); })()`;
		await w.eval(hover);
		await new Promise((r) => setTimeout(r, 400));
		assert.equal(await w.count('.jg-lens'), 0, 'no code lens when it is turned off');
		await w.click('button[title="Diff Settings"]');
		await w.clickText('.jg-menu .item', 'Show code lens on scrollbar hover');
		await w.eval(hover);
		await w.waitFor(`!!document.querySelector('.jg-lens')`, 'code lens on again');
		await w.eval(`document.querySelector('.jg-overview').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);

		await w.eval(`[...document.querySelectorAll('.pane.r .ch .line')].find((l) => l.textContent.includes('five')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await w.waitFor(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.includes('Split Chunks and Include Selected Lines into Commit')) && [...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.includes('Move to Another Changelist'))`, 'chunk and line actions in the context menu');
		await w.key('Escape');

		await w.click('button[title="Disable Editing"]');
		await w.waitFor(`!document.querySelector('.acts [data-action="revert"]') && !!document.querySelector('button[title="Enable Editing"]')`, 'Disable Editing hides the chevrons');
		await w.eval(`[...document.querySelectorAll('.pane.r .line')].find((l) => l.textContent.includes('four')).querySelector('.code').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(await w.count('textarea.inline-editor'), 0, 'no typing while editing is disabled');
		await w.click('button[title="Enable Editing"]');
		await w.waitFor(`!!document.querySelector('.acts [data-action="revert"]')`, 'editing enabled again');

		await w.click('button[title="Help (F1)"]');
		await waitFor(() => opened.length === 1, 'the ? button opens the documentation');
		await w.key('F1');
		await waitFor(() => opened.length === 2 && opened.every((u) => u.endsWith('FEATURES.md#diff-and-merge')), 'F1 opens it too');

		await w.eval(`(() => { const code = [...document.querySelectorAll('.pane.r .line')].find((l) => l.textContent.includes('three')).querySelector('.code'); const r = code.getBoundingClientRect(); code.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + 1, clientY: r.top + r.height / 2 })); })()`);
		await w.key('F4');
		const editor = await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === uri.fsPath && vscode.window.activeTextEditor, 'F4 opens the file');
		assert.equal(editor.selection.active.line, 2, 'at the clicked line, not at the current change');
	} finally {
		env.openExternal = openExternal;
		coll.dispose();
		await api._test.services().context.globalState.update('changeline.diff.viewSettings', undefined);
		await closeAll();
		await repo().restore(['ui-parity.txt']);
	}
});

test('conflicts dialog and merge window: accept theirs, resolve simple conflicts, apply non-conflicting, accept left, apply', async () => {
	const r = repo();
	await commitFile('merge.txt', 'one\ntwo\nthree\nfour\nalpha beta gamma\nfive-b\nsix\n', 'merge base');
	await commitFile('side.txt', 'side base\n', 'side base');
	await r.checkout('main', { newBranch: 'theirs-br' });
	for (const i of [1, 2, 3]) {
		await commitFile('theirs-notes.txt', `prep ${i}\n`, `theirs prep ${i}`);
	}
	await commitFile('merge.txt', 'one\ntwo\nthree-theirs\nfour\nalpha beta GAMMA\nfive-b\nsix-theirs\n', 'theirs');
	await commitFile('side.txt', 'side theirs\n', 'side theirs');
	await r.checkout('main');
	await commitFile('merge.txt', 'one-ours\ntwo\nthree-ours\nfour\nALPHA beta gamma\nfive-b\nsix\n', 'ours');
	await commitFile('side.txt', 'side ours\n', 'side ours');
	await r.merge('theirs-br');
	await r.refresh();
	assert.equal(r.state.conflicts.length, 2);

	await vscode.commands.executeCommand('changeline.resolveConflicts');
	const dlg = await webview('Conflicts');
	await dlg.waitFor(`document.querySelectorAll('.trow:not(.resolved)').length === 2`, 'two conflicting files');
	await dlg.clickText('.trow', 'side.txt');
	await dlg.clickText('.actions .jg-btn', 'Accept Theirs');
	await waitFor(async () => (await r.refresh(), r.state.conflicts.length === 1), 'side.txt resolved');
	assert.equal(read('side.txt'), 'side theirs\n');
	await dlg.waitFor(`document.querySelectorAll('.trow:not(.resolved)').length === 1`, 'one file left in the dialog');
	await dlg.clickText('.trow', 'merge.txt');
	await dlg.waitFor(`[...document.querySelectorAll('.trow.selected')].map((e) => e.textContent).join().includes('merge.txt') && document.querySelectorAll('.trow.selected').length === 1`, 'merge.txt selected');
	await dlg.waitFor(`!!document.querySelector('.actions .jg-btn.primary') && !document.querySelector('.actions .jg-btn.primary').disabled`, 'Merge enabled once the dialog is idle');
	await dlg.clickText('.actions .jg-btn', 'Merge');

	const m = await webview('Merge: merge.txt', 30000);
	const counts = async () => {
		const t = await m.text('.jg-toolbar .counter');
		const x = /(\d+) changes? left · (\d+) conflicts?/.exec(t);
		return x ? { changes: Number(x[1]), conflicts: Number(x[2]) } : t;
	};
	await m.waitFor(`/changes? left/.test(document.querySelector('.jg-toolbar .counter')?.textContent ?? '')`, 'merge model loaded');
	await m.click('button[title="Annotate with Git Blame"]');
	await m.waitFor(`[...document.querySelectorAll('.pane.l .ann')].some((e) => e.textContent.includes('E2E')) && [...document.querySelectorAll('.pane.r .ann')].some((e) => e.textContent.includes('E2E')) && document.querySelector('.pane.r .ann[title*="theirs"]') !== null`, 'annotations of ours and theirs in the side panes');
	await m.click('button[title="Annotate with Git Blame"]');
	await m.waitFor(`!document.querySelector('.pane .ann')`, 'annotations off');
	await m.eval(`document.querySelector('.pane.c .ch .ln-col').click()`);
	await m.waitFor(`!!document.querySelector('.gutter-popup') && document.querySelector('.gutter-popup').textContent.includes('Before the change')`, 'the gutter of the result shows the previous content of a change');
	await m.click('.gutter-popup button[title="Close"]');
	const start = await counts();
	assert.deepEqual(start, { changes: 4, conflicts: 2 }, JSON.stringify(start));
	assert.ok((await m.count('.pane.c .ch')) >= 4);
	await m.waitFor(`document.querySelectorAll('.m-body .bands path').length > 0`, 'bands connect the changes with the result');

	const cur = () => m.eval<string>(`document.querySelector('.pane.c .ch.current')?.dataset.chunk`);
	const first = await cur();
	await m.key('F7');
	await waitFor(async () => (await cur()) !== first, 'F7 moves to the next change');

	await m.click('button[title^="Resolve Simple Conflicts"]');
	await waitFor(async () => JSON.stringify(await counts()) === JSON.stringify({ changes: 1, conflicts: 1 }), 'only the real conflict left');
	await m.clickText('.jg-toolbar .jg-btn', 'Apply Non-Conflicting Changes');
	await m.clickText('.jg-menu .item', 'Apply All Non-Conflicting Changes');
	assert.deepEqual(await counts(), { changes: 1, conflicts: 1 });
	await m.click('.acts button[title="Accept left change"]');
	await m.click('.acts button[title="Ignore right change"]');
	await m.waitFor(`document.querySelector('.jg-toolbar .counter').textContent === 'All changes have been processed'`, 'all processed');
	await m.eval(`[...document.querySelectorAll('.pane.c .line')].find((l) => l.querySelector('.code')?.textContent === 'four').click()`);
	await m.waitFor(`document.activeElement?.tagName === 'TEXTAREA' && !!document.activeElement.closest('.stable-edit')`, 'unchanged lines of the result can be edited');
	await m.eval(`(() => { const ta = document.activeElement; ta.value = 'four edited'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await m.clickText('.m-footer .jg-btn.primary', 'Apply');
	await waitFor(async () => (await r.refresh(), r.state.conflicts.length === 0), 'merge.txt resolved');
	assert.equal(read('merge.txt'), 'one-ours\ntwo\nthree-ours\nfour edited\nALPHA beta GAMMA\nfive-b\nsix-theirs\n');
	await r.continueOperation();
	await r.refresh();
	assert.equal(r.state.operation, 'none');
	assert.equal((await r.getCommit('HEAD')).parents.length, 2);
	await closeAll();
});

test('conflicts dialog: resolve simple conflicts, revert resolution, group by directory; merge window: block menu, undo, redo, compare contents', async () => {
	const r = repo();
	await commitFile('simple.txt', 'let a = 1;\nkeep\nlet b = 2;\n', 'simple base');
	await commitFile('hard.txt', 'x\n', 'hard base');
	await r.checkout('main', { newBranch: 'simple-br' });
	await commitFile('simple.txt', 'let a = 10;\nkeep\nlet b = 2;\n', 'simple theirs');
	await commitFile('hard.txt', 'z\n', 'hard theirs');
	await r.checkout('main');
	await commitFile('simple.txt', 'let A = 1;\nkeep\nlet b = 2;\n', 'simple ours');
	await commitFile('hard.txt', 'y\n', 'hard ours');
	await r.merge('simple-br');
	await r.refresh();
	assert.equal(r.state.conflicts.length, 2);
	try {
		await vscode.commands.executeCommand('changeline.resolveConflicts');
		const dlg = await webview('Conflicts');
		const open = `document.querySelectorAll('.trow:not(.resolved)').length`;
		await dlg.waitFor(`${open} === 2`, 'two conflicting files');
		await dlg.clickText('.trow', 'simple.txt');
		await dlg.clickText('.actions .jg-btn', 'Resolve Simple Conflicts');
		await waitFor(async () => (await r.refresh(), r.state.conflicts.length === 1), 'simple.txt resolved without the merge window');
		assert.equal(read('simple.txt'), 'let A = 10;\nkeep\nlet b = 2;\n');
		await dlg.waitFor(`[...document.querySelectorAll('.trow.resolved')].some((e) => e.textContent.includes('simple.txt'))`, 'simple.txt listed as resolved');
		await dlg.clickText('.trow.resolved .jg-link', 'Revert Resolution');
		await waitFor(async () => (await r.refresh(), r.state.conflicts.length === 2), 'conflict restored with git checkout -m');
		await dlg.waitFor(`${open} === 2`, 'two conflicts listed again');
		await dlg.click('.footer .jg-check input');
		await dlg.waitFor(`document.querySelectorAll('.dir-row').length >= 1`, 'files grouped by directory');
		await dlg.clickText('.trow', 'hard.txt');
		await dlg.waitFor(`[...document.querySelectorAll('.trow.selected')].map((e) => e.textContent).join().includes('hard.txt') && document.querySelectorAll('.trow.selected').length === 1`, 'hard.txt selected');
		await dlg.waitFor(`!!document.querySelector('.actions .jg-btn.primary') && !document.querySelector('.actions .jg-btn.primary').disabled`, 'Merge enabled once the dialog is idle');
		await dlg.clickText('.actions .jg-btn', 'Merge');

		const m = await webview('Merge: hard.txt', 30000);
		const counter = `document.querySelector('.jg-toolbar .counter')?.textContent ?? ''`;
		await m.waitFor(`/1 change left/.test(${counter})`, 'one conflict');
		assert.equal(await m.count('.m-body.gutter-marks'), 1, 'modified lines highlighted in the gutter by default');
		await m.click('button[title="Merge Settings"]');
		await m.clickText('.jg-menu .item', 'Highlight modified lines in gutter');
		await m.waitFor(`!document.querySelector('.m-body.gutter-marks')`, 'gutter highlight turned off');
		await m.click('button[title="Merge Settings"]');
		await m.clickText('.jg-menu .item', 'Highlight modified lines in gutter');
		await m.waitFor(`!!document.querySelector('.m-body.gutter-marks')`, 'gutter highlight on again');
		await m.eval(`document.querySelector('.pane.c .ch').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await m.clickText('.jg-menu .item', 'Resolve using Right');
		await m.waitFor(`${counter} === 'All changes have been processed'`, 'resolved with the right side');
		assert.equal(await m.eval(`document.querySelector('.pane.c textarea').value`), 'z');
		await m.key('z', { meta: true, ctrl: true });
		await m.waitFor(`/1 change left/.test(${counter})`, 'undo takes the resolution back');
		await m.key('z', { meta: true, ctrl: true, shift: true });
		await m.waitFor(`${counter} === 'All changes have been processed'`, 'redo applies it again');
		await m.clickText('.jg-toolbar .jg-btn', 'Compare Contents');
		await m.clickText('.jg-menu .item', 'with Base Version');
		const d = await webview('Diff: hard.txt');
		await d.waitFor(`document.querySelectorAll('.pane.r .ch').length === 1`, 'left side compared with the base');
	} finally {
		await r.abortOperation().catch(() => undefined);
		await r.run(['branch', '-D', 'simple-br']).catch(() => undefined);
		await r.refresh();
		await closeAll();
	}
});

test('conflicts dialog: Resolve All Simple Conflicts for every file; after Apply the merge window opens the next conflicting file', async () => {
	const r = repo();
	await commitFile('all-s1.txt', 'let a = 1;\nkeep\n', 'all base 1');
	await commitFile('all-s2.txt', 'let b = 1;\nkeep\n', 'all base 2');
	await commitFile('all-h1.txt', 'x\n', 'all base 3');
	await commitFile('all-h2.txt', 'p\n', 'all base 4');
	await r.checkout('main', { newBranch: 'all-br' });
	await commitFile('all-s1.txt', 'let a = 10;\nkeep\n', 'all theirs 1');
	await commitFile('all-s2.txt', 'let b = 10;\nkeep\n', 'all theirs 2');
	await commitFile('all-h1.txt', 'z\n', 'all theirs 3');
	await commitFile('all-h2.txt', 'r\n', 'all theirs 4');
	await r.checkout('main');
	await commitFile('all-s1.txt', 'let A = 1;\nkeep\n', 'all ours 1');
	await commitFile('all-s2.txt', 'let B = 1;\nkeep\n', 'all ours 2');
	await commitFile('all-h1.txt', 'y\n', 'all ours 3');
	await commitFile('all-h2.txt', 'q\n', 'all ours 4');
	await r.merge('all-br');
	await r.refresh();
	assert.equal(r.state.conflicts.length, 4);
	try {
		await vscode.commands.executeCommand('changeline.resolveConflicts');
		const dlg = await webview('Conflicts');
		await dlg.waitFor(`document.querySelectorAll('.trow:not(.resolved)').length === 4`, 'four conflicting files');
		await dlg.clickText('.actions .jg-btn', 'Resolve All Simple Conflicts');
		await waitFor(async () => (await r.refresh(), r.state.conflicts.length === 2), 'the simple conflicts of all files resolved at once');
		assert.deepEqual([read('all-s1.txt'), read('all-s2.txt')], ['let A = 10;\nkeep\n', 'let B = 10;\nkeep\n']);
		await dlg.waitFor(`document.querySelectorAll('.trow:not(.resolved)').length === 2`, 'two files left');
		await dlg.clickText('.trow', 'all-h1.txt');
		await dlg.waitFor(`[...document.querySelectorAll('.trow.selected')].map((e) => e.textContent).join().includes('all-h1.txt') && document.querySelectorAll('.trow.selected').length === 1`, 'all-h1.txt selected');
		await dlg.waitFor(`!!document.querySelector('.actions .jg-btn.primary') && !document.querySelector('.actions .jg-btn.primary').disabled`, 'Merge enabled once the dialog is idle');
		await dlg.clickText('.actions .jg-btn', 'Merge');
		const m = await webview('Merge: all-h1.txt', 30000);
		await m.waitFor(`/1 change left/.test(document.querySelector('.jg-toolbar .counter')?.textContent ?? '')`, 'one conflict');
		await m.eval(`document.querySelector('.pane.c .ch').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await m.clickText('.jg-menu .item', 'Resolve using Right');
		await m.clickText('.m-footer .jg-btn.primary', 'Apply');
		await waitFor(() => read('all-h1.txt') === 'z\n', 'all-h1.txt applied');
		const next = await webview('Merge: all-h2.txt', 30000);
		await next.waitFor(`/1 change left/.test(document.querySelector('.jg-toolbar .counter')?.textContent ?? '')`, 'the next conflicting file opened after Apply');
	} finally {
		await r.abortOperation().catch(() => undefined);
		await r.run(['branch', '-D', 'all-br']).catch(() => undefined);
		await r.refresh();
		await closeAll();
	}
});

test('commit message view: inspections, options, commit button, amend, message history, commit template', async () => {
	await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
	const v = await webview('Commit');
	const node = await (async () => {
		fs.writeFileSync(path.join(ws, 'b.txt'), 'bee from the commit view\n');
		return changed('b.txt');
	})();
	api._test.services().changelists.includeOnly([node.abs]);
	await v.type('textarea.message', 'This subject line is much too long for a commit message and it goes on and on and on and on');
	await v.waitFor(`[...document.querySelectorAll('.problems .problem')].some((p) => /Subject line is too long/.test(p.textContent))`, 'subject length inspection');
	await v.type('textarea.message', 'Short subject\nno blank line');
	await v.waitFor(`[...document.querySelectorAll('.problems .problem')].some((p) => /Missing blank line/.test(p.textContent))`, 'blank line inspection');
	assert.ok(await v.eval(`[...document.querySelectorAll('.problems .problem.severity-warning')].some((p) => /Missing blank line/.test(p.textContent))`), 'Warning by default');
	await setting('commit.messageInspectionSeverity', { blankLine: 'error' });
	try {
		await v.waitFor(`[...document.querySelectorAll('.problems .problem.severity-error')].some((p) => /Missing blank line/.test(p.textContent) && !!p.querySelector('.codicon-error'))`, 'the severity of the inspection is used');
	} finally {
		await setting('commit.messageInspectionSeverity', undefined);
	}

	const typeInsert = (value: string) =>
		v.eval(`(() => { const el = document.querySelector('textarea.message'); el.focus(); el.value = ${JSON.stringify(value)}; el.selectionStart = el.selectionEnd = el.value.length; el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' })); })()`);
	await typeInsert('Update b.t');
	await v.waitFor(`document.querySelector('.completion .item')?.textContent.trim() === 'b.txt'`, 'changed file names complete');
	await v.key('Enter', {}, 'textarea.message');
	await v.waitFor(`document.querySelector('textarea.message').value === 'Update b.txt' && !document.querySelector('.completion')`, 'completion accepted');
	const codeBefore = read('src/code.ts');
	fs.appendFileSync(path.join(ws, 'src/code.ts'), 'export function greetEveryone(): void {}\n');
	await changed('src/code.ts');
	await waitFor(async () => {
		await typeInsert('Add greetE');
		await new Promise((r) => setTimeout(r, 1500));
		return v.eval<boolean>(`[...document.querySelectorAll('.completion .item')].some((e) => e.textContent.trim() === 'greetEveryone')`);
	}, 'function names of the changed files complete', 40000);
	await v.key('Escape', {}, 'textarea.message');
	await v.waitFor(`!document.querySelector('.completion')`, 'completion closed');
	fs.writeFileSync(path.join(ws, 'src/code.ts'), codeBefore);
	await repo().refresh();

	const cfg = vscode.workspace.getConfiguration('changeline');
	await cfg.update('issueNavigation', [{ pattern: 'ABC-\\d+', link: 'https://jira.example/browse/$0' }], vscode.ConfigurationTarget.Global);
	await cfg.update('commit.wrapWhenTypingReachesRightMargin', true, vscode.ConfigurationTarget.Global);
	await cfg.update('commit.bodyLineLengthLimit', 20, vscode.ConfigurationTarget.Global);
	try {
		await typeInsert('Fix ABC-12');
		await v.waitFor(`document.querySelector('.issue-links button')?.textContent.trim() === 'ABC-12' && document.querySelector('.issue-links button').title === 'https://jira.example/browse/ABC-12'`, 'issue reference links to the tracker');
		await waitFor(async () => {
			await typeInsert('Subject\n\nThis body line gets longer than ten');
			await new Promise((r) => setTimeout(r, 500));
			return v.eval<boolean>(`document.querySelector('textarea.message').value === 'Subject\\n\\nThis body line gets\\nlonger than ten'`);
		}, 'wrapped at the right margin while typing (once the webview has the setting)', 20000);
	} finally {
		await cfg.update('issueNavigation', undefined, vscode.ConfigurationTarget.Global);
		await cfg.update('commit.wrapWhenTypingReachesRightMargin', undefined, vscode.ConfigurationTarget.Global);
		await cfg.update('commit.bodyLineLengthLimit', undefined, vscode.ConfigurationTarget.Global);
	}

	assert.ok(await v.eval(`!!document.querySelector('.footer .options-gear button[title^="Commit Options"]') && !document.querySelector('.top-row button[title^="Commit Options"]')`), 'the gear of the commit options is at the bottom right, next to the commit buttons');
	assert.equal(await v.text('.top-row .amend-target-label'), 'last commit', 'Amend with the link to choose the commit');
	const messageBefore = api._test.commit.message;
	const earlier = await repo().getCommit('HEAD~1');
	await api._test.commit.setAmendTarget(repo(), earlier.hash);
	await v.waitFor(`document.querySelector('.top-row .amend-target-label')?.textContent === ${JSON.stringify(earlier.subject)} && document.querySelector('.top-row input[type=checkbox]').checked`, 'the chosen commit in the link, Amend checked');
	await api._test.commit.setAmend(false);
	api._test.commit.setMessage(messageBefore);
	await v.waitFor(`document.querySelector('.top-row .amend-target-label')?.textContent === 'last commit'`, 'back to the last commit');
	await v.click('button[title^="Commit Options"]');
	await v.waitFor(`!!document.querySelector('.options')`, 'commit options');
	assert.deepEqual(await v.eval(`[...document.querySelectorAll('.options .options-title')].map((e) => e.textContent)`), ['Git', 'Commit Checks', 'Advanced Commit Checks', 'After Commit'], 'the sections of the commit options as in JetBrains');
	assert.deepEqual(
		await v.eval(`[...document.querySelectorAll('.options .options-title')].slice(1, 2).flatMap((t) => { const out = []; for (let e = t.nextElementSibling; e && !e.classList.contains('options-title'); e = e.nextElementSibling) out.push(e.textContent.trim()); return out; })`),
		['Reformat code', 'Rearrange code', 'Optimize imports', 'Cleanup', 'Check malicious dependencies', 'Update copyright'],
		'the commit checks in the order of JetBrains',
	);
	assert.equal(await v.text('.options .option-hint'), 'Failed checks will not prevent a commit');
	const signOff = () => api._test.commit.options.signOff;
	const before = signOff();
	await v.clickText('.options label.jg-check', 'Sign-off commit');
	await waitFor(() => signOff() === !before, 'sign-off changed on the host');
	await v.clickText('.options label.jg-check', 'Sign-off commit');
	await waitFor(() => signOff() === before, 'sign-off restored');
	await v.click('button[title^="Commit Options"]');

	await v.type('textarea.message', 'Commit from the view\n\nBody text');
	await waitFor(() => api._test.commit.message.startsWith('Commit from the view'), 'message synced to the host');
	await v.waitFor(`!document.querySelector('.footer .jg-btn.primary').disabled`, 'commit button enabled');
	await v.clickText('.footer .jg-btn.primary', 'Commit');
	await waitFor(async () => (await repo().getCommit('HEAD')).subject === 'Commit from the view', 'committed from the button');
	assert.equal((await repo().getContent('HEAD', 'b.txt')).toString(), 'bee from the commit view\n');
	await v.waitFor(`document.querySelector('textarea.message').value === ${JSON.stringify('Commit from the view\n\nBody text')}`, 'the message stays after the commit (Clear initial commit message is off)');
	await waitFor(
		async () => {
			if (api._test.commit.message === '') {
				return true;
			}
			await v.type('textarea.message', '');
			await new Promise((r) => setTimeout(r, 500));
			return api._test.commit.message === '';
		},
		'message cleared on the host (typed again when the state after the commit arrived later)',
		15000,
	);

	await v.click('.top-row label.jg-check input');
	await v.waitFor(`document.querySelector('textarea.message').value.startsWith('Commit from the view')`, 'amend loads the last message');
	await v.click('.top-row label.jg-check input');
	await waitFor(() => !api._test.commit.amend, 'amend off');
	await v.type('textarea.message', '');

	await v.click('button[title^="Show Commit Message History"]');
	const wb = await workbench();
	await wb.waitFor(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].some((r) => r.offsetParent && r.textContent.includes('Commit from the view'))`, 'message history');
	await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
	await v.waitFor(`document.querySelector('textarea.message').value === ${JSON.stringify('Commit from the view\n\nBody text')}`, 'message from history');

	fs.writeFileSync(path.join(ws, '.gitmessage'), '# Describe the change\nTicket: \n');
	await repo().runOp(['config', 'commit.template', '.gitmessage']);
	fs.writeFileSync(path.join(ws, 'b.txt'), 'bee with template\n');
	api._test.services().changelists.includeOnly([(await changed('b.txt')).abs]);
	await v.type('textarea.message', 'Second commit from the view');
	await waitFor(() => api._test.commit.message === 'Second commit from the view', 'message synced');
	await v.waitFor(`!document.querySelector('.footer .jg-btn.primary').disabled`, 'commit button enabled');
	await v.clickText('.footer .jg-btn.primary', 'Commit');
	await v.waitFor(`document.querySelector('textarea.message').value === 'Ticket:'`, 'template after commit');
	await repo().runOp(['config', '--unset', 'commit.template']);
	fs.rmSync(path.join(ws, '.gitmessage'));
	api._test.commit.setMessage('');
});

test('parity: commit options with Configure for Check TODO, Choose task, Run tool from the tasks; inspections one by one', async () => {
	await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
	const v = await webview('Commit');
	const cfg = vscode.workspace.getConfiguration('changeline');
	const tasksFile = path.join(ws, '.vscode', 'tasks.json');
	const w = vscode.window as any;
	const orig = { showInputBox: w.showInputBox, showQuickPick: w.showQuickPick };
	const asked: string[] = [];
	w.showInputBox = async (o: vscode.InputBoxOptions) => (asked.push(`input:${o.title}`), 'HACK');
	w.showQuickPick = async (items: Promise<vscode.QuickPickItem[]> | vscode.QuickPickItem[], o: vscode.QuickPickOptions) => (asked.push(`pick:${o.title}`), (await items).find((i) => i.label === 'jg-ui-tests'));
	try {
		await cfg.update('commit.messageInspections', { blankLine: false }, vscode.ConfigurationTarget.Global);
		await v.type('textarea.message', 'Short subject\nno blank line');
		await v.type('textarea.message', 'This subject line is much too long for a commit message and it goes on and on and on\nno blank line');
		await v.waitFor(`[...document.querySelectorAll('.problems .problem')].some((p) => /Subject line is too long/.test(p.textContent)) && ![...document.querySelectorAll('.problems .problem')].some((p) => /Missing blank line/.test(p.textContent))`, 'only the enabled inspections');
		await v.type('textarea.message', '');

		fs.mkdirSync(path.dirname(tasksFile), { recursive: true });
		fs.writeFileSync(tasksFile, JSON.stringify({ version: '2.0.0', tasks: [{ label: 'jg-ui-tests', type: 'shell', command: 'exit 0', presentation: { reveal: 'never' }, problemMatcher: [] }] }));
		await waitFor(async () => (await vscode.tasks.fetchTasks()).some((t) => t.name === 'jg-ui-tests'), 'tasks.json picked up');
		await v.click('button[title^="Commit Options"]');
		await v.waitFor(`!!document.querySelector('.options .configure-todo')`, 'Configure next to Check TODO');
		await v.click('.options .configure-todo');
		await waitFor(() => vscode.workspace.getConfiguration('changeline').get('commit.todoPattern') === 'HACK', 'TODO filter configured');
		await v.waitFor(`[...document.querySelectorAll('.options label.jg-check')].some((l) => l.textContent.includes('Check TODO (HACK)'))`, 'the filter is shown with Check TODO');
		await v.click('.options .choose-task');
		await waitFor(() => vscode.workspace.getConfiguration('changeline').get('commit.testTask') === 'jg-ui-tests', 'test task chosen');
		await v.waitFor(`[...document.querySelectorAll('.options label.jg-check')].some((l) => l.textContent.includes('Run tests (jg-ui-tests)'))`, 'the task is shown with Run tests');
		await v.waitFor(`[...document.querySelectorAll('.options select.after-commit-task option')].some((o) => o.value === 'jg-ui-tests')`, 'Run tool lists the tasks');
		await v.select('.options select.after-commit-task', 'jg-ui-tests');
		await waitFor(() => vscode.workspace.getConfiguration('changeline').get('commit.afterCommitTask') === 'jg-ui-tests', 'Run tool chosen');
		assert.deepEqual(asked, ['input:TODO Filter', 'pick:Run Tests before Commit']);
		await v.click('button[title^="Commit Options"]');
	} finally {
		Object.assign(w, orig);
		await cfg.update('commit.messageInspections', undefined, vscode.ConfigurationTarget.Global);
		await cfg.update('commit.todoPattern', undefined, vscode.ConfigurationTarget.Global);
		await cfg.update('commit.testTask', undefined, vscode.ConfigurationTarget.Workspace);
		await cfg.update('commit.afterCommitTask', undefined, vscode.ConfigurationTarget.Workspace);
		fs.rmSync(tasksFile, { force: true });
	}
});

test('log: graph, labels, details, merge parents, text filter, highlight, collapse linear branches, branches pane', async () => {
	await vscode.commands.executeCommand('changeline.showLog');
	const v = await webview('Log');
	await v.waitFor(`${LOG_ROWS} >= 10`, 'commits listed');
	assert.ok((await v.count('.commit-row svg.graph circle')) >= 10, 'graph nodes');
	await v.eval(`(document.querySelector('.table-body').scrollTop = 0, window.__labels = new Set())`);
	await v.waitFor(`(() => { const b = document.querySelector('.table-body'); document.querySelectorAll('.ref-label').forEach((e) => window.__labels.add(e.textContent.trim())); b.scrollTop = b.scrollTop + b.clientHeight >= b.scrollHeight ? 0 : b.scrollTop + b.clientHeight / 2; return ['main', 'feature', 'theirs-br'].every((l) => [...window.__labels].some((x) => x.includes(l))); })()`, 'labels main, feature and theirs-br', 15000, `[...window.__labels]`);
	await whileScrolling(v, `[...document.querySelectorAll('.commit-row .subject .text')].some((e) => e.textContent.includes("Merge branch 'theirs-br'"))`, 'merge commit rendered');
	const rows = () => v.eval<number>(LOG_ROWS);

	await v.clickText('.commit-row .subject .text', "Merge branch 'theirs-br'");
	await v.waitFor(`!!document.querySelector('.details-pane select.parent-select')`, 'parent selection for the merge commit');
	const mergeHash = (await repo().run(['log', '--all', '-1', '--format=%H', '--grep', "Merge branch 'theirs-br'"])).stdout.trim();
	const combined = (await repo().run(['diff-tree', '--cc', '--name-only', '-r', '--no-commit-id', mergeHash])).stdout.split('\n').filter(Boolean).length;
	assert.equal(await v.eval(`document.querySelector('.details-pane select.parent-select').value`), '-1', 'merge changes compared to all parents by default');
	await v.waitFor(`document.querySelector('.details-title')?.textContent === '${combined === 1 ? '1 file changed' : `${combined} files changed`}'`, 'the files of the combined diff', 10000, `document.querySelector('.details-title')?.textContent`);
	await v.select('.details-pane select.parent-select', '-2');
	await v.waitFor(`document.querySelectorAll('.details-pane .parent-group').length === 2 && document.querySelector('.parent-group-head').textContent.includes('Changes to')`, 'Changes to All Parents: a group per parent');
	await v.select('.details-pane select.parent-select', '0');
	await v.waitFor(`document.querySelector('.details-title')?.textContent === '3 files changed'`, 'changes relative to the first parent', 10000, `document.querySelector('.details-title')?.textContent`);
	await v.select('.details-pane select.parent-select', '1');
	await v.waitFor(`document.querySelector('.details-title')?.textContent === '1 file changed'`, 'changes relative to the second parent', 10000, `document.querySelector('.details-title')?.textContent`);
	assert.match(await v.text('.commit-info .subject'), /^Merge branch 'theirs-br'/);
	assert.deepEqual(
		await v.eval(
			`(() => { const m = document.querySelector('.details-message'); const c = m.querySelector('.commit-info'); const s = getComputedStyle(c); const p = getComputedStyle(m); return { maxHeight: s.maxHeight, overflowY: s.overflowY, fullWidth: Math.abs(c.getBoundingClientRect().width - (m.clientWidth - parseFloat(p.paddingLeft) - parseFloat(p.paddingRight))) < 1 }; })()`,
		),
		{ maxHeight: 'none', overflowY: 'visible', fullWidth: true },
		'commit message fills the details message area',
	);
	await v.click('button[title="Show Diff Preview"]');
	await v.waitFor(`document.querySelectorAll('.preview-pane .pane.r .ch').length > 0 && document.querySelectorAll('.preview-pane .bands path').length > 0`, 'diff preview of the first changed file next to the details');
	await v.click('button[title="Show Diff Preview"]');
	await v.waitFor(`!document.querySelector('.preview-pane')`, 'diff preview hidden');

	const all = await rows();
	const index = await api._test.services().logIndexes!.whenReady(repo());
	assert.ok(index && index.size >= all, 'the log index covers the history');
	await v.type('.search input[type="search"]', 'side');
	await v.key('Enter', {}, '.search input[type="search"]');
	await v.waitFor(`${LOG_ROWS} === 4`, 'filtered by text', 10000, `[...document.querySelectorAll('.commit-row .subject .text')].map((e) => e.textContent)`);
	assert.deepEqual(await v.eval(`[...document.querySelectorAll('.commit-row .subject .text')].map((e) => e.textContent)`), ["Merge branch 'theirs-br'", 'side ours', 'side theirs', 'side base']);
	await v.waitFor(`document.querySelectorAll('.commit-row svg.graph circle').length === 4 && document.querySelectorAll('.commit-row svg.graph path').length > 0`, 'the graph of the matching commits stays while filtering (log index)');
	void vscode.commands.executeCommand('changeline.searchCommits', repo());
	const searchFor = async (text: string) => (await workbench()).eval(`(() => { const i = document.querySelector('.quick-input-widget .quick-input-box input'); if (!i) return false; i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
	await waitFor(async () => (await searchFor('side theirs')) && (await quickPickRows()).some((r) => r.includes('side theirs')), 'Search Commits finds commits');
	await waitFor(async () => (await searchFor('feature')) && (await quickPickRows()).some((r) => r.includes('feature')), 'Search Commits finds branches and tags');
	await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
	await v.type('.search input[type="search"]', '');
	await v.key('Enter', {}, '.search input[type="search"]');
	await v.waitFor(`${LOG_ROWS} === ${all}`, 'filter cleared', 15000, `${LOG_ROWS}`);
	await v.click('.search .search-history');
	await v.waitFor(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.trim() === 'side')`, 'the text search is listed in Recent Searches');
	await v.clickText('.jg-menu .item', 'side');
	await v.waitFor(`${LOG_ROWS} === 4 && document.querySelector('.search input[type="search"]').value === 'side'`, 'a recent search is applied again');
	await v.type('.search input[type="search"]', '');
	await v.key('Enter', {}, '.search input[type="search"]');
	await v.waitFor(`${LOG_ROWS} === ${all}`, 'filter cleared again', 15000, `${LOG_ROWS}`);

	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Current Branch');
	await whileScrolling(v, `document.querySelectorAll('.commit-row.current-branch').length > 0 && document.querySelectorAll('.commit-row.dim').length === 0`, 'commits of the current branch highlighted');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Current Branch');
	await v.waitFor(`document.querySelectorAll('.commit-row.current-branch').length === 0`, 'highlight off');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Collapse Linear Branches');
	await v.waitFor(`${LOG_ROWS} === ${all - 2}`, 'linear run collapsed');
	await whileScrolling(v, `document.querySelectorAll('.collapsed-marker').length === 1`, 'marker of the collapsed run');
	await v.click('.collapsed-marker');
	await v.waitFor(`${LOG_ROWS} === ${all}`, 'run expanded');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Expand Linear Branches');

	await whileScrolling(v, `[...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent.startsWith('Merge branch'))`, 'merge commits listed');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Merge Commits');
	await whileScrolling(v, `[...document.querySelectorAll('.commit-row.dim .text')].some((e) => e.textContent.startsWith('Merge branch'))`, 'merge commits highlighted (dimmed)');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Merge Commits');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'No Merges');
	await v.waitFor(`![...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent.startsWith('Merge branch'))`, 'merge commits hidden');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'No Merges');
	await v.waitFor(`${LOG_ROWS} === ${all}`, 'merge commits back');
	await v.eval(`document.querySelector('.table-body').scrollTop = 0`);
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'References on the Left');
	await v.waitFor(`!!document.querySelector('.labels.left')`, 'references on the left');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'References on the Left');

	await repo().runOp(['tag', 'ui-tag']);
	await v.waitFor(`!!document.querySelector('.ref-label.tag.icon-only[title="Tag ui-tag"]')`, 'tags show as icons without names by default');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Tag Names');
	await v.waitFor(`[...document.querySelectorAll('.ref-label.tag')].some((e) => e.textContent.trim() === 'ui-tag')`, 'tag names shown');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Compact References View');
	await v.waitFor(`!!document.querySelector('.labels.compact') && !document.querySelector('.ref-label.local:not(.icon-only)') && !document.querySelector('.ref-label.tag:not(.icon-only)')`, 'compact references');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Compact References View');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Sort Topologically');
	await v.waitFor(`${LOG_ROWS} === ${all}`, 'reloaded in topological order');
	await v.click('button[title="View Options"]');
	await v.waitFor(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.trim().startsWith('✓') && e.textContent.includes('Sort Topologically'))`, 'topological order checked');
	await v.clickText('.jg-menu .item', 'Sort by Commit Date');
	await repo().runOp(['tag', '-d', 'ui-tag']);
	await v.waitFor(`!document.querySelector('.ref-label.tag[title="Tag ui-tag"]')`, 'tag gone after the refresh');

	await v.clickText('.branches-pane .jg-row .name', 'feature');
	const featureTip = (await repo().revParse('feature'))!;
	await waitFor(() => api._test.logView.current?.selectedCommits[0]?.hash === featureTip, 'feature tip selected');
	await v.waitFor(`document.querySelector('.commit-row.selected')?.dataset.vscodeContext?.includes(${JSON.stringify(featureTip)}) === true`, 'the row of the feature tip is rendered as selected');
	const ctx = await v.eval<{ webviewSection: string; hash: string }>(`JSON.parse(document.querySelector('.commit-row.selected').dataset.vscodeContext)`);
	assert.equal(ctx.webviewSection, 'commit');
	assert.equal(ctx.hash, featureTip);
	const featureRow = `[...document.querySelectorAll('.branches-pane .jg-row')].find((e) => e.querySelector('.name')?.textContent === 'feature')`;
	await v.click('button[title="Mark / Unmark as Favorite"]');
	await v.waitFor(`!!${featureRow}?.querySelector('.fav')`, 'feature marked as favorite from the toolbar');
	await v.click('button[title="Mark / Unmark as Favorite"]');
	await v.waitFor(`!${featureRow}?.querySelector('.fav')`, 'favorite removed again');
	assert.equal(await v.eval(`document.querySelector('button[title="Delete Branch"]').disabled`), false, 'a non-current branch can be deleted');
	await v.waitFor(`/^In \\d+ branch/.test(document.querySelector('.details-pane .containing')?.textContent ?? '')`, 'branches containing the commit listed without a click');
	await v.waitFor(`!!document.querySelector('.details-files .jg-file-tree .jg-row.selected') || !!document.querySelector('.details-files .jg-file-tree .jg-row')`, 'changed files listed');
	await v.waitFor(
		`(() => { if (!document.querySelector('.details-pane button[title="Show Diff"]').disabled) return true; [...document.querySelectorAll('.details-files .jg-file-tree .jg-row')].find((r) => !r.querySelector('.detail'))?.click(); return false; })()`,
		'Show Diff enabled for the selected file (clicked again while the file list was rendering)',
	);
	await v.click('.details-pane button[title="Show Diff"]');
	await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label.startsWith('Diff: '))), 'diff of the changed file from the toolbar');
	await closeAll();
});

test('file history: path column after a rename, Show Diff of two selected revisions, compare before with local', async () => {
	const r = repo();
	await commitFile('hist-old.txt', 'v1\n', 'hist one');
	await r.run(['mv', 'hist-old.txt', 'hist-new.txt']);
	await r.commit({ message: 'hist rename' });
	await commitFile('hist-new.txt', 'v2\n', 'hist two');
	const one = (await r.run(['rev-parse', 'HEAD~2'])).stdout.trim();
	await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(path.join(ws, 'hist-new.txt')));
	const h = await webview(/^History: hist-new\.txt/);
	await h.waitFor(`document.querySelectorAll('.commit-row').length === 3`, 'three revisions');
	await h.waitFor(`[...document.querySelectorAll('.commit-row .td.path')].some((e) => e.textContent === 'hist-old.txt')`, 'path column shows the old name');
	await h.clickText('.commit-row .text', 'hist two');
	await h.eval(`[...document.querySelectorAll('.commit-row')].find((e) => e.textContent.includes('hist one')).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true, ctrlKey: true }))`);
	await h.waitFor(`document.querySelectorAll('.commit-row.selected').length === 2`, 'two revisions selected');
	await new Promise((res) => setTimeout(res, 400));
	const logId = JSON.parse(await h.eval<string>(`document.querySelector('.commit-row.selected').dataset.vscodeContext`)).logId;
	await vscode.commands.executeCommand('changeline.log.showDiff', { logId });
	const d = await webview('Diff: hist-new.txt');
	await d.waitFor(`document.querySelector('.titles .title.l')?.textContent.includes(${JSON.stringify(one.slice(0, 7))})`, 'the older selected revision on the left');
	await d.waitFor(`document.querySelectorAll('.pane.r .ch').length === 1`, 'one change between the two revisions');
	await closeAll();
});

test('compare directories: the differences pane is a diff viewer (F7, Alt+arrows, Ctrl+Tab, typing, Replace / Insert / Remove), Set Delete, help, text in UTF-16', async () => {
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-dirpane-'));
	const a = path.join(base, 'a');
	const b = path.join(base, 'b');
	fs.mkdirSync(a, { recursive: true });
	fs.mkdirSync(b, { recursive: true });
	fs.writeFileSync(path.join(a, 'one.txt'), 'a\nb\nc\nd\ne\nf\ng\nh\n');
	fs.writeFileSync(path.join(b, 'one.txt'), 'A\nb\nc\nd\ne\nf\ng\nH\n');
	fs.writeFileSync(path.join(a, 'three.txt'), 'p\n');
	fs.writeFileSync(path.join(b, 'three.txt'), 'q\n');
	fs.writeFileSync(path.join(a, 'left-only.txt'), 'gone\n');
	fs.writeFileSync(path.join(a, 'utf16.txt'), 'same text\n');
	fs.writeFileSync(path.join(b, 'utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('same text\r\n', 'utf16le')]));
	const env = vscode.env as any;
	const openExternal = env.openExternal;
	const opened: string[] = [];
	env.openExternal = async (u: vscode.Uri) => (opened.push(u.toString(true)), true);
	const row = (name: string) => `[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes(${JSON.stringify(name)}))`;
	try {
		void vscode.commands.executeCommand('changeline.compareDirectories', vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
		const w = await webview('a ↔ b');
		await w.waitFor(`document.querySelectorAll('.entry').length === 4`, 'four files differ');
		await w.eval(`${row('one.txt')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))`);
		await w.waitFor(`document.querySelectorAll('.jg-menu .item').length > 0`, 'context menu of a file on both sides');
		assert.ok(!(await w.eval<boolean>(`[...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.includes('Set Delete'))`)), 'no Set Delete for a file on both sides');
		await w.key('Escape');
		await w.eval(`${row('left-only.txt')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))`);
		await w.clickText('.jg-menu .item', 'Set Delete');
		await w.waitFor(`${row('left-only.txt')}.querySelector('.op').classList.contains('op-delete')`, 'Set Delete for a file on one side');

		await w.eval(`${row('one.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.waitFor(`document.querySelectorAll('.preview .diff-view .pane.r [data-chunk]').length === 2 && !!document.querySelector('.preview .diff-view select[title="Viewer"]') && !!document.querySelector('.preview button[title="Diff Settings"]')`, 'the full diff viewer below the table', 15000);
		await w.waitFor(`!!document.querySelector('.preview .pane.r .ch.current[data-chunk="0"]')`, 'the first change of the file is the current one');
		await new Promise((r) => setTimeout(r, 300));
		await w.key('F7');
		await w.waitFor(`!!document.querySelector('.preview .pane.r .ch.current[data-chunk="1"]') && ${row('one.txt')}.classList.contains('selected')`, 'F7 goes to the next change of the file first');
		await w.key('F7');
		await w.waitFor(`${row('three.txt')}.classList.contains('selected') && [...document.querySelectorAll('.preview .pane.r .code')].some((e) => e.textContent === 'q')`, 'then to the next file that differs');
		await w.key('ArrowLeft', { alt: true });
		await w.waitFor(`${row('one.txt')}.classList.contains('selected') && document.querySelectorAll('.preview .pane.r [data-chunk]').length === 2`, 'Alt+Left: previous file');
		await w.key('ArrowRight', { alt: true });
		await w.waitFor(`${row('three.txt')}.classList.contains('selected') && [...document.querySelectorAll('.preview .pane.r .code')].some((e) => e.textContent === 'q')`, 'Alt+Right: next file');
		await w.key('ArrowLeft', { alt: true });
		await w.waitFor(`${row('one.txt')}.classList.contains('selected') && document.querySelectorAll('.preview .pane.r [data-chunk]').length === 2`, 'back to the first file');

		await w.key('Tab', { ctrl: true });
		await w.waitFor(`!!document.activeElement?.closest('.preview')`, 'Ctrl+Tab focuses the differences pane');
		await w.key('Tab', { ctrl: true });
		await w.waitFor(`document.activeElement?.classList.contains('rows')`, 'Ctrl+Tab goes back to the table');

		await w.eval(`[...document.querySelectorAll('.preview .pane.r .line')].find((l) => l.textContent === '3c').querySelector('.code').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.waitFor(`!!document.querySelector('.preview textarea.inline-editor')`, 'typing in the right side of the pane');
		await w.eval(`(() => { const ta = document.querySelector('.preview textarea.inline-editor'); ta.value = ta.value.replace('\\nc\\n', '\\nC\\n'); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await waitFor(() => fs.readFileSync(path.join(b, 'one.txt'), 'utf8') === 'A\nb\nC\nd\ne\nf\ng\nH\n', 'typed text saved to the right file', 10000);
		await w.key('Escape', {}, '.preview textarea.inline-editor');
		await w.waitFor(`document.querySelectorAll('.preview .pane.r [data-chunk]').length === 3`, 'three changes after typing');

		await w.eval(`document.querySelector('.preview .pane.l .ch[data-chunk="0"] .line').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await w.waitFor(`['Replace', 'Insert', 'Remove'].every((l) => [...document.querySelectorAll('.jg-menu .item')].some((e) => e.textContent.trim() === l))`, 'Replace, Insert and Remove in the context menu of the pane');
		await w.clickText('.jg-menu .item', 'Remove');
		await waitFor(() => fs.readFileSync(path.join(a, 'one.txt'), 'utf8') === 'b\nc\nd\ne\nf\ng\nh\n', 'Remove deletes the change from the left file');
		await w.waitFor(`!!document.querySelector('.preview .acts [data-action="acceptLeft"][data-remove-title]')`, 'remove buttons on the chevrons');
		await w.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true, bubbles: true }))`);
		await w.waitFor(`document.body.classList.contains('remove-mode') && [...document.querySelectorAll('.preview .acts [data-action="acceptLeft"]')].pop().title === 'Remove from the right'`, 'Shift turns the chevrons into Remove');
		await w.eval(`[...document.querySelectorAll('.preview .acts [data-action="acceptLeft"]')].pop().dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`);
		await waitFor(() => fs.readFileSync(path.join(b, 'one.txt'), 'utf8') === 'A\nb\nC\nd\ne\nf\ng\n', 'Shift+click removes the last change from the right file');
		await w.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }))`);

		await w.click('.rows');
		await w.eval(`document.querySelector('.rows').focus()`);
		await w.key('F1');
		await waitFor(() => opened.length >= 1 && opened.every((u) => u.endsWith('FEATURES.md#diff-and-merge')), 'F1 opens the documentation');
		await w.click('.dir-diff > .jg-toolbar button[title="Help (F1)"]');
		await waitFor(() => opened.length >= 2, 'the ? button of the folder diff');

		await w.select('select[title="Compare by"]', 'text');
		await w.waitFor(`!${row('utf16.txt')}`, 'a UTF-16 file with BOM and CRLF equals its UTF-8 copy when compared by text');
		await w.select('select[title="Compare by"]', 'contents');
		await w.click('button[title="Warn When Delete"]');
		await w.eval(`${row('left-only.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.key('Enter');
		await waitFor(() => !fs.existsSync(path.join(a, 'left-only.txt')), 'Set Delete deletes the file on its side');
	} finally {
		env.openExternal = openExternal;
		await api._test.services().context.globalState.update('changeline.dirDiff.warnWhenDelete', undefined);
		await closeAll();
		await removeTree(base);
	}
});

test('real keys: Ctrl+Tab in the folder diff and Ctrl+Shift+Tab in the diff viewer switch panes without the editor switcher of VS Code', async () => {
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-ctrltab-'));
	const a = path.join(base, 'a');
	const b = path.join(base, 'b');
	fs.mkdirSync(a);
	fs.mkdirSync(b);
	fs.writeFileSync(path.join(a, 'one.txt'), 'a\nb\nc\n');
	fs.writeFileSync(path.join(b, 'one.txt'), 'a\nB\nc\n');
	try {
		void vscode.commands.executeCommand('changeline.compareDirectories', vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
		const w = await webview('a ↔ b');
		await emulateFocus(true);
		await w.waitFor(`document.querySelectorAll('.entry').length === 1`, 'one file differs');
		await w.eval(`document.querySelector('.entry').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.waitFor(`document.querySelectorAll('.preview .pane.r [data-chunk]').length === 1`, 'differences pane');
		await w.eval(`document.querySelector('.dir-diff .rows').focus()`);
		await w.waitFor(`document.activeElement?.classList.contains('rows')`, 'table focused');
		await pressKey('Tab', 'Tab', 9, { ctrl: true });
		await w.waitFor(`!!document.activeElement?.closest('.preview')`, 'a real Ctrl+Tab moves the focus to the differences pane');
		const wb = await workbench();
		assert.equal(await wb.eval<boolean>(`!!document.querySelector('.quick-input-widget') && getComputedStyle(document.querySelector('.quick-input-widget')).display !== 'none'`), false, 'VS Code does not open its editor switcher');
		await pressKey('Tab', 'Tab', 9, { ctrl: true });
		await w.waitFor(`document.activeElement?.classList.contains('rows')`, 'a real Ctrl+Tab goes back to the table');
		const env = vscode.env as any;
		const openExternal = env.openExternal;
		const opened: string[] = [];
		env.openExternal = async (u: vscode.Uri) => (opened.push(u.toString(true)), true);
		try {
			await pressKey('F1', 'F1', 112);
			await waitFor(() => opened.some((u) => u.includes('github.com/marlonlng/changeline')), 'a real F1 opens the help of the folder diff');
			assert.equal(await wb.eval<boolean>(`(() => { const q = document.querySelector('.quick-input-widget'); return !!q && getComputedStyle(q).display !== 'none'; })()`), false, 'and not the Command Palette');
		} finally {
		await emulateFocus(false);
			env.openExternal = openExternal;
		}
		await closeAll();

		await commitFile('ctrl-shift-tab.txt', 'one\ntwo\n', 'ctrl shift tab base');
		fs.writeFileSync(path.join(ws, 'ctrl-shift-tab.txt'), 'one\nTWO\n');
		await vscode.commands.executeCommand('changeline.changes.open', await changed('ctrl-shift-tab.txt'));
		const d = await webview('Diff: ctrl-shift-tab.txt');
		await emulateFocus(true);
		await d.waitFor(`document.querySelectorAll('.pane.r .ch').length === 1`, 'diff shown');
		const area = await wb.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('.editor-group-container.active .editor-container').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
		await clickAt(area.x + area.w * 0.25, area.y + area.h * 0.6);
		await d.waitFor(`document.hasFocus() && !!document.activeElement?.closest('.pane.l')`, 'a real click puts the focus into the left side', 10000, `document.activeElement?.className`);
		await pressKey('Tab', 'Tab', 9, { ctrl: true, shift: true });
		await d.waitFor(`!!document.activeElement?.closest('.pane.r')`, 'a real Ctrl+Shift+Tab switches to the right side', 10000, `document.activeElement?.className`);
		assert.equal(await wb.eval<boolean>(`!!document.querySelector('.quick-input-widget') && getComputedStyle(document.querySelector('.quick-input-widget')).display !== 'none'`), false, 'VS Code does not open its editor switcher for Ctrl+Shift+Tab');
	} finally {
		await emulateFocus(false);
		await repo().restore(['ctrl-shift-tab.txt']).catch(() => undefined);
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
		await closeAll();
		await removeTree(base);
	}
});

test('real keys: F1 and Shift+Cmd/Ctrl+D in the diff viewer, Cmd/Ctrl+F and Ctrl+F5 in a log tab stay in Changeline', async () => {
	const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
	const wb = await workbench();
	const quickInputShown = () => wb.eval<boolean>(`(() => { const q = document.querySelector('.quick-input-widget'); return !!q && getComputedStyle(q).display !== 'none'; })()`);
	const clickEditor = async (fx: number, fy: number) => {
		const area = await wb.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('.editor-group-container.active .editor-container').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
		await clickAt(area.x + area.w * fx, area.y + area.h * fy);
	};
	const env = vscode.env as any;
	const openExternal = env.openExternal;
	const opened: string[] = [];
	env.openExternal = async (u: vscode.Uri) => (opened.push(u.toString(true)), true);
	try {
		await commitFile('real-keys.txt', 'one\ntwo\n', 'real keys base');
		fs.writeFileSync(path.join(ws, 'real-keys.txt'), 'one\nTWO\n');
		await vscode.commands.executeCommand('changeline.changes.open', await changed('real-keys.txt'));
		const d = await webview('Diff: real-keys.txt');
		await emulateFocus(true);
		await d.waitFor(`document.querySelectorAll('.pane.r .ch').length === 1`, 'diff shown');
		await clickEditor(0.25, 0.6);
		await d.waitFor(`document.hasFocus()`, 'the diff viewer has the focus');
		await pressKey('F1', 'F1', 112);
		await waitFor(() => opened.some((u) => u.includes('github.com/marlonlng/changeline')), 'F1 opens the help of the diff viewer');
		assert.equal(await quickInputShown(), false, 'F1 does not open the Command Palette');
		await pressKey('D', 'KeyD', 68, { ...mod, shift: true });
		await d.waitFor(`!!document.querySelector('.jg-menu')`, 'Shift+Cmd/Ctrl+D opens the diff settings');
		assert.equal(await wb.eval<boolean>(`/run and debug/i.test(document.querySelector('.part.sidebar .title-label')?.textContent ?? '')`), false, 'the Run and Debug view stays closed');
		await pressKey('Escape', 'Escape', 27);
		fs.writeFileSync(path.join(ws, 'real-keys-search.txt'), 'zzrealkeyszz\n');
		await vscode.commands.executeCommand('workbench.action.findInFiles', { query: 'zzrealkeyszz', triggerSearch: true });
		await waitFor(async () => (await wb.eval<number>(`document.querySelectorAll('.search-view .monaco-list-row').length`)) > 0, 'search results exist (VS Code binds F4 to Focus Next Search Result)');
		await clickEditor(0.25, 0.6);
		await d.waitFor(`document.hasFocus()`, 'the diff viewer has the focus again');
		await pressKey('F4', 'F4', 115);
		await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === vscode.Uri.file(path.join(ws, 'real-keys.txt')).fsPath, 'F4 jumps to the source of the diff, not to the next search result', 10000);
		await new Promise((r) => setTimeout(r, 1000));
		assert.ok(!vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'real-keys-search.txt')), 'the search result was not opened by F4');
		await vscode.commands.executeCommand('search.action.clearSearchResults');
		await closeAll();

		void vscode.commands.executeCommand('changeline.showLogInNewTab', { repo: repo().root, branches: ['main'] });
		const log = await webview('Log: main');
		await emulateFocus(true);
		await log.waitFor(`${LOG_ROWS} > 0`, 'log tab with commits');
		await clickEditor(0.5, 0.5);
		await log.waitFor(`document.hasFocus()`, 'the log tab has the focus');
		await pressKey('f', 'KeyF', 70, mod);
		await waitFor(async () => (await quickInputShown()) && (await wb.eval<string>(`document.querySelector('.quick-input-widget .quick-input-title')?.textContent ?? ''`)).includes('Go to Hash'), 'Cmd/Ctrl+F opens Go to Hash / Branch / Tag');
		assert.equal(await wb.eval<boolean>(`[...document.querySelectorAll('.simple-find-part-wrapper')].some((e) => e.classList.contains('visible'))`), false, 'the find widget of VS Code stays closed');
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
		await clickEditor(0.5, 0.5);
		await pressKey('F5', 'F5', 116, { ctrl: true });
		await new Promise((r) => setTimeout(r, 1500));
		assert.equal(await quickInputShown(), false, 'Ctrl+F5 refreshes the log without starting Run Without Debugging');
	} finally {
		await emulateFocus(false);
		env.openExternal = openExternal;
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
		await closeAll();
		await repo().restore(['real-keys.txt']).catch(() => undefined);
		fs.rmSync(path.join(ws, 'real-keys-search.txt'), { force: true });
	}
});

test('blank diff in the three-side viewer: every side can be typed into and the comparison follows', async () => {
	const w = vscode.window as any;
	const pick = w.showQuickPick;
	try {
		await vscode.commands.executeCommand('changeline.blankDiff');
		const input = await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff && (vscode.window.tabGroups.activeTabGroup.activeTab.input as vscode.TabInputTextDiff), 'blank diff');
		for (const [uri, text] of [[input.original, 'alpha\nbeta\n'], [input.modified, 'alpha\nbeta\n']] as const) {
			const edit = new vscode.WorkspaceEdit();
			edit.insert(uri, new vscode.Position(0, 0), text);
			await vscode.workspace.applyEdit(edit);
		}
		w.showQuickPick = async (items: any) => (await items).find((i: { source: string }) => i.source === 'empty');
		await vscode.commands.executeCommand('changeline.blankDiff.threeSide');
		const m = await webview('Blank Diff');
		await m.waitFor(`/1 difference/.test(document.querySelector('.jg-toolbar .counter')?.textContent ?? '')`, 'the empty third text differs from the others', 10000, `document.querySelector('.jg-toolbar .counter')?.textContent`);
		await m.click('.pane.r');
		await m.waitFor(`!!document.querySelector('.pane.r textarea.side-editor')`, 'a click into the empty right side opens it for typing');
		await m.eval(`(() => { const ta = document.querySelector('.pane.r textarea.side-editor'); ta.value = 'alpha\\nbeta\\n'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await m.waitFor(`/0 differences/.test(document.querySelector('.jg-toolbar .counter')?.textContent ?? '')`, 'the comparison follows the typed text', 10000, `document.querySelector('.jg-toolbar .counter')?.textContent`);
		await m.eval(`document.querySelector('.pane.r textarea.side-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
		await m.waitFor(`!document.querySelector('textarea.side-editor')`, 'Escape leaves the editing');
		await m.click('.pane.l');
		await m.eval(`(() => { const ta = document.querySelector('.pane.l textarea.side-editor'); ta.value = 'alpha\\nBETA\\n'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await m.waitFor(`/1 difference/.test(document.querySelector('.jg-toolbar .counter')?.textContent ?? '')`, 'the left side can be edited too', 10000, `document.querySelector('.jg-toolbar .counter')?.textContent`);
		await waitFor(async () => ((await api._test.mergePanel()!.request('ready')) as { left: string }).left === 'alpha\nBETA\n', 'the edited text reaches the panel');
	} finally {
		w.showQuickPick = pick;
		for (let i = 0; i < 4 && vscode.window.tabGroups.all.some((g) => g.tabs.length); i++) {
			await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor').then(undefined, () => undefined);
		}
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
});

test('compare directories: states, filters and synchronize; three-side diff of a merge commit', async () => {
	const os = await import('os');
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-dirs-'));
	const a = path.join(base, 'a');
	const b = path.join(base, 'b');
	fs.mkdirSync(path.join(a, 'sub'), { recursive: true });
	fs.mkdirSync(b, { recursive: true });
	fs.writeFileSync(path.join(a, 'same.txt'), 'x\n');
	fs.writeFileSync(path.join(b, 'same.txt'), 'x\n');
	fs.writeFileSync(path.join(a, 'diff.txt'), 'left\n');
	fs.writeFileSync(path.join(b, 'diff.txt'), 'right\n');
	fs.writeFileSync(path.join(a, 'sub', 'only-left.txt'), 'l\n');
	fs.writeFileSync(path.join(b, 'only-right.txt'), 'r\n');
	fs.writeFileSync(path.join(a, 'samesize.txt'), 'aaa\n');
	fs.writeFileSync(path.join(b, 'samesize.txt'), 'bbb\n');
	try {
		void vscode.commands.executeCommand('changeline.compareDirectories', vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
		const w = await webview('a ↔ b');
		await w.waitFor(`document.querySelectorAll('.entry').length === 4`, 'equal files hidden by default');
		assert.deepEqual(await w.eval(`[...document.querySelectorAll('.entry')].map((e) => [...e.classList].find((c) => ['left', 'right', 'different', 'equal'].includes(c)))`), ['different', 'right', 'different', 'left']);
		await w.clickText('.entry', 'only-left.txt');
		const stub = vscode.window as any;
		const warn = stub.showWarningMessage;
		stub.showWarningMessage = async (_m: string, _o: unknown, ...items: string[]) => items[0];
		try {
			await w.click('button[title="Synchronize Selected to the Right"]');
			await waitFor(() => fs.existsSync(path.join(b, 'sub', 'only-left.txt')), 'file copied to the right folder');
		} finally {
			stub.showWarningMessage = warn;
		}
		await w.waitFor(`document.querySelectorAll('.entry').length === 3`, 'the synchronized file is equal now');
		await w.select('select[title="Compare by"]', 'size');
		await w.waitFor(`document.querySelectorAll('.entry').length === 2 && ![...document.querySelectorAll('.entry')].some((e) => e.textContent.includes('samesize.txt'))`, 'files of the same size are equal when compared by size');
		const now = Date.now() / 1000;
		fs.utimesSync(path.join(a, 'samesize.txt'), now, now - 60);
		fs.utimesSync(path.join(b, 'samesize.txt'), now, now);
		await w.select('select[title="Compare by"]', 'timestamp');
		await w.waitFor(`[...document.querySelectorAll('.entry.different')].some((e) => e.textContent.includes('samesize.txt'))`, 'different timestamps differ');
		fs.utimesSync(path.join(a, 'samesize.txt'), now, now);
		await w.select('select[title="Compare by"]', 'contents');
		await w.waitFor(`[...document.querySelectorAll('.entry.different')].some((e) => e.textContent.includes('samesize.txt'))`, 'different contents differ');
		await w.clickText('.entry', 'samesize.txt');
		await w.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('samesize.txt')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
		await w.clickText('.jg-menu .item', 'Exclude from Results');
		await w.waitFor(`![...document.querySelectorAll('.entry')].some((e) => e.textContent.includes('samesize.txt'))`, 'Exclude from Results hides the entry');
		await w.click('button[title="Refresh"]');
		await w.waitFor(`[...document.querySelectorAll('.entry')].some((e) => e.textContent.includes('samesize.txt'))`, 'Refresh brings it back');

		fs.writeFileSync(path.join(a, 'crlf.txt'), 'x\r\ny\r\n');
		fs.writeFileSync(path.join(b, 'crlf.txt'), 'x\ny\n');
		await w.click('button[title="Refresh"]');
		await w.waitFor(`[...document.querySelectorAll('.entry.different')].some((e) => e.textContent.includes('crlf.txt'))`, 'line separators differ by contents');
		await w.select('select[title="Compare by"]', 'text');
		await w.waitFor(`![...document.querySelectorAll('.entry')].some((e) => e.textContent.includes('crlf.txt'))`, 'equal when compared by text');
		await w.select('select[title="Compare by"]', 'contents');
		await w.clickText('.entry', 'diff.txt');
		await w.waitFor(`!!document.querySelector('.preview .diff-view [data-chunk]')`, 'differences of the selected file below the table');
		await w.waitFor(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('only-right.txt'))?.querySelector('.op')?.classList.contains('op-copyLeft')`, 'a right-only file is copied to the left by default');
		stub.showWarningMessage = async (_m: string, _o: unknown, ...items: string[]) => items[0];
		try {
			await w.click('button[title="Synchronize All (Ctrl+Enter)"]');
			await waitFor(() => fs.existsSync(path.join(a, 'only-right.txt')), 'Synchronize All copied the right-only file to the left');
		} finally {
			stub.showWarningMessage = warn;
		}
		assert.equal(fs.readFileSync(path.join(b, 'diff.txt'), 'utf8'), 'right\n', 'rows without an action stay untouched');

		fs.writeFileSync(path.join(a, 'new-left.txt'), 'new on the left\n');
		fs.writeFileSync(path.join(b, 'new-right.txt'), 'new on the right\n');
		await w.click('button[title="Refresh"]');
		await w.waitFor(`[...document.querySelectorAll('.entry')].some((e) => e.textContent.includes('new-right.txt'))`, 'new files listed');
		await w.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('new-left.txt')).dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await w.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('new-right.txt')).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }))`);
		await w.click('button[title="Compare New Files with Each Other"]');
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label.includes('new-right.txt'))), 'the two new files compared');
		const compared = await waitFor(() => api._test.diffPanel(), 'diff of the new files');
		assert.deepEqual(Object.values((await compared.request('ready')) as { left: string; right: string }).filter((v) => typeof v === 'string' && v.startsWith('new on')).sort(), ['new on the left\n', 'new on the right\n']);
		await w.type('.jg-toolbar input[type="search"]', '*.txt & !new*');
		await w.waitFor(`document.querySelectorAll('.entry').length > 0 && ![...document.querySelectorAll('.entry')].some((e) => e.textContent.includes('new-'))`, 'filter with & and !');
		await w.type('.jg-toolbar input[type="search"]', 'new-left | new-right');
		await w.waitFor(`document.querySelectorAll('.entry').length === 2`, 'filter with |');
		await w.type('.jg-toolbar input[type="search"]', '');
		await w.eval(`document.querySelector('.entry.selected')?.classList.remove('selected')`);
		await w.key('F7');
		await w.waitFor(`document.querySelectorAll('.entry.selected').length === 1 && !document.querySelector('.entry.selected').classList.contains('equal')`, 'F7 selects the next file that differs');
		await w.click('button[title="Mirror to Right"]');
		await w.waitFor(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('new-right.txt'))?.querySelector('.op')?.classList.contains('op-delete') && [...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('new-left.txt'))?.querySelector('.op')?.classList.contains('op-copyRight')`, 'Mirror to Right: copy to the right, delete what is only on the right');
		let asked = 0;
		stub.showWarningMessage = async () => (asked++, undefined);
		try {
			await w.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('new-right.txt')).dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
			await w.key('Enter');
			await waitFor(() => asked === 1, 'Warn When Delete asks before deleting');
			assert.ok(fs.existsSync(path.join(b, 'new-right.txt')), 'nothing deleted when the warning is cancelled');
			await w.click('button[title="Warn When Delete"]');
			await w.waitFor(`!document.querySelector('button[title="Warn When Delete"]').classList.contains('active')`, 'Warn When Delete off');
			await w.click('button[title="Mirror to Right"]');
			await w.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('new-right.txt')).dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
			await w.key('Enter');
			await waitFor(() => !fs.existsSync(path.join(b, 'new-right.txt')), 'deleted without asking');
			assert.equal(asked, 1);
		} finally {
			stub.showWarningMessage = warn;
			await api._test.services().context.globalState.update('changeline.dirDiff.warnWhenDelete', undefined);
		}
		await w.clickText('.entry', 'diff.txt');
		await w.waitFor(`!!document.querySelector('.preview [data-action="revert"]')`, 'the differences pane offers to take changes over');
		await w.click('.preview [data-action="revert"]');
		await waitFor(() => fs.readFileSync(path.join(b, 'diff.txt'), 'utf8') === 'left\n', 'the change of the left file taken into the right one');
		await w.key('z', { ctrl: true });
		await waitFor(() => fs.readFileSync(path.join(b, 'diff.txt'), 'utf8') === 'right\n', 'Ctrl+Z undoes it');
		await w.eval(`(() => { const i = document.querySelectorAll('.heads .path-input')[1]; i.value = ${JSON.stringify(a)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
		await w.waitFor(`document.querySelectorAll('.heads .head-path')[1].title === ${JSON.stringify(a)} && document.querySelectorAll('.entry').length === 0`, 'a folder typed into the path field is compared');
		await w.eval(`(() => { const i = document.querySelectorAll('.heads .path-input')[1]; i.value = ${JSON.stringify(b)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
		await w.waitFor(`document.querySelectorAll('.heads .head-path')[1].title === ${JSON.stringify(b)}`, 'back to the right folder');
		await w.click('button[title="Swap Sides"]');
		await w.waitFor(`document.querySelector('.heads .head-path').title === ${JSON.stringify(b)}`, 'sides swapped');
		await closeAll();

		const r = repo();
		await r.checkout('main', { newBranch: 'three-ours' });
		await commitFile('three.txt', 'one\ntwo\nthree\n', 'three base');
		await r.checkout('three-ours', { newBranch: 'three-br' });
		await commitFile('three.txt', 'one\ntwo\nTHREE\n', 'three theirs');
		await r.checkout('three-ours');
		await commitFile('three.txt', 'ONE\ntwo\nthree\n', 'three ours');
		await r.merge('three-br');
		await r.refresh();
		const merge = (await r.revParse('HEAD'))!;
		await r.checkout('main');
		await r.refresh();
		await vscode.commands.executeCommand('changeline.showLog');
		const c = await waitFor(() => api._test.logView.current, 'log controller', 15000);
		c.setSelection([]);
		void vscode.commands.executeCommand('changeline.logFile.showThreeSideDiff', { logId: c.id, hash: merge, path: 'three.txt', status: 'M' });
		const m = await webview(/^three\.txt in merge /);
		await m.waitFor(`[...document.querySelectorAll('.m-titles .title')].map((e) => e.textContent).join('|').includes('Merge result')`, 'three titles');
		assert.equal(await m.eval(`document.querySelector('.m-footer').hidden`), true, 'read-only, nothing to apply');
		assert.equal(await m.count('.acts .act'), 0, 'no accept buttons');
		await m.waitFor(`/2 differences/.test(document.querySelector('.jg-toolbar .counter').textContent)`, 'both parents differ from the result');
	} finally {
		await closeAll();
		await repo().run(['checkout', '-q', 'main']).catch(() => undefined);
		await repo().run(['branch', '-D', 'three-br', 'three-ours']).catch(() => undefined);
		await repo().refresh();
		await removeTree(base);
	}
});

test('log: Show Only Affected Changes in the details while the log is filtered by paths', async () => {
	const r = repo();
	fs.mkdirSync(path.join(ws, 'aff'), { recursive: true });
	fs.writeFileSync(path.join(ws, 'aff', 'one.txt'), 'one\n');
	fs.writeFileSync(path.join(ws, 'aff-other.txt'), 'other\n');
	await r.stage(['aff/one.txt', 'aff-other.txt']);
	await r.commit({ message: 'affected changes commit' });
	await r.refresh();
	try {
		await vscode.commands.executeCommand('changeline.showLog', { repo: r.root, hash: await r.revParse('HEAD') });
		const v = await webview('Log');
		const files = `[...document.querySelectorAll('.details-files .jg-file-tree .jg-row')].map((e) => e.textContent.trim()).join('|')`;
		await v.waitFor(`${files}.includes('one.txt') && ${files}.includes('aff-other.txt')`, 'both files of the commit in the details', 15000, files);
		assert.equal(await v.count('button[title="Show Only Affected Changes"]'), 0, 'the switch only exists with a paths filter');
		api._test.logView.current!.setFilters({ paths: ['aff'] });
		await v.waitFor(`!!document.querySelector('button[title="Show Only Affected Changes"]')`, 'the switch appears with the paths filter');
		await v.waitFor(`[...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'affected changes commit')`, 'the commit still in the filtered log');
		await v.clickText('.commit-row .text', 'affected changes commit');
		await v.waitFor(`${files}.includes('aff-other.txt')`, 'all files while the switch is off', 15000, files);
		await v.click('button[title="Show Only Affected Changes"]');
		await v.waitFor(`${files}.includes('one.txt') && !${files}.includes('aff-other.txt')`, 'only the files below the filtered path', 10000, files);
		await v.click('button[title="Show Only Affected Changes"]');
		await v.waitFor(`${files}.includes('aff-other.txt')`, 'all files again', 10000, files);
		api._test.logView.current!.setFilters({});
	} finally {
		await closeAll();
	}
});

test('log: signature column for signed commits', async () => {
	const r = repo();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changeline-sig-'));
	cp.execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, 'key')]);
	const email = (await r.getConfig('user.email')) ?? 'e2e@example.com';
	fs.writeFileSync(path.join(dir, 'allowed'), `${email} ${fs.readFileSync(path.join(dir, 'key.pub'), 'utf8')}`);
	await r.runOp(['config', 'gpg.ssh.allowedSignersFile', path.join(dir, 'allowed')]);
	try {
		fs.writeFileSync(path.join(ws, 'signed.txt'), 'signed\n');
		await r.stage(['signed.txt']);
		await r.runOp(['-c', 'gpg.format=ssh', '-c', `user.signingkey=${path.join(dir, 'key')}`, 'commit', '-q', '-S', '-m', 'signed commit']);
		await r.refresh();
		await vscode.commands.executeCommand('changeline.showLog', { repo: r.root, hash: await r.revParse('HEAD') });
		const v = await webview('Log');
		await v.waitFor(`[...document.querySelectorAll('.commit-row')].some((row) => row.textContent.includes('signed commit') && !!row.querySelector('.td.sig-G .codicon-verified-filled'))`, 'a verified signature in the signature column', 15000);
		assert.match(await v.eval<string>(`[...document.querySelectorAll('.commit-row')].find((row) => row.textContent.includes('signed commit')).querySelector('.td.sig').title`), /^Verified signature/);
	} finally {
		await r.runOp(['config', '--unset', 'gpg.ssh.allowedSignersFile']).catch(() => undefined);
		await removeTree(dir);
		await closeAll();
	}
});

test('log: all repositories in one log with a root column', async () => {
	const nested = path.join(ws, 'nested-repo');
	fs.mkdirSync(nested, { recursive: true });
	const env = { ...process.env, GIT_AUTHOR_NAME: 'E2E Tester', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'E2E Tester', GIT_COMMITTER_EMAIL: 'e2e@example.com' };
	cp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: nested, env });
	fs.writeFileSync(path.join(nested, 'n.txt'), 'nested\n');
	cp.execFileSync('git', ['add', '.'], { cwd: nested, env });
	cp.execFileSync('git', ['commit', '-qm', 'nested repo commit'], { cwd: nested, env });
	try {
		await vscode.commands.executeCommand('changeline.refresh');
		await waitFor(() => api.repositories().length === 2, 'nested repository found', 15000);
		await vscode.commands.executeCommand('changeline.showLog');
		const v = await webview('Log');
		await v.waitFor(`!!document.querySelector('select.repo-select option[value="*"]')`, 'All Repositories option');
		await v.select('select.repo-select', '*');
		await v.waitFor(`(document.querySelector('.table-body').scrollTop = 0, true) && [...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'nested repo commit') && document.querySelectorAll('.commit-row .root-strip').length > 0`, 'newest commit from the nested repository with root colors', 15000);
		await v.waitFor(`(document.querySelector('.table-body').scrollTop = document.querySelector('.table-body').scrollHeight, true) && [...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'initial commit')`, 'oldest commit of the main repository', 15000);
		await v.eval(`document.querySelector('.table-body').scrollTop = 0`);
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Root Names');
		await v.waitFor(`[...document.querySelectorAll('.commit-row .td.root')].some((e) => e.textContent === 'nested-repo')`, 'root names column');
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Root Names');
		await v.clickText('.commit-row .text', 'nested repo commit');
		await waitFor(() => api._test.logView.current?.repo?.root && fs.realpathSync.native(api._test.logView.current.repo.root) === fs.realpathSync.native(nested), 'actions work on the repository of the selected commit');
		const w = vscode.window as any;
		const pick = w.showQuickPick;
		w.showQuickPick = async (items: any) => (await items).filter((i: any) => fs.realpathSync.native(i.root) === fs.realpathSync.native(nested));
		try {
			await v.click('button.filter-main[title="Filter by Roots"]');
			await v.waitFor(`[...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'nested repo commit') && ![...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'initial commit')`, 'only the commits of the chosen root', 15000, `JSON.stringify({ rows: [...document.querySelectorAll('.commit-row .text')].map((e) => e.textContent).slice(0, 5), filters: [...document.querySelectorAll('.filter-main')].map((b) => b.title) })`);
		} finally {
			w.showQuickPick = pick;
		}
		const view = await waitFor(() => api._test.logControllers().find((x) => x.repoRoot === '*' && x.currentFilters?.roots?.length === 1), 'the Roots filter is the filter of the log of all repositories', 15000).catch((e: Error) => {
			throw new Error(`${e.message}: ${JSON.stringify(api._test.logControllers().map((x) => ({ root: x.repoRoot, roots: x.currentFilters?.roots })))}`);
		});
		const before = new Set(api._test.logControllers());
		await vscode.commands.executeCommand('changeline.showLogInNewTab', { logId: view.id });
		const tab = await waitFor(() => api._test.logControllers().find((x) => !before.has(x) && x.repoRoot === '*'), 'the + opens a log of all repositories');
		assert.deepEqual(tab.scope.filters?.roots?.map((x) => fs.realpathSync.native(x)), [fs.realpathSync.native(nested)], 'with the Roots filter');
		await closeAll();
		await v.click('button.filter-main[title="Roots: nested-repo"] + .filter-clear');
		await v.waitFor(`(document.querySelector('.table-body').scrollTop = document.querySelector('.table-body').scrollHeight, true) && [...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'initial commit')`, 'all roots again', 15000);
		await v.eval(`document.querySelector('.table-body').scrollTop = 0`);
		const nestedRoot = api.repositories().find((x) => fs.realpathSync.native(x.root) === fs.realpathSync.native(nested))!.root;
		await v.waitFor(`[...document.querySelectorAll('.commit-row .root-strip')].some((e) => e.title === ${JSON.stringify(`nested-repo
${nestedRoot}`)})`, 'the color stripe shows the name and the path of the root', 10000, `[...document.querySelectorAll('.commit-row .root-strip')].map((e) => e.title).slice(0, 3)`);
		await withQuickPicks(async (picks) => {
			await v.click('button[title="Go to Hash/Branch/Tag (Ctrl+F)"]');
			const qp = await waitFor(() => picks.find((p) => p.title === 'Go to Hash / Branch / Tag' && p.items.length), 'Go to Hash/Branch/Tag');
			const mains = qp.items.filter((i: any) => i.ref === 'main');
			assert.deepEqual(mains.map((i: any) => i.description).sort(), [path.basename(ws), 'nested-repo'].sort(), 'the same branch of both repositories, with the repository name');
			assert.ok(mains.every((i: any) => i.iconPath instanceof vscode.ThemeIcon && (i.iconPath as vscode.ThemeIcon).color), 'and its color');
			await acceptItem(qp, mains.find((i: any) => i.description === path.basename(ws)));
			const head = await repo().revParse('HEAD');
			await waitFor(() => api._test.logView.current?.selectedCommits[0]?.hash === head && fs.realpathSync.native(api._test.logView.current!.repo!.root) === fs.realpathSync.native(ws), 'main of the chosen repository selected');
		});
		await v.select('select.repo-select', repo().root);
		await v.waitFor(`![...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'nested repo commit')`, 'back to one repository');
	} finally {
		await removeTree(nested);
		await vscode.commands.executeCommand('changeline.refresh');
		await waitFor(() => api.repositories().length === 1, 'nested repository gone', 15000);
	}
});

test('log: highlight not cherry-picked commits of a filtered branch', async () => {
	await vscode.commands.executeCommand('changeline.showLogInNewTab', { repo: repo().root, branches: ['feature'] });
	const v = await webview('Log: feature');
	await v.waitFor(`document.querySelectorAll('.commit-row').length > 1`, 'feature log');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Not Cherry-Picked Commits');
	await v.waitFor(`[...document.querySelectorAll('.commit-row.not-picked .text')].map((e) => e.textContent).join() === 'feature change' && document.querySelectorAll('.commit-row.picked').length > 0`, 'the commit missing in the current branch stands out');
	await v.click('button[title="View Options"]');
	await v.clickText('.jg-menu .item', 'Not Cherry-Picked Commits');
	await closeAll();
});

/** Captures the quick picks the extension creates while `fn` runs. */
async function withQuickPicks<T>(fn: (picks: vscode.QuickPick<any>[]) => Promise<T>): Promise<T> {
	const w = vscode.window as any;
	const create = w.createQuickPick;
	const picks: vscode.QuickPick<any>[] = [];
	w.createQuickPick = () => {
		const qp = create();
		picks.push(qp);
		return qp;
	};
	try {
		return await fn(picks);
	} finally {
		w.createQuickPick = create;
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
	}
}

/** Accepts an item of a quick pick like the user does: focus it in the workbench, then Enter. */
async function acceptItem(qp: vscode.QuickPick<any>, item: any): Promise<void> {
	qp.activeItems = [item];
	const wb = await workbench();
	await wb.waitFor(`!!document.querySelector('.quick-input-widget .monaco-list-row.focused')`, 'quick pick row focused');
	await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
}

const setting = (key: string, value: unknown) => vscode.workspace.getConfiguration('changeline').update(key, value, vscode.ConfigurationTarget.Global);

test('log tab: date pattern, current branch, collapse one linear branch, commit details, diff preview at the bottom, Go to, user filter, issue preview, branches pane keys', async () => {
	const r = repo();
	await closeAll();
	await setting('log.dateFormat', 'absolute');
	await setting('log.datePattern', 'yyyy/MM/dd');
	await setting('log.issuePreviewDelay', 50);
	await setting('issueNavigation', [{ pattern: 'UI-\\d+', link: 'https://issues.example/$0' }]);
	try {
		await r.run(['checkout', '-q', '-b', 'ui-run']);
		for (const n of [1, 2, 3, 4]) {
			await commitFile('ui-run.txt', `${n}\n`, `ui run ${n}`);
		}
		await r.run(['checkout', '-q', 'main']);
		await r.run(['merge', '--no-ff', '-q', '-m', 'Merge ui-run', 'ui-run']);
		await r.run(['branch', '-D', 'ui-run']);
		await r.run(['-c', 'user.name=Zed Other', '-c', 'user.email=zed@example.com', 'commit', '-q', '--allow-empty', '-m', 'fix UI-42 in the log']);
		await r.refresh();
		await vscode.commands.executeCommand('changeline.showLogInNewTab', { repo: r.root });
		const title = `Log: ${r.name}`;
		const v = await webview(title);
		const c = await waitFor(() => api._test.logControllers().find((x) => x.scope.title === title), 'controller of the log tab');
		await v.waitFor(`${LOG_ROWS} > 5`, 'commits listed');
		await v.click('button[title="Show Branches"]');
		await v.click('button[title="Show Details"]');
		await v.waitFor(`document.querySelectorAll('.commit-row .td.date').length > 0`, 'the date column in the wider table', 10000, `JSON.stringify({ width: window.innerWidth, center: document.querySelector('.center-pane')?.clientWidth })`);
		assert.ok(await v.eval<boolean>(`[...document.querySelectorAll('.commit-row .td.date')].every((e) => /^\\d{4}\\/\\d{2}\\/\\d{2}$/.test(e.textContent))`), await v.eval<string>(`document.querySelector('.commit-row .td.date').textContent`));
		await v.click('button[title="Show Branches"]');
		await v.click('button[title="Show Details"]');
		assert.match(await v.eval<string>(`getComputedStyle(document.querySelector('.ref-label.current')).backgroundColor`), /232, 196, 36/, 'the current branch label is yellow');

		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Current Branch');
		await v.waitFor(`document.querySelectorAll('.commit-row.current-branch').length > 0 && document.querySelectorAll('.commit-row.dim').length === 0`, 'commits of the current branch on a blue background, nothing dimmed');
		assert.match(await v.eval<string>(`getComputedStyle(document.querySelector('.commit-row.current-branch:not(.selected)')).backgroundColor`), /75, 143, 226/);
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Current Branch');
		await v.waitFor(`document.querySelectorAll('.commit-row.current-branch').length === 0`, 'highlight off');

		const all = await v.eval<number>(LOG_ROWS);
		const clickNode = (subject: string) => `(() => { const row = [...document.querySelectorAll('.commit-row')].find((e) => e.querySelector('.text')?.textContent === ${JSON.stringify(subject)}); const hit = row?.querySelector('.node-hit'); if (!hit) return false; hit.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`;
		await whileScrolling(v, clickNode('ui run 2'), 'click on a commit of the linear branch');
		await v.waitFor(`${LOG_ROWS} === ${all - 2}`, 'the clicked linear branch collapsed', 10000, LOG_ROWS);
		await whileScrolling(v, `[...document.querySelectorAll('.collapsed-marker')].some((m) => m.closest('.commit-row').querySelector('.text').textContent === 'ui run 4')`, 'marker on the newest commit of the collapsed branch');
		await whileScrolling(v, clickNode('ui run 4'), 'click on the collapsed branch');
		await v.waitFor(`${LOG_ROWS} === ${all}`, 'expanded again by clicking it');

		await v.eval(`document.querySelector('.table-body').scrollTop = 0`);
		await v.clickText('.commit-row .text', 'ui run 4');
		await v.waitFor(`!!document.querySelector('.details-message') && !!document.querySelector('.details-files .jg-row')`, 'commit details below the changed files');
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Commit Details');
		await v.waitFor(`!document.querySelector('.details-message') && !!document.querySelector('.details-files .jg-row')`, 'commit details hidden, changed files kept');
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Commit Details');
		await v.waitFor(`!!document.querySelector('.details-message')`, 'commit details shown again');
		await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
		await v.click('button[title="Show Diff Preview"]');
		await v.waitFor(`!!document.querySelector('.jg-split-h > .preview-pane')`, 'diff preview on the right', 10000, `JSON.stringify({ width: innerWidth, panes: [...document.querySelectorAll('.jg-split-h > *')].map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().width)) })`);
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Bottom');
		await v.waitFor(`!!document.querySelector('.center-pane > .preview-pane.bottom') && !document.querySelector('.jg-split-h > .preview-pane')`, 'diff preview below the commits');
		await v.waitFor(`document.querySelectorAll('.preview-pane.bottom .pane.r .ch').length > 0`, 'the diff of the selected file at the bottom');
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Right');
		await v.waitFor(`!!document.querySelector('.jg-split-h > .preview-pane')`, 'back on the right');
		await v.click('button[title="Show Diff Preview"]');

		await withQuickPicks(async (picks) => {
			await v.click('button[title="Go to Hash/Branch/Tag (Ctrl+F)"]');
			const qp = await waitFor(() => picks.find((p) => p.title === 'Go to Hash / Branch / Tag' && p.items.length), 'Go to Hash/Branch/Tag from the toolbar');
			assert.ok(qp.items.some((i: any) => i.favorites?.includes('main')), 'a Favorites entry');
			await acceptItem(qp, qp.items.find((i: any) => i.ref === 'feature'));
			const tip = await r.revParse('feature');
			await waitFor(() => c.selectedCommits[0]?.hash === tip, 'the tip of feature selected');
			await v.click('button[title="View Options"]');
			await v.clickText('.jg-menu .item', 'Go to Hash/Branch/Tag...');
			const again = await waitFor(() => picks.find((p) => p !== qp && p.title === 'Go to Hash / Branch / Tag' && p.items.length), 'the menu entry opens the same picker with completion');
			await acceptItem(again, again.items.find((i: any) => i.favorites));
			await v.waitFor(
				`[...document.querySelectorAll('button.filter-main')].some((b) => b.title.startsWith('Branch: main'))`,
				'Favorites shows the commits of the favorite branches',
				15000,
				`[...document.querySelectorAll('button.filter-main')].map((b) => b.title)`,
			);
		});
		c.setFilters({});

		c.setFilters({ users: ['E2E Tester'] });
		await v.waitFor(`!!document.querySelector('button.filter-main[title="User: E2E Tester"]') && ![...document.querySelectorAll('.commit-row .text')].some((e) => e.textContent === 'fix UI-42 in the log')`, 'filtered by one user');
		await withQuickPicks(async (picks) => {
			await v.click('button.filter-main[title="User: E2E Tester"]');
			const qp = await waitFor(() => picks.find((p) => p.title === 'User' && p.items.length), 'user filter');
			assert.ok(qp.items.some((i: any) => i.label === 'Zed Other'), 'authors outside the loaded commits are offered');
			const wb = await workbench();
			await wb.eval(`(() => { const i = document.querySelector('.quick-input-widget .quick-input-box input'); i.value = 'Nobody Typed'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
			await waitFor(() => qp.items.some((i: any) => i.label === 'Nobody Typed'), 'the typed name is offered');
			await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
			await v.waitFor(`!!document.querySelector('button.filter-main[title="User: E2E Tester, Nobody Typed"]')`, 'the typed name is added to the filter', 10000, `[...document.querySelectorAll('button.filter-main')].map((b) => b.title).join(' | ')`);
		});
		c.setFilters({});
		await v.waitFor(`${LOG_ROWS} === ${all}`, 'filters cleared');

		await v.eval(`document.querySelector('.table-body').scrollTop = 0`);
		await v.waitFor(`!!document.querySelector('.commit-row .issue-link')`, 'issue id linked in the subject');
		await v.eval(`document.querySelector('.commit-row .issue-link').dispatchEvent(new MouseEvent('mouseenter'))`);
		await v.waitFor(`document.querySelector('.issue-preview')?.textContent.includes('https://issues.example/UI-42')`, 'issue preview after the delay');
		await v.eval(`document.querySelector('.commit-row .issue-link').dispatchEvent(new MouseEvent('mouseleave'))`);
		await v.waitFor(`!document.querySelector('.issue-preview')`, 'preview gone');

		const featureRow = `[...document.querySelectorAll('.branches-pane .jg-row')].find((e) => e.querySelector('.name')?.textContent === 'feature')`;
		await v.eval(`${featureRow}.click()`);
		await v.key(' ', {}, '.branch-list');
		await v.waitFor(`!!${featureRow}?.querySelector('.fav')`, 'Space marks the branch as favorite');
		await v.key(' ', {}, '.branch-list');
		await v.waitFor(`!${featureRow}?.querySelector('.fav')`, 'Space again removes the mark');
		await vscode.env.clipboard.writeText('');
		await v.key('c', process.platform === 'darwin' ? { meta: true } : { ctrl: true }, '.branch-list');
		await waitFor(async () => (await vscode.env.clipboard.readText()) === 'feature', 'Ctrl/Cmd+C copies the branch name');
	} finally {
		await setting('log.dateFormat', undefined);
		await setting('log.datePattern', undefined);
		await setting('log.issuePreviewDelay', undefined);
		await setting('issueNavigation', undefined);
		await closeAll();
	}
});

test('log: Update Info branch filter, merged without conflicts, changes to each merged commit separately, another log tab', async () => {
	const r = repo();
	await closeAll();
	const before = (await r.revParse('HEAD'))!;
	await r.run(['checkout', '-q', '-b', 'ui-upd']);
	await commitFile('upd-side.txt', 'side\n', 'upd side');
	await r.run(['checkout', '-q', 'main']);
	await commitFile('upd-main.txt', 'main\n', 'upd main');
	await r.run(['merge', '--no-ff', '-q', '-m', 'Merge ui-upd', 'ui-upd']);
	await r.refresh();
	const after = (await r.revParse('HEAD'))!;
	const title = 'Update Info: ui';
	try {
		await vscode.commands.executeCommand('changeline.showLog', { repo: r.root, revisions: [`${before}..${after}`], title });
		const v = await webview(title);
		const c = await waitFor(() => api._test.logControllers().find((x) => x.scope.title === title), 'controller of the tab');
		const texts = `[...document.querySelectorAll('.commit-row .text')].map((e) => e.textContent).join('|')`;
		await v.waitFor(`document.querySelectorAll('.commit-row').length === 3`, 'the commits of the update', 10000, texts);
		assert.ok(await v.eval<boolean>(`!!document.querySelector('button.filter-main[title="Filter by Branch"]')`), 'Branch filter in a tab with a revision range');
		c.setFilters({ branches: ['ui-upd'] });
		await v.waitFor(`${texts} === 'upd side'`, 'the update restricted to the branch', 10000, texts);
		c.setFilters({});
		await v.waitFor(`document.querySelectorAll('.commit-row').length === 3`, 'all commits of the update again');

		await v.clickText('.commit-row .text', 'Merge ui-upd');
		await v.waitFor(`document.querySelector('.merged-clean')?.textContent.includes('Merged without conflicts')`, 'message for a merge without conflicts');
		await v.clickText('.merged-clean .jg-link', 'Show Changes to All Parents');
		await v.waitFor(`document.querySelectorAll('.details-pane .parent-group').length === 2 && document.querySelector('.details-pane select.parent-select').value === '-2'`, 'the changes to each parent');
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Changes to Each Merged Commit Separately');
		await v.clickText('.commit-row .text', 'upd main');
		await v.waitFor(`!document.querySelector('.details-pane .parent-group')`, 'an ordinary commit');
		await v.clickText('.commit-row .text', 'Merge ui-upd');
		await v.waitFor(`document.querySelectorAll('.details-pane .parent-group').length === 2`, 'merge commits show the changes to each parent right away');
		await v.click('button[title="View Options"]');
		await v.clickText('.jg-menu .item', 'Changes to Each Merged Commit Separately');

		await v.click('button[title="Open Another Log Tab"]');
		await waitFor(() => api._test.logControllers().filter((x) => x.scope.title === title).length === 2, 'another tab with the same range and title');
		assert.deepEqual(api._test.logControllers().filter((x) => x.scope.title === title).map((x) => x.scope.revisions), [[`${before}..${after}`], [`${before}..${after}`]]);
	} finally {
		await closeAll();
		await r.run(['branch', '-D', 'ui-upd']).catch(() => undefined);
	}
});

test('file history: diff preview on by default and shared by History tabs, All branches, history limit, commits of HEAD rewritable', async () => {
	const r = repo();
	const shared = () => api._test.services().context.globalState.get<Record<string, unknown>>('changeline.history.viewOptions', {});
	await closeAll();
	await commitFile('hp.txt', 'history preview first revision of hp\n', 'hp one');
	await commitFile('hp.txt', 'history preview second revision of hp\n', 'hp two');
	await r.run(['checkout', '-q', '-b', 'hp-side']);
	await commitFile('hp.txt', 'history preview side revision of hp\n', 'hp side');
	await r.run(['checkout', '-q', 'main']);
	await commitFile('hp-other.txt', 'x\n', 'hp other');
	try {
		await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(path.join(ws, 'hp.txt')));
		const h = await webview(/^History: hp\.txt/);
		const c = await waitFor(() => api._test.logControllers().find((x) => x.scope.kind === 'history' && x.scope.path === 'hp.txt'), 'history controller');
		await h.waitFor(`document.querySelectorAll('.commit-row').length === 2`, 'revisions of HEAD', 10000, `[...document.querySelectorAll('.commit-row .subject .text')].map((e) => e.textContent).join(' / ') + ' :: ' + document.querySelector('.filter-bar')?.textContent`);
		await h.waitFor(`!!document.querySelector('.preview-pane')`, 'diff preview shown by default');
		const ctx = await h.eval<{ inHead: boolean }>(`JSON.parse(document.querySelector('.commit-row').dataset.vscodeContext)`);
		assert.equal(ctx.inHead, true, 'Fixup, Squash Into, Edit Message and Drop offered although HEAD does not change the file');

		await withQuickPicks(async (picks) => {
			await h.click('button.filter-main[title="Filter by Branch"]');
			const qp = await waitFor(() => picks.find((p) => p.items.some((i: any) => i.ref === '*')), 'All in the branch filter of a history');
			qp.hide();
		});
		c.setFilters({ branches: ['*'] });
		await h.waitFor(`document.querySelectorAll('.commit-row').length === 3 && !!document.querySelector('button.filter-main[title="Branch: All"]')`, 'the history of all branches');
		const side = await h.eval<{ inHead: boolean }>(`JSON.parse([...document.querySelectorAll('.commit-row')].find((e) => e.textContent.includes('hp side')).dataset.vscodeContext)`);
		assert.equal(side.inHead, false, 'a commit of another branch cannot be rewritten');
		c.setFilters({});
		await h.waitFor(`document.querySelectorAll('.commit-row').length === 2`, 'HEAD again');

		await h.clickText('.commit-row .text', 'hp two');
		await h.waitFor(`!!document.querySelector('button[title="Show Diff Preview"]')`, 'details of the revision');
		await h.click('button[title="Show Diff Preview"]');
		await h.waitFor(`!document.querySelector('.preview-pane')`, 'preview turned off');
		await waitFor(() => shared().showDiffPreview === false, 'the option is kept for History tabs');
		await closeAll();
		await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(path.join(ws, 'hp-other.txt')));
		const other = await webview(/^History: hp-other\.txt/);
		await other.waitFor(`document.querySelectorAll('.commit-row').length === 1`, 'history of another file');
		assert.equal(await other.eval<boolean>(`!!document.querySelector('.preview-pane')`), false, 'another History tab opens without the preview');
		await other.clickText('.commit-row .text', 'hp other');
		await other.waitFor(`!!document.querySelector('button[title="Show Diff Preview"]')`, 'details of the revision');
		await other.click('button[title="Show Diff Preview"]');
		await waitFor(() => shared().showDiffPreview === true, 'preview on again for History tabs');
		await closeAll();

		await setting('history.limit', 1);
		await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(path.join(ws, 'hp.txt')));
		const limited = await webview(/^History: hp\.txt/);
		await limited.waitFor(`document.querySelectorAll('.commit-row').length === 1 && document.querySelector('.commit-row .text').textContent === 'hp two'`, 'history limited to one row');
	} finally {
		await setting('history.limit', undefined);
		await closeAll();
		await r.run(['branch', '-D', 'hp-side']).catch(() => undefined);
	}
});

test('compare panel: Show Diff and Ctrl+D for the selected file, Swap Branches for Show Diff with Working Tree', async () => {
	const r = repo();
	await closeAll();
	await commitFile('cmp-main.txt', 'main only\n', 'compare main only');
	await vscode.commands.executeCommand('changeline.showLog');
	const lc = await waitFor(() => api._test.logView.current, 'log controller', 15000);
	await lc.ready;
	try {
		await vscode.commands.executeCommand('changeline.logBranch.diffWorking', { logId: lc.id, ref: 'feature', refType: 'head' });
		const v = await webview('Diff between feature and working tree');
		const row = `[...document.querySelectorAll('.files-only .jg-row')].find((e) => e.querySelector('.name')?.textContent === 'cmp-main.txt')`;
		await v.waitFor(`!!${row}?.querySelector('.name.st-A')`, 'a file of the working tree that feature does not have is added');
		await v.click('button[title="Swap Branches"]');
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((x) => x.label === 'Compare Working Tree with feature')), 'the panel title follows the swap');
		await v.waitFor(`!!${row}?.querySelector('.name.st-D') && document.querySelector('.files-head').textContent.startsWith('Working Tree')`, 'swapped: the working tree on the left, the file is deleted towards feature');
		assert.equal(await v.eval<boolean>(`document.querySelector('button[title="Show Diff (Ctrl+D)"]').disabled`), true, 'Show Diff needs a selected file');
		await v.eval(`${row}.click()`);
		await v.waitFor(`!document.querySelector('button[title="Show Diff (Ctrl+D)"]').disabled`, 'Show Diff enabled');
		await v.click('button[title="Show Diff (Ctrl+D)"]');
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Diff: cmp-main.txt')), 'diff of the selected file from the toolbar');
		const d = await webview('Diff: cmp-main.txt');
		await d.waitFor(`document.querySelector('.titles .title.l')?.textContent.includes('Working Tree')`, 'the working tree on the left of the swapped diff', 10000, `document.querySelector('.titles')?.textContent`);
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		await waitFor(() => !vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Diff: cmp-main.txt')), 'diff closed');
		await v.key('d', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Diff: cmp-main.txt')), 'Ctrl/Cmd+D opens the diff too');
	} finally {
		await closeAll();
	}
});

test('dialogs: New Branch validates the name and creates the branch without checkout', async () => {
	void vscode.commands.executeCommand('changeline.newBranch', repo());
	const d = await webview(/^Create New Branch from /);
	await d.waitFor(
		`(() => { const i = document.querySelector('.field input[type="text"]'); if (i && i.value !== 'bad~name') { i.focus(); i.value = 'bad~name'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } return document.querySelector('.field .error')?.textContent === "'bad~name' is not a valid branch name" && document.querySelector('.buttons .jg-btn.primary').disabled; })()`,
		'invalid name rejected',
		10000,
		`JSON.stringify({ value: document.querySelector('.field input[type="text"]')?.value, error: document.querySelector('.field .error')?.textContent ?? null })`,
	);
	await d.type('.field input[type="text"]', 'with space');
	await d.waitFor(`!document.querySelector('.field .error')`, 'spaces are replaced by the cleanup symbol instead of being rejected');
	await d.type('.field input[type="text"]', 'feature');
	await d.waitFor(`document.querySelector('.field .error')?.textContent === "Branch 'feature' already exists"`, 'existing branch rejected');
	await d.type('.field input[type="text"]', 'ui-branch');
	await d.waitFor(`!document.querySelector('.field .error') && !document.querySelector('.buttons .jg-btn.primary').disabled`, 'valid name accepted');
	await d.clickText('.field.check label.jg-check', 'Checkout branch');
	await d.clickText('.buttons .jg-btn.primary', 'Create');
	await waitFor(async () => (await repo().revParse('refs/heads/ui-branch')) === (await repo().revParse('HEAD')), 'branch created');
	await repo().refresh();
	assert.equal(repo().state.branch, 'main', 'not checked out');
});

/** Number of rows in the virtual commit list of the log (rendered or not). */
const LOG_ROWS = `Math.round(parseFloat(document.querySelector('.table-body > div[style]')?.style.height ?? '0') / 22)`;

/** Waits until `expression` holds, scrolling through the virtual commit list of the log so that all rows get rendered. */
async function whileScrolling(v: Webview, expression: string, what: string): Promise<void> {
	await v.waitFor(`(() => { if (${expression}) return true; const b = document.querySelector('.table-body'); b.scrollTop = b.scrollTop + b.clientHeight >= b.scrollHeight ? 0 : b.scrollTop + b.clientHeight / 2; return false; })()`, what, 15000);
}

/** Waits until the dialog overlay with `selector` is shown in the webview; on timeout the error names why the overlay fell back. */
async function overlayShown(v: Webview, selector: string, overlay: DialogOverlay, what: string): Promise<void> {
	try {
		await v.waitFor(`!!document.querySelector('.jg-dialog-overlay:not(.measuring) ${selector}')`, what);
	} catch (e) {
		throw new Error(`${(e as Error).message}; overlay fallback: ${overlay.lastFallback ?? 'none'}`);
	}
}

const dialogTabs = () =>
	vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith('changeline.dialog'));

/** Maximizes or restores the panel, so dialogs fit as overlay into the log even on small screens. */
async function maximizePanel(on: boolean): Promise<void> {
	const wb = await workbench();
	const maximized = () => wb.eval<boolean>(`document.querySelector('.part.panel').getBoundingClientRect().height > window.innerHeight * 0.6`);
	if ((await maximized()) !== on) {
		await vscode.commands.executeCommand('workbench.action.toggleMaximizedPanel');
		await waitFor(async () => (await maximized()) === on, on ? 'panel maximized' : 'panel restored');
	}
}

test('dialogs from the log open as overlay in the log: edit commit message, Escape cancels', async () => {
	await commitFile('overlay.txt', 'overlay\n', 'overlay before');
	await vscode.commands.executeCommand('changeline.showLog');
	await maximizePanel(true);
	try {
		const log = await webview('Log');
		const logId = api._test.logView.current!.id;
		const dialogs = api._test.logView.current!.dialogs;
		void vscode.commands.executeCommand('changeline.log.editMessage', { logId, hash: (await repo().revParse('HEAD'))! });
		await overlayShown(log, 'textarea', dialogs, 'edit message overlay in the log');
		assert.match(await log.eval<string>(`document.querySelector('.jg-dialog-overlay textarea').value`), /^overlay before/);
		assert.equal(dialogTabs().length, 0, 'no dialog tab');
		await log.type('.jg-dialog-overlay textarea', 'overlay after');
		await log.clickText('.jg-dialog-overlay .buttons .jg-btn.primary', 'OK');
		await waitFor(async () => (await repo().getCommit('HEAD')).subject === 'overlay after', 'message changed');
		await log.waitFor(`!document.querySelector('.jg-dialog-overlay')`, 'overlay closed after OK');

		void vscode.commands.executeCommand('changeline.log.editMessage', { logId, hash: (await repo().revParse('HEAD'))! });
		await overlayShown(log, 'textarea', dialogs, 'overlay opened again');
		await log.key('Escape', {}, '.jg-dialog-overlay textarea');
		await log.waitFor(`!document.querySelector('.jg-dialog-overlay')`, 'Escape closes the overlay');
		assert.equal((await repo().getCommit('HEAD')).subject, 'overlay after');
	} finally {
		await maximizePanel(false);
	}
});

test('single-choice dialogs are quick picks: reset from the log', async () => {
	const before = (await repo().revParse('HEAD'))!;
	await commitFile('reset-pick.txt', 'pick\n', 'reset pick');
	void vscode.commands.executeCommand('changeline.log.resetToHere', { logId: api._test.logView.current!.id, hash: before });
	const rows = await waitFor(async () => {
		const r = await quickPickRows();
		return r.length === 4 && r;
	}, 'reset types in a quick pick');
	assert.deepEqual(rows.map((r) => /^(Soft|Mixed|Hard|Keep)/.exec(r)?.[1]), ['Soft', 'Mixed', 'Hard', 'Keep']);
	assert.equal(dialogTabs().length, 0, 'no dialog tab');
	const wb = await workbench();
	await wb.eval(`(() => { const i = document.querySelector('.quick-input-widget .quick-input-box input'); i.value = 'Keep'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await waitFor(async () => (await quickPickRows())[0]?.startsWith('Keep'), 'filtered to Keep');
	await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
	await waitFor(async () => (await repo().revParse('HEAD')) === before, 'branch reset');
	assert.equal(fs.existsSync(path.join(ws, 'reset-pick.txt')), false, 'keep reset removed the committed file');
});

test('dialogs from the Commit tool window open as overlay in the commit message view', async () => {
	await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
	const wb = await workbench();
	const toggleLocalChanges = () => wb.eval(`[...document.querySelectorAll('.pane-header')].find((h) => h.textContent.includes('Local Changes')).click()`);
	const expanded = () => wb.eval<boolean>(`[...document.querySelectorAll('.pane-header')].find((h) => h.textContent.includes('Local Changes')).getAttribute('aria-expanded') === 'true'`);
	if (await expanded()) {
		await toggleLocalChanges();
	}
	try {
		const cv = await webview('Commit');
		await cv.waitFor(`window.innerHeight >= 240`, 'commit message view has room', 10000, `window.innerHeight`);
		void vscode.commands.executeCommand('changeline.changes.newChangelist');
		await overlayShown(cv, 'input[type="text"]', api._test.commitDialogs, 'new changelist overlay');
		assert.equal(dialogTabs().length, 0, 'no dialog tab');
		await cv.type('.jg-dialog-overlay input[type="text"]', 'Overlay list');
		await cv.clickText('.jg-dialog-overlay .buttons .jg-btn.primary', 'OK');
		const list = await waitFor(() => api._test.services().changelists.findByName('Overlay list'), 'changelist created');
		await cv.waitFor(`!document.querySelector('.jg-dialog-overlay')`, 'overlay closed');
		api._test.services().changelists.remove(list.id);
	} finally {
		if (!(await expanded())) {
			await toggleLocalChanges();
		}
	}
});

test('Commit Changes dialog with the non-modal commit interface off: files, message, Commit closes it', async () => {
	await commitFile('dialog-commit.txt', 'a\n', 'dialog commit base');
	await commitFile('dialog-skip.txt', 'b\n', 'dialog skip base');
	fs.writeFileSync(path.join(ws, 'dialog-commit.txt'), 'a changed\n');
	fs.writeFileSync(path.join(ws, 'dialog-skip.txt'), 'b changed\n');
	await changed('dialog-commit.txt');
	await changed('dialog-skip.txt');
	const cl = api._test.services().changelists;
	const included = api._test.changesView.allFiles().filter((f) => cl.isIncluded(f.abs)).map((f) => f.abs);
	cl.includeOnly([]);
	const cfg = vscode.workspace.getConfiguration('changeline');
	await cfg.update('commit.nonModal', false, vscode.ConfigurationTarget.Global);
	try {
		void vscode.commands.executeCommand('changeline.commit');
		const d = await webview('Commit Changes');
		await d.waitFor(`['dialog-commit.txt', 'dialog-skip.txt'].every((p) => [...document.querySelectorAll('.dialog-file')].some((e) => e.textContent.includes(p)))`, 'the changed files with checkboxes');
		await d.eval(`(() => { const row = [...document.querySelectorAll('.dialog-file')].find((e) => e.textContent.includes('dialog-commit.txt')); const box = row.querySelector('input[type=checkbox]'); if (!box.checked) box.click(); })()`);
		await d.eval(`(() => { const row = [...document.querySelectorAll('.dialog-file')].find((e) => e.textContent.includes('dialog-skip.txt')); const box = row.querySelector('input[type=checkbox]'); if (box.checked) box.click(); })()`);
		await d.waitFor(`(() => { const box = (p) => [...document.querySelectorAll('.dialog-file')].find((e) => e.textContent.includes(p)).querySelector('input[type=checkbox]').checked; return box('dialog-commit.txt') && !box('dialog-skip.txt'); })()`, 'only one file checked');
		await d.type('textarea.message', 'Committed from the dialog');
		await d.waitFor(`!document.querySelector('.footer .jg-btn.primary').disabled`, 'Commit enabled');
		await d.clickText('.footer .jg-btn.primary', 'Commit');
		await waitFor(async () => (await repo().log({ limit: 1 }))[0]?.subject === 'Committed from the dialog', 'committed');
		await waitFor(() => !vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Commit Changes')), 'the dialog closes after the commit');
		assert.equal((await repo().getContent('HEAD', 'dialog-skip.txt')).toString(), 'b\n', 'the unchecked file is not committed');
	} finally {
		await cfg.update('commit.nonModal', undefined, vscode.ConfigurationTarget.Global);
		await closeAll();
		await repo().restore(['dialog-skip.txt']);
		cl.includeOnly(included.filter((abs) => !abs.endsWith('dialog-commit.txt')));
	}
});

test('Shelve Changes dialog: summary of the checked files, collapsible directories', async () => {
	fs.mkdirSync(path.join(ws, 'shelve-ui'), { recursive: true });
	await commitFile('shelve-ui/one.txt', '1\n', 'shelve ui one');
	await commitFile('shelve-ui/two.txt', '2\n', 'shelve ui two');
	fs.writeFileSync(path.join(ws, 'shelve-ui/one.txt'), '1 changed\n');
	fs.writeFileSync(path.join(ws, 'shelve-ui/two.txt'), '2 changed\n');
	const one = await changed('shelve-ui/one.txt');
	const two = await changed('shelve-ui/two.txt');
	const summary = `document.querySelector('.checklist-summary')?.textContent`;
	try {
		void vscode.commands.executeCommand('changeline.changes.shelve', one, [one, two]);
		const d = await webview('Shelve Changes');
		await d.waitFor(`${summary} === '2 of 2 files selected: 2 modified'`, 'summary of the checked files', 10000, summary);
		await d.clickText('.checklist .jg-row label', 'shelve-ui/two.txt');
		await d.waitFor(`${summary} === '1 of 2 files selected: 1 modified'`, 'the summary follows the checkboxes', 10000, summary);
		await d.waitFor(`(() => { const b = [...document.querySelectorAll('.buttons .jg-btn')].find((x) => x.textContent.includes('Group by Directory')); if (b) setTimeout(() => b.click(), 0); return !!b; })()`, 'Group by Directory clicked');
		let g = d;
		await waitFor(async () => {
			g = await webview('Shelve Changes');
			return g.eval<boolean>(`!!document.querySelector('.checklist-group')`).catch(() => false);
		}, 'files grouped by directory');
		await g.waitFor(`document.querySelectorAll('.checklist .in-group').length === 2`, 'directory expanded');
		await g.click('.checklist-tools button[title="Collapse All"]');
		await g.waitFor(`document.querySelectorAll('.checklist .in-group').length === 0 && document.querySelectorAll('.checklist-group').length === 1`, 'Collapse All');
		await g.click('.checklist-group .twistie');
		await g.waitFor(`document.querySelectorAll('.checklist .in-group').length === 2`, 'the directory expanded again');
		await g.waitFor(`${summary} === '1 of 2 files selected: 1 modified'`, 'the checked files stay', 10000, summary);
		await g.clickText('.buttons .jg-btn', 'Cancel');
	} finally {
		await closeAll();
		await repo().restore(['shelve-ui/one.txt', 'shelve-ui/two.txt']);
	}
});

test('parity: Shelve Changes dialog shows the diff of the clicked file in its diff pane, Ctrl+D shows the differences', async () => {
	fs.mkdirSync(path.join(ws, 'shelve-pv'), { recursive: true });
	await commitFile('shelve-pv/one.txt', 'first\n', 'shelve pv one');
	await commitFile('shelve-pv/two.txt', 'second\n', 'shelve pv two');
	fs.writeFileSync(path.join(ws, 'shelve-pv/one.txt'), 'first changed\n');
	fs.writeFileSync(path.join(ws, 'shelve-pv/two.txt'), 'second changed\n');
	const one = await changed('shelve-pv/one.txt');
	const two = await changed('shelve-pv/two.txt');
	const pane = `document.querySelector('.dialog-preview .diff-preview')`;
	try {
		void vscode.commands.executeCommand('changeline.changes.shelve', one, [one, two]);
		const d = await webview('Shelve Changes');
		await d.waitFor(`${pane}?.querySelector('.titles .path')?.textContent.includes('shelve-pv/one.txt') && [...${pane}.querySelectorAll('.pane.r .code')].some((c) => c.textContent.includes('first changed'))`, 'the diff pane shows the first file', 10000, `${pane}?.textContent`);
		await d.clickText('.checklist .jg-row', 'shelve-pv/two.txt');
		await d.waitFor(`${pane}?.querySelector('.titles .path')?.textContent.includes('shelve-pv/two.txt') && [...${pane}.querySelectorAll('.pane.r .code')].some((c) => c.textContent.includes('second changed'))`, 'the diff pane follows the clicked file', 10000, `${pane}?.textContent`);
		await d.waitFor(`document.querySelector('.checklist-summary')?.textContent === '2 of 2 files selected: 2 modified'`, 'clicking a row does not change its checkbox');
		await d.key('d', { ctrl: true }, '.jg-dialog');
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label.startsWith('Diff: one.txt'))), 'Ctrl+D shows the differences');
	} finally {
		await closeAll();
		await repo().restore(['shelve-pv/one.txt', 'shelve-pv/two.txt']);
	}
});

test('parity: Add Issue Navigation Link dialog previews the links of the example while typing', async () => {
	const w = vscode.window as any;
	const show = w.showQuickPick;
	let calls = 0;
	w.showQuickPick = async (items: vscode.QuickPickItem[]) => (calls++ === 0 ? items.find((i) => i.label.includes('Add Issue Navigation Link')) : undefined);
	try {
		void vscode.commands.executeCommand('changeline.configureIssueNavigation');
		const d = await webview('Add Issue Navigation Link');
		await d.waitFor(`document.querySelectorAll('.jg-dialog input[type=text]').length === 3`, 'pattern, link and example');
		for (const [i, v] of [[0, 'T-(\\d+)'], [1, 'https://t.example/$1'], [2, 'Fix T-5']] as const) {
			await d.eval(`(() => { const el = document.querySelectorAll('.jg-dialog input[type=text]')[${i}]; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
			await d.waitFor(`document.querySelectorAll('.jg-dialog input[type=text]')[${i}].value === ${JSON.stringify(v)}`, 'typed');
			await new Promise((r) => setTimeout(r, 100));
		}
		await d.waitFor(`document.querySelector('.live-hint')?.textContent === 'T-5 → https://t.example/5'`, 'the preview of the link', 10000, `document.querySelector('.jg-dialog')?.textContent`);
		await d.clickText('.buttons .jg-btn', 'Cancel');
	} finally {
		w.showQuickPick = show;
		await closeAll();
	}
});

test('interactive rebase dialog: drop with the toolbar, reword with the R key', async () => {
	await commitFile('rb1.txt', '1\n', 'rb one');
	await commitFile('rb2.txt', '2\n', 'rb two');
	await commitFile('rb3.txt', '3\n', 'rb three');
	const base = (await repo().revParse('HEAD~3'))!;
	await vscode.commands.executeCommand('changeline.interactiveRebase', { repo: repo().root, base });
	const v = await webview('Rebasing main');
	await v.waitFor(`document.querySelectorAll('.entry').length === 3`, 'three commits');
	assert.deepEqual(await v.eval(`[...document.querySelectorAll('.entry .name')].map((e) => e.textContent)`), ['rb three', 'rb two', 'rb one']);
	await v.clickText('.entry .name', 'rb two');
	await v.key('f');
	await v.waitFor(`document.querySelectorAll('.entry .g-line').length === 2`, 'the fixup is joined to the commit it goes into');
	await v.key('p');
	await v.waitFor(`!document.querySelector('.entry .g-line')`, 'no joins after picking again');
	await v.waitFor(`!!document.querySelector('.commit-details .jg-file-tree .jg-row')`, 'changed files of the commit');
	await v.eval(`document.querySelector('.commit-details .jg-file-tree .jg-row').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
	await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label === 'Diff: rb2.txt')), 'a changed file opens from the rebase dialog');
	await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) => tab.label === 'Diff: rb2.txt'));
	const rebaseTab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((tab) => tab.label === 'Rebasing main');
	assert.ok(rebaseTab, 'rebase dialog still open');
	await v.clickText('.entry .name', 'rb two');
	await v.click('button.action-btn[title^="Remove the commit"]');
	await v.waitFor(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('rb two')).classList.contains('action-drop')`, 'rb two marked as drop');
	await v.clickText('.entry .name', 'rb three');
	await v.key('r');
	await v.waitFor(`!!document.querySelector('.message-editor textarea')`, 'message editor for reword', 10000, `[...document.querySelectorAll('.entry')].map((e) => e.className + ' ' + e.textContent.slice(0, 30))`);
	await v.type('.message-editor textarea', 'rb three (reworded)');
	await v.clickText('.footer .jg-btn.primary', 'Start Rebasing');
	await waitFor(async () => (await repo().getCommit('HEAD')).subject === 'rb three (reworded)', 'rebased');
	assert.equal((await repo().getCommit('HEAD~1')).subject, 'rb one');
	assert.ok(!fs.existsSync(path.join(ws, 'rb2.txt')), 'dropped commit removed');
});

test('Rebase dialog with --interactive opens the interactive rebase onto the chosen branch', async () => {
	const r = repo();
	await r.checkout('main', { newBranch: 'irb-onto' });
	await commitFile('irb-onto.txt', 'o\n', 'irb onto commit');
	await r.checkout('main');
	await commitFile('irb-mine.txt', 'm\n', 'irb mine');
	api._test.setDialogResponder((spec) => (spec.title === 'Rebase main' ? { button: 'ok', values: { onto: 'irb-onto', interactive: true } } : undefined));
	try {
		await vscode.commands.executeCommand('changeline.rebase', r);
		const v = await webview('Rebasing main');
		await v.waitFor(`document.querySelector('.base-row')?.textContent === 'onto irb-onto' && document.querySelectorAll('.entry').length === 1`, 'the commits of main rebased onto the chosen branch');
		await v.clickText('.footer .jg-btn.primary', 'Start Rebasing');
		await waitFor(async () => (await r.getCommit('HEAD~1')).subject === 'irb onto commit', 'rebased onto irb-onto');
		assert.equal((await r.getCommit('HEAD')).subject, 'irb mine');
	} finally {
		api._test.setDialogResponder(undefined);
		await r.run(['branch', '-D', 'irb-onto']).catch(() => undefined);
		await r.refresh();
		await closeAll();
	}
});

test('Rebase dialog with --interactive: autosquash, --update-refs, --onto with old and new base; Abort Rebase after a stop', async () => {
	const r = repo();
	const original = r.state.branch!;
	const w = vscode.window as any;
	const shown = { info: w.showInformationMessage, warning: w.showWarningMessage };
	let stopped = '';
	w.showInformationMessage = async (m: string, ...items: unknown[]) => (m.startsWith('Rebase stopped for editing') ? ((stopped = m), items.find((i) => i === 'Abort Rebase')) : undefined);
	w.showWarningMessage = async (m: string, ...items: unknown[]) => (m.startsWith('Abort rebase?') ? items.find((i) => i === 'Abort') : undefined);
	try {
		await r.checkout(original, { newBranch: 'ias-onto' });
		await commitFile('ias-onto.txt', 'o\n', 'ias onto commit');
		await r.checkout(original, { newBranch: 'ias-onto2' });
		await commitFile('ias-onto2.txt', 'o2\n', 'ias second onto commit');
		await r.checkout(original, { newBranch: 'ias-work' });
		await commitFile('ias-target.txt', 't\n', 'ias target');
		await r.run(['branch', 'ias-mid']);
		await commitFile('ias-other.txt', 'x\n', 'ias other');
		await commitFile('ias-target.txt', 't2\n', 'fixup! ias target');
		api._test.setDialogResponder((spec) => (spec.title === 'Rebase ias-work' ? { button: 'ok', values: { onto: 'ias-onto', interactive: true, autosquash: true, updateRefs: true } } : undefined));
		await vscode.commands.executeCommand('changeline.rebase', r);
		let v = await webview('Rebasing ias-work');
		await v.waitFor(`[...document.querySelectorAll('.entry .name')].map((e) => e.textContent).join('|') === 'ias other|fixup! ias target|ias target'`, 'the fixup! commit is moved after its target', 10000, `[...document.querySelectorAll('.entry .name')].map((e) => e.textContent).join('|')`);
		assert.ok(await v.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('fixup! ias target')).classList.contains('action-fixup')`), 'with the fixup action');
		await v.clickText('.footer .jg-btn.primary', 'Start Rebasing');
		await waitFor(async () => (await r.getCommit('HEAD')).subject === 'ias other', 'rebased');
		assert.equal((await r.getCommit('HEAD~1')).subject, 'ias target');
		assert.equal((await r.getContent('HEAD~1', 'ias-target.txt')).toString(), 't2\n', 'the fixup was squashed into its target');
		assert.equal((await r.getCommit('HEAD~2')).subject, 'ias onto commit', 'onto the chosen branch');
		if (api._test.services().git.versionAtLeast(2, 38)) {
			assert.equal(await r.revParse('ias-mid'), await r.revParse('HEAD~1'), '--update-refs moved the branch at the rewritten commit');
		}

		const oldBase = (await r.revParse('HEAD~1'))!;
		const before = await r.revParse('HEAD');
		api._test.setDialogResponder((spec) => (spec.title === 'Rebase ias-work' ? { button: 'ok', values: { onto: oldBase, interactive: true, useOnto: true, newBase: 'ias-onto2' } } : undefined));
		await vscode.commands.executeCommand('changeline.rebase', r);
		v = await webview('Rebasing ias-work');
		await v.waitFor(`document.querySelector('.base-row')?.textContent === 'onto ias-onto2' && document.querySelectorAll('.entry').length === 1`, 'only the commits after the old base, onto the new base');
		await v.clickText('.entry .name', 'ias other');
		await v.key('e');
		await v.waitFor(`document.querySelector('.entry').classList.contains('action-edit')`, 'stop to edit');
		await v.clickText('.footer .jg-btn.primary', 'Start Rebasing');
		await waitFor(() => stopped, 'the rebase stops for editing');
		await waitFor(async () => (await r.refresh(), r.state.operation === 'none'), 'Abort Rebase in the notification aborts the rebase');
		assert.equal(await r.revParse('HEAD'), before, 'back where the rebase started');
	} finally {
		w.showInformationMessage = shown.info;
		w.showWarningMessage = shown.warning;
		api._test.setDialogResponder(undefined);
		if (r.state.operation !== 'none') {
			await r.run(['rebase', '--abort']).catch(() => undefined);
		}
		await r.checkout(original);
		await r.run(['branch', '-D', 'ias-onto', 'ias-onto2', 'ias-work', 'ias-mid']).catch(() => undefined);
		await r.refresh();
		await closeAll();
	}
});

test('push dialog: commits to push, new branch marker, push to a remote', async () => {
	const r = repo();
	const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'jg-remote-'));
	cp.execFileSync('git', ['init', '-q', '--bare', remote]);
	await r.addRemote('origin', remote);
	await r.runOp(['push', '-u', 'origin', 'main']);
	await commitFile('push.txt', 'push me\n', 'to be pushed');
	const lsRemote = (ref: string) => cp.execFileSync('git', ['ls-remote', remote, ref]).toString().split('\t')[0];
	await vscode.commands.executeCommand('changeline.push', r);
	let v = await webview(/^Push Commits/);
	await v.waitFor(`document.querySelectorAll('.commit').length === 1`, 'one commit to push');
	assert.equal(await v.text('.commit .name'), 'to be pushed');
	await v.clickText('.footer .jg-btn.primary', 'Push');
	await waitFor(async () => lsRemote('refs/heads/main') === (await r.revParse('HEAD')), 'main pushed');

	await r.checkout('main', { newBranch: 'push-new' });
	await commitFile('push2.txt', 'new branch\n', 'on a new branch');
	await r.run(['-c', 'user.name=Other Author', '-c', 'user.email=other@example.com', 'commit', '-q', '--allow-empty', '-m', 'by someone else']);
	await r.refresh();
	await vscode.commands.executeCommand('changeline.push', r);
	v = await webview(/^Push Commits/);
	await v.waitFor(`!!document.querySelector('.new-badge') && document.querySelectorAll('.commit').length === 2`, 'new branch marker');
	assert.deepEqual(await v.eval(`[...document.querySelectorAll('.commit .other-author')].map((e) => e.textContent.trim())`), ['Other Author *'], 'commits by other authors are marked');
	const branchLine = `document.querySelector('.range-head')?.textContent.trim() === 'All changes of 2 commits' && document.querySelector('.right').textContent.includes('push2.txt')`;
	await waitFor(async () => {
		await v.click('.target-head .branch');
		await new Promise((r) => setTimeout(r, 1500));
		return v.eval<boolean>(branchLine);
	}, 'the branch line shows the files of all commits', 20000).catch(async (e: Error) => {
		throw new Error(`${e.message}: ${await v.eval(`JSON.stringify({ head: document.querySelector('.range-head')?.textContent, selected: !!document.querySelector('.target-head.selected'), right: document.querySelector('.right')?.textContent.slice(0, 200), error: document.querySelector('.jg-error, .banner')?.textContent })`).catch((x: Error) => x.message)}`);
	});
	await v.click('.commit');
	await v.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, bubbles: true }))`);
	await v.waitFor(`document.querySelector('.details-popup')?.textContent.includes('other@example.com')`, 'Ctrl+Q shows the details of the commit');
	await v.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
	await v.waitFor(`!document.querySelector('.details-popup') && !!document.querySelector('.target-head')`, 'Escape closes the details, not the dialog');
	await v.click('.target-link');
	await v.waitFor(`[...document.querySelectorAll('.target-editor datalist option')].some((o) => o.value === 'main')`, 'existing remote branches offered for the target');
	await v.eval(`document.querySelector('.target-editor input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
	await v.waitFor(`!document.querySelector('.target-editor')`, 'target editor closed');
	await v.clickText('.footer .jg-btn.primary', 'Push');
	await waitFor(async () => lsRemote('refs/heads/push-new') === (await r.revParse('HEAD')), 'new branch pushed');
	await r.checkout('main');
	await closeAll();

	const second = fs.mkdtempSync(path.join(os.tmpdir(), 'jg-remote2-'));
	cp.execFileSync('git', ['init', '-q', '--bare', second]);
	await r.addRemote('mirror', `https://github.com/acme/mirror.git`);
	await r.run(['remote', 'set-url', 'origin', 'https://gitlab.com/acme/site.git']);
	const w = vscode.window as any;
	const pick = w.showQuickPick;
	const env = vscode.env as any;
	const open = env.openExternal;
	let offered: string[] = [];
	let opened = '';
	w.showQuickPick = async (items: any) => {
		const list = await items;
		offered = list.map((i: any) => i.label);
		return list.find((i: any) => i.label === 'mirror');
	};
	env.openExternal = async (uri: vscode.Uri) => ((opened = uri.toString()), true);
	try {
		const { openInBrowser } = await import('../../commands/history');
		await openInBrowser(r, 'commit', (await r.revParse('HEAD'))!);
	} finally {
		w.showQuickPick = pick;
		env.openExternal = open;
		await r.run(['remote', 'set-url', 'origin', remote]);
		await r.removeRemote('mirror');
	}
	assert.deepEqual(offered.sort(), ['mirror', 'origin'], 'Open in Browser asks which remote');
	assert.match(opened, /^https:\/\/github\.com\/acme\/mirror\/commit\//);

	await r.removeRemote('origin');
	api._test.setDialogResponder((spec) => (spec.title === 'Define Remote' ? { button: 'ok', values: { name: 'defined', url: second } } : undefined));
	try {
		await vscode.commands.executeCommand('changeline.push', r);
		v = await webview(/^Push Commits/);
		await v.waitFor(`[...document.querySelectorAll('.target-head a.jg-link')].some((a) => a.textContent.includes('Define remote'))`, 'Define remote offered for the branch without a remote');
		await v.clickText('.target-head a.jg-link', 'Define remote');
		await v.waitFor(`document.querySelector('.target-link')?.textContent.trim().startsWith('defined :')`, 'remote defined from the push dialog');
		assert.ok((await r.getRemotes()).some((x) => x.name === 'defined'));
	} finally {
		api._test.setDialogResponder(undefined);
		await closeAll();
		await r.removeRemote('defined').catch(() => undefined);
		await r.addRemote('origin', remote).catch(() => undefined);
		await r.run(['fetch', '-q', 'origin']);
		await r.run(['branch', '--set-upstream-to', 'origin/main', 'main']).catch(() => undefined);
		await r.run(['branch', '--set-upstream-to', 'origin/push-new', 'push-new']).catch(() => undefined);
		await r.refresh();
		await r.getRefs();
		await removeTree(second);
	}
});

test('push dialog: file toolbar, Show Diff with Ctrl+D and the context menu, Edit Source, Edit and Define Remote', async () => {
	const r = repo();
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'jg-pf-'));
	const bare2 = fs.mkdtempSync(path.join(os.tmpdir(), 'jg-pf2-'));
	cp.execFileSync('git', ['init', '-q', '--bare', bare]);
	cp.execFileSync('git', ['init', '-q', '--bare', bare2]);
	const original = r.state.branch!;
	await r.addRemote('pfremote', bare);
	await r.checkout(original, { newBranch: 'push-files' });
	fs.mkdirSync(path.join(ws, 'pf', 'sub'), { recursive: true });
	fs.writeFileSync(path.join(ws, 'pf', 'a.txt'), 'a\n');
	fs.writeFileSync(path.join(ws, 'pf', 'sub', 'b.txt'), 'b\n');
	await r.stage(['pf/a.txt', 'pf/sub/b.txt']);
	await r.commit({ message: 'push files commit' });
	await r.refresh();
	const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((tab) => tab.label));
	api._test.setDialogResponder((spec) =>
		spec.title === 'Edit Remote' ? { button: 'ok', values: { name: 'pfrenamed', url: bare } } : spec.title === 'Define Remote' ? { button: 'ok', values: { name: 'pfdefined', url: bare2 } } : undefined,
	);
	try {
		await vscode.commands.executeCommand('changeline.push', r);
		const v = await webview(/^Push Commits/);
		await v.waitFor(`[...document.querySelectorAll('.commit .name')].some((e) => e.textContent === 'push files commit')`, 'the commit to push');
		await v.clickText('.commit', 'push files commit');
		await v.waitFor(`[...document.querySelectorAll('.files .jg-row')].some((e) => e.textContent.includes('b.txt'))`, 'changed files of the commit');
		await v.click('.files-toolbar button[title="Collapse All"]');
		await v.waitFor(`![...document.querySelectorAll('.files .jg-row')].some((e) => e.textContent.includes('a.txt'))`, 'Collapse All hides the files');
		await v.click('.files-toolbar button[title="Expand All"]');
		await v.waitFor(`[...document.querySelectorAll('.files .jg-row')].some((e) => e.textContent.includes('a.txt'))`, 'Expand All shows them again');
		await v.click('.files-toolbar button[title="Group by Directory"]');
		await v.waitFor(`!document.querySelector('.files .jg-row .codicon-folder') && document.querySelectorAll('.files .jg-row').length === 2`, 'a flat list without directories');
		await v.click('.files-toolbar button[title="Group by Directory"]');
		await v.waitFor(`!!document.querySelector('.files .jg-row .codicon-folder')`, 'grouped by directory again');

		await v.clickText('.files .jg-row', 'a.txt');
		await v.key('d', { ctrl: true }, '.files .jg-file-tree');
		await waitFor(() => tabs().includes('Diff: a.txt'), 'Ctrl+D shows the diff of the selected file');
		await v.key('F4', {}, '.files .jg-file-tree');
		await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === vscode.Uri.file(path.join(ws, 'pf', 'a.txt')).fsPath, 'F4 opens the file of the working tree');
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		await v.clickText('.files .jg-row', 'b.txt');
		await v.key('Enter', {}, '.files .jg-file-tree');
		await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === vscode.Uri.file(path.join(ws, 'pf', 'sub', 'b.txt')).fsPath, 'Enter opens the file for editing');
		assert.ok(!tabs().includes('Diff: b.txt'), 'Enter does not show the diff');
		await v.eval(`(() => { const row = [...document.querySelectorAll('.files .jg-row')].find((e) => e.textContent.includes('b.txt')); const b = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 10, clientY: b.top + 5 })); })()`);
		await v.waitFor(`[...document.querySelectorAll('.jg-menu *')].some((e) => e.textContent === 'Show Diff (Ctrl+D)')`, 'context menu of the file');
		await v.eval(`[...document.querySelectorAll('.jg-menu *')].filter((e) => e.textContent.trim() === 'Show Diff (Ctrl+D)').pop().click()`);
		await waitFor(() => tabs().includes('Diff: b.txt'), 'Show Diff from the context menu');

		await v.click('.target-link');
		await v.waitFor(`!!document.querySelector('.target-editor select')`, 'target editor');
		await v.select('.target-editor select', 'pfremote');
		await v.waitFor(`[...document.querySelectorAll('.target-editor select option')].some((o) => o.textContent === "Edit Remote 'pfremote'...")`, 'Edit Remote for the chosen remote');
		await v.select('.target-editor select', ':edit');
		await v.waitFor(`document.querySelector('.target-link')?.textContent.trim().startsWith('pfrenamed :')`, 'the remote was renamed from the push dialog');
		assert.ok((await r.getRemotes()).some((x) => x.name === 'pfrenamed'));
		await v.click('.target-link');
		await v.waitFor(`!!document.querySelector('.target-editor select')`, 'target editor again');
		await v.select('.target-editor select', ':define');
		await v.waitFor(`document.querySelector('.target-link')?.textContent.trim().startsWith('pfdefined :')`, 'Define Remote also when remotes exist');
		assert.ok((await r.getRemotes()).some((x) => x.name === 'pfdefined'));
	} finally {
		api._test.setDialogResponder(undefined);
		await closeAll();
		for (const name of ['pfremote', 'pfrenamed', 'pfdefined']) {
			await r.removeRemote(name).catch(() => undefined);
		}
		await r.checkout(original);
		await r.run(['branch', '-D', 'push-files']).catch(() => undefined);
		await r.refresh();
		await removeTree(bare);
		await removeTree(bare2);
	}
});

/** The rows of the open quick pick as the workbench renders them. */
async function quickPickRows(): Promise<string[]> {
	const wb = await workbench();
	return wb.eval<string[]>(`[...document.querySelectorAll('.quick-input-widget .quick-input-list .monaco-list-row')].filter((r) => r.offsetParent).map((r) => r.textContent.trim())`);
}

test('branches popup: sections, favorites star, branch actions, compare with branch', async () => {
	const r = repo();
	await r.createTag('v-ui', 'HEAD');
	const picks: vscode.QuickPick<any>[] = [];
	const w = vscode.window as any;
	const create = w.createQuickPick;
	w.createQuickPick = () => {
		const qp = create();
		picks.push(qp);
		return qp;
	};
	try {
		void vscode.commands.executeCommand('changeline.branches');
		const qp = await waitFor(() => picks.find((p) => p.items.length > 5), 'branches quick pick');
		const rows = await waitFor(async () => {
			const x = await quickPickRows();
			return x.some((t) => t.includes('feature')) && x;
		}, 'branches shown in the workbench');
		assert.ok(rows.some((t) => t.includes('Update Project')), rows.join('\n'));
		const all = qp.items.map((i: vscode.QuickPickItem) => `${i.label} ${i.description ?? ''}`).join('\n');
		for (const t of ['Update Project', 'Commit...', 'Push...', 'New Branch...', 'Checkout Tag or Revision', 'Local', 'main', 'feature', 'ui-branch', 'Remote', '$(folder) origin', 'Tags', 'v-ui']) {
			assert.ok(all.includes(t), `"${t}" in the popup:\n${all}`);
		}
		assert.ok(qp.items.some((i: any) => i.ref?.shortName === 'origin/main' && /\$\(cloud\) main$/.test(i.label)), 'remote branches grouped under their remote');
		const featureItem = () => qp.items.find((i: any) => i.ref?.shortName === 'feature');
		const wb = await workbench();
		const clicked = await wb.eval<boolean>(`(() => { const row = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find((r) => r.textContent.includes('feature') && !r.textContent.includes('/')); const a = row?.querySelector('.action-label'); if (!a) return false; a.click(); return true; })()`);
		assert.ok(clicked, 'star button found');
		await waitFor(() => featureItem()?.buttons?.[0]?.tooltip === 'Remove from Favorites', 'feature is a favorite');
		const local = qp.items.slice(qp.items.findIndex((i: any) => i.label === 'Local') + 1, qp.items.findIndex((i: any) => i.label === 'Remote')).map((i: any) => i.ref?.shortName);
		assert.deepEqual(local, ['main', 'feature', 'push-new', 'theirs-br', 'ui-branch'], qp.items.map((i: any) => i.label).join(' | '));
		assert.equal(qp.items.find((i: any) => i.ref?.shortName === 'main').buttons[0].tooltip, 'Remove from Favorites');

		qp.activeItems = [featureItem()];
		await wb.waitFor(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row.focused')].some((r) => /feature/.test(r.textContent))`, 'feature row focused', 10000, `[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].map((r) => r.className + ':' + r.textContent.trim()).join(' | ')`);
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		await waitFor(async () => (await quickPickRows()).some((t) => t.includes("Compare with 'main'")), 'branch actions');
		const actions = (await quickPickRows()).join('\n');
		for (const t of ['Checkout', "New Branch from 'feature'", "Checkout and Rebase onto 'main'", "Compare with 'main'", 'Show Diff with Working Tree', "Rebase 'main' onto 'feature'", "Merge 'feature' into 'main'", 'Push...', 'Rename...', 'Show in Log', 'Delete']) {
			assert.ok(actions.includes(t), `"${t}" in the branch actions:\n${actions}`);
		}
		await wb.eval(`(() => { const i = document.querySelector('.quick-input-widget .quick-input-box input'); i.value = 'Compare with'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await waitFor(async () => (await quickPickRows())[0]?.includes("Compare with 'main'"), 'filtered to compare');
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		const c = await webview('Compare main with feature');
		await c.waitFor(`[...document.querySelectorAll('.section .name')].some((e) => e.textContent === 'feature change')`, 'commit only in feature');
		await c.clickText('.tabs .tab', 'Files');
		await c.waitFor(`document.querySelector('.files-only')?.textContent.includes('b.txt')`, 'changed file listed');
		await closeAll();
	} finally {
		w.createQuickPick = create;
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
	}
});

test('branches popup: Group by Prefix folders collapse and searching lists full names', async () => {
	const r = repo();
	await r.run(['branch', 'group/one']);
	await r.run(['branch', 'group/two']);
	await r.refresh();
	const picks: vscode.QuickPick<any>[] = [];
	const w = vscode.window as any;
	const create = w.createQuickPick;
	w.createQuickPick = () => {
		const qp = create();
		picks.push(qp);
		return qp;
	};
	try {
		void vscode.commands.executeCommand('changeline.branches');
		const qp = await waitFor(() => picks.find((p) => p.items.some((i: any) => i.folder)), 'branches quick pick with folders');
		const folder = qp.items.find((i: any) => i.folder === 'local:group');
		assert.ok(folder, qp.items.map((i: any) => i.label).join(' | '));
		assert.ok(qp.items.some((i: any) => i.ref?.shortName === 'group/one' && /\$\(git-branch\) one$/.test(i.label)));
		qp.activeItems = [folder];
		await new Promise((res) => setTimeout(res, 200));
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		await waitFor(() => !qp.items.some((i: any) => i.ref?.shortName === 'group/one'), 'folder collapsed');
		qp.value = 'group/t';
		await waitFor(() => qp.items.some((i: any) => i.ref?.shortName === 'group/two' && i.label.endsWith('group/two')), 'searching lists full branch names');
	} finally {
		w.createQuickPick = create;
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
		await r.run(['branch', '-D', 'group/one', 'group/two']);
		await r.refresh();
	}
});

test('VCS operations popup lists the Git actions', async () => {
	const w = vscode.window as any;
	const show = w.showQuickPick;
	let items: vscode.QuickPickItem[] = [];
	w.showQuickPick = (picks: vscode.QuickPickItem[], ...rest: unknown[]) => {
		items = picks;
		return show(picks, ...rest);
	};
	try {
		void vscode.commands.executeCommand('changeline.vcsOperations');
		await waitFor(async () => (await quickPickRows()).some((t) => t.includes('Commit...')), 'VCS operations popup');
		const all = items.map((i) => i.label).join('\n');
		for (const t of ['Commit...', 'Push...', 'Update Project...', 'Pull...', 'Fetch', 'Branches...', 'New Branch...', 'New Tag...', 'Merge...', 'Rebase...', 'Reset HEAD...', 'Stash Changes...', 'Unstash Changes...', 'Shelve Changes...', 'Rollback...', 'Show Git Log', 'Create Pull Request...']) {
			assert.ok(all.includes(t), `"${t}" in the popup:\n${all}`);
		}
	} finally {
		w.showQuickPick = show;
		await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
	}
});

test('Local Changes tree: group by directory', async () => {
	fs.writeFileSync(path.join(ws, 'src/code.ts'), read('src/code.ts') + '// grouped\n');
	fs.writeFileSync(path.join(ws, 'a.txt'), read('a.txt') + 'grouped\n');
	await changed('src/code.ts');
	await changed('a.txt');
	await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
	await vscode.commands.executeCommand('changeline.changes.focus');
	const wb = await workbench();
	const tree = () =>
		wb.eval<[number, string][]>(`(() => { const pane = [...document.querySelectorAll('.pane')].find((p) => p.querySelector('.pane-header')?.textContent.includes('Local Changes')); return pane ? [...pane.querySelectorAll('.monaco-list-row')].map((r) => [Number(r.getAttribute('aria-level')), r.querySelector('.label-name')?.textContent ?? '']) : []; })()`);
	await vscode.commands.executeCommand('changeline.changes.groupByDirectory');
	await api._test.changesView.expandAll();
	await waitFor(async () => {
		const rows = await tree();
		const dir = rows.find(([, n]) => n === 'src');
		const file = rows.find(([, n]) => n === 'code.ts');
		return dir && file && file[0] === dir[0] + 1;
	}, 'code.ts below a src node');
	await vscode.commands.executeCommand('changeline.changes.groupByNone');
	await waitFor(async () => {
		const rows = await tree();
		const file = rows.find(([, n]) => n === 'code.ts');
		const a = rows.find(([, n]) => n === 'a.txt');
		return !rows.some(([, n]) => n === 'src') && file && a && file[0] === a[0];
	}, 'flat list');
	await repo().restore(['src/code.ts', 'a.txt']);
});

test('pull requests panel (GitLab API mock): list, state and text filters, details, comment, approve', async () => {
	const mr = (iid: number, title: string, state: string, author: string) => ({
		iid, title, state, author: { username: author }, created_at: '2026-10-19T09:00:00Z', updated_at: '2026-10-21T09:00:00Z', web_url: `http://x/${iid}`,
		source_branch: `feature/${iid}`, target_branch: 'main', sha: 'abc', labels: ['backend'], description: 'Refuses logins after **five failures**.',
		diff_refs: { base_sha: 'b', start_sha: 'b', head_sha: 'abc' }, reviewers: [{ username: 'anna' }], merge_status: 'can_be_merged', head_pipeline: { status: 'success' },
	});
	const all = [mr(12, 'Add rate limiting', 'opened', 'marlon'), { ...mr(11, 'Translate templates', 'opened', 'lea'), updated_at: '2026-10-20T09:00:00Z' }, mr(9, 'Fix rounding', 'merged', 'jonas')];
	const posted: { path: string; body: any; method?: string }[] = [];
	const server = http.createServer((req, res) => {
		let raw = '';
		req.on('data', (d) => (raw += d));
		req.on('end', () => {
			const url = new URL(req.url!, 'http://x');
			const p = url.pathname.replace(/^\/api\/v4(\/projects\/[^/]+)?/, '');
			const json = (o: unknown) => {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(o));
			};
			if (req.method !== 'GET') {
				posted.push({ path: p, body: raw ? JSON.parse(raw) : undefined, method: req.method });
				return json({});
			}
			const state = url.searchParams.get('state');
			const routes: Record<string, unknown> = {
				'/merge_requests': all.filter((m) => !state || state === 'all' || m.state === state),
				'/merge_requests/12': all[0],
				'/merge_requests/12/commits': [{ id: 'abc1234', message: 'Add RateLimiter service', author_name: 'Marlon', created_at: '2026-10-19T09:00:00Z' }],
				'/merge_requests/12/changes': { changes: [{ new_path: 'Classes/RateLimiter.php', old_path: 'Classes/RateLimiter.php', new_file: true, diff: '+<?php\n' }] },
				'/merge_requests/12/notes': [
					{ id: 1, author: { username: 'anna' }, created_at: '2026-10-20T10:00:00Z', body: 'Could the limit be configurable?' },
					{ id: 2, author: { username: 'marlon' }, created_at: '2026-10-20T11:00:00Z', body: 'My own note' },
				],
				'/merge_requests/12/approvals': { approved_by: [{ user: { username: 'anna' } }] },
				'/merge_requests/12/discussions': [],
				'/user': { username: 'marlon' },
				'/pipelines': [{ status: 'success', web_url: 'http://x/pipelines/1' }],
				'/repository/compare': { diffs: [{ old_path: 'Classes/RateLimiter.php', new_path: 'Classes/RateLimiter.php' }] },
			};
			if (p in routes) {
				return json(routes[p]);
			}
			res.writeHead(404);
			res.end('{}');
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	const port = (server.address() as { port: number }).port;
	const s = api._test.services();
	await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', ['127.0.0.1'], vscode.ConfigurationTarget.Global);
	await s.context.secrets.store('changeline.token.gitlab.127.0.0.1', 'ui-test');
	await repo().addRemote('upstream', `http://127.0.0.1:${port}/acme/site.git`);
	try {
		api._test.hosting.forgetHosting();
		await vscode.commands.executeCommand('changeline.pullRequests.focus');
		api._test.pullRequests.refresh();
		const v = await webview('Pull Requests');
		await v.waitFor(`document.querySelectorAll('.pr-item').length === 2`, 'open merge requests', 15000);
		assert.deepEqual(await v.eval(`[...document.querySelectorAll('.pr-item .pr-title')].map((e) => e.textContent.trim())`), ['!12 Add rate limiting', '!11 Translate templates']);
		await v.select('.jg-toolbar select', 'merged');
		await v.waitFor(`document.querySelectorAll('.pr-item').length === 1 && document.querySelector('.pr-item .pr-title').textContent.includes('Fix rounding')`, 'merged filter');
		await v.select('.jg-toolbar select', 'open');
		await v.waitFor(`document.querySelectorAll('.pr-item').length === 2`, 'open again');
		await v.type('.jg-toolbar .search input', 'templates');
		await v.waitFor(`document.querySelectorAll('.pr-item').length === 1`, 'text filter');
		await v.type('.jg-toolbar .search input', '');
		await v.click('button[title="Only my pull requests"]');
		await v.waitFor(`document.querySelectorAll('.pr-item').length === 1 && document.querySelector('.pr-item').textContent.includes('marlon')`, 'only mine');
		await v.click('button[title="Only my pull requests"]');
		await v.click('button[title="Sort"]');
		await v.clickText('.jg-menu .item', 'Least recently updated');
		await v.waitFor(`[...document.querySelectorAll('.pr-item .pr-title')].map((e) => e.textContent.trim()).join('|') === '!11 Translate templates|!12 Add rate limiting'`, 'least recently updated first');
		await v.click('button[title="Sort"]');
		await v.clickText('.jg-menu .item', 'Recently updated');

		await v.clickText('.pr-item', 'Add rate limiting');
		await v.waitFor(`!!document.querySelector('.pr-details .overview strong')`, 'markdown description');
		await v.waitFor(`document.querySelector('a.pr-number')?.textContent.trim() === '!12'`, 'the number links to the request in the browser');
		assert.equal(await v.text('.pr-details .overview strong'), 'five failures');
		await v.waitFor(`document.querySelector('.reviewers')?.textContent.includes('anna') && document.querySelector('.reviewers').textContent.includes('approved')`, 'reviewer approved');
		await v.waitFor(`document.querySelector('.timeline')?.textContent.includes('Could the limit be configurable?')`, 'comment in the timeline');
		await v.clickText('.tabs .tab', 'Commits');
		await v.waitFor(`document.querySelector('.pr-details')?.textContent.includes('Add RateLimiter service')`, 'commits tab');
		await v.clickText('.tabs .tab', 'Files');
		await v.waitFor(`document.querySelector('.pr-details')?.textContent.includes('RateLimiter.php')`, 'files tab');
		await v.waitFor(`document.querySelectorAll('.jg-file-tree .unseen-dot').length === 1`, 'the file is marked as not viewed');
		await v.click('.jg-file-tree .file-check');
		await v.waitFor(`document.querySelector('.jg-file-tree .file-check')?.checked && document.querySelector('.viewed-count')?.textContent.startsWith('1 of 1') && !document.querySelector('.jg-file-tree .unseen-dot')`, 'file marked as viewed');
		all[0].sha = 'def';
		all[0].diff_refs.head_sha = 'def';
		await v.key('F5', { ctrl: true });
		await v.waitFor(`!document.querySelector('.jg-file-tree .file-check')?.checked && !!document.querySelector('.jg-file-tree .unseen-dot')`, 'viewed state reset after a later commit changed the file (Ctrl+F5 refreshed)');
		await v.click('.jg-file-tree .file-check');
		await v.waitFor(`document.querySelector('.jg-file-tree .file-check')?.checked`, 'viewed again');
		await v.eval(`[...document.querySelectorAll('.jg-file-tree .jg-row')].find((r) => r.textContent.includes('RateLimiter.php')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))`);
		await v.clickText('.jg-menu .item', 'Mark as Not Viewed');
		await v.waitFor(`!document.querySelector('.jg-file-tree .file-check')?.checked && !!document.querySelector('.jg-file-tree .unseen-dot')`, 'marked as not viewed from the context menu');
		assert.equal(await v.count('.jg-file-tree .hover-actions button[title="Edit Source (F4)"]'), 1, 'Edit Source on hover');
		await v.clickText('.tabs .tab', 'Overview');
		assert.ok((await v.count('button[title="Edit Labels"]')) === 1 && (await v.count('button[title="Edit Reviewers"]')) === 1 && (await v.count('button[title="Edit Assignees"]')) === 1, 'metadata can be edited');
		assert.equal(await v.count('button[title="Edit Title"]'), 1);

		await v.type('.composer textarea', 'Looks good to me');
		await v.clickText('.composer-buttons .jg-btn', 'Comment');
		await waitFor(() => posted.find((x) => x.path === '/merge_requests/12/notes'), 'comment posted');
		assert.equal(posted.find((x) => x.path === '/merge_requests/12/notes')!.body.body, 'Looks good to me');
		await v.waitFor(`[...document.querySelectorAll('.composer-buttons .jg-btn')].some((b) => b.textContent.includes('Approve') && !b.disabled)`, 'approve enabled after the comment');
		await v.clickText('.composer-buttons .jg-btn', 'Approve');
		await waitFor(() => posted.some((x) => x.path === '/merge_requests/12/approve'), 'approved');

		await v.waitFor(`document.querySelectorAll('.own-actions button[title="Edit Comment"]').length === 1`, 'only the own comment can be edited');
		await v.click('.own-actions button[title="Edit Comment"]');
		await v.waitFor(`document.querySelector('.comment-editor textarea')?.value === 'My own note'`, 'comment in the editor');
		await v.type('.comment-editor textarea', 'My own note, edited');
		await v.waitFor(`document.querySelector('.comment-editor .jg-btn.primary')?.disabled === false`, 'Save enabled');
		await v.clickText('.comment-editor .jg-btn.primary', 'Save');
		try {
			await waitFor(() => posted.some((x) => x.method === 'PUT' && x.path === '/merge_requests/12/notes/2' && x.body?.body === 'My own note, edited'), 'comment edited on the server');
		} catch (e) {
			const state = await v.eval(`JSON.stringify({ err: document.querySelector('.jg-error, .error')?.textContent, editor: !!document.querySelector('.comment-editor'), val: document.querySelector('.comment-editor textarea')?.value, btn: document.querySelector('.comment-editor .jg-btn.primary')?.disabled })`);
			throw new Error(`${(e as Error).message} ${state} ${JSON.stringify(posted.slice(-3))}`);
		}
		const stub = vscode.window as any;
		const warn = stub.showWarningMessage;
		stub.showWarningMessage = async (_m: string, _o: unknown, ...items: string[]) => items.find((i) => i === 'Delete');
		try {
			await v.waitFor(`!!document.querySelector('.own-actions button[title="Delete Comment"]') && !document.querySelector('.comment-editor')`, 'delete button back');
			await v.click('.own-actions button[title="Delete Comment"]');
			await waitFor(() => posted.some((x) => x.method === 'DELETE' && x.path === '/merge_requests/12/notes/2'), 'comment deleted on the server');
		} finally {
			stub.showWarningMessage = warn;
		}

		await vscode.commands.executeCommand('changeline.showLogInNewTab', { repo: repo().root, branches: ['main'] });
		const log = await webview('Log: main');
		await log.waitFor(`!!document.querySelector('.th[title="CI status"]') && !!document.querySelector('.commit-row .td.ci.ci-success')`, 'CI column with the pipeline status', 15000);
		await closeAll();
	} finally {
		server.close();
		await repo().removeRemote('upstream');
		await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', undefined, vscode.ConfigurationTarget.Global);
	}
});

test('request details (GitLab API mock): Merge and Close need the rights, Restore Branch, branch popup, mentions by full name, Delete the worktree', async () => {
	const mr = (iid: number, state: string, branch: string, extra: object = {}) => ({
		iid, title: `Request ${iid}`, state, author: { username: 'lea' }, created_at: '2026-11-19T09:00:00Z', updated_at: '2026-11-21T09:00:00Z', web_url: `http://x/${iid}`,
		source_branch: branch, target_branch: 'main', sha: 'abc', labels: [], description: 'Details', diff_refs: { base_sha: 'b', start_sha: 'b', head_sha: 'abc' }, reviewers: [], merge_status: 'can_be_merged', ...extra,
	});
	const all = [mr(21, 'opened', 'feature/21', { user: { can_merge: false } }), mr(22, 'merged', 'old-branch', { user: { can_merge: true } }), mr(23, 'opened', 'feature/23', { user: { can_merge: true }, reviewers: [{ username: 'marlon' }] })];
	const posted: { path: string; body: any }[] = [];
	const server = http.createServer((req, res) => {
		let raw = '';
		req.on('data', (d) => (raw += d));
		req.on('end', () => {
			const url = new URL(req.url!, 'http://x');
			const p = url.pathname.replace(/^\/api\/v4(\/projects\/[^/]+)?/, '');
			const json = (o: unknown, status = 200) => {
				res.writeHead(status, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(o));
			};
			if (req.method !== 'GET') {
				posted.push({ path: p, body: raw ? JSON.parse(raw) : undefined });
				return json({});
			}
			const state = url.searchParams.get('state');
			const n = /^\/merge_requests\/(\d+)(\/.*)?$/.exec(p);
			const routes: Record<string, unknown> = {
				'/merge_requests': all.filter((m) => !state || state === 'all' || m.state === state),
				'/user': { username: 'marlon' },
				'/members/all': [{ username: 'anna', name: 'Anna Berg' }],
				'/labels': [],
				'/repository/branches/feature%2F21': { name: 'feature/21' },
			};
			if (n) {
				const m = all.find((x) => x.iid === Number(n[1]));
				const sub: Record<string, unknown> = { '': m, '/commits': [], '/changes': { changes: [] }, '/notes': [], '/approvals': { approved_by: [] }, '/discussions': [], '/reviewers': [], '/participants': [{ username: 'lea', name: 'Lea Mayer' }] };
				return (n[2] ?? '') in sub ? json(sub[n[2] ?? '']) : json({ message: '404 Not Found' }, 404);
			}
			return p in routes ? json(routes[p]) : json({ message: '404 Not Found' }, 404);
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	const port = (server.address() as { port: number }).port;
	const s = api._test.services();
	const view = api._test.pullRequests as any;
	const original = view.repoRoot;
	const cmds = vscode.commands as any;
	const exec = cmds.executeCommand;
	const intercepted: { id: string; args: unknown[] }[] = [];
	const wtDir = path.join(fs.realpathSync.native(os.tmpdir()), `changeline-ui-review-${Date.now()}`);
	await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', ['127.0.0.1'], vscode.ConfigurationTarget.Global);
	await s.context.secrets.store('changeline.token.gitlab.127.0.0.1', 'ui-test');
	await repo().addRemote('upstream', `http://127.0.0.1:${port}/acme/site.git`);
	cmds.executeCommand = async (id: string, ...args: unknown[]) => (id === 'changeline.showLog' || id === 'workbench.action.closeWindow' ? void intercepted.push({ id, args }) : exec.call(cmds, id, ...args));
	try {
		api._test.hosting.forgetHosting();
		view.repoRoot = repo().root;
		await vscode.commands.executeCommand('changeline.pullRequests.focus');
		api._test.pullRequests.refresh();
		const v = await webview('Pull Requests');
		await v.waitFor(`[...document.querySelectorAll('.pr-item')].some((e) => e.textContent.includes('Request 21'))`, 'open requests', 15000);
		await v.clickText('.pr-item', 'Request 21');
		await v.waitFor(`document.querySelector('.pr-header .title')?.textContent === 'Request 21' && !!document.querySelector('.pr-header .actions')`, 'details of !21');
		await v.waitFor(`[...document.querySelectorAll('.pr-header .actions .jg-btn')].some((b) => b.textContent.includes('Checkout'))`, 'actions');
		assert.equal(await v.count('.pr-header .jg-split-btn'), 0, 'no Merge without can_merge');
		assert.ok(!(await v.eval(`[...document.querySelectorAll('.pr-header .actions .jg-btn')].some((b) => b.textContent.trim() === 'Close')`)), 'no Close for a request of someone else without the rights');

		await v.click('.pr-header .head-ref');
		await v.waitFor(`[...document.querySelectorAll('.jg-menu .item')].map((e) => e.textContent.trim()).join('|') === "Checkout 'feature/21'|Show 'feature/21' in Git Log|Open in Worktree"`, 'the branch popup of the request');
		await v.clickText('.jg-menu .item', 'in Git Log');
		await waitFor(() => intercepted.find((c) => c.id === 'changeline.showLog'), 'Show in Git Log');
		assert.deepEqual((intercepted.find((c) => c.id === 'changeline.showLog')!.args[0] as { branches: string[] }).branches, ['upstream/feature/21']);

		await v.type('.composer textarea', 'Ping @mayer');
		await v.waitFor(`[...document.querySelectorAll('.composer .mentions .jg-row')].map((e) => e.textContent.trim()).join(',') === 'leaLea Mayer'`, 'a participant found by the full name');
		await v.type('.composer textarea', 'Ping @Berg');
		await v.waitFor(`[...document.querySelectorAll('.composer .mentions .jg-row')].map((e) => e.textContent.trim()).join(',') === 'annaAnna Berg'`, 'a member found by the full name');
		await v.eval(`document.querySelector('.composer .mentions .jg-row').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
		await v.waitFor(`document.querySelector('.composer textarea')?.value === 'Ping @anna '`, 'the login inserted');
		await v.type('.composer textarea', '');

		await v.clickText('.pr-item', 'Request 23');
		await v.waitFor(`document.querySelector('.pr-header .title')?.textContent === 'Request 23' && !!document.querySelector('.pr-header .review-approve') && !!document.querySelector('.pr-header .review-request-changes')`, 'a requested reviewer gets the review actions first');
		assert.equal(await v.count('.pr-header .jg-split-btn'), 0, 'merging moves under More while reviewing');
		await v.click('.pr-header .review-more');
		await v.waitFor(`[...document.querySelectorAll('.jg-menu .heading, .jg-menu .item')].map((e) => e.textContent.trim()).join('|').startsWith('Merge Review|Create a Merge Commit|Squash and Merge')`, 'More › Merge Review with the merge methods', 10000, `[...document.querySelectorAll('.jg-menu *')].map((e) => e.className + ':' + e.textContent.trim()).join('|')`);
		await v.key('Escape');
		await v.click('.pr-header .review-approve');
		await waitFor(() => posted.find((x) => x.path === '/merge_requests/23/approve'), 'Approve from the review actions');

		await v.select('.jg-toolbar select', 'merged');
		await v.waitFor(`[...document.querySelectorAll('.pr-item')].some((e) => e.textContent.includes('Request 22'))`, 'merged requests');
		await v.clickText('.pr-item', 'Request 22');
		await v.waitFor(`document.querySelector('.pr-header .title')?.textContent === 'Request 22' && !!document.querySelector('.pr-header .restore-branch')`, 'Restore Branch for a merged request whose branch is gone');
		assert.ok(!(await v.eval(`[...document.querySelectorAll('.pr-header .actions .jg-btn')].some((b) => b.textContent.includes('Delete Branch'))`)), 'no Delete Branch for a deleted branch');
		await v.select('.jg-toolbar select', 'open');

		await repo().addWorktree(wtDir, 'HEAD', 'pr/21-feature/21');
		const wtRepo = (await s.repos.openRepository(wtDir))!;
		view.repoRoot = wtRepo.root;
		view.details.clear();
		api._test.pullRequests.refresh();
		await v.waitFor(`[...document.querySelectorAll('.pr-item')].some((e) => e.textContent.includes('Request 21'))`, 'requests in the worktree window', 15000);
		await v.clickText('.pr-item', 'Request 21');
		await v.waitFor(`!!document.querySelector('.delete-worktree input')`, 'Delete the worktree checkbox in the review of a request worktree');
		await waitFor(
			async () => {
				if (posted.find((x) => x.path === '/merge_requests/21/notes')) {
					return true;
				}
				if (!(await v.eval<boolean>(`!!document.querySelector('.delete-worktree input')?.checked`))) {
					await v.click('.delete-worktree input');
				}
				await v.type('.composer textarea', 'Reviewed in the worktree');
				await v.waitFor(`[...document.querySelectorAll('.composer-buttons .jg-btn')].some((b) => b.textContent.trim() === 'Comment' && !b.disabled) && document.querySelector('.delete-worktree input').checked`, 'Comment enabled for the typed text, Delete the worktree checked');
				await v.clickText('.composer-buttons .jg-btn', 'Comment');
				await new Promise((r) => setTimeout(r, 2000));
				return !!posted.find((x) => x.path === '/merge_requests/21/notes');
			},
			'comment posted (typed again when a reload of the details cleared the composer)',
			40000,
		);
		await waitFor(() => intercepted.some((c) => c.id === 'workbench.action.closeWindow'), 'the window of the worktree closes');
		assert.ok(!(await repo().listWorktrees()).some((w) => w.branch === 'pr/21-feature/21'), 'the worktree was deleted');
	} finally {
		cmds.executeCommand = exec;
		view.repoRoot = original;
		view.details.clear();
		view.editorComments.hide();
		view.reviewMode.set(undefined);
		server.close();
		await repo().run(['worktree', 'remove', '--force', wtDir]).catch(() => undefined);
		await repo().run(['branch', '-D', 'pr/21-feature/21']).catch(() => undefined);
		await repo().removeRemote('upstream');
		await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', undefined, vscode.ConfigurationTarget.Global);
		await s.context.secrets.delete('changeline.token.gitlab.127.0.0.1');
		api._test.hosting.forgetHosting();
		await s.repos.scan();
		api._test.pullRequests.refresh();
		await closeAll();
	}
});

test('Commit icon badge: each changed file once, shelf and stash not added', async () => {
	const r = repo();
	const s = api._test.services();
	await commitFile('stash-me.txt', 'stash base\n', 'stash base');
	await commitFile('shelve-me.txt', 'shelf base\n', 'shelf base');
	fs.writeFileSync(path.join(ws, 'stash-me.txt'), 'stashed\n');
	await r.refresh();
	await r.stash({ message: 'badge stash', paths: ['stash-me.txt'] });
	fs.writeFileSync(path.join(ws, 'shelve-me.txt'), 'shelved\n');
	await r.refresh();
	await s.shelf.shelve('badge shelf', [{ repo: r, change: r.state.changes.find((c) => c.path === 'shelve-me.txt')! }]);

	const head = (await r.getContent('HEAD', 'a.txt')).toString();
	const lines = head.split('\n');
	lines[0] = 'FIRST';
	lines[lines.length - 2] = 'LAST';
	fs.writeFileSync(path.join(ws, 'a.txt'), lines.join('\n'));
	fs.writeFileSync(path.join(ws, 'b.txt'), read('b.txt') + 'badge\n');
	const a = await changed('a.txt');
	await changed('b.txt');
	const { diffLines, splitLines, chunkKey } = await import('../../shared/diff');
	const ol = splitLines(head);
	const nl = splitLines(read('a.txt'));
	const keys = diffLines(ol, nl).map((c) => chunkKey(c, ol, nl));
	assert.equal(keys.length, 2);
	const second = s.changelists.create('Badge');
	s.changelists.moveChunk(a.abs, keys[1], second.id);
	await waitFor(() => api._test.changesView.groups.filter((g) => g.files.some((f) => f.abs === a.abs)).length === 2, 'a.txt in two changelists');

	await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
	await r.refresh();
	const expected = 2 + r.state.untracked.length;
	const wb = await workbench();
	const badgeOf = `[...document.querySelectorAll('.activitybar .action-item')].find((i) => (i.querySelector('.action-label')?.getAttribute('aria-label') ?? '').startsWith('Commit'))?.querySelector('.badge-content')?.textContent`;
	await wb.waitFor(
		`${badgeOf} === '${expected}'`,
		`badge ${expected} on the Commit icon`,
		10000,
		`[...document.querySelectorAll('.activitybar .action-item')].map((i) => (i.querySelector('.action-label')?.getAttribute('aria-label') ?? '?') + '=' + (i.querySelector('.badge-content')?.textContent ?? ''))`,
	);
	const headers = await wb.eval<string[]>(`[...document.querySelectorAll('.pane-header')].map((h) => h.textContent.trim())`);
	assert.ok(headers.some((h) => /^Shelf.*\d+ changelists?/.test(h)), headers.join(' | '));
	assert.ok(headers.some((h) => /^Stash.*\d+ stash(es)?/.test(h)), headers.join(' | '));

	s.changelists.remove(second.id);
	await r.restore(['a.txt', 'b.txt']);
});

test('layout: no control is clipped, covered, overlapping or too small at 1024×700', async () => {
	const r = repo();
	await closeAll();
	const a = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-a-'));
	const b = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-b-'));
	await commitFile('layout.txt', 'one\ntwo\nthree\n', 'layout base');
	await setWindowSize(1024, 700);
	try {
		await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
		await vscode.commands.executeCommand('changeline.showLog');
		await maximizePanel(false);
		const log = await webview('Log');
		await log.waitFor(`!!document.querySelector('.commit-row')`, 'commits listed');
		for (const title of ['Show Branches', 'Show Details']) {
			await log.eval(`(() => { const b = document.querySelector('button[title="${title}"]'); if (b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
		}
		await log.click('.commit-row');
		await log.waitFor(`!!document.querySelector('.details-files .jg-row') && !!document.querySelector('.branches-pane .jg-row')`, 'branches and the details of the commit');
		await assertLayout(log, 'log in the panel');
		await maximizePanel(true);
		await log.eval(`(() => { const b = document.querySelector('button[title="Show Diff Preview"]'); if (b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
		await log.click('button[title="View Options"]');
		await log.clickText('.jg-menu .item', 'Right');
		await log.waitFor(`!!document.querySelector('.preview-pane')`, 'diff preview shown');
		await assertLayout(log, 'log with the diff preview on the right');
		await log.click('button[title="View Options"]');
		await log.waitFor(`!!document.querySelector('.jg-menu')`, 'View Options menu open');
		await assertLayout(log, 'View Options menu', { scope: '.jg-menu', ignore: ['covered'] });
		await log.key('Escape');
		await log.click('button[title="View Options"]');
		await log.clickText('.jg-menu .item', 'Show Diff Preview');
		await maximizePanel(false);
		await vscode.commands.executeCommand('workbench.action.closePanel');

		const view = await webview('Commit');
		await view.eval(`(() => { const b = document.querySelector('button[title^="Commit Options"]'); if (b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
		await view.waitFor(`!!document.querySelector('.options')`, 'commit options open');
		await assertLayout(view, 'commit message view with the options open');
		await view.click('button[title^="Commit Options"]');

		fs.writeFileSync(path.join(ws, 'layout.txt'), 'one\nTWO\nthree\n');
		const file = await changed('layout.txt');
		await vscode.commands.executeCommand('changeline.changes.open', file);
		const diff = await webview('Diff: layout.txt');
		await diff.waitFor(`document.querySelectorAll('.diff-body .ch').length > 0`, 'diff rendered');
		await assertLayout(diff, 'diff viewer');
		await closeAll();

		fs.writeFileSync(path.join(a, 'changed.txt'), 'one\n');
		fs.writeFileSync(path.join(b, 'changed.txt'), 'two\n');
		fs.writeFileSync(path.join(a, 'only-left.txt'), 'left\n');
		void vscode.commands.executeCommand('changeline.compareDirectories', vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
		const dirs = await webview(/ ↔ /);
		await dirs.waitFor(`document.querySelectorAll('.entry').length === 2`, 'two files differ');
		await dirs.eval(`[...document.querySelectorAll('.entry')].find((e) => e.textContent.includes('changed.txt')).dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
		await dirs.waitFor(`document.querySelectorAll('.preview .diff-view .pane.r [data-chunk]').length > 0`, 'the diff of the file below the table', 15000);
		await assertLayout(dirs, 'compare directories with the diff of a file');
	} finally {
		await closeAll();
		await vscode.commands.executeCommand('workbench.action.closePanel');
		const [width, height] = (process.env['CHANGELINE_E2E_WINDOW'] ?? '1280x800').split('x').map(Number);
		await setWindowSize(width, height);
		await r.restore(['layout.txt']).catch(() => undefined);
		fs.rmSync(a, { recursive: true, force: true });
		fs.rmSync(b, { recursive: true, force: true });
	}
});

export async function run(): Promise<void> {
	try {
		const [width, height] = (process.env['CHANGELINE_E2E_WINDOW'] ?? '1280x800').split('x').map(Number);
		await setWindowSize(width, height);
		await runAll();
	} finally {
		closeCdp();
	}
}
