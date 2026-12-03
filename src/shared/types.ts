
export type ChangeStatus = 'M' | 'A' | 'D' | 'R' | 'C' | 'T' | 'U' | '?' | '!';

export interface FileChange {
	path: string;
	origPath?: string;
	status: ChangeStatus;
}

export interface CommitInfo {
	hash: string;
	parents: string[];
	/** Repository of the commit in a log that shows several repositories. */
	root?: string;
	/** Path of the file at this commit in a file history that follows renames. */
	path?: string;
	/** Whether the commit is reachable from HEAD, sent where the log cannot tell from the parents (file history, paths filter). */
	inHead?: boolean;
	author: string;
	authorEmail: string;
	authorDate: number;
	committer: string;
	committerEmail: string;
	commitDate: number;
	subject: string;
}

export interface CommitDetails extends CommitInfo {
	body: string;
	files: FileChange[];
}

export type RefType = 'head' | 'remote' | 'tag';

export interface RefInfo {
	name: string;
	shortName: string;
	type: RefType;
	hash: string;
	remote?: string;
	upstream?: string;
	ahead?: number;
	behind?: number;
	upstreamGone?: boolean;
	current?: boolean;
	committerDate?: number;
}

export type RepoOperation = 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am' | 'bisect';

export interface ConflictInfo extends FileChange {
	code: string;
	ours: 'modified' | 'added' | 'deleted';
	theirs: 'modified' | 'added' | 'deleted';
}

export interface RpcRequest {
	kind: 'request';
	id: number;
	method: string;
	params: unknown;
}

export interface RpcResponse {
	kind: 'response';
	id: number;
	result?: unknown;
	error?: string;
}

export interface RpcEvent {
	kind: 'event';
	name: string;
	data: unknown;
}

export type RpcMessage = RpcRequest | RpcResponse | RpcEvent;

/** The read-only diff of one file shown next to a list of changes (log details, dialogs). */
export interface DiffPreviewData {
	path: string;
	left: string | null;
	right: string | null;
	leftTitle: string;
	rightTitle: string;
	binary: boolean;
}

export interface DialogField {
	id: string;
	/** `diffPreview` shows the diff of the row last clicked in a checklist of the dialog (JetBrains' diff pane of the Shelve dialog). */
	type: 'text' | 'textarea' | 'checkbox' | 'select' | 'radio' | 'label' | 'combo' | 'checklist' | 'diffPreview';
	label?: string;
	description?: string;
	value?: string | boolean | string[];
	placeholder?: string;
	/**
	 * Choices; in a checklist, options with a `group` are shown under a collapsible header with a checkbox for the
	 * group, and options with a file `status` get a summary of the checked files below the list.
	 */
	options?: { value: string; label: string; description?: string; group?: string; status?: string }[];
	pattern?: string;
	patternMessage?: string;
	required?: boolean;
	rows?: number;
	monospace?: boolean;
	visibleWhen?: string;
	focus?: boolean;
}

export interface DialogSpec {
	title: string;
	description?: string;
	fields: DialogField[];
	okLabel?: string;
	cancelLabel?: string;
	/** Further buttons; `key` is a shortcut such as Ctrl+F5 that presses the button. */
	extraButtons?: { id: string; label: string; key?: string }[];
	liveValidation?: boolean;
	width?: number;
}

export type DialogValues = Record<string, string | boolean | string[]>;

export interface DialogResult {
	button: string;
	values: DialogValues;
}
