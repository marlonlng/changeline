import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { customizedColor, parseJsonc } from './shared/themeColors';

export interface ColorDefaults {
	dark: string;
	light: string;
}

const themeFiles = new Map<string, Promise<Record<string, string>>>();

async function readThemeColors(file: string, depth = 0): Promise<Record<string, string>> {
	try {
		const json = parseJsonc(await fs.promises.readFile(file, 'utf8')) as { include?: string; colors?: Record<string, string> };
		const base = json.include && depth < 5 ? await readThemeColors(path.join(path.dirname(file), json.include), depth + 1) : {};
		return { ...base, ...(json.colors ?? {}) };
	} catch {
		return {};
	}
}

/** The `colors` of the active color theme, read from the theme file of the extension that contributes it. */
function activeThemeColors(themeName: string): Promise<Record<string, string>> {
	let colors = themeFiles.get(themeName);
	if (!colors) {
		const ext = vscode.extensions.all.find((e) => (e.packageJSON?.contributes?.themes as { id?: string; label?: string }[] | undefined)?.some((t) => t.id === themeName || t.label === themeName));
		const theme = (ext?.packageJSON.contributes.themes as { id?: string; label?: string; path: string }[] | undefined)?.find((t) => t.id === themeName || t.label === themeName);
		colors = ext && theme ? readThemeColors(path.join(ext.extensionPath, theme.path)) : Promise.resolve({});
		themeFiles.set(themeName, colors);
	}
	return colors;
}

/**
 * The value of a contributed color where a ThemeColor cannot be used (gutter icons are images): the user's
 * `workbench.colorCustomizations`, else the active color theme, else the default of the contribution.
 */
export async function resolveColor(id: string, defaults: ColorDefaults): Promise<string> {
	const themeName = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme', '');
	const customized = customizedColor(vscode.workspace.getConfiguration('workbench').get('colorCustomizations'), themeName, id);
	if (customized) {
		return customized;
	}
	const fromTheme = themeName ? (await activeThemeColors(themeName))[id] : undefined;
	if (fromTheme) {
		return fromTheme;
	}
	const kind = vscode.window.activeColorTheme.kind;
	return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight ? defaults.light : defaults.dark;
}

/** Whether a configuration change can change the value of contributed colors. */
export function affectsColors(e: vscode.ConfigurationChangeEvent): boolean {
	return e.affectsConfiguration('workbench.colorCustomizations') || e.affectsConfiguration('workbench.colorTheme');
}
