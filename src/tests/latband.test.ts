import { LatBandLattice, latbandLattice, latticeStep } from '../gpu/latband-lattice';
import { latbandRanges } from '../gpu/latband-mesh';
import { GridFactory } from '../grids/factory';
import {
	type CellCentres,
	buildLatBand,
	decodeCellCentres,
	encodeCellCentres
} from '../grids/latband/centres';
import {
	buildGeometry,
	getGeometry,
	onGridLoadProgress,
	registerGeometry,
	setGeometryBuilder
} from '../grids/latband/geometry';
import type { GridLoadProgress } from '../grids/latband/geometry';
import { LatBandGrid, parseLatBand } from '../grids/latband/latband';
import { decodeMesh, encodeMesh } from '../grids/latband/mesh';
import { NO_CELL, POLYGON_CORNERS, buildCellNeighbours } from '../grids/latband/triangulation';
import type { WeatherMapLayerFileReader } from '../om-file-reader';
import { ensureData, getOrCreateState } from '../om-protocol-state';
import { lat2tile, lon2tile, tile2lat, tile2lon } from '../utils/math';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';

import type { Domain, GridData, LatBandGridData } from '../types';

const latticeRegular: GridData = {
	type: 'regular',
	nx: 36,
	ny: 18,
	latMin: -90,
	lonMin: -180,
	dx: 10,
	dy: 10
};

const D2R = Math.PI / 180;

/** The centres of a point set at a metre's precision, as a centres file holds them. */
const centresOf = (
	points: Array<[number, number]>,
	bandCount: number,
	global: boolean
): CellCentres => ({
	scale: 1e5,
	bandCount,
	global,
	lat: Int32Array.from(points, ([lat]) => Math.round(lat * 1e5)),
	lon: Int32Array.from(points, ([, lon]) => Math.round(lon * 1e5))
});

/** The cell index of a point set. */
const writeLatBand = (
	points: Array<[number, number]>,
	bandCount: number,
	global: boolean
): ArrayBuffer => buildLatBand(centresOf(points, bandCount, global)) as ArrayBuffer;

/** The centres file of a point set, as preload downloads it. */
const writeCentres = (
	points: Array<[number, number]>,
	bandCount: number,
	global: boolean
): ArrayBuffer =>
	encodeCellCentres(centresOf(points, bandCount, global), (bytes) => deflateRawSync(bytes))
		.buffer as ArrayBuffer;

let seed = 20260924;
const random = () => {
	seed = (seed * 1103515245 + 12345) % 2147483648;
	return seed / 2147483648;
};

const chord2 = (aLat: number, aLon: number, bLat: number, bLon: number) => {
	const ax = Math.cos(aLat * D2R) * Math.cos(aLon * D2R);
	const ay = Math.cos(aLat * D2R) * Math.sin(aLon * D2R);
	const az = Math.sin(aLat * D2R);
	const bx = Math.cos(bLat * D2R) * Math.cos(bLon * D2R);
	const by = Math.cos(bLat * D2R) * Math.sin(bLon * D2R);
	const bz = Math.sin(bLat * D2R);
	return (ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2;
};

const bruteForceNearest = (points: Array<[number, number]>, lat: number, lon: number) => {
	let best = -1;
	let bestDist = Infinity;
	points.forEach(([pLat, pLon], id) => {
		const d = chord2(lat, lon, pLat, pLon);
		if (d < bestDist) {
			bestDist = d;
			best = id;
		}
	});
	return { id: best, chord2: bestDist };
};

// 4000 points spread over the sphere, indexed with 40 latitude bands
const globalPoints: Array<[number, number]> = Array.from({ length: 4000 }, () => [
	(Math.asin(2 * random() - 1) * 180) / Math.PI,
	random() * 360 - 180
]);
const globalFile = writeLatBand(globalPoints, 40, true);
const globalCentres = writeCentres(globalPoints, 40, true);
const globalData: LatBandGridData = { type: 'latband', nx: 4000, ny: 1, geometry: 'test://global' };

// a jittered 0.25° lattice over 40–50°N, 0–15°E, indexed with 720 bands (0.25°)
const latticePoints: Array<[number, number]> = [];
for (let lat = 40; lat <= 50; lat += 0.25) {
	for (let lon = 0; lon <= 15; lon += 0.25) {
		latticePoints.push([lat + (random() - 0.5) * 0.1, lon + (random() - 0.5) * 0.1]);
	}
}
const latticeFile = writeLatBand(latticePoints, 720, false);
const latticeData: LatBandGridData = {
	type: 'latband',
	nx: latticePoints.length,
	ny: 1,
	geometry: 'test://lattice'
};
const linearField = new Float32Array(latticePoints.map(([lat, lon]) => 2 * lat + 3 * lon));

describe('cell centres', () => {
	test('a centres file gives back what was written', async () => {
		const centres = centresOf(latticePoints, 720, false);
		const file = encodeCellCentres(centres, (bytes) => deflateRawSync(bytes));
		// the differences between neighbouring cells pack well below the 8 bytes of two int32
		expect(file.byteLength).toBeLessThan(latticePoints.length * 5);
		const decoded = await decodeCellCentres(file.buffer);
		expect(decoded).toEqual(centres);
		await expect(decodeCellCentres(globalFile)).rejects.toThrow(/Not a cell centres file/);
	});

	test('a grid that repeats around the poles is stored against its own rotation', async () => {
		// One fifth of the globe, numbered five times over, each turned by 72
		// degrees. A sector is longer than the 32 KiB deflate looks back, as on
		// the real grids, so deflate does not find the repetition itself.
		let state = 20261224;
		// mulberry32: the generator above repeats too soon for this many points
		const uniform = () => {
			state = (state + 0x6d2b79f5) | 0;
			let t = Math.imul(state ^ (state >>> 15), 1 | state);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		const sector: Array<[number, number]> = Array.from({ length: 40000 }, () => [
			(Math.asin(2 * uniform() - 1) * 180) / Math.PI,
			uniform() * 72 - 36
		]);
		const points = [0, 1, 2, 3, 4].flatMap((turn) =>
			sector.map(([lat, lon]): [number, number] => [lat, ((lon + 72 * turn + 540) % 360) - 180])
		);
		const centres = centresOf(points, 40, true);
		const deflate = (bytes: Uint8Array) => deflateRawSync(bytes);
		const plain = encodeCellCentres(centres, deflate);
		const rotated = encodeCellCentres(centres, deflate, sector.length);
		expect(rotated.byteLength).toBeLessThan(plain.byteLength / 4);
		expect(await decodeCellCentres(rotated.buffer)).toEqual(centres);
		// a period the grid does not repeat with costs nothing: every run stays as it was
		const unrelated = encodeCellCentres(centres, deflate, 33333);
		expect(unrelated.byteLength).toBeLessThan(plain.byteLength + 20);
		expect(await decodeCellCentres(unrelated.buffer)).toEqual(centres);
	});

	test.each([
		['a global grid', globalPoints, 40, true],
		['a limited-area grid', latticePoints, 720, false],
		// a region across the antimeridian stores columns from both ends of its bands
		[
			'a grid across the antimeridian',
			latticePoints.map(([lat, lon]): [number, number] => [
				lat - 60,
				lon > 7.5 ? lon - 187.5 : lon + 172.5
			]),
			720,
			false
		]
	] as const)(
		'the index buckets every cell of %s by its band and column',
		(_, points, bandCount, global) => {
			const index = parseLatBand(writeLatBand([...points], bandCount, global));
			expect(index.count).toBe(points.length);
			expect(index.global).toBe(global);
			const seen = new Set<number>();
			index.bands.forEach((band, b) => {
				expect(band.storedColumns).toBeLessThanOrEqual(band.columns);
				for (let local = 0; local < band.storedColumns; local++) {
					const bucket = band.firstBucket + local;
					for (let r = index.directory[bucket]; r < index.directory[bucket + 1]; r++) {
						const id = index.ids[r * 4 + 3];
						seen.add(id);
						const [lat, lon] = points[id];
						expect(Math.floor(((lat + 90) / 180) * bandCount)).toBe(index.firstBand + b);
						const column = Math.floor(((lon + 180) / 360) * band.columns) % band.columns;
						expect(column).toBe((band.startColumn + local) % band.columns);
					}
				}
			});
			expect(seen.size).toBe(points.length);
			if (!global) {
				// only the columns between a band's outermost cells are stored
				const stored = index.bands.reduce((sum, band) => sum + band.storedColumns, 0);
				const all = index.bands.reduce((sum, band) => sum + band.columns, 0);
				expect(stored).toBeLessThan(all / 10);
			}
		}
	);
});

describe('LatBandGrid', () => {
	test('parses the header and rejects other files', () => {
		const index = parseLatBand(globalFile);
		expect(index.count).toBe(4000);
		expect(index.bandCount).toBe(40);
		expect(index.global).toBe(true);
		expect(() => parseLatBand(new ArrayBuffer(64))).toThrow(/LATBAND1/);
		expect(() => new LatBandGrid({ ...globalData, nx: 4001 }, globalFile)).toThrow(/4000/);
	});

	test('every centre is its own nearest cell', () => {
		const grid = new LatBandGrid(globalData, globalFile);
		globalPoints.forEach(([lat, lon], id) => expect(grid.findCell(lat, lon)).toBe(id));
	});

	test('nearest cell agrees with brute force, none beyond the acceptance radius', () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const accept = 4 * Math.sin((1.5 * parseLatBand(globalFile).spacing) / 2) ** 2;
		let accepted = 0;
		let rejected = 0;
		for (let i = 0; i < 400; i++) {
			const lat = (Math.asin(2 * random() - 1) * 180) / Math.PI;
			const lon = random() * 360 - 180;
			const truth = bruteForceNearest(globalPoints, lat, lon);
			const cell = grid.findCell(lat, lon);
			if (truth.chord2 < accept) {
				expect(cell).toBe(truth.id);
				accepted++;
			} else {
				expect(cell).toBe(-1);
				rejected++;
			}
		}
		expect(accepted).toBeGreaterThan(300);
		expect(rejected).toBeGreaterThan(0);
	});

	test('limited-area grid: bounds, boundary ring and outside points', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		const [west, south, east, north] = grid.getBounds();
		expect(west).toBeGreaterThan(-0.5);
		expect(west).toBeLessThanOrEqual(0);
		expect(east).toBeGreaterThanOrEqual(15);
		expect(east).toBeLessThan(15.5);
		expect(south).toBeLessThanOrEqual(40);
		expect(north).toBeGreaterThanOrEqual(50);
		const ring = grid.getBoundaryPolygon();
		expect(ring.length).toBeGreaterThan(4);
		expect(ring[0]).toEqual(ring[ring.length - 1]);
		for (const [lon, lat] of ring) {
			expect(lon).toBeGreaterThan(-1);
			expect(lon).toBeLessThan(16);
			expect(lat).toBeGreaterThan(39);
			expect(lat).toBeLessThan(51);
		}
		expect(grid.findCell(45, 30)).toBe(-1);
		expect(grid.findCell(20, 7)).toBe(-1);
		expect(grid.findCell(45, 7.5)).toBeGreaterThanOrEqual(0);
		expect(grid.getCoveringRanges(44, 5, 46, 8)).toEqual([
			{ start: 0, end: 1 },
			{ start: 0, end: latticePoints.length }
		]);
	});

	test('linear interpolation reproduces a linear field and is exact at the centres', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		for (let i = 0; i < 300; i++) {
			const lat = 41 + random() * 8;
			const lon = 1 + random() * 13;
			expect(grid.getLinearInterpolatedValue(linearField, lat, lon)).toBeCloseTo(
				2 * lat + 3 * lon,
				2
			);
		}
		const [lat, lon] = latticePoints[1234];
		expect(grid.getInterpolatedValue(linearField, lat, lon, 'linear')).toBeCloseTo(
			linearField[1234],
			4
		);
		expect(grid.getInterpolatedValue(linearField, lat, lon, 'nearest')).toBe(linearField[1234]);
		expect(grid.getLinearInterpolatedValue(linearField, 45, 30)).toBeNaN();
	});

	test('directions blend across the 0°/360° seam', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		const directions = new Float32Array(latticePoints.map(([, lon]) => (lon < 7.5 ? 350 : 10)));
		const blended = grid.getLinearInterpolatedDirection(directions, 45, 7.5);
		expect(blended >= 340 || blended <= 20).toBe(true);
		expect(grid.getLinearInterpolatedDirection(directions, 45, 3)).toBeCloseTo(350, 5);
	});

	test('renderTile: linear matches the point interpolation per pixel', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		const z = 7;
		const size = 64;
		const x = Math.floor(lon2tile(7.5, z));
		const y = Math.floor(lat2tile(45, z));
		const linear = grid.renderTile(linearField, x, y, z, size, 'linear');
		let compared = 0;
		for (let i = 0; i < size; i++) {
			const lat = tile2lat(y + (i + 0.5) / size, z);
			for (let j = 0; j < size; j++) {
				const lon = tile2lon(x + (j + 0.5) / size, z);
				const value = grid.getLinearInterpolatedValue(linearField, lat, lon);
				expect(linear[i * size + j]).toBeCloseTo(value, 3);
				compared++;
			}
		}
		expect(compared).toBe(size * size);
	});

	test('renderTile: nearest matches findCell per pixel, linear covers the interior', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		const z = 6;
		const size = 64;
		const x = Math.floor(lon2tile(7.5, z));
		const y = Math.floor(lat2tile(45, z));
		const nearest = grid.renderTile(linearField, x, y, z, size, 'nearest');
		const linear = grid.renderTile(linearField, x, y, z, size, 'linear');
		let covered = 0;
		for (let i = 0; i < size; i++) {
			const lat = tile2lat(y + (i + 0.5) / size, z);
			for (let j = 0; j < size; j++) {
				const lon = tile2lon(x + (j + 0.5) / size, z);
				const cell = grid.findCell(lat, lon);
				const expected = cell < 0 ? NaN : linearField[cell];
				if (Number.isNaN(expected)) expect(nearest[i * size + j]).toBeNaN();
				else expect(nearest[i * size + j]).toBe(expected);
				if (cell >= 0 && lat > 41 && lat < 49 && lon > 1 && lon < 14) {
					expect(linear[i * size + j]).toBeCloseTo(2 * lat + 3 * lon, 1);
					covered++;
				}
			}
		}
		expect(covered).toBeGreaterThan(1000);
	});

	test('renderTile: every method shows the nearest cell while a cell spans a pixel or so', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		const size = 64;
		// the zoom whose tile around the grid holds cells of 0.75 to 1.5 pixels
		const cellPx = (z: number): number => {
			const y = Math.floor(lat2tile(45, z));
			const edge = Math.min(Math.abs(tile2lat(y, z)), Math.abs(tile2lat(y + 1, z)));
			return (grid.spacing * 2 ** z * size) / (2 * Math.PI) / Math.cos((edge * Math.PI) / 180);
		};
		const z = [1, 2, 3, 4, 5, 6, 7].find((zoom) => cellPx(zoom) >= 0.75 && cellPx(zoom) < 1.5);
		expect(z).toBeDefined();
		if (z === undefined) return;
		const x = Math.floor(lon2tile(7.5, z));
		const y = Math.floor(lat2tile(45, z));
		const nearest = grid.renderTile(linearField, x, y, z, size, 'nearest');
		let onGrid = 0;
		let other = 0;
		for (let i = 0; i < size; i++) {
			const lat = tile2lat(y + (i + 0.5) / size, z);
			for (let j = 0; j < size; j++) {
				const cell = grid.findCell(lat, tile2lon(x + (j + 0.5) / size, z));
				if (cell < 0) {
					expect(nearest[i * size + j]).toBeNaN();
					continue;
				}
				onGrid++;
				expect(nearest[i * size + j]).not.toBeNaN();
				if (nearest[i * size + j] !== linearField[cell]) other++;
			}
		}
		// the grid covers part of the tile, so its rim is in it
		expect(onGrid).toBeGreaterThan(20);
		expect(onGrid).toBeLessThan(size * size);
		// halfway between two centres of this regular lattice either one is nearest
		expect(other).toBeLessThan(0.05 * onGrid);
		expect(grid.renderTile(linearField, x, y, z, size, 'linear')).toEqual(nearest);
		expect(grid.renderTile(linearField, x, y, z, size, 'cubic')).toEqual(nearest);
	});

	test('forEachPoint visits every cell once and honours bounds', () => {
		const grid = new LatBandGrid(latticeData, latticeFile);
		const seen = new Set<number>();
		grid.forEachPoint(({ index, lat, lon }) => {
			expect(seen.has(index)).toBe(false);
			seen.add(index);
			expect(lat).toBeCloseTo(latticePoints[index][0], 3);
			expect(lon).toBeCloseTo(latticePoints[index][1], 3);
		});
		expect(seen.size).toBe(latticePoints.length);
		const inBox: number[] = [];
		grid.forEachPoint(
			({ index, lat, lon }) => {
				inBox.push(index);
				expect(lat).toBeGreaterThanOrEqual(44);
				expect(lat).toBeLessThanOrEqual(46);
				expect(lon).toBeGreaterThanOrEqual(5);
				expect(lon).toBeLessThanOrEqual(8);
			},
			[5, 44, 8, 46]
		);
		const expected = latticePoints.filter(
			([lat, lon]) => lat >= 44 && lat <= 46 && lon >= 5 && lon <= 8
		).length;
		expect(inBox.length).toBe(expected);
		let visits = 0;
		grid.forEachPoint(() => {
			visits++;
			return false;
		});
		expect(visits).toBe(1);
	});
});

// The centroids of a regular triangular tiling, like ICON's cell centres:
// cocircular hexagons around every vertex of the tiling.
const honeycombPoints: Array<[number, number]> = [];
for (let j = 0; j < 20; j++) {
	const side = 0.2;
	const height = (side * Math.sqrt(3)) / 2;
	for (let i = 0; i < 20; i++) {
		const x = i * side + (j * side) / 2;
		honeycombPoints.push([j * height + height / 3, x + side / 2]);
		honeycombPoints.push([j * height + (2 * height) / 3, x + side]);
	}
}
const honeycombFile = writeLatBand(honeycombPoints, 3600, false);

const ringsOf = (polygons: Uint32Array) => {
	const rings: number[][] = [];
	for (let p = 0; p < polygons.length / POLYGON_CORNERS; p++) {
		const ring = [...polygons.subarray(POLYGON_CORNERS * p, POLYGON_CORNERS * (p + 1))];
		rings.push(ring.filter((cell) => cell !== NO_CELL));
	}
	return rings;
};

const ringEdges = (rings: number[][]) => {
	const edges = new Map<string, number>();
	for (const ring of rings) {
		ring.forEach((a, k) => {
			const b = ring[(k + 1) % ring.length];
			const key = a < b ? `${a},${b}` : `${b},${a}`;
			edges.set(key, (edges.get(key) ?? 0) + 1);
		});
	}
	return edges;
};

describe('triangulation', () => {
	test('closes a global grid into 2N - 4 triangles, sorted by the bucket of their lowest record', () => {
		const index = parseLatBand(globalFile);
		const { polygons, polygonStart } = LatBandGrid.triangulate(globalFile);
		// Scattered centres: hardly any four on a circle, so mostly triangles.
		const rings = ringsOf(polygons);
		expect(rings.reduce((sum, ring) => sum + ring.length - 2, 0)).toBe(2 * index.count - 4);
		expect(rings.filter((ring) => ring.length === 3).length).toBeGreaterThan(index.count);
		const buckets = index.directory.length - 1;
		expect(polygonStart.length).toBe(buckets + 1);
		expect(polygonStart[buckets]).toBe(rings.length);
		const bucketOf = new Uint32Array(index.count);
		for (let b = 0; b < buckets; b++) {
			for (let r = index.directory[b]; r < index.directory[b + 1]; r++) {
				bucketOf[index.ids[4 * r + 3]] = b;
			}
		}
		rings.forEach((ring, p) => {
			const lowest = Math.min(...ring.map((cell) => bucketOf[cell]));
			expect(p).toBeGreaterThanOrEqual(polygonStart[lowest]);
			expect(p).toBeLessThan(polygonStart[lowest + 1]);
		});
		// Closed: every edge has two sides.
		for (const sides of ringEdges(rings).values()) expect(sides).toBe(2);
	});

	test('keeps the centres in Web Mercator', () => {
		const { mercator } = LatBandGrid.triangulate(latticeFile);
		latticePoints.forEach(([lat, lon], id) => {
			expect(mercator[2 * id]).toBeCloseTo(lon2tile(lon, 0), 6);
			expect(mercator[2 * id + 1]).toBeCloseTo(lat2tile(lat, 0), 6);
		});
	});

	test('drops the slivers bridging the bays of a limited-area outline', () => {
		// The lattice without a bay cut into its east side
		const points = latticePoints.filter(([lat, lon]) => !(lat > 43 && lat < 47 && lon > 9));
		const file = writeLatBand(points, 720, false);
		const spacing = parseLatBand(file).spacing;
		const rings = ringsOf(LatBandGrid.triangulate(file).polygons);
		const maxChord2 = 4 * Math.sin((Math.sqrt(3) * 1.5 * spacing) / 2) ** 2;
		for (const ring of rings) {
			ring.forEach((cell, k) => {
				const [aLat, aLon] = points[cell];
				const [bLat, bLon] = points[ring[(k + 1) % ring.length]];
				expect(chord2(aLat, aLon, bLat, bLon)).toBeLessThanOrEqual(maxChord2 * (1 + 1e-6));
			});
		}
		// The outline, bay included, is made of edges with one side.
		const outline = [...ringEdges(rings).values()].filter((sides) => sides === 1);
		expect(outline.length).toBeGreaterThan(50);
		// Inside the bay, far from any centre, there is no cell to interpolate.
		const grid = new LatBandGrid({ ...latticeData, nx: points.length }, file);
		const field = new Float32Array(points.map(([lat, lon]) => 2 * lat + 3 * lon));
		expect(grid.getLinearInterpolatedValue(field, 45, 13)).toBeNaN();
		expect(grid.getLinearInterpolatedValue(field, 45, 5)).toBeCloseTo(105, 2);
	});

	test('merges the centres around an ICON vertex into one hexagon', () => {
		const { polygons, centres, mercator } = LatBandGrid.triangulate(honeycombFile);
		const rings = ringsOf(polygons);
		// One hexagon per inner vertex of the 20 x 20 tiling; the rest is outline.
		expect(rings.filter((ring) => ring.length === 6).length).toBe(19 * 19);
		expect(rings.every((ring) => ring.length <= 6)).toBe(true);
		rings.forEach((ring, p) => {
			// In ring order: neighbours are one side of the tiling's hexagon apart.
			if (ring.length === 6) {
				ring.forEach((cell, k) => {
					const next = ring[(k + 1) % 6];
					const [aLat, aLon] = honeycombPoints[cell];
					const [bLat, bLon] = honeycombPoints[next];
					expect(Math.hypot(aLat - bLat, aLon - bLon)).toBeLessThan(0.13);
				});
			}
			const mean = (axis: number) =>
				ring.reduce((sum, cell) => sum + mercator[2 * cell + axis], 0) / ring.length;
			expect(centres[2 * p]).toBeCloseTo(mean(0), 6);
			expect(centres[2 * p + 1]).toBeCloseTo(mean(1), 6);
		});
	});

	test('interpolates a hexagon as a fan around the mean of its corners', () => {
		const grid = new LatBandGrid({ ...latticeData, nx: honeycombPoints.length }, honeycombFile);
		const field = new Float32Array(honeycombPoints.map(() => 10 * random()));
		const { polygons, centres } = grid.triangulation;
		const lat = (y: number) => tile2lat(y, 0);
		const lon = (x: number) => tile2lon(x, 0);
		let hexagons = 0;
		const rings = ringsOf(polygons);
		const edges = ringEdges(rings);
		rings.forEach((ring, p) => {
			if (ring.length !== 6) return;
			hexagons++;
			const mean = ring.reduce((sum, cell) => sum + field[cell], 0) / 6;
			const [cx, cy] = [centres[2 * p], centres[2 * p + 1]];
			expect(grid.getLinearInterpolatedValue(field, lat(cy), lon(cx))).toBeCloseTo(mean, 3);
			ring.forEach((cell, k) => {
				const next = ring[(k + 1) % 6];
				const [aLat, aLon] = honeycombPoints[cell];
				const [bLat, bLon] = honeycombPoints[next];
				const [ax, ay] = [lon2tile(aLon, 0), lat2tile(aLat, 0)];
				const [bx, by] = [lon2tile(bLon, 0), lat2tile(bLat, 0)];
				// Linear between two neighbouring centres, whatever the other four
				// hold (on the outline the midpoint may fall just off the mesh)
				if (edges.get(cell < next ? `${cell},${next}` : `${next},${cell}`) === 2) {
					expect(
						grid.getLinearInterpolatedValue(field, lat((ay + by) / 2), lon((ax + bx) / 2))
					).toBeCloseTo((field[cell] + field[next]) / 2, 2);
				}
				// and halfway to the centre, halfway to the mean.
				expect(
					grid.getLinearInterpolatedValue(field, lat((ay + cy) / 2), lon((ax + cx) / 2))
				).toBeCloseTo((field[cell] + mean) / 2, 2);
			});
		});
		expect(hexagons).toBe(19 * 19);
	});

	test('a cell without a value leaves the fan to the others', () => {
		const grid = new LatBandGrid({ ...latticeData, nx: honeycombPoints.length }, honeycombFile);
		const { polygons, centres } = grid.triangulation;
		const p = ringsOf(polygons).findIndex((ring) => ring.length === 6);
		const ring = ringsOf(polygons)[p];
		const field = new Float32Array(honeycombPoints.length).fill(1);
		ring.forEach((cell, k) => (field[cell] = k));
		field[ring[0]] = NaN;
		// Between corners 2 and 3, a quarter of the way to the centre
		const [aLat, aLon] = honeycombPoints[ring[2]];
		const [bLat, bLon] = honeycombPoints[ring[3]];
		const x = 0.75 * lon2tile((aLon + bLon) / 2, 0) + 0.25 * centres[2 * p];
		const y = (0.75 * (lat2tile(aLat, 0) + lat2tile(bLat, 0))) / 2 + 0.25 * centres[2 * p + 1];
		expect(grid.getLinearInterpolatedValue(field, tile2lat(y, 0), tile2lon(x, 0))).toBeCloseTo(
			0.75 * 2.5 + 0.25 * 3,
			3
		);
	});

	test('lists for every cell the cells next to it', () => {
		const { polygons } = LatBandGrid.triangulate(honeycombFile);
		const cellNeighbours = buildCellNeighbours(polygons, honeycombPoints.length);
		const next = new Map<number, Set<number>>();
		for (const ring of ringsOf(polygons)) {
			ring.forEach((cell, k) => {
				for (const other of [
					ring[(k + 1) % ring.length],
					ring[(k + ring.length - 1) % ring.length]
				]) {
					next.set(cell, (next.get(cell) ?? new Set()).add(other));
				}
			});
		}
		let inner = 0;
		honeycombPoints.forEach((_, cell) => {
			const listed = [...cellNeighbours.subarray(3 * cell, 3 * cell + 3)].filter(
				(other) => other !== NO_CELL
			);
			// an ICON triangle shares its three edges with three cells
			for (const other of listed) expect(next.get(cell)?.has(other)).toBe(true);
			expect(new Set(listed).size).toBe(listed.length);
			if (listed.length === 3 && next.get(cell)?.size === 3) inner++;
		});
		expect(inner).toBeGreaterThan(honeycombPoints.length * 0.8);
	});
});

describe('mesh file', () => {
	const deflate = (bytes: Uint8Array) => deflateRawSync(bytes);
	const canonical = (polygons: Uint32Array) =>
		ringsOf(polygons).map((ring) => {
			const lowest = ring.indexOf(Math.min(...ring));
			return [...ring.slice(lowest), ...ring.slice(0, lowest)].join();
		});
	const buffer = (bytes: Uint8Array) => bytes.slice().buffer;

	test('gives back the polygons of a triangulation, each from its lowest cell on', async () => {
		for (const [file, cells] of [
			[honeycombFile, honeycombPoints.length],
			[globalFile, globalPoints.length]
		] as const) {
			const { polygons } = LatBandGrid.triangulate(file);
			const read = await decodeMesh(buffer(encodeMesh(polygons, cells, deflate)), cells);
			expect(read).toHaveLength(polygons.length);
			expect(canonical(read).sort()).toEqual(canonical(polygons).sort());
			// sorted by their first, lowest cell
			const firsts = ringsOf(read).map((ring) => ring[0]);
			expect(firsts).toEqual([...firsts].sort((a, b) => a - b));
			ringsOf(read).forEach((ring) => expect(Math.min(...ring)).toBe(ring[0]));
		}
	});

	test('builds the mesh the triangulation builds', async () => {
		const cells = honeycombPoints.length;
		const triangulated = LatBandGrid.triangulate(honeycombFile);
		const polygons = await decodeMesh(
			buffer(encodeMesh(triangulated.polygons, cells, deflate)),
			cells
		);
		const built = LatBandGrid.meshOf(honeycombFile, polygons);
		expect(built.polygonStart).toEqual(triangulated.polygonStart);
		expect(built.mercator).toEqual(triangulated.mercator);
		expect(canonical(built.polygons).sort()).toEqual(canonical(triangulated.polygons).sort());
		// every polygon keeps its own centre
		const centreOf = (mesh: typeof built) =>
			new Map(
				canonical(mesh.polygons).map((ring, p) => [
					ring,
					[mesh.centres[2 * p], mesh.centres[2 * p + 1]]
				])
			);
		expect(centreOf(built)).toEqual(centreOf(triangulated));
	});

	test('rejects a file of another grid, and one that is not a mesh', async () => {
		const { polygons } = LatBandGrid.triangulate(honeycombFile);
		const file = buffer(encodeMesh(polygons, honeycombPoints.length, deflate));
		await expect(decodeMesh(file, honeycombPoints.length + 1)).rejects.toThrow(/cells/);
		await expect(decodeMesh(honeycombFile, honeycombPoints.length)).rejects.toThrow(/mesh file/);
	});
});

describe('cell outline', () => {
	const side = 0.2;
	const height = (side * Math.sqrt(3)) / 2;
	const grid = new LatBandGrid(
		{ type: 'latband', nx: honeycombPoints.length, ny: 1, geometry: 'test://honeycomb' },
		honeycombFile
	);
	// the upward triangle of row j, column i of the tiling
	const upward = (j: number, i: number) => {
		const x = i * side + (j * side) / 2;
		return {
			cell: 2 * (20 * j + i),
			vertices: [
				[x, j * height],
				[x + side, j * height],
				[x + side / 2, (j + 1) * height]
			]
		};
	};
	const sorted = (ring: number[][]) => [...ring].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

	test("is the tiling's triangle around the cell centre", () => {
		const { cell, vertices } = upward(8, 9);
		const [lat, lon] = honeycombPoints[cell];
		const ring = grid.getCellPolygon(lat + 0.01, lon - 0.01)!;
		expect(ring).toHaveLength(4);
		expect(ring[3]).toEqual(ring[0]);
		sorted(ring.slice(0, 3)).forEach(([vertexLon, vertexLat], k) => {
			expect(vertexLon).toBeCloseTo(sorted(vertices)[k][0], 3);
			expect(vertexLat).toBeCloseTo(sorted(vertices)[k][1], 3);
		});
	});

	test('holds the points whose nearest cell it is', () => {
		const { cell } = upward(5, 12);
		const [lat, lon] = honeycombPoints[cell];
		const ring = grid.getCellPolygon(lat, lon)!;
		// towards each corner, and just past an edge into the neighbour
		for (const [vertexLon, vertexLat] of ring.slice(0, 3)) {
			expect(grid.findCell(lat + 0.9 * (vertexLat - lat), lon + 0.9 * (vertexLon - lon))).toBe(
				cell
			);
		}
		const [[aLon, aLat], [bLon, bLat]] = ring;
		const pastLat = lat + 1.1 * ((aLat + bLat) / 2 - lat);
		const pastLon = lon + 1.1 * ((aLon + bLon) / 2 - lon);
		expect(grid.findCell(pastLat, pastLon)).not.toBe(cell);
	});

	test('keeps its longitudes with the coordinate in another world copy', () => {
		const { cell } = upward(8, 9);
		const [lat, lon] = honeycombPoints[cell];
		const ring = grid.getCellPolygon(lat, lon)!;
		const copy = grid.getCellPolygon(lat, lon + 360)!;
		copy.forEach(([copyLon, copyLat], k) => {
			expect(copyLon).toBeCloseTo(ring[k][0] + 360, 6);
			expect(copyLat).toBeCloseTo(ring[k][1], 6);
		});
	});

	test('completes a cell on the outline from the vertices it has, and gives none off the grid', () => {
		// The vertices of the tiling's bottom edge have no full ring of cells:
		// a downward triangle of row 0 keeps two vertices, an upward one a single.
		const x = 9 * side;
		const downward = {
			cell: 2 * 9 + 1,
			vertices: [
				[x + side, 0],
				[x + side / 2, height],
				[x + (3 * side) / 2, height]
			]
		};
		for (const { cell, vertices } of [downward, upward(0, 9)]) {
			const [lat, lon] = honeycombPoints[cell];
			const ring = grid.getCellPolygon(lat, lon)!;
			sorted(ring.slice(0, 3)).forEach(([vertexLon, vertexLat], k) => {
				expect(vertexLon).toBeCloseTo(sorted(vertices)[k][0], 2);
				expect(vertexLat).toBeCloseTo(sorted(vertices)[k][1], 2);
			});
		}
		expect(grid.getCellPolygon(40, 40)).toBeNull();
	});
});

describe('smooth interpolation', () => {
	const data = { ...latticeData, nx: honeycombPoints.length };
	// a tile inside the honeycomb, a cell some 40 pixels wide
	const z = 9;
	const size = 256;
	const x = Math.floor(lon2tile(2.5, z));
	const y = Math.floor(lat2tile(1.7, z));
	const pixel = (i: number, j: number): [number, number] => [
		tile2lat(y + (i + 0.5) / size, z),
		tile2lon(x + (j + 0.5) / size, z)
	];

	test('keeps a field that is linear on the map as it is', () => {
		const grid = new LatBandGrid(data, honeycombFile);
		const plane = (lat: number, lon: number) => 3 + 40 * lon2tile(lon, 0) - 25 * lat2tile(lat, 0);
		const field = new Float32Array(honeycombPoints.map(([lat, lon]) => plane(lat, lon)));
		const tile = grid.renderTile(field, x, y, z, size, 'cubic');
		for (let i = 0; i < size; i += 7) {
			for (let j = 0; j < size; j += 7) {
				expect(tile[i * size + j]).toBeCloseTo(plane(...pixel(i, j)), 4);
			}
		}
	});

	test('follows a curved field more closely than the linear fan', () => {
		const grid = new LatBandGrid(data, honeycombFile);
		// a bowl some twenty cells wide
		const bowl = (lat: number, lon: number) => 50 * ((lat - 1.7) ** 2 + (lon - 2.5) ** 2);
		const field = new Float32Array(honeycombPoints.map(([lat, lon]) => bowl(lat, lon)));
		const error = (method: 'linear' | 'cubic') => {
			const tile = grid.renderTile(field, x, y, z, size, method);
			let sum = 0;
			for (let i = 0; i < size; i++) {
				for (let j = 0; j < size; j++) sum += (tile[i * size + j] - bowl(...pixel(i, j))) ** 2;
			}
			return Math.sqrt(sum / (size * size));
		};
		expect(error('cubic')).toBeLessThan(0.75 * error('linear'));
	});

	test('stays within the values around each polygon, and matches the point value', () => {
		const grid = new LatBandGrid(data, honeycombFile);
		const field = new Float32Array(honeycombPoints.map(() => 10 * random()));
		const tile = grid.renderTile(field, x, y, z, size, 'cubic');
		const linear = grid.renderTile(field, x, y, z, size, 'linear');
		let different = 0;
		for (let i = 0; i < size; i += 3) {
			for (let j = 0; j < size; j += 3) {
				const value = tile[i * size + j];
				// noise is all peaks and troughs: nothing may rise above or fall below them
				expect(value).toBeGreaterThanOrEqual(0);
				expect(value).toBeLessThanOrEqual(10);
				if (Math.abs(value - linear[i * size + j]) > 0.05) different++;
				if ((i + j) % 30 === 0) {
					const [lat, lon] = pixel(i, j);
					expect(grid.getInterpolatedValue(field, lat, lon, 'cubic')).toBeCloseTo(value, 4);
					expect(grid.getInterpolatedValue(field, lat, lon, 'monotone')).toBeCloseTo(value, 4);
				}
			}
		}
		expect(different).toBeGreaterThan(500);
	});

	test('a tile and its neighbour meet along their shared edge', () => {
		const grid = new LatBandGrid(data, honeycombFile);
		const field = new Float32Array(honeycombPoints.map(([lat, lon]) => Math.sin(40 * lat) + lon));
		const left = grid.renderTile(field, x, y, z, size, 'cubic');
		const right = grid.renderTile(field, x + 1, y, z, size, 'cubic');
		// the last column of one and the first of the other are a pixel apart
		for (let i = 0; i < size; i += 5) {
			expect(Math.abs(left[i * size + size - 1] - right[i * size])).toBeLessThan(0.05);
		}
	});
});

describe('polygon ranges', () => {
	test('cover every polygon with a corner in the box, once', () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const rings = ringsOf(grid.triangulation.polygons);
		for (const [west, south, east, north] of [
			[-20, 30, 40, 60],
			[170, -10, 200, 10],
			[-180, 70, 180, 90],
			[0, -89, 30, -60],
			[-400, -90, 400, 90]
		]) {
			const visited = new Set<number>();
			grid.forEachPolygonRange(south, west, north, east, (first, end) => {
				for (let p = first; p < end; p++) {
					expect(visited.has(p)).toBe(false);
					visited.add(p);
				}
			});
			rings.forEach((ring, p) => {
				const inside = ring.some((cell) => {
					const [lat, lon] = globalPoints[cell];
					return lat >= south && lat <= north && (((lon - west) % 360) + 360) % 360 <= east - west;
				});
				if (inside) expect(visited.has(p)).toBe(true);
			});
		}
	});

	test('merge for the GPU when the gaps are short', () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const exact: number[] = [];
		grid.forEachPolygonRange(-60, -30, 60, 150, (first, end) => {
			exact.push(first, end);
		});
		const merged = latbandRanges(grid, [-30, -60, 150, 60]);
		expect(merged.length).toBeLessThan(exact.length);
		// Every exact range lies within a merged one.
		for (let i = 0; i < exact.length; i += 2) {
			const covered = merged.some(
				(_, j) => j % 2 === 0 && merged[j] <= exact[i] && merged[j] + merged[j + 1] >= exact[i + 1]
			);
			expect(covered).toBe(true);
		}
		// The whole world is a single range.
		expect(latbandRanges(grid, [-180, -90, 180, 90])).toEqual([
			0,
			grid.triangulation.polygons.length / POLYGON_CORNERS
		]);
	});
});

describe('lattice for the particles', () => {
	test('reads every node from its nearest cell, and nothing off the grid', async () => {
		const grid = new LatBandGrid(
			{ type: 'latband', nx: honeycombPoints.length, ny: 1, geometry: 'test://honeycomb' },
			honeycombFile
		);
		const lattice = await LatBandLattice.build(grid);
		const g = lattice.gridUniforms;
		expect(g.gridKind).toBe('regular');
		expect(g.lonWrap).toBe(false);
		// about as fine as the cells: the tiling's centres are 0.115 degrees apart
		expect(g.dx).toBeGreaterThan(0.05);
		expect(g.dx).toBeLessThan(0.25);

		const cellNumbers = Float32Array.from(honeycombPoints, (_, cell) => cell);
		const field = lattice.field(cellNumbers);
		expect(field).toHaveLength(g.nx * g.ny);
		expect(lattice.field(cellNumbers)).toBe(field);
		let onGrid = 0;
		for (let j = 0; j < g.ny; j++) {
			for (let i = 0; i < g.nx; i++) {
				const cell = grid.findCell(g.originY + j * g.dy, g.originX + i * g.dx);
				if (cell < 0) expect(field[j * g.nx + i]).toBeNaN();
				else expect(field[j * g.nx + i]).toBe(cell);
				if (cell >= 0) onGrid++;
			}
		}
		// the tiling is a parallelogram in its bounds: part of the lattice is off it
		expect(onGrid).toBeGreaterThan(0.4 * field.length);
		expect(onGrid).toBeLessThan(field.length);
	});

	test('closes around the globe for a global grid, and is built once per grid', async () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const pending = latbandLattice(grid);
		expect(latbandLattice(grid)).toBe(pending);
		const lattice = await pending;
		expect(latbandLattice(grid)).toBe(lattice);
		const g = lattice.gridUniforms;
		expect(g.lonWrap).toBe(true);
		expect(g.nx * g.dx).toBeCloseTo(360, 9);
		expect(g.originY).toBe(-90);
		expect(g.originY + (g.ny - 1) * g.dy).toBeCloseTo(90, 9);
		// Random centres leave a gap here and there, wider than a cell is accepted from
		const field = lattice.field(new Float32Array(globalPoints.length).fill(1));
		const onGrid = field.filter((value) => value === 1).length;
		expect(onGrid).toBeGreaterThan(0.9 * field.length);
	});

	test('is as fine as the cells up to a node budget, one lattice per spacing', async () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const spacing = (grid.spacing * 180) / Math.PI;
		expect(latticeStep(grid)).toBeCloseTo(spacing, 9);
		const fine = await latbandLattice(grid);
		// a budget the cells do not fill changes nothing
		expect(latticeStep(grid, 1e9)).toBe(latticeStep(grid));
		expect(await latbandLattice(grid, 1e9)).toBe(fine);

		expect(latticeStep(grid, 1000)).toBeGreaterThan(spacing);
		const coarse = await latbandLattice(grid, 1000);
		expect(coarse).not.toBe(fine);
		expect(latbandLattice(grid, 1000)).toBe(coarse);
		const g = coarse.gridUniforms;
		// the row on the second pole is the one beyond the budget
		expect(g.nx * (g.ny - 1)).toBeLessThanOrEqual(1000);
		expect(g.nx * g.ny).toBeGreaterThan(900);
	});
});

describe('covering runs', () => {
	// The tiling numbers its cells row by row, close together like ICON's
	const honeycomb = new LatBandGrid(
		{ type: 'latband', nx: honeycombPoints.length, ny: 1, geometry: 'test://honeycomb' },
		honeycombFile
	);
	const grid = new LatBandGrid(globalData, globalFile);
	type Box = [west: number, south: number, east: number, north: number];
	const runsOf = (of: LatBandGrid, box: Box, block: number) =>
		of.getCoveringRuns(box[1], box[0], box[3], box[2], block);
	const covered = (runs: Array<{ start: number; end: number }>, cell: number) =>
		runs.some((run) => cell >= run.start && cell < run.end);

	test('hold every cell of the box, in whole blocks, in order', () => {
		const box: Box = [1.5, 1.2, 2.2, 1.6];
		const runs = runsOf(honeycomb, box, 16);
		let inside = 0;
		honeycombPoints.forEach(([lat, lon], cell) => {
			if (lat >= box[1] && lat <= box[3] && lon >= box[0] && lon <= box[2]) {
				inside++;
				expect(covered(runs, cell)).toBe(true);
			}
		});
		expect(inside).toBeGreaterThan(10);
		runs.forEach((run, i) => {
			expect(run.start % 16).toBe(0);
			expect(run.end % 16 === 0 || run.end === honeycombPoints.length).toBe(true);
			// joined where less than a block lies between them
			if (i > 0) expect(run.start - runs[i - 1].end).toBeGreaterThan(16);
		});
		// a few rows of the tiling, with the margin around the box
		const cells = runs.reduce((sum, run) => sum + run.end - run.start, 0);
		expect(cells).toBeLessThan(honeycombPoints.length / 2);
	});

	test('follow a box across the antimeridian, given with its west past its east', () => {
		const runs = runsOf(grid, [170, -10, -170, 10], 16);
		let inside = 0;
		globalPoints.forEach(([lat, lon], cell) => {
			if (lat >= -10 && lat <= 10 && (lon >= 170 || lon <= -170)) {
				inside++;
				expect(covered(runs, cell)).toBe(true);
			}
		});
		expect(inside).toBeGreaterThan(10);
	});

	test('are the one run of all cells for a box needing most of them', () => {
		expect(runsOf(honeycomb, [-1, -1, 8, 5], 16)).toEqual([
			{ start: 0, end: honeycombPoints.length }
		]);
	});

	test('reach the read of a state with bounds, and only of a native grid', async () => {
		registerGeometry(globalData.geometry, {
			buffer: globalFile,
			triangulation: LatBandGrid.triangulate(globalFile)
		});
		const reads: Array<{ runs?: unknown }> = [];
		const reader = {
			readVariable: async (...args: unknown[]) => {
				reads.push(args[4] as { runs?: unknown });
				return { values: new Float32Array(1), directions: undefined };
			}
		} as unknown as WeatherMapLayerFileReader;
		const stateOf = (grid: GridData, bounds?: [number, number, number, number]) =>
			getOrCreateState(
				new Map(),
				'key',
				{ domain: { value: 'test', grid } as Domain, variable: 'temperature_2m', bounds },
				'https://example.com/test.om'
			);
		await ensureData(stateOf(globalData, [-20, 10, 25, 40]), reader, undefined);
		await ensureData(stateOf(globalData), reader, undefined);
		await ensureData(stateOf(latticeRegular, [-20, 10, 25, 40]), reader, undefined);
		expect(reads[0].runs).toEqual(grid.getCoveringRuns(10, -20, 40, 25));
		expect(reads[1].runs).toBeUndefined();
		expect(reads[2].runs).toBeUndefined();
	});

	test('a read given up while the grid loads does not open the file', async () => {
		const reads: unknown[] = [];
		const reader = {
			readVariable: async (...args: unknown[]) => {
				reads.push(args);
				return { values: new Float32Array(1), directions: undefined };
			}
		} as unknown as WeatherMapLayerFileReader;
		const state = getOrCreateState(
			new Map(),
			'key',
			{
				domain: { value: 'test', grid: globalData } as Domain,
				variable: 'temperature_2m',
				bounds: [-20, 10, 25, 40]
			},
			'https://example.com/test.om'
		);
		const controller = new AbortController();
		const read = ensureData(state, reader, undefined, controller.signal);
		controller.abort();
		await expect(read).rejects.toThrow(/abort/i);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(reads).toHaveLength(0);
	});
});

describe('GridFactory', () => {
	test('needs the geometry preloaded, then builds and caches the grid', () => {
		expect(() => GridFactory.create(latticeData)).toThrow(/preload/);
		expect(GridFactory.sharedGeometry(latticeData)).toEqual([]);
		const geometry = { buffer: latticeFile, triangulation: LatBandGrid.triangulate(latticeFile) };
		registerGeometry(latticeData.geometry, geometry);
		const grid = GridFactory.create(latticeData);
		expect(grid).toBeInstanceOf(LatBandGrid);
		expect((grid as LatBandGrid).triangulation).toBe(geometry.triangulation);
		expect(GridFactory.create(latticeData)).toBe(grid);
		expect(GridFactory.sharedGeometry(latticeData)).toEqual([
			{ key: latticeData.geometry, geometry }
		]);
	});

	test('builds the neighbours of the cells when a smooth method first asks', () => {
		const data: LatBandGridData = {
			type: 'latband',
			nx: honeycombPoints.length,
			ny: 1,
			geometry: 'test://honeycomb'
		};
		const triangulation = LatBandGrid.triangulate(honeycombFile);
		expect(triangulation.cellNeighbours).toBeUndefined();
		const grid = new LatBandGrid(data, honeycombFile, null, triangulation);
		const tile = grid.renderTile(new Float32Array(data.nx).fill(1), 0, 0, 0, 16, 'linear');
		expect(tile).toHaveLength(256);
		expect(triangulation.cellNeighbours).toBeUndefined();
		const neighbours = grid.cellNeighbours;
		expect(triangulation.cellNeighbours).toBe(neighbours);
		// one table per triangulation, whichever grid asks
		expect(new LatBandGrid(data, honeycombFile, null, triangulation).cellNeighbours).toBe(
			neighbours
		);
	});

	test('hands the neighbours to the workers where the geometry is shared memory', () => {
		const shared = new SharedArrayBuffer(honeycombFile.byteLength);
		new Uint8Array(shared).set(new Uint8Array(honeycombFile));
		const grids: Array<[LatBandGridData, ArrayBufferLike]> = [
			[{ type: 'latband', nx: 800, ny: 1, geometry: 'test://shared' }, shared],
			[{ type: 'latband', nx: 800, ny: 1, geometry: 'test://copied' }, honeycombFile]
		];
		for (const [data, buffer] of grids) {
			const Buffer = buffer instanceof ArrayBuffer ? ArrayBuffer : SharedArrayBuffer;
			const triangulation = LatBandGrid.triangulate(buffer, Buffer);
			registerGeometry(data.geometry, { buffer, triangulation });
			GridFactory.sharedGeometry(data, 'linear');
			expect(triangulation.cellNeighbours).toBeUndefined();
			const [{ geometry }] = GridFactory.sharedGeometry(data, 'cubic');
			expect(geometry.triangulation).toBe(triangulation);
			// A worker with its own copy of the geometry builds its own table
			if (buffer instanceof ArrayBuffer) expect(triangulation.cellNeighbours).toBeUndefined();
			else expect(triangulation.cellNeighbours?.buffer).toBeInstanceOf(SharedArrayBuffer);
		}
	});

	test('a geometry registered again adds to the one its grids were made from', () => {
		const triangulation = LatBandGrid.triangulate(honeycombFile);
		registerGeometry('test://again', { buffer: honeycombFile, triangulation });
		const cellNeighbours = new Uint32Array(3 * honeycombPoints.length);
		registerGeometry('test://again', {
			buffer: honeycombFile,
			triangulation: { ...triangulation, cellNeighbours }
		});
		expect(getGeometry('test://again')?.triangulation).toBe(triangulation);
		expect(triangulation.cellNeighbours).toBe(cellNeighbours);
	});

	test('preload fetches and triangulates a geometry once', async () => {
		const fetch = vi.fn(async () => new Response(globalCentres.slice(0)));
		const build = vi.fn(buildGeometry);
		vi.stubGlobal('fetch', fetch);
		setGeometryBuilder(build);
		const data = { ...globalData, geometry: 'test://preload' };
		await Promise.all([GridFactory.preload(data), GridFactory.preload(data)]);
		await GridFactory.preload(data);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(build).toHaveBeenCalledTimes(1);
		const [{ geometry }] = GridFactory.sharedGeometry(data);
		expect(new Uint8Array(geometry.buffer)).toEqual(new Uint8Array(globalFile));
		const rings = ringsOf(geometry.triangulation.polygons);
		expect(rings.reduce((sum, ring) => sum + ring.length - 2, 0)).toBe(2 * 4000 - 4);
		vi.unstubAllGlobals();
	});

	test('preload reads the polygons from the mesh file, and triangulates without it', async () => {
		const deflate = (bytes: Uint8Array) => deflateRawSync(bytes);
		const expected = LatBandGrid.triangulate(globalFile);
		const mesh = encodeMesh(expected.polygons, globalPoints.length, deflate).slice().buffer;
		const triangulate = vi.spyOn(LatBandGrid, 'triangulate');
		const fetch = vi.fn(async (url: string) =>
			url.endsWith('gone')
				? new Response(null, { status: 404 })
				: new Response((url === 'test://mesh' ? mesh : globalCentres).slice(0))
		);
		vi.stubGlobal('fetch', fetch);
		setGeometryBuilder(buildGeometry);

		const data = { ...globalData, geometry: 'test://with-mesh', mesh: 'test://mesh' };
		await GridFactory.preload(data);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(triangulate).not.toHaveBeenCalled();
		const [{ geometry }] = GridFactory.sharedGeometry(data);
		expect(geometry.triangulation.polygonStart).toEqual(expected.polygonStart);
		expect(geometry.triangulation.polygons).toHaveLength(expected.polygons.length);

		// a mesh file that cannot be had costs time, not the grid
		const without = { ...globalData, geometry: 'test://no-mesh', mesh: 'test://mesh/gone' };
		await GridFactory.preload(without);
		expect(triangulate).toHaveBeenCalledTimes(1);
		expect(GridFactory.sharedGeometry(without)[0].geometry.triangulation.polygons).toEqual(
			expected.polygons
		);
		triangulate.mockRestore();
		vi.unstubAllGlobals();
	});

	test('preload keeps the file in Cache Storage for the next page load', async () => {
		const stored = new Map<string, ArrayBuffer>();
		const cache = {
			match: async (url: string) => {
				const body = stored.get(url);
				return body && new Response(body.slice(0));
			},
			put: async (url: string, response: Response) => {
				stored.set(url, await response.arrayBuffer());
			}
		};
		vi.stubGlobal('caches', { open: async () => cache });
		const fetch = vi.fn(async () => new Response(globalCentres.slice(0)));
		vi.stubGlobal('fetch', fetch);
		const data = { ...globalData, geometry: 'test://stored' };
		// A new page starts without the geometries the previous one loaded
		const loadOnNewPage = async () => {
			vi.resetModules();
			const { GridFactory: factory } = await import('../grids/factory');
			await factory.preload(data);
			return new Uint8Array(factory.sharedGeometry(data)[0].geometry.buffer);
		};

		expect(await loadOnNewPage()).toEqual(new Uint8Array(globalFile));
		await vi.waitFor(() => expect(stored.has(data.geometry)).toBe(true));

		expect(await loadOnNewPage()).toEqual(new Uint8Array(globalFile));
		expect(fetch).toHaveBeenCalledTimes(1);
		vi.unstubAllGlobals();
	});

	test('preload reports the download, then the triangulation', async () => {
		const reports: GridLoadProgress[] = [];
		const unsubscribe = onGridLoadProgress((progress) => reports.push(progress));
		const body = globalCentres.slice(0);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) =>
				url.endsWith('missing')
					? new Response(null, { status: 404 })
					: new Response(body, { headers: { 'Content-Length': String(body.byteLength) } })
			)
		);
		setGeometryBuilder(buildGeometry);
		await GridFactory.preload({ ...globalData, geometry: 'test://progress' });
		const phases = reports.map((progress) => progress.phase);
		expect(phases[0]).toBe('download');
		expect(phases.slice(-2)).toEqual(['triangulate', 'ready']);
		const downloads = reports.filter((progress) => progress.phase === 'download');
		expect(downloads.every((progress) => progress.total === body.byteLength)).toBe(true);
		expect(downloads[downloads.length - 1].loaded).toBe(body.byteLength);

		reports.length = 0;
		const missing = { ...globalData, geometry: 'test://missing' };
		await expect(GridFactory.preload(missing)).rejects.toThrow(/404/);
		expect(reports.map((progress) => progress.phase)).toEqual(['error']);
		unsubscribe();
		vi.unstubAllGlobals();
	});
});
