import '../common/base.css';
import './style.css';
import { render } from 'preact';
import type { DialogSpec, DiffPreviewData } from '../../src/shared/types';
import { DialogForm, DialogSubmitResult, setDialogPreviewRenderer } from '../common/dialog';
import { DiffPreview } from '../common/diffPreview';
import { call, initial } from '../common/rpc';

setDialogPreviewRenderer((props) => <DiffPreview {...props} />);

render(
	<DialogForm
		spec={initial as DialogSpec}
		active
		validate={(values, button) => call<Record<string, string>>('validate', { values, button })}
		submit={(values, button) => call<DialogSubmitResult>('submit', { values, button })}
		preview={(field, value) => call<DiffPreviewData | undefined>('preview', { field, value })}
	/>,
	document.getElementById('app')!,
);
