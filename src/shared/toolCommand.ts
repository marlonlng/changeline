/** Fills the placeholders of an external tool command; each value is quoted for the shell. */
export function toolCommand(template: string, values: Record<string, string>, platform: string): string {
	const quote = (s: string) => (platform === 'win32' ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`);
	return template.replace(/\$(LEFT_TITLE|RIGHT_TITLE|BASE_TITLE|LEFT|RIGHT|BASE|OUTPUT)\b/g, (_m, key: string) => (values[key] !== undefined ? quote(values[key]) : ''));
}

/**
 * Query of a `vscode://…/diff` or `…/merge` link. VS Code decodes the query of a link once before the URI handler gets
 * it, so the values are encoded twice: a path with `&`, `+`, `%` or `#` arrives intact.
 */
export function toolQuery(params: Record<string, string | undefined>): string {
	return Object.entries(params)
		.filter((e): e is [string, string] => e[1] !== undefined)
		.map(([k, v]) => `${k}=${encodeURIComponent(encodeURIComponent(v))}`)
		.join('&');
}

/**
 * Reads the query of a tool link as the URI handler gets it (decoded once): `&` separates the parameters and each value
 * is decoded once more. Values of links written by hand (plain paths) stay as they are; a `+` is never a space.
 */
export function parseToolQuery(query: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const part of query.split('&')) {
		const i = part.indexOf('=');
		if (i <= 0) {
			continue;
		}
		const raw = part.slice(i + 1);
		let value = raw;
		try {
			value = decodeURIComponent(raw);
		} catch {
			value = raw;
		}
		out[part.slice(0, i)] = value;
	}
	return out;
}

/**
 * The command-line launchers `changeline-diff` and `changeline-merge` (JetBrains' `idea diff` / `idea merge`): they
 * encode the absolute paths into a link for the VS Code CLI and wait until the diff is closed or the merge is applied
 * (exit code 0) or cancelled (1), so Git can trust the exit code. On Windows `.cmd` files run a PowerShell script.
 */
export function launcherScripts(cli: string, linkBase: string, platform: string): Record<string, string> {
	const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
	const sh = (kind: 'diff' | 'merge') =>
		[
			'#!/bin/sh',
			`enc() { printf '%s' "$1" | od -An -tx1 -v | tr -d ' \\n' | sed 's/../%25&/g'; }`,
			'abs() { case "$1" in /*) printf \'%s\' "$1" ;; *) printf \'%s/%s\' "$PWD" "$1" ;; esac; }',
			'done="${TMPDIR:-/tmp}/changeline-$$-done"',
			'rm -f "$done"',
			`url=${q(`${linkBase}/${kind}?`)}"done=$(enc "$done")"`,
			...(kind === 'diff'
				? ['[ $# -ge 1 ] && url="$url&left=$(enc "$(abs "$1")")"', '[ $# -ge 2 ] && url="$url&right=$(enc "$(abs "$2")")"', '[ $# -ge 3 ] && url="$url&third=$(enc "$(abs "$3")")"']
				: [
						'[ $# -ge 3 ] || { echo "usage: changeline-merge <local> <remote> [<base>] <output>" >&2; exit 2; }',
						'url="$url&local=$(enc "$(abs "$1")")&remote=$(enc "$(abs "$2")")"',
						'if [ $# -ge 4 ]; then url="$url&base=$(enc "$(abs "$3")")&output=$(enc "$(abs "$4")")"; else url="$url&output=$(enc "$(abs "$3")")"; fi',
					]),
			`${q(cli)} --open-url "$url" >/dev/null 2>&1 || exit 2`,
			'while [ ! -s "$done" ]; do sleep 0.3; done',
			'code=$(cat "$done")',
			'rm -f "$done"',
			'exit "${code:-1}"',
			'',
		].join('\n');
	const scripts: Record<string, string> = { 'changeline-diff': sh('diff'), 'changeline-merge': sh('merge') };
	if (platform === 'win32') {
		const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
		scripts['changeline-tool.ps1'] = [
			'param([string]$Kind)',
			'function Enc([string]$s) { [uri]::EscapeDataString([uri]::EscapeDataString($s)) }',
			'function Abs([string]$p) { [System.IO.Path]::GetFullPath([System.IO.Path]::Combine((Get-Location).Path, $p)) }',
			'$rest = @($args)',
			'$done = Join-Path ([System.IO.Path]::GetTempPath()) ("changeline-" + [guid]::NewGuid() + "-done")',
			'$q = "done=" + (Enc $done)',
			'if ($Kind -eq "diff") {',
			'  $names = @("left", "right", "third")',
			'  for ($i = 0; $i -lt [Math]::Min($rest.Count, 3); $i++) { $q += "&" + $names[$i] + "=" + (Enc (Abs $rest[$i])) }',
			'} else {',
			'  if ($rest.Count -lt 3) { [Console]::Error.WriteLine("usage: changeline-merge <local> <remote> [<base>] <output>"); exit 2 }',
			'  $q += "&local=" + (Enc (Abs $rest[0])) + "&remote=" + (Enc (Abs $rest[1]))',
			'  if ($rest.Count -ge 4) { $q += "&base=" + (Enc (Abs $rest[2])) + "&output=" + (Enc (Abs $rest[3])) } else { $q += "&output=" + (Enc (Abs $rest[2])) }',
			'}',
			`$cli = ${ps(cli)}`,
			`$url = ${ps(`${linkBase}/`)} + $Kind + "?" + $q`,
			'if ($env:ComSpec) {',
			`  $psi = New-Object System.Diagnostics.ProcessStartInfo $env:ComSpec, ('/d /s /c ""' + $cli + '" --open-url "' + $url + '""')`,
			'  $psi.UseShellExecute = $false',
			'  $p = [System.Diagnostics.Process]::Start($psi)',
			'  $p.WaitForExit()',
			'  if ($p.ExitCode -ne 0) { exit 2 }',
			'} else {',
			'  & $cli --open-url $url | Out-Null',
			'  if ($LASTEXITCODE -ne 0) { exit 2 }',
			'}',
			'while (-not ((Test-Path $done) -and ((Get-Item $done).Length -gt 0))) { Start-Sleep -Milliseconds 300 }',
			'$code = [int]((Get-Content $done -Raw).Trim())',
			'Remove-Item $done',
			'exit $code',
			'',
		].join('\r\n');
		for (const kind of ['diff', 'merge']) {
			scripts[`changeline-${kind}.cmd`] = ['@echo off', `powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0changeline-tool.ps1" ${kind} %*`, 'exit /b %ERRORLEVEL%', ''].join('\r\n');
		}
	}
	return scripts;
}

/** The global Git settings that make the launchers Git's diff and merge tool (`git difftool`, `git mergetool`). */
export function gitToolConfig(launcherDir: string, platform: string): [string, string][] {
	const bin = (name: string) => `"${`${launcherDir.replace(/\\/g, '/')}/${name}${platform === 'win32' ? '.cmd' : ''}`}"`;
	return [
		['diff.tool', 'changeline'],
		['merge.tool', 'changeline'],
		['difftool.changeline.cmd', `${bin('changeline-diff')} "$LOCAL" "$REMOTE"`],
		['mergetool.changeline.cmd', `${bin('changeline-merge')} "$LOCAL" "$REMOTE" "$BASE" "$MERGED"`],
		['mergetool.changeline.trustExitCode', 'true'],
	];
}

/** Whether a file name matches the file pattern of a tool: wildcards `*` and `?`, several patterns separated by `;` or `,`. */
export function matchesToolPattern(fileName: string, pattern: string): boolean {
	return pattern
		.split(/[;,]/)
		.map((p) => p.trim())
		.filter(Boolean)
		.some((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(fileName));
}
