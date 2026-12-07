import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { addBlankLine, completeWord, inspectionSeverities, wordAt, wrapBody, wrapTyping } from '../../shared/commitMessage';
import { hostingIssueRules, jiraRule, linkIssues, previewIssueRule, youTrackRule } from '../../shared/issueLinks';

test('wrapTyping: breaks a body line at its last space before the margin, never the subject', () => {
	const text = 'Subject\n\nThis body line gets longer than ten';
	const r = wrapTyping(text, text.length, 20);
	assert.deepEqual(r, { text: 'Subject\n\nThis body line gets\nlonger than ten', caret: text.length });
	assert.equal(wrapTyping('A very long subject line that keeps going', 40, 10), undefined);
	assert.equal(wrapTyping('S\n\nshort', 8, 20), undefined);
	assert.equal(wrapTyping('S\n\nnospacesatalluntiltheend', 25, 10), undefined);
});

test('wordAt and completeWord: file names complete by basename first', () => {
	assert.deepEqual(wordAt('Fix Login', 9), { start: 4, word: 'Login' });
	assert.deepEqual(wordAt('see src/a.ts', 12), { start: 4, word: 'src/a.ts' });
	const files = ['Classes/Controller/LoginController.php', 'LoginController.php', 'Tests/LoginTest.php', 'logs/app.log'];
	assert.deepEqual(completeWord('Login', files), ['LoginController.php', 'Tests/LoginTest.php', 'Classes/Controller/LoginController.php']);
	assert.deepEqual(completeWord('Classes/C', files), ['Classes/Controller/LoginController.php']);
	assert.deepEqual(completeWord('LoginController.php', ['LoginController.php']), []);
});

test('linkIssues: issue references become links, overlapping rules keep the first match', () => {
	const rules = [{ pattern: '[A-Z]+-\\d+', link: 'https://jira.example/browse/$0' }, ...hostingIssueRules('github', 'https://github.com/acme/site/')];
	assert.deepEqual(linkIssues('Fixes ABC-12 and #7, not a#8', rules), [
		{ text: 'Fixes ' },
		{ text: 'ABC-12', url: 'https://jira.example/browse/ABC-12' },
		{ text: ' and ' },
		{ text: '#7', url: 'https://github.com/acme/site/issues/7' },
		{ text: ', not a#8' },
	]);
	assert.deepEqual(linkIssues('!3 and #4', hostingIssueRules('gitlab', 'https://gitlab.com/g/p')).filter((p) => p.url).map((p) => p.url), ['https://gitlab.com/g/p/-/merge_requests/3', 'https://gitlab.com/g/p/-/issues/4']);
	assert.deepEqual(linkIssues('plain', [{ pattern: '(', link: 'x' }]), [{ text: 'plain' }]);
});

test('wrapBody wraps long body lines at word boundaries and keeps list indents', () => {
	const msg = 'Subject\n\nThis body line is clearly longer than twenty characters\n- a bullet that is also far too long';
	assert.equal(wrapBody(msg, 20), 'Subject\n\nThis body line is\nclearly longer than\ntwenty characters\n- a bullet that is\n  also far too long');
});

test('addBlankLine inserts the blank line after the subject', () => {
	assert.equal(addBlankLine('Subject\nbody'), 'Subject\n\nbody');
	assert.equal(addBlankLine('Subject\n\nbody'), 'Subject\n\nbody');
});

test('JIRA and YouTrack patterns and the preview of an issue navigation link', () => {
	const jira = jiraRule('https://jira.example.com/ ');
	assert.deepEqual(linkIssues('Fix PROJ-12 now', [jira]).filter((p) => p.url), [{ text: 'PROJ-12', url: 'https://jira.example.com/browse/PROJ-12' }]);
	const yt = youTrackRule('https://yt.example.com//');
	assert.deepEqual(linkIssues('see X-1', [yt]).filter((p) => p.url), [{ text: 'X-1', url: 'https://yt.example.com/issue/X-1' }]);
	assert.deepEqual(previewIssueRule('BUG1 and BUG22', { pattern: 'BUG(\\d+)', link: 'https://b/$1' }), [
		{ text: 'BUG1', url: 'https://b/1' },
		{ text: 'BUG22', url: 'https://b/22' },
	]);
	assert.deepEqual(previewIssueRule('nothing', { pattern: 'BUG\\d+', link: 'x' }), []);
	assert.equal(previewIssueRule('x', { pattern: '(', link: 'x' }), undefined, 'an invalid pattern');
});

test('inspectionSeverities: Warning by default, the JetBrains severities per inspection, invalid values fall back', () => {
	assert.deepEqual(inspectionSeverities(undefined), { subjectLength: 'warning', blankLine: 'warning', bodyLineLength: 'warning' });
	assert.deepEqual(inspectionSeverities({ subjectLength: 'error', blankLine: 'weakWarning', bodyLineLength: 'loud' }), { subjectLength: 'error', blankLine: 'weakWarning', bodyLineLength: 'warning' });
	assert.equal(inspectionSeverities({ bodyLineLength: 'info' }).bodyLineLength, 'info');
});
