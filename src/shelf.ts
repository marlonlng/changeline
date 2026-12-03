import * as fs from 'fs';
import * as path from 'path';
import type { Repository } from './git/repository';
import { listPart, ListPart } from './listParts';
import { Emitter } from './shared/emitter';
import { autoMerge } from './shared/diff3';
import { isBinary, splitLines } from './shared/diff';
import { filterPatch } from './shared/patch';
import { config } from './util';
import type { ChangeStatus, FileChange } from './shared/types';

export interface ShelvedFile {
	path: string;
	origPath?: string;
	status: ChangeStatus;
	binary: boolean;
}

export interface ShelvedRepo {
	repoRoot: string;
	repoName: string;
	base?: string;
	files: ShelvedFile[];
}

export interface ShelvedList {
	id: string;
	name: string;
	date: number;
	deleted?: boolean;
	repos: ShelvedRepo[];
}

export interface UnshelveConflict {
	repo: Repository;
	file: ShelvedFile;
	base: string;
	local: string;
	shelved: string;
}

export interface UnshelveResult {
	applied: number;
	conflicts: UnshelveConflict[];
	skipped: string[];
}

export class ShelfManager {
	private readonly onDidChangeEmitter = new Emitter<void>();
	readonly onDidChange = this.onDidChangeEmitter.event;

	constructor(private dir: string) {}

	get location(): string {
		return this.dir;
	}

	/** JetBrains' "Change Shelves Location": uses another folder, optionally moving the existing shelves there. */
	async relocate(dir: string, move: boolean): Promise<void> {
		if (path.resolve(dir) === path.resolve(this.dir)) {
			return;
		}
		if (move && fs.existsSync(this.dir)) {
			await fs.promises.mkdir(dir, { recursive: true });
			for (const entry of await fs.promises.readdir(this.dir)) {
				const target = path.join(dir, entry);
				if (!fs.existsSync(target)) {
					await fs.promises.cp(path.join(this.dir, entry), target, { recursive: true });
					await fs.promises.rm(path.join(this.dir, entry), { recursive: true, force: true });
				}
			}
		}
		this.dir = dir;
		this.onDidChangeEmitter.fire();
	}

	private listDir(id: string): string {
		return path.join(this.dir, id);
	}

	async list(): Promise<ShelvedList[]> {
		let entries: string[];
		try {
			entries = await fs.promises.readdir(this.dir);
		} catch {
			return [];
		}
		const lists: ShelvedList[] = [];
		for (const id of entries) {
			try {
				const meta = JSON.parse(await fs.promises.readFile(path.join(this.dir, id, 'meta.json'), 'utf8')) as ShelvedList;
				lists.push(meta);
			} catch {
			}
		}
		return lists.sort((a, b) => b.date - a.date);
	}

	async get(id: string): Promise<ShelvedList | undefined> {
		try {
			return JSON.parse(await fs.promises.readFile(path.join(this.listDir(id), 'meta.json'), 'utf8')) as ShelvedList;
		} catch {
			return undefined;
		}
	}

	private async save(list: ShelvedList): Promise<void> {
		await fs.promises.mkdir(this.listDir(list.id), { recursive: true });
		await fs.promises.writeFile(path.join(this.listDir(list.id), 'meta.json'), JSON.stringify(list, null, 1), 'utf8');
		this.onDidChangeEmitter.fire();
	}

	private contentPath(id: string, repoIndex: number, file: string): string {
		return path.join(this.listDir(id), String(repoIndex), 'files', ...file.split('/'));
	}

	private basePath(id: string, repoIndex: number, file: string): string {
		return path.join(this.listDir(id), String(repoIndex), 'base', ...file.split('/'));
	}

	/** Shelves the given changes and (unless `keepLocal`) reverts them. */
	async shelve(name: string, changes: { repo: Repository; change: FileChange; listId?: string }[], keepLocal = false): Promise<ShelvedList> {
		const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		const byRepo = new Map<Repository, FileChange[]>();
		const parts = new Map<FileChange, ListPart>();
		for (const c of changes) {
			const arr = byRepo.get(c.repo) ?? [];
			arr.push(c.change);
			byRepo.set(c.repo, arr);
			const part = await listPart(c.repo, c.change, c.listId);
			if (part) {
				parts.set(c.change, part);
			}
		}
		const list: ShelvedList = { id, name, date: Date.now(), repos: [] };
		let repoIndex = 0;
		for (const [repo, files] of byRepo) {
			const entry: ShelvedRepo = { repoRoot: repo.root, repoName: repo.name, base: repo.state.head, files: [] };
			for (const f of files) {
				const status: ChangeStatus = f.status === '?' ? 'A' : f.status;
				let binary = false;
				if (status !== 'D') {
					const part = parts.get(f);
					const content = part ? Buffer.from(part.only, 'utf8') : await repo.readWorkingFile(f.path);
					if (content === undefined) {
						continue;
					}
					binary = isBinary(content);
					const target = this.contentPath(id, repoIndex, f.path);
					await fs.promises.mkdir(path.dirname(target), { recursive: true });
					await fs.promises.writeFile(target, content);
				}
				if (status !== 'A' && repo.state.head && config('shelf.shelveBaseRevisions', false)) {
					const base = await repo.getContentOrEmpty('HEAD', f.origPath ?? f.path, { filters: true });
					if (base) {
						const target = this.basePath(id, repoIndex, f.path);
						await fs.promises.mkdir(path.dirname(target), { recursive: true });
						await fs.promises.writeFile(target, base);
					}
				}
				entry.files.push({ path: f.path, origPath: f.origPath, status, binary });
			}
			const tracked = files.filter((f) => f.status !== '?' && !parts.has(f)).flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]));
			let patch = tracked.length && repo.state.head ? await repo.createPatch({ from: 'HEAD', paths: tracked }) : '';
			patch += await repo.patchWithContents(files.filter((f) => parts.has(f)).map((f) => ({ path: f.path, content: parts.get(f)!.only })));
			for (const f of files.filter((x) => x.status === '?')) {
				patch += await repo.createUntrackedPatch(f.path);
			}
			await fs.promises.mkdir(path.join(this.listDir(id), String(repoIndex)), { recursive: true });
			await fs.promises.writeFile(path.join(this.listDir(id), String(repoIndex), 'changes.patch'), patch, 'utf8');
			list.repos.push(entry);
			repoIndex++;
		}
		await this.save(list);
		if (!keepLocal) {
			for (const [repo, files] of byRepo) {
				for (const f of files.filter((x) => parts.has(x))) {
					await fs.promises.writeFile(repo.absolutePath(f.path), parts.get(f)!.without, 'utf8');
				}
				const whole = files.filter((x) => !parts.has(x));
				if (whole.length) {
					await repo.rollback(whole, true);
				} else {
					await repo.refresh();
				}
			}
		}
		return list;
	}

	async readShelved(list: ShelvedList, repoIndex: number, file: ShelvedFile): Promise<Buffer | undefined> {
		try {
			return await fs.promises.readFile(this.contentPath(list.id, repoIndex, file.path));
		} catch {
			return undefined;
		}
	}

	async readPatch(list: ShelvedList): Promise<string> {
		let out = '';
		for (let i = 0; i < list.repos.length; i++) {
			try {
				out += await fs.promises.readFile(path.join(this.listDir(list.id), String(i), 'changes.patch'), 'utf8');
			} catch {
			}
		}
		return out;
	}

	/**
	 * Applies shelved files to the working tree. Non-conflicting local
	 * modifications are merged automatically; real conflicts are returned
	 * for interactive resolution.
	 */
	async unshelve(list: ShelvedList, getRepo: (root: string) => Repository | undefined, only?: Set<string>): Promise<UnshelveResult> {
		const result: UnshelveResult = { applied: 0, conflicts: [], skipped: [] };
		for (let ri = 0; ri < list.repos.length; ri++) {
			const entry = list.repos[ri];
			const repo = getRepo(entry.repoRoot);
			if (!repo) {
				result.skipped.push(...entry.files.map((f) => `${entry.repoName}/${f.path}`));
				continue;
			}
			for (const file of entry.files) {
				if (only && !only.has(`${ri}:${file.path}`)) {
					continue;
				}
				const abs = repo.absolutePath(file.path);
				const storedBase = await fs.promises.readFile(this.basePath(list.id, ri, file.path)).catch(() => undefined);
				const baseBuf = storedBase ?? (entry.base ? await repo.getContentOrEmpty(entry.base, file.origPath ?? file.path, { filters: true }) : undefined);
				const localBuf = await repo.readWorkingFile(file.path);
				if (file.status === 'D') {
					if (localBuf === undefined) {
						result.applied++;
					} else if (baseBuf && localBuf.equals(baseBuf)) {
						await fs.promises.rm(abs, { force: true });
						result.applied++;
					} else {
						result.skipped.push(file.path);
					}
					continue;
				}
				const shelvedBuf = await this.readShelved(list, ri, file);
				if (!shelvedBuf) {
					result.skipped.push(file.path);
					continue;
				}
				if (file.origPath && file.origPath !== file.path) {
					const origBuf = await repo.readWorkingFile(file.origPath);
					if (origBuf && baseBuf && origBuf.equals(baseBuf)) {
						await fs.promises.rm(repo.absolutePath(file.origPath), { force: true });
					}
				}
				if (localBuf === undefined || (baseBuf && localBuf.equals(baseBuf)) || localBuf.equals(shelvedBuf)) {
					await fs.promises.mkdir(path.dirname(abs), { recursive: true });
					await fs.promises.writeFile(abs, shelvedBuf);
					result.applied++;
					continue;
				}
				if (file.binary || isBinary(localBuf)) {
					result.skipped.push(file.path);
					continue;
				}
				const base = baseBuf?.toString('utf8') ?? '';
				const local = localBuf.toString('utf8');
				const shelved = shelvedBuf.toString('utf8');
				const merged = autoMerge(splitLines(base), splitLines(local), splitLines(shelved));
				if (merged.conflicts === 0) {
					await fs.promises.writeFile(abs, merged.text, 'utf8');
					result.applied++;
				} else {
					result.conflicts.push({ repo, file, base, local, shelved });
				}
			}
			await repo.refresh();
		}
		return result;
	}

	/**
	 * Removes unshelved files from a shelved list. Like JetBrains' "already unshelved" changes they go to Recently
	 * Deleted as a copy of the list, from where they can be restored; an empty list moves there as a whole.
	 */
	async removeFiles(list: ShelvedList, files: Set<string>): Promise<void> {
		if (!(await this.splitOff(list, files, true))) {
			await this.delete(list);
		}
	}

	/**
	 * JetBrains' Restore for single files of a deleted or already unshelved list: they go back to the shelf as a list of
	 * their own with the same name; restoring every file restores the list.
	 */
	async restoreFiles(list: ShelvedList, files: Set<string>): Promise<void> {
		if (!(await this.splitOff(list, files, false))) {
			await this.restore(list);
		}
	}

	/**
	 * Moves the given files (`repoIndex:path`) of a list to a copy of it that is deleted or not; false when that would be
	 * every file, so the list itself changes instead.
	 */
	private async splitOff(list: ShelvedList, files: Set<string>, deleted: boolean): Promise<boolean> {
		const kept = list.repos.map((r, ri) => ({ ...r, files: r.files.filter((f) => !files.has(`${ri}:${f.path}`)) }));
		if (kept.every((r) => r.files.length === 0)) {
			return false;
		}
		const moved = list.repos.map((r, ri) => ({ ...r, files: r.files.filter((f) => files.has(`${ri}:${f.path}`)) }));
		const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		await fs.promises.cp(this.listDir(list.id), this.listDir(id), { recursive: true });
		await this.keepPatchesOf(id, moved);
		await this.keepPatchesOf(list.id, kept);
		await this.save({ ...list, id, date: Date.now(), repos: moved, deleted });
		list.repos = kept;
		await this.save(list);
		return true;
	}

	/** Leaves only the given files in the stored patches of a list. */
	private async keepPatchesOf(id: string, repos: ShelvedRepo[]): Promise<void> {
		for (let i = 0; i < repos.length; i++) {
			const file = path.join(this.listDir(id), String(i), 'changes.patch');
			const patch = await fs.promises.readFile(file, 'utf8').catch(() => undefined);
			if (patch !== undefined) {
				await fs.promises.writeFile(file, filterPatch(patch, repos[i].files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]))), 'utf8');
			}
		}
	}

	/** Moves a list to "Recently Deleted"; deleting there removes it for good. */
	async delete(list: ShelvedList): Promise<void> {
		if (list.deleted) {
			await fs.promises.rm(this.listDir(list.id), { recursive: true, force: true });
			this.onDidChangeEmitter.fire();
			return;
		}
		list.deleted = true;
		await this.save(list);
	}

	async restore(list: ShelvedList): Promise<void> {
		list.deleted = false;
		await this.save(list);
	}

	async rename(list: ShelvedList, name: string): Promise<void> {
		list.name = name;
		await this.save(list);
	}

	async emptyRecentlyDeleted(): Promise<void> {
		for (const l of await this.list()) {
			if (l.deleted) {
				await fs.promises.rm(this.listDir(l.id), { recursive: true, force: true });
			}
		}
		this.onDidChangeEmitter.fire();
	}

	/** Imports a patch file as a new shelved list (applied to a scratch copy is not needed: stored as patch only). */
	async importPatch(repo: Repository, name: string, patch: string): Promise<void> {
		const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		const files: ShelvedFile[] = [];
		const re = /^diff --git a\/(.+?) b\/(.+)$/gm;
		let m: RegExpExecArray | null;
		while ((m = re.exec(patch))) {
			files.push({ path: m[2], origPath: m[1] !== m[2] ? m[1] : undefined, status: 'M', binary: false });
		}
		const list: ShelvedList = { id, name, date: Date.now(), repos: [{ repoRoot: repo.root, repoName: repo.name, base: repo.state.head, files: [] }] };
		await fs.promises.mkdir(path.join(this.listDir(id), '0'), { recursive: true });
		await fs.promises.writeFile(path.join(this.listDir(id), '0', 'changes.patch'), patch, 'utf8');
		const tmpIndex = path.join(repo.gitDir, `changeline-import-${id}`);
		const patchFile = path.join(this.listDir(id), '0', 'changes.patch');
		try {
			const env = { GIT_INDEX_FILE: tmpIndex };
			if (repo.state.head) {
				await repo.run(['read-tree', 'HEAD'], { env });
			}
			await repo.run(['apply', '--cached', '--whitespace=nowarn', patchFile], { env });
			for (const f of files) {
				const exists = await repo.run(['ls-files', '--', f.path], { env });
				if (!exists.stdout.trim()) {
					f.status = 'D';
					continue;
				}
				const blob = await repo.git.execBuffer(repo.root, ['cat-file', '--filters', `:${f.path}`], { env });
				const inHead = repo.state.head ? await repo.getContentOrEmpty('HEAD', f.origPath ?? f.path) : undefined;
				f.status = f.origPath ? 'R' : inHead ? 'M' : 'A';
				f.binary = isBinary(blob.stdout);
				const target = this.contentPath(id, 0, f.path);
				await fs.promises.mkdir(path.dirname(target), { recursive: true });
				await fs.promises.writeFile(target, blob.stdout);
			}
		} finally {
			await fs.promises.rm(tmpIndex, { force: true });
		}
		list.repos[0].files = files;
		await this.save(list);
	}
}
