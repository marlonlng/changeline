import * as vscode from 'vscode';
import { INDEX_FORMAT, LogIndexData, parseIndexLog } from '../shared/logIndex';
import { services } from '../services';
import { config } from '../util';
import type { Repository } from './repository';

interface Entry {
	data: LogIndexData;
	tips: Set<string>;
	ready: boolean;
	running?: Promise<void>;
	again?: boolean;
}

/** The log indexes of the repositories (JetBrains: Enable Git Log Indexing), built in the background and kept up to date. */
export class LogIndexes implements vscode.Disposable {
	private readonly entries = new Map<string, Entry>();
	private readonly subscriptions: vscode.Disposable[];
	private timer?: NodeJS.Timeout;

	constructor() {
		this.subscriptions = [
			services().repos.onDidChangeRefs(() => {
				clearTimeout(this.timer);
				this.timer = setTimeout(() => {
					for (const repo of services().repos.repositories) {
						if (this.entries.has(repo.root)) {
							void this.update(repo);
						}
					}
				}, 1500);
			}),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('changeline.log.indexing') && !this.enabled) {
					this.entries.clear();
				}
			}),
		];
	}

	get enabled(): boolean {
		return config('log.indexing', true);
	}

	/** The index of a repository when it is complete; starts building it otherwise. */
	ready(repo: Repository): LogIndexData | undefined {
		if (!this.enabled) {
			return undefined;
		}
		const e = this.entries.get(repo.root);
		if (!e) {
			void this.update(repo);
			return undefined;
		}
		return e.ready ? e.data : undefined;
	}

	/** Waits until the index of a repository is built (for the commit search and tests). */
	async whenReady(repo: Repository): Promise<LogIndexData | undefined> {
		if (!this.enabled) {
			return undefined;
		}
		await this.update(repo);
		return this.entries.get(repo.root)?.data;
	}

	private update(repo: Repository): Promise<void> {
		let e = this.entries.get(repo.root);
		if (!e) {
			e = { data: new LogIndexData(), tips: new Set(), ready: false };
			this.entries.set(repo.root, e);
		}
		const entry = e;
		if (entry.running) {
			entry.again = true;
			return entry.running;
		}
		entry.running = (async () => {
			do {
				entry.again = false;
				const refs = (await repo.run(['for-each-ref', '--format=%(objectname)']).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean);
				const head = await repo.revParse('HEAD').catch(() => undefined);
				const tips = new Set([...refs, ...(head ? [head] : [])]);
				const fresh = [...tips].filter((t) => !entry.tips.has(t) && !entry.data.has(t));
				if (fresh.length) {
					const input = [...fresh, ...[...entry.tips].map((t) => `^${t}`)].join('\n') + '\n';
					const build = () => repo.run(['log', '--date-order', `--format=${INDEX_FORMAT}`, '--stdin'], { input }).then((r) => entry.data.add(parseIndexLog(r.stdout)));
					await Promise.resolve(entry.ready ? build() : vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Indexing commits of {0}...', repo.name) }, build)).catch(() => undefined);
				}
				entry.tips = tips;
				entry.ready = true;
			} while (entry.again);
		})().finally(() => (entry.running = undefined));
		return entry.running;
	}

	dispose(): void {
		clearTimeout(this.timer);
		this.subscriptions.forEach((d) => d.dispose());
	}
}

/** A date of the date filter ("7 days ago", "2026-11-03") as seconds, or undefined when only git can read it. */
export function parseFilterDate(value: string | undefined, now = Date.now()): number | undefined | null {
	if (!value) {
		return undefined;
	}
	const rel = /^(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago$/i.exec(value.trim());
	if (rel) {
		const unit = { minute: 60, hour: 3600, day: 86400, week: 604800, month: 2629800, year: 31557600 }[rel[2].toLowerCase() as 'day'];
		return Math.floor(now / 1000) - Number(rel[1]) * unit;
	}
	const t = Date.parse(value);
	return Number.isNaN(t) ? null : Math.floor(t / 1000);
}
