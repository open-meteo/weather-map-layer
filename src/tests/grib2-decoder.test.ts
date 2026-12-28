/**
 * The GRIB2 decoder, against a message cut from a real GFS inventory
 * (complex packing with spatial differencing, the template every GFS field
 * uses) with values checked against ecCodes' `grib_get_data`, against a
 * message cut from an ECMWF open data file (CCSDS compression, the template
 * every field there uses), and against synthetic messages for the layouts
 * and codes the real ones do not show.
 */
import { decodeGrib2, toSouthWestOrigin } from '../grib/grib2-decoder';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildGrib2Message } from './grib2-fixtures';

// RH at 7 hPa, GFS 0.25°, run 2026-10-27 00Z, 3 hour forecast
const fixture = new Uint8Array(
	readFileSync(new URL('./fixtures/gfs-rh-7mb.grib2', import.meta.url))
);

// Relative humidity at 10 hPa, IFS 0.25°, run 2026-12-09 00Z, 3 hour forecast.
// ECMWF open data, CC BY 4.0.
const ecmwfFixture = new Uint8Array(
	readFileSync(new URL('./fixtures/ecmwf-r-10hpa.grib2', import.meta.url))
);
// Where its data representation section starts: after the 16-byte indicator,
// every section begins with its length and number
const ECMWF_SECTION_5 = (() => {
	const view = new DataView(ecmwfFixture.buffer);
	let position = 16;
	while (ecmwfFixture[position + 4] !== 5) position += view.getUint32(position);
	return position;
})();

describe('decodeGrib2', () => {
	describe('GFS message with complex packing and spatial differencing', () => {
		const field = decodeGrib2(fixture);

		it('reads the lat/lon grid definition', () => {
			expect(field.ni).toBe(1440);
			expect(field.nj).toBe(721);
			expect(field.lat1).toBe(90);
			expect(field.lon1).toBe(0);
			expect(field.di).toBe(0.25);
			expect(field.jScansNegatively).toBe(true);
			expect(field.iScansNegatively).toBe(false);
			expect(field.values.length).toBe(1440 * 721);
		});

		it('decodes the values ecCodes reads', () => {
			// Scan-order index: row from the north pole, column from 0° eastwards
			const at = (lat: number, lon: number) => ((90 - lat) / 0.25) * 1440 + lon / 0.25;
			expect(field.values[at(90, 0)]).toBeCloseTo(0.7, 5);
			expect(field.values[at(90, 0.25)]).toBeCloseTo(0.7, 5);
			expect(field.values[at(89.75, 0)]).toBeCloseTo(0.7, 5);
			expect(field.values[at(45, 10)]).toBeCloseTo(0.1, 5);
			expect(field.values[at(0, 0)]).toBe(0);
			expect(field.values[at(-33.75, 151.25)]).toBe(0);
			expect(field.values[at(-90, 359.75)]).toBe(0);

			let min = Infinity;
			let max = -Infinity;
			let sum = 0;
			for (const value of field.values) {
				min = Math.min(min, value);
				max = Math.max(max, value);
				sum += value;
			}
			expect(min).toBe(0);
			expect(max).toBeCloseTo(1.3, 5);
			expect(sum / field.values.length).toBeCloseTo(0.0949746, 6);
		});

		it('has the quantum of the decimal scaling', () => {
			expect(field.quantum).toBeCloseTo(0.1, 10);
		});
	});

	describe('simple packing', () => {
		it('round-trips values to the stored precision', () => {
			const values = [1.25, -3.5, 0, 12.75, 7.5, 7.5];
			const field = decodeGrib2(
				buildGrib2Message({
					ni: 3,
					nj: 2,
					lat1: 10,
					lon1: 100,
					di: 1,
					dj: 1,
					values,
					decimalScale: 2
				})
			);
			expect([...field.values]).toEqual(values);
			expect(field.quantum).toBeCloseTo(0.01, 10);
			expect(field.lat1).toBe(10);
			expect(field.lon1).toBe(100);
			expect(field.di).toBe(1);
		});

		it('decodes a constant field stored with zero bits per value', () => {
			const field = decodeGrib2(
				buildGrib2Message({ ni: 2, nj: 2, lat1: 1, lon1: 1, di: 1, dj: 1, values: [4, 4, 4, 4] })
			);
			expect([...field.values]).toEqual([4, 4, 4, 4]);
		});

		it('fills bitmapped-out points with NaN', () => {
			const field = decodeGrib2(
				buildGrib2Message({
					ni: 3,
					nj: 1,
					lat1: 1,
					lon1: 1,
					di: 1,
					dj: 1,
					values: [1, NaN, 3]
				})
			);
			expect(field.values[0]).toBe(1);
			expect(field.values[1]).toBeNaN();
			expect(field.values[2]).toBe(3);
		});

		it('ignores bytes after the message', () => {
			const message = buildGrib2Message({
				ni: 1,
				nj: 1,
				lat1: 0,
				lon1: 0,
				di: 1,
				dj: 1,
				values: [2]
			});
			const padded = new Uint8Array(message.length + 10);
			padded.set(message);
			expect([...decodeGrib2(padded).values]).toEqual([2]);
		});
	});

	describe('ECMWF message with CCSDS compression', () => {
		const field = decodeGrib2(ecmwfFixture);

		it('reads the lat/lon grid definition', () => {
			expect(field.ni).toBe(1440);
			expect(field.nj).toBe(721);
			expect(field.lat1).toBe(90);
			expect(field.lon1).toBe(180);
			expect(field.di).toBe(0.25);
			expect(field.jScansNegatively).toBe(true);
			expect(field.iScansNegatively).toBe(false);
			expect(field.values.length).toBe(1440 * 721);
		});

		it('decodes the values', () => {
			// The message exercises zero blocks, runs of them to the end of a
			// segment, the second extension and sample splitting.
			// Scan-order index: row from the north pole, column from 180° W eastwards
			const at = (lat: number, lon: number) => ((90 - lat) / 0.25) * 1440 + (lon + 180) / 0.25;
			expect(field.values[at(90, -180)]).toBeCloseTo(8.5, 3);
			expect(field.values[at(89.75, -180)]).toBeCloseTo(8, 3);
			expect(field.values[at(71.5, -22.5)]).toBeCloseTo(45.5, 3);
			expect(field.values[at(45, 10)]).toBeCloseTo(2, 3);
			expect(field.values[at(0, 0)]).toBeCloseTo(0, 3);
			expect(field.values[at(-90, 179.75)]).toBeCloseTo(0, 3);

			let min = Infinity;
			let max = -Infinity;
			let sum = 0;
			for (const value of field.values) {
				min = Math.min(min, value);
				max = Math.max(max, value);
				sum += value;
			}
			expect(min).toBeCloseTo(0, 3);
			expect(max).toBeCloseTo(45.5, 3);
			expect(sum / field.values.length).toBeCloseTo(1.438369, 5);
		});

		it('has the quantum of the binary scaling', () => {
			expect(field.quantum).toBe(0.5);
		});

		it('names CCSDS options it does not decode', () => {
			const message = ecmwfFixture.slice();
			// The flags sit at offset 21 of section 5; 32 pads every interval to a byte
			message[ECMWF_SECTION_5 + 21] |= 32;
			expect(() => decodeGrib2(message)).toThrow('CCSDS packing with flags 46');
		});

		it('reports a data section that ends early', () => {
			const message = ecmwfFixture.slice();
			// Claim a reference interval more than the data holds
			const view = new DataView(message.buffer);
			view.setUint32(ECMWF_SECTION_5 + 5, view.getUint32(ECMWF_SECTION_5 + 5) + 64 * 128);
			expect(() => decodeGrib2(message)).toThrow('ended before all values were read');
		});
	});

	describe('CCSDS compression of synthetic messages', () => {
		// Twelve-bit values that jump between the ends of the range, where a
		// difference is coded by its distance from the nearer end, and a count
		// that fills neither the last block nor the last interval
		const values = Array.from({ length: 77 }, (_, i) =>
			i % 7 === 0 ? 0 : i % 5 === 0 ? 4095 : (i * 613) % 4096
		);
		const message = { ni: 11, nj: 7, lat1: 6, lon1: 0, di: 1, dj: 1, values };

		it('decodes blocks stored as they are', () => {
			const field = decodeGrib2(
				buildGrib2Message({ ...message, ccsds: { blockSize: 8, interval: 4 } })
			);
			expect([...field.values]).toEqual(values);
		});

		it('decodes blocks split into unary high bits and low bits', () => {
			for (const low of [0, 3, 9]) {
				const smooth = values.map((_, i) => 2000 + Math.round(40 * Math.sin(i)));
				const field = decodeGrib2(
					buildGrib2Message({
						...message,
						values: low === 0 ? smooth : values,
						ccsds: { blockSize: 16, interval: 2, low }
					})
				);
				expect([...field.values]).toEqual(low === 0 ? smooth : values);
			}
		});

		it('reads the block header in the width the sample size calls for', () => {
			// Three bits up to eight-bit samples, five bits above sixteen; twelve
			// bits, with four, are what the other tests use
			for (const range of [200, 100000]) {
				const ranged = values.map((value) => (value * 31) % range);
				const field = decodeGrib2(
					buildGrib2Message({
						...message,
						values: ranged,
						ccsds: { blockSize: 32, interval: 1, low: 4 }
					})
				);
				expect([...field.values]).toEqual(ranged);
			}
		});

		it('fills bitmapped-out points with NaN', () => {
			const holed = values.map((value, i) => (i % 9 === 4 ? NaN : value));
			const field = decodeGrib2(
				buildGrib2Message({
					...message,
					values: holed,
					ccsds: { blockSize: 8, interval: 4, low: 8 }
				})
			);
			expect([...field.values]).toEqual(holed);
		});

		it('decodes a constant field stored with zero bits per value', () => {
			const field = decodeGrib2(
				buildGrib2Message({
					...message,
					values: values.map(() => 4),
					ccsds: { blockSize: 8, interval: 4 }
				})
			);
			expect([...field.values]).toEqual(values.map(() => 4));
		});
	});

	describe('rejects what it cannot decode', () => {
		it('rejects data that is not a GRIB message', () => {
			expect(() => decodeGrib2(new Uint8Array(32))).toThrow('Not a GRIB message');
		});

		it('rejects a truncated message', () => {
			const message = buildGrib2Message({
				ni: 2,
				nj: 1,
				lat1: 0,
				lon1: 0,
				di: 1,
				dj: 1,
				values: [1, 2]
			});
			expect(() => decodeGrib2(message.subarray(0, message.length - 20))).toThrow('Truncated');
		});

		it('rejects a section too short to hold its length and number', () => {
			const message = buildGrib2Message({
				ni: 2,
				nj: 1,
				lat1: 0,
				lon1: 0,
				di: 1,
				dj: 1,
				values: [1, 2]
			});
			// The length of section 1, right after the 16-byte indicator: at zero
			// the walk over the sections would stay on it forever
			message.fill(0, 16, 20);
			expect(() => decodeGrib2(message)).toThrow('Corrupt GRIB message');
		});

		it('names an unsupported data representation template', () => {
			const message = buildGrib2Message({
				ni: 2,
				nj: 1,
				lat1: 0,
				lon1: 0,
				di: 1,
				dj: 1,
				values: [1, 2]
			});
			// Section 5 follows sections 1 (21 bytes), 3 (72) and 4 (34) after the
			// 16-byte indicator; its template number sits at offset 9
			const section5 = 16 + 21 + 72 + 34;
			message[section5 + 9] = 0;
			message[section5 + 10] = 40;
			expect(() => decodeGrib2(message)).toThrow('template 5.40');
		});
	});
});

describe('toSouthWestOrigin', () => {
	it('flips a north-to-south global field and starts its columns at 180° W', () => {
		// 4 columns at 0°, 90°, 180°, 270°; 2 rows at 45° N and 45° S
		const field = decodeGrib2(
			buildGrib2Message({
				ni: 4,
				nj: 2,
				lat1: 45,
				lon1: 0,
				di: 90,
				dj: 90,
				values: [0, 90, 180, 270, 1000, 1090, 1180, 1270]
			})
		);
		expect([...toSouthWestOrigin(field)]).toEqual([1180, 1270, 1000, 1090, 180, 270, 0, 90]);
	});

	it('keeps the columns of a regional field', () => {
		const field = decodeGrib2(
			buildGrib2Message({
				ni: 2,
				nj: 2,
				lat1: 50,
				lon1: 5,
				di: 1,
				dj: 1,
				values: [1, 2, 3, 4]
			})
		);
		expect([...toSouthWestOrigin(field)]).toEqual([3, 4, 1, 2]);
	});

	it('keeps the rows of a south-to-north field', () => {
		const field = decodeGrib2(
			buildGrib2Message({
				ni: 2,
				nj: 2,
				lat1: 49,
				lon1: 5,
				di: 1,
				dj: 1,
				values: [1, 2, 3, 4],
				scanningMode: 0x40
			})
		);
		expect([...toSouthWestOrigin(field)]).toEqual([1, 2, 3, 4]);
	});

	it('puts the ECMWF field in the layout of the ecmwf_ifs025 grid', () => {
		const field = decodeGrib2(ecmwfFixture);
		const values = toSouthWestOrigin(field);
		const at = (lat: number, lon: number) => ((lat + 90) / 0.25) * 1440 + (lon + 180) / 0.25;
		expect(values[at(71.5, -22.5)]).toBeCloseTo(45.5, 3);
		expect(values[at(45, 10)]).toBeCloseTo(2, 3);
		// The message starts at 180° W already, so only the rows are flipped
		expect(values[0]).toBe(field.values[720 * 1440]);
	});

	it('puts the GFS field in the layout of the ncep_gfs025 grid', () => {
		const field = decodeGrib2(fixture);
		const values = toSouthWestOrigin(field);
		const at = (lat: number, lon: number) => ((lat + 90) / 0.25) * 1440 + (lon + 180) / 0.25;
		expect(values[at(45, 10)]).toBeCloseTo(0.1, 5);
		expect(values[at(90, -180)]).toBeCloseTo(0.7, 5);
		// The first value is the south pole at 180° W: in scan order the last
		// row, half a row in
		expect(values[0]).toBe(field.values[720 * 1440 + 720]);
	});
});
