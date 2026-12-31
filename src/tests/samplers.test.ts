import type { GridInterface } from '../grids/interface';
import { RegularGrid } from '../grids/regular';
import { type GridPointSource, generateGridPoints } from '../utils/grid-points';
import { createSamplers, renderTileLayers } from '../utils/samplers';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader, PbfWriter } from 'pbf';
import { describe, expect, it } from 'vitest';

import type { Bounds, Domain, GridData, LayerRenderData } from '../types';

// Two regular grids: a fine 11×11 one spanning [-5,5]² whose data is only valid
// in the central 5×5 block (lon/lat -2..2, the rest NaN like a reprojected
// domain's padding), and a coarse global one that has data everywhere.
const fineGridData: GridData = {
	type: 'regular',
	nx: 11,
	ny: 11,
	latMin: -5,
	lonMin: -5,
	dx: 1,
	dy: 1,
	zoom: 1
};
const globalGridData: GridData = {
	type: 'regular',
	nx: 36,
	ny: 18,
	latMin: -90,
	lonMin: -180,
	dx: 10,
	dy: 10,
	zoom: 1
};

const fullRanges = (grid: GridData) => [
	{ start: 0, end: grid.ny! },
	{ start: 0, end: grid.nx! }
];

const fineLayer = (fill: (values: Float32Array) => void, directions?: number): LayerRenderData => {
	const values = new Float32Array(121).fill(NaN);
	fill(values);
	return {
		domain: { value: 'fine', grid: fineGridData } as Domain,
		data: {
			values,
			directions: directions === undefined ? undefined : new Float32Array(121).fill(directions)
		},
		ranges: fullRanges(fineGridData)
	};
};
const globalLayer = (value: number, direction?: number): LayerRenderData => ({
	domain: { value: 'global', grid: globalGridData } as Domain,
	data: {
		values: new Float32Array(36 * 18).fill(value),
		directions: direction === undefined ? undefined : new Float32Array(36 * 18).fill(direction)
	},
	ranges: fullRanges(globalGridData)
});
const fillCentre = (values: Float32Array) => {
	for (let yy = 3; yy <= 7; yy++) for (let xx = 3; xx <= 7; xx++) values[yy * 11 + xx] = 10;
};

describe('createSamplers – values', () => {
	const { sampleValue } = createSamplers([fineLayer(fillCentre), globalLayer(0)], 'linear');

	it('returns the fine value where the fine layer has data', () => {
		expect(sampleValue(0, 0)).toBeCloseTo(10, 5);
	});

	it('falls through to the coarse layer in the fine layer’s NaN padding', () => {
		expect(sampleValue(0, 4)).toBe(0);
	});

	it('falls through to the coarse layer outside the fine grid', () => {
		expect(sampleValue(0, 30)).toBe(0);
	});
});

describe('createSamplers – threshold values', () => {
	// Each layer's file has its own scale factor: the fine one stores 1/20ths,
	// the coarse one halves, so their half-quantum offsets differ (0.025 vs 0.25).
	const withScale = (layer: LayerRenderData, scaleFactor: number): LayerRenderData => ({
		...layer,
		data: { ...layer.data, scaleFactor }
	});
	const { sampleThresholdValue } = createSamplers(
		[withScale(fineLayer(fillCentre), 20), withScale(globalLayer(0), 2)],
		'linear'
	);

	it('offsets by the fine layer’s half quantum where the fine layer supplies the value', () => {
		expect(sampleThresholdValue(0, 0)).toBeCloseTo(10.025, 5);
	});

	it('offsets by the coarse layer’s half quantum where the value falls through', () => {
		expect(sampleThresholdValue(0, 30)).toBeCloseTo(0.25, 5);
	});

	it('stays NaN where no layer has data', () => {
		const { sampleThresholdValue } = createSamplers([fineLayer(fillCentre)], 'linear');
		expect(sampleThresholdValue(0, 30)).toBeNaN();
	});
});

describe('createSamplers – vectors', () => {
	const { sampleVector } = createSamplers(
		[fineLayer(fillCentre, 0), globalLayer(10, 90)],
		'linear'
	);

	it('returns the fine vector where the fine layer has data', () => {
		const { value, direction } = sampleVector(0, 0);
		expect(value).toBeCloseTo(10, 5);
		expect(direction).toBeCloseTo(0, 5);
	});

	it('falls through to the coarse vector beyond the fine data', () => {
		const { value, direction } = sampleVector(0, 30);
		expect(value).toBeCloseTo(10, 5);
		expect(direction).toBeCloseTo(90, 5);
	});

	it('skips layers without directions', () => {
		const { sampleVector } = createSamplers([fineLayer(fillCentre), globalLayer(10, 90)], 'linear');
		expect(sampleVector(0, 0).direction).toBeCloseTo(90, 5);
	});
});

describe('generateGridPoints across seamless layers', () => {
	const decodeGrid = (sources: GridPointSource[]) => {
		const pbf = new PbfWriter();
		generateGridPoints(pbf, sources, 0, 0, 0, undefined);
		const layer = new VectorTile(new PbfReader(pbf.finish())).layers['grid'];
		const values: number[] = [];
		for (let i = 0; i < (layer?.length ?? 0); i++) {
			values.push(layer.feature(i).properties.value as number);
		}
		return values.sort((a, b) => a - b);
	};

	it('drops coarse points already covered by a finer domain', () => {
		const fineGrid = {
			getLinearInterpolatedValue: (_arr: Float32Array, lat: number, lon: number) =>
				Math.abs(lat) <= 5 && Math.abs(lon) <= 5 ? 100 : NaN,
			forEachPoint: (cb: (p: { index: number; lat: number; lon: number }) => void) => {
				cb({ index: 0, lat: 0, lon: 0 });
			}
		} as unknown as GridInterface;
		const coarseGrid = {
			getLinearInterpolatedValue: () => 50,
			forEachPoint: (cb: (p: { index: number; lat: number; lon: number }) => void) => {
				cb({ index: 0, lat: 0, lon: 0 }); // inside fine → should be masked
				cb({ index: 1, lat: 0, lon: 50 }); // outside fine → should remain
			}
		} as unknown as GridInterface;

		const values = decodeGrid([
			{ grid: fineGrid, values: new Float32Array([100]) },
			{ grid: coarseGrid, values: new Float32Array([50, 50]) }
		]);

		// Fine point (100) plus the uncovered coarse point (50); the coarse point that
		// coincides with the fine domain is masked out.
		expect(values).toEqual([50, 100]);
	});
});

describe('generateGridPoints with a clipping box', () => {
	// Tile 0/0/0 of the 10° global grid, whose values are the node indices
	const clippedNodes = (bounds: Bounds) => {
		const pbf = new PbfWriter();
		const source = {
			grid: new RegularGrid(globalGridData),
			values: Float32Array.from({ length: 36 * 18 }, (_, i) => i)
		};
		generateGridPoints(pbf, [source], 0, 0, 0, { bounds, fillRule: 'nonzero' });
		const layer = new VectorTile(new PbfReader(pbf.finish())).layers['grid'];
		return Array.from({ length: layer?.length ?? 0 }, (_, i) => {
			const index = layer.feature(i).properties.value as number;
			return [-180 + 10 * (index % 36), -90 + 10 * Math.floor(index / 36)];
		});
	};

	it('draws only the points inside the box on a global grid', () => {
		expect(clippedNodes([-5, 45, 15, 65])).toEqual([
			[0, 50],
			[10, 50],
			[0, 60],
			[10, 60]
		]);
	});

	it('draws both sides of a box across the antimeridian', () => {
		expect(clippedNodes([165, -5, -165, 5])).toEqual([
			[-180, 0],
			[-170, 0],
			[170, 0]
		]);
	});
});

describe('sampleCell', () => {
	it('outlines the cell of the layer the value comes from', () => {
		const { sampleCell } = createSamplers([fineLayer(fillCentre), globalLayer(1)], 'nearest');
		// Inside the fine data: its 1° cell
		expect(sampleCell(0.2, 0.3)).toEqual([
			[-0.5, -0.5],
			[0.5, -0.5],
			[0.5, 0.5],
			[-0.5, 0.5],
			[-0.5, -0.5]
		]);
		// Over the fine grid's NaN padding the global layer supplies the value,
		// and so the cell
		expect(sampleCell(0.2, 4)).toEqual([
			[-5, -5],
			[5, -5],
			[5, 5],
			[-5, 5],
			[-5, -5]
		]);
	});

	it('is undefined where no layer has data', () => {
		const { sampleCell } = createSamplers([fineLayer(fillCentre)], 'nearest');
		expect(sampleCell(0.2, 4)).toBeUndefined();
	});
});

describe('renderTileLayers', () => {
	// Grids that only rasterise: each returns its raster and counts the call.
	const rasterGrid = (raster: number[], calls: number[], index: number) =>
		({
			renderTile: () => {
				calls[index]++;
				return Float32Array.from(raster);
			}
		}) as unknown as GridInterface;
	const sources = (rasters: number[][], calls: number[]): GridPointSource[] =>
		rasters.map((raster, i) => ({
			grid: rasterGrid(raster, calls, i),
			values: new Float32Array(1)
		}));

	it('fills every pixel from the finest layer with a value there', () => {
		const calls = [0, 0, 0];
		const tile = renderTileLayers(
			sources(
				[
					[1, NaN, NaN, NaN],
					[2, 2, NaN, NaN],
					[3, 3, 3, NaN]
				],
				calls
			),
			0,
			0,
			0,
			2,
			'linear'
		)!;
		expect([...tile.values]).toEqual([1, 2, 3, NaN]);
		expect([...tile.layer!.subarray(0, 3)]).toEqual([0, 1, 2]);
		expect(calls).toEqual([1, 1, 1]);
	});

	it('leaves the coarser layers alone once the tile is full', () => {
		const calls = [0, 0];
		const tile = renderTileLayers(
			sources(
				[
					[1, 1, 1, 1],
					[2, 2, 2, 2]
				],
				calls
			),
			0,
			0,
			0,
			2,
			'linear'
		)!;
		expect([...tile.values]).toEqual([1, 1, 1, 1]);
		expect(tile.layer).toBeUndefined();
		expect(tile.only).toBe(0);
		expect(calls).toEqual([1, 0]);
	});

	it('skips a layer without values and reports the one that filled the tile', () => {
		const calls = [0, 0];
		const layers = sources(
			[
				[1, 1, 1, 1],
				[2, NaN, 2, 2]
			],
			calls
		);
		layers[0].values = new Float32Array(0);
		const tile = renderTileLayers(layers, 0, 0, 0, 2, 'linear')!;
		expect([...tile.values]).toEqual([2, NaN, 2, 2]);
		expect(tile.only).toBe(1);
		expect(calls).toEqual([0, 1]);
	});

	it('keeps double precision values when a coarser layer supplies them', () => {
		const calls = [0, 0];
		const layers = sources([[1, NaN, NaN, 1]], calls);
		layers.push({
			grid: {
				renderTile: () => Float64Array.from([0.1, 0.1, NaN, 0.1])
			} as unknown as GridInterface,
			values: new Float32Array(1)
		});
		const tile = renderTileLayers(layers, 0, 0, 0, 2, 'linear')!;
		expect([...tile.values]).toEqual([1, 0.1, NaN, 1]);
		expect([...tile.layer!.subarray(0, 2)]).toEqual([0, 1]);
	});

	it('is undefined when a layer cannot rasterise', () => {
		const calls = [0];
		const layers = sources([[1, 1, 1, 1]], calls);
		layers.push({ grid: {} as GridInterface, values: new Float32Array(1) });
		expect(renderTileLayers(layers, 0, 0, 0, 2, 'linear')).toBeUndefined();
	});
});
