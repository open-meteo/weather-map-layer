/**
 * ECMWF open data: the `.index` parser, the variable table, and the
 * indexed-GRIB reader against a fake portal, where `fetch` serves an index
 * and byte ranges of a GRIB file assembled from synthetic CCSDS messages.
 */
import { defaultDerivationRules } from '../derivation-rules';
import {
	ecmwfGribVariable,
	ecmwfProduct,
	ecmwfStoredVariables,
	parseEcmwfIndex
} from '../grib/ecmwf';
import { GribFileReader } from '../grib/grib-file-reader';
import { isGribIndexUrl } from '../om-file-reader';
import { LruBlockCache } from '@openmeteo/file-reader';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildGrib2Message } from './grib2-fixtures';

const STEP = 'https://data.example/forecasts/20261209/00z/ifs/0p25/oper/20261209000000-3h-oper-fc';

const line = (fields: Record<string, unknown>) =>
	JSON.stringify({
		domain: 'g',
		date: '20261209',
		time: '0000',
		class: 'od',
		type: 'fc',
		stream: 'oper',
		step: '3',
		...fields
	});

const INDEX = [
	line({ levtype: 'sfc', param: '2t', _offset: 0, _length: 100 }),
	line({ levtype: 'sfc', param: 'tprate', _offset: 100, _length: 50 }),
	'',
	'not json',
	line({ levtype: 'sfc', param: 'tcc', _offset: 150 }),
	line({ levtype: 'pl', levelist: '850', param: 't', _offset: 150, _length: 70 }),
	line({ levtype: 'pl', levelist: '850', param: 'vo', _offset: 220, _length: 70 }),
	line({ levtype: 'sol', levelist: '2', param: 'sot', _offset: 290, _length: 30 }),
	line({ levtype: 'sfc', param: '10u', number: '7', type: 'pf', _offset: 320, _length: 40 })
].join('\n');

describe('parseEcmwfIndex', () => {
	const records = parseEcmwfIndex(INDEX);

	it('reads one record per line with its byte range, parameter, level and step', () => {
		expect(records[0]).toEqual({ offset: 0, end: 99, name: '2t', level: 'sfc', step: '3' });
		expect(records[2]).toEqual({ offset: 150, end: 219, name: 't', level: 'pl 850', step: '3' });
		expect(records[4]).toEqual({ offset: 290, end: 319, name: 'sot', level: 'sol 2', step: '3' });
	});

	it('skips blank lines, malformed lines and lines without a byte range', () => {
		expect(records.map((record) => record.name)).toEqual(['2t', 'tprate', 't', 'vo', 'sot']);
	});

	it('leaves out the messages of ensemble members', () => {
		expect(records.some((record) => record.name === '10u')).toBe(false);
	});
});

describe('ecmwfGribVariable', () => {
	it('maps surface variables with their unit conversion', () => {
		expect(ecmwfGribVariable('temperature_2m')).toEqual({ name: '2t', level: 'sfc', add: -273.15 });
		expect(ecmwfGribVariable('pressure_msl')).toEqual({
			name: 'msl',
			level: 'sfc',
			multiply: 0.01
		});
		expect(ecmwfGribVariable('cloud_cover')).toEqual({ name: 'tcc', level: 'sfc', multiply: 100 });
		expect(ecmwfGribVariable('precipitation')).toEqual({
			name: 'tprate',
			level: 'sfc',
			multiply: 3600
		});
		expect(ecmwfGribVariable('wind_u_component_100m')).toEqual({ name: '100u', level: 'sfc' });
	});

	it('maps soil layers and pressure levels to their level', () => {
		expect(ecmwfGribVariable('soil_temperature_7_to_28cm')).toEqual({
			name: 'sot',
			level: 'sol 2',
			add: -273.15
		});
		expect(ecmwfGribVariable('soil_moisture_100_to_255cm')).toEqual({
			name: 'vsw',
			level: 'sol 4'
		});
		expect(ecmwfGribVariable('temperature_850hPa')).toEqual({
			name: 't',
			level: 'pl 850',
			add: -273.15
		});
		expect(ecmwfGribVariable('geopotential_height_500hPa')).toEqual({
			name: 'gh',
			level: 'pl 500'
		});
	});

	it('knows no record for derived or foreign variables', () => {
		expect(ecmwfGribVariable('wind_speed_10m')).toBeUndefined();
		expect(ecmwfGribVariable('vertical_velocity_500hPa')).toBeUndefined();
		expect(ecmwfGribVariable('pm2_5')).toBeUndefined();
	});
});

describe('ecmwfStoredVariables', () => {
	it('lists the Open-Meteo names an index has records for', () => {
		expect([...ecmwfStoredVariables(parseEcmwfIndex(INDEX))].sort()).toEqual([
			'precipitation',
			'soil_temperature_7_to_28cm',
			'temperature_2m',
			'temperature_850hPa'
		]);
	});
});

describe('GribFileReader with an ECMWF index', () => {
	// A 4 x 2 global grid as ECMWF lays it out: columns from 180° W, rows at
	// 45° N and 45° S, CCSDS-packed
	const grid = { ni: 4, nj: 2, lat1: 45, lon1: 180, di: 90, dj: 90 };
	const ccsds = { blockSize: 8, interval: 2, low: 2 };
	const messages = [
		{
			fields: { levtype: 'sfc', param: '2t' },
			bytes: buildGrib2Message({
				...grid,
				ccsds,
				decimalScale: 2,
				values: [274.15, 275.15, 276.15, 277.15, 278.15, 279.15, 280.15, 281.15]
			})
		},
		{
			fields: { levtype: 'pl', levelist: '850', param: 't' },
			bytes: buildGrib2Message({ ...grid, ccsds, values: [283, 283, 283, 283, 284, 284, 284, 284] })
		},
		{
			fields: { levtype: 'sfc', param: 'tprate' },
			bytes: buildGrib2Message({
				...grid,
				ccsds,
				decimalScale: 3,
				values: [0, 0, 0, 0, 0.001, 0.001, 0.002, 0.002]
			})
		}
	];
	const file = new Uint8Array(messages.reduce((sum, message) => sum + message.bytes.length, 0));
	const lines: string[] = [];
	let offset = 0;
	for (const { fields, bytes } of messages) {
		file.set(bytes, offset);
		lines.push(line({ ...fields, _offset: offset, _length: bytes.length }));
		offset += bytes.length;
	}

	/** Every request `fetch` saw, as `[url, Range header]`. */
	let requests: [string, string | undefined][] = [];
	const serve = () => {
		requests = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				const range = (init?.headers as Record<string, string> | undefined)?.Range;
				requests.push([url, range]);
				if (url === STEP + '.index') return new Response(lines.join('\n') + '\n');
				if (url !== STEP + '.grib2' || !range) return new Response('missing', { status: 404 });
				const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/)!;
				return new Response(file.slice(Number(start), Number(end) + 1), { status: 206 });
			})
		);
	};
	const createReader = () =>
		new GribFileReader({
			useSAB: false,
			retries: 0,
			derivationRules: defaultDerivationRules,
			cache: new LruBlockCache()
		});
	const rounded = (values: Float32Array | undefined, decimals = 2): number[] =>
		[...values!].map((v) => Math.round(v * 10 ** decimals) / 10 ** decimals + 0);

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('takes an `.index` URL for a GRIB index, with the `.grib2` file next to it', () => {
		expect(isGribIndexUrl(STEP + '.index')).toBe(true);
		expect(isGribIndexUrl(STEP + '.grib2')).toBe(false);
		expect(ecmwfProduct.fileUrl(STEP + '.index')).toBe(STEP + '.grib2');
	});

	it('reads a variable from its message only, converted and in grid layout', async () => {
		serve();

		const data = await createReader().readVariable(STEP + '.index', 'temperature_2m', null);

		// South-west first: the rows flipped, the columns as they are
		expect(rounded(data.values)).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
		expect(requests).toEqual([
			[STEP + '.index', undefined],
			[STEP + '.grib2', `bytes=0-${messages[0].bytes.length - 1}`]
		]);
	});

	it('reads a pressure level by its level in the index', async () => {
		serve();

		const data = await createReader().readVariable(STEP + '.index', 'temperature_850hPa', null);

		expect(rounded(data.values)).toEqual([10.85, 10.85, 10.85, 10.85, 9.85, 9.85, 9.85, 9.85]);
	});

	it('turns the precipitation rate into millimetres per hour', async () => {
		serve();

		const data = await createReader().readVariable(STEP + '.index', 'precipitation', null);

		expect(rounded(data.values, 1)).toEqual([3.6, 3.6, 7.2, 7.2, 0, 0, 0, 0]);
	});

	it('reports a variable the index does not hold or ECMWF has no record for', async () => {
		serve();

		await expect(
			createReader().readVariable(STEP + '.index', 'wind_gusts_10m', null)
		).rejects.toThrow('wind_gusts_10m not found');
		await expect(createReader().readVariable(STEP + '.index', 'pm2_5', null)).rejects.toThrow(
			'no ECMWF GRIB record'
		);
	});
});
