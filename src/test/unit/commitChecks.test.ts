import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { messageInspections, messageProblems } from '../../shared/commitMessage';
import { commentStyle, inScope, renderNotice, updateCopyright } from '../../shared/copyright';
import { changedDependencies, manifestEcosystem, parseDependencies } from '../../shared/dependencies';

test('messageProblems: each inspection can be turned off on its own', () => {
	const all = messageInspections(undefined);
	const message = `${'s'.repeat(80)}\nno blank line\n${'b'.repeat(30)}`;
	assert.deepEqual(messageProblems(message, all, 72, 20).map((p) => p.kind), ['subjectLength', 'blankLine', 'bodyLineLength']);
	assert.deepEqual(messageProblems(message, { ...all, blankLine: false }, 72, 20).map((p) => p.kind), ['subjectLength', 'bodyLineLength']);
	assert.deepEqual(messageProblems(message, { subjectLength: false, blankLine: true, bodyLineLength: false }, 72, 20).map((p) => p.kind), ['blankLine']);
	assert.deepEqual(messageProblems(message, all, 0, 0).map((p) => p.kind), ['blankLine'], 'a limit of 0 turns its inspection off');
	assert.deepEqual(messageProblems('Subject\n\nbody', all, 72, 72), []);
	assert.deepEqual(messageInspections(false), { subjectLength: false, blankLine: false, bodyLineLength: false }, 'the older boolean setting switches all');
	assert.deepEqual(messageInspections({ blankLine: false }), { subjectLength: true, blankLine: false, bodyLineLength: true });
	assert.deepEqual(messageProblems(message, all, 72, 20)[2], { kind: 'bodyLineLength', line: 3, limit: 20 });
});

test('updateCopyright: adds a notice in the comment syntax of the file, keeps shebang and <?php first', () => {
	assert.equal(updateCopyright('export const a = 1;\n', 'src/a.ts', 'Copyright (c) $year Jane', 2026), '/*\n * Copyright (c) 2026 Jane\n */\n\nexport const a = 1;\n');
	assert.equal(updateCopyright('#!/usr/bin/env python\nprint(1)\n', 'tool.py', 'Copyright $year\nAll rights reserved.', 2026), '#!/usr/bin/env python\n# Copyright 2026\n# All rights reserved.\n\nprint(1)\n');
	assert.equal(updateCopyright('<?php\necho 1;\n', 'index.php', 'Copyright $year', 2026), '<?php\n/*\n * Copyright 2026\n */\n\necho 1;\n');
	assert.equal(updateCopyright('<div></div>\n', 'page.html', 'Copyright $year', 2026), '<!--\n  Copyright 2026\n-->\n\n<div></div>\n');
	assert.equal(updateCopyright('SELECT 1;\r\n', 'q.sql', 'Copyright $year', 2026), '-- Copyright 2026\r\n\r\nSELECT 1;\r\n', 'keeps CRLF');
	assert.equal(updateCopyright('plain\n', 'notes.txt', 'Copyright $year', 2026), 'plain\n', 'no comment syntax known: unchanged');
	assert.equal(updateCopyright('x\n', 'a.ts', '   ', 2026), 'x\n', 'an empty template does nothing');
});

test('updateCopyright: replaces an existing notice, keeps the first year with $years, leaves other comments alone', () => {
	const old = '/*\n * Copyright (c) 2019 Jane\n */\n\nconst a = 1;\n';
	assert.equal(updateCopyright(old, 'a.js', 'Copyright (c) $years Jane', 2026), '/*\n * Copyright (c) 2019-2026 Jane\n */\n\nconst a = 1;\n');
	const current = updateCopyright(old, 'a.js', 'Copyright (c) $years Jane', 2026);
	assert.equal(updateCopyright(current, 'a.js', 'Copyright (c) $years Jane', 2026), current, 'up to date: unchanged');
	assert.equal(updateCopyright('# Copyright 2020 Old Corp\nx = 1\n', 'a.py', 'Copyright $year New', 2026), '# Copyright 2026 New\nx = 1\n');
	assert.equal(updateCopyright('/** Adds numbers. */\nfunction add() {}\n', 'a.ts', 'Copyright $year', 2026), '/*\n * Copyright 2026\n */\n\n/** Adds numbers. */\nfunction add() {}\n', 'a doc comment is not a notice');
	assert.equal(renderNotice('$years', 2026), '2026');
	assert.equal(renderNotice('(c) $years, $today.year', 2026, 'Copyright 2021, 2023'), '(c) 2021-2026, 2026');
	assert.deepEqual(commentStyle('Dockerfile'), { line: '#' });
	assert.equal(commentStyle('README'), undefined);
});

test('inScope: globs with **, *, ? and braces; names without a slash match in every folder', () => {
	assert.equal(inScope('src/a/b.ts', ''), true);
	assert.equal(inScope('src/a/b.ts', 'src/**/*.ts'), true);
	assert.equal(inScope('src/b.ts', 'src/**/*.ts'), true);
	assert.equal(inScope('lib/b.ts', 'src/**/*.ts'), false);
	assert.equal(inScope('deep/x/y.php', '*.{php,js}'), true);
	assert.equal(inScope('deep/x/y.css', '*.{php,js}'), false);
	assert.equal(inScope('a.ts', 'docs/*; *.ts'), true);
	assert.equal(inScope('docs/a.md', 'docs/?.md'), true);
	assert.equal(inScope('docs/ab.md', 'docs/?.md'), false);
});

test('parseDependencies: package.json, requirements*.txt and pyproject.toml', () => {
	assert.equal(manifestEcosystem('web/package.json'), 'npm');
	assert.equal(manifestEcosystem('requirements-dev.txt'), 'PyPI');
	assert.equal(manifestEcosystem('pyproject.toml'), 'PyPI');
	assert.equal(manifestEcosystem('package-lock.json'), undefined);
	const pkg = JSON.stringify({ dependencies: { left: '1.2.3', right: '^2.0.0', local: 'file:../x', gh: 'user/repo', aliased: 'npm:real-pkg@3.1.0' }, devDependencies: { '@scope/tool': '=4.0.0-beta.1' } });
	assert.deepEqual(parseDependencies('package.json', pkg), [
		{ ecosystem: 'npm', name: 'left', version: '1.2.3' },
		{ ecosystem: 'npm', name: 'right', version: undefined },
		{ ecosystem: 'npm', name: 'real-pkg', version: '3.1.0' },
		{ ecosystem: 'npm', name: '@scope/tool', version: '4.0.0-beta.1' },
	]);
	assert.deepEqual(parseDependencies('package.json', '{ broken'), []);
	const req = '# comment\nRequests[socks]==2.31.0\nflask>=2 ; python_version > "3.8"\n-r other.txt\nhttps://example.com/pkg.whl\nzope.interface\n';
	assert.deepEqual(parseDependencies('requirements.txt', req), [
		{ ecosystem: 'PyPI', name: 'requests', version: '2.31.0' },
		{ ecosystem: 'PyPI', name: 'flask', version: undefined },
		{ ecosystem: 'PyPI', name: 'zope-interface', version: undefined },
	]);
	const toml = '[project]\nname = "app"\ndependencies = [\n  "httpx==0.27.0",\n  "rich>=13",\n]\n\n[project.optional-dependencies]\ntest = ["pytest"]\n\n[tool.poetry.dependencies]\npython = "^3.11"\nDjango = "5.0.1"\nlocal = { path = "../local" }\ncelery = { version = "^5", extras = ["redis"] }\n';
	assert.deepEqual(parseDependencies('pyproject.toml', toml), [
		{ ecosystem: 'PyPI', name: 'httpx', version: '0.27.0' },
		{ ecosystem: 'PyPI', name: 'rich', version: undefined },
		{ ecosystem: 'PyPI', name: 'pytest', version: undefined },
		{ ecosystem: 'PyPI', name: 'django', version: '5.0.1' },
		{ ecosystem: 'PyPI', name: 'celery', version: undefined },
	]);
});

test('changedDependencies: only new and changed dependencies are checked', () => {
	const before = parseDependencies('package.json', JSON.stringify({ dependencies: { a: '1.0.0', b: '2.0.0' } }));
	const after = parseDependencies('package.json', JSON.stringify({ dependencies: { a: '1.0.0', b: '2.1.0', c: '^1' } }));
	assert.deepEqual(changedDependencies(before, after), [
		{ ecosystem: 'npm', name: 'b', version: '2.1.0' },
		{ ecosystem: 'npm', name: 'c', version: undefined },
	]);
});
