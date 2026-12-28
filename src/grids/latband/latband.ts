import {
	degreesToRadians,
	normalizeLon,
	radiansToDegrees,
	tile2lat,
	tile2lon
} from '../../utils/math';
import { GridInterface, GridPoint } from '../interface';

import {
	type BufferConstructor,
	type LatBandTriangulation,
	NO_CELL,
	POLYGON_CORNERS,
	buildCellNeighbours,
	meshOfPolygons,
	triangulateLatBand
} from './triangulation';

import { Bounds, DimensionRange, InterpolationMethod, LatBandGridData } from '../../types';

// Grid over the cell index of a native ICON domain: the cell centres of a
// global or limited-area icosahedral mesh as float32 unit vectors with their
// cell index, bucketed into equal-height latitude bands and cos(lat)-scaled
// longitude columns. It is the index the backend keeps for the API's point
// lookup (open-meteo `ReducedLatLon`, format LATBAND1), built here from the
// downloaded centres with the same bands (centres.ts), so map and API
// attribute a coordinate to the same cell.
//
// Cells are rendered from their centres alone; the file holds no mesh:
//   - 'nearest' attributes a coordinate to the nearest centre. For a Delaunay-
//     like mesh the boundary between two cells is parallel to their shared
//     edge, offset by half the difference of the two centre-to-edge distances
//     (a few percent of a cell on ICON grids), so the triangles are reproduced
//     up to that shift.
//   - 'linear' interpolates on the Delaunay cells of the centres, i.e. the
//     dual mesh: hexagons on an ICON grid, each filled as a fan of triangles
//     around its centre, which carries the mean of its corners. It is exact
//     at every cell centre and linear along the line between two neighbouring
//     ones.
//   - 'cubic' and 'monotone' draw a cubic patch over each triangle of the
//     same fan, with the slope at a cell taken from the cells next to it and
//     the result held within the values around the hexagon (see rasterise).
// The mesh is computed from the centres once per grid (triangulation.ts), so
// tiles and point values use the same one, at every zoom.
// A coordinate more than 1.5 cell spacings from any centre belongs to no cell
// (the API's acceptance radius for ICON), which bounds a limited-area grid
// half a cell beyond its outermost centres.
//
// Layout (little endian, ReducedLatLonArtifact.swift): 64-byte header [magic
// 'LATBAND1', version u32, count, bandCount, firstBand, storedBands, buckets,
// number, global, uuid(16), reserved(8)], storedBands × 16-byte band
// [columns, startColumn, storedColumns, firstBucket], a bucket directory of
// (buckets + 1) u32 record positions, then 16-byte records [x, y, z f32,
// id u32] from the next 16-byte boundary. The backend's file ends with a
// reverse directory u32[id] → record, which is left out here: every lookup
// already yields the record.

interface Band {
	columns: number;
	startColumn: number;
	storedColumns: number;
	firstBucket: number;
}

export interface LatBandIndex {
	count: number;
	bandCount: number;
	firstBand: number;
	bands: Band[];
	global: boolean;
	/** bucket b holds records [directory[b], directory[b + 1]) */
	directory: Uint32Array;
	/** 4 floats per record: unit vector x, y, z, then the cell index (read via `ids`) */
	records: Float32Array;
	ids: Uint32Array;
	/** mean centre spacing in radians: sqrt(covered area / cells) */
	spacing: number;
}

const MAGIC = 'LATBAND1';
const HEADER_BYTES = 64;
const BAND_BYTES = 16;
const RECORD_BYTES = 16;
// nearest-neighbour candidates kept per query for the inverse-distance fallback
const CANDIDATES = 16;
// the acceptance radius, and the longest triangle edge kept (see triangulation.ts)
const ACCEPT_SPACINGS = 1.5;
const MAX_EDGE_SPACINGS = Math.sqrt(3) * ACCEPT_SPACINGS;
// the reach of a lookup's first pass, which finds the centre of nearly every
// coordinate inside the grid
const NEAR_SPACINGS = 1.05;
// the latitude Web Mercator reaches to
const MERCATOR_LAT = 85.0511287798066;
// the mean centre spacing in pixels from which a tile fills polygons
const RASTER_MIN_CELL_PX = 0.75;
// a pixel no cell has claimed (see nearestCells)
const UNCLAIMED = -2;
// the mean centre spacing in pixels from which a tile interpolates between cells
const INTERPOLATE_MIN_CELL_PX = 1.5;

export const parseLatBand = (buffer: ArrayBufferLike): LatBandIndex => {
	if (buffer.byteLength < HEADER_BYTES) throw new Error('LATBAND1 index is truncated');
	const magic = String.fromCharCode(...new Uint8Array(buffer, 0, MAGIC.length));
	if (magic !== MAGIC) throw new Error('Not a LATBAND1 index');
	const view = new DataView(buffer);
	const u32 = (offset: number) => view.getUint32(offset, true);
	const version = u32(8);
	if (version !== 1) throw new Error(`Unsupported LATBAND1 version ${version}`);
	const count = u32(12);
	const bandCount = u32(16);
	const firstBand = u32(20);
	const storedBands = u32(24);
	const buckets = u32(28);
	const global = u32(36) === 1;
	const bands: Band[] = [];
	for (let i = 0; i < storedBands; i++) {
		const o = HEADER_BYTES + i * BAND_BYTES;
		bands.push({
			columns: u32(o),
			startColumn: u32(o + 4),
			storedColumns: u32(o + 8),
			firstBucket: u32(o + 12)
		});
	}
	const directoryOffset = HEADER_BYTES + storedBands * BAND_BYTES;
	const recordsOffset =
		Math.ceil((directoryOffset + (buckets + 1) * 4) / RECORD_BYTES) * RECORD_BYTES;
	const expectedBytes = recordsOffset + count * RECORD_BYTES;
	if (buffer.byteLength !== expectedBytes) {
		throw new Error(`LATBAND1 index has ${buffer.byteLength} bytes, expected ${expectedBytes}`);
	}
	const bandHeight = Math.PI / bandCount;
	let area = 0;
	bands.forEach((band, i) => {
		const lat = -Math.PI / 2 + (firstBand + i + 0.5) * bandHeight;
		area += band.storedColumns * ((2 * Math.PI) / band.columns) * bandHeight * Math.cos(lat);
	});
	return {
		count,
		bandCount,
		firstBand,
		bands,
		global,
		directory: new Uint32Array(buffer, directoryOffset, buckets + 1),
		records: new Float32Array(buffer, recordsOffset, count * 4),
		ids: new Uint32Array(buffer, recordsOffset, count * 4),
		spacing: Math.sqrt(area / count)
	};
};

const normalizeDegrees = (deg: number): number => ((deg % 360) + 360) % 360;

/**
 * Pixels over the map: of a world `worldPx` pixels wide, the ones from
 * (originX, originY) on. The geographic box around them finds the polygons.
 */
interface Raster {
	width: number;
	height: number;
	worldPx: number;
	originX: number;
	originY: number;
	south: number;
	west: number;
	north: number;
	east: number;
}

// Cells per block of a covering run (see getCoveringRuns): the chunk length
// of the cell dimension in the data files.
const RUN_BLOCK = 1024;
// Centre spacings a covering run reaches beyond its box.
const RUN_MARGIN_SPACINGS = 3;
// Share of the cells from which the runs of a box are replaced by all cells.
const RUN_WHOLE_SHARE = 0.8;

export class LatBandGrid implements GridInterface {
	private readonly nx: number;
	private readonly ny: number;
	private readonly nxStart: number;
	private readonly index: LatBandIndex;
	private readonly bandHeight: number;
	// radius (radians) within which a coordinate is attributed to a centre, and
	// the wider radius the interpolation gathers its neighbourhood from
	private readonly acceptRadius: number;
	private readonly gatherRadius: number;
	private readonly acceptChord2: number;
	private readonly gatherChord2: number;
	private readonly bounds: Bounds;
	// the longest triangle edge (radians)
	private readonly triangleReach: number;
	/** The Delaunay triangulation of the centres, shared with the GPU layer. */
	readonly triangulation: LatBandTriangulation;

	// the radius the first pass of a lookup scans (see scan), and the squared
	// chord distance of the centre the last scanBuckets call found
	private readonly nearRadius: number;
	private readonly nearChord2: number;
	private scanDist = 0;

	// the slope `slope` found last, and the neighbours it was taken from
	private slopeX = 0;
	private slopeY = 0;
	private readonly slopeXs = new Float64Array(3);
	private readonly slopeYs = new Float64Array(3);
	private readonly slopeVs = new Float64Array(3);

	// neighbourhood of the last query, nearest first (see search)
	private readonly candId = new Int32Array(CANDIDATES);
	private readonly candDist = new Float64Array(CANDIDATES);
	private candCount = 0;

	constructor(
		data: LatBandGridData,
		geometry: ArrayBufferLike,
		ranges: DimensionRange[] | null = null,
		/** The geometry's triangulation (see triangulate), computed here if absent. */
		triangulation?: LatBandTriangulation
	) {
		this.index = parseLatBand(geometry);
		if (data.nx !== this.index.count) {
			throw new Error(
				`latband grid has ${this.index.count} cells, but domain declares nx=${data.nx}`
			);
		}
		this.nx = data.nx;
		this.ny = data.ny;
		this.nxStart = ranges ? ranges[1].start : 0;
		this.bandHeight = Math.PI / this.index.bandCount;
		this.acceptRadius = ACCEPT_SPACINGS * this.index.spacing;
		this.gatherRadius = 2.5 * this.index.spacing;
		this.acceptChord2 = 4 * Math.sin(this.acceptRadius / 2) ** 2;
		this.nearRadius = Math.min(this.acceptRadius, NEAR_SPACINGS * this.index.spacing);
		this.nearChord2 = 4 * Math.sin(this.nearRadius / 2) ** 2;
		this.gatherChord2 = 4 * Math.sin(this.gatherRadius / 2) ** 2;
		this.triangleReach = MAX_EDGE_SPACINGS * this.index.spacing;
		this.bounds = this.computeBounds();
		this.triangulation = triangulation ?? LatBandGrid.triangulate(geometry);
	}

	/**
	 * The cells next to each cell (LatBandTriangulation.cellNeighbours), built
	 * the first time a smooth method asks and kept on the triangulation, in
	 * shared memory where the geometry is, so it can be handed to the tile
	 * workers like the rest of it (GridFactory.sharedGeometry).
	 */
	get cellNeighbours(): Uint32Array {
		const triangulation = this.triangulation;
		triangulation.cellNeighbours ??= buildCellNeighbours(
			triangulation.polygons,
			this.index.count,
			triangulation.polygons.buffer instanceof ArrayBuffer ? ArrayBuffer : SharedArrayBuffer
		);
		return triangulation.cellNeighbours;
	}

	/**
	 * The triangulation of a cell index's centres (see triangulation.ts):
	 * seconds for a global grid, so computed once per grid in a worker and
	 * passed to every LatBandGrid of it.
	 */
	static triangulate(geometry: ArrayBufferLike, Buffer?: BufferConstructor): LatBandTriangulation {
		const index = parseLatBand(geometry);
		return triangulateLatBand(index, MAX_EDGE_SPACINGS * index.spacing, Buffer);
	}

	/**
	 * The triangulation of a cell index whose polygons come from the grid's
	 * mesh file (mesh.ts), which leaves the triangulating to the generator.
	 */
	static meshOf(
		geometry: ArrayBufferLike,
		polygons: Uint32Array,
		Buffer?: BufferConstructor
	): LatBandTriangulation {
		return meshOfPolygons(parseLatBand(geometry), polygons, Buffer);
	}

	private computeBounds(): Bounds {
		const { bands, firstBand, bandCount, global } = this.index;
		if (global) return [-180, -90, 180, 90];
		const bandDeg = 180 / bandCount;
		let west = Infinity;
		let east = -Infinity;
		for (const band of bands) {
			if (band.storedColumns === 0) continue;
			const degPerColumn = 360 / band.columns;
			const lonWest = -180 + band.startColumn * degPerColumn;
			west = Math.min(west, lonWest);
			east = Math.max(east, lonWest + band.storedColumns * degPerColumn);
		}
		return [west, -90 + firstBand * bandDeg, east, -90 + (firstBand + bands.length) * bandDeg];
	}

	getBounds(): Bounds {
		return this.bounds;
	}

	/** Mean centre spacing in radians (see LatBandIndex.spacing). */
	get spacing(): number {
		return this.index.spacing;
	}

	getCenter(): { lng: number; lat: number } {
		const [west, south, east, north] = this.bounds;
		return { lng: (west + east) / 2, lat: (south + north) / 2 };
	}

	getBoundaryPolygon(): Array<[number, number]> {
		const { bands, firstBand, bandCount, global } = this.index;
		if (global) {
			return [
				[-180, -90],
				[180, -90],
				[180, 90],
				[-180, 90],
				[-180, -90]
			];
		}
		// The stored column span of each band outlines the data at bucket
		// resolution: west edges bottom-up, east edges top-down. Consecutive bands
		// with the same edge longitude merge into one vertical segment.
		const bandDeg = 180 / bandCount;
		const west: Array<[number, number]> = [];
		const east: Array<[number, number]> = [];
		const extend = (edge: Array<[number, number]>, lon: number, lat0: number, lat1: number) => {
			const last = edge[edge.length - 1];
			if (last && last[0] === lon) last[1] = lat1;
			else edge.push([lon, lat0], [lon, lat1]);
		};
		bands.forEach((band, i) => {
			if (band.storedColumns === 0) return;
			const lat0 = -90 + (firstBand + i) * bandDeg;
			const degPerColumn = 360 / band.columns;
			const lonWest = -180 + band.startColumn * degPerColumn;
			extend(west, lonWest, lat0, lat0 + bandDeg);
			extend(east, lonWest + band.storedColumns * degPerColumn, lat0, lat0 + bandDeg);
		});
		east.reverse();
		return [...west, ...east, west[0]];
	}

	/**
	 * The model's triangle around the cell centre nearest to the coordinate.
	 * Its corners are the vertices of the mesh the model runs on: the centres
	 * of the polygons the cell is a corner of, where 'nearest' changes cell on
	 * the map. A polygon of fewer than five cells is no such vertex but a piece
	 * of the grid's outline (or of a pentagon that did not merge), so a cell on
	 * the outline has fewer than three. The missing corners follow from the
	 * cell centre being the triangle's centroid: opposite two known ones, or
	 * with one known, a third of a turn on from it either way (the triangles
	 * are close to equilateral, on the map too). Without any, and past the
	 * mercator limit where the mesh is flat, there is no outline.
	 */
	getCellPolygon(lat: number, lon: number): Array<[number, number]> | null {
		if (Math.abs(lat) > MERCATOR_LAT) return null;
		const cell = this.findCell(lat, lon);
		if (cell < 0) return null;
		const { polygons, centres, mercator } = this.triangulation;
		const qx = normalizeLon(lon) / 360 + 0.5;
		const cx = mercator[2 * cell] - Math.round(mercator[2 * cell] - qx);
		const cy = mercator[2 * cell + 1];
		const cellLat = radiansToDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * cy))));
		const cellLon = (cx - 0.5) * 360;
		const vertices: Array<[number, number]> = [];
		this.forEachPolygonRange(cellLat, cellLon, cellLat, cellLon, (first, end) => {
			for (let p = first; p < end; p++) {
				const ring = POLYGON_CORNERS * p;
				if (polygons[ring + 4] === NO_CELL) continue;
				for (let k = 0; k < POLYGON_CORNERS; k++) {
					if (polygons[ring + k] !== cell) continue;
					vertices.push([centres[2 * p] - Math.round(centres[2 * p] - qx), centres[2 * p + 1]]);
					break;
				}
			}
		});
		if (vertices.length === 1) {
			const dx = vertices[0][0] - cx;
			const dy = vertices[0][1] - cy;
			const sin = Math.sqrt(3) / 2;
			vertices.push([cx - dx / 2 - dy * sin, cy + dx * sin - dy / 2]);
		}
		if (vertices.length === 2) {
			const [[ax, ay], [bx, by]] = vertices;
			vertices.push([3 * cx - ax - bx, 3 * cy - ay - by]);
		}
		if (vertices.length !== 3) return null;
		// continuous with the coordinate's own longitude, whichever world it is in
		const world = lon - (qx - 0.5) * 360;
		const ring = vertices.map(([x, y]): [number, number] => [
			(x - 0.5) * 360 + world,
			radiansToDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * y))))
		]);
		return [...ring, ring[0]];
	}

	getCoveringRanges(
		_south: number,
		_west: number,
		_north: number,
		_east: number
	): DimensionRange[] {
		// Cell order is the model's, not spatial: a lat/lon box maps to scattered
		// indices, so no single range covers it short of the whole array. What a
		// box needs of it is a list of runs (getCoveringRuns).
		return [
			{ start: 0, end: this.ny },
			{ start: 0, end: this.nx }
		];
	}

	/**
	 * The cells a lat/lon box needs, as runs [start, end) of the cell order in
	 * whole blocks of `block` cells. The model numbers neighbouring cells close
	 * together, so a view is a handful of runs and a small share of the array.
	 * The box is widened by what interpolating at its edge reads: the polygon
	 * around a point and, for the smooth methods, the cells next to its corners.
	 * Runs closer than a block are joined, and a box needing nearly everything
	 * gets the one run of everything.
	 */
	getCoveringRuns(
		south: number,
		west: number,
		north: number,
		east: number,
		block = RUN_BLOCK
	): DimensionRange[] {
		const count = this.index.count;
		const margin = radiansToDegrees(RUN_MARGIN_SPACINGS * this.index.spacing);
		const poleward = Math.max(Math.abs(south), Math.abs(north)) + margin;
		const marginLon = poleward >= 90 ? 360 : margin / Math.cos(degreesToRadians(poleward));
		// bounds give a box across the antimeridian with its west past its east
		const eastward = east < west ? east + 360 : east;
		const needed = new Uint8Array(Math.ceil(count / block));
		this.forEachRecordInBox(
			south - margin,
			west - marginLon,
			north + margin,
			eastward + marginLon,
			(_x, _y, _z, id) => {
				needed[Math.floor(id / block)] = 1;
			}
		);
		const runs: DimensionRange[] = [];
		let cells = 0;
		for (let b = 0; b < needed.length; b++) {
			if (!needed[b]) continue;
			const start = b * block;
			const end = Math.min(count, start + block);
			const last = runs[runs.length - 1];
			if (last && start - last.end <= block) last.end = end;
			else runs.push({ start, end });
		}
		for (const run of runs) cells += run.end - run.start;
		return cells >= RUN_WHOLE_SHARE * count ? [{ start: 0, end: count }] : runs;
	}

	/**
	 * Nearest centre within the acceptance radius, or -1. With `gather` the
	 * neighbourhood within the gather radius is kept in the candidate arrays,
	 * nearest first.
	 */
	private search(lat: number, lon: number, gather: boolean): number {
		const latR = degreesToRadians(Math.max(-90, Math.min(90, lat)));
		const lonR = degreesToRadians(normalizeLon(lon));
		const cosLat = Math.cos(latR);
		return this.scan(
			latR,
			lonR,
			cosLat,
			cosLat * Math.cos(lonR),
			cosLat * Math.sin(lonR),
			Math.sin(latR),
			gather
		);
	}

	/**
	 * `search` for a coordinate given in radians with its unit vector, which a
	 * tile computes once per row and column instead of once per pixel.
	 */
	private scan(
		latR: number,
		lonR: number,
		cosLat: number,
		px: number,
		py: number,
		pz: number,
		gather: boolean
	): number {
		this.candCount = 0;
		if (!gather) {
			// A coordinate inside the grid has its centre within about one spacing
			// (a triangle's corners lie one spacing from its centre), so the buckets
			// within that reach settle most lookups; only one without a centre
			// that close (outside the grid, or in a gap) scans the full radius.
			const near = this.scanBuckets(latR, lonR, cosLat, px, py, pz, this.nearRadius, false);
			if (near >= 0 && this.scanDist <= this.nearChord2) return near;
		}
		const radius = gather ? this.gatherRadius : this.acceptRadius;
		return this.scanBuckets(latR, lonR, cosLat, px, py, pz, radius, gather);
	}

	/**
	 * Nearest centre within the acceptance radius among the buckets reaching
	 * `radius` around the coordinate, or -1; its squared chord distance is left
	 * in `scanDist`.
	 */
	private scanBuckets(
		latR: number,
		lonR: number,
		cosLat: number,
		px: number,
		py: number,
		pz: number,
		radius: number,
		gather: boolean
	): number {
		const index = this.index;
		const limit = this.gatherChord2;
		const bandReach = Math.ceil(radius / this.bandHeight);
		const band = Math.floor((latR + Math.PI / 2) / this.bandHeight);
		const halfWidth = Math.min(Math.PI, radius / Math.max(cosLat, 1e-6));
		let best = -1;
		let bestDist = this.acceptChord2;
		for (let b = band - bandReach; b <= band + bandReach; b++) {
			const bi = b - index.firstBand;
			if (bi < 0 || bi >= index.bands.length) continue;
			const stored = index.bands[bi];
			const scale = stored.columns / (2 * Math.PI);
			let c0 = Math.floor((lonR - halfWidth + Math.PI) * scale);
			let c1 = Math.floor((lonR + halfWidth + Math.PI) * scale);
			if (c1 - c0 + 1 >= stored.columns) {
				c0 = 0;
				c1 = stored.columns - 1;
			}
			for (let c = c0; c <= c1; c++) {
				let column = c % stored.columns;
				if (column < 0) column += stored.columns;
				let local = column - stored.startColumn;
				if (local < 0) local += stored.columns;
				if (local >= stored.storedColumns) continue;
				const bucket = stored.firstBucket + local;
				const end = index.directory[bucket + 1];
				for (let r = index.directory[bucket]; r < end; r++) {
					const o = r * 4;
					const x = index.records[o];
					const y = index.records[o + 1];
					const z = index.records[o + 2];
					const dx = x - px;
					const dy = y - py;
					const dz = z - pz;
					const dist = dx * dx + dy * dy + dz * dz;
					if (dist < bestDist) {
						bestDist = dist;
						best = index.ids[o + 3];
					}
					if (gather && dist < limit) this.addCandidate(index.ids[o + 3], dist);
				}
			}
		}
		this.scanDist = bestDist;
		return best;
	}

	// sorted insertion, dropping the farthest once the arrays are full
	private addCandidate(id: number, dist: number): void {
		let i = this.candCount;
		if (i === CANDIDATES) {
			if (dist >= this.candDist[i - 1]) return;
			i--;
		}
		while (i > 0 && this.candDist[i - 1] > dist) {
			this.candId[i] = this.candId[i - 1];
			this.candDist[i] = this.candDist[i - 1];
			i--;
		}
		this.candId[i] = id;
		this.candDist[i] = dist;
		if (this.candCount < CANDIDATES) this.candCount++;
	}

	/** Index of the cell a coordinate belongs to, or -1 outside the grid. */
	findCell(lat: number, lon: number): number {
		return this.search(lat, lon, false);
	}

	getNearestNeighborValue(values: Float32Array, lat: number, lon: number): number {
		const cell = this.search(lat, lon, false);
		return cell < 0 ? NaN : values[cell - this.nxStart];
	}

	/**
	 * Barycentric interpolation on the fan triangle of the grid's mesh (the
	 * dual mesh) containing the point, the same triangle the tiles fill. Falls
	 * back to inverse-distance weighting when no such triangle exists (edge of
	 * a limited-area grid, missing values).
	 */
	private interpolate(values: Float32Array, lat: number, lon: number, angular: boolean): number {
		if (this.search(lat, lon, true) < 0) return NaN;
		const [ids, weights] = this.locate(values, lat, lon) ?? [[], []];
		if (ids.length === 0) {
			// inverse-distance weighting over the nearest finite values
			for (let i = 0; i < this.candCount && ids.length < 4; i++) {
				const id = this.candId[i];
				if (!isFinite(values[id - this.nxStart])) continue;
				if (this.candDist[i] === 0) return this.finish(values[id - this.nxStart], angular);
				ids.push(id);
				weights.push(1 / this.candDist[i]);
			}
			if (ids.length === 0) return NaN;
		}
		let sum = 0;
		let sx = 0;
		let sy = 0;
		let wsum = 0;
		for (let i = 0; i < ids.length; i++) {
			const value = values[ids[i] - this.nxStart];
			const w = weights[i];
			if (angular) {
				const rad = degreesToRadians(value);
				sx += w * Math.cos(rad);
				sy += w * Math.sin(rad);
			} else {
				sum += w * value;
			}
			wsum += w;
		}
		if (angular) return normalizeDegrees(radiansToDegrees(Math.atan2(sy / wsum, sx / wsum)));
		return sum / wsum;
	}

	/**
	 * The cells and weights of the fan triangle containing a coordinate, in
	 * Web Mercator like the tiles: its two corners, and the polygon's cells for
	 * the share of the centre. Undefined off the mesh, where a corner has no
	 * value, and past the mercator limit, where triangles are flat.
	 */
	private locate(values: Float32Array, lat: number, lon: number): [number[], number[]] | undefined {
		const { polygons, centres, mercator } = this.triangulation;
		const qx = normalizeLon(lon) / 360 + 0.5;
		const sinLat = Math.sin(degreesToRadians(lat));
		const qy = 0.5 - Math.max(-Math.PI, Math.min(Math.PI, Math.atanh(sinLat))) / (2 * Math.PI);
		// on an edge, float32 positions may leave both sides slightly negative
		const tolerance = -1e-6;
		const finite = (cell: number): boolean => isFinite(values[cell - this.nxStart]);
		let found: [number[], number[]] | undefined;
		this.forEachPolygonRange(lat, lon, lat, lon, (first, end) => {
			for (let p = first; p < end; p++) {
				const ring = POLYGON_CORNERS * p;
				let corners = POLYGON_CORNERS;
				while (polygons[ring + corners - 1] === NO_CELL) corners--;
				const cx = centres[2 * p] - Math.round(centres[2 * p] - qx);
				const cy = centres[2 * p + 1];
				for (let k = 0; k < corners; k++) {
					const a = polygons[ring + k];
					const b = polygons[ring + ((k + 1) % corners)];
					const ax = mercator[2 * a] - Math.round(mercator[2 * a] - qx);
					const bx = mercator[2 * b] - Math.round(mercator[2 * b] - qx);
					const ay = mercator[2 * a + 1];
					const by = mercator[2 * b + 1];
					const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
					if (d === 0) continue;
					const l0 = ((by - cy) * (qx - cx) + (cx - bx) * (qy - cy)) / d;
					const l1 = ((cy - ay) * (qx - cx) + (ax - cx) * (qy - cy)) / d;
					const l2 = 1 - l0 - l1;
					if (l0 < tolerance || l1 < tolerance || l2 < tolerance) continue;
					if (!finite(a) || !finite(b)) continue;
					// the centre is the mean of the polygon's cells with a value
					const ids = [a, b];
					const weights = [l0, l1];
					for (let i = 0; i < corners; i++) {
						if (finite(polygons[ring + i])) ids.push(polygons[ring + i]);
					}
					for (let i = 2; i < ids.length; i++) weights.push(l2 / (ids.length - 2));
					found = [ids, weights];
					return false;
				}
			}
		});
		return found;
	}

	/**
	 * The smooth surface the tiles draw ('cubic', 'monotone') at a coordinate:
	 * one pixel of them, centred on it. NaN off the mesh and where a cell is
	 * missing, like the pixels a tile then fills otherwise.
	 */
	private smoothValue(values: Float32Array, lat: number, lon: number): number {
		const latR = degreesToRadians(Math.max(-MERCATOR_LAT, Math.min(MERCATOR_LAT, lat)));
		// a world wide enough to put some 64 pixels between two centres
		const worldPx = (64 * 2 * Math.PI * Math.cos(latR)) / this.index.spacing;
		const qx = normalizeLon(lon) / 360 + 0.5;
		const qy = 0.5 - Math.atanh(Math.sin(latR)) / (2 * Math.PI);
		const out = new Float32Array(1).fill(NaN);
		const raster: Raster = {
			width: 1,
			height: 1,
			worldPx,
			originX: qx * worldPx - 0.5,
			originY: qy * worldPx - 0.5,
			south: lat,
			west: lon,
			north: lat,
			east: lon
		};
		this.rasterise(values, raster, out, true);
		return out[0];
	}

	private finish(value: number, angular: boolean): number {
		return angular ? normalizeDegrees(value) : value;
	}

	getLinearInterpolatedValue(values: Float32Array, lat: number, lon: number): number {
		return this.interpolate(values, lat, lon, false);
	}

	getLinearInterpolatedDirection(values: Float32Array, lat: number, lon: number): number {
		return this.interpolate(values, lat, lon, true);
	}

	getInterpolatedValue(
		values: Float32Array,
		lat: number,
		lon: number,
		method: InterpolationMethod
	): number {
		if (method === 'nearest') return this.getNearestNeighborValue(values, lat, lon);
		if (method !== 'linear') {
			const smooth = this.smoothValue(values, lat, lon);
			if (smooth === smooth) return smooth;
		}
		return this.interpolate(values, lat, lon, false);
	}

	/**
	 * Visits the stored buckets touching the lat/lon box as runs [first, end)
	 * of consecutive buckets (whole bands merge), until the callback returns
	 * false.
	 */
	private forEachBucketRun(
		south: number,
		west: number,
		north: number,
		east: number,
		callback: (first: number, end: number) => void | false
	): void {
		const index = this.index;
		const b0 = Math.floor((degreesToRadians(Math.max(-90, south)) + Math.PI / 2) / this.bandHeight);
		const b1 = Math.floor((degreesToRadians(Math.min(90, north)) + Math.PI / 2) / this.bandHeight);
		const lonW = degreesToRadians(west);
		const lonE = degreesToRadians(east);
		// the pending run
		let runStart = 0;
		let runEnd = 0;
		let stopped = false;
		const add = (first: number, end: number): void => {
			if (first >= end || stopped) return;
			if (first === runEnd && runEnd > runStart) {
				runEnd = end;
				return;
			}
			if (runEnd > runStart && callback(runStart, runEnd) === false) stopped = true;
			runStart = first;
			runEnd = end;
		};
		for (let b = Math.max(b0, index.firstBand); b <= b1 && !stopped; b++) {
			const bi = b - index.firstBand;
			if (bi >= index.bands.length) break;
			const { columns, startColumn, storedColumns, firstBucket } = index.bands[bi];
			const scale = columns / (2 * Math.PI);
			const c0 = Math.floor((lonW + Math.PI) * scale);
			const length = Math.floor((lonE + Math.PI) * scale) - c0 + 1;
			if (length >= columns) {
				add(firstBucket, firstBucket + storedColumns);
				continue;
			}
			// The span's band-local columns [l0, l0 + length), wrapping past the
			// last column; the stored ones are [0, storedColumns).
			const l0 = (((c0 - startColumn) % columns) + columns) % columns;
			const wrapped = l0 + length - columns;
			if (wrapped > 0) add(firstBucket, firstBucket + Math.min(wrapped, storedColumns));
			if (l0 < storedColumns) {
				add(firstBucket + l0, firstBucket + Math.min(l0 + length, storedColumns));
			}
		}
		if (!stopped && runEnd > runStart) callback(runStart, runEnd);
	}

	/**
	 * Visits the records of every stored bucket touching the lat/lon box: the
	 * cell centres as unit vectors with their cell index.
	 */
	private forEachRecordInBox(
		south: number,
		west: number,
		north: number,
		east: number,
		callback: (x: number, y: number, z: number, id: number) => void
	): void {
		const { directory, records, ids } = this.index;
		this.forEachBucketRun(south, west, north, east, (first, end) => {
			for (let r = directory[first]; r < directory[end]; r++) {
				callback(records[4 * r], records[4 * r + 1], records[4 * r + 2], ids[4 * r + 3]);
			}
		});
	}

	/**
	 * Visits every polygon that may overlap the lat/lon box, as ranges
	 * [first, end) of the mesh, until the callback returns false. Polygons are
	 * sorted by their lowest record and records are stored bucket by bucket, so
	 * the buckets within one longest edge of the box hold the lowest corner of
	 * every such polygon, and a run of buckets is one range.
	 */
	forEachPolygonRange(
		south: number,
		west: number,
		north: number,
		east: number,
		callback: (first: number, end: number) => void | false
	): void {
		const { polygonStart } = this.triangulation;
		const margin = radiansToDegrees(this.triangleReach);
		const poleward = Math.max(Math.abs(south), Math.abs(north)) + margin;
		const marginLon = poleward >= 90 ? 360 : margin / Math.cos(degreesToRadians(poleward));
		this.forEachBucketRun(
			south - margin,
			west - marginLon,
			north + margin,
			east + marginLon,
			(first, end) => {
				const firstPolygon = polygonStart[first];
				const endPolygon = polygonStart[end];
				if (endPolygon > firstPolygon) return callback(firstPolygon, endPolygon);
			}
		);
	}

	forEachPoint(callback: (point: GridPoint) => void | false, bounds?: Bounds): void {
		let stopped = false;
		const visit = (x: number, y: number, z: number, id: number) => {
			if (stopped) return;
			const lat = radiansToDegrees(Math.asin(Math.max(-1, Math.min(1, z))));
			const lon = radiansToDegrees(Math.atan2(y, x));
			if (bounds && (lat < bounds[1] || lat > bounds[3] || lon < bounds[0] || lon > bounds[2]))
				return;
			if (callback({ index: id - this.nxStart, lat, lon }) === false) stopped = true;
		};
		if (bounds) {
			this.forEachRecordInBox(bounds[1], bounds[0], bounds[3], bounds[2], visit);
			return;
		}
		const { records, ids, count } = this.index;
		for (let r = 0; r < count && !stopped; r++) {
			const o = r * 4;
			visit(records[o], records[o + 1], records[o + 2], ids[o + 3]);
		}
	}

	renderTile(
		values: Float32Array,
		x: number,
		y: number,
		z: number,
		tileSize: number,
		method: InterpolationMethod
	): Float32Array {
		const out = new Float32Array(tileSize * tileSize).fill(NaN);
		// The mean centre spacing in pixels, where the tile is nearest the equator
		// and its cells smallest. Polygons are filled once a cell spans about a
		// pixel. Below that a tile holds more polygons than pixels and each pixel
		// shows one cell of many either way, so it takes one from its bucket of
		// the index: no search, for every method.
		const worldPx = 2 ** z * tileSize;
		const north = tile2lat(y, z);
		const south = tile2lat(y + 1, z);
		const equatorward = north * south <= 0 ? 0 : Math.min(Math.abs(north), Math.abs(south));
		const cellPx =
			(this.index.spacing * worldPx) / (2 * Math.PI) / Math.cos(degreesToRadians(equatorward));

		// A row shares its latitude and a column its longitude.
		const lonR = new Float64Array(tileSize);
		const cosLon = new Float64Array(tileSize);
		const sinLon = new Float64Array(tileSize);
		const latR = new Float64Array(tileSize);
		const cos = new Float64Array(tileSize);
		const sin = new Float64Array(tileSize);
		for (let k = 0; k < tileSize; k++) {
			lonR[k] = degreesToRadians(tile2lon(x + (k + 0.5) / tileSize, z));
			cosLon[k] = Math.cos(lonR[k]);
			sinLon[k] = Math.sin(lonR[k]);
			latR[k] = degreesToRadians(tile2lat(y + (k + 0.5) / tileSize, z));
			cos[k] = Math.cos(latR[k]);
			sin[k] = Math.sin(latR[k]);
		}
		// The nearest centre of a pixel by search: for what the fills below leave
		// out (beyond the outermost centres of a limited-area grid, a polygon
		// with a missing value, an empty bucket).
		const cellAt = (i: number, j: number): number =>
			this.scan(latR[i], lonR[j], cos[i], cos[i] * cosLon[j], cos[i] * sinLon[j], sin[i], false);

		if (cellPx < RASTER_MIN_CELL_PX) {
			const { bands, firstBand, directory, ids } = this.index;
			for (let i = 0; i < tileSize; i++) {
				const band = bands[Math.floor((latR[i] + Math.PI / 2) / this.bandHeight) - firstBand];
				if (!band) continue;
				for (let j = 0; j < tileSize; j++) {
					// the bucket of the pixel, as the search finds its own (scanBuckets)
					const column = Math.floor((lonR[j] + Math.PI) * (band.columns / (2 * Math.PI)));
					const local =
						(((column - band.startColumn) % band.columns) + band.columns) % band.columns;
					// beside a limited-area grid: its rim is less than a pixel away here
					if (local >= band.storedColumns) continue;
					const bucket = band.firstBucket + local;
					const cell =
						directory[bucket + 1] > directory[bucket]
							? ids[4 * directory[bucket] + 3]
							: cellAt(i, j);
					if (cell >= 0) out[i * tileSize + j] = values[cell - this.nxStart];
				}
			}
			return out;
		}

		// tile2lon normalises to [-180, 180), so the east edge of the last column wraps
		const west = tile2lon(x, z);
		const east = tile2lon(x + 1, z);
		const raster: Raster = {
			width: tileSize,
			height: tileSize,
			worldPx,
			originX: x * tileSize,
			originY: y * tileSize,
			south,
			west,
			north,
			east: east <= west ? east + 360 : east
		};
		// Cells of a pixel or two show no interpolation: every method takes the
		// nearest cell there, which costs the same whatever their size, where
		// filling polygons that small costs most.
		if (method !== 'nearest' && cellPx >= INTERPOLATE_MIN_CELL_PX) {
			this.rasterise(values, raster, out, method !== 'linear');
			for (let i = 0; i < tileSize; i++) {
				for (let j = 0; j < tileSize; j++) {
					const pixel = i * tileSize + j;
					if (out[pixel] === out[pixel]) continue;
					const cell = cellAt(i, j);
					if (cell >= 0) out[pixel] = values[cell - this.nxStart];
				}
			}
			return out;
		}

		const cells = this.nearestCells(raster);
		const { bands, firstBand } = this.index;
		const bandReach = Math.ceil(this.acceptRadius / this.bandHeight);
		for (let i = 0; i < tileSize; i++) {
			// A pixel no cell has claimed is searched for, unless it lies beside a
			// limited-area grid, further out than a cell is accepted from: beyond
			// its bands, or beyond the columns the band of its row stores.
			const b = Math.floor((latR[i] + Math.PI / 2) / this.bandHeight) - firstBand;
			const beyondBands = b < -bandReach || b >= bands.length + bandReach;
			const band = bands[Math.min(bands.length - 1, Math.max(0, b))];
			const scale = band.columns / (2 * Math.PI);
			const columnReach = Math.ceil((this.acceptRadius / cos[i]) * scale) + 2;
			for (let j = 0; j < tileSize; j++) {
				const pixel = i * tileSize + j;
				let cell = cells[pixel];
				if (cell === UNCLAIMED) {
					if (beyondBands) continue;
					const column = Math.floor((lonR[j] + Math.PI) * scale);
					const local =
						(((column - band.startColumn) % band.columns) + band.columns) % band.columns;
					if (local >= band.storedColumns + columnReach && local < band.columns - columnReach) {
						continue;
					}
					cell = cellAt(i, j);
				}
				if (cell >= 0) out[pixel] = values[cell - this.nxStart];
			}
		}
		return out;
	}

	/**
	 * The slope of the field at a cell, per pixel of a raster: that of the plane
	 * through its three neighbours (through the cell and two of them where one
	 * is missing), shortened until it stays within the neighbours' values
	 * halfway to each of them, so the smooth surface does not swing past the
	 * data. Left in `slopeX` and `slopeY`.
	 */
	private slope(cell: number, x0: number, y0: number, values: Float32Array, raster: Raster): void {
		const { mercator } = this.triangulation;
		const { worldPx, originX, originY } = raster;
		const { nxStart, cellNeighbours, slopeXs: xs, slopeYs: ys, slopeVs: vs } = this;
		const v0 = values[cell - nxStart];
		this.slopeX = 0;
		this.slopeY = 0;
		let n = 0;
		for (let j = 3 * cell; j < 3 * cell + 3; j++) {
			const other = cellNeighbours[j];
			if (other === NO_CELL) break;
			const value = values[other - nxStart];
			if (!(value - value === 0)) continue;
			const px = mercator[2 * other] * worldPx - originX;
			xs[n] = px - Math.round((px - x0) / worldPx) * worldPx;
			ys[n] = mercator[2 * other + 1] * worldPx - originY;
			vs[n++] = value;
		}
		if (n === 2) {
			xs[2] = x0;
			ys[2] = y0;
			vs[2] = v0;
		} else if (n < 2) return;
		const ux = xs[1] - xs[0];
		const uy = ys[1] - ys[0];
		const wx = xs[2] - xs[0];
		const wy = ys[2] - ys[0];
		const det = ux * wy - uy * wx;
		if (det === 0) return;
		const gx = ((vs[1] - vs[0]) * wy - (vs[2] - vs[0]) * uy) / det;
		const gy = ((vs[2] - vs[0]) * ux - (vs[1] - vs[0]) * wx) / det;
		const low = Math.min(v0, vs[0], vs[1], vs[2]);
		const high = Math.max(v0, vs[0], vs[1], vs[2]);
		let keep = 1;
		for (let j = 0; j < n; j++) {
			const rise = (gx * (xs[j] - x0) + gy * (ys[j] - y0)) / 2;
			if (rise > 0) keep = Math.min(keep, (high - v0) / rise);
			else if (rise < 0) keep = Math.min(keep, (low - v0) / rise);
		}
		this.slopeX = gx * keep;
		this.slopeY = gy * keep;
	}

	/**
	 * The cell nearest every pixel of a raster, UNCLAIMED where none is within
	 * the reach of a lookup's first pass. Every cell in and around the raster
	 * claims the pixels within that radius of its centre, and a pixel keeps the
	 * closest claim, in pixel space like the fills (the map is conformal, so
	 * the closest there is the closest on the sphere). The work is a few visits
	 * per pixel whatever the size of the cells, where a search per pixel costs
	 * ten times that. Nearly every pixel inside the grid is claimed; the rest,
	 * and the rim of a limited-area grid, are left to the search.
	 */
	private nearestCells(raster: Raster): Int32Array {
		const { mercator } = this.triangulation;
		const { directory, ids } = this.index;
		const { width, height, worldPx, originX, originY } = raster;
		const cells = new Int32Array(width * height).fill(UNCLAIMED);
		const nearest = new Float32Array(width * height).fill(Infinity);
		// the radius in pixels at the equator; the map stretches it by 1 / cos(lat)
		const reach = (this.nearRadius * worldPx) / (2 * Math.PI);
		const margin = radiansToDegrees(this.nearRadius);
		const poleward = Math.max(Math.abs(raster.south), Math.abs(raster.north)) + margin;
		const marginLon = poleward >= 90 ? 360 : margin / Math.cos(degreesToRadians(poleward));
		this.forEachBucketRun(
			raster.south - margin,
			raster.west - marginLon,
			raster.north + margin,
			raster.east + marginLon,
			(first, end) => {
				for (let record = directory[first]; record < directory[end]; record++) {
					const cell = ids[4 * record + 3];
					const my = mercator[2 * cell + 1];
					const cy = my * worldPx - originY;
					const radius = reach * Math.cosh(Math.PI * (1 - 2 * my));
					if (cy + radius < 0 || cy - radius > height) continue;
					const y0 = Math.max(0, Math.ceil(cy - radius - 0.5));
					const y1 = Math.min(height - 1, Math.floor(cy + radius - 0.5));
					const radius2 = radius * radius;
					// the copies of the cell across the antimeridian reach a tile of the whole world
					const base = mercator[2 * cell] * worldPx - originX;
					for (let cx = base - worldPx; cx <= base + worldPx; cx += worldPx) {
						if (cx + radius < 0 || cx - radius > width) continue;
						const x0 = Math.max(0, Math.ceil(cx - radius - 0.5));
						const x1 = Math.min(width - 1, Math.floor(cx + radius - 0.5));
						for (let py = y0; py <= y1; py++) {
							const dy = py + 0.5 - cy;
							const row = py * width;
							for (let px = x0; px <= x1; px++) {
								const dx = px + 0.5 - cx;
								const distance = dx * dx + dy * dy;
								if (distance <= radius2 && distance < nearest[row + px]) {
									nearest[row + px] = distance;
									cells[row + px] = cell;
								}
							}
						}
					}
				}
			}
		);
		return cells;
	}

	/**
	 * The grid's polygons over a raster, each a fan of triangles around its
	 * centre, filled in pixel space: linear between the centre and two corners,
	 * or with `smooth` a cubic patch that also follows a slope at each of the
	 * three (a corner's from its neighbours, see `slope`; the centre's the mean
	 * of the fan's own), held within the values of the polygon's corners.
	 */
	private rasterise(
		values: Float32Array,
		raster: Raster,
		out: Float32Array,
		smooth: boolean
	): void {
		const { polygons, centres, mercator } = this.triangulation;
		const { nxStart } = this;
		const { width, height, worldPx, originX, originY } = raster;
		// corner positions, values and slopes of the polygon at hand
		const xs = new Float64Array(POLYGON_CORNERS);
		const ys = new Float64Array(POLYGON_CORNERS);
		const vs = new Float64Array(POLYGON_CORNERS);
		const gxs = new Float64Array(POLYGON_CORNERS);
		const gys = new Float64Array(POLYGON_CORNERS);
		this.forEachPolygonRange(raster.south, raster.west, raster.north, raster.east, (first, end) => {
			for (let p = first; p < end; p++) {
				const ring = POLYGON_CORNERS * p;
				const cy = centres[2 * p + 1] * worldPx - originY;
				// the copy of the centre nearest the raster, the corners next to it
				let cx = centres[2 * p] * worldPx - originX;
				cx -= Math.round((cx - width / 2) / worldPx) * worldPx;
				let corners = 0;
				let valued = 0;
				let sum = 0;
				let low = Infinity;
				let high = -Infinity;
				let minX = cx;
				let maxX = cx;
				let minY = cy;
				let maxY = cy;
				for (; corners < POLYGON_CORNERS && polygons[ring + corners] !== NO_CELL; corners++) {
					const cell = polygons[ring + corners];
					let px = mercator[2 * cell] * worldPx - originX;
					px -= Math.round((px - cx) / worldPx) * worldPx;
					const py = mercator[2 * cell + 1] * worldPx - originY;
					const value = values[cell - nxStart];
					xs[corners] = px;
					ys[corners] = py;
					vs[corners] = value;
					if (value - value === 0) {
						valued++;
						sum += value;
						if (value < low) low = value;
						if (value > high) high = value;
					}
					if (px < minX) minX = px;
					if (px > maxX) maxX = px;
					if (py < minY) minY = py;
					if (py > maxY) maxY = py;
				}
				if (valued < 2 || maxY < 0 || minY > height) continue;
				// Beside the raster in every world copy (see the fill below): left
				// out before the slopes, which are most of the work per polygon
				if (
					(maxX < 0 || minX > width) &&
					(maxX + worldPx < 0 || minX + worldPx > width) &&
					(maxX - worldPx < 0 || minX - worldPx > width)
				) {
					continue;
				}
				// the centre carries the mean of the cells with a value
				const vc = sum / valued;

				// The slopes: at the centre the area-weighted mean of the slopes of
				// the fan's linear triangles, at a corner from the cell's neighbours
				let gcx = 0;
				let gcy = 0;
				if (smooth) {
					let area = 0;
					for (let k = 0; k < corners; k++) {
						const n = k + 1 === corners ? 0 : k + 1;
						if (!(vs[k] - vs[k] === 0 && vs[n] - vs[n] === 0)) continue;
						const ux = xs[k] - cx;
						const uy = ys[k] - cy;
						const wx = xs[n] - cx;
						const wy = ys[n] - cy;
						const det = ux * wy - uy * wx;
						if (det === 0) continue;
						// the triangle's slope times its doubled area, whose sign drops out below
						gcx += (((vs[k] - vc) * wy - (vs[n] - vc) * uy) / det) * Math.abs(det);
						gcy += (((vs[n] - vc) * ux - (vs[k] - vc) * wx) / det) * Math.abs(det);
						area += Math.abs(det);
					}
					if (area > 0) {
						gcx /= area;
						gcy /= area;
					}
					for (let k = 0; k < corners; k++) {
						if (!(vs[k] - vs[k] === 0)) continue;
						this.slope(polygons[ring + k], xs[k], ys[k], values, raster);
						gxs[k] = this.slopeX;
						gys[k] = this.slopeY;
					}
				}

				// a polygon across the antimeridian also shows on the far side of a
				// zoom-0 tile
				for (let shift = -worldPx; shift <= worldPx; shift += worldPx) {
					if (maxX + shift < 0 || minX + shift > width) continue;
					for (let k = 0; k < corners; k++) {
						const n = k + 1 === corners ? 0 : k + 1;
						const va = vs[k];
						const vb = vs[n];
						if (!(va - va === 0 && vb - vb === 0)) continue;
						const ax = xs[k];
						const ay = ys[k];
						const bx = xs[n];
						const by = ys[n];
						const d = (ay - by) * (cx - bx) + (bx - ax) * (cy - by);
						if (d === 0) continue;
						const inv = 1 / d;

						// Control points of the cubic patch (Bezier form): a corner's
						// value plus a third of its slope along each edge leaving it,
						// and a middle point that keeps a quadratic field exact.
						let c01 = 0;
						let c02 = 0;
						let c10 = 0;
						let c12 = 0;
						let c20 = 0;
						let c21 = 0;
						let middle = 0;
						if (smooth) {
							c01 = vc + (gcx * (ax - cx) + gcy * (ay - cy)) / 3;
							c02 = vc + (gcx * (bx - cx) + gcy * (by - cy)) / 3;
							c10 = va + (gxs[k] * (cx - ax) + gys[k] * (cy - ay)) / 3;
							c12 = va + (gxs[k] * (bx - ax) + gys[k] * (by - ay)) / 3;
							c20 = vb + (gxs[n] * (cx - bx) + gys[n] * (cy - by)) / 3;
							c21 = vb + (gxs[n] * (ax - bx) + gys[n] * (ay - by)) / 3;
							middle = (c01 + c02 + c10 + c12 + c20 + c21) / 4 - (vc + va + vb) / 6;
						}

						const x0 = Math.max(0, Math.floor(Math.min(cx, ax, bx) + shift));
						const x1 = Math.min(width - 1, Math.ceil(Math.max(cx, ax, bx) + shift));
						const y0 = Math.max(0, Math.floor(Math.min(cy, ay, by)));
						const y1 = Math.min(height - 1, Math.ceil(Math.max(cy, ay, by)));
						for (let py = y0; py <= y1; py++) {
							const sy = py + 0.5;
							const row = py * width;
							for (let px = x0; px <= x1; px++) {
								const sx = px + 0.5 - shift;
								// weights of the centre and the first corner
								const l0 = ((ay - by) * (sx - bx) + (bx - ax) * (sy - by)) * inv;
								const l1 = ((by - cy) * (sx - bx) + (cx - bx) * (sy - by)) * inv;
								const l2 = 1 - l0 - l1;
								if (l0 < 0 || l1 < 0 || l2 < 0) continue;
								if (!smooth) {
									out[row + px] = l0 * vc + l1 * va + l2 * vb;
									continue;
								}
								const value =
									vc * l0 * l0 * l0 +
									va * l1 * l1 * l1 +
									vb * l2 * l2 * l2 +
									3 *
										(c01 * l0 * l0 * l1 +
											c02 * l0 * l0 * l2 +
											c10 * l1 * l1 * l0 +
											c12 * l1 * l1 * l2 +
											c20 * l2 * l2 * l0 +
											c21 * l2 * l2 * l1) +
									6 * middle * l0 * l1 * l2;
								out[row + px] = value < low ? low : value > high ? high : value;
							}
						}
					}
				}
			}
		});
	}
}
