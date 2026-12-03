import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { matchesToolPattern, toolCommand } from '../../shared/toolCommand';

test('toolCommand fills and quotes the placeholders of an external tool', () => {
	assert.equal(toolCommand('tool $LEFT $RIGHT --title $LEFT_TITLE', { LEFT: '/tmp/a b', RIGHT: "/tmp/it's", LEFT_TITLE: 'HEAD' }, 'linux'), `tool '/tmp/a b' '/tmp/it'\\''s' --title 'HEAD'`);
	assert.equal(toolCommand('merge $BASE $OUTPUT', { BASE: 'C:\\x "y"', OUTPUT: 'o' }, 'win32'), 'merge "C:\\x ""y""" "o"');
});

test('matchesToolPattern: wildcards and several patterns', () => {
	assert.ok(matchesToolPattern('logo.PNG', '*.png;*.jpg'));
	assert.ok(matchesToolPattern('a.jpg', '*.png, *.jpg'));
	assert.ok(!matchesToolPattern('a.txt', '*.png;*.jpg'));
	assert.ok(matchesToolPattern('data1.csv', 'data?.csv'));
	assert.ok(!matchesToolPattern('data10.csv', 'data?.csv'));
});
