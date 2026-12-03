import type { RemoteInfo } from '../git/parsers';

export interface HostingTarget {
	kind: 'github' | 'gitlab';
	host: string;
	path: string;
	remote: string;
	webUrl: string;
	apiUrl: string;
}

function parseUrl(url: string): { host: string; path: string; protocol: string } | undefined {
	let m = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/.exec(url.trim());
	if (/^https?:\/\//.test(url)) {
		m = /^(https?):\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url.trim());
		return m ? { protocol: m[1], host: m[2], path: m[3] } : undefined;
	}
	return m ? { protocol: 'https', host: m[1], path: m[2] } : undefined;
}

/** REST API of a GitHub server: api.github.com, api.<name>.ghe.com for Enterprise Cloud with data residency, /api/v3 for Enterprise Server. */
export function githubApiUrl(host: string, protocol = 'https'): string {
	const name = host.replace(/:\d+$/, '');
	return name === 'github.com' ? 'https://api.github.com' : /\.ghe\.com$/.test(name) ? `https://api.${name}` : `${protocol}://${host}/api/v3`;
}

/**
 * Finds the hosting service of a repository from its remotes. Prefers
 * "upstream" (the repository pull requests go to) over "origin".
 */
export function detectHosting(remotes: RemoteInfo[], extraGitHubHosts: string[] = [], extraGitLabHosts: string[] = []): HostingTarget | undefined {
	return detectHostingTargets(remotes, extraGitHubHosts, extraGitLabHosts)[0];
}

/** Every remote on GitHub or GitLab, "upstream" first, then "origin", then the others (the base repositories of a new request). */
export function detectHostingTargets(remotes: RemoteInfo[], extraGitHubHosts: string[] = [], extraGitLabHosts: string[] = []): HostingTarget[] {
	const order = [...remotes].sort((a, b) => rank(a.name) - rank(b.name));
	const out: HostingTarget[] = [];
	for (const r of order) {
		const url = r.fetchUrl ?? r.pushUrl;
		const p = url && parseUrl(url);
		if (!p) {
			continue;
		}
		const host = p.host.replace(/:\d+$/, '');
		const webUrl = `${p.protocol === 'http' ? 'http' : 'https'}://${p.host}/${p.path}`;
		if (host === 'github.com') {
			out.push({ kind: 'github', host, path: p.path, remote: r.name, webUrl, apiUrl: 'https://api.github.com' });
		} else if (extraGitHubHosts.includes(host) || /\.ghe\.com$/.test(host)) {
			out.push({ kind: 'github', host, path: p.path, remote: r.name, webUrl, apiUrl: githubApiUrl(p.host, p.protocol === 'http' ? 'http' : 'https') });
		} else if (host === 'gitlab.com' || extraGitLabHosts.includes(host) || /(^|\.)gitlab\./.test(host)) {
			out.push({ kind: 'gitlab', host, path: p.path, remote: r.name, webUrl, apiUrl: `${p.protocol === 'http' ? 'http' : 'https'}://${p.host}/api/v4` });
		}
	}
	return out;
}

/** Host and path of a repository URL in lower case, so the HTTPS and SSH URLs of one repository compare equal. */
export function normalizeRepositoryUrl(url: string): string {
	const p = parseUrl(url);
	return p ? `${p.host.replace(/:\d+$/, '')}/${p.path}`.toLowerCase() : url.trim().replace(/\.git\/?$/, '').replace(/\/+$/, '').toLowerCase();
}

/** Whether two remote URLs point to the same repository. */
export function sameRepositoryUrl(a: string, b: string): boolean {
	return normalizeRepositoryUrl(a) === normalizeRepositoryUrl(b);
}

function rank(name: string): number {
	return name === 'upstream' ? 0 : name === 'origin' ? 1 : 2;
}
