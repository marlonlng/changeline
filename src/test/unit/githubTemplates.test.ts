import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { actionTemplate, workflowTemplate, yamlFileName, yamlFileNameError } from '../../shared/githubTemplates';

test('GitHub workflow and action files: names and skeletons', () => {
	assert.equal(yamlFileName('build'), 'build.yml');
	assert.equal(yamlFileName(' ci.yaml '), 'ci.yaml');
	assert.equal(yamlFileNameError(''), 'empty');
	assert.equal(yamlFileNameError('.yml'), 'empty');
	assert.equal(yamlFileNameError('a/b'), 'path');
	assert.equal(yamlFileNameError('release'), undefined);
	const workflow = workflowTemplate('ci.yml');
	assert.match(workflow, /^name: ci\n/);
	assert.match(workflow, /\njobs:\n {2}build:\n {4}runs-on: ubuntu-latest\n/);
	assert.match(workflow, /uses: actions\/checkout@v4/);
	const action = actionTemplate("setup's");
	assert.match(action, /^name: 'setup''s'\n/);
	assert.match(action, /\nruns:\n {2}using: 'composite'\n/);
});
