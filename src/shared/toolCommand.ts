/** Fills the placeholders of an external tool command; each value is quoted for the shell. */
export function toolCommand(template: string, values: Record<string, string>, platform: string): string {
	const quote = (s: string) => (platform === 'win32' ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`);
	return template.replace(/\$(LEFT_TITLE|RIGHT_TITLE|BASE_TITLE|LEFT|RIGHT|BASE|OUTPUT)\b/g, (_m, key: string) => (values[key] !== undefined ? quote(values[key]) : ''));
}

/** Whether a file name matches the file pattern of a tool: wildcards `*` and `?`, several patterns separated by `;` or `,`. */
export function matchesToolPattern(fileName: string, pattern: string): boolean {
	return pattern
		.split(/[;,]/)
		.map((p) => p.trim())
		.filter(Boolean)
		.some((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(fileName));
}
