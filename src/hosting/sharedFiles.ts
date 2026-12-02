import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const SKIP = new Set(['.git', 'node_modules']);

export interface SharedFile {
	name: string;
	/** Path relative to its workspace folder (JetBrains: content root). */
	relative: string;
	/** Path relative to the workspace, with the folder name in multi-root workspaces (JetBrains: project). */
	project: string;
	/** Absolute path; empty for an unsaved editor. */
	file: string;
	content: string;
}

/** JetBrains' path handling of Create Snippet. */
export type SnippetPathMode = 'relative' | 'contentRoot' | 'project' | 'none';

/**
 * The files to share as a gist or snippet, like JetBrains collects them: the selection or the file of the editor, or
 * the files and folders selected in the explorer (folders with their files). Binary files are left out.
 */
export async function filesToShare(uri?: vscode.Uri, uris?: readonly vscode.Uri[]): Promise<SharedFile[]> {
	const editor = vscode.window.activeTextEditor;
	const selected = (uris && uris.length ? uris : uri ? [uri] : []).filter((u) => u.scheme === 'file');
	if (!selected.length || (selected.length === 1 && editor && editor.document.uri.toString() === selected[0].toString())) {
		if (!editor) {
			return [];
		}
		const doc = editor.document;
		return [{ name: path.basename(doc.uri.path), relative: vscode.workspace.asRelativePath(doc.uri, false), project: vscode.workspace.asRelativePath(doc.uri, true), file: doc.uri.scheme === 'file' ? doc.uri.fsPath : '', content: editor.selection.isEmpty ? doc.getText() : doc.getText(editor.selection) }];
	}
	const out: SharedFile[] = [];
	const add = async (file: string) => {
		const buf = await fs.promises.readFile(file);
		if (!buf.subarray(0, 8000).includes(0)) {
			out.push({ name: path.basename(file), relative: vscode.workspace.asRelativePath(file, false), project: vscode.workspace.asRelativePath(file, true), file, content: buf.toString('utf8') });
		}
	};
	const walk = async (dir: string) => {
		for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
			if (SKIP.has(e.name)) {
				continue;
			}
			const p = path.join(dir, e.name);
			if (e.isDirectory()) {
				await walk(p);
			} else if (e.isFile() && out.length < 300) {
				await add(p);
			}
		}
	};
	for (const u of selected) {
		const st = await fs.promises.stat(u.fsPath);
		if (st.isDirectory()) {
			await walk(u.fsPath);
		} else {
			await add(u.fsPath);
		}
	}
	return out;
}

/** File names of shared files: the name alone, unless two files have the same name or the relative path is wanted. */
export function sharedNames(files: { name: string; relative: string }[], relative: boolean): string[] {
	const counts = new Map<string, number>();
	files.forEach((f) => counts.set(f.name, (counts.get(f.name) ?? 0) + 1));
	return files.map((f) => (relative || (counts.get(f.name) ?? 0) > 1 ? f.relative.replace(/[\\/]/g, '_') : f.name));
}

/**
 * File paths of a GitLab snippet by JetBrains' path handling: relative to the nearest common parent of the files, to the
 * content root (workspace folder), to the project (workspace), or the file names alone.
 */
export function snippetPaths(files: SharedFile[], mode: SnippetPathMode): string[] {
	switch (mode) {
		case 'none':
			return files.map((f) => f.name);
		case 'project':
			return files.map((f) => f.project.replace(/\\/g, '/'));
		case 'contentRoot':
			return files.map((f) => f.relative.replace(/\\/g, '/'));
		case 'relative': {
			const dirs = files.map((f) => (f.file ? path.dirname(f.file) : ''));
			if (dirs.some((d) => !d)) {
				return files.map((f) => f.name);
			}
			let common = dirs[0];
			for (const d of dirs.slice(1)) {
				while (common && path.relative(common, d).startsWith('..')) {
					const up = path.dirname(common);
					if (up === common) {
						common = '';
						break;
					}
					common = up;
				}
			}
			return files.map((f) => (common ? path.relative(common, f.file) : f.file).split(path.sep).join('/'));
		}
	}
}
