import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export const EXTENSION_ID: string = (() => {
	const pkg = require(path.resolve(__dirname, '../../../package.json')) as { publisher: string; name: string };
	return `${pkg.publisher}.${pkg.name}`;
})();

const tests: { name: string; fn: () => Promise<void> }[] = [];

export function test(name: string, fn: () => Promise<void>): void {
	tests.push({ name, fn });
}

export async function waitFor<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeout = 10000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const v = await fn();
		if (v) {
			return v;
		}
		if (Date.now() - start > timeout) {
			throw new Error(`Timed out waiting for ${what}`);
		}
		await new Promise((r) => setTimeout(r, 100));
	}
}

export async function runAll(): Promise<void> {
	let failed = 0;
	const only = process.env['CHANGELINE_E2E_ONLY'] ? new RegExp(process.env['CHANGELINE_E2E_ONLY']) : undefined;
	for (const t of tests.filter((x) => !only || only.test(x.name))) {
		const start = Date.now();
		try {
			await Promise.race([t.fn(), new Promise((_, reject) => setTimeout(() => reject(new Error('timed out after 90 s')), 90000))]);
			console.log(`  ✔ ${t.name} (${Date.now() - start} ms)`);
		} catch (e) {
			failed++;
			console.log(`  ✖ ${t.name}\n    ${(e as Error).stack ?? e}`);
		}
	}
	console.log(`\n${tests.filter((x) => !only || only.test(x.name)).length - failed} passed, ${failed} failed`);
	if (failed) {
		throw new Error(`${failed} e2e test(s) failed`);
	}
}

/**
 * Deletes a directory of a test. Windows refuses to delete a folder while a watcher holds it, so a failed attempt is
 * retried after the repositories were scanned again (which lets go of repositories whose files are gone); what still
 * cannot be deleted there stays in the temp folder instead of failing the test.
 */
export async function removeTree(dir: string): Promise<void> {
	const deadline = Date.now() + 20000;
	for (;;) {
		try {
			fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
			return;
		} catch (e) {
			if (process.platform !== 'win32') {
				throw e;
			}
			if (Date.now() > deadline) {
				console.log(`  (could not remove ${dir}: ${(e as Error).message})`);
				return;
			}
			await vscode.commands.executeCommand('changeline.refresh');
			await new Promise((r) => setTimeout(r, 500));
		}
	}
}
