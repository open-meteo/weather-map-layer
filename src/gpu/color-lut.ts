/**
 * Bakes a colour scale into a 1D RGBA8 lookup-table texture.
 *
 * The LUT is filled by the exact CPU colour sampler (`makeColorSampler`), so
 * the GPU path inherits the CPU colour semantics by construction. The shader
 * maps a data value to the normalised LUT coordinate with (min, 1/(max-min));
 * values outside the range clamp, matching the CPU index clamping.
 *
 * - colorBlend = true: sampled LINEAR — the dense piecewise-linear bake makes
 *   this visually exact.
 * - colorBlend = false: sampled NEAREST — band edges are quantised to the LUT
 *   resolution (range / LUT_SIZE), a known approximation.
 */
import { makeColorSampler } from '../utils/styling';

import type { RenderableColorScale } from '../types';

export const LUT_SIZE = 2048;

interface ColorLut {
	data: Uint8Array;
	/** Data value mapped to the first LUT texel. */
	min: number;
	/** Data value mapped to the last LUT texel. */
	max: number;
}

const scaleDomain = (scale: RenderableColorScale, blend: boolean): [number, number] => {
	if (scale.type === 'rgba') {
		return [scale.min, scale.max];
	}
	const breakpoints = scale.breakpoints;
	const last = breakpoints[breakpoints.length - 1];
	// Blending anchors each colour at the centre of its band, and the sampler
	// gives the open last band the width of the band below it. The last colour
	// is therefore only reached half that width above the last breakpoint, and
	// the lookup has to span up to there: values beyond it clamp to its last
	// texel, which would otherwise hold a mix of the last two colours.
	const tail =
		blend && breakpoints.length > 1 ? (last - breakpoints[breakpoints.length - 2]) / 2 : 0;
	return [breakpoints[0], last + tail];
};

export const buildColorLut = (scale: RenderableColorScale, blend: boolean): ColorLut => {
	const domain = scaleDomain(scale, blend);
	const min = domain[0];
	let max = domain[1];
	if (!(max > min)) {
		// Degenerate scale; avoid a division by zero in the shader mapping.
		max = min + 1;
	}

	const sampler = makeColorSampler(scale, blend);
	const out: [number, number, number, number] = [0, 0, 0, 0];
	const data = new Uint8Array(LUT_SIZE * 4);
	const step = (max - min) / (LUT_SIZE - 1);
	for (let i = 0; i < LUT_SIZE; i++) {
		const color = sampler(min + i * step, out);
		data[4 * i] = color[0];
		data[4 * i + 1] = color[1];
		data[4 * i + 2] = color[2];
		// Scale colours carry alpha in 0..1 (multiplied by 255 in the CPU worker).
		data[4 * i + 3] = Math.round(255 * color[3]);
	}

	// Fade the lowest band in instead of popping at its threshold: on scales
	// that are transparent below their first band (precipitation-like), values
	// hovering around the breakpoint flicker in and out during temporal blends
	// and the band edge crawls. Ramp the alpha across the first flat band so
	// the onset appears gradually; scales with no transparent floor (and blended
	// gradients, whose alpha already ramps) are left untouched.
	if (data[3] === 0) {
		let start = 0;
		while (start < LUT_SIZE && data[4 * start + 3] === 0) start++;
		if (start > 0 && start < LUT_SIZE) {
			let end = start;
			while (
				end < LUT_SIZE &&
				data[4 * end] === data[4 * start] &&
				data[4 * end + 1] === data[4 * start + 1] &&
				data[4 * end + 2] === data[4 * start + 2] &&
				data[4 * end + 3] === data[4 * start + 3]
			) {
				end++;
			}
			const bandAlpha = data[4 * start + 3];
			for (let i = start; i < end; i++) {
				data[4 * i + 3] = Math.round((bandAlpha * (i - start + 1)) / (end - start));
			}
		}
	}
	return { data, min, max };
};

/** Cache key covering everything that changes the baked LUT. */
export const colorLutKey = (scale: RenderableColorScale, blend: boolean): string => {
	if (scale.type === 'rgba') {
		return `rgba|${blend}|${scale.min}|${scale.max}|${JSON.stringify(scale.colors)}`;
	}
	return `breakpoint|${blend}|${JSON.stringify(scale.breakpoints)}|${JSON.stringify(scale.colors)}`;
};
