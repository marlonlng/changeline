import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { customizedColor, parseJsonc } from '../../shared/themeColors';

test('customizedColor: the block of the active theme wins over the entry for all themes', () => {
	const custom = {
		'changeline.gutterStagedAdded': '#111111',
		'[Default Dark Modern]': { 'changeline.gutterStagedAdded': '#222222' },
		'[Solarized*][Monokai]': { 'changeline.gutterStagedDeleted': '#333333' },
	};
	assert.equal(customizedColor(custom, 'Default Dark Modern', 'changeline.gutterStagedAdded'), '#222222');
	assert.equal(customizedColor(custom, 'Light+', 'changeline.gutterStagedAdded'), '#111111');
	assert.equal(customizedColor(custom, 'Solarized Light', 'changeline.gutterStagedDeleted'), '#333333', 'wildcards');
	assert.equal(customizedColor(custom, 'Monokai', 'changeline.gutterStagedDeleted'), '#333333', 'several themes in one key');
	assert.equal(customizedColor(custom, 'Monokai', 'changeline.gutterStagedModified'), undefined);
	assert.equal(customizedColor(undefined, 'Monokai', 'x'), undefined);
});

test('parseJsonc: comments and trailing commas of color themes', () => {
	const text = '{\n  // line comment\n  "include": "./base.json", /* block */\n  "colors": { "a.b": "#fff", "url": "http://x//y", },\n}\n';
	assert.deepEqual(parseJsonc(text), { include: './base.json', colors: { 'a.b': '#fff', url: 'http://x//y' } });
});
