// The cell centres of a native ICON grid, as the map downloads them, and the
// cell index (latband.ts) built from them in the browser.
//
// The backend's own index (data/<domain>/static/grid.bin) is made for the
// API's point lookup: 22 bytes per cell, most of it buckets and a reverse
// directory that follow from the centres. The map therefore fetches the
// centres alone, in the model's cell order, and rebuilds the buckets itself,
// with the same band count, so map and API still bucket a coordinate alike.
//
// Layout (little endian): a 24-byte header [magic 'CELLCTR1', count u32,
// scale u32, bandCount u32, global u32], then a raw deflate stream of
// 2 x count int32, stored as four byte planes (every value's lowest byte
// first): all latitudes, then all longitudes, in 1/scale degrees, each as the
// difference to the cell before it. Neighbouring cells follow each other in
// the model's order, so the differences are small and their upper bytes
// mostly zero: about 3 bytes per cell at a metre's precision.
import type { BufferConstructor } from './triangulation';

const MAGIC = 'CELLCTR1';
const HEADER_BYTES = 24;

const LATBAND_MAGIC = 'LATBAND1';
const LATBAND_HEADER_BYTES = 64;
const BAND_BYTES = 16;
const RECORD_BYTES = 16;

export interface CellCentres {
	/** Units per degree of `lat` and `lon`. */
	scale: number;
	/** Latitude bands of the backend's index for this grid (see buildLatBand). */
	bandCount: number;
	/** Whether the grid covers the whole sphere. */
	global: boolean;
	/** Per cell, in the model's cell order. */
	lat: Int32Array;
	lon: Int32Array;
}

/**
 * Writes a cell centres file. `deflateRaw` compresses the payload (node:zlib's
 * deflateRawSync in the generator script), which keeps this module free of a
 * platform dependency.
 */
export const encodeCellCentres = (
	centres: CellCentres,
	deflateRaw: (bytes: Uint8Array) => Uint8Array
): Uint8Array => {
	const count = centres.lat.length;
	const deltas = new Int32Array(count * 2);
	[centres.lat, centres.lon].forEach((values, plane) => {
		let previous = 0;
		for (let i = 0; i < count; i++) {
			deltas[plane * count + i] = values[i] - previous;
			previous = values[i];
		}
	});
	const bytes = new Uint8Array(deltas.buffer);
	const planes = new Uint8Array(bytes.length);
	for (let byte = 0; byte < 4; byte++) {
		for (let i = 0; i < deltas.length; i++) planes[byte * deltas.length + i] = bytes[i * 4 + byte];
	}
	const payload = deflateRaw(planes);
	const file = new Uint8Array(HEADER_BYTES + payload.length);
	file.set(
		[...MAGIC].map((c) => c.charCodeAt(0)),
		0
	);
	const view = new DataView(file.buffer);
	[count, centres.scale, centres.bandCount, centres.global ? 1 : 0].forEach((value, i) =>
		view.setUint32(MAGIC.length + i * 4, value, true)
	);
	file.set(payload, HEADER_BYTES);
	return file;
};

/** Reads a cell centres file. */
export const decodeCellCentres = async (file: ArrayBufferLike): Promise<CellCentres> => {
	if (file.byteLength < HEADER_BYTES) throw new Error('Cell centres file is truncated');
	const magic = String.fromCharCode(...new Uint8Array(file, 0, MAGIC.length));
	if (magic !== MAGIC) throw new Error('Not a cell centres file');
	const view = new DataView(file);
	const [count, scale, bandCount, global] = [0, 1, 2, 3].map((i) =>
		view.getUint32(MAGIC.length + i * 4, true)
	);
	const inflated = new Blob([new Uint8Array(file, HEADER_BYTES) as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new DecompressionStream('deflate-raw'));
	const planes = new Uint8Array(await new Response(inflated).arrayBuffer());
	if (planes.length !== count * 8) {
		throw new Error(`Cell centres file holds ${planes.length / 8} cells, expected ${count}`);
	}
	const values = new Int32Array(count * 2);
	const bytes = new Uint8Array(values.buffer);
	for (let byte = 0; byte < 4; byte++) {
		for (let i = 0; i < values.length; i++) bytes[i * 4 + byte] = planes[byte * values.length + i];
	}
	for (const start of [0, count]) {
		for (let i = start + 1; i < start + count; i++) values[i] += values[i - 1];
	}
	return {
		scale,
		bandCount,
		global: global === 1,
		lat: values.subarray(0, count),
		lon: values.subarray(count)
	};
};

/** Longitude columns of a latitude band: cells about as wide as the band is high. */
const columnsOf = (band: number, bandCount: number): number => {
	const height = Math.PI / bandCount;
	return Math.max(
		1,
		Math.round((2 * Math.PI * Math.cos(-Math.PI / 2 + (band + 0.5) * height)) / height)
	);
};

/**
 * Builds the cell index latband.ts reads (parseLatBand) from the centres, the
 * way the backend's ReducedLatLonArtifact.Writer lays out its grid.bin:
 * equal-height latitude bands of cos(lat)-scaled longitude columns, one bucket
 * per column, a limited-area band storing the columns between its outermost
 * cells only. `Buffer` backs the result (a SharedArrayBuffer lets every tile
 * worker use one copy).
 */
export const buildLatBand = (
	centres: CellCentres,
	Buffer: BufferConstructor = ArrayBuffer
): ArrayBufferLike => {
	const { lat, lon, scale, bandCount, global } = centres;
	const count = lat.length;
	const toRadians = Math.PI / 180 / scale;

	// Band and column of every cell
	const bandOf = new Uint32Array(count);
	const columnOf = new Uint32Array(count);
	let firstBand = global ? 0 : bandCount;
	let lastBand = global ? bandCount - 1 : -1;
	for (let i = 0; i < count; i++) {
		const band = Math.min(
			bandCount - 1,
			Math.max(0, Math.floor(((lat[i] * toRadians + Math.PI / 2) * bandCount) / Math.PI))
		);
		const columns = columnsOf(band, bandCount);
		const column = Math.floor(((lon[i] * toRadians + Math.PI) * columns) / (2 * Math.PI));
		bandOf[i] = band;
		columnOf[i] = column >= columns ? 0 : Math.max(0, column);
		if (band < firstBand) firstBand = band;
		if (band > lastBand) lastBand = band;
	}
	const storedBands = lastBand - firstBand + 1;

	// The columns a band stores: all of them on a global grid, otherwise the
	// run left after cutting the widest empty stretch (which may wrap)
	const columns = new Uint32Array(storedBands);
	const startColumn = new Uint32Array(storedBands);
	const storedColumns = new Uint32Array(storedBands);
	const firstBucket = new Uint32Array(storedBands);
	const occupied: number[][] = [];
	if (!global) {
		for (let b = 0; b < storedBands; b++) occupied.push([]);
		for (let i = 0; i < count; i++) occupied[bandOf[i] - firstBand].push(columnOf[i]);
	}
	let buckets = 0;
	for (let b = 0; b < storedBands; b++) {
		const n = columnsOf(firstBand + b, bandCount);
		columns[b] = n;
		if (global) {
			storedColumns[b] = n;
		} else if (occupied[b].length > 0) {
			const sorted = occupied[b].sort((a, c) => a - c);
			let widestGap = -1;
			for (let i = 0; i < sorted.length; i++) {
				const next = sorted[(i + 1) % sorted.length];
				const gap = (i + 1 === sorted.length ? next + n : next) - sorted[i] - 1;
				if (gap > widestGap || (gap === widestGap && next < startColumn[b])) {
					widestGap = gap;
					startColumn[b] = next;
				}
			}
			storedColumns[b] = n - widestGap;
		}
		firstBucket[b] = buckets;
		buckets += storedColumns[b];
	}

	const directoryOffset = LATBAND_HEADER_BYTES + storedBands * BAND_BYTES;
	const recordsOffset =
		Math.ceil((directoryOffset + (buckets + 1) * 4) / RECORD_BYTES) * RECORD_BYTES;
	const buffer = new Buffer(recordsOffset + count * RECORD_BYTES);
	const view = new DataView(buffer);
	new Uint8Array(buffer).set(
		[...LATBAND_MAGIC].map((c) => c.charCodeAt(0)),
		0
	);
	[1, count, bandCount, firstBand, storedBands, buckets, 0, global ? 1 : 0].forEach((value, i) =>
		view.setUint32(8 + i * 4, value, true)
	);
	for (let b = 0; b < storedBands; b++) {
		const offset = LATBAND_HEADER_BYTES + b * BAND_BYTES;
		view.setUint32(offset, columns[b], true);
		view.setUint32(offset + 4, startColumn[b], true);
		view.setUint32(offset + 8, storedColumns[b], true);
		view.setUint32(offset + 12, firstBucket[b], true);
	}

	// Counting sort of the cells into their buckets
	const bucketOf = new Uint32Array(count);
	const directory = new Uint32Array(buffer, directoryOffset, buckets + 1);
	for (let i = 0; i < count; i++) {
		const b = bandOf[i] - firstBand;
		let local = columnOf[i] - startColumn[b];
		if (local < 0) local += columns[b];
		bucketOf[i] = firstBucket[b] + local;
		directory[bucketOf[i] + 1]++;
	}
	for (let b = 1; b <= buckets; b++) directory[b] += directory[b - 1];
	const cursor = directory.slice();
	const records = new Float32Array(buffer, recordsOffset, count * 4);
	const ids = new Uint32Array(buffer, recordsOffset, count * 4);
	for (let i = 0; i < count; i++) {
		const record = cursor[bucketOf[i]]++ * 4;
		const latitude = lat[i] * toRadians;
		const longitude = lon[i] * toRadians;
		const cosLat = Math.cos(latitude);
		records[record] = cosLat * Math.cos(longitude);
		records[record + 1] = cosLat * Math.sin(longitude);
		records[record + 2] = Math.sin(latitude);
		ids[record + 3] = i;
	}
	return buffer;
};
