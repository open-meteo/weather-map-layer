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
	onGridLoadProgress,
	registerGeometry,
	setGeometryBuilder
} from '../grids/latband/geometry';
import type { GridLoadProgress } from '../grids/latband/geometry';
import { LatBandGrid, parseLatBand } from '../grids/latband/latband';
import { lat2tile, lon2tile, tile2lat, tile2lon } from '../utils/math';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';

import type { LatBandGridData } from '../types';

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

// Every directed edge of a triangulation with the far corner across it, and
// the triangle's own corner opposite it.
const edgesOf = (triangles: Uint32Array, neighbours: Uint32Array) => {
	const edges = new Map<string, Array<{ opposite: number; across: number }>>();
	for (let t = 0; t < triangles.length / 3; t++) {
		for (let k = 0; k < 3; k++) {
			const a = triangles[3 * t + k];
			const b = triangles[3 * t + ((k + 1) % 3)];
			const key = a < b ? `${a},${b}` : `${b},${a}`;
			const entry = { opposite: triangles[3 * t + ((k + 2) % 3)], across: neighbours[3 * t + k] };
			edges.set(key, [...(edges.get(key) ?? []), entry]);
		}
	}
	return edges;
};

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

describe('triangulation', () => {
	test('closes a global grid into 2N - 4 triangles, sorted by their lowest record', () => {
		const index = parseLatBand(globalFile);
		const { triangles, neighbours, triangleStart } = LatBandGrid.triangulate(globalFile);
		expect(triangles.length / 3).toBe(2 * index.count - 4);
		expect(triangleStart.length).toBe(index.count + 1);
		expect(triangleStart[index.count]).toBe(triangles.length / 3);
		const recordOf = new Uint32Array(index.count);
		for (let r = 0; r < index.count; r++) recordOf[index.ids[4 * r + 3]] = r;
		for (let t = 0; t < triangles.length / 3; t++) {
			const lowest = Math.min(...[0, 1, 2].map((k) => recordOf[triangles[3 * t + k]]));
			expect(t).toBeGreaterThanOrEqual(triangleStart[lowest]);
			expect(t).toBeLessThan(triangleStart[lowest + 1]);
		}
		// Closed: every edge has two sides, each seeing the other's far corner.
		for (const [, sides] of edgesOf(triangles, neighbours)) {
			expect(sides.length).toBe(2);
			expect(sides[0].across).toBe(sides[1].opposite);
			expect(sides[1].across).toBe(sides[0].opposite);
		}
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
		const { triangles, neighbours } = LatBandGrid.triangulate(file);
		const maxChord2 = 4 * Math.sin((Math.sqrt(3) * 1.5 * spacing) / 2) ** 2;
		for (let t = 0; t < triangles.length / 3; t++) {
			for (let k = 0; k < 3; k++) {
				const [aLat, aLon] = points[triangles[3 * t + k]];
				const [bLat, bLon] = points[triangles[3 * t + ((k + 1) % 3)]];
				expect(chord2(aLat, aLon, bLat, bLon)).toBeLessThanOrEqual(maxChord2 * (1 + 1e-6));
			}
		}
		// The outline's edges see their own opposite corner.
		const sides = [...edgesOf(triangles, neighbours).values()];
		const outline = sides.filter((edge) => edge.length === 1);
		expect(outline.length).toBeGreaterThan(50);
		for (const [side] of outline) expect(side.across).toBe(side.opposite);
		// Inside the bay, far from any centre, there is no cell to interpolate.
		const grid = new LatBandGrid({ ...latticeData, nx: points.length }, file);
		const field = new Float32Array(points.map(([lat, lon]) => 2 * lat + 3 * lon));
		expect(grid.getLinearInterpolatedValue(field, 45, 13)).toBeNaN();
		expect(grid.getLinearInterpolatedValue(field, 45, 5)).toBeCloseTo(105, 2);
	});

	test('the nearest centre is a corner or across an edge of the triangle', () => {
		const { triangles, neighbours, mercator } = LatBandGrid.triangulate(honeycombFile);
		const px = (i: number) => mercator[2 * i];
		const py = (i: number) => mercator[2 * i + 1];
		const nearest = (points: number[], x: number, y: number) =>
			Math.min(...points.map((i) => (px(i) - x) ** 2 + (py(i) - y) ** 2));
		const all = honeycombPoints.map((_, i) => i);
		const inner = [lon2tile(1.8, 0), lon2tile(3.2, 0)];
		let samples = 0;
		let cornerMisses = 0;
		let candidateMisses = 0;
		for (let t = 0; t < triangles.length / 3; t++) {
			const corners = [0, 1, 2].map((k) => triangles[3 * t + k]);
			const across = [0, 1, 2].map((k) => neighbours[3 * t + k]);
			const cx = corners.reduce((sum, i) => sum + px(i), 0) / 3;
			const cy = corners.reduce((sum, i) => sum + py(i), 0) / 3;
			if (cx < inner[0] || cx > inner[1] || cy < lat2tile(2.5, 0) || cy > lat2tile(1, 0)) continue;
			for (const [a, b] of [
				[0.2, 0.2],
				[0.6, 0.1],
				[0.1, 0.7],
				[0.45, 0.45]
			]) {
				const [p0, p1, p2] = corners;
				const x = px(p0) + a * (px(p1) - px(p0)) + b * (px(p2) - px(p0));
				const y = py(p0) + a * (py(p1) - py(p0)) + b * (py(p2) - py(p0));
				const best = nearest(all, x, y);
				samples++;
				if (nearest(corners, x, y) > best * (1 + 1e-6)) cornerMisses++;
				if (nearest([...corners, ...across], x, y) > best * (1 + 1e-6)) candidateMisses++;
			}
		}
		expect(samples).toBeGreaterThan(100);
		// The corners alone miss on this lattice; with the centres across the
		// edges the nearest one is always among the candidates.
		expect(cornerMisses).toBeGreaterThan(0);
		expect(candidateMisses).toBe(0);
	});
});

describe('triangle ranges', () => {
	test('cover every triangle with a corner in the box, once', () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const { triangles } = grid.triangulation;
		for (const [west, south, east, north] of [
			[-20, 30, 40, 60],
			[170, -10, 200, 10],
			[-180, 70, 180, 90],
			[0, -89, 30, -60],
			[-400, -90, 400, 90]
		]) {
			const visited = new Set<number>();
			grid.forEachTriangleRange(south, west, north, east, (first, end) => {
				for (let t = first; t < end; t++) {
					expect(visited.has(t)).toBe(false);
					visited.add(t);
				}
			});
			for (let t = 0; t < triangles.length / 3; t++) {
				const inside = [0, 1, 2].some((k) => {
					const [lat, lon] = globalPoints[triangles[3 * t + k]];
					return lat >= south && lat <= north && (((lon - west) % 360) + 360) % 360 <= east - west;
				});
				if (inside) expect(visited.has(t)).toBe(true);
			}
		}
	});

	test('merge for the GPU when the gaps are short', () => {
		const grid = new LatBandGrid(globalData, globalFile);
		const exact: number[] = [];
		grid.forEachTriangleRange(-60, -30, 60, 150, (first, end) => {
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
			grid.triangulation.triangles.length / 3
		]);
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
		expect(geometry.triangulation.triangles.length / 3).toBe(2 * 4000 - 4);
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
