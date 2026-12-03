/** Parses JSON with comments and trailing commas, the format of color themes and settings. */
export function parseJsonc(text: string): unknown {
	let out = '';
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === '"') {
			let j = i + 1;
			while (j < text.length && text[j] !== '"') {
				j += text[j] === '\\' ? 2 : 1;
			}
			out += text.slice(i, j + 1);
			i = j + 1;
		} else if (c === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\n') {
				i++;
			}
		} else if (c === '/' && text[i + 1] === '*') {
			const end = text.indexOf('*/', i + 2);
			i = end < 0 ? text.length : end + 2;
		} else {
			out += c;
			i++;
		}
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** Whether a `[…]` key of workbench.colorCustomizations (several `[A][B]`, `*` wildcards) names the theme. */
function selectsTheme(key: string, themeName: string): boolean {
	const names = [...key.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim());
	return names.some((n) => new RegExp(`^${n.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i').test(themeName));
}

/**
 * The value `workbench.colorCustomizations` gives a color: the entry in a block of the active theme wins over the
 * entry for all themes. Undefined when the color is not customized.
 */
export function customizedColor(customizations: unknown, themeName: string, id: string): string | undefined {
	if (!customizations || typeof customizations !== 'object') {
		return undefined;
	}
	const all = customizations as Record<string, unknown>;
	for (const [key, block] of Object.entries(all)) {
		if (key.startsWith('[') && block && typeof block === 'object' && selectsTheme(key, themeName)) {
			const value = (block as Record<string, unknown>)[id];
			if (typeof value === 'string' && value) {
				return value;
			}
		}
	}
	const value = all[id];
	return typeof value === 'string' && value ? value : undefined;
}
