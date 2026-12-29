import { PbfWriter } from 'pbf';

import { type ResolvedClippingOptions, createClippingTester } from './clipping';
import { VECTOR_TILE_EXTENT } from './constants';
import { tile2lat, tile2lon } from './math';
import { command, writeLayer, zigzag } from './pbf';
import type { ValueSampler } from './samplers';

import type { GridData } from '../types';

// prettier-ignore
export const CASES: [number, number][][][] = [
	[],					       // 0
	[[[1, 2],[0, 1]]],			  // 1
	[[[2, 1],[1, 2]]],			  // 2
	[[[2, 1],[0, 1]]],			  // 3
	[[[1, 0],[2, 1]]],			  // 4
	[[[1, 2],[0, 1]], [[1, 0],[2, 1]]],  // 5
	[[[1, 0],[1, 2]]],			  // 6
	[[[1, 0],[0, 1]]],			  // 7
	[[[0, 1],[1, 0]]],			  // 8
	[[[1, 2],[1, 0]]],			  // 9
	[[[0, 1],[1, 0]],[[2, 1],[1, 2]]],   // 10
	[[[2, 1],[1, 0]]],			  // 11
	[[[0, 1],[2, 1]]],			  // 12
	[[[1, 2],[2, 1]]],			  // 13
	[[[0, 1],[1, 2]]],			  // 14
	[]					       // 15
];

export class Fragment {
	start: number;
	end: number;
	points: number[];

	constructor(start: number, end: number) {
		this.start = start;
		this.end = end;
		this.points = [];
		this.append = this.append.bind(this);
		this.prepend = this.prepend.bind(this);
	}

	append(x: number, y: number) {
		this.points.push(Math.round(x), Math.round(y));
	}

	prepend(x: number, y: number) {
		this.points.splice(0, 0, Math.round(x), Math.round(y));
	}

	lineString() {
		return this.toArray();
	}

	isEmpty() {
		return this.points.length < 2;
	}

	appendFragment(other: Fragment) {
		this.points.push(...other.points);
		this.end = other.end;
	}

	toArray() {
		return this.points;
	}
}

export const index = (width: number, x: number, y: number, point: [number, number]) => {
	x = x * 2 + point[0];
	y = y * 2 + point[1];
	return x + y * (width + 1) * 2;
};

export function interpolate(
	x: number,
	y: number,
	point: [number, number],
	threshold: number,
	multiplier: number,
	bld: number,
	tld: number,
	brd: number,
	trd: number,
	accept: (x: number, y: number) => void
) {
	if (point[0] === 0) {
		accept(multiplier * (x - 1), multiplier * (y - ratio(bld, threshold, tld)));
	} else if (point[0] === 2) {
		// right
		accept(multiplier * x, multiplier * (y - ratio(brd, threshold, trd)));
	} else if (point[1] === 0) {
		// top
		accept(multiplier * (x - ratio(trd, threshold, tld)), multiplier * (y - 1));
	} else {
		// bottom
		accept(multiplier * (x - ratio(brd, threshold, bld)), multiplier * y);
	}
}

export const ratio = (a: number, b: number, c: number) => {
	return (b - a) / (c - a);
};

/** First index with arr[idx] >= value (arr ascending), or arr.length. */
const lowerBound = (arr: number[], value: number): number => {
	let lo = 0,
		hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid] < value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
};

/** Last index with arr[idx] <= value (arr ascending), or -1. */
const upperBoundInclusive = (arr: number[], value: number): number => {
	let lo = 0,
		hi = arr.length - 1,
		res = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid] <= value) {
			res = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return res;
};

const isAscending = (arr: number[]): boolean => {
	for (let i = 1; i < arr.length; i++) {
		if (arr[i] < arr[i - 1]) return false;
	}
	return true;
};

/**
 * Cells per tile side of the lattice the isolines are traced on: 2 px of a
 * 512 px tile. The lattice follows the tile, not the size of the raster, so
 * the lines are generalised by what a screen pixel covers at the tile's zoom.
 * The GPU layer traces its lines on the same lattice (gpu/contour-field.ts),
 * which is what puts them under the labels of these tiles.
 */
export const CONTOUR_CELLS = 256;

/** How a grid is brought onto the lattice (see contourSampling). */
export interface ContourSampling {
	/** Field samples per lattice cell side. */
	supersample: number;
	/** Passes of the 1-4-6-4-1 kernel over the samples. */
	passes: number;
}

/**
 * How a grid with cells of `cellDegrees` is brought onto the lattice of tile
 * zoom `z`. Cells a couple of lattice cells wide and wider are sampled as they
 * are: the field between their points is as smooth as its interpolation, and
 * the lines then run exactly along the edges of the colour bands. Smaller
 * cells are sampled twice as fine as the lattice and smoothed lightly, so a
 * lattice value stands for the field around its node rather than for the one
 * cell it happens to sit on. Without that a tile of the whole world traces
 * every cell of rough terrain as a ring of its own.
 */
export const contourSampling = (cellDegrees: number, z: number): ContourSampling => {
	const latticeDegrees = 360 / (CONTOUR_CELLS * Math.pow(2, z));
	return cellDegrees >= 2 * latticeDegrees
		? { supersample: 1, passes: 0 }
		: { supersample: 2, passes: 1 };
};

/**
 * Roughly how wide the cells of a grid are, in degrees. Projected grids give
 * their spacing in metres or, rotated, in degrees; a native ICON mesh only
 * its number of cells over its extent.
 */
export const gridCellDegrees = (grid: GridData): number => {
	switch (grid.type) {
		case 'regular':
			return grid.dx ?? (grid.longitude[1] - grid.longitude[0]) / Math.max(1, grid.nx - 1);
		case 'gaussian':
			return 180 / (2 * grid.gaussianGridLatitudeLines + 0.5);
		case 'projectedFromBounds':
			return (grid.latitude[1] - grid.latitude[0]) / Math.max(1, grid.ny - 1);
		case 'projectedFromGeographicOrigin':
		case 'projectedFromProjectedOrigin':
			return grid.dx > 5 ? grid.dx / 111_000 : grid.dx;
		case 'latband': {
			const [west, south, east, north] = grid.bounds ?? [-180, -90, 180, 90];
			const toRadians = Math.PI / 180;
			// square degrees of the extent, as the sphere has them
			const area =
				((east - west) * (Math.sin(north * toRadians) - Math.sin(south * toRadians))) / toRadians;
			return Math.sqrt(area / Math.max(1, grid.nx));
		}
	}
};

/**
 * Lattice cells traced beyond each tile edge. A line is rounded from its
 * neighbouring vertices, so both tiles sharing an edge need the same vertices
 * a few cells either side of it to draw the same curve there.
 */
const BUFFER = 3;
/** Corner-cutting passes that round the traced polylines. */
const ROUNDING_PASSES = 1;
/** A closed ring no larger than this many lattice cells is noise, not a feature. */
const SPECK_CELLS = 4;

/** One pass of the 1-4-6-4-1 kernel along both axes of a square array, in place. */
const smooth = (values: Float64Array, size: number, scratch: Float64Array): void => {
	const last = size - 1;
	for (let r = 0; r < size; r++) {
		const row = r * size;
		for (let c = 0; c < size; c++) {
			scratch[row + c] =
				(values[row + Math.max(c - 2, 0)] +
					4 * values[row + Math.max(c - 1, 0)] +
					6 * values[row + c] +
					4 * values[row + Math.min(c + 1, last)] +
					values[row + Math.min(c + 2, last)]) /
				16;
		}
	}
	for (let r = 0; r < size; r++) {
		const up2 = Math.max(r - 2, 0) * size;
		const up1 = Math.max(r - 1, 0) * size;
		const down1 = Math.min(r + 1, last) * size;
		const down2 = Math.min(r + 2, last) * size;
		const row = r * size;
		for (let c = 0; c < size; c++) {
			values[row + c] =
				(scratch[up2 + c] +
					4 * scratch[up1 + c] +
					6 * scratch[row + c] +
					4 * scratch[down1 + c] +
					scratch[down2 + c]) /
				16;
		}
	}
};

/**
 * The field on the contour lattice of a tile: sampled `sampling.supersample` times
 * finer than the lattice and smoothed, so a lattice value stands for the
 * field around its node rather than for the one point it sits on. Without
 * this a tile of the whole world traces every grid cell of rough terrain as
 * a ring of its own. Sample positions are fixed in the world, so neighbouring
 * tiles agree on the nodes they share.
 *
 * Returns the values of the nodes -BUFFER..CONTOUR_CELLS+BUFFER per axis, row
 * by row from the north, with their longitudes and latitudes.
 */
const contourLattice = (
	sampleValue: ValueSampler,
	x: number,
	y: number,
	z: number,
	valueOffset: number,
	sampling: ContourSampling
): { values: Float64Array; lons: Float64Array; lats: Float64Array; size: number } => {
	// Each pass reaches two samples further, which is how far the clamped
	// array edge bleeds inwards: the halo keeps that out of the nodes.
	const { supersample, passes } = sampling;
	const halo = 2 * passes;
	const first = -BUFFER * supersample - halo;
	const fineSize = (CONTOUR_CELLS + 2 * BUFFER) * supersample + 2 * halo + 1;
	const perTile = CONTOUR_CELLS * supersample;

	const fineLons = new Float64Array(fineSize);
	const fineLats = new Float64Array(fineSize);
	for (let k = 0; k < fineSize; k++) {
		// Past the antimeridian the samples come from the other side of the world
		const lon = tile2lon(x + (first + k) / perTile, z);
		fineLons[k] = lon < -180 ? lon + 360 : lon >= 180 ? lon - 360 : lon;
		fineLats[k] = tile2lat(y + (first + k) / perTile, z);
	}

	// Missing samples carry no weight; smoothing sums and weights alike keeps
	// them out of the average instead of pulling it to zero.
	const sums = new Float64Array(fineSize * fineSize);
	const weights = new Float64Array(fineSize * fineSize);
	for (let r = 0; r < fineSize; r++) {
		const lat = fineLats[r];
		const row = r * fineSize;
		for (let c = 0; c < fineSize; c++) {
			const value = sampleValue(lat, fineLons[c]) + valueOffset;
			if (!isNaN(value)) {
				sums[row + c] = value;
				weights[row + c] = 1;
			}
		}
	}
	const scratch = new Float64Array(fineSize * fineSize);
	for (let pass = 0; pass < passes; pass++) {
		smooth(sums, fineSize, scratch);
		smooth(weights, fineSize, scratch);
	}

	const size = CONTOUR_CELLS + 2 * BUFFER + 1;
	const values = new Float64Array(size * size);
	const lons = new Float64Array(size);
	const lats = new Float64Array(size);
	for (let r = 0; r < size; r++) {
		const fineRow = (halo + r * supersample) * fineSize;
		lons[r] = tile2lon(x + (r - BUFFER) / CONTOUR_CELLS, z);
		lats[r] = tile2lat(y + (r - BUFFER) / CONTOUR_CELLS, z);
		for (let c = 0; c < size; c++) {
			const k = fineRow + halo + c * supersample;
			// Mostly missing surroundings: the data ends here, and so do the lines
			values[r * size + c] = weights[k] > 0.5 ? sums[k] / weights[k] : NaN;
		}
	}
	return { values, lons, lats, size };
};

/**
 * Round a traced polyline by cutting its corners (Chaikin). An open line
 * keeps its two ends; a ring, whose last point repeats its first, stays closed.
 */
const roundLine = (line: number[]): number[] => {
	const closed =
		line.length >= 8 && line[0] === line[line.length - 2] && line[1] === line[line.length - 1];
	let points = line;
	for (let pass = 0; pass < ROUNDING_PASSES; pass++) {
		const count = points.length / 2;
		if (count < 3) break;
		const out: number[] = [];
		if (!closed) out.push(points[0], points[1]);
		for (let k = 0; k < count - 1; k++) {
			const ax = points[2 * k];
			const ay = points[2 * k + 1];
			const bx = points[2 * k + 2];
			const by = points[2 * k + 3];
			out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by);
			out.push(0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
		}
		if (closed) out.push(out[0], out[1]);
		else out.push(points[points.length - 2], points[points.length - 1]);
		points = out;
	}
	return points;
};

export const generateContours = (
	pbf: PbfWriter,
	sampleValue: ValueSampler,
	x: number,
	y: number,
	z: number,
	/** Width of the cells of the grid the samples come from (gridCellDegrees). */
	cellDegrees: number,
	intervals: number[],
	clippingOptions: ResolvedClippingOptions | undefined,
	// Added to every sample so contour crossings fall off the quantization grid,
	// matching the raster (see halfQuantum / worker). Keeps contours aligned with
	// the colour band edges.
	valueOffset: number = 0,
	extent: number = VECTOR_TILE_EXTENT
) => {
	const features = [];
	let cursor: [number, number] = [0, 0];

	const width = CONTOUR_CELLS;
	const height = CONTOUR_CELLS;

	const multiplier = extent / width;
	let i: number, j: number;
	const segments: { [ele: number]: number[][] } = {};
	const fragmentByStartByLevel: Map<number, Map<number, Fragment>> = new Map();
	const fragmentByEndByLevel: Map<number, Map<number, Fragment>> = new Map();

	const isInsideClip = createClippingTester(clippingOptions);

	// User-provided interval lists are only cullable when ascending; color-scale
	// breakpoints always are.
	const intervalsSorted = intervals.length > 1 && isAscending(intervals);

	const processThreshold = (
		threshold: number,
		j: number,
		i: number,
		bld: number,
		tld: number,
		brd: number,
		trd: number
	): void => {
		const tl = tld >= threshold;
		const tr = trd >= threshold;
		const bl = bld >= threshold;
		const br = brd >= threshold;
		for (const segment of CASES[(tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0)]) {
			let fragmentByStart = fragmentByStartByLevel.get(threshold);
			if (!fragmentByStart) fragmentByStartByLevel.set(threshold, (fragmentByStart = new Map()));
			let fragmentByEnd = fragmentByEndByLevel.get(threshold);
			if (!fragmentByEnd) fragmentByEndByLevel.set(threshold, (fragmentByEnd = new Map()));
			const start = segment[0];
			const end = segment[1];
			// Shifted by the buffer, so the cells left of and above the tile
			// keep their edges apart from those of the row before
			const startIndex = index(width + 2 * BUFFER, j + BUFFER, i + BUFFER, start);
			const endIndex = index(width + 2 * BUFFER, j + BUFFER, i + BUFFER, end);
			let f, g;

			if ((f = fragmentByEnd.get(startIndex))) {
				fragmentByEnd.delete(startIndex);
				if ((g = fragmentByStart.get(endIndex))) {
					fragmentByStart.delete(endIndex);
					if (f === g) {
						// closing a ring
						interpolate(j, i, end, threshold, multiplier, bld, tld, brd, trd, f.append);
						if (!f.isEmpty()) {
							let list = segments[threshold];
							if (!list) {
								segments[threshold] = list = [];
							}
							list.push(f.lineString());
						}
					} else {
						// connecting 2 segments
						f.appendFragment(g);
						fragmentByEnd.set((f.end = g.end), f);
					}
				} else {
					// adding to the end of f
					interpolate(j, i, end, threshold, multiplier, bld, tld, brd, trd, f.append);
					fragmentByEnd.set((f.end = endIndex), f);
				}
			} else if ((f = fragmentByStart.get(endIndex))) {
				fragmentByStart.delete(endIndex);
				// extending the start of f
				interpolate(j, i, start, threshold, multiplier, bld, tld, brd, trd, f.prepend);
				fragmentByStart.set((f.start = startIndex), f);
			} else {
				// starting a new fragment
				const newFrag = new Fragment(startIndex, endIndex);
				interpolate(j, i, start, threshold, multiplier, bld, tld, brd, trd, newFrag.append);
				interpolate(j, i, end, threshold, multiplier, bld, tld, brd, trd, newFrag.append);
				fragmentByStart.set(startIndex, newFrag);
				fragmentByEnd.set(endIndex, newFrag);
			}
		}
	};

	const lattice = contourLattice(
		sampleValue,
		x,
		y,
		z,
		valueOffset,
		contourSampling(cellDegrees, z)
	);

	// Cell (j, i) lies between the lattice nodes j-1..j and i-1..i, in cells
	// from the tile's north-west corner.
	for (i = 1 - BUFFER; i <= height + BUFFER; i++) {
		const north = (i - 1 + BUFFER) * lattice.size;
		const south = (i + BUFFER) * lattice.size;

		for (j = 1 - BUFFER; j <= width + BUFFER; j++) {
			const c = j + BUFFER; // right column of this cell; c-1 = left
			const tld = lattice.values[north + c - 1];
			const trd = lattice.values[north + c];
			const bld = lattice.values[south + c - 1];
			const brd = lattice.values[south + c];

			if (isNaN(tld) || isNaN(trd) || isNaN(brd) || isNaN(bld)) {
				continue;
			}

			if (isInsideClip && !isInsideClip(lattice.lons[c], lattice.lats[i - 1 + BUFFER])) {
				continue;
			}

			const cellMin = Math.min(Math.min(tld, trd), Math.min(bld, brd));
			const cellMax = Math.max(Math.max(tld, trd), Math.max(bld, brd));

			if (intervals.length === 1) {
				const interval = intervals[0];
				const start = Math.ceil(cellMin / interval) * interval;
				const steps = Math.floor(cellMax / interval) - Math.ceil(cellMin / interval);
				for (let k = 0; k <= steps; k++) {
					processThreshold(start + interval * k, j, i, bld, tld, brd, trd);
				}
			} else if (intervalsSorted) {
				// Only thresholds within [cellMin, cellMax] can produce segments in
				// this cell; anything outside yields the empty marching-squares case.
				const from = lowerBound(intervals, cellMin);
				const to = upperBoundInclusive(intervals, cellMax);
				for (let k = from; k <= to; k++) {
					processThreshold(intervals[k], j, i, bld, tld, brd, trd);
				}
			} else {
				for (const threshold of intervals) {
					processThreshold(threshold, j, i, bld, tld, brd, trd);
				}
			}
		}
	}

	// A ring closes on itself within the tile; one this small is a single
	// bump of the field crossing a level, which reads as a speck on the map.
	const speck = SPECK_CELLS * multiplier;
	for (const rings of Object.values(segments)) {
		for (let k = rings.length - 1; k >= 0; k--) {
			const ring = rings[k];
			let minX = Infinity;
			let maxX = -Infinity;
			let minY = Infinity;
			let maxY = -Infinity;
			for (let n = 0; n < ring.length; n += 2) {
				minX = Math.min(minX, ring[n]);
				maxX = Math.max(maxX, ring[n]);
				minY = Math.min(minY, ring[n + 1]);
				maxY = Math.max(maxY, ring[n + 1]);
			}
			if (maxX - minX <= speck && maxY - minY <= speck) rings.splice(k, 1);
		}
	}

	for (const [level, fragmentByStart] of fragmentByStartByLevel.entries()) {
		let list: number[][] | null = null;
		for (const value of fragmentByStart.values()) {
			if (!value.isEmpty()) {
				if (list == null) {
					list = segments[level] || (segments[level] = []);
				}
				list.push(value.lineString());
			}
		}
	}

	const levels = segments;

	for (const [level, segments] of Object.entries(levels)) {
		for (const traced of segments) {
			const line = roundLine(traced);
			const geom: number[] = [];
			// move to first point in segments
			let xt1, yt1;
			geom.push(command(1, 1)); // MoveTo
			const [xt0, yt0] = [Math.round(line[0]), Math.round(line[1])];
			geom.push(zigzag(xt0));
			geom.push(zigzag(yt0));
			cursor = [xt0, yt0];

			for (let i = 2; i < line.length; i = i + 2) {
				xt1 = Math.round(line[i]);
				yt1 = Math.round(line[i + 1]);

				geom.push(command(2, 1)); // LineTo
				geom.push(zigzag(xt1 - cursor[0]));
				geom.push(zigzag(yt1 - cursor[1]));
				cursor = [xt1, yt1];
			}
			features.push({
				id: 1000000 + Number(level),
				type: 2, // 2 = LineString
				properties: {
					value: level
				},
				geom
			});
		}
	}

	// write Layer
	pbf.writeMessage(3, writeLayer, {
		name: 'contours',
		extent,
		features
	});
};
