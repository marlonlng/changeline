import { services } from './services';

const intended = new Map<string, unknown>();
const settling = new Map<string, Promise<void>>();
const SETTLE_DELAYS_MS = [100, 400, 1500];

/** A value of the extension's global state, including a write that VS Code has not confirmed yet. */
export function globalValue<T>(key: string, fallback: T): T {
	return intended.has(key) ? ((intended.get(key) as T | undefined) ?? fallback) : services().context.globalState.get<T>(key, fallback);
}

/**
 * Writes a value of the global state so that it sticks: VS Code sends every stored value back to the extension host
 * and replaces its in-memory copy with it, so the echo of an earlier write can undo a newer one that was made in
 * between. The newest value is kept for readers and written again in the background until the store returns it.
 */
export async function setGlobalValue(key: string, value: unknown): Promise<void> {
	const state = services().context.globalState;
	intended.set(key, value);
	await state.update(key, value);
	const wanted = JSON.stringify(value);
	const settle = (async () => {
		for (const delay of SETTLE_DELAYS_MS) {
			await new Promise((r) => setTimeout(r, delay));
			if (intended.get(key) !== value) {
				return;
			}
			if (JSON.stringify(state.get(key)) !== wanted) {
				await state.update(key, value);
			}
		}
		if (intended.get(key) === value) {
			intended.delete(key);
		}
	})();
	settling.set(key, settle);
}

/** Resolves when the last write of a key was confirmed by the store (for tests). */
export function globalValueSettled(key: string): Promise<void> {
	return settling.get(key) ?? Promise.resolve();
}
