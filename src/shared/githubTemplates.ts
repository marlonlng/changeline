/** The file name for a name typed in the New GitHub Workflow / Action File dialog: `.yml` added unless it ends in .yml or .yaml. */
export function yamlFileName(name: string): string {
	const n = name.trim();
	return /\.ya?ml$/i.test(n) ? n : `${n}.yml`;
}

/** Why a typed file name cannot be used, or undefined when it can. */
export function yamlFileNameError(name: string): 'empty' | 'path' | undefined {
	const n = name.trim();
	if (!n || /^\.ya?ml$/i.test(n)) {
		return 'empty';
	}
	return /[\\/]/.test(n) ? 'path' : undefined;
}

function title(name: string): string {
	return yamlFileName(name).replace(/\.ya?ml$/i, '');
}

/** The skeleton of a new workflow in .github/workflows (JetBrains' GitHub Workflow file template). */
export function workflowTemplate(name: string): string {
	return [
		`name: ${title(name)}`,
		'',
		'on:',
		'  push:',
		'    branches: [ "main" ]',
		'  pull_request:',
		'    branches: [ "main" ]',
		'',
		'jobs:',
		'  build:',
		'    runs-on: ubuntu-latest',
		'    steps:',
		'      - uses: actions/checkout@v4',
		'      - name: Run a script',
		'        run: echo "Hello, world!"',
		'',
	].join('\n');
}

/** The skeleton of a new composite action in .github/actions (JetBrains' GitHub Action file template). */
export function actionTemplate(name: string): string {
	return [
		`name: '${title(name).replace(/'/g, "''")}'`,
		"description: ''",
		'inputs: {}',
		'outputs: {}',
		'runs:',
		"  using: 'composite'",
		'  steps:',
		'    - name: Run a script',
		'      run: echo "Hello, world!"',
		'      shell: bash',
		'',
	].join('\n');
}
