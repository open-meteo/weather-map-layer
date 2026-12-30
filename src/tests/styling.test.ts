import { getColor, getColorScale } from '../utils/styling';
import { describe, expect, test } from 'vitest';

import type { RenderableColorScale } from '../types';

const scale: RenderableColorScale = {
	type: 'breakpoint',
	unit: '°C',
	breakpoints: [0, 10, 20],
	colors: [
		[0, 0, 0, 1],
		[100, 0, 0, 1],
		[200, 0, 0, 1]
	]
};

describe('getColor', () => {
	test('non-blend returns the scale colour for the band', () => {
		expect(getColor(scale, 15, false)).toEqual([100, 0, 0, 1]);
	});

	test('blend anchors each colour at the centre of its band', () => {
		// band centres are 5, 15 and 25 (the open last band mirrors the one below)
		expect(getColor(scale, 15, true)).toEqual([100, 0, 0, 1]);
		// a breakpoint is halfway between the two neighbouring bands
		expect(getColor(scale, 10, true)).toEqual([50, 0, 0, 1]);
		expect(getColor(scale, 20, true)).toEqual([150, 0, 0, 1]);
	});

	test('blend holds the first and last colour outside the outer band centres', () => {
		expect(getColor(scale, 2, true)).toEqual([0, 0, 0, 1]);
		expect(getColor(scale, 30, true)).toEqual([200, 0, 0, 1]);
	});

	test('blend keeps a fully transparent band transparent', () => {
		const precipitation = getColorScale('precipitation', false);
		// below the first visible band (0.055 mm/h)
		expect(getColor(precipitation, 0.02, true)[3]).toBe(0);
		expect(getColor(precipitation, 0.05, true)[3]).toBe(0);
		// fades in from the breakpoint to the centre of the first visible band
		expect(getColor(precipitation, 0.09125, true)[3]).toBeCloseTo(0.2);
		expect(getColor(precipitation, 0.1275, true)[3]).toBeCloseTo(0.4);
	});

	test('blend anchors rgba colours at the centre of their band', () => {
		const rgba: RenderableColorScale = {
			type: 'rgba',
			unit: '',
			min: 0,
			max: 20,
			colors: [
				[0, 0, 0, 1],
				[100, 0, 0, 1]
			]
		};
		expect(getColor(rgba, 2, true)).toEqual([0, 0, 0, 1]);
		expect(getColor(rgba, 10, true)).toEqual([50, 0, 0, 1]);
		expect(getColor(rgba, 15, true)).toEqual([100, 0, 0, 1]);
	});

	test('blend fills and returns the provided out buffer', () => {
		const out: [number, number, number, number] = [0, 0, 0, 0];
		const result = getColor(scale, 20, true, out);
		expect(result).toBe(out); // same reference => reused, not freshly allocated
		expect(out).toEqual([150, 0, 0, 1]);
	});

	test('the out buffer is reused (overwritten) across calls', () => {
		const out: [number, number, number, number] = [0, 0, 0, 0];
		expect(getColor(scale, 7.5, true, out)).toBe(out); // t=0.25 -> [25,0,0,1]
		expect(getColor(scale, 12.5, true, out)).toBe(out); // t=0.75 -> [75,0,0,1]
		expect(out).toEqual([75, 0, 0, 1]);
	});
});

describe('getColorScale', () => {
	test.each([false, true])('runoff uses an hourly depth scale (dark mode: %s)', (darkMode) => {
		const runoff = getColorScale('runoff', darkMode);
		expect(runoff.unit).toBe('mm/h');
		expect(getColor(runoff, 0, false)[3]).toBe(0);
		expect(getColor(runoff, 0.1, false)[3]).toBeGreaterThan(0);
		expect(getColor(runoff, 10, false)).not.toEqual(getColor(runoff, 0.1, false));
	});

	test.each([false, true])(
		'wind waves use finer period steps in seconds (dark mode: %s)',
		(darkMode) => {
			const period = getColorScale('wind_wave_period', darkMode);
			const breakpoints = [0, 1, 2, 3, 4, 5, 6, 7, 9, 12];
			expect(period.unit).toBe('s');
			expect(period).toEqual({ ...getColorScale('swell_period', darkMode), breakpoints });
			expect(period.colors).toHaveLength(breakpoints.length);
			expect(getColorScale('wind_wave_peak_period', darkMode)).toEqual(period);
			expect(getColor(period, 1, false)).not.toEqual(getColor(period, 2, false));
			expect(getColor(period, 15, false)).toEqual(getColor(period, 12, false));
		}
	);

	test('peak swell keeps the wave period scale in seconds', () => {
		const peak = getColorScale('swell_wave_peak_period', false);
		expect(peak.unit).toBe('s');
		expect(peak).toEqual(getColorScale('wave_period', false));
	});

	test('visibility resolves to its own metre scale', () => {
		const scale = getColorScale('visibility', false);
		expect(scale.unit).toBe('m');
		expect(scale.type).toBe('breakpoint');
		if (scale.type === 'breakpoint') expect(scale.breakpoints[0]).toBe(0);
	});

	test('lifted_index resolves to a dimensionless stability scale', () => {
		const li = getColorScale('lifted_index', false);
		expect(li.unit).toBe('');
		expect(li.type).toBe('breakpoint');
		expect(getColor(li, 5, false)[3]).toBe(0);
		expect(getColor(li, 0, false)[3]).toBe(0);
		expect(getColor(li, -1, false)[3]).toBeCloseTo(0.1, 5);
		expect(getColor(li, -2, false)[3]).toBeCloseTo(0.2, 5);
		expect(getColor(li, -4, false)[3]).toBeCloseTo(0.4, 5);
		expect(getColor(li, -6, false)[3]).toBeCloseTo(0.6, 5);
		expect(getColor(li, -8, false)[3]).toBeCloseTo(0.92, 5);
		expect(getColor(li, -10, false)[3]).toBe(1);
		expect(getColor(li, -8, false)).not.toEqual(getColor(li, -2, false));
	});
});
