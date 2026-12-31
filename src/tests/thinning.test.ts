import { computeGridUniforms, thinnedUniforms } from '../gpu/grid-uniforms';
import { thinField, thinnedAxis } from '../utils/thinning';
import { describe, expect, it } from 'vitest';

import type { DimensionRange, GridData } from '../types';

const STRIDE = 4;

const regular = (nx: number, ny: number, dx: number): GridData => ({
	type: 'regular',
	nx,
	ny,
	lonMin: -180,
	latMin: -90,
	dx,
	dy: dx
});

/** A field holding its own position: 1000 per row plus the column, counted on the uncropped grid. */
const positions = ([rows, columns]: DimensionRange[]): Float32Array => {
	const values: number[] = [];
	for (let y = rows.start; y < rows.end; y++) {
		for (let x = columns.start; x < columns.end; x++) values.push(1000 * y + x);
	}
	return new Float32Array(values);
};

describe('thinnedAxis', () => {
	it('keeps the same points of the grid whatever the crop, and covers all of it', () => {
		for (let start = 0; start < 9; start++) {
			for (let length = 1; length < 14; length++) {
				const { first, count } = thinnedAxis({ start, end: start + length }, STRIDE);
				expect((start + first) % STRIDE).toBe(0);
				expect(first).toBeLessThanOrEqual(0);
				expect(first).toBeGreaterThan(-STRIDE);
				const last = first + (count - 1) * STRIDE;
				expect(last).toBeGreaterThanOrEqual(length - 1);
				expect(last).toBeLessThan(length - 1 + STRIDE);
			}
		}
	});
});

describe('thinField', () => {
	it('takes the values of the points its grid says it has', () => {
		const grid = regular(1440, 721, 0.25);
		const ranges = [
			{ start: 40, end: 81 },
			{ start: 702, end: 733 }
		];
		const thinned = thinField(positions(ranges), ranges, STRIDE);
		const g = thinnedUniforms(computeGridUniforms(grid, ranges), ranges, STRIDE);
		expect(thinned).toHaveLength(g.nx * g.ny);
		for (let j = 0; j < g.ny; j++) {
			for (let i = 0; i < g.nx; i++) {
				// where the grid places the node, held on the crop
				const x = Math.min(Math.max((g.originX + i * g.dx + 180) / 0.25, 702), 732);
				const y = Math.min(Math.max((g.originY + j * g.dy + 90) / 0.25, 40), 80);
				expect(thinned[j * g.nx + i]).toBeCloseTo(1000 * y + x);
			}
		}
	});

	it('closes around the globe, also where the grid ends a point short of the seam', () => {
		for (const [nx, dx] of [
			[1440, 0.25],
			[2879, 0.125]
		]) {
			const grid = regular(nx, 3, dx);
			const full = computeGridUniforms(grid, null);
			expect(full.lonWrap).toBe(true);
			const g = thinnedUniforms(
				full,
				[
					{ start: 0, end: 3 },
					{ start: 0, end: nx }
				],
				STRIDE
			);
			expect(g.lonWrap).toBe(true);
			expect(g.wrapLastCellDouble).toBe(false);
			// the last column stands a whole turn past the first
			expect((g.nx - 1) * g.dx).toBe(360);
		}
	});

	it('gives a point without a value the nearest one, so no cell of the data loses its wind', () => {
		// data in the columns from 6 on, as where a model ends inside its grid
		const ranges = [
			{ start: 0, end: 5 },
			{ start: 0, end: 13 }
		];
		const values = positions(ranges).map((value, i) => (i % 13 < 6 ? NaN : value));
		const row = Array.from(thinField(values, ranges, STRIDE).subarray(0, 4));
		// column 4 stands next to the data and gets its first; column 0 is out of reach
		expect(row).toEqual([NaN, 6, 8, 12]);
	});
});
