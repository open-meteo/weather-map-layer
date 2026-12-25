import Delaunator from 'delaunator';

import type { LatBandIndex } from './latband';

// The Delaunay cells of a native ICON grid's cell centres (the LATBAND1
// records), computed once per grid and shared by the CPU tiles and the GPU
// layer, so both interpolate on the same mesh at every zoom and nothing is
// thinned.
//
// - Polygons, not triangles: the centres of the six ICON cells around a mesh
//   vertex lie on one circle, so their Delaunay cell is a hexagon, and a
//   triangulation splits it along three diagonals picked by rounding noise.
//   Interpolating on those slivers shows the pick as spikes. Triangles are
//   therefore merged across every edge whose two opposite angles add up to
//   about 180 degrees (the diagonals of a cocircular polygon: above 175 on
//   the ICON grids, whose real edges stay below 90), and each polygon is
//   drawn as a fan around its centre, which carries the mean of its corners.
//   Centres in general position keep their triangles, as polygons of three.
// - Spherical: the centres are projected stereographically from the point
//   opposite the grid (circles stay circles, so the planar Delaunay is the
//   spherical one, with no seam at the antimeridian). On a global grid that
//   point is the south pole, inside the mesh: the triangles around it (the
//   planar hull) are closed with a fan.
// - Sorted by their lowest record index: records are stored bucket by bucket,
//   band by band, so the polygons of a run of buckets form one contiguous
//   range (`polygonStart`, one entry per bucket), which is how a tile finds
//   them. The corners themselves are cell indices, like the values they look
//   up.
// - Bounded: a limited-area grid's planar hull bridges the bays of its
//   outline with slivers up to hundreds of cells long. Every triangle with an
//   edge longer than `maxEdge` is dropped; with maxEdge = sqrt(3) x the
//   acceptance radius, each kept triangle lies within the acceptance radius of
//   its corners, and a polygon reaching into a box has its lowest corner
//   within maxEdge of it. (A global mesh is closed and keeps all.)
// - `cellNeighbours` holds the cells next to each cell on those rings: the
//   three cells an ICON triangle shares an edge with. The smooth interpolation
//   takes a cell's slope from them (see LatBandGrid.slope), and nothing else
//   reads them, so the table is only built once a smooth method draws
//   (`buildCellNeighbours`): it is as large as the polygons themselves.
// - Drawn in Web Mercator, where tiles and the GPU layer interpolate:
//   `mercator` holds every centre's position once, `centres` every polygon's.

/** Corners stored per polygon; a shorter polygon ends with NO_CELL. */
export const POLYGON_CORNERS = 6;
export const NO_CELL = 0xffffffff;
// Opposite angles of a merged edge add up to more than this (degrees).
const COCIRCULAR_DEGREES = 170;

export interface LatBandTriangulation {
	/** Cell indices in ring order, POLYGON_CORNERS per polygon, sorted by the lowest record. */
	polygons: Uint32Array;
	/** First polygon whose lowest corner lies in bucket b or later; one entry per bucket and one past the last. */
	polygonStart: Uint32Array;
	/** Per cell: Web Mercator x in (0, 1] and y in [0, 1] (clamped at the poles). */
	mercator: Float32Array;
	/** Per polygon: the Web Mercator position of the mean of its corners. */
	centres: Float32Array;
	/**
	 * Per cell: the up to three cells next to it on the polygons' rings, then
	 * NO_CELL. Absent until a smooth method needs it (see buildCellNeighbours).
	 */
	cellNeighbours?: Uint32Array;
}

export type BufferConstructor = new (byteLength: number) => ArrayBufferLike;

const next = (e: number): number => (e % 3 === 2 ? e - 2 : e + 1);

/**
 * The Delaunay cells of the centres of a parsed LATBAND1 index, without the
 * triangles with an edge longer than `maxEdge` (radians) on a limited-area grid.
 * `Buffer` backs the result (a SharedArrayBuffer lets every tile worker use
 * one copy).
 */
export const triangulateLatBand = (
	index: LatBandIndex,
	maxEdge: number,
	Buffer: BufferConstructor = ArrayBuffer
): LatBandTriangulation => {
	const { count, records } = index;

	// Projection pole: opposite the grid's mean direction, or the south pole
	// for a global grid (whose mean is about zero). No centre lies on it.
	let px = 0;
	let py = 0;
	let pz = -1;
	if (!index.global) {
		let sx = 0;
		let sy = 0;
		let sz = 0;
		for (let r = 0; r < count; r++) {
			sx += records[4 * r];
			sy += records[4 * r + 1];
			sz += records[4 * r + 2];
		}
		const norm = Math.hypot(sx, sy, sz);
		px = -sx / norm;
		py = -sy / norm;
		pz = -sz / norm;
	}
	// Orthonormal basis of the plane perpendicular to the pole.
	const [ax, ay, az] = Math.abs(pz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
	let e1x = py * az - pz * ay;
	let e1y = pz * ax - px * az;
	let e1z = px * ay - py * ax;
	const e1n = Math.hypot(e1x, e1y, e1z);
	e1x /= e1n;
	e1y /= e1n;
	e1z /= e1n;
	const e2x = py * e1z - pz * e1y;
	const e2y = pz * e1x - px * e1z;
	const e2z = px * e1y - py * e1x;

	const coords = new Float64Array(2 * count);
	for (let r = 0; r < count; r++) {
		const x = records[4 * r];
		const y = records[4 * r + 1];
		const z = records[4 * r + 2];
		const k = 1 / (1 - (x * px + y * py + z * pz));
		coords[2 * r] = (x * e1x + y * e1y + z * e1z) * k;
		coords[2 * r + 1] = (x * e2x + y * e2y + z * e2z) * k;
	}
	const delaunay = new Delaunator(coords);
	const tri = delaunay.triangles;
	const half = delaunay.halfedges;
	const hull = delaunay.hull;
	const delaunayCount = tri.length / 3;

	// The slivers of a limited-area grid's hull.
	const keep = new Uint8Array(delaunayCount).fill(1);
	if (!index.global) {
		const maxChord2 = 4 * Math.sin(Math.min(Math.PI, maxEdge) / 2) ** 2;
		const chord2 = (a: number, b: number): number =>
			(records[4 * a] - records[4 * b]) ** 2 +
			(records[4 * a + 1] - records[4 * b + 1]) ** 2 +
			(records[4 * a + 2] - records[4 * b + 2]) ** 2;
		for (let t = 0; t < delaunayCount; t++) {
			const a = tri[3 * t];
			const b = tri[3 * t + 1];
			const c = tri[3 * t + 2];
			if (chord2(a, b) > maxChord2 || chord2(b, c) > maxChord2 || chord2(c, a) > maxChord2) {
				keep[t] = 0;
			}
		}
	}

	// The diagonals: edges between two kept triangles on one circle. In the
	// plane of that circle the two angles facing a chord add up to 180 degrees.
	// The cosine of that sum is compared, from the dot and cross products of
	// the edges at the facing corners: a Delaunay pair never exceeds 180
	// degrees, where the cosine falls steadily.
	const facing = (e: number): void => {
		const a = 4 * tri[e];
		const b = 4 * tri[next(e)];
		const c = 4 * tri[next(next(e))];
		const ux = records[a] - records[c];
		const uy = records[a + 1] - records[c + 1];
		const uz = records[a + 2] - records[c + 2];
		const vx = records[b] - records[c];
		const vy = records[b + 1] - records[c + 1];
		const vz = records[b + 2] - records[c + 2];
		const lengths = (ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz);
		facingDot = ux * vx + uy * vy + uz * vz;
		facingCross = Math.sqrt(Math.max(0, lengths - facingDot * facingDot));
		facingLengths = Math.sqrt(lengths);
	};
	let facingDot = 0;
	let facingCross = 0;
	let facingLengths = 0;
	const diagonal = new Uint8Array(tri.length);
	const limit = Math.cos((COCIRCULAR_DEGREES * Math.PI) / 180);
	for (let e = 0; e < tri.length; e++) {
		const twin = half[e];
		if (twin < e || !keep[Math.floor(e / 3)] || !keep[Math.floor(twin / 3)]) continue;
		facing(e);
		const dot = facingDot;
		const cross = facingCross;
		const lengths = facingLengths;
		facing(twin);
		if (dot * facingDot - cross * facingCross < limit * lengths * facingLengths) {
			diagonal[e] = diagonal[twin] = 1;
		}
	}

	// A polygon: up to POLYGON_CORNERS - 2 triangles joined by diagonals, as the
	// ring of its corners (the edges leading out of it, chained head to tail).
	// More centres on one circle split into several polygons. A fan needs the
	// polygon to surround the mean of its corners, as centres on a circle do;
	// the triangles of any other one stay apart.
	const polygonOf = new Int32Array(delaunayCount).fill(-1);
	const apart = new Uint8Array(delaunayCount);
	const members = new Int32Array(POLYGON_CORNERS - 2);
	const from = new Uint32Array(POLYGON_CORNERS);
	const to = new Uint32Array(POLYGON_CORNERS);
	const corners = new Uint32Array(POLYGON_CORNERS);
	const side = (a: number, b: number, x: number, y: number): number =>
		(coords[2 * b] - coords[2 * a]) * (y - coords[2 * a + 1]) -
		(coords[2 * b + 1] - coords[2 * a + 1]) * (x - coords[2 * a]);
	const collect = (first: number, polygon: number): number => {
		let size = 0;
		members[size++] = first;
		polygonOf[first] = polygon;
		for (let m = 0; m < size && !apart[first]; m++) {
			for (let e = 3 * members[m]; e < 3 * members[m] + 3; e++) {
				const t = Math.floor(half[e] / 3);
				if (!diagonal[e] || polygonOf[t] >= 0 || apart[t] || size === members.length) continue;
				members[size++] = t;
				polygonOf[t] = polygon;
			}
		}
		let edges = 0;
		for (let m = 0; m < size; m++) {
			for (let e = 3 * members[m]; e < 3 * members[m] + 3; e++) {
				if (diagonal[e] && polygonOf[Math.floor(half[e] / 3)] === polygon) continue;
				from[edges] = tri[e];
				to[edges++] = tri[next(e)];
			}
		}
		let x = 0;
		let y = 0;
		for (let k = 0, edge = 0; k < edges; k++) {
			corners[k] = from[edge];
			x += coords[2 * from[edge]] / edges;
			y += coords[2 * from[edge] + 1] / edges;
			const head = to[edge];
			edge = 0;
			while (edge < edges - 1 && from[edge] !== head) edge++;
		}
		if (size === 1) return edges;
		// The mean lies on the inner side of every edge, the side the first
		// triangle's own third corner is on.
		const third = tri[3 * first + 2];
		const inner = Math.sign(
			side(tri[3 * first], tri[3 * first + 1], coords[2 * third], coords[2 * third + 1])
		);
		for (let k = 0; k < edges; k++) {
			if (Math.sign(side(corners[k], corners[(k + 1) % edges], x, y)) === inner && inner !== 0)
				continue;
			for (let m = 0; m < size; m++) {
				apart[members[m]] = 1;
				if (m > 0) polygonOf[members[m]] = -1;
			}
			return collect(first, polygon);
		}
		return edges;
	};
	// Every polygon's ring of records, in a buffer that grows with them: most
	// triangles of an ICON grid end up four to a polygon.
	let rings = new Uint32Array(POLYGON_CORNERS * Math.ceil(delaunayCount / 3 + 16));
	let delaunayPolygons = 0;
	for (let t = 0; t < delaunayCount; t++) {
		if (!keep[t] || polygonOf[t] >= 0) continue;
		const size = collect(t, delaunayPolygons);
		if (POLYGON_CORNERS * (delaunayPolygons + 1) > rings.length) {
			const grown = new Uint32Array(Math.ceil(rings.length * 1.5));
			grown.set(rings);
			rings = grown;
		}
		const ring = POLYGON_CORNERS * delaunayPolygons++;
		for (let k = 0; k < POLYGON_CORNERS; k++) rings[ring + k] = k < size ? corners[k] : NO_CELL;
	}

	// A global grid's hull rings the projection pole: fan it closed.
	const fanCount = index.global && hull.length >= 3 ? hull.length - 2 : 0;
	const total = delaunayPolygons + fanCount;
	if (POLYGON_CORNERS * total > rings.length) {
		const grown = new Uint32Array(POLYGON_CORNERS * total);
		grown.set(rings);
		rings = grown;
	}
	for (let i = 0; i < fanCount; i++) {
		rings.set(
			[hull[0], hull[i + 1], hull[i + 2], NO_CELL, NO_CELL, NO_CELL],
			POLYGON_CORNERS * (delaunayPolygons + i)
		);
	}

	return meshOfRings(index, rings, total, Buffer);
};

/**
 * The mesh of a grid whose polygons are already known, read from its mesh
 * file (mesh.ts) where triangulateLatBand finds them itself: `polygons` holds
 * their rings as cell indices, POLYGON_CORNERS per polygon.
 */
export const meshOfPolygons = (
	index: LatBandIndex,
	polygons: Uint32Array,
	Buffer: BufferConstructor = ArrayBuffer
): LatBandTriangulation => {
	const { count, ids } = index;
	const recordOf = new Uint32Array(count);
	for (let r = 0; r < count; r++) recordOf[ids[4 * r + 3]] = r;
	const rings = new Uint32Array(polygons.length);
	for (let i = 0; i < polygons.length; i++) {
		rings[i] = polygons[i] === NO_CELL ? NO_CELL : recordOf[polygons[i]];
	}
	return meshOfRings(index, rings, polygons.length / POLYGON_CORNERS, Buffer);
};

/**
 * The mesh from the rings of its `total` polygons, given as records of the
 * index (POLYGON_CORNERS per polygon, NO_CELL past a ring's last): sorted
 * for the tiles to find them, with the positions they are drawn at.
 */
const meshOfRings = (
	index: LatBandIndex,
	rings: Uint32Array,
	total: number,
	Buffer: BufferConstructor
): LatBandTriangulation => {
	const { count, records, ids, directory } = index;

	// Counting sort by the lowest corner.
	const recordStart = new Uint32Array(count + 1);
	const lowest = new Uint32Array(total);
	for (let i = 0; i < total; i++) {
		let low = rings[POLYGON_CORNERS * i];
		for (let k = 1; k < POLYGON_CORNERS; k++) low = Math.min(low, rings[POLYGON_CORNERS * i + k]);
		lowest[i] = low;
		recordStart[low + 1]++;
	}
	for (let r = 0; r < count; r++) recordStart[r + 1] += recordStart[r];
	// Ranges are only ever asked for whole buckets, so the starts are kept per bucket
	const polygonStart = new Uint32Array(new Buffer(4 * directory.length));
	for (let b = 0; b < directory.length; b++) polygonStart[b] = recordStart[directory[b]];
	const cursor = recordStart.subarray(0, count);
	const polygons = new Uint32Array(new Buffer(4 * POLYGON_CORNERS * total));
	const centres = new Float32Array(new Buffer(8 * total));
	for (let i = 0; i < total; i++) {
		const s = cursor[lowest[i]]++;
		let x = 0;
		let y = 0;
		let z = 0;
		for (let k = 0; k < POLYGON_CORNERS; k++) {
			const r = rings[POLYGON_CORNERS * i + k];
			polygons[POLYGON_CORNERS * s + k] = r === NO_CELL ? NO_CELL : ids[4 * r + 3];
			if (r === NO_CELL) continue;
			x += records[4 * r];
			y += records[4 * r + 1];
			z += records[4 * r + 2];
		}
		const sinLat = z / Math.sqrt(x * x + y * y + z * z);
		const my = Math.max(-Math.PI, Math.min(Math.PI, Math.atanh(sinLat)));
		centres[2 * s] = Math.atan2(y, x) / (2 * Math.PI) + 0.5;
		centres[2 * s + 1] = 0.5 - my / (2 * Math.PI);
	}

	const mercator = new Float32Array(new Buffer(8 * count));
	for (let r = 0; r < count; r++) {
		const id = ids[4 * r + 3];
		const y = Math.max(-Math.PI, Math.min(Math.PI, Math.atanh(records[4 * r + 2])));
		mercator[2 * id] = Math.atan2(records[4 * r + 1], records[4 * r]) / (2 * Math.PI) + 0.5;
		mercator[2 * id + 1] = 0.5 - y / (2 * Math.PI);
	}
	return { polygons, polygonStart, mercator, centres };
};

/**
 * The cells next to each of `count` cells on the rings of `polygons` (see
 * LatBandTriangulation.cellNeighbours), in a buffer of `Buffer`.
 */
export const buildCellNeighbours = (
	polygons: Uint32Array,
	count: number,
	Buffer: BufferConstructor = ArrayBuffer
): Uint32Array => {
	const cellNeighbours = new Uint32Array(new Buffer(12 * count)).fill(NO_CELL);
	const link = (cell: number, other: number): void => {
		for (let j = 3 * cell; j < 3 * cell + 3; j++) {
			if (cellNeighbours[j] === other) return;
			if (cellNeighbours[j] === NO_CELL) {
				cellNeighbours[j] = other;
				return;
			}
		}
	};
	for (let p = 0; p < polygons.length / POLYGON_CORNERS; p++) {
		const ring = POLYGON_CORNERS * p;
		let corners = 0;
		while (corners < POLYGON_CORNERS && polygons[ring + corners] !== NO_CELL) corners++;
		for (let k = 0; k < corners; k++) {
			const a = polygons[ring + k];
			const b = polygons[ring + (k + 1 === corners ? 0 : k + 1)];
			link(a, b);
			link(b, a);
		}
	}
	return cellNeighbours;
};
