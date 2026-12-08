const CENTER_MIN = 300;

/** Width below which the commit list does not shrink; the log scrolls sideways instead. */
export const CENTER_MIN_WIDTH = 230;
const PANE_MIN = { branches: 120, details: 180, preview: 240 };

/**
 * Widths of the side panes so that the commit list keeps at least `CENTER_MIN`: the diff preview on the right, the
 * details and the branches narrow down to their minimum in this order; if that is not enough, the diff preview moves
 * below the commits (width 0).
 */
export function fitPanes(total: number, want: { branches: number; details: number; preview: number }): { branches: number; details: number; preview: number } {
	const w = { ...want };
	let excess = w.branches + w.details + w.preview + CENTER_MIN - total;
	const shrink = (k: keyof typeof w) => {
		if (excess > 0 && w[k] > 0) {
			const cut = Math.min(excess, Math.max(0, w[k] - PANE_MIN[k]));
			w[k] -= cut;
			excess -= cut;
		}
	};
	shrink('preview');
	shrink('details');
	shrink('branches');
	if (excess > 0 && w.preview > 0) {
		w.preview = 0;
	}
	return w;
}
