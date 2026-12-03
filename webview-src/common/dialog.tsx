import './dialog.css';
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { overlayFits, OVERLAY_PADDING } from '../../src/shared/dialogs';
import type { DialogField, DialogSpec, DialogValues, DiffPreviewData } from '../../src/shared/types';
import type { ComponentChildren } from 'preact';
import { Checkbox, Icon, IconButton } from './components';
import { t } from './l10n';
import { call, on, send } from './rpc';

export interface DialogSubmitResult {
	ok?: boolean;
	errors?: Record<string, string>;
}

export type DialogPreview = (field: string, value: string) => Promise<DiffPreviewData | undefined>;

interface DialogFormProps {
	spec: DialogSpec;
	active: boolean;
	validate(values: DialogValues, button: string): Promise<Record<string, string>>;
	submit(values: DialogValues, button: string): Promise<DialogSubmitResult | undefined>;
	/** Loads the diff a `diffPreview` field shows for a row of a checklist. */
	preview?: DialogPreview;
}

type PreviewRenderer = (props: { data?: DiffPreviewData; loading: boolean }) => ComponentChildren;
let previewRenderer: PreviewRenderer | undefined;

/** Lets the dialogs of this webview show `diffPreview` fields (only webviews that bundle the diff renderer register it). */
export function setDialogPreviewRenderer(renderer: PreviewRenderer): void {
	previewRenderer = renderer;
}

/** The diff pane of a dialog: the diff of the checklist row that was clicked last. */
function DialogPreviewPane({ target, load }: { target?: { field: string; value: string }; load?: DialogPreview }) {
	const [data, setData] = useState<DiffPreviewData | undefined>(undefined);
	const [loading, setLoading] = useState(false);
	useEffect(() => {
		let stale = false;
		setData(undefined);
		if (!target || !load) {
			return;
		}
		setLoading(true);
		load(target.field, target.value).then(
			(d) => !stale && (setData(d), setLoading(false)),
			() => !stale && setLoading(false),
		);
		return () => {
			stale = true;
		};
	}, [target?.field, target?.value]);
	return <>{previewRenderer ? previewRenderer({ data, loading }) : null}</>;
}

function defaults(spec: DialogSpec): DialogValues {
	const v: DialogValues = {};
	for (const f of spec.fields) {
		if (f.type === 'label' || f.type === 'diffPreview') {
			continue;
		}
		if (f.type === 'checkbox') {
			v[f.id] = f.value === true;
		} else if (f.type === 'checklist') {
			v[f.id] = Array.isArray(f.value) ? f.value : (f.options ?? []).map((o) => o.value);
		} else {
			v[f.id] = (f.value as string) ?? (f.type === 'select' || f.type === 'radio' ? f.options?.[0]?.value ?? '' : '');
		}
	}
	return v;
}

/** The form of a dialog: fields, local and remote validation, Escape / Enter, buttons. */
export function DialogForm({ spec, active, validate, submit: send, preview }: DialogFormProps) {
	const [values, setValues] = useState<DialogValues>(defaults(spec));
	const [errors, setErrors] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);
	const [collapsed, setCollapsed] = useState<Record<string, string[]>>({});
	const [focusedRow, setFocusedRow] = useState<{ field: string; value: string } | undefined>(undefined);
	const firstList = spec.fields.find((f) => f.type === 'checklist' && visible(f, values) && f.options?.length);
	const previewTarget = focusedRow && spec.fields.some((f) => f.id === focusedRow.field && visible(f, values)) ? focusedRow : firstList ? { field: firstList.id, value: firstList.options![0].value } : undefined;
	const root = useRef<HTMLDivElement | null>(null);
	const firstInput = useRef<HTMLElement | null>(null);

	useEffect(() => {
		if (spec.liveValidation) {
			validate(values, 'ok').then((remote) => setErrors(Object.fromEntries(Object.entries(remote).filter(([k]) => k.startsWith('hint:')))));
		}
	}, []);

	useEffect(() => {
		if (!active) {
			return;
		}
		setTimeout(() => {
			const focus = root.current?.querySelector('[data-focus="1"]') as HTMLElement | null;
			(focus ?? firstInput.current)?.focus();
			if (focus instanceof HTMLInputElement) {
				focus.select();
			}
		}, 50);
	}, [active]);

	const localErrors = (v: DialogValues) => {
		const e: Record<string, string> = {};
		for (const f of spec.fields) {
			if (!visible(f, v)) {
				continue;
			}
			const val = v[f.id];
			if (f.required && (val === '' || val === undefined || (Array.isArray(val) && !val.length))) {
				e[f.id] = t('{0} is required', (f.label ?? t('Value')).replace(/:$/, ''));
			} else if (f.pattern && typeof val === 'string' && val && !new RegExp(f.pattern).test(val)) {
				e[f.id] = f.patternMessage ?? t('Invalid value');
			}
		}
		return e;
	};

	const set = (id: string, value: string | boolean | string[]) => {
		const next = { ...values, [id]: value };
		setValues(next);
		const local = localErrors(next);
		if (spec.liveValidation) {
			validate(next, 'ok').then((remote) => setErrors({ ...local, ...remote }));
		} else {
			setErrors(Object.fromEntries(Object.entries(errors).filter(([k]) => k !== id).concat(Object.entries(local).filter(([k]) => k === id))));
		}
	};

	const submit = async (button: string) => {
		if (button !== 'cancel') {
			const local = localErrors(values);
			if (Object.keys(local).length) {
				setErrors(local);
				return;
			}
		}
		setBusy(true);
		try {
			const res = await send(values, button);
			if (res?.errors) {
				setErrors(res.errors);
			}
		} finally {
			setBusy(false);
		}
	};

	const onKeyDown = (e: KeyboardEvent) => {
		const shortcut = (spec.extraButtons ?? []).find((b) => b.key && matchesKey(b.key, e));
		if (shortcut) {
			e.preventDefault();
			void submit(shortcut.id);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			void submit('cancel');
		} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !(e.target instanceof HTMLTextAreaElement))) {
			if (e.target instanceof HTMLButtonElement) {
				return;
			}
			e.preventDefault();
			void submit('ok');
		}
	};

	const hasErrors = Object.keys(errors).some((k) => !k.startsWith('hint:'));

	return (
		<div class="jg-dialog" ref={root} role="dialog" aria-label={spec.title} onKeyDown={onKeyDown as any} style={{ maxWidth: `${spec.width ?? 620}px` }}>
			<h2>{spec.title}</h2>
			{spec.description && <p class="description">{spec.description}</p>}
			<div class="fields">
				{spec.fields.map((f) => {
					if (!visible(f, values)) {
						return null;
					}
					const err = errors[f.id];
					const refFirst = (el: HTMLElement | null) => {
						if (el && !firstInput.current) {
							firstInput.current = el;
						}
					};
					switch (f.type) {
						case 'label':
							return <div class={`label-field${f.monospace ? ' jg-code' : ''}`}>{f.label}</div>;
						case 'diffPreview':
							return (
								<div class="field dialog-preview">
									<DialogPreviewPane target={previewTarget} load={preview} />
								</div>
							);
						case 'checkbox':
							return (
								<div class="field check">
									<Checkbox checked={values[f.id] === true} onChange={(v) => set(f.id, v)} label={f.label} />
									{f.description && <div class="hint">{f.description}</div>}
								</div>
							);
						case 'radio':
							return (
								<div class="field">
									{f.label && <div class="field-label">{f.label}</div>}
									<div class="radios">
										{(f.options ?? []).map((o) => (
											<label class="radio">
												<input type="radio" name={f.id} checked={values[f.id] === o.value} onChange={() => set(f.id, o.value)} />
												<span>
													<strong>{o.label}</strong>
													{o.description && <span class="hint"> {o.description}</span>}
												</span>
											</label>
										))}
									</div>
								</div>
							);
						case 'select':
							return (
								<div class="field row">
									{f.label && <label class="field-label">{f.label}</label>}
									<select ref={refFirst as any} data-focus={f.focus ? '1' : undefined} value={values[f.id] as string} onChange={(e) => set(f.id, (e.target as HTMLSelectElement).value)}>
										{(f.options ?? []).map((o) => (
											<option value={o.value}>{o.label}</option>
										))}
									</select>
									{f.description && <div class="hint">{f.description}</div>}
								</div>
							);
						case 'checklist': {
							const sel = new Set(values[f.id] as string[]);
							const all = (f.options ?? []).map((o) => o.value);
							const groups = [...new Set((f.options ?? []).filter((o) => o.group !== undefined).map((o) => o.group!))];
							const closed = new Set(collapsed[f.id] ?? []);
							const toggleGroup = (g: string) => setCollapsed({ ...collapsed, [f.id]: closed.has(g) ? [...closed].filter((x) => x !== g) : [...closed, g] });
							const summary = checklistSummary(f, sel);
							return (
								<div class="field">
									{f.label && (
										<div class="field-label checklist-head">
											<Checkbox
												checked={sel.size === all.length}
												indeterminate={sel.size > 0 && sel.size < all.length}
												onChange={(v) => set(f.id, v ? all : [])}
												label={f.label}
											/>
											{groups.length > 0 && (
												<span class="checklist-tools">
													<IconButton icon="expand-all" title={t('Expand All')} onClick={() => setCollapsed({ ...collapsed, [f.id]: [] })} />
													<IconButton icon="collapse-all" title={t('Collapse All')} onClick={() => setCollapsed({ ...collapsed, [f.id]: groups })} />
												</span>
											)}
										</div>
									)}
									<div class="checklist">
										{(f.options ?? []).map((o, i, list) => (
											<>
												{o.group !== undefined && o.group !== list[i - 1]?.group && (
													<div class="jg-row checklist-group">
														<IconButton icon={closed.has(o.group) ? 'chevron-right' : 'chevron-down'} className="twistie" title={closed.has(o.group) ? t('Expand') : t('Collapse')} onClick={() => toggleGroup(o.group!)} />
														<Checkbox
															checked={list.filter((x) => x.group === o.group).every((x) => sel.has(x.value))}
															indeterminate={list.some((x) => x.group === o.group && sel.has(x.value)) && !list.filter((x) => x.group === o.group).every((x) => sel.has(x.value))}
															onChange={(v) => {
																const n = new Set(sel);
																for (const x of list.filter((y) => y.group === o.group)) {
																	if (v) {
																		n.add(x.value);
																	} else {
																		n.delete(x.value);
																	}
																}
																set(f.id, all.filter((x) => n.has(x)));
															}}
															label={
																<span>
																	<Icon name="folder" /> {o.group || '/'}
																</span>
															}
														/>
													</div>
												)}
											{!(o.group !== undefined && closed.has(o.group)) && (
											<div
												class={`jg-row${o.group !== undefined ? ' in-group' : ''}${previewTarget?.field === f.id && previewTarget.value === o.value && spec.fields.some((x) => x.type === 'diffPreview') ? ' focused' : ''}`}
												data-value={o.value}
												onClick={() => setFocusedRow({ field: f.id, value: o.value })}
												onFocusIn={() => setFocusedRow({ field: f.id, value: o.value })}
											>
												<Checkbox
													checked={sel.has(o.value)}
													onChange={(v) => {
														const n = new Set(sel);
														if (v) {
															n.add(o.value);
														} else {
															n.delete(o.value);
														}
														set(f.id, all.filter((x) => n.has(x)));
													}}
													label={
														<span>
															{o.label} {o.description && <span class="jg-muted">{o.description}</span>}
														</span>
													}
												/>
											</div>
											)}
											</>
										))}
									</div>
									{summary && <div class="checklist-summary jg-muted">{summary}</div>}
									{err && <div class="error">{err}</div>}
								</div>
							);
						}
						case 'textarea':
							return (
								<div class="field">
									{f.label && <label class="field-label">{f.label}</label>}
									<textarea
										ref={refFirst as any}
										data-focus={f.focus ? '1' : undefined}
										class={f.monospace ? 'jg-code' : ''}
										rows={f.rows ?? 6}
										placeholder={f.placeholder}
										value={values[f.id] as string}
										onInput={(e) => set(f.id, (e.target as HTMLTextAreaElement).value)}
									/>
									{f.description && <div class="hint">{f.description}</div>}
									{err && <div class="error">{err}</div>}
								</div>
							);
						default:
							return (
								<div class="field row">
									{f.label && <label class="field-label">{f.label}</label>}
									<input
										ref={refFirst as any}
										data-focus={f.focus ? '1' : undefined}
										type="text"
										class={`${f.monospace ? 'jg-code' : ''}${err ? ' invalid' : ''}`}
										placeholder={f.placeholder}
										value={values[f.id] as string}
										list={f.type === 'combo' ? `dl-${f.id}` : undefined}
										onInput={(e) => set(f.id, (e.target as HTMLInputElement).value)}
									/>
									{f.type === 'combo' && (
										<datalist id={`dl-${f.id}`}>
											{(f.options ?? []).map((o) => (
												<option value={o.value}>{o.label !== o.value ? o.label : undefined}</option>
											))}
										</datalist>
									)}
									{f.description && <div class="hint">{f.description}</div>}
									{errors[`hint:${f.id}`] && <div class="hint live-hint">{errors[`hint:${f.id}`]}</div>}
									{err && <div class="error">{err}</div>}
								</div>
							);
					}
				})}
			</div>
			<div class="buttons">
				{(spec.extraButtons ?? []).map((b) => (
					<button class="jg-btn" disabled={busy} title={b.key} onClick={() => submit(b.id)}>
						{b.label}
					</button>
				))}
				<span class="spacer" />
				<button class="jg-btn" disabled={busy} onClick={() => submit('cancel')}>
					{spec.cancelLabel ?? t('Cancel')}
				</button>
				<button class="jg-btn primary" disabled={busy || hasErrors} onClick={() => submit('ok')}>
					{spec.okLabel ?? t('OK')}
				</button>
			</div>
		</div>
	);
}

const STATUS_ORDER = ['M', 'A', 'D', 'R', 'C', '?', 'U'];

function statusWords(kind: string, n: number): string {
	switch (kind) {
		case 'A':
			return t('{0} added', n);
		case 'D':
			return t('{0} deleted', n);
		case 'R':
			return t('{0} renamed', n);
		case 'C':
			return t('{0} copied', n);
		case '?':
			return t('{0} unversioned', n);
		case 'U':
			return t('{0} conflicted', n);
		default:
			return t('{0} modified', n);
	}
}

/** JetBrains' summary below a changes tree: how many files are checked, by kind of change. */
function checklistSummary(f: DialogField, sel: Set<string>): string | undefined {
	const options = f.options ?? [];
	if (!options.some((o) => o.status)) {
		return undefined;
	}
	const counts = new Map<string, number>();
	for (const o of options) {
		if (sel.has(o.value) && o.status) {
			const kind = STATUS_ORDER.includes(o.status) ? o.status : 'M';
			counts.set(kind, (counts.get(kind) ?? 0) + 1);
		}
	}
	const parts = STATUS_ORDER.filter((k) => counts.has(k)).map((k) => statusWords(k, counts.get(k)!));
	return t('{0} of {1} files selected', sel.size, options.length) + (parts.length ? `: ${parts.join(', ')}` : '');
}

/** Whether a key event matches a shortcut such as Ctrl+F5 (Ctrl also matches Cmd). */
function matchesKey(shortcut: string, e: KeyboardEvent): boolean {
	const parts = shortcut.split('+');
	const key = parts.pop()!;
	const mods = new Set(parts.map((x) => x.toLowerCase()));
	return e.key.toLowerCase() === key.toLowerCase() && (e.ctrlKey || e.metaKey) === mods.has('ctrl') && e.altKey === mods.has('alt') && e.shiftKey === mods.has('shift');
}

function visible(f: DialogField, v: DialogValues): boolean {
	if (!f.visibleWhen) {
		return true;
	}
	const neg = f.visibleWhen.startsWith('!');
	const key = neg ? f.visibleWhen.slice(1) : f.visibleWhen;
	const [id, expected] = key.split('=');
	const val = v[id];
	const on = expected !== undefined ? val === expected : val === true;
	return neg ? !on : on;
}

interface OpenOverlay {
	id: number;
	spec: DialogSpec;
}

/** Dialogs the extension opens in this webview: a modal overlay that first checks that it fits. */
function DialogLayer() {
	const [open, setOpen] = useState<OpenOverlay | undefined>();
	const [shown, setShown] = useState(false);
	const layer = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const offOpen = on<OpenOverlay>('dialog.open', (d) => {
			setShown(false);
			setOpen(d);
		});
		const offClose = on<{ id: number }>('dialog.close', (d) => setOpen((o) => (o?.id === d.id ? undefined : o)));
		return () => {
			offOpen();
			offClose();
		};
	}, []);

	useLayoutEffect(() => {
		if (!open || shown) {
			return;
		}
		const box = layer.current?.querySelector('.jg-dialog') as HTMLElement | null;
		const dialogHeight = box?.offsetHeight ?? 0;
		const fits = !!box && overlayFits({ width: window.innerWidth, height: window.innerHeight }, dialogHeight);
		void call('dialog.shown', { id: open.id, fits, width: window.innerWidth, height: window.innerHeight, dialogHeight });
		if (fits) {
			setShown(true);
		} else {
			setOpen(undefined);
		}
	}, [open, shown]);

	if (!open) {
		return null;
	}
	const id = open.id;
	return (
		<div class={`jg-dialog-overlay${shown ? '' : ' measuring'}`} ref={layer} style={{ padding: `${OVERLAY_PADDING}px` }} onKeyDown={(e) => e.stopPropagation()}>
			<DialogForm
				key={id}
				spec={open.spec}
				active={shown}
				validate={(values, button) => call<Record<string, string>>('dialog.validate', { id, values, button })}
				submit={(values, button) => call<DialogSubmitResult>('dialog.submit', { id, values, button })}
				preview={(field, value) => call<DiffPreviewData | undefined>('dialog.preview', { id, field, value })}
			/>
		</div>
	);
}

/** Lets the extension show dialogs as an overlay in this webview. */
export function mountDialogLayer(): void {
	const container = document.createElement('div');
	document.body.appendChild(container);
	render(<DialogLayer />, container);
	send('dialog.ready');
}
