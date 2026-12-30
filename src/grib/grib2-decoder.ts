/**
 * GRIB2 decoder for the messages the indexed-GRIB reader fetches by byte
 * range, one message at a time. It covers what NCEP writes for the GFS
 * products and ECMWF for its open data: grid templates 3.0 (regular lat/lon)
 * and 3.40 (Gaussian) in plain row-major scan order, data templates 5.0
 * (simple packing), 5.2 (complex packing), 5.3 (complex packing with spatial
 * differencing) and 5.42 (CCSDS compression), and an optional bitmap.
 * Anything else is rejected with an error naming the template.
 *
 * The algorithms follow NCEP's g2clib (`simunpack.c`, `comunpack.c`), which
 * is the reference implementation of the packing templates, and for CCSDS the
 * decoder of libaec (`decode.c`), which ecCodes writes and reads it with.
 */

/** One decoded field, as laid out in the message. */
export interface Grib2Field {
	/** Points along a parallel (columns) and number of parallels (rows). */
	ni: number;
	nj: number;
	/** First grid point, in degrees. */
	lat1: number;
	lon1: number;
	/** Longitude increment, in degrees. */
	di: number;
	/** Rows run north to south (the usual NCEP order) / columns run east to west. */
	jScansNegatively: boolean;
	iScansNegatively: boolean;
	/** The values in scan order, `NaN` where the bitmap masks a point. */
	values: Float32Array;
	/** Smallest step between two packed values: 2^E / 10^D of the packing. */
	quantum: number;
}

interface GridDefinition {
	ni: number;
	nj: number;
	lat1: number;
	lon1: number;
	di: number;
	jScansNegatively: boolean;
	iScansNegatively: boolean;
}

interface DataRepresentation {
	numberOfValues: number;
	template: number;
	referenceValue: number;
	binaryScale: number;
	decimalScale: number;
	bitsPerValue: number;
	// Complex packing (templates 5.2 and 5.3)
	missingValueManagement: number;
	numberOfGroups: number;
	referenceGroupWidth: number;
	bitsPerGroupWidth: number;
	referenceGroupLength: number;
	groupLengthIncrement: number;
	lastGroupLength: number;
	bitsPerGroupLength: number;
	// Spatial differencing (template 5.3)
	differencingOrder: number;
	descriptorOctets: number;
	// CCSDS compression (template 5.42)
	ccsdsFlags: number;
	ccsdsBlockSize: number;
	ccsdsReferenceInterval: number;
}

const GRIB_MAGIC = 0x47524942; // "GRIB"
const END_MAGIC = 0x37373737; // "7777"
/**
 * More points than any model writes on one grid (a global 0.05° grid has 26
 * million). The sizes a message declares are checked before anything is
 * allocated for them: a count out of corrupt bytes would otherwise reserve
 * gigabytes, and take seconds to fill them, before the data runs out.
 */
const MAX_GRID_POINTS = 50_000_000;

/**
 * Decodes the GRIB2 message at the start of `bytes`. Trailing bytes after the
 * message are ignored, so the slice an index byte range yields can be passed
 * as is.
 */
export const decodeGrib2 = (bytes: Uint8Array): Grib2Field => {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < 16 || view.getUint32(0) !== GRIB_MAGIC) {
		throw new Error('Not a GRIB message');
	}
	if (bytes[7] !== 2) {
		throw new Error(`GRIB edition ${bytes[7]} is not supported`);
	}
	const totalLength = Number(view.getBigUint64(8));
	if (totalLength > bytes.length) {
		throw new Error(`Truncated GRIB message: ${bytes.length} of ${totalLength} bytes`);
	}

	let grid: GridDefinition | undefined;
	let representation: DataRepresentation | undefined;
	let bitmap: Uint8Array | undefined;
	let data: Uint8Array | undefined;

	let position = 16;
	while (position + 4 <= totalLength) {
		if (view.getUint32(position) === END_MAGIC) break;
		const length = view.getUint32(position);
		// Its length and number are the least a section holds; a shorter one
		// (corrupt bytes) would never move the position on
		if (length < 5) throw new Error(`Corrupt GRIB message: a section of ${length} bytes`);
		if (position + length > totalLength) {
			throw new Error('Corrupt GRIB message: a section runs past the end of the message');
		}
		const number = bytes[position + 4];
		const section = bytes.subarray(position, position + length);
		switch (number) {
			case 3:
				grid = parseGridDefinition(section);
				break;
			case 5:
				representation = parseDataRepresentation(section);
				break;
			case 6:
				bitmap = parseBitmap(section, bitmap);
				break;
			case 7:
				data = section.subarray(5);
				break;
		}
		position += length;
	}

	if (!grid || !representation || !data) {
		throw new Error('GRIB message lacks a grid, data representation or data section');
	}

	// A bitmap leaves points out of the packed values; without one there is a
	// value for every point
	const points = grid.ni * grid.nj;
	const { numberOfValues } = representation;
	if (
		points > MAX_GRID_POINTS ||
		(bitmap ? numberOfValues > points || bitmap.length * 8 < points : numberOfValues !== points)
	) {
		throw new Error(`GRIB message holds ${numberOfValues} values for a ${grid.ni}x${grid.nj} grid`);
	}

	const packed = unpack(data, representation);
	const values = bitmap ? applyBitmap(packed, bitmap, points) : packed;

	return {
		...grid,
		values,
		quantum: 2 ** representation.binaryScale / 10 ** representation.decimalScale
	};
};

/** GRIB2 signed integer: a sign bit followed by the magnitude. */
const getSigned32 = (view: DataView, offset: number): number => {
	const raw = view.getUint32(offset);
	return raw & 0x80000000 ? -(raw & 0x7fffffff) : raw;
};

const getSigned16 = (view: DataView, offset: number): number => {
	const raw = view.getUint16(offset);
	return raw & 0x8000 ? -(raw & 0x7fff) : raw;
};

const MISSING_UINT32 = 0xffffffff;

const parseGridDefinition = (section: Uint8Array): GridDefinition => {
	const view = new DataView(section.buffer, section.byteOffset, section.byteLength);
	const template = view.getUint16(12);
	// Both templates share the layout up to and including the scanning mode;
	// 3.40 only reinterprets the j increment as the Gaussian N.
	if (template !== 0 && template !== 40) {
		throw new Error(`GRIB grid template 3.${template} is not supported`);
	}
	const ni = view.getUint32(30);
	const nj = view.getUint32(34);
	if (ni === MISSING_UINT32 || nj === MISSING_UINT32) {
		throw new Error('GRIB grids with a variable number of points per row are not supported');
	}

	// Coordinates are in units of the basic angle, which is 10^-6 degrees
	// unless the message defines its own subdivision
	const basicAngle = view.getUint32(38);
	const subdivisions = view.getUint32(42);
	const unit =
		basicAngle === 0 || basicAngle === MISSING_UINT32 || subdivisions === MISSING_UINT32
			? 1e-6
			: basicAngle / subdivisions;

	const lat1 = getSigned32(view, 46) * unit;
	const lon1 = getSigned32(view, 50) * unit;
	const diRaw = view.getUint32(63);
	const di = diRaw === MISSING_UINT32 ? 360 / ni : diRaw * unit;

	const scanningMode = section[71];
	if (scanningMode & 0x20 || scanningMode & 0x10) {
		throw new Error('GRIB column-major or boustrophedonic scanning is not supported');
	}

	return {
		ni,
		nj,
		lat1,
		lon1,
		di,
		iScansNegatively: (scanningMode & 0x80) !== 0,
		jScansNegatively: (scanningMode & 0x40) === 0
	};
};

const parseDataRepresentation = (section: Uint8Array): DataRepresentation => {
	const view = new DataView(section.buffer, section.byteOffset, section.byteLength);
	const template = view.getUint16(9);
	if (template !== 0 && template !== 2 && template !== 3 && template !== 42) {
		throw new Error(`GRIB data representation template 5.${template} is not supported`);
	}
	const complex = template === 2 || template === 3;
	const ccsds = template === 42;
	return {
		numberOfValues: view.getUint32(5),
		template,
		referenceValue: view.getFloat32(11),
		binaryScale: getSigned16(view, 15),
		decimalScale: getSigned16(view, 17),
		bitsPerValue: section[19],
		missingValueManagement: complex ? section[22] : 0,
		numberOfGroups: complex ? view.getUint32(31) : 0,
		referenceGroupWidth: complex ? section[35] : 0,
		bitsPerGroupWidth: complex ? section[36] : 0,
		referenceGroupLength: complex ? view.getUint32(37) : 0,
		groupLengthIncrement: complex ? section[41] : 0,
		lastGroupLength: complex ? view.getUint32(42) : 0,
		bitsPerGroupLength: complex ? section[46] : 0,
		differencingOrder: template === 3 ? section[47] : 0,
		descriptorOctets: template === 3 ? section[48] : 0,
		ccsdsFlags: ccsds ? section[21] : 0,
		ccsdsBlockSize: ccsds ? section[22] : 0,
		ccsdsReferenceInterval: ccsds ? view.getUint16(23) : 0
	};
};

/**
 * The bitmap section's bits, or the previous bitmap when the section refers
 * to it (indicator 254), or none (255).
 */
const parseBitmap = (section: Uint8Array, previous: Uint8Array | undefined) => {
	const indicator = section[5];
	if (indicator === 255) return undefined;
	if (indicator === 254) return previous;
	if (indicator !== 0) {
		throw new Error(`Predefined GRIB bitmap ${indicator} is not supported`);
	}
	return section.subarray(6);
};

/** Spreads packed values over the grid: `NaN` wherever the bitmap bit is clear. */
const applyBitmap = (packed: Float32Array, bitmap: Uint8Array, count: number): Float32Array => {
	const values = new Float32Array(count);
	let next = 0;
	for (let i = 0; i < count; i++) {
		const present = bitmap[i >>> 3] & (0x80 >>> (i & 7));
		values[i] = present ? packed[next++] : NaN;
	}
	return values;
};

const ENDED = 'GRIB data section ended before all values were read';

/**
 * The 32 bits from bit `position` on, as an unsigned integer; zeros past the
 * end of `bytes`. Taking them in one go is what keeps the per-value loops
 * short: a field is a million bit fields of a few bits each, and walking them
 * byte by byte took most of the decoding time.
 */
const peek32 = (bytes: Uint8Array, position: number): number => {
	const index = position >>> 3;
	const shift = position & 7;
	// Four bytes shifted to the bit offset, topped up from a fifth one
	const high =
		((bytes[index] << 24) |
			(bytes[index + 1] << 16) |
			(bytes[index + 2] << 8) |
			bytes[index + 3]) <<
		shift;
	return (high | (bytes[index + 4] >>> (8 - shift))) >>> 0;
};

/**
 * Reads big-endian bit fields of up to 53 bits from a byte array. The loops
 * over the packed values read with `peek32` on a local copy of `position`
 * instead, after one `need` for the whole run.
 */
class BitReader {
	position = 0;
	/** Number of bits there are to read. */
	readonly length: number;

	constructor(readonly bytes: Uint8Array) {
		this.length = bytes.length * 8;
	}

	/** Fails unless `count` more bits are there, which `peek32` does not notice. */
	need(count: number): void {
		if (this.position + count > this.length) throw new Error(ENDED);
	}

	read(count: number): number {
		if (count === 0) return 0;
		if (count > 32) {
			// Multiplication rather than a shift: shifts wrap at 32 bits
			const high = this.read(count - 32);
			return high * 2 ** 32 + this.read(32);
		}
		this.need(count);
		const value = peek32(this.bytes, this.position) >>> (32 - count);
		this.position += count;
		return value;
	}

	/** A sign bit followed by the magnitude, as GRIB stores signed fields. */
	readSigned(count: number): number {
		const negative = this.read(1) === 1;
		const magnitude = this.read(count - 1);
		return negative ? -magnitude : magnitude;
	}

	/** Skips to the next byte boundary. */
	align(): void {
		this.position = (this.position + 7) & ~7;
	}

	/** Counts the zero bits up to the next set bit and moves past that bit. */
	readUnary(): number {
		const { bytes, length } = this;
		let position = this.position;
		let window = peek32(bytes, position);
		while (window === 0) {
			position += 32;
			if (position >= length) throw new Error(ENDED);
			window = peek32(bytes, position);
		}
		position += Math.clz32(window);
		const zeros = position - this.position;
		this.position = position + 1;
		return zeros;
	}
}

const unpack = (data: Uint8Array, repr: DataRepresentation): Float32Array => {
	if (repr.template === 0) return unpackSimple(data, repr);
	if (repr.template === 42) return unpackCcsds(data, repr);
	return unpackComplex(data, repr);
};

/** A packed integer as a field value, scaled as g2clib does it in single precision. */
const scaled = (
	integer: number,
	binaryScale: number,
	reference: number,
	decimalScale: number
): number => Math.fround(Math.fround(integer * binaryScale) + reference) * decimalScale;

/** Scales packed integers to field values, `NaN` at the missing ones. */
const scaleValues = (
	integers: Float64Array,
	missing: Uint8Array | undefined,
	repr: DataRepresentation
): Float32Array => {
	const binaryScale = 2 ** repr.binaryScale;
	const decimalScale = 10 ** -repr.decimalScale;
	const reference = repr.referenceValue;
	const values = new Float32Array(integers.length);
	for (let i = 0; i < integers.length; i++) {
		values[i] = scaled(integers[i], binaryScale, reference, decimalScale);
	}
	if (missing) {
		for (let i = 0; i < missing.length; i++) {
			if (missing[i]) values[i] = NaN;
		}
	}
	return values;
};

/**
 * `count` fields of `width` bits (1 to 32) into `target` from `start` on,
 * each plus `add`.
 */
const readRun = (
	reader: BitReader,
	target: Float64Array,
	start: number,
	count: number,
	width: number,
	add: number
): void => {
	reader.need(count * width);
	const { bytes } = reader;
	const drop = 32 - width;
	// One window holds several fields of the few bits most values take
	const perWindow = (32 / width) | 0;
	const end = start + count;
	let position = reader.position;
	let i = start;
	while (i < end) {
		let window = peek32(bytes, position);
		const stop = Math.min(end, i + perWindow);
		position += (stop - i) * width;
		for (; i < stop; i++) {
			target[i] = (window >>> drop) + add;
			window <<= width;
		}
	}
	reader.position = position;
};

/**
 * `count` unary codes into `target`: the zero bits up to each set bit. One
 * window holds several of these short codes; the zeros it ends on are counted
 * again with the next window, and a window of zeros only is carried over into
 * the code that follows it.
 */
const readUnaryRun = (reader: BitReader, target: Float64Array, count: number): void => {
	const { bytes, length } = reader;
	let position = reader.position;
	let carried = 0;
	for (let i = 0; i < count;) {
		let window = peek32(bytes, position);
		if (window === 0) {
			carried += 32;
			position += 32;
			if (position >= length) throw new Error(ENDED);
			continue;
		}
		do {
			const zeros = Math.clz32(window);
			target[i++] = carried + zeros;
			carried = 0;
			position += zeros + 1;
			// A shift by 32 would leave the window as it is
			window = zeros === 31 ? 0 : window << (zeros + 1);
		} while (window !== 0 && i < count);
	}
	reader.position = position;
};

const unpackSimple = (data: Uint8Array, repr: DataRepresentation): Float32Array => {
	const count = repr.numberOfValues;
	const width = repr.bitsPerValue;
	if (count * width > data.length * 8) throw new Error(ENDED);
	const integers = new Float64Array(count);
	if (width > 0) {
		const reader = new BitReader(data);
		if (width <= 32) {
			readRun(reader, integers, 0, count, width, 0);
		} else {
			for (let i = 0; i < count; i++) integers[i] = reader.read(width);
		}
	}
	return scaleValues(integers, undefined, repr);
};

const unpackComplex = (data: Uint8Array, repr: DataRepresentation): Float32Array => {
	const count = repr.numberOfValues;
	const groups = repr.numberOfGroups;
	// A group holds at least one value
	if (groups > count) {
		throw new Error(`GRIB message declares ${groups} groups for ${count} values`);
	}
	const management = repr.missingValueManagement;
	if (management > 1) {
		throw new Error('GRIB complex packing with secondary missing values is not supported');
	}
	const reader = new BitReader(data);

	// Spatial differencing descriptors: the first value(s) of the field and the
	// minimum that was subtracted from every difference
	let first1 = 0;
	let first2 = 0;
	let minimum = 0;
	if (repr.template === 3 && repr.descriptorOctets > 0) {
		const bits = repr.descriptorOctets * 8;
		first1 = reader.readSigned(bits);
		if (repr.differencingOrder === 2) first2 = reader.readSigned(bits);
		minimum = reader.readSigned(bits);
	}

	// Group reference values, widths and lengths, each list padded to a byte.
	// A field has tens of thousands of groups, so the lists are read as runs
	// too; a list of zero bits per entry holds nothing and stays at zero.
	const list = (bits: number): Float64Array => {
		const entries = new Float64Array(groups);
		if (bits > 32) {
			for (let g = 0; g < groups; g++) entries[g] = reader.read(bits);
		} else if (bits > 0) {
			readRun(reader, entries, 0, groups, bits, 0);
		}
		reader.align();
		return entries;
	};
	const references = list(repr.bitsPerValue);
	const widths = list(repr.bitsPerGroupWidth);
	const lengths = list(repr.bitsPerGroupLength);

	let total = 0;
	for (let g = 0; g < groups; g++) {
		widths[g] += repr.referenceGroupWidth;
		lengths[g] = lengths[g] * repr.groupLengthIncrement + repr.referenceGroupLength;
		if (g === groups - 1) lengths[g] = repr.lastGroupLength;
		total += lengths[g];
	}
	if (total !== count) {
		throw new Error(`GRIB group lengths sum to ${total} values, the message declares ${count}`);
	}

	if (repr.template === 3 && repr.differencingOrder !== 1 && repr.differencingOrder !== 2) {
		throw new Error(
			`GRIB spatial differencing of order ${repr.differencingOrder} is not supported`
		);
	}
	const order = repr.template === 3 ? repr.differencingOrder : 0;

	if (management === 0) {
		return unpackGroups(reader, repr, references, widths, lengths, order, first1, first2, minimum);
	}

	// With missing value management, all-ones in a group's width mark a
	// missing point, so every value is looked at on its own
	const integers = new Float64Array(count);
	const missing = new Uint8Array(count);
	const referenceAllOnes = 2 ** repr.bitsPerValue - 1;
	let k = 0;
	for (let g = 0; g < groups; g++) {
		const width = widths[g];
		const length = lengths[g];
		const reference = references[g];
		if (width > 0) {
			const allOnes = 2 ** width - 1;
			for (let m = 0; m < length; m++, k++) {
				const value = reader.read(width);
				if (value === allOnes) {
					missing[k] = 1;
				} else {
					integers[k] = value + reference;
				}
			}
		} else {
			if (reference === referenceAllOnes) missing.fill(1, k, k + length);
			else integers.fill(reference, k, k + length);
			k += length;
		}
	}

	if (order > 0) undoSpatialDifferencing(integers, missing, order, first1, first2, minimum);
	return scaleValues(integers, missing, repr);
};

/**
 * The values of a complex-packed field without missing points, which is what
 * NCEP writes: each group is unpacked, summed up and scaled before the next
 * one is read. The values in between then stay within one group's worth of
 * memory; held for the whole field, at eight bytes each, they cost more time
 * than the unpacking itself on the largest grids.
 */
const unpackGroups = (
	reader: BitReader,
	repr: DataRepresentation,
	references: Float64Array,
	widths: Float64Array,
	lengths: Float64Array,
	order: number,
	first1: number,
	first2: number,
	minimum: number
): Float32Array => {
	const groups = references.length;
	const binaryScale = 2 ** repr.binaryScale;
	const decimalScale = 10 ** -repr.decimalScale;
	const reference = repr.referenceValue;

	let longest = 0;
	for (let g = 0; g < groups; g++) longest = Math.max(longest, lengths[g]);
	const group = new Float64Array(longest);

	const values = new Float32Array(repr.numberOfValues);
	// Spatial differencing stores the difference of the differences of
	// neighbouring values (second order) or their difference (first order),
	// less `minimum`. `last` is the value before, `step` its distance from the
	// one before that: two running sums, a single addition each per value.
	let last = 0;
	let step = 0;
	let k = 0;
	for (let g = 0; g < groups; g++) {
		const width = widths[g];
		const length = lengths[g];
		if (width === 0) {
			group.fill(references[g], 0, length);
		} else if (width <= 32) {
			readRun(reader, group, 0, length, width, references[g]);
		} else {
			for (let m = 0; m < length; m++) group[m] = reader.read(width) + references[g];
		}

		let m = 0;
		// The first value(s) are those of the descriptors, not what is packed
		for (; m < length && k < order; m++, k++) {
			const value = k === 0 ? first1 : first2;
			step = value - last;
			last = value;
			values[k] = scaled(last, binaryScale, reference, decimalScale);
		}
		if (order === 2) {
			for (; m < length; m++, k++) {
				step += group[m] + minimum;
				last += step;
				values[k] = scaled(last, binaryScale, reference, decimalScale);
			}
		} else if (order === 1) {
			for (; m < length; m++, k++) {
				last += group[m] + minimum;
				values[k] = scaled(last, binaryScale, reference, decimalScale);
			}
		} else {
			for (; m < length; m++, k++) {
				values[k] = scaled(group[m], binaryScale, reference, decimalScale);
			}
		}
	}
	return values;
};

/**
 * Reverses first or second order spatial differencing in place, for a field
 * with missing points. They take no part in it: the differences run over the
 * present values only.
 */
const undoSpatialDifferencing = (
	integers: Float64Array,
	missing: Uint8Array,
	order: number,
	first1: number,
	first2: number,
	minimum: number
): void => {
	const present = new Int32Array(integers.length);
	let n = 0;
	for (let i = 0; i < integers.length; i++) {
		if (!missing[i]) present[n++] = i;
	}

	if (n === 0) return;
	integers[present[0]] = first1;
	if (order === 1) {
		for (let i = 1; i < n; i++) {
			integers[present[i]] += minimum + integers[present[i - 1]];
		}
	} else {
		if (n > 1) integers[present[1]] = first2;
		for (let i = 2; i < n; i++) {
			integers[present[i]] += minimum + 2 * integers[present[i - 1]] - integers[present[i - 2]];
		}
	}
};

// Options of the CCSDS coder (`ccsdsFlags`), named as in libaec
const AEC_DATA_SIGNED = 1;
const AEC_DATA_PREPROCESS = 8;
const AEC_RESTRICTED = 16;
const AEC_PAD_RSI = 32;
/** The zero-block count that stands for "to the end of the segment". */
const CCSDS_REST_OF_SEGMENT = 5;
/** Blocks per segment, which a run of zero blocks does not cross. */
const CCSDS_SEGMENT_BLOCKS = 64;

/**
 * CCSDS 121.0-B adaptive entropy coding, as ecCodes writes it through libaec:
 * unsigned samples, each coded as its difference from the one before
 * (preprocessing), in blocks that each pick the cheapest of four codes. Every
 * `ccsdsReferenceInterval` blocks the first sample is stored as it is.
 *
 * A block is first read into `mapped`, the coded differences of its samples,
 * and then turned into samples in one place: small differences alternate in
 * sign (0, -1, 1, -2, ...), larger ones can only point away from the nearer
 * end of the value range. Samples past the declared count pad the last block
 * and are dropped.
 */
const unpackCcsds = (data: Uint8Array, repr: DataRepresentation): Float32Array => {
	const count = repr.numberOfValues;
	const bitsPerSample = repr.bitsPerValue;
	// A constant field has no data: every value is the reference value
	if (bitsPerSample === 0) return scaleValues(new Float64Array(count), undefined, repr);

	const flags = repr.ccsdsFlags;
	if (
		!(flags & AEC_DATA_PREPROCESS) ||
		flags & (AEC_DATA_SIGNED | AEC_RESTRICTED | AEC_PAD_RSI) ||
		bitsPerSample > 32
	) {
		throw new Error(
			`GRIB CCSDS packing with flags ${flags} and ${bitsPerSample} bits per value is not supported`
		);
	}
	const blockSize = repr.ccsdsBlockSize;
	const interval = repr.ccsdsReferenceInterval;
	if (blockSize === 0 || interval === 0) {
		throw new Error('GRIB CCSDS packing declares an empty block or reference interval');
	}

	const reader = new BitReader(data);
	const { bytes } = reader;
	const idBits = bitsPerSample > 16 ? 5 : bitsPerSample > 8 ? 4 : 3;
	const uncompressedId = 2 ** idBits - 1;
	const maximum = 2 ** bitsPerSample - 1;
	const middle = 2 ** (bitsPerSample - 1);

	const integers = new Float64Array(count);
	const mapped = new Float64Array(blockSize);
	const codes = new Float64Array(blockSize);
	let written = 0;
	let previous = 0;
	while (written < count) {
		for (let block = 0; block < interval && written < count;) {
			// The first block of an interval holds the reference sample, which
			// follows the block's code and stands in for its first sample
			const first = block === 0;
			const samples = blockSize - (first ? 1 : 0);
			const id = reader.read(idBits);
			const zeroBlocks = id === 0 && reader.read(1) === 0;
			if (first) {
				previous = reader.read(bitsPerSample);
				integers[written++] = previous;
			}

			if (zeroBlocks) {
				// A run of blocks whose samples all repeat the one before
				let blocks = reader.readUnary() + 1;
				if (blocks === CCSDS_REST_OF_SEGMENT) {
					blocks = Math.min(
						interval - block,
						CCSDS_SEGMENT_BLOCKS - (block % CCSDS_SEGMENT_BLOCKS)
					);
				} else if (blocks > CCSDS_REST_OF_SEGMENT) {
					blocks--;
				}
				const end = Math.min(count, written + blocks * blockSize - (first ? 1 : 0));
				integers.fill(previous, written, end);
				written = end;
				block += blocks;
				continue;
			}

			if (id === uncompressedId) {
				// Every sample as it is
				for (let i = 0; i < samples; i++) mapped[i] = reader.read(bitsPerSample);
			} else if (id > 0) {
				// Sample splitting: the high bits of each sample in unary, then
				// the `id - 1` low bits of each
				const low = id - 1;
				readUnaryRun(reader, mapped, samples);
				if (low > 0) {
					reader.need(samples * low);
					const drop = 32 - low;
					const scale = 2 ** low;
					const perWindow = (32 / low) | 0;
					let position = reader.position;
					for (let i = 0; i < samples;) {
						let window = peek32(bytes, position);
						const stop = Math.min(samples, i + perWindow);
						position += (stop - i) * low;
						for (; i < stop; i++) {
							mapped[i] = mapped[i] * scale + (window >>> drop);
							window <<= low;
						}
					}
					reader.position = position;
				}
			} else {
				// Second extension: one unary code for each pair of samples,
				// numbering the pairs by their sum and then by the second one.
				// The reference sample stands in for the first of its pair.
				const pairs = Math.ceil(blockSize / 2);
				readUnaryRun(reader, codes, pairs);
				let filled = 0;
				for (let i = first ? 1 : 0, pair = 0; i < blockSize; i += 2 - (i % 2), pair++) {
					const code = codes[pair];
					let sum = 0;
					while (((sum + 1) * (sum + 2)) / 2 <= code) sum++;
					const second = code - (sum * (sum + 1)) / 2;
					if (i % 2 === 0) mapped[filled++] = sum - second;
					mapped[filled++] = second;
				}
			}

			const end = Math.min(samples, count - written);
			for (let i = 0; i < end; i++) {
				const value = mapped[i];
				// `& 1` and not `% 2`: the remainder of a double is a slow call
				const odd = value & 1;
				const half = (value + odd) * 0.5;
				const upper = previous >= middle;
				if (half <= (upper ? maximum - previous : previous)) {
					// The sign as a factor: the low bit is as good as random, and a
					// branch on it is mispredicted every other sample
					previous += half * (1 - 2 * odd);
				} else {
					previous = upper ? maximum - value : value;
				}
				integers[written++] = previous;
			}
			block++;
		}
	}

	return scaleValues(integers, undefined, repr);
};

/**
 * The field's values in the layout the grids of this library use: rows from
 * south to north, and for a global grid columns starting at 180° W, as the
 * `.om` files store them. A regional grid keeps its columns.
 */
export const toSouthWestOrigin = (field: Grib2Field): Float32Array => {
	const { ni, nj, values } = field;
	const out = new Float32Array(ni * nj);

	const global = Math.abs(ni * field.di - 360) < field.di;
	// Columns of the message from its first one to the one at 180° W, counted
	// the way the message scans
	const toDateLine = field.iScansNegatively ? field.lon1 + 180 : -180 - field.lon1;
	const shift = global ? Math.round((((toDateLine % 360) + 360) % 360) / field.di) % ni : 0;
	// Scanning east to west, a regional field starts at its last column
	const eastmost = global ? shift : ni - 1;

	for (let row = 0; row < nj; row++) {
		const sourceRow = field.jScansNegatively ? nj - 1 - row : row;
		const sourceStart = sourceRow * ni;
		const outStart = row * ni;
		if (field.iScansNegatively) {
			for (let column = 0; column < ni; column++) {
				const sourceColumn = (eastmost - column + ni) % ni;
				out[outStart + column] = values[sourceStart + sourceColumn];
			}
		} else {
			// A roll of the row by `shift`: two block copies
			out.set(values.subarray(sourceStart + shift, sourceStart + ni), outStart);
			out.set(values.subarray(sourceStart, sourceStart + shift), outStart + ni - shift);
		}
	}
	return out;
};
