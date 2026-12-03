import './overview.css';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { overviewDrag, overviewMark, overviewScrollTo, overviewThumb } from '../../src/shared/overview';

export interface OverviewMark {
	index: number;
	className: string;
	top: number;
	height: number;
}

/** Marks for the elements matching selector inside the scrolling element, indexed by their data-chunk attribute. */
export function measureMarks(scroller: HTMLElement, selector: string, classOf: (el: HTMLElement) => string): OverviewMark[] {
	const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
	return [...scroller.querySelectorAll<HTMLElement>(selector)].map((el) => {
		const rect = el.getBoundingClientRect();
		return { index: Number(el.dataset.chunk), className: classOf(el), ...overviewMark(rect.top - origin, rect.height, scroller.scrollHeight) };
	});
}

/** Vertical scrollbar for target with a mark for every change, like the error stripe in JetBrains IDEs; marks are measured again whenever revision changes or target is resized. */
export function OverviewRuler({ target, revision, measure, onMark, lens }: { target: RefObject<HTMLElement>; revision: unknown; measure: (scroller: HTMLElement) => OverviewMark[]; onMark: (index: number) => void; lens?: string }) {
	const track = useRef<HTMLDivElement>(null);
	const [preview, setPreview] = useState<{ top: number; left: number; html: string } | null>(null);
	const lensFrame = useRef(0);

	/** JetBrains' code lens on scrollbar hover: the lines at that height of the scrollbar in a small preview. */
	const onPointerMove = (e: PointerEvent) => {
		const el = target.current;
		const tr = track.current;
		if (!lens || !el || !tr || tr.classList.contains('dragging')) {
			return;
		}
		cancelAnimationFrame(lensFrame.current);
		const y = e.clientY;
		lensFrame.current = requestAnimationFrame(() => {
			const trackRect = tr.getBoundingClientRect();
			const elRect = el.getBoundingClientRect();
			const pos = ((y - trackRect.top) / trackRect.height) * el.scrollHeight;
			const rows = [...el.querySelectorAll<HTMLElement>(lens)]
				.map((row) => ({ row, top: row.getBoundingClientRect().top - elRect.top + el.scrollTop }))
				.filter((r) => r.top >= pos - 70 && r.top <= pos + 70)
				.slice(0, 8);
			if (!rows.length) {
				setPreview(null);
				return;
			}
			const html = rows.map(({ row }) => {
				const chunk = row.parentElement?.closest<HTMLElement>('[data-chunk]');
				return chunk ? `<div class="${chunk.className}">${row.outerHTML}</div>` : row.outerHTML;
			});
			setPreview({ top: Math.min(Math.max(4, y - 60), window.innerHeight - 170), left: Math.max(4, trackRect.left - 460), html: html.join('') });
		});
	};
	const thumb = useRef<HTMLDivElement>(null);
	const measureRef = useRef(measure);
	measureRef.current = measure;
	const [marks, setMarks] = useState<OverviewMark[]>([]);

	useEffect(() => {
		const el = target.current;
		const tr = track.current;
		const th = thumb.current;
		if (!el || !tr || !th) {
			return;
		}
		const updateThumb = () => {
			const g = overviewThumb(el, tr.clientHeight);
			th.style.display = g ? '' : 'none';
			if (g) {
				th.style.top = `${g.top}px`;
				th.style.height = `${g.height}px`;
			}
		};
		let frame = 0;
		const refresh = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				setMarks(measureRef.current(el));
				updateThumb();
			});
		};
		refresh();
		el.addEventListener('scroll', updateThumb, { passive: true });
		const ro = new ResizeObserver(refresh);
		ro.observe(el);
		ro.observe(tr);
		return () => {
			cancelAnimationFrame(frame);
			el.removeEventListener('scroll', updateThumb);
			ro.disconnect();
		};
	}, [revision]);

	const onPointerDown = (e: PointerEvent) => {
		const el = target.current;
		const tr = track.current;
		if (!el || !tr || e.button !== 0) {
			return;
		}
		e.preventDefault();
		const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-mark]');
		if (mark) {
			onMark(Number(mark.dataset.mark));
			return;
		}
		if (e.target !== thumb.current) {
			el.scrollTop = overviewScrollTo(el, tr.clientHeight, e.clientY - tr.getBoundingClientRect().top);
		}
		const startY = e.clientY;
		const startTop = el.scrollTop;
		const move = (ev: PointerEvent) => {
			el.scrollTop = overviewDrag(el, tr.clientHeight, startTop, ev.clientY - startY);
		};
		const up = () => {
			tr.classList.remove('dragging');
			tr.removeEventListener('pointermove', move);
			tr.removeEventListener('pointerup', up);
			tr.removeEventListener('pointercancel', up);
		};
		tr.setPointerCapture(e.pointerId);
		tr.classList.add('dragging');
		tr.addEventListener('pointermove', move);
		tr.addEventListener('pointerup', up);
		tr.addEventListener('pointercancel', up);
	};

	return (
		<div
			ref={track}
			class="jg-overview"
			onPointerDown={onPointerDown as any}
			onPointerMove={onPointerMove as any}
			onPointerLeave={() => {
				cancelAnimationFrame(lensFrame.current);
				setPreview(null);
			}}
			onWheel={(e) => target.current?.scrollBy({ top: e.deltaY })}
		>
			{marks.map((m) => (
				<div key={m.index} class={`mark ${m.className}`} data-mark={m.index} style={{ top: `${m.top * 100}%`, height: `${m.height * 100}%` }} />
			))}
			<div ref={thumb} class="thumb" />
			{preview && <div class={`jg-lens ${target.current?.className ?? ''}`} style={{ top: `${preview.top}px`, left: `${preview.left}px` }} dangerouslySetInnerHTML={{ __html: preview.html }} />}
		</div>
	);
}
