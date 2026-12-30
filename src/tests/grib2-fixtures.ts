/**
 * Builds small GRIB2 messages in memory for the decoder and reader tests:
 * a regular lat/lon grid (template 3.0) with simple packing (template 5.0)
 * or CCSDS compression (template 5.42), optionally behind a bitmap. The
 * real-world packings are covered by the fixture files `gfs-rh-7mb.grib2` and
 * `ecmwf-r-10hpa.grib2`, messages cut from a GFS and an ECMWF file.
 */

/**
 * How the test encoder writes every CCSDS block: `low` low bits per sample
 * after the unary high bits (sample splitting), or without `low` every sample
 * as it is. The zero-block and second-extension codes are left to the ECMWF
 * fixture.
 */
export interface SyntheticCcsds {
	blockSize: number;
	/** Blocks per reference sample interval. */
	interval: number;
	low?: number;
}

export interface SyntheticMessage {
	ni: number;
	nj: number;
	/** First grid point, in degrees. */
	lat1: number;
	lon1: number;
	/** Increments, in degrees. */
	di: number;
	dj: number;
	/** Values in scan order; `NaN` marks a bitmapped-out point. */
	values: number[];
	/** Power of ten the values are stored to (2 keeps two decimals). */
	decimalScale?: number;
	/** Scanning mode flags (0: west to east, north to south). */
	scanningMode?: number;
	/** Pack the values with CCSDS compression instead of simple packing. */
	ccsds?: SyntheticCcsds;
}

const bytesOf = (...parts: ArrayLike<number>[]): Uint8Array => {
	const length = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
};

const u16 = (value: number) => [(value >>> 8) & 0xff, value & 0xff];
const u32 = (value: number) => [
	(value >>> 24) & 0xff,
	(value >>> 16) & 0xff,
	(value >>> 8) & 0xff,
	value & 0xff
];
/** GRIB2 signed integer: sign bit then magnitude. */
const s32 = (value: number) => u32((value < 0 ? 0x80000000 : 0) | Math.abs(value));
const s16 = (value: number) => u16((value < 0 ? 0x8000 : 0) | Math.abs(value));
const f32 = (value: number) => {
	const view = new DataView(new ArrayBuffer(4));
	view.setFloat32(0, value);
	return [...new Uint8Array(view.buffer)];
};
const degrees = (value: number) => s32(Math.round(value * 1e6));

const section = (number: number, body: number[]) => [...u32(body.length + 5), number, ...body];

/** Packs `count`-bit unsigned integers, big-endian, padded to whole bytes. */
const packBits = (integers: number[], count: number): number[] => {
	const out: number[] = [];
	let accumulator = 0;
	let filled = 0;
	for (const integer of integers) {
		for (let bit = count - 1; bit >= 0; bit--) {
			accumulator = (accumulator << 1) | ((integer >>> bit) & 1);
			filled++;
			if (filled === 8) {
				out.push(accumulator);
				accumulator = 0;
				filled = 0;
			}
		}
	}
	if (filled > 0) out.push(accumulator << (8 - filled));
	return out;
};

/**
 * Packs `bits`-wide unsigned integers as CCSDS blocks with preprocessing:
 * each sample as its mapped difference from the one before, the first of
 * every interval as it is.
 */
const packCcsds = (integers: number[], bits: number, ccsds: SyntheticCcsds): number[] => {
	const { blockSize, interval, low } = ccsds;
	const idBits = bits > 16 ? 5 : bits > 8 ? 4 : 3;
	const maximum = 2 ** bits - 1;
	const stream: number[] = [];
	const push = (value: number, count: number) => {
		for (let bit = count - 1; bit >= 0; bit--) stream.push((value >>> bit) & 1);
	};
	const mapped = (sample: number, previous: number) => {
		const difference = sample - previous;
		const room = Math.min(previous, maximum - previous);
		if (Math.abs(difference) > room) return room + Math.abs(difference);
		return difference >= 0 ? 2 * difference : -2 * difference - 1;
	};

	for (let start = 0, block = 0; start < integers.length; start += blockSize, block++) {
		// The last block is padded by repeating the last sample
		const at = (i: number) => integers[Math.min(start + i, integers.length - 1)];
		const first = block % interval === 0;
		const coded: number[] = [];
		for (let i = first ? 1 : 0; i < blockSize; i++) coded.push(mapped(at(i), at(i - 1)));

		push(low === undefined ? 2 ** idBits - 1 : low + 1, idBits);
		if (first) push(at(0), bits);
		if (low === undefined) {
			for (const value of coded) push(value, bits);
		} else {
			for (const value of coded) {
				for (let zeros = Math.floor(value / 2 ** low); zeros > 0; zeros--) stream.push(0);
				stream.push(1);
			}
			for (const value of coded) push(value, low);
		}
	}
	return packBits(stream, 1);
};

export const buildGrib2Message = (message: SyntheticMessage): Uint8Array => {
	const { ni, nj, values } = message;
	const decimalScale = message.decimalScale ?? 0;
	const present = values.filter((value) => !Number.isNaN(value));
	const scaled = present.map((value) => Math.round(value * 10 ** decimalScale));
	const reference = Math.min(...scaled);
	const range = Math.max(...scaled) - reference;
	const bitsPerValue = range === 0 ? 0 : Math.ceil(Math.log2(range + 1));
	const bitmapped = present.length !== values.length;

	const indicator = [...'GRIB'].map((c) => c.charCodeAt(0));
	const identification = section(1, [
		...u16(7),
		...u16(0),
		2,
		1,
		1,
		...u16(2026),
		10,
		27,
		0,
		0,
		0,
		0,
		1
	]);
	const grid = section(3, [
		0,
		...u32(ni * nj),
		0,
		0,
		...u16(0), // template 3.0
		6,
		0,
		...u32(0),
		0,
		...u32(0),
		0,
		...u32(0),
		...u32(ni),
		...u32(nj),
		...u32(0), // basic angle
		...u32(0xffffffff), // subdivisions
		...degrees(message.lat1),
		...degrees(message.lon1),
		48,
		...degrees(message.lat1 - message.dj * (nj - 1)),
		...degrees(message.lon1 + message.di * (ni - 1)),
		...degrees(message.di),
		...degrees(message.dj),
		message.scanningMode ?? 0
	]);
	const product = section(4, [
		...u16(0),
		...u16(0), // template 4.0
		0,
		0,
		2,
		0,
		0,
		...u16(0),
		0,
		1,
		...u32(3),
		103,
		0,
		...u32(2),
		255,
		0,
		...u32(0)
	]);
	const { ccsds } = message;
	const representation = section(5, [
		...u32(present.length),
		...u16(ccsds ? 42 : 0), // template 5.42 or 5.0
		...f32(reference),
		...s16(0),
		...s16(decimalScale),
		bitsPerValue,
		0,
		// 3-byte samples, most significant byte first, preprocessed: what ecCodes sets
		...(ccsds ? [14, ccsds.blockSize, ...u16(ccsds.interval)] : [])
	]);
	const bitmapBits = values.map((value) => (Number.isNaN(value) ? 0 : 1));
	const bitmap = bitmapped ? section(6, [0, ...packBits(bitmapBits, 1)]) : section(6, [255]);
	const integers = scaled.map((value) => value - reference);
	const data = section(
		7,
		bitsPerValue === 0
			? []
			: ccsds
				? packCcsds(integers, bitsPerValue, ccsds)
				: packBits(integers, bitsPerValue)
	);
	const end = [...'7777'].map((c) => c.charCodeAt(0));

	const body = bytesOf(identification, grid, product, representation, bitmap, data, end);
	const totalLength = 16 + body.length;
	return bytesOf(
		indicator,
		[0, 0, 0, 2],
		[0, 0, 0, 0],
		u32(totalLength), // low half of the 64-bit length; the high half is zero
		body
	);
};
