import type * as vscode from 'vscode';
import type { ChangelistManager } from './changelists';
import type { GitCli } from './git/gitCli';
import type { LogIndexes } from './git/logIndexes';
import type { Repository } from './git/repository';
import type { RepositoryManager } from './git/repositoryManager';
import type { ShelfManager } from './shelf';

export interface Services {
	context: vscode.ExtensionContext;
	git: GitCli;
	repos: RepositoryManager;
	changelists: ChangelistManager;
	shelf: ShelfManager;
	console: vscode.LogOutputChannel;
	scriptsDir: string;
	logIndexes?: LogIndexes;
	/** Number of the pull request whose branch is checked out in the repository with Review Mode. */
	checkedOutReview?: (repo: Repository) => number | undefined;
	/** Open pull requests of the repository by source branch. */
	openPullRequests?: (repo: Repository) => Promise<Map<string, { number: number; title: string }>>;
	/** Shows a pull request in the Pull Requests view. */
	showPullRequest?: (repo: Repository, n: number) => Promise<void>;
}

let current: Services | undefined;

export function services(): Services {
	if (!current) {
		throw new Error('Changeline is not initialised');
	}
	return current;
}

export function setServices(s: Services | undefined): void {
	current = s;
}
