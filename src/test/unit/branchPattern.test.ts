import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { credentialArgs } from '../../git/gitCli';
import { isProtectedBranch, matchBranch } from '../../shared/branchPattern';

test('protected branches: regular expressions for the whole name', () => {
	assert.equal(matchBranch('release-\\d+', 'release-12'), true);
	assert.equal(matchBranch('release-\\d+', 'release-x'), false);
	assert.equal(matchBranch('release-\\d+', 'my-release-12'), false, 'the expression matches the whole name');
	assert.equal(matchBranch('(main|master)', 'master'), true);
	assert.equal(matchBranch('hotfix/.+', 'hotfix/login'), true);
	assert.equal(matchBranch('main', 'main2'), false);
});

test('protected branches: * wildcards as fallback, invalid expressions do not throw', () => {
	assert.equal(matchBranch('release/*', 'release/1.0'), true);
	assert.equal(matchBranch('release-*', 'release-1'), true, 'a wildcard where the regular expression would not match');
	assert.equal(matchBranch('*', 'anything'), true);
	assert.equal(matchBranch('feature[', 'feature['), true, 'an invalid expression still matches as wildcard text');
	assert.equal(matchBranch('feature[', 'featurex'), false);
	assert.equal(matchBranch('v1.0', 'v1.0'), true);
	assert.equal(matchBranch('  ', 'main'), false, 'blank entries are ignored');
	assert.equal(isProtectedBranch(['main', 'release-\\d+'], 'release-3'), true);
	assert.equal(isProtectedBranch(['main', 'release-\\d+'], 'feature'), false);
});

test('Use credential helper off: remote commands run without git credential helpers', () => {
	assert.deepEqual(credentialArgs(['fetch', 'origin'], true), ['fetch', 'origin'], 'unchanged with the helpers on');
	assert.deepEqual(credentialArgs(['fetch', 'origin'], false), ['-c', 'credential.helper=', 'fetch', 'origin']);
	for (const cmd of ['pull', 'push', 'ls-remote', 'clone', 'submodule']) {
		assert.deepEqual(credentialArgs([cmd], false).slice(0, 2), ['-c', 'credential.helper='], cmd);
	}
	assert.deepEqual(credentialArgs(['-c', 'protocol.file.allow=always', 'submodule', 'add'], false), ['-c', 'credential.helper=', '-c', 'protocol.file.allow=always', 'submodule', 'add'], 'after leading -c options');
	assert.deepEqual(credentialArgs(['status'], false), ['status'], 'local commands are unchanged');
	assert.deepEqual(credentialArgs(['log', 'push'], false), ['log', 'push'], 'only the command itself counts');
});
