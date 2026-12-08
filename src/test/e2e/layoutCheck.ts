import { strict as assert } from 'assert';
import type { Webview } from './webview';

/**
 * Expression that checks the controls of a webview (or of the element `scope`): clipped by a container, off screen,
 * covered by another element, overlapping, too small; also cut-off content and truncated text without tooltip.
 * `mark` outlines the findings in red for screenshots.
 */
export const LAYOUT_CHECK = (mark = false, scope = 'body') => `(() => {
	const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
	if (!vw || !vh) return { title: document.title, hidden: true, issues: [] };
	for (const e of document.querySelectorAll('[data-audit]')) { e.style.outline = e.dataset.auditOutline || ''; delete e.dataset.audit; delete e.dataset.auditOutline; }
	const label = (el) => {
		const t = el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
		return el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].slice(0, 3).join('.') : '') + (t ? ' "' + t + '"' : '');
	};
	const where = (el) => { const p = []; for (let a = el.parentElement; a && a !== document.body && p.length < 4; a = a.parentElement) p.unshift(a.tagName.toLowerCase() + (a.classList.length ? '.' + [...a.classList].slice(0, 2).join('.') : '')); return p.join(' > '); };
	const shown = (el) => { for (let a = el; a; a = a.parentElement) { const s = getComputedStyle(a); if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false; } const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
	const issues = [];
	const add = (kind, el, extra) => {
		issues.push(Object.assign({ kind, el: label(el), in: where(el) }, extra || {}));
		if (${mark} && !el.dataset.audit) { el.dataset.audit = '1'; el.dataset.auditOutline = el.style.outline; el.style.outline = '2px solid red'; }
	};
	const root = document.querySelector(${JSON.stringify(scope)}) ?? document.body;
	const controls = [...root.querySelectorAll('button, input:not([type=hidden]), select, textarea, a, [role=button], [role=tab], [role=checkbox], [role=menuitem], .jg-link, .jg-menu .item')].filter(shown);
	const clipState = (el) => {
		const r = el.getBoundingClientRect();
		for (let a = el.parentElement, prev = el; a; prev = a, a = a.parentElement) {
			if (getComputedStyle(prev).position === 'fixed') break;
			const s = getComputedStyle(a);
			if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
			const ar = a.getBoundingClientRect();
			const l = ar.left + a.clientLeft, t = ar.top + a.clientTop, rr = l + a.clientWidth, b = t + a.clientHeight;
			const outX = r.left < l - 1 || r.right > rr + 1;
			const outY = r.top < t - 1 || r.bottom > b + 1;
			const scrollX = s.overflowX === 'auto' || s.overflowX === 'scroll';
			const scrollY = s.overflowY === 'auto' || s.overflowY === 'scroll';
			if ((outX && !scrollX) || (outY && !scrollY)) return { clipper: a };
			if (outX || outY) return { scrolled: true };
		}
		if (r.right > vw + 1 || r.bottom > vh + 1 || r.left < -1 || r.top < -1) return { offscreen: true };
		return {};
	};
	const stickyOf = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).position === 'sticky') return a; return null; };
	const scrollsUnder = (el, other) => {
		const s = stickyOf(other);
		if (!s || stickyOf(el) === s) return false;
		for (let a = el.parentElement; a; a = a.parentElement) {
			const cs = getComputedStyle(a);
			if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && a.scrollHeight > a.clientHeight + 1 && a.contains(s)) return true;
		}
		return false;
	};
	const ok = [];
	for (const el of controls) {
		const c = clipState(el);
		if (c.clipper) { add('clipped', el, { by: label(c.clipper) }); continue; }
		if (c.offscreen) { add('offscreen', el); continue; }
		if (c.scrolled) continue;
		ok.push(el);
		const r = el.getBoundingClientRect();
		const y = r.top + r.height / 2;
		for (const x of [r.left + r.width / 2, r.left + Math.min(3, r.width / 2), r.right - Math.min(3, r.width / 2)]) {
			const hit = document.elementFromPoint(x, y);
			if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
			const lab = el.closest('label');
			if (lab && lab.contains(hit)) continue;
			if (scrollsUnder(el, hit)) continue;
			add('covered', el, { by: label(hit) + ' in ' + where(hit) });
			break;
		}
		if (el.matches('input[type=search], input[type=text], input:not([type]), textarea') && r.width < 100) add('too-small', el, { width: Math.round(r.width) });
		if (el.matches('select') && r.width < 50) add('too-small', el, { width: Math.round(r.width) });
	}
	for (let i = 0; i < ok.length; i++) {
		const a = ok[i].getBoundingClientRect();
		for (let j = i + 1; j < ok.length; j++) {
			if (ok[i].contains(ok[j]) || ok[j].contains(ok[i]) || scrollsUnder(ok[i], ok[j]) || scrollsUnder(ok[j], ok[i])) continue;
			const b = ok[j].getBoundingClientRect();
			const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
			if (w > 2 && h > 2) add('overlap', ok[i], { with: label(ok[j]) });
		}
	}
	for (const el of root.querySelectorAll('*')) {
		const s = getComputedStyle(el);
		if (!['hidden', 'clip'].includes(s.overflowY) && !['hidden', 'clip'].includes(s.overflowX)) continue;
		if (!shown(el)) continue;
		if (s.textOverflow === 'ellipsis') {
			if (el.scrollWidth > el.clientWidth + 1 && !el.closest('[title]')) add('truncated-no-tooltip', el);
			continue;
		}
		if (['hidden', 'clip'].includes(s.overflowY) && el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 0 && (el.textContent || '').trim()) add('content-cut-vertically', el, { need: el.scrollHeight, have: el.clientHeight });
		if (['hidden', 'clip'].includes(s.overflowX) && el.scrollWidth > el.clientWidth + 4 && el.clientWidth > 0 && (el.textContent || '').trim()) add('content-cut-horizontally', el, { need: el.scrollWidth, have: el.clientWidth });
	}
	return { title: document.title, size: [vw, vh], issues };
})()`;

/** Findings that leave a control unreachable or unusable. */
export const BLOCKING = ['clipped', 'offscreen', 'covered', 'too-small', 'overlap'];

/** Waits until no control of the webview (or of `scope`) is clipped, off screen, covered, overlapping or too small. */
export async function assertLayout(v: Webview, what: string, opts: { scope?: string; ignore?: string[] } = {}): Promise<void> {
	const kinds = BLOCKING.filter((k) => !opts.ignore?.includes(k));
	const found = `(${LAYOUT_CHECK(false, opts.scope)}).issues.filter((i) => ${JSON.stringify(kinds)}.includes(i.kind))`;
	try {
		await v.waitFor(`${found}.length === 0`, what, 5000, `JSON.stringify({ issues: ${found}, width: innerWidth, panes: [...document.querySelectorAll('.jg-split-h > *')].map((e) => e.className.split(' ')[0] + ':' + Math.round(e.getBoundingClientRect().width)), toolbars: [...document.querySelectorAll('.jg-toolbar')].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => ({ width: b.clientWidth, items: [...b.children].map((c) => (c.getAttribute('title') || c.className).slice(0, 24) + ':' + Math.round(c.getBoundingClientRect().width) + (c.hasAttribute('data-overflowed') ? '*' : '')) })) })`);
	} catch (e) {
		assert.fail((e as Error).message);
	}
}
