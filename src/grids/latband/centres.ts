// The cell centres of a native ICON grid, as the map downloads them, and the
// cell index (latband.ts) built from them in the browser.
//
// The backend's own index (data/<domain>/static/grid.bin) is made for the
// API's point lookup: 22 bytes per cell, most of it buckets and a reverse
// directory that follow from the centres. The map therefore fetches the
// centres alone, in the model's cell order, and rebuilds the buckets itself,
// with the same band count, so map and API still bucket a coordinate alike.
//
// Layout (little endian): a 28-byte header [magic 'CELLCTR2', count u32,
// scale u32, bandCount u32, global u32, period u32], one mode byte per run of
// `period` cells (none if period is 0), then a raw deflate stream of
// 2 x count int32, stored as four byte planes (every value's lowest byte
// first): all latitudes, then all longitudes, in 1/scale degrees.
//
// A value is stored as a difference that is small, so that its upper bytes are
// mostly zero. By default (mode 0) that is the difference to the cell before
// it: neighbouring cells follow each other in the model's order, which packs
// to about 3 bytes per cell at a metre's precision. A global grid also repeats
// itself: its cells are numbered through the 20 triangles of an icosahedron,
// and four of every five are the triangle before them turned by 72 degrees
// around the poles. For those runs (mode 1) a value is the difference to the
// cell one period earlier, the longitude taken around the globe: zero but for
// rounding, and a constant in longitude, which packs to almost nothing.
import type { BufferConstructor } from './triangulation';

const MAGIC = 'CELLCTR2';
const HEADER_BYTES = 28;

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

/** A longitude difference or sum, in 1/scale degrees, taken into (-180, 180] degrees. */
const aroundGlobe = (value: number, scale: number): number => {
	const turn = 360 * scale;
	const wrapped = ((value % turn) + turn) % turn;
	return wrapped > turn / 2 ? wrapped - turn : wrapped;
};

/**
 * Writes a cell centres file. With a `period` (see the layout above) every
 * run of that many cells is stored against the run before it where that is
 * the smaller of the two. `deflateRaw` compresses the payload (node:zlib's
 * deflateRawSync in the generator script), which keeps this module free of a
 * platform dependency.
 */
export const encodeCellCentres = (
	centres: CellCentres,
	deflateRaw: (bytes: Uint8Array) => Uint8Array,
	period = 0
): Uint8Array => {
	const { lat, lon, scale } = centres;
	const count = lat.length;
	const runs = period > 0 ? Math.ceil(count / period) : 0;
	const modes = new Uint8Array(runs);
	const stored = new Int32Array(count * 2);
	const delta = (values: Int32Array, i: number): number => values[i] - (i > 0 ? values[i - 1] : 0);
	for (let run = 0; run < Math.max(runs, 1); run++) {
		const start = run * period;
		const end = period > 0 ? Math.min(count, start + period) : count;
		// what both ways of storing the run cost: the size of their differences,
		// the constant turn in longitude taken off
		let byDelta = 0;
		let byPeriod = 0;
		if (run > 0) {
			const turn = aroundGlobe(lon[start] - lon[start - period], scale);
			for (let i = start; i < end; i++) {
				byDelta += Math.abs(delta(lat, i)) + Math.abs(delta(lon, i));
				byPeriod +=
					Math.abs(lat[i] - lat[i - period]) +
					Math.abs(aroundGlobe(lon[i] - lon[i - period], scale) - turn);
			}
			if (byPeriod < byDelta) modes[run] = 1;
		}
		for (let i = start; i < end; i++) {
			stored[i] = modes[run] ? lat[i] - lat[i - period] : delta(lat, i);
			stored[count + i] = modes[run] ? aroundGlobe(lon[i] - lon[i - period], scale) : delta(lon, i);
		}
	}
	const bytes = new Uint8Array(stored.buffer);
	const planes = new Uint8Array(bytes.length);
	for (let byte = 0; byte < 4; byte++) {
		for (let i = 0; i < stored.length; i++) planes[byte * stored.length + i] = bytes[i * 4 + byte];
	}
	const payload = deflateRaw(planes);
	const file = new Uint8Array(HEADER_BYTES + runs + payload.length);
	file.set(
		[...MAGIC].map((c) => c.charCodeAt(0)),
		0
	);
	const view = new DataView(file.buffer);
	[count, scale, centres.bandCount, centres.global ? 1 : 0, period].forEach((value, i) =>
		view.setUint32(MAGIC.length + i * 4, value, true)
	);
	file.set(modes, HEADER_BYTES);
	file.set(payload, HEADER_BYTES + runs);
	return file;
};

/** Reads a cell centres file. */
export const decodeCellCentres = async (file: ArrayBufferLike): Promise<CellCentres> => {
	if (file.byteLength < HEADER_BYTES) throw new Error('Cell centres file is truncated');
	const magic = String.fromCharCode(...new Uint8Array(file, 0, MAGIC.length));
	if (magic !== MAGIC) throw new Error('Not a cell centres file');
	const view = new DataView(file);
	const [count, scale, bandCount, global, period] = [0, 1, 2, 3, 4].map((i) =>
		view.getUint32(MAGIC.length + i * 4, true)
	);
	const runs = period > 0 ? Math.ceil(count / period) : 0;
	const modes = new Uint8Array(file, HEADER_BYTES, runs);
	const inflated = new Blob([new Uint8Array(file, HEADER_BYTES + runs) as Uint8Array<ArrayBuffer>])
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
	const lat = values.subarray(0, count);
	const lon = values.subarray(count);
	for (let run = 0; run < Math.max(runs, 1); run++) {
		const start = run * period;
		const end = period > 0 ? Math.min(count, start + period) : count;
		if (modes[run]) {
			for (let i = start; i < end; i++) {
				lat[i] += lat[i - period];
				lon[i] = aroundGlobe(lon[i] + lon[i - period], scale);
			}
		} else {
			for (let i = Math.max(start, 1); i < end; i++) {
				lat[i] += lat[i - 1];
				lon[i] += lon[i - 1];
			}
		}
	}
	return { scale, bandCount, global: global === 1, lat, lon };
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
