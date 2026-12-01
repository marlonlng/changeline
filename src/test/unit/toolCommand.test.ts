import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { toolCommand } from '../../shared/toolCommand';

test('toolCommand fills and quotes the placeholders of an external tool', () => {
	assert.equal(toolCommand('tool $LEFT $RIGHT --title $LEFT_TITLE', { LEFT: '/tmp/a b', RIGHT: "/tmp/it's", LEFT_TITLE: 'HEAD' }, 'linux'), `tool '/tmp/a b' '/tmp/it'\\''s' --title 'HEAD'`);
	assert.equal(toolCommand('merge $BASE $OUTPUT', { BASE: 'C:\\x "y"', OUTPUT: 'o' }, 'win32'), 'merge "C:\\x ""y""" "o"');
});
