import { domainOptions } from '../domains';
import { GaussianGrid } from '../grids/gaussian';
import type { GridInterface } from '../grids/interface';
import { ProjectionGrid } from '../grids/projected';
import {
	LambertConformalConicProjection,
	MercatorProjection,
	RotatedLatLonProjection,
	createProjection
} from '../grids/projections';
import { RegularGrid } from '../grids/regular';
import { lat2tile, lon2tile, normalizeLon, tile2lat, tile2lon } from '../utils/math';
import { describe, expect, test } from 'vitest';

import type {
	AnyProjectionGridData,
	DimensionRange,
	GaussianGridData,
	InterpolationMethod,
	LCCProjectionData,
	ProjectionData,
	ProjectionGridFromGeographicOrigin,
	RegularGridData,
	RotatedLatLonProjectionData
} from '../types';

const dmiDomain = domainOptions.find((d) => d.value === 'dmi_harmonie_arome_europe');
const knmiDomain = domainOptions.find((d) => d.value === 'knmi_harmonie_arome_europe');

test('Test LambertConformalConicProjection for DMI', () => {
	const projectedGrid = dmiDomain?.grid as AnyProjectionGridData;
	const lccProjectionData = projectedGrid.projection as LCCProjectionData;
	const proj = new LambertConformalConicProjection(lccProjectionData);
	expect(proj.ρ0).toBe(0.6872809586016131);
	expect(proj.F).toBe(1.801897704650192);
	expect(proj.n).toBe(0.8241261886220157);
	expect(proj.λ0).toBe(-0.13962634015954636);
	expect(proj.R).toBe(6371229);

	expect(proj.forward(39.671, -25.421997)[0]).toBe(-1527524.6244234492);
	expect(proj.forward(39.671, -25.421997)[1]).toBe(-1588681.0428292789);

	expect(proj.reverse(-1527524.6244234492, -1588681.0428292789)[0]).toBe(39.671000000000014);
	expect(proj.reverse(-1527524.6244234492, -1588681.0428292789)[1]).toBe(-25.421996999999998);
});

test('Test RotatedLatLon for KNMI', () => {
	const projectedGrid = knmiDomain?.grid as AnyProjectionGridData;
	const rotatedLatLonProjectionData = projectedGrid.projection as RotatedLatLonProjectionData;
	const proj = new RotatedLatLonProjection(rotatedLatLonProjectionData);
	expect(proj.θ).toBe(0.9599310885968813);
	expect(proj.ϕ).toBe(-0.13962634015954636);

	expect(proj.forward(39.671, -25.421997)[0]).toBe(13.716985366241445);
	expect(proj.forward(39.671, -25.421997)[1]).toBe(13.617348599940314);
});

// Example grid data
const gridData: RegularGridData = {
	type: 'regular',
	nx: 10,
	ny: 3,
	lonMin: 10,
	latMin: 50,
	dx: 1,
	dy: 2
};

// Same geographic area as gridData, but with negative dy (north-to-south row order)
// Row 0 is at lat 56 (top), row 1 at lat 54, row 2 at lat 52 (bottom)
const gridDataNegDy: RegularGridData = {
	type: 'regular',
	nx: 10,
	ny: 3,
	lonMin: 10,
	latMin: 56,
	dx: 1,
	dy: -2
};

const projectedGridData: ProjectionGridFromGeographicOrigin = {
	type: 'projectedFromGeographicOrigin',
	nx: 10,
	ny: 10,
	latitude: 50,
	longitude: 10,
	dx: 10000,
	dy: 10000,
	projection: {
		λ0: 10,
		ϕ0: 50,
		ϕ1: 50,
		ϕ2: 50,
		radius: 6371229,
		name: 'LambertConformalConicProjection'
	}
};

describe('RegularGrid', () => {
	test('constructs and computes bounds', () => {
		const grid = new RegularGrid(gridData);
		expect(grid.getBounds()).toEqual([10, 50, 20, 56]);
	});

	test('constructs from inclusive lat/lon bounds', () => {
		// last node lands on the upper bound: dx = (19-10)/(10-1) = 1, dy = (54-50)/(3-1) = 2,
		// giving identical geometry to `gridData`
		const grid = new RegularGrid({
			type: 'regular',
			nx: 10,
			ny: 3,
			longitude: [10, 19],
			latitude: [50, 54]
		});
		expect(grid.getBounds()).toEqual([10, 50, 20, 56]);

		const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
		// node (x=1, y=1) is at lon 11, lat 52 => index 11
		expect(grid.getLinearInterpolatedValue(values, 52, 11)).toBe(11);
	});

	test('construct a new partial grid', () => {
		const ranges: DimensionRange[] = [
			{ start: 0, end: 3 },
			{ start: 0, end: 4 }
		];
		const grid = new RegularGrid(gridData, ranges);
		expect(grid.getBounds()).toEqual([10, 50, 14, 56]);
	});

	test('computes center', () => {
		const grid = new RegularGrid(gridData);
		const center = grid.getCenter();
		expect(center.lng).toBe(15);
		expect(center.lat).toBe(53);
	});

	test('computes center on partial grid', () => {
		const ranges: DimensionRange[] = [
			{ start: 0, end: 3 },
			{ start: 0, end: 4 }
		];
		const grid = new RegularGrid(gridData, ranges);
		const center = grid.getCenter();
		expect(center.lng).toBe(12);
		expect(center.lat).toBe(53);
	});

	test('linear interpolation at grid point', () => {
		const grid = new RegularGrid(gridData);
		const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
		// At (lat=52, lon=11), should be row 1, col 1 => index 11, value 11
		expect(grid.getLinearInterpolatedValue(values, 52, 11)).toBe(11);
	});

	test('linear interpolation between grid points', () => {
		const grid = new RegularGrid(gridData);
		const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
		// Between (52, 11) and (52, 12): should interpolate between index 11 and 12
		const interpolated = grid.getLinearInterpolatedValue(values, 52, 11.5);
		expect(interpolated).toBeCloseTo(11.5);
	});

	test('returns NaN for out-of-bounds', () => {
		const grid = new RegularGrid(gridData);
		const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
		expect(grid.getLinearInterpolatedValue(values, 100, 100)).toBeNaN();
	});

	test('direction interpolation crosses the 0°/360° seam', () => {
		const grid = new RegularGrid(gridData);
		// Column 1 blows from 350°, column 2 from 10°: halfway between them the
		// wind comes from due north, not from the 180° a scalar blend would give
		const directions = new Float32Array(30).fill(350);
		for (let row = 0; row < 3; row++) {
			directions[row * 10 + 2] = 10;
		}
		expect(grid.getLinearInterpolatedDirection(directions, 52, 11.5)).toBeCloseTo(0);
		// Away from the seam it matches the scalar interpolation
		directions.fill(30);
		for (let row = 0; row < 3; row++) {
			directions[row * 10 + 2] = 50;
		}
		expect(grid.getLinearInterpolatedDirection(directions, 52, 11.5)).toBeCloseTo(40);
		// Out-of-bounds behaves like the scalar sampler
		expect(grid.getLinearInterpolatedDirection(directions, 100, 100)).toBeNaN();
	});

	describe('RegularGrid with negative dy', () => {
		test('constructs and computes bounds (normalized min <= max)', () => {
			const grid = new RegularGrid(gridDataNegDy);
			// Bounds should be normalized: [minLon, minLat, maxLon, maxLat]
			expect(grid.getBounds()).toEqual([10, 50, 20, 56]);
		});

		test('construct a new partial grid with negative dy', () => {
			const ranges: DimensionRange[] = [
				{ start: 0, end: 3 },
				{ start: 0, end: 4 }
			];
			const grid = new RegularGrid(gridDataNegDy, ranges);
			expect(grid.getBounds()).toEqual([10, 50, 14, 56]);
		});

		test('computes center with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const center = grid.getCenter();
			expect(center.lng).toBe(15);
			expect(center.lat).toBe(53);
		});

		test('computes center on partial grid with negative dy', () => {
			const ranges: DimensionRange[] = [
				{ start: 0, end: 3 },
				{ start: 0, end: 4 }
			];
			const grid = new RegularGrid(gridDataNegDy, ranges);
			const center = grid.getCenter();
			expect(center.lng).toBe(12);
			expect(center.lat).toBe(53);
		});

		test('linear interpolation at grid point with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
			// With negative dy: row 0 at lat=56, row 1 at lat=54, row 2 at lat=52
			// At (lat=54, lon=11): row 1, col 1 => index 11, value 11
			expect(grid.getLinearInterpolatedValue(values, 54, 11)).toBe(11);
		});

		test('linear interpolation between grid points with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
			// Between lat=54 (row 1) and lat=52 (row 2), at lon=11.5 (between col 1 and 2)
			// yRaw = (53 - 56) / (-2) = 1.5, xRaw = (11.5 - 10) / 1 = 1.5
			// Bilinear interpolation of values 11, 12, 21, 22 with both fractions 0.5
			const interpolated = grid.getLinearInterpolatedValue(values, 53, 11.5);
			expect(interpolated).toBeCloseTo(16.5);
		});

		test('linear interpolation in x only with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
			// At lat=54 (exactly row 1), between lon=11 and lon=12
			const interpolated = grid.getLinearInterpolatedValue(values, 54, 11.5);
			expect(interpolated).toBeCloseTo(11.5);
		});

		test('returns NaN for out-of-bounds with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const values = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
			// Above the grid (lat > 56)
			expect(grid.getLinearInterpolatedValue(values, 57, 15)).toBeNaN();
			// Below the grid (lat < 50)
			expect(grid.getLinearInterpolatedValue(values, 49, 15)).toBeNaN();
			// Left of the grid (lon < 10)
			expect(grid.getLinearInterpolatedValue(values, 54, 9)).toBeNaN();
			// Right of the grid (lon > 20)
			expect(grid.getLinearInterpolatedValue(values, 54, 21)).toBeNaN();
		});

		test('getCoveringRanges with negative dy returns correct ranges', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const ranges = grid.getCoveringRanges(52, 12, 55, 12.5);
			// south=52, north=55 → yFromSouth = (52-56)/(-2) = 2, yFromNorth = (55-56)/(-2) = 0.5
			// minY = max(floor(0.5) - 1, 0) = 0, maxY = min(ceil(2) + 1, 3) = 3
			expect(ranges[0].start).toBe(0);
			expect(ranges[0].end).toBe(gridDataNegDy.ny);
			// west=12, east=12.5 → same x calculation as positive dy
			expect(ranges[1].start).toBe(1);
			expect(ranges[1].end).toBe(4);
		});

		test('forEachPoint emits coordinates from the row-zero origin with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const points: Array<{ index: number; lat: number; lon: number }> = [];
			grid.forEachPoint((point) => {
				points.push(point);
			});

			expect(points).toHaveLength(30);
			expect(points[0]).toEqual({ index: 0, lat: 56, lon: 10 });
			expect(points[9]).toEqual({ index: 9, lat: 56, lon: 19 });
			expect(points[10]).toEqual({ index: 10, lat: 54, lon: 10 });
			expect(points[29]).toEqual({ index: 29, lat: 52, lon: 19 });
		});

		test('forEachPoint uses direction-normalized bounds with negative dy', () => {
			const grid = new RegularGrid(gridDataNegDy);
			const points: Array<{ index: number; lat: number; lon: number }> = [];
			grid.forEachPoint(
				(point) => {
					points.push(point);
				},
				[11, 52, 13, 54]
			);

			expect(points).toEqual([
				{ index: 11, lat: 54, lon: 11 },
				{ index: 12, lat: 54, lon: 12 },
				{ index: 13, lat: 54, lon: 13 },
				{ index: 21, lat: 52, lon: 11 },
				{ index: 22, lat: 52, lon: 12 },
				{ index: 23, lat: 52, lon: 13 }
			]);
		});

		test('negative dy grid produces same interpolated values as positive dy for matching coordinates', () => {
			const gridPos = new RegularGrid(gridData);
			const gridNeg = new RegularGrid(gridDataNegDy);
			// Positive dy: row 0=lat50, row 1=lat52, row 2=lat54
			const valuesPos = new Float32Array(Array.from({ length: 30 }, (_, index) => index));
			// Negative dy: row 0=lat56, row 1=lat54, row 2=lat52
			// Geographic lat=54 is pos row 2, neg row 1
			// Geographic lat=52 is pos row 1, neg row 2
			// So neg row 1 should have pos row 2 values, neg row 2 should have pos row 1 values
			const valuesNeg = new Float32Array([
				...Array.from({ length: 10 }, (_, i) => 100 + i), // row 0 (lat=56) — no pos equivalent
				...Array.from({ length: 10 }, (_, i) => 20 + i), // row 1 (lat=54) = pos row 2
				...Array.from({ length: 10 }, (_, i) => 10 + i) // row 2 (lat=52) = pos row 1
			]);
			// Test at lat=52.5, lon=11.5 (interpolates between neg rows 1&2 / pos rows 1&2)
			const lat = 52.5;
			const lon = 11.5;
			const resultPos = gridPos.getLinearInterpolatedValue(valuesPos, lat, lon);
			const resultNeg = gridNeg.getLinearInterpolatedValue(valuesNeg, lat, lon);
			expect(resultPos).toBeCloseTo(resultNeg);
		});
	});

	test('getCoveringRanges returns correct ranges', () => {
		const grid = new RegularGrid(gridData);
		// TODO: The behavior of getCoveringRanges can surely be improved
		const ranges = grid.getCoveringRanges(52, 12, 55, 12.5);
		expect(ranges[0].start).toBe(0);
		expect(ranges[0].end).toBe(gridData.ny);
		expect(ranges[1].start).toBe(1);
		expect(ranges[1].end).toBe(4);
	});
});

describe('interpolation methods', () => {
	const methodGridData: RegularGridData = {
		type: 'regular',
		nx: 8,
		ny: 8,
		lonMin: 10,
		latMin: 50,
		dx: 1,
		dy: 1
	};

	test('unknown interpolation method throws', () => {
		const grid = new RegularGrid(methodGridData);
		const values = new Float32Array(64).fill(7);
		expect(() =>
			grid.getInterpolatedValue(values, 53.5, 13.5, undefined as unknown as InterpolationMethod)
		).toThrow(/Unknown interpolation method/);
	});

	test('all methods preserve a uniform field', () => {
		const grid = new RegularGrid(methodGridData);
		const values = new Float32Array(64).fill(7);
		for (const method of ['nearest', 'linear', 'cubic'] as const) {
			expect(grid.getInterpolatedValue(values, 53.5, 13.5, method)).toBeCloseTo(7);
		}
	});

	test("'nearest' returns the closest grid node, centred (round, not floor)", () => {
		const grid = new RegularGrid(methodGridData);
		const values = new Float32Array(Array.from({ length: 64 }, (_, i) => i));
		// lat 53.4 -> row 3, lon 12.6 -> rounds to col 3  =>  index 3*8 + 3 = 27
		// (flooring would give col 2 => 26, i.e. the old half-cell offset)
		expect(grid.getInterpolatedValue(values, 53.4, 12.6, 'nearest')).toBe(27);
	});

	// A gentle ramp quantised to 0.05 (temperature scalefactor 20). When a colour
	// breakpoint coincides with the plateau value, float noise in the sampler
	// used to dither the bucket and speckle the band edge.
	const quantizedRamp = () => {
		const nx = 80;
		const ny = 6;
		const grid = new RegularGrid({
			type: 'regular',
			nx,
			ny,
			lonMin: 0,
			latMin: 0,
			dx: 0.02,
			dy: 0.02
		});
		const values = new Float32Array(nx * ny);
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++) values[j * nx + i] = Math.round((14 + 0.002 * i) / 0.05) * 0.05;
		return { grid, values, nx };
	};

	test("'cubic' does not overshoot the local data range", () => {
		const { grid, values, nx } = quantizedRamp();
		for (let s = 0; s < 400; s++) {
			const lon = (s / 400) * (nx - 1) * 0.02;
			const v = grid.getInterpolatedValue(values, 0.05, lon, 'cubic');
			// data is in [14.0, 14.15]; Catmull-Rom overshoot must be clamped away
			expect(v).toBeGreaterThanOrEqual(14.0);
			expect(v).toBeLessThanOrEqual(14.15);
		}
	});

	test("'monotone' is shape-preserving: no overshoot and stays monotonic", () => {
		const { grid, values, nx } = quantizedRamp();
		let prev = -Infinity;
		for (let s = 0; s < 400; s++) {
			const lon = (s / 400) * (nx - 1) * 0.02;
			const v = grid.getInterpolatedValue(values, 0.05, lon, 'monotone');
			// PCHIP cannot overshoot the surrounding samples (no clamp needed)
			expect(v).toBeGreaterThanOrEqual(14.0);
			expect(v).toBeLessThanOrEqual(14.15);
			// the field never decreases in lon, so neither may the interpolant
			expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
			prev = v;
		}
	});

	test('one-grid-point-short global grid wraps (no NaN column at the antimeridian)', () => {
		// dwd_icon_eps shape: 0.25° grid stored one point short (nx=1439, span 359.75°).
		// The old hardcoded 359.875 threshold left this un-wrapped, producing a
		// missing column at the antimeridian.
		const nx = 1439;
		const ny = 721;
		const grid = new RegularGrid({
			type: 'regular',
			nx,
			ny,
			lonMin: -180,
			latMin: -90,
			dx: 0.25,
			dy: 0.25
		});
		const values = new Float32Array(nx * ny).fill(7);
		// Longitudes inside the wrapped final cell (179.5°..180°) must resolve, not NaN.
		for (const lon of [179.5, 179.6, 179.75, 179.9, 179.99]) {
			expect(isFinite(grid.getInterpolatedValue(values, 0, lon, 'linear'))).toBe(true);
		}
	});

	test('complete global grid keeps a full-width final cell at the antimeridian', () => {
		// ncep_gefs025/ncep_gfs025 shape: complete 0.25° grid (nx=1440, span 360°).
		// Its final cell must not be widened to 2*dx — doing so shifts the last
		// column and smears the data near the seam. A linear ramp in longitude
		// must stay linear right up to the seam.
		const nx = 1440;
		const ny = 4;
		const grid = new RegularGrid({
			type: 'regular',
			nx,
			ny,
			lonMin: -180,
			latMin: -1,
			dx: 0.25,
			dy: 0.25
		});
		// value == longitude index, so the seam wraps 1439 -> 0.
		const values = new Float32Array(nx * ny);
		for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) values[j * nx + i] = i;
		// At the last node (179.75° == column 1439) we should read ~1439 exactly,
		// not a value pulled halfway toward column 0 by a doubled cell.
		expect(grid.getInterpolatedValue(values, -0.5, 179.75, 'linear')).toBeCloseTo(1439, 5);
		// Halfway across the final cell wraps toward column 0: mean of 1439 and 0.
		expect(grid.getInterpolatedValue(values, -0.5, 179.875, 'linear')).toBeCloseTo(1439 / 2, 5);
	});

	test('global grid starting east of -180 wraps west of its first column', () => {
		// Half a step east of -180 like meteofrance_wave and kma_gdps: columns at
		// -175, -165, ... 175, so -180 lies halfway between the last and the first
		const nx = 36;
		const grid = new RegularGrid({
			type: 'regular',
			nx,
			ny: 3,
			lonMin: -175,
			latMin: 0,
			dx: 10,
			dy: 10
		});
		// value == 100 * row + column
		const values = Float32Array.from({ length: nx * 3 }, (_, i) => {
			return 100 * Math.floor(i / nx) + (i % nx);
		});
		for (const method of ['linear', 'nearest', 'cubic', 'monotone'] as const) {
			for (const lat of [0, 10]) {
				expect(grid.getInterpolatedValue(values, lat, -178, method)).toBe(
					grid.getInterpolatedValue(values, lat, 182, method)
				);
			}
		}
		// Row 1, between column 35 (weight 0.3) and column 0 (weight 0.7)
		expect(grid.getInterpolatedValue(values, 10, -178, 'linear')).toBeCloseTo(110.5, 5);
		expect(grid.getInterpolatedValue(values, 10, -178, 'nearest')).toBe(100);
		expect(grid.getInterpolatedValue(values, 10, -180 + 1e-3, 'nearest')).toBe(100);
	});

	test('nodes return their own value on a grid step that is not a binary fraction', () => {
		// cmc_gem_gdps_15km longitudes
		const nx = 2400;
		const dx = 0.15;
		const grid = new RegularGrid({
			type: 'regular',
			nx,
			ny: 2,
			lonMin: -180,
			latMin: 0,
			dx,
			dy: dx
		});
		const values = Float32Array.from({ length: nx * 2 }, (_, i) => i % nx);
		for (let i = 0; i < nx; i++) {
			const lon = -180 + dx * i;
			expect(grid.getInterpolatedValue(values, 0, lon, 'nearest')).toBe(i);
			expect(grid.getInterpolatedValue(values, 0, lon, 'linear')).toBeCloseTo(i, 4);
		}
	});
});

describe('RegularGrid.renderTile', () => {
	const methods: InterpolationMethod[] = ['nearest', 'linear', 'cubic', 'monotone'];

	// A field with a slope, a patch without data and a single missing node
	const field = (nx: number, ny: number): Float32Array =>
		Float32Array.from({ length: nx * ny }, (_, i) => {
			const column = i % nx;
			const row = Math.floor(i / nx);
			if (i === 2 * nx + 3 || (column % 16 > 11 && row % 16 > 11)) return NaN;
			return (
				Math.round(20 * (3 * Math.sin(column / 3) + 2 * Math.cos(row / 2) + 0.1 * column)) / 20
			);
		});

	// The values the worker samples for the tile one pixel at a time
	const sampledTile = (
		grid: RegularGrid,
		values: Float32Array,
		x: number,
		y: number,
		z: number,
		tileSize: number,
		method: InterpolationMethod
	): Float64Array => {
		const sampled = new Float64Array(tileSize * tileSize);
		for (let i = 0; i < tileSize; i++) {
			const lat = tile2lat(y + (i + 0.5) / tileSize, z);
			for (let j = 0; j < tileSize; j++) {
				const lon = tile2lon(x + (j + 0.5) / tileSize, z);
				sampled[i * tileSize + j] = grid.getInterpolatedValue(values, lat, lon, method);
			}
		}
		return sampled;
	};

	const expectSameAsSampled = (
		grid: RegularGrid,
		values: Float32Array,
		x: number,
		y: number,
		z: number,
		tileSize = 64
	): void => {
		for (const method of methods) {
			const tile = grid.renderTile(values, x, y, z, tileSize, method);
			expect(tile).toEqual(sampledTile(grid, values, x, y, z, tileSize, method));
			expect(tile.some((value) => isFinite(value))).toBe(true);
		}
	};

	test('holds the sampled value of every pixel, NaN beside the grid and where data is missing', () => {
		// [0°, 30°] x [40°, 60°]: the z4 tile 8/5 reaches past it on every side but the west
		const data: RegularGridData = {
			type: 'regular',
			nx: 61,
			ny: 41,
			lonMin: 0,
			latMin: 40,
			dx: 0.5,
			dy: 0.5
		};
		const grid = new RegularGrid(data);
		const values = field(data.nx, data.ny);
		expectSameAsSampled(grid, values, 8, 5, 4);
		const tile = grid.renderTile(values, 8, 5, 4, 64, 'linear');
		expect(tile.some((value) => isNaN(value))).toBe(true);
		// a tile beside the grid is empty
		expect(grid.renderTile(values, 0, 5, 4, 64, 'linear').every((value) => isNaN(value))).toBe(
			true
		);
	});

	test('rows stored north-to-south', () => {
		const data: RegularGridData = {
			type: 'regular',
			nx: 61,
			ny: 41,
			lonMin: 0,
			latMin: 60,
			dx: 0.5,
			dy: -0.5
		};
		expectSameAsSampled(new RegularGrid(data), field(data.nx, data.ny), 8, 5, 4);
	});

	test('a part of the grid', () => {
		const data: RegularGridData = {
			type: 'regular',
			nx: 61,
			ny: 41,
			lonMin: 0,
			latMin: 40,
			dx: 0.5,
			dy: 0.5
		};
		const ranges = [
			{ start: 6, end: 36 },
			{ start: 10, end: 50 }
		];
		expectSameAsSampled(new RegularGrid(data, ranges), field(40, 30), 8, 5, 4);
	});

	test('global grids across the antimeridian', () => {
		// complete, stored one node short of the seam, and starting east of -180
		const grids: RegularGridData[] = [
			{ type: 'regular', nx: 144, ny: 73, lonMin: -180, latMin: -90, dx: 2.5, dy: 2.5 },
			{ type: 'regular', nx: 143, ny: 73, lonMin: -180, latMin: -90, dx: 2.5, dy: 2.5 },
			{ type: 'regular', nx: 144, ny: 73, lonMin: -179, latMin: -90, dx: 2.5, dy: 2.5 }
		];
		for (const data of grids) {
			const grid = new RegularGrid(data);
			const values = field(data.nx, data.ny);
			// the whole world, then the tiles on either side of the antimeridian
			expectSameAsSampled(grid, values, 0, 0, 0);
			expectSameAsSampled(grid, values, 0, 1, 2);
			expectSameAsSampled(grid, values, 3, 1, 2);
		}
	});
});

describe('ProjectionGrid', () => {
	test('construction, bounds and center', () => {
		const grid = new ProjectionGrid(projectedGridData);
		const bounds = grid.getBounds();
		expect(bounds).toHaveLength(4);
		expect(bounds[0]).toBeCloseTo(10, 3);
		expect(bounds[1]).toBeCloseTo(49.992, 3); // latMin is a bit smaller than the specified latMin, because it is matched the next available value on the projection grid ???
		expect(bounds[2]).toBeCloseTo(11.426, 3); // approximate longitude max
		expect(bounds[3]).toBeCloseTo(50.899, 3); // approximate latitude max

		const center = grid.getCenter();
		expect(center.lng).toBeCloseTo(10.71, 2);
		expect(center.lat).toBeCloseTo(50.45, 2);
	});

	test('construction, bounds and center for partial grid', () => {
		const ranges: DimensionRange[] = [
			{ start: 0, end: 5 },
			{ start: 0, end: 5 }
		];
		const grid = new ProjectionGrid(projectedGridData, ranges);
		const bounds = grid.getBounds();
		// bounds should be smaller than the full grid
		expect(bounds).toHaveLength(4);
		expect(bounds[0]).toBeCloseTo(10, 3);
		expect(bounds[1]).toBeCloseTo(49.998, 3); // FIXME: Why is this not the same as above?
		expect(bounds[2]).toBeCloseTo(10.706, 3); // approximate longitude max
		expect(bounds[3]).toBeCloseTo(50.45, 3); // approximate latitude max

		const center = grid.getCenter();
		expect(center.lng).toBeCloseTo(10.35, 2);
		expect(center.lat).toBeCloseTo(50.22, 2);
	});

	test('linear interpolation', () => {
		const grid = new ProjectionGrid(projectedGridData);
		const values = new Float32Array(Array.from({ length: 100 }, (_, index) => index));

		// Test a point that should be within the grid
		const result = grid.getLinearInterpolatedValue(values, 50.001, 10.001);
		expect(result).toBeCloseTo(0.118, 3);
	});

	test('linear interpolation for partial grid', () => {
		const ranges: DimensionRange[] = [
			{ start: 0, end: 5 },
			{ start: 0, end: 5 }
		];
		const grid = new ProjectionGrid(projectedGridData, ranges);
		const values = new Float32Array([
			...Array.from({ length: 5 }, (_, index) => index),
			...Array.from({ length: 5 }, (_, index) => index + 10),
			...Array.from({ length: 5 }, (_, index) => index + 20),
			...Array.from({ length: 5 }, (_, index) => index + 30),
			...Array.from({ length: 5 }, (_, index) => index + 40)
		]);

		// Test a point that should be within the grid
		const result = grid.getLinearInterpolatedValue(values, 50.001, 10.001);
		expect(result).toBeCloseTo(0.118, 3);
	});

	test('returns NaN for out-of-bounds in projected grid', () => {
		const grid = new ProjectionGrid(projectedGridData);
		const values = new Float32Array(Array.from({ length: 100 }, (_, index) => index));

		// Test points outside the grid
		expect(grid.getLinearInterpolatedValue(values, 48, 10)).toBeNaN();
	});

	test('getCoveringRanges returns valid ranges', () => {
		const grid = new ProjectionGrid(projectedGridData);
		const ranges = grid.getCoveringRanges(49.9, 9.9, 50.1, 10.1);

		expect(ranges).toHaveLength(2);
		expect(ranges[0].start).toBeGreaterThanOrEqual(0);
		expect(ranges[0].end).toBeLessThanOrEqual(projectedGridData.ny);
		expect(ranges[1].start).toBeGreaterThanOrEqual(0);
		expect(ranges[1].end).toBeLessThanOrEqual(projectedGridData.nx);
		expect(ranges[0].start).toBeLessThanOrEqual(ranges[0].end);
		expect(ranges[1].start).toBeLessThanOrEqual(ranges[1].end);
	});
});

// One projection of every kind, with the constants of a domain that uses it
const projections: ProjectionData[] = [
	{ name: 'RotatedLatLonProjection', rotatedLat: -35, rotatedLon: -8 },
	{
		name: 'LambertConformalConicProjection',
		λ0: 17,
		ϕ0: 46.244,
		ϕ1: 46.244,
		ϕ2: 46.244,
		radius: 6371229
	},
	{ name: 'LambertAzimuthalEqualAreaProjection', λ0: -2.5, ϕ1: 54.9, radius: 6371229 },
	{ name: 'StereographicProjection', latitude: 90, longitude: 249 }
];

describe('Projection lattice steps', () => {
	test('give the position of forward to the last bit', () => {
		const terms = new Float64Array(6);
		const position = new Float64Array(2);
		for (const projection of [...projections.map(createProjection), new MercatorProjection()]) {
			for (let lat = -80; lat <= 85; lat += 7.3) {
				for (let lon = -180; lon < 180; lon += 11.7) {
					// written behind other numbers, as the terms of a tile's columns are
					projection.latitudeTerms(lat, terms, 0);
					projection.longitudeTerms(lon, terms, 4);
					projection.forwardTerms(terms[0], terms[1], terms[4], terms[5], position);
					expect([...position]).toEqual(projection.forward(lat, lon));
				}
			}
		}
	});
});

describe('ProjectionGrid.renderTile', () => {
	const methods: InterpolationMethod[] = ['nearest', 'linear', 'cubic', 'monotone'];
	const nx = 60;
	const ny = 50;

	// A field with a slope, a patch without data and a single missing node
	const values = Float32Array.from({ length: nx * ny }, (_, i) => {
		const column = i % nx;
		const row = Math.floor(i / nx);
		if (i === 2 * nx + 3 || (column % 16 > 11 && row % 16 > 11)) return NaN;
		return Math.round(20 * (3 * Math.sin(column / 3) + 2 * Math.cos(row / 2) + 0.1 * column)) / 20;
	});

	test('holds the sampled value of every pixel, NaN beside the grid and where data is missing', () => {
		for (const projection of projections) {
			// 60 x 50 points of 0.2° or 20 km from 48°N 2°E on, and the z4 tile
			// around the middle of them, which reaches past the grid
			const rotated = projection.name === 'RotatedLatLonProjection';
			const data: ProjectionGridFromGeographicOrigin = {
				type: 'projectedFromGeographicOrigin',
				nx,
				ny,
				latitude: 48,
				longitude: 2,
				dx: rotated ? 0.2 : 20000,
				dy: rotated ? 0.2 : 20000,
				projection
			};
			const grid = new ProjectionGrid(data);
			const centre = grid.getCenter();
			const [z, tileSize] = [4, 64];
			const x = Math.floor(lon2tile(centre.lng, z));
			const y = Math.floor(lat2tile(centre.lat, z));
			for (const method of methods) {
				const sampled = new Float64Array(tileSize * tileSize);
				for (let i = 0; i < tileSize; i++) {
					const lat = tile2lat(y + (i + 0.5) / tileSize, z);
					for (let j = 0; j < tileSize; j++) {
						const lon = tile2lon(x + (j + 0.5) / tileSize, z);
						// a point beside the grid samples as `undefined` with 'nearest'
						sampled[i * tileSize + j] = grid.getInterpolatedValue(values, lat, lon, method) ?? NaN;
					}
				}
				const tile = grid.renderTile(values, x, y, z, tileSize, method);
				expect(tile, `${projection.name} ${method}`).toEqual(sampled);
				expect(tile.filter((value) => isFinite(value)).length).toBeGreaterThan(300);
				expect(tile.some((value) => isNaN(value))).toBe(true);
			}
		}
	});

	test('a part of the grid', () => {
		const data: ProjectionGridFromGeographicOrigin = {
			type: 'projectedFromGeographicOrigin',
			nx,
			ny,
			latitude: 48,
			longitude: 2,
			dx: 20000,
			dy: 20000,
			projection: projections[1]
		};
		const ranges = [
			{ start: 5, end: 45 },
			{ start: 10, end: 50 }
		];
		const grid = new ProjectionGrid(data, ranges);
		const part = values.subarray(0, 40 * 40);
		const tile = grid.renderTile(part, 8, 5, 4, 32, 'linear');
		for (let i = 0; i < 32; i++) {
			for (let j = 0; j < 32; j++) {
				const lat = tile2lat(5 + (i + 0.5) / 32, 4);
				const lon = tile2lon(8 + (j + 0.5) / 32, 4);
				expect(tile[i * 32 + j]).toEqual(grid.getInterpolatedValue(part, lat, lon, 'linear'));
			}
		}
		expect(tile.some((value) => isFinite(value))).toBe(true);
	});
});

describe('getCellPolygon', () => {
	type Ring = Array<[number, number]>;

	/** Every node holds its own index, so equal samples mean the same node. */
	const indexValues = (n: number): Float32Array =>
		new Float32Array(Array.from({ length: n }, (_, i) => i));

	/** Ray casting on a closed ring. */
	const ringContains = (ring: Ring, lon: number, lat: number): boolean => {
		let inside = false;
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const [xi, yi] = ring[i];
			const [xj, yj] = ring[j];
			if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
				inside = !inside;
			}
		}
		return inside;
	};

	/**
	 * The cell is a closed ring around the point over which `nearest` reads the
	 * node it reads at the point, and another node just outside every edge
	 * wherever the grid has data there.
	 */
	const expectNearestCell = (
		grid: GridInterface,
		values: Float32Array,
		lat: number,
		lon: number
	): Ring => {
		const ring = grid.getCellPolygon(lat, lon);
		expect(ring).not.toBeNull();
		if (!ring) throw new Error('unreachable');
		expect(ring).toHaveLength(5);
		expect(ring[0]).toEqual(ring[4]);
		expect(ringContains(ring, lon, lat)).toBe(true);

		// Cells may run past ±180°; the grids expect normalized longitudes
		const nearest = (y: number, x: number): number =>
			grid.getInterpolatedValue(values, y, normalizeLon(x), 'nearest');
		const node = nearest(lat, lon);
		expect(isFinite(node)).toBe(true);

		const corners = ring.slice(0, 4);
		const centre = corners.reduce(([x, y], [cx, cy]) => [x + cx / 4, y + cy / 4], [0, 0]);
		for (const [cx, cy] of corners) {
			// Just inside the corner
			expect(nearest(cy + (centre[1] - cy) * 0.02, cx + (centre[0] - cx) * 0.02)).toBe(node);
		}
		for (let i = 0; i < 4; i++) {
			const [ax, ay] = corners[i];
			const [bx, by] = corners[(i + 1) % 4];
			const mx = (ax + bx) / 2;
			const my = (ay + by) / 2;
			// Just outside the edge, unless that is past a pole
			const outsideLat = my + (my - centre[1]) * 0.02;
			if (Math.abs(outsideLat) > 90) continue;
			const outside = nearest(outsideLat, mx + (mx - centre[0]) * 0.02);
			if (isFinite(outside)) expect(outside).not.toBe(node);
		}
		return ring;
	};

	test('regular grid: half a step around the nearest node', () => {
		const grid = new RegularGrid(gridData);
		// The nearest node of (52.3, 11.6) is at lat 52, lon 12
		expect(expectNearestCell(grid, indexValues(30), 52.3, 11.6)).toEqual([
			[11.5, 51],
			[12.5, 51],
			[12.5, 53],
			[11.5, 53],
			[11.5, 51]
		]);
	});

	test('regular grid: edge cells span what nearest sampling reads', () => {
		const grid = new RegularGrid(gridData);
		const values = indexValues(30);
		// Nothing before the first node
		expect(expectNearestCell(grid, values, 50.3, 10.2)).toEqual([
			[10, 50],
			[10.5, 50],
			[10.5, 51],
			[10, 51],
			[10, 50]
		]);
		// The last node is read up to a whole step past it
		expect(expectNearestCell(grid, values, 55.9, 19.8)).toEqual([
			[18.5, 53],
			[20, 53],
			[20, 56],
			[18.5, 56],
			[18.5, 53]
		]);
		expect(grid.getCellPolygon(49, 11)).toBeNull();
		expect(grid.getCellPolygon(52, 20)).toBeNull();
	});

	test('regular grid: rows stored north-to-south', () => {
		const grid = new RegularGrid(gridDataNegDy);
		// The last row (index 2) is the southern one at lat 52 and, being last,
		// reaches a whole step south
		expect(expectNearestCell(grid, indexValues(30), 52.3, 11.6)).toEqual([
			[11.5, 50],
			[12.5, 50],
			[12.5, 53],
			[11.5, 53],
			[11.5, 50]
		]);
	});

	test('regular grid: partial grid', () => {
		const grid = new RegularGrid(gridData, [
			{ start: 0, end: 3 },
			{ start: 0, end: 4 }
		]);
		expect(expectNearestCell(grid, indexValues(12), 52, 13.4)).toEqual([
			[12.5, 51],
			[14, 51],
			[14, 53],
			[12.5, 53],
			[12.5, 51]
		]);
	});

	test('regular grid: global grid cells cross the antimeridian', () => {
		const grid = new RegularGrid({
			type: 'regular',
			nx: 36,
			ny: 18,
			lonMin: -180,
			latMin: -90,
			dx: 10,
			dy: 10
		});
		const values = indexValues(36 * 18);
		// (0, 178) reads the seam node (index 0) from the east: the cell is drawn
		// around lon 180, on the side of the point
		expect(expectNearestCell(grid, values, 0, 178)).toEqual([
			[175, -5],
			[185, -5],
			[185, 5],
			[175, 5],
			[175, -5]
		]);
		expect(expectNearestCell(grid, values, 0, -178)).toEqual([
			[-185, -5],
			[-175, -5],
			[-175, 5],
			[-185, 5],
			[-185, -5]
		]);
	});

	test('regular grid: global grid starting east of -180', () => {
		const grid = new RegularGrid({
			type: 'regular',
			nx: 36,
			ny: 18,
			lonMin: -175,
			latMin: -85,
			dx: 10,
			dy: 10
		});
		const values = indexValues(36 * 18);
		expect(expectNearestCell(grid, values, 1, -178)).toEqual([
			[-180, 0],
			[-170, 0],
			[-170, 10],
			[-180, 10],
			[-180, 0]
		]);
	});

	test('regular grid: stored one node short of the seam, the gap is split between its neighbours', () => {
		// 7 nodes 45° apart from -180 to 90: the step back to -180 is 90°, two steps
		const grid = new RegularGrid({
			type: 'regular',
			nx: 7,
			ny: 3,
			lonMin: -180,
			latMin: -45,
			dx: 45,
			dy: 45
		});
		const values = indexValues(21);
		// West of the gap's middle the last node (lon 90) is read
		expect(expectNearestCell(grid, values, 0, 100)).toEqual([
			[67.5, -22.5],
			[135, -22.5],
			[135, 22.5],
			[67.5, 22.5],
			[67.5, -22.5]
		]);
		// East of it the seam node (lon 180 ≡ -180), approached from either side
		expect(expectNearestCell(grid, values, 0, 150)).toEqual([
			[135, -22.5],
			[202.5, -22.5],
			[202.5, 22.5],
			[135, 22.5],
			[135, -22.5]
		]);
		expect(expectNearestCell(grid, values, 0, -170)).toEqual([
			[-225, -22.5],
			[-157.5, -22.5],
			[-157.5, 22.5],
			[-225, 22.5],
			[-225, -22.5]
		]);
	});

	test('projected grid: a rectangle in projected space around the nearest node', () => {
		const grid = new ProjectionGrid(projectedGridData);
		const values = indexValues(100);
		const ring = expectNearestCell(grid, values, 50.3, 10.4);
		// 10 km cells: ~0.09° tall and ~0.14° wide at 50°N
		const lons = ring.map(([lon]) => lon);
		const lats = ring.map(([, lat]) => lat);
		expect(Math.max(...lats) - Math.min(...lats)).toBeCloseTo(0.09, 2);
		expect(Math.max(...lons) - Math.min(...lons)).toBeCloseTo(0.14, 2);
		// Far edge: the last column is read up to a whole step past its node
		expectNearestCell(grid, values, 50.02, 11.35);
		expect(grid.getCellPolygon(49, 10)).toBeNull();
	});

	test('gaussian grid: a row tall, a row step wide, drawn on the side of the point', () => {
		const data: GaussianGridData = {
			type: 'gaussian',
			nx: 208,
			ny: 1,
			gaussianGridLatitudeLines: 4
		};
		const grid = new GaussianGrid(data);
		const values = indexValues(208);
		const width = (ring: Ring): number =>
			Math.max(...ring.map(([lon]) => lon)) - Math.min(...ring.map(([lon]) => lon));
		// Rows thin out towards the poles, so their cells widen: 20 nodes at the
		// top row against 32 at the equator
		expect(width(expectNearestCell(grid, values, 80, 12))).toBeCloseTo(18);
		expect(width(expectNearestCell(grid, values, 5, 12))).toBeCloseTo(11.25);
		// The seam node (lon 180) is drawn around whichever side the point is on
		expect(expectNearestCell(grid, values, 5, 179).map(([lon]) => lon)).toEqual([
			174.375, 185.625, 185.625, 174.375, 174.375
		]);
		expect(expectNearestCell(grid, values, 5, -179)[0][0]).toBe(-185.625);
	});

	test('gaussian grid: past the outermost rows, the nearest row is the outermost one up to the pole', () => {
		const data: GaussianGridData = {
			type: 'gaussian',
			nx: 208,
			ny: 1,
			gaussianGridLatitudeLines: 4
		};
		const grid = new GaussianGrid(data);
		const values = indexValues(208);
		// 20 nodes in each outermost row: indices 0-19 in the north, 188-207 in the south
		for (const [lat, first] of [
			[88, 0],
			[-88, 188]
		]) {
			const node = grid.getInterpolatedValue(values, lat, 12, 'nearest');
			expect(node).toBeGreaterThanOrEqual(first);
			expect(node).toBeLessThan(first + 20);

			const ring = grid.getCellPolygon(lat, 12);
			if (!ring) throw new Error('no cell');
			expect(ring[0]).toEqual(ring[4]);
			expect(ringContains(ring, 12, lat)).toBe(true);
			const lats = ring.map(([, cellLat]) => cellLat);
			expect(Math.max(...lats.map(Math.abs))).toBe(90);
		}
	});

	test('regular grid: a node row on a pole ends at the pole', () => {
		const grid = new RegularGrid({
			type: 'regular',
			nx: 36,
			ny: 19,
			lonMin: -180,
			latMin: -90,
			dx: 10,
			dy: 10
		});
		const lats = (lat: number): number[] =>
			(grid.getCellPolygon(lat, 5) ?? []).map(([, cellLat]) => cellLat);
		expect(Math.min(...lats(89))).toBe(85);
		expect(Math.max(...lats(89))).toBe(90);
		expect(Math.min(...lats(-89))).toBe(-90);
	});

	test('projected grid: a cell containing the pole closes over it', () => {
		const rdps = domainOptions.find((d) => d.value === 'cmc_gem_rdps_10km');
		const grid = new ProjectionGrid(rdps?.grid as AnyProjectionGridData);
		const ring = grid.getCellPolygon(89.999, 0);
		if (!ring) throw new Error('no cell');
		expect(ring[0]).toEqual(ring.at(-1));
		expect(Math.max(...ring.map(([, lat]) => lat))).toBe(90);
		// The ring spans one turn round the pole; on that turn it holds the point
		const lons = ring.map(([lon]) => lon);
		const lon = Math.min(...lons) + normalizeLon(0 - Math.min(...lons) - 180) + 180;
		expect(ringContains(ring, lon, 89.999)).toBe(true);
		// Cells off the pole stay plain four-corner rings
		expect(grid.getCellPolygon(85, 0)).toHaveLength(5);
	});
});
