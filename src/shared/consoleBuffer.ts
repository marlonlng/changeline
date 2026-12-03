/** The last lines written to the Git console, kept so the console can be shared (Create Gist) although VS Code does not let extensions read the Output view. */
export class ConsoleBuffer {
	private lines: string[] = [];

	constructor(private readonly max = 5000) {}

	append(text: string): void {
		this.lines.push(...text.split(/\r?\n/));
		if (this.lines.length > this.max) {
			this.lines = this.lines.slice(this.lines.length - this.max);
		}
	}

	text(): string {
		return this.lines.join('\n');
	}

	get size(): number {
		return this.lines.length;
	}
}
