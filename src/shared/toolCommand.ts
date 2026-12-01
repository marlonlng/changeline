/** Fills the placeholders of an external tool command; each value is quoted for the shell. */
export function toolCommand(template: string, values: Record<string, string>, platform: string): string {
	const quote = (s: string) => (platform === 'win32' ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`);
	return template.replace(/\$(LEFT|RIGHT|BASE|OUTPUT|LEFT_TITLE|RIGHT_TITLE)\b/g, (_m, key: string) => (values[key] !== undefined ? quote(values[key]) : ''));
}
