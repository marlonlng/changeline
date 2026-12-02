import * as vscode from 'vscode';
import { config } from '../util';
import type { Fetcher } from './types';

/**
 * fetch for GitHub and GitLab with the connection timeout of the settings (JetBrains: Connection timeout): the request fails
 * when the server has not answered within that time. 0 waits without limit.
 */
export function hostFetch(url: string, init: RequestInit = {}): Promise<Response> {
	const seconds = config<number>('hosting.connectionTimeout', 5);
	if (!(seconds > 0)) {
		return fetch(url, init);
	}
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, seconds * 1000);
	init.signal?.addEventListener('abort', () => controller.abort(init.signal!.reason));
	return fetch(url, { ...init, signal: controller.signal })
		.catch((e) => {
			if (timedOut) {
				let host = url;
				try {
					host = new URL(url).host;
				} catch {
				}
				throw new Error(vscode.l10n.t('Connection to {0} timed out after {1} seconds.', host, seconds));
			}
			throw e;
		})
		.finally(() => clearTimeout(timer));
}

export const hostFetcher: Fetcher = (url, init) => hostFetch(url, init as RequestInit) as unknown as ReturnType<Fetcher>;
