import { type ResolvedClippingOptions, resolveClippingOptions } from '../utils/clipping';
import { VECTOR_TILE_EXTENT } from '../utils/constants';
import { generateContours } from '../utils/contours';
import { tile2lon } from '../utils/math';
import type { ValueSampler } from '../utils/samplers';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader, PbfWriter } from 'pbf';
import { describe, expect, it } from 'vitest';

interface Line {
	value: number;
	points: { x: number; y: number }[];
}

const contoursOf = (
	sampleValue: ValueSampler,
	x: number,
	y: number,
	z: number,
	intervals: number[],
	// cells far smaller than the lattice of these tiles: sampled fine and smoothed
	cellDegrees = 0.01,
	clippingOptions?: ResolvedClippingOptions
): Line[] => {
	const pbf = new PbfWriter();
	generateContours(pbf, sampleValue, x, y, z, cellDegrees, intervals, clippingOptions);
	const layer = new VectorTile(new PbfReader(pbf.finish())).layers.contours;
	const lines: Line[] = [];
	for (let i = 0; i < (layer?.length ?? 0); i++) {
		const feature = layer.feature(i);
		for (const points of feature.loadGeometry()) {
			lines.push({ value: Number(feature.properties.value), points });
		}
	}
	return lines;
};

/** Where the lines of a level cross a vertical line of the tile, top to bottom. */
const crossingsAt = (lines: Line[], value: number, x: number): number[] => {
	const ys: number[] = [];
	for (const line of lines) {
		if (line.value !== value) continue;
		for (let k = 1; k < line.points.length; k++) {
			const a = line.points[k - 1];
			const b = line.points[k];
			if ((a.x - x) * (b.x - x) < 0) ys.push(a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y));
		}
	}
	return ys.sort((a, b) => a - b);
};

describe('generateContours', () => {
	it('puts the isoline of a plane where the plane crosses the level', () => {
		const lines = contoursOf((_lat, lon) => lon, 1, 1, 2, [10]);
		const west = tile2lon(1, 2);
		const east = tile2lon(2, 2);
		const expected = ((-40 - west) / (east - west)) * VECTOR_TILE_EXTENT;
		const line = lines.filter((l) => l.value === -40);
		expect(line).toHaveLength(1);
		for (const point of line[0].points) expect(Math.abs(point.x - expected)).toBeLessThan(2);
	});

	it('draws the same lines either side of a tile edge', () => {
		const field: ValueSampler = (lat, lon) =>
			10 * (Math.sin(lon / 7) + Math.cos(lat / 5)) + 3 * Math.sin(lon / 1.3) * Math.sin(lat / 1.1);
		const left = contoursOf(field, 4, 3, 3, [2]);
		const right = contoursOf(field, 5, 3, 3, [2]);
		let compared = 0;
		for (const value of new Set(left.map((line) => line.value))) {
			const leftYs = crossingsAt(left, value, VECTOR_TILE_EXTENT - 0.5);
			const rightYs = crossingsAt(right, value, -0.5);
			expect(rightYs).toHaveLength(leftYs.length);
			for (let k = 0; k < leftYs.length; k++) {
				expect(Math.abs(leftYs[k] - rightYs[k])).toBeLessThan(3);
				compared++;
			}
		}
		expect(compared).toBeGreaterThan(5);
	});

	it('leaves a bump of a single sample out, and keeps a wide one as a closed ring', () => {
		// Half a lattice cell wide: no feature of the field at this zoom
		const speck: ValueSampler = (lat, lon) => (Math.hypot(lat - 20, lon + 45) < 0.15 ? 9 : 0);
		expect(contoursOf(speck, 1, 1, 2, [4])).toHaveLength(0);

		const hill: ValueSampler = (lat, lon) =>
			9 * Math.exp(-((lat - 20) ** 2 + (lon + 45) ** 2) / 60);
		const rings = contoursOf(hill, 1, 1, 2, [4]);
		expect(rings.map((ring) => ring.value).sort()).toEqual([4, 8]);
		for (const ring of rings) {
			const first = ring.points[0];
			const last = ring.points[ring.points.length - 1];
			expect(first).toEqual(last);
		}
	});

	it('keeps to the field where its cells are wider than the lattice', () => {
		// A hill of 9 falling off over a few degrees: its level 4 is a circle
		// around (20, -45), of a radius the field gives exactly. Cells this
		// wide are sampled as they are, so the ring is as wide as the field's.
		const hill: ValueSampler = (lat, lon) => 9 * Math.exp(-((lat - 20) ** 2 + (lon + 45) ** 2) / 6);
		const radius = Math.sqrt(6 * Math.log(9 / 4));
		const unitsPerDegree = VECTOR_TILE_EXTENT / (tile2lon(2, 2) - tile2lon(1, 2));
		const [ring] = contoursOf(hill, 1, 1, 2, [4], 1).filter((line) => line.value === 4);
		const xs = ring.points.map((point) => point.x);
		const width = (Math.max(...xs) - Math.min(...xs)) / unitsPerDegree;
		expect(Math.abs(width - 2 * radius)).toBeLessThan(0.05);
	});

	it('ends the lines where the data ends', () => {
		// Data west of 45°W only: the lines stop there instead of bending along the edge
		const lines = contoursOf((lat, lon) => (lon < -45 ? lat : NaN), 1, 1, 2, [10]);
		expect(lines.length).toBeGreaterThan(0);
		const edge = ((-45 - tile2lon(1, 2)) / (tile2lon(2, 2) - tile2lon(1, 2))) * VECTOR_TILE_EXTENT;
		for (const line of lines) {
			for (const point of line.points) expect(point.x).toBeLessThan(edge + 40);
		}
	});

	it('ends the lines at a clipping box without polygons', () => {
		// Isolines along the parallels of tile 2/1/1 (90°W to 0°, the equator to 66.5°N)
		const clippingOptions = resolveClippingOptions({ bounds: [-60, 15, -30, 45] });
		const lines = contoursOf((lat) => lat, 1, 1, 2, [10], 0.01, clippingOptions);
		const tileX = (lon: number): number =>
			((lon - tile2lon(1, 2)) / (tile2lon(2, 2) - tile2lon(1, 2))) * VECTOR_TILE_EXTENT;
		// the parallels inside the box, and none of those north and south of it
		expect([...new Set(lines.map((line) => line.value))].sort()).toEqual([20, 30, 40]);
		for (const line of lines) {
			for (const point of line.points) {
				expect(point.x).toBeGreaterThan(tileX(-60) - 40);
				expect(point.x).toBeLessThan(tileX(-30) + 40);
			}
		}
		// without the box they run from one edge of the tile to the other
		const unclipped = contoursOf((lat) => lat, 1, 1, 2, [10]);
		expect(
			Math.min(...unclipped.flatMap((line) => line.points.map((point) => point.x)))
		).toBeLessThan(tileX(-80));
	});
});
