import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ChangelineApi } from '../../extension';
import { EXTENSION_ID } from './harness';
import { LAYOUT_CHECK } from './layoutCheck';
import { allWebviews, closeCdp, setWindowSize, webview, workbench } from './webview';

const out = process.env['CHANGELINE_SHOTS_DIR']!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SIZES: [number, number][] = [
	[1440, 900],
	[1024, 700],
];

/** Captures the whole window through the Chrome DevTools Protocol. */
async function capture(name: string): Promise<void> {
	await vscode.commands.executeCommand('notifications.clearAll').then(undefined, () => undefined);
	const targets = (await (await fetch('http://127.0.0.1:9333/json/list')).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
	const page = targets.find((t) => t.type === 'page' && /workbench/.test(t.url))!;
	const WS = (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket;
	const ws = new WS(page.webSocketDebuggerUrl);
	const pending = new Map<number, (msg: { result?: any; error?: unknown }) => void>();
	let nextId = 0;
	ws.onmessage = (e: MessageEvent) => {
		const msg = JSON.parse(String(e.data));
		pending.get(msg.id)?.(msg);
		pending.delete(msg.id);
	};
	await new Promise<void>((resolve, reject) => {
		ws.onopen = () => resolve();
		ws.onerror = () => reject(new Error('CDP connection failed'));
	});
	const send = (method: string, params: unknown) =>
		new Promise<any>((resolve, reject) => {
			const id = ++nextId;
			pending.set(id, (msg) => (msg.result ? resolve(msg.result) : reject(new Error(JSON.stringify(msg.error)))));
			ws.send(JSON.stringify({ id, method, params }));
		});
	try {
		const { data } = await send('Page.captureScreenshot', { format: 'png' });
		fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(data, 'base64'));
	} finally {
		ws.close();
	}
}

const report: { scenario: string; size: string; webviews: unknown[] }[] = [];

/** Audits every visible webview at each window size and captures the window with the findings outlined in red. */
async function audit(scenario: string, only: RegExp, prepare?: () => Promise<void>): Promise<void> {
	for (const [w, h] of SIZES) {
		await setWindowSize(w, h);
		await sleep(1500);
		if (prepare) {
			await prepare();
			await sleep(600);
		}
		const found: unknown[] = [];
		for (const v of (await allWebviews()).filter((x) => only.test(x.title))) {
			const r = await v.eval<unknown>(LAYOUT_CHECK(true)).catch((e) => ({ title: v.title, error: String(e) }));
			if (r) {
				found.push(r);
			}
		}
		report.push({ scenario, size: `${w}x${h}`, webviews: found });
		await capture(`${scenario}-${w}x${h}`);
		for (const v of await allWebviews()) {
			await v.eval(LAYOUT_CHECK(false)).catch(() => undefined);
		}
		console.log(`  ▣ ${scenario} ${w}x${h}: ${found.map((f: any) => `${f.title}=${f.hidden ? 'hidden' : (f.issues?.length ?? f.error)}`).join(', ')}`);
	}
	fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
}

async function step(name: string, fn: () => Promise<void>): Promise<void> {
	try {
		await fn();
	} catch (e) {
		console.log(`  ✖ ${name}: ${(e as Error).stack ?? e}`);
	}
}

async function ensurePressed(v: Awaited<ReturnType<typeof webview>>, title: string, on: boolean): Promise<void> {
	await v.eval(`(() => { const b = document.querySelector('button[title="${title}"]'); if (b && (b.getAttribute('aria-pressed') === 'true') !== ${on}) b.click(); })()`);
	await sleep(400);
}

async function maximizePanel(on: boolean): Promise<void> {
	const wb = await workbench();
	const maximized = await wb.eval<boolean>(`document.querySelector('.part.panel').getBoundingClientRect().height > window.innerHeight * 0.6`);
	if (maximized !== on) {
		await vscode.commands.executeCommand('workbench.action.toggleMaximizedPanel');
		await sleep(800);
	}
}

/**
 * Layout audit (`npm run audit:layout`): opens every webview of Changeline at 1440 × 900 and 1024 × 700, checks the
 * controls with `LAYOUT_CHECK` and writes a screenshot per scenario and `report.json` to the output folder.
 */
export async function run(): Promise<void> {
	const api = (await vscode.extensions.getExtension(EXTENSION_ID)!.activate()) as ChangelineApi;
	const s = api._test.services();
	const repo = s.repos.repositories[0];
	const view = api._test.changesView;
	await repo.refresh();
	await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(undefined, () => undefined);
	await vscode.commands.executeCommand('workbench.action.closePanel');

	await step('commit tool window', async () => {
		await vscode.commands.executeCommand('workbench.view.extension.changeline-commit');
		await vscode.commands.executeCommand('changeline.changes.focus');
		await sleep(1500);
		api._test.commit.setMessage('Add rate limiting to the login form\n\nRefuses requests after five failed attempts.');
		await sleep(800);
		await audit('01-commit-tool-window', /^Commit$/);
		const cm = await webview(/./);
		await audit('02-commit-options', /^Commit$/, async () => {
			await cm.eval(`(() => { const b = document.querySelector('button[title^="Commit Options"]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
		});
		await cm.eval(`(() => { const b = document.querySelector('button[title^="Commit Options"]'); if (b && b.getAttribute('aria-pressed') === 'true') b.click(); })()`).catch(() => undefined);
	});

	await step('diff viewer', async () => {
		const login = view.allFiles().find((f) => f.change.path.endsWith('LoginController.php'))!;
		await vscode.commands.executeCommand('changeline.changes.open', login);
		await sleep(2200);
		await audit('03-diff-viewer', /^(Commit|Diff: .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	await step('git log', async () => {
		await vscode.commands.executeCommand('changeline.showLog');
		await sleep(2500);
		const log = await webview('Log');
		await ensurePressed(log, 'Show Branches', true);
		await ensurePressed(log, 'Show Details', true);
		await log.clickText('.commit-row .subject .text', 'Document rate limiting');
		await sleep(1200);
		await audit('04-log-panel', /^(Commit|Log)$/);
		await maximizePanel(true);
		await audit('05-log-panel-maximized', /^(Commit|Log)$/);
		await log.eval(`(() => { const b = document.querySelector('button[title="Show Diff Preview"]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
		await sleep(1500);
		await audit('06-log-preview-right', /^(Commit|Log)$/);
		await log.click('button[title="View Options"]');
		await sleep(300);
		await log.clickText('.jg-menu .item', 'Bottom');
		await sleep(1500);
		await audit('07-log-preview-bottom', /^(Commit|Log)$/);
		await audit('08-log-view-options-menu', /^(Commit|Log)$/, async () => {
			await log.eval(`document.querySelector('.jg-menu') || document.querySelector('button[title="View Options"]').click()`);
		});
		await log.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
		await log.click('button[title="View Options"]');
		await sleep(300);
		await log.clickText('.jg-menu .item', 'Show Diff Preview');
		await sleep(800);
		await maximizePanel(false);
		const lc = api._test.logView.current!;
		void vscode.commands.executeCommand('changeline.log.editMessage', { logId: lc.id, hash: repo.state.head });
		await sleep(1500);
		await audit('09-log-edit-message-overlay', /^(Commit|Log)$/);
		lc.dialogs.dispose();
		await sleep(500);
		await vscode.commands.executeCommand('changeline.showHistory', vscode.Uri.file(path.join(repo.root, 'Classes/Controller/LoginController.php')));
		await sleep(2500);
		await audit('10-file-history', /^(Commit|History: .*)$/);
		await vscode.commands.executeCommand('workbench.action.closePanel');
	});

	await step('compare panel', async () => {
		await vscode.commands.executeCommand('changeline.showLog');
		const lc = await (async () => {
			for (let i = 0; i < 50 && !api._test.logView.current; i++) await sleep(100);
			return api._test.logView.current!;
		})();
		await lc.ready;
		await vscode.commands.executeCommand('changeline.logBranch.diffWorking', { logId: lc.id, ref: 'main', refType: 'head' });
		await sleep(2500);
		await vscode.commands.executeCommand('workbench.action.closePanel');
		await audit('11-compare-panel', /^(Commit|Diff between .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	await step('push dialog', async () => {
		await vscode.commands.executeCommand('changeline.push', repo);
		await sleep(2000);
		await audit('12-push-dialog', /^(Commit|Push .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	await step('interactive rebase', async () => {
		const base = await repo.revParse('HEAD~3');
		await vscode.commands.executeCommand('changeline.interactiveRebase', { repo: repo.root, base });
		await sleep(2000);
		await audit('13-interactive-rebase', /^(Commit|Rebasing .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	await step('new branch dialog', async () => {
		void vscode.commands.executeCommand('changeline.newBranch', repo);
		await sleep(2000);
		await audit('14-new-branch-dialog', /^(Commit|Create New Branch .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	await step('compare directories', async () => {
		const a = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-a-'));
		const b = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-b-'));
		fs.writeFileSync(path.join(a, 'same.txt'), 'same\n');
		fs.writeFileSync(path.join(b, 'same.txt'), 'same\n');
		fs.writeFileSync(path.join(a, 'changed.txt'), 'one\ntwo\n');
		fs.writeFileSync(path.join(b, 'changed.txt'), 'one\nthree\n');
		fs.writeFileSync(path.join(a, 'only-left.txt'), 'left\n');
		fs.mkdirSync(path.join(b, 'sub'));
		fs.writeFileSync(path.join(b, 'sub', 'only-right.txt'), 'right\n');
		void vscode.commands.executeCommand('changeline.compareDirectories', vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
		await sleep(2500);
		await audit('15-compare-directories', /^(Commit|.* ↔ .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	await step('pull requests', async () => {
		const mr = (iid: number, title: string, state: string, author: string) => ({
			iid, title, state, author: { username: author }, created_at: '2026-10-19T09:00:00Z', updated_at: '2026-10-21T09:00:00Z', web_url: `http://x/${iid}`,
			source_branch: 'feature/rate-limit', target_branch: 'main', sha: 'abc', labels: ['backend'], description: 'Refuses login attempts after **five failures** within ten minutes.\n\n- adds `RateLimiter`\n- adds tests',
			diff_refs: { base_sha: 'b', start_sha: 'b', head_sha: 'abc' }, reviewers: [{ username: 'anna' }], merge_status: 'can_be_merged', head_pipeline: { status: 'success' },
		});
		const server = http.createServer((req, res) => {
			const p = new URL(req.url!, 'http://x').pathname.replace(/^\/api\/v4(\/projects\/[^/]+)?/, '');
			const json = (o: unknown) => {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(o));
			};
			if (p === '/merge_requests') {
				return json([mr(12, 'Add rate limiting to the login form', 'opened', 'marlon'), mr(11, 'Translate newsletter templates', 'opened', 'lea'), mr(9, 'Fix rounding in PriceCalculator', 'merged', 'jonas')]);
			}
			if (p === '/merge_requests/12') {
				return json(mr(12, 'Add rate limiting to the login form', 'opened', 'marlon'));
			}
			if (p === '/merge_requests/12/commits') {
				return json([{ id: 'abc1234', message: 'Add RateLimiter service', author_name: 'Marlon Lange', created_at: '2026-10-19T09:00:00Z' }]);
			}
			if (p === '/merge_requests/12/changes') {
				return json({ changes: [{ new_path: 'Classes/Service/RateLimiter.php', old_path: 'Classes/Service/RateLimiter.php', new_file: true, diff: '+<?php\n' }] });
			}
			if (p === '/merge_requests/12/notes') {
				return json([{ id: 1, author: { username: 'anna' }, created_at: '2026-10-20T10:00:00Z', body: 'Could the limit be configurable?' }]);
			}
			if (p === '/merge_requests/12/approvals') {
				return json({ approved_by: [{ user: { username: 'anna' } }] });
			}
			if (p === '/merge_requests/12/discussions') {
				return json([]);
			}
			if (p === '/user') {
				return json({ username: 'marlon' });
			}
			res.writeHead(404);
			res.end('{}');
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
		const port = (server.address() as { port: number }).port;
		await vscode.workspace.getConfiguration('changeline').update('gitlab.hosts', ['127.0.0.1'], vscode.ConfigurationTarget.Global);
		await s.context.secrets.store('changeline.token.gitlab.127.0.0.1', 'audit');
		await repo.addRemote('upstream', `http://127.0.0.1:${port}/acme/site-package.git`);
		api._test.hosting.forgetHosting();
		await vscode.commands.executeCommand('changeline.pullRequests.focus');
		await sleep(1500);
		api._test.pullRequests.refresh();
		await sleep(2500);
		await audit('16-pull-requests', /^(Commit|Pull Requests)$/);
		const pr = await webview(/./);
		await pr.eval(`[...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent === 'Add rate limiting to the login form')?.click()`).catch(() => undefined);
		await sleep(2500);
		await audit('17-pull-request-details', /^(Commit|Pull Requests)$/);
		await vscode.commands.executeCommand('workbench.action.closePanel');
		server.close();
	});

	await step('conflicts and merge', async () => {
		await repo.rollback(repo.state.changes, true);
		await repo.refresh();
		await repo.checkout('main', { newBranch: 'conflict-a', force: true });
		fs.writeFileSync(path.join(repo.root, 'Classes/Service/PriceCalculator.php'), '<?php\n\nfinal class PriceCalculator\n{\n    public function gross(float $net): float\n    {\n        return $net * 1.07;\n    }\n}\n');
		await repo.stage(['.']);
		await repo.commit({ message: 'Reduced VAT' });
		await repo.checkout('main', { newBranch: 'conflict-b' });
		fs.writeFileSync(path.join(repo.root, 'Classes/Service/PriceCalculator.php'), "<?php\n\nfinal class PriceCalculator\n{\n    public function gross(float $net, string $country = 'DE'): float\n    {\n        return $net * (1 + self::RATES[$country]);\n    }\n}\n");
		await repo.stage(['.']);
		await repo.commit({ message: 'VAT per country' });
		await repo.merge('conflict-a');
		await repo.refresh();
		await vscode.commands.executeCommand('changeline.resolveConflicts');
		await sleep(1500);
		await audit('18-conflicts-dialog', /^(Commit|Conflicts)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const conflict = view.allFiles().find((f) => f.group === 'conflicts');
		void vscode.commands.executeCommand('changeline.changes.open', conflict);
		await sleep(2500);
		await audit('19-merge-window', /^(Commit|Merge: .*)$/);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await repo.abortOperation();
	});
	closeCdp();
}
