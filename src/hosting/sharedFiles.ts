import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const SKIP = new Set(['.git', 'node_modules']);

/**
 * The files to share as a gist or snippet, like JetBrains collects them: the selection or the file of the editor, or
 * the files and folders selected in the explorer (folders with their files). Binary files are left out.
 */
export async function filesToShare(uri?: vscode.Uri, uris?: readonly vscode.Uri[]): Promise<{ name: string; relative: string; content: string }[]> {
	const editor = vscode.window.activeTextEditor;
	const selected = (uris && uris.length ? uris : uri ? [uri] : []).filter((u) => u.scheme === 'file');
	if (!selected.length || (selected.length === 1 && editor && editor.document.uri.toString() === selected[0].toString())) {
		if (!editor) {
			return [];
		}
		const doc = editor.document;
		return [{ name: path.basename(doc.uri.path), relative: vscode.workspace.asRelativePath(doc.uri, false), content: editor.selection.isEmpty ? doc.getText() : doc.getText(editor.selection) }];
	}
	const out: { name: string; relative: string; content: string }[] = [];
	const add = async (file: string) => {
		const buf = await fs.promises.readFile(file);
		if (!buf.subarray(0, 8000).includes(0)) {
			out.push({ name: path.basename(file), relative: vscode.workspace.asRelativePath(file, false), content: buf.toString('utf8') });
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
