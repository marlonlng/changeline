import * as path from 'path';
import * as vscode from 'vscode';
import { actionTemplate, workflowTemplate, yamlFileName, yamlFileNameError } from '../shared/githubTemplates';

/**
 * JetBrains' New › GitHub Workflow / GitHub Action in the .github/workflows and .github/actions folders: asks for the
 * file name, writes the YAML skeleton and opens it.
 */
export async function newGitHubYamlFile(kind: 'workflow' | 'action', folder?: vscode.Uri): Promise<vscode.Uri | undefined> {
	const dir = folder?.scheme === 'file' ? folder : vscode.workspace.workspaceFolders?.[0] && vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, '.github', kind === 'workflow' ? 'workflows' : 'actions');
	if (!dir) {
		return undefined;
	}
	const name = await vscode.window.showInputBox({
		title: kind === 'workflow' ? vscode.l10n.t('New GitHub Workflow File') : vscode.l10n.t('New GitHub Action File'),
		prompt: vscode.l10n.t('File name'),
		ignoreFocusOut: true,
		validateInput: (value) => {
			const error = yamlFileNameError(value);
			return error === 'empty' ? vscode.l10n.t('Enter a file name') : error === 'path' ? vscode.l10n.t('The name must not contain a path') : undefined;
		},
	});
	if (name === undefined || yamlFileNameError(name)) {
		return undefined;
	}
	const file = vscode.Uri.file(path.join(dir.fsPath, yamlFileName(name)));
	if (await vscode.workspace.fs.stat(file).then(() => true, () => false)) {
		void vscode.window.showErrorMessage(vscode.l10n.t('{0} already exists.', path.basename(file.fsPath)));
		return undefined;
	}
	await vscode.workspace.fs.createDirectory(dir);
	await vscode.workspace.fs.writeFile(file, Buffer.from(kind === 'workflow' ? workflowTemplate(name) : actionTemplate(name), 'utf8'));
	await vscode.window.showTextDocument(file, { preview: false });
	return file;
}
