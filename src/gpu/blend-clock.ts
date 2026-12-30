/**
 * The clock of a blend: its progress from 0 to 1 over the duration it was
 * started with. A host changes the layer's blend duration while it runs (an
 * animation matches it to the length of each step), and that must reach the
 * next blend only: measured against a longer duration, a blend that has just
 * ended would count as unfinished again, and the commit that follows would
 * start from a mix of the two frames before it instead of the one on screen.
 */
export class BlendClock {
	private startMs = 0;
	private durationMs = 0;

	start(durationMs: number, now = performance.now()): void {
		this.startMs = now;
		this.durationMs = durationMs;
	}

	/** 0 when the blend starts, 1 from its end on, and before any has started. */
	progress(now = performance.now()): number {
		if (this.durationMs <= 0) return 1;
		return Math.min(1, (now - this.startMs) / this.durationMs);
	}
}
