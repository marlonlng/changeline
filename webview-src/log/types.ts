import type { CommitInfo, FileChange, RefInfo } from '../../src/shared/types';

export type { CommitInfo, FileChange, RefInfo };

export interface Filters {
	branches?: string[];
	users?: string[];
	since?: string;
	until?: string;
	dateLabel?: string;
	paths?: string[];
	/** Repositories shown when the log shows all repositories (JetBrains' roots in the Paths filter). */
	roots?: string[];
	text?: string;
	regex?: boolean;
	matchCase?: boolean;
}

export interface Scope {
	kind: 'log' | 'history';
	repoRoot?: string;
	path?: string;
	lineRange?: { start: number; end: number };
	revisions?: string[];
	title?: string;
	filters?: Filters;
}

export interface RefsPayload {
	refs: RefInfo[];
	head?: string;
	branch?: string;
	detached?: boolean;
	favorites?: string[];
	mine?: string[];
	/** Local branches checked out in another worktree (Open Worktree). */
	worktreeBranches?: string[];
	clickAction?: 'navigate' | 'filter';
}

export interface InitData extends RefsPayload {
	id: string;
	scope: Scope;
	repos: { root: string; name: string }[];
	repoRoot?: string;
	user: { name?: string; email?: string };
	settings: { dateFormat: 'relative' | 'absolute'; datePattern?: string; pageSize: number; showHash: boolean; order: 'date' | 'topo'; issuePreviewDelay?: number };
	/** The log is an editor tab (not the Log view), so it gets its own "Open Another Log Tab" button. */
	panel?: boolean;
	/** View options shared by all History tabs. */
	historyOptions?: Record<string, unknown>;
	issueRules: { pattern: string; link: string }[];
	checks?: boolean;
	signatures?: boolean;
	recentSearches?: string[];
}

export interface Details {
	commits: (CommitInfo & { body: string })[];
	files: (FileChange & { parent?: number })[];
	/** Changes to All Parents of a merge commit: the files per parent. */
	groups?: { parent: string; files: (FileChange & { parent: number })[] }[];
	root?: string;
}

export interface RefLabel {
	text: string;
	kind: 'head' | 'local' | 'remote' | 'tag' | 'current';
	title: string;
	ref?: RefInfo;
}
