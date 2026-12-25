// The mesh of a native ICON grid, as the map downloads it: the polygons its
// cell centres form (triangulation.ts), found once by the generator script.
// Triangulating a grid is most of what loading it costs, seconds for a large
// one and several times that on a phone, while its outcome takes little room
// in a file: a quarter to half a megabyte per grid.
//
// Layout (little endian): a 16-byte header [magic 'CELLMSH1', cells u32,
// polygons u32], then a raw deflate stream of 6 x polygons int32 stored as
// four byte planes (every value's lowest byte first): the first cell of every
// polygon, then the second of every polygon, and so on.
//
// A polygon is the ring of its cells, written from its lowest cell on, and the
// polygons are sorted by that cell. Stored are differences, small because the
// model numbers neighbouring cells close together: the first cell against the
// one of the polygon before, every other cell against the first of its own
// (never zero, which stands for a corner the polygon does not have).
import { NO_CELL, POLYGON_CORNERS } from './triangulation';

const MAGIC = 'CELLMSH1';
const HEADER_BYTES = 16;

/**
 * Writes a mesh file from the rings of `polygons` (cell indices,
 * POLYGON_CORNERS per polygon, NO_CELL past a ring's last) of a grid of
 * `cells` cells. `deflateRaw` compresses the payload, as for the centres.
 */
export const encodeMesh = (
	polygons: Uint32Array,
	cells: number,
	deflateRaw: (bytes: Uint8Array) => Uint8Array
): Uint8Array => {
	const count = polygons.length / POLYGON_CORNERS;
	// every ring turned to start at its lowest cell
	const rings = new Uint32Array(polygons.length);
	const order = new Uint32Array(count);
	for (let p = 0; p < count; p++) {
		const ring = POLYGON_CORNERS * p;
		let corners = 0;
		let lowest = 0;
		for (; corners < POLYGON_CORNERS && polygons[ring + corners] !== NO_CELL; corners++) {
			if (polygons[ring + corners] < polygons[ring + lowest]) lowest = corners;
		}
		for (let k = 0; k < POLYGON_CORNERS; k++) {
			rings[ring + k] = k < corners ? polygons[ring + ((lowest + k) % corners)] : NO_CELL;
		}
		order[p] = p;
	}
	order.sort((a, b) => rings[POLYGON_CORNERS * a] - rings[POLYGON_CORNERS * b] || a - b);

	const stored = new Int32Array(polygons.length);
	let previous = 0;
	for (let i = 0; i < count; i++) {
		const ring = POLYGON_CORNERS * order[i];
		const first = rings[ring];
		stored[i] = first - previous;
		previous = first;
		for (let k = 1; k < POLYGON_CORNERS; k++) {
			stored[k * count + i] = rings[ring + k] === NO_CELL ? 0 : rings[ring + k] - first;
		}
	}
	const bytes = new Uint8Array(stored.buffer);
	const planes = new Uint8Array(bytes.length);
	for (let byte = 0; byte < 4; byte++) {
		for (let i = 0; i < stored.length; i++) planes[byte * stored.length + i] = bytes[i * 4 + byte];
	}
	const payload = deflateRaw(planes);
	const file = new Uint8Array(HEADER_BYTES + payload.length);
	file.set(
		[...MAGIC].map((c) => c.charCodeAt(0)),
		0
	);
	const view = new DataView(file.buffer);
	view.setUint32(MAGIC.length, cells, true);
	view.setUint32(MAGIC.length + 4, count, true);
	file.set(payload, HEADER_BYTES);
	return file;
};

/**
 * Reads a mesh file of a grid of `cells` cells: the rings of its polygons as
 * cell indices, POLYGON_CORNERS per polygon, NO_CELL past a ring's last.
 */
export const decodeMesh = async (file: ArrayBufferLike, cells: number): Promise<Uint32Array> => {
	if (file.byteLength < HEADER_BYTES) throw new Error('Mesh file is truncated');
	const magic = String.fromCharCode(...new Uint8Array(file, 0, MAGIC.length));
	if (magic !== MAGIC) throw new Error('Not a mesh file');
	const view = new DataView(file);
	if (view.getUint32(MAGIC.length, true) !== cells) {
		throw new Error(
			`Mesh file is of a grid of ${view.getUint32(MAGIC.length, true)} cells, not ${cells}`
		);
	}
	const count = view.getUint32(MAGIC.length + 4, true);
	const inflated = new Blob([new Uint8Array(file, HEADER_BYTES) as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new DecompressionStream('deflate-raw'));
	const planes = new Uint8Array(await new Response(inflated).arrayBuffer());
	if (planes.length !== count * POLYGON_CORNERS * 4) {
		throw new Error(
			`Mesh file holds ${planes.length / (POLYGON_CORNERS * 4)} polygons, expected ${count}`
		);
	}
	const stored = new Int32Array(count * POLYGON_CORNERS);
	const bytes = new Uint8Array(stored.buffer);
	for (let byte = 0; byte < 4; byte++) {
		for (let i = 0; i < stored.length; i++) bytes[i * 4 + byte] = planes[byte * stored.length + i];
	}
	const polygons = new Uint32Array(stored.length);
	let first = 0;
	for (let i = 0; i < count; i++) {
		first += stored[i];
		if (first < 0 || first >= cells)
			throw new Error('Mesh file names a cell the grid does not have');
		polygons[POLYGON_CORNERS * i] = first;
		for (let k = 1; k < POLYGON_CORNERS; k++) {
			const difference = stored[k * count + i];
			const cell = first + difference;
			if (difference < 0 || cell >= cells) {
				throw new Error('Mesh file names a cell the grid does not have');
			}
			polygons[POLYGON_CORNERS * i + k] = difference === 0 ? NO_CELL : cell;
		}
	}
	return polygons;
};
