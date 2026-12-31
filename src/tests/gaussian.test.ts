import { GaussianGrid } from '../grids/gaussian';
import { tile2lat, tile2lon } from '../utils/math';
import { describe, expect, test } from 'vitest';

import type { GaussianGridData, InterpolationMethod } from '../types';

// Smallest octahedral reduced-Gaussian grid: latitudeLines = 4.
// Row point counts: 20,24,28,32 (N→equator) then mirrored 32,28,24,20.
// Total points = 4 * L * (L + 9) = 4 * 4 * 13 = 208.
const L = 4;
const data: GaussianGridData = {
	type: 'gaussian',
	nx: 208,
	ny: 1,
	gaussianGridLatitudeLines: L
};

// Fill every node with a value produced by `f(lat, lon)` using the grid's own
// node coordinates, so interpolation recovers a known field.
const fill = (grid: GaussianGrid, f: (lat: number, lon: number) => number): Float32Array => {
	const values = new Float32Array(data.nx);
	grid.forEachPoint(({ index, lat, lon }) => {
		values[index] = f(lat, lon);
	});
	return values;
};

const methods: InterpolationMethod[] = ['nearest', 'linear', 'cubic', 'monotone'];

describe('GaussianGrid interpolation', () => {
	test('every method returns a finite value in the interior', () => {
		const grid = new GaussianGrid(data);
		const values = fill(grid, (lat) => lat);
		for (const method of methods) {
			const v = grid.getInterpolatedValue(values, 5, 12, method);
			expect(isFinite(v)).toBe(true);
		}
	});

	test('a latitude-only linear field is recovered by the blending methods', () => {
		// f = lat is linear in the (uniform) latitude index, so linear, cubic and
		// monotone reproduce it exactly. The equator sample sits exactly between
		// the two equator-adjacent rows, so the recovered value is ~0.
		const grid = new GaussianGrid(data);
		const values = fill(grid, (lat) => lat);
		for (const method of ['linear', 'cubic', 'monotone'] as InterpolationMethod[]) {
			expect(grid.getInterpolatedValue(values, 0, 33, method)).toBeCloseTo(0, 1);
		}
		// nearest snaps to the closest row (there is none on the equator), so it
		// returns one of the two adjacent row latitudes, not 0.
		expect(Math.abs(grid.getInterpolatedValue(values, 0, 33, 'nearest'))).toBeCloseTo(10.588, 1);
	});

	test("'nearest' returns an actual node value (no blending)", () => {
		const grid = new GaussianGrid(data);
		const values = fill(grid, (_lat, lon) => Math.round(lon)); // distinct-ish per node
		const present = new Set(Array.from(values));
		const v = grid.getInterpolatedValue(values, 8, 47, 'nearest');
		expect(present.has(v)).toBe(true);
	});

	test("'nearest' snaps to the closest node, not the one on the left", () => {
		// Row at lat ~10.588° has 32 longitude points, dx = 11.25°. A sample 0.6 of
		// a cell past node 5 (56.25°) is closest to node 6 (67.5°); flooring would
		// wrongly return node 5 and shift the field half a cell to the right.
		const grid = new GaussianGrid(data);
		const values = fill(grid, (_lat, lon) => lon);
		const lat = 10.588;
		const dx = 11.25;
		expect(grid.getInterpolatedValue(values, lat, 5 * dx + 0.6 * dx, 'nearest')).toBeCloseTo(
			6 * dx,
			3
		);
		expect(grid.getInterpolatedValue(values, lat, 5 * dx + 0.4 * dx, 'nearest')).toBeCloseTo(
			5 * dx,
			3
		);
	});

	test("'cubic' and 'monotone' stay within the local data range (no wild overshoot)", () => {
		const grid = new GaussianGrid(data);
		// A smooth longitudinal wave, sampled away from the ±180° seam.
		const values = fill(grid, (_lat, lon) => 10 + 5 * Math.sin((lon * Math.PI) / 180));
		for (let lon = -120; lon <= 120; lon += 3) {
			for (const method of ['cubic', 'monotone'] as InterpolationMethod[]) {
				const v = grid.getInterpolatedValue(values, 7, lon, method);
				expect(v).toBeGreaterThanOrEqual(5 - 1e-6);
				expect(v).toBeLessThanOrEqual(15 + 1e-6);
			}
		}
	});

	test("'monotone' is shape-preserving across a quantized longitudinal step", () => {
		const grid = new GaussianGrid(data);
		// step at lon 0: -1 for lon<0, +1 for lon>=0 (quantized, sharp)
		const values = fill(grid, (_lat, lon) => (lon >= 0 && lon < 180 ? 1 : -1));
		for (let lon = -90; lon <= 90; lon += 2) {
			const v = grid.getInterpolatedValue(values, -7, lon, 'monotone');
			// PCHIP must never overshoot the [-1, 1] sample range
			expect(v).toBeGreaterThanOrEqual(-1 - 1e-6);
			expect(v).toBeLessThanOrEqual(1 + 1e-6);
		}
	});
});

describe('GaussianGrid sampling', () => {
	// A field with a slope in both directions and a few nodes without data
	const sloped = (grid: GaussianGrid): Float32Array => {
		const values = fill(grid, (lat, lon) => Math.round(20 * (lat / 9 + Math.sin(lon / 40))) / 20);
		for (const index of [3, 47, 48, 101, 160]) values[index] = NaN;
		return values;
	};

	test('samples known values with every method', () => {
		// Pins the arithmetic along a row: points between rows of different
		// lengths, beside the missing nodes, on the seam and past the outermost
		// row (NaN)
		const grid = new GaussianGrid(data);
		const values = sloped(grid);
		const points = [
			[61, -100.3],
			[40, 12.7],
			[25, 179.2],
			[5, -0.4],
			[-12, 95],
			[-38, -179.9],
			[-60, 33.3],
			[72, 140],
			[-76, -20],
			[45, -61]
		];
		const expected: Record<InterpolationMethod, number[]> = {
			nearest: [5.4, 3.85, 4.5, 1.2, -0.4, -2.55, -5.2, 7.8, -8.65, 4.9],
			linear: [
				6.198128,
				4.760222,
				3.628941,
				0.556469,
				-0.646111,
				-3.242788,
				-5.938167,
				7.663333,
				NaN,
				4.020833
			],
			cubic: [
				6.198128,
				4.762962,
				3.679772,
				0.559156,
				-0.63958,
				-3.235607,
				-5.938167,
				7.663333,
				NaN,
				4.017064
			],
			monotone: [
				6.198128,
				4.763025,
				3.726562,
				0.559256,
				-0.639342,
				-3.241955,
				-5.938167,
				7.663333,
				NaN,
				4.018987
			]
		};
		for (const method of methods) {
			points.forEach(([lat, lon], i) => {
				const value = grid.getInterpolatedValue(values, lat, lon, method);
				if (isNaN(expected[method][i])) expect(value).toBeNaN();
				else expect(value, `${method} at ${lat}, ${lon}`).toBeCloseTo(expected[method][i], 6);
			});
		}

		const directions = values.map((value) => (value * 37 + 400) % 360);
		const expectedDirections = [
			266.925792,
			213.818533,
			178.491387,
			64.429155,
			17.84879,
			283.440486,
			183.35985,
			325.962802,
			NaN,
			191.248538
		];
		points.forEach(([lat, lon], i) => {
			const direction = grid.getLinearInterpolatedDirection(directions, lat, lon);
			if (isNaN(expectedDirections[i])) expect(direction).toBeNaN();
			else expect(direction, `direction at ${lat}, ${lon}`).toBeCloseTo(expectedDirections[i], 5);
		});
	});

	test('a longitude a whole turn off samples the same point', () => {
		const grid = new GaussianGrid(data);
		const values = fill(grid, (lat, lon) => lat / 9 + Math.sin((lon * Math.PI) / 180));
		for (const lat of [-70, -33, 5, 61]) {
			for (const lon of [-179, -95.5, -0.3, 0, 12, 178.9]) {
				for (const method of methods) {
					const value = grid.getInterpolatedValue(values, lat, lon, method);
					expect(isFinite(value)).toBe(true);
					expect(grid.getInterpolatedValue(values, lat, lon + 360, method)).toBeCloseTo(value, 6);
					expect(grid.getInterpolatedValue(values, lat, lon - 360, method)).toBeCloseTo(value, 6);
				}
			}
		}
	});

	test('a direction is interpolated across the 0°/360° seam', () => {
		const grid = new GaussianGrid(data);
		// 350° west of the Greenwich meridian, 10° east of it
		const values = fill(grid, (_lat, lon) => (lon < 0 ? 350 : 10));
		// between the nodes at -11.25° and 0° of the row at 10.588°
		const direction = grid.getLinearInterpolatedDirection(values, 10.588, -5.625);
		expect(Math.min(direction, 360 - direction)).toBeLessThan(1);
		expect(grid.getLinearInterpolatedValue(values, 10.588, -5.625)).toBeCloseTo(180, 0);
	});

	test('a tile holds the sampled value of every pixel', () => {
		const grid = new GaussianGrid(data);
		const values = sloped(grid);
		const tileSize = 32;
		// the whole world with both poles' rows, then a tile across the equator
		for (const [x, y, z] of [
			[0, 0, 0],
			[1, 1, 1],
			[5, 3, 3]
		]) {
			for (const method of methods) {
				const sampled = new Float64Array(tileSize * tileSize);
				for (let i = 0; i < tileSize; i++) {
					const lat = tile2lat(y + (i + 0.5) / tileSize, z);
					for (let j = 0; j < tileSize; j++) {
						const lon = tile2lon(x + (j + 0.5) / tileSize, z);
						sampled[i * tileSize + j] = grid.getInterpolatedValue(values, lat, lon, method);
					}
				}
				const tile = grid.renderTile(values, x, y, z, tileSize, method);
				expect(tile).toEqual(sampled);
				expect(tile.some((value) => isFinite(value))).toBe(true);
			}
		}
	});

	test('an unknown interpolation method throws', () => {
		const grid = new GaussianGrid(data);
		const values = new Float32Array(data.nx).fill(7);
		const unknown = undefined as unknown as InterpolationMethod;
		expect(() => grid.getInterpolatedValue(values, 5, 12, unknown)).toThrow(
			/Unknown interpolation method/
		);
		expect(() => grid.renderTile(values, 0, 0, 0, 4, unknown)).toThrow(
			/Unknown interpolation method/
		);
	});
});
