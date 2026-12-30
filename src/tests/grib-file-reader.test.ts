/**
 * The indexed-GRIB reader against a fake NOAA bucket: `fetch` serves an
 * inventory and byte ranges of a GRIB file assembled from synthetic messages,
 * so the tests check what is requested as much as what comes back.
 */
import { defaultDerivationRules } from '../derivation-rules';
import { GribFileReader } from '../grib/grib-file-reader';
import { WeatherMapLayerFileReader } from '../om-file-reader';
import { type BlockCache, LruBlockCache } from '@openmeteo/file-reader';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type SyntheticMessage, buildGrib2Message } from './grib2-fixtures';

import type { Domain } from '../types';

const BUCKET = 'https://bucket.example/gfs.20261027/00/atmos/';
const PGRB2 = BUCKET + 'gfs.t00z.pgrb2.0p25.f003';
const PGRB2B = BUCKET + 'gfs.t00z.pgrb2b.0p25.f003';

// A 4 x 2 global grid: columns at 0°, 90°, 180°, 270°, rows at 45° N and 45° S
const grid = { ni: 4, nj: 2, lat1: 45, lon1: 0, di: 90, dj: 90 };
/** A field in scan order, so that `[a, b, c, d, e, f, g, h]` reads south-west first as `[g, h, e, f, c, d, a, b]`. */
const message = (
	values: number[],
	decimalScale = 2
): Pick<SyntheticMessage, 'values' | 'decimalScale'> => ({
	values,
	decimalScale
});

/** Builds a GRIB file and its index from `records`, keyed by `NAME:level:step`. */
const buildFile = (records: Record<string, Partial<SyntheticMessage>>) => {
	const messages = Object.entries(records).map(([key, overrides]) => ({
		key,
		bytes: buildGrib2Message({ ...grid, values: [], ...overrides })
	}));
	const length = messages.reduce((sum, m) => sum + m.bytes.length, 0);
	const file = new Uint8Array(length);
	const lines: string[] = [];
	let offset = 0;
	messages.forEach((m, i) => {
		file.set(m.bytes, offset);
		lines.push(`${i + 1}:${offset}:d=2026102700:${m.key}:`);
		offset += m.bytes.length;
	});
	return { file, index: lines.join('\n') + '\n' };
};

/** The values rounded to two decimals; `+ 0` turns a `-0` of the Kelvin offset into `0`. */
const rounded = (values: Float32Array | undefined, decimals = 2): number[] =>
	[...values!].map((v) => Math.round(v * 10 ** decimals) / 10 ** decimals + 0);

/** Every request `fetch` saw, as `[url, Range header]`. */
let requests: [string, string | undefined][];

/** Serves `files` (GRIB bytes by URL) with their `.idx` inventories, honouring `Range`. */
const serve = (
	files: Record<string, { file: Uint8Array<ArrayBuffer>; index: string }>,
	rangeSupport = true
) => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			const range = (init?.headers as Record<string, string> | undefined)?.Range;
			requests.push([url, range]);
			if (url.endsWith('.idx')) {
				const entry = files[url.slice(0, -'.idx'.length)];
				return entry
					? new Response(entry.index, { status: 200 })
					: new Response('missing', { status: 404 });
			}
			const entry = files[url];
			if (!entry) return new Response('missing', { status: 404 });
			if (!range || !rangeSupport) return new Response(entry.file, { status: 200 });
			const [, start, end] = range.match(/^bytes=(\d+)-(\d*)$/)!;
			const slice = entry.file.subarray(Number(start), end ? Number(end) + 1 : undefined);
			return new Response(slice, { status: 206 });
		})
	);
};

const createReader = (cache: BlockCache<bigint> = new LruBlockCache(), fieldCacheBytes?: number) =>
	new GribFileReader({
		useSAB: false,
		retries: 1,
		derivationRules: defaultDerivationRules,
		cache,
		fieldCacheBytes
	});

const TEMPERATURE = 'TMP:2 m above ground:3 hour fcst';
const kelvin = (celsius: number) => Array.from({ length: 8 }, () => 273.15 + celsius);
/** The range requests for GRIB bytes among `requests`, without the index fetches. */
const rangesAsked = (): string[] =>
	requests.flatMap(([url, range]) => (url.endsWith('.idx') || !range ? [] : [range]));

beforeEach(() => {
	requests = [];
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('GribFileReader', () => {
	it('reads a variable from its message only, converted and in grid layout', async () => {
		serve({
			[PGRB2]: buildFile({
				'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]),
				// Kelvin, in scan order: north row then south row
				'TMP:2 m above ground:3 hour fcst': message([
					273.15, 274.15, 275.15, 276.15, 283.15, 284.15, 285.15, 286.15
				])
			})
		});

		const data = await createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null);

		// South row first, starting at 180° W (the third column of the message)
		expect(rounded(data.values)).toEqual([12, 13, 10, 11, 2, 3, 0, 1]);
		expect(data.directions).toBeUndefined();
		expect(data.scaleFactor).toBeCloseTo(100, 6);

		// The index gives no end for the last message of a file: its first
		// bytes tell its length, then exactly the message is asked for
		const first = buildGrib2Message({ ...grid, ...message([1, 2, 3, 4, 5, 6, 7, 8]) }).length;
		const second = buildGrib2Message({
			...grid,
			...message([273.15, 274.15, 275.15, 276.15, 283.15, 284.15, 285.15, 286.15])
		}).length;
		expect(requests).toEqual([
			[PGRB2 + '.idx', undefined],
			[PGRB2, `bytes=${first}-${first + 15}`],
			[PGRB2, `bytes=${first}-${first + second - 1}`]
		]);
	});

	it('asks for a message before the last by the range its index gives', async () => {
		serve({
			[PGRB2]: buildFile({
				[TEMPERATURE]: message(kelvin(4)),
				'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
			})
		});

		const data = await createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null);

		expect(rounded(data.values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		const length = buildGrib2Message({ ...grid, ...message(kelvin(4)) }).length;
		expect(rangesAsked()).toEqual([`bytes=0-${length - 1}`]);
	});

	it('cuts the requested ranges from the field', async () => {
		serve({
			[PGRB2]: buildFile({
				'TMP:2 m above ground:3 hour fcst': message([
					273.15, 274.15, 275.15, 276.15, 283.15, 284.15, 285.15, 286.15
				])
			})
		});

		const data = await createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', [
			{ start: 1, end: 2 },
			{ start: 1, end: 3 }
		]);

		expect(rounded(data.values)).toEqual([3, 0]);
	});

	it('rejects ranges outside the file grid, which means the domain does not match', async () => {
		serve({
			[PGRB2]: buildFile({ 'TMP:2 m above ground:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]) })
		});

		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', [
				{ start: 0, end: 3 },
				{ start: 0, end: 4 }
			])
		).rejects.toThrow('does not match');
	});

	it('rejects a file whose grid is not that of the domain', async () => {
		serve({
			[PGRB2]: buildFile({ 'TMP:2 m above ground:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]) })
		});
		const domain = (nx: number, ny: number) =>
			({ value: 'test_domain', grid: { type: 'regular', nx, ny } }) as Domain;
		const read = (of: Domain) =>
			createReader().readVariable(
				PGRB2 + '.idx',
				'temperature_2m',
				// A corner that also exists in the larger grid, so only the size tells
				[
					{ start: 0, end: 1 },
					{ start: 0, end: 2 }
				],
				undefined,
				undefined,
				of
			);

		await expect(read(domain(2, 1))).rejects.toThrow(
			'holds a 4x2 grid, the domain test_domain a 2x1 one'
		);
		expect((await read(domain(4, 2))).values).toHaveLength(2);
	});

	it('derives through the rules, reading each source message once', async () => {
		serve({
			[PGRB2]: buildFile({
				'UGRD:10 m above ground:3 hour fcst': message([3, 3, 3, 3, 3, 3, 3, 3]),
				'VGRD:10 m above ground:3 hour fcst': message([4, 4, 4, 4, 4, 4, 4, 4])
			})
		});

		const data = await createReader().readVariable(PGRB2 + '.idx', 'wind_speed_10m', null);

		expect([...data.values!]).toEqual([5, 5, 5, 5, 5, 5, 5, 5]);
		expect(data.directions).toHaveLength(8);
		// One range request per component, and the length of the last message
		expect(requests[0]).toEqual([PGRB2 + '.idx', undefined]);
		expect(rangesAsked()).toHaveLength(3);
	});

	it('turns the precipitation rate into millimetres per hour', async () => {
		serve({
			[PGRB2]: buildFile({
				// kg/m²/s, 0.001 is 3.6 mm/h
				'PRATE:surface:3 hour fcst': message([0, 0.001, 0, 0, 0, 0, 0, 0.002], 3),
				'PRATE:surface:0-3 hour ave fcst': message([9, 9, 9, 9, 9, 9, 9, 9])
			})
		});

		const data = await createReader().readVariable(PGRB2 + '.idx', 'precipitation', null);

		expect(rounded(data.values, 3)).toEqual([0, 7.2, 0, 0, 0, 0, 0, 3.6]);
	});

	it('serves repeat reads from the decoded field', async () => {
		serve({
			[PGRB2]: buildFile({ 'TMP:2 m above ground:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]) })
		});
		const reader = createReader();

		await reader.readVariable(PGRB2 + '.idx', 'temperature_2m', null);
		const asked = requests.length;
		await reader.readVariable(PGRB2 + '.idx', 'temperature_2m', [
			{ start: 0, end: 1 },
			{ start: 0, end: 1 }
		]);

		expect(requests).toHaveLength(asked);
	});

	it('consults the companion index only for a variable the primary one lacks', async () => {
		serve({
			[PGRB2]: buildFile({ 'TMP:2 m above ground:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]) }),
			[PGRB2B]: buildFile({
				'TMP:875 mb:3 hour fcst': message([
					273.15, 273.15, 273.15, 273.15, 273.15, 273.15, 273.15, 273.15
				])
			})
		});
		const reader = createReader();

		await reader.readVariable(PGRB2 + '.idx', 'temperature_2m', null);
		expect(requests.map(([url]) => url)).not.toContain(PGRB2B + '.idx');

		const data = await reader.readVariable(PGRB2 + '.idx', 'temperature_875hPa', null);
		expect(rounded(data.values)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
		expect([...new Set(requests.map(([url]) => url))]).toEqual([
			PGRB2 + '.idx',
			PGRB2,
			PGRB2B + '.idx',
			PGRB2B
		]);
	});

	it('reports a variable the inventories do not hold', async () => {
		serve({
			[PGRB2]: buildFile({ 'TMP:2 m above ground:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]) })
		});

		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'wind_gusts_10m', null)
		).rejects.toThrow('wind_gusts_10m not found');
		await expect(createReader().readVariable(PGRB2 + '.idx', 'pm2_5', null)).rejects.toThrow(
			'no GFS GRIB record'
		);
	});

	it('rejects a response to an ignored Range header instead of taking the whole file', async () => {
		serve(
			{
				[PGRB2]: buildFile({
					'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]),
					'TMP:2 m above ground:3 hour fcst': message([
						273.15, 273.15, 273.15, 273.15, 273.15, 273.15, 273.15, 273.15
					])
				})
			},
			false
		);

		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null)
		).rejects.toThrow('not served as a byte range (HTTP 200)');
	});

	it('asks only once for a file the server does not have', async () => {
		serve({});

		// The reader's one retry is for network and server errors
		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null)
		).rejects.toThrow('404');
		expect(requests).toEqual([[PGRB2 + '.idx', undefined]]);
	});

	it('fails a read whose signal is aborted', async () => {
		serve({
			[PGRB2]: buildFile({ 'TMP:2 m above ground:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]) })
		});
		const controller = new AbortController();
		controller.abort();

		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null, controller.signal)
		).rejects.toThrow();
	});

	it('prefetches the messages of a derived variable', async () => {
		serve({
			[PGRB2]: buildFile({
				'UGRD:10 m above ground:3 hour fcst': message([3, 3, 3, 3, 3, 3, 3, 3]),
				'VGRD:10 m above ground:3 hour fcst': message([4, 4, 4, 4, 4, 4, 4, 4])
			})
		});
		const reader = createReader();

		await reader.prefetchVariable(PGRB2 + '.idx', 'wind_speed_10m');
		expect(rangesAsked()).toHaveLength(3);

		const data = await reader.readVariable(PGRB2 + '.idx', 'wind_speed_10m', null);
		expect([...data.values!]).toEqual([5, 5, 5, 5, 5, 5, 5, 5]);
		expect(rangesAsked()).toHaveLength(3);
	});

	it('only downloads on a prefetch, leaving the decoding to the read', async () => {
		const built = buildFile({
			[TEMPERATURE]: message(kelvin(4)),
			'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
		});
		// Not a GRIB edition the decoder takes: only decoding would notice
		built.file[7] = 1;
		serve({ [PGRB2]: built });
		const reader = createReader();

		await reader.prefetchVariable(PGRB2 + '.idx', 'temperature_2m');
		await expect(reader.readVariable(PGRB2 + '.idx', 'temperature_2m', null)).rejects.toThrow(
			'GRIB edition 1'
		);
		expect(rangesAsked()).toHaveLength(1);
	});

	it('keeps the bytes of a message in the block cache, for a reader that has decoded nothing', async () => {
		serve({ [PGRB2]: buildFile({ [TEMPERATURE]: message(kelvin(4)) }) });
		const cache = new LruBlockCache();

		await createReader(cache).readVariable(PGRB2 + '.idx', 'temperature_2m', null);
		const asked = rangesAsked().length;
		// A reader of its own, as after a reload with a persistent block cache
		const data = await createReader(cache).readVariable(PGRB2 + '.idx', 'temperature_2m', null);

		expect(rounded(data.values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		expect(rangesAsked()).toHaveLength(asked);
	});

	it('keys the blocks by the file and the message, in a cache keyed by strings', async () => {
		serve({ [PGRB2]: buildFile({ [TEMPERATURE]: message(kelvin(4)) }) });
		// As the browser's persistent cache is keyed; this one only keeps what it is given
		const stored = new Map<string, Uint8Array>();
		const cache: BlockCache<string> = {
			keyKind: 'string',
			blockSize: () => 64,
			get: async (key, fetchFn) => {
				if (!stored.has(key)) stored.set(key, await fetchFn(new AbortController().signal));
				return stored.get(key)!;
			},
			prefetch: async () => {},
			size: async () => undefined,
			clear: () => stored.clear()
		};
		const read = () =>
			new GribFileReader({
				useSAB: false,
				retries: 0,
				derivationRules: defaultDerivationRules,
				cache
			}).readVariable(PGRB2 + '.idx', 'temperature_2m', null);

		expect(rounded((await read()).values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		const length = buildGrib2Message({ ...grid, ...message(kelvin(4)) }).length;
		expect([...stored.keys()].sort()).toEqual(
			[
				`${PGRB2}#0/length`,
				...Array.from({ length: Math.ceil(length / 64) }, (_, i) => `${PGRB2}#0/block/${i}`)
			].sort()
		);

		const asked = rangesAsked().length;
		expect(rounded((await read()).values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		expect(rangesAsked()).toHaveLength(asked);
	});

	it('fetches the blocks of a message in one request, and later only those the cache lost', async () => {
		serve({
			[PGRB2]: buildFile({
				[TEMPERATURE]: message(kelvin(4)),
				'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
			})
		});
		const length = buildGrib2Message({ ...grid, ...message(kelvin(4)) }).length;
		// Blocks far smaller than the message, and room for all but one of them
		const blockSize = 32;
		const blocks = Math.ceil(length / blockSize);
		const cache = new LruBlockCache(blockSize, blocks - 1);

		await createReader(cache).readVariable(PGRB2 + '.idx', 'temperature_2m', null);
		expect(rangesAsked()).toEqual([`bytes=0-${length - 1}`]);

		const data = await createReader(cache).readVariable(PGRB2 + '.idx', 'temperature_2m', null);
		expect(rounded(data.values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		// One block the cache had no room for, not the message again
		const [, start, end] = rangesAsked()[1].match(/^bytes=(\d+)-(\d+)$/)!;
		expect(Number(end) - Number(start) + 1).toBeLessThanOrEqual(blockSize);
		expect(rangesAsked()).toHaveLength(2);
	});

	it('does not keep an answer shorter than the range asked for', async () => {
		const built = buildFile({
			[TEMPERATURE]: message(kelvin(4)),
			'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
		});
		let cut = 10;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url.endsWith('.idx')) return new Response(built.index, { status: 200 });
				const range = (init?.headers as Record<string, string>).Range;
				requests.push([url, range]);
				const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/)!;
				return new Response(built.file.subarray(Number(start), Number(end) + 1 - cut), {
					status: 206
				});
			})
		);
		const reader = createReader();

		await expect(reader.readVariable(PGRB2 + '.idx', 'temperature_2m', null)).rejects.toThrow(
			'bytes of a range of'
		);
		cut = 0;
		const data = await reader.readVariable(PGRB2 + '.idx', 'temperature_2m', null);
		expect(rounded(data.values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
	});

	it('rejects a length no message has, from an index or a header gone wrong', async () => {
		const built = buildFile({ [TEMPERATURE]: message(kelvin(4)) });
		// An index whose offsets run backwards, and a last message that is none
		const backwards =
			'1:500:d=2026102700:TMP:2 m above ground:3 hour fcst:\n' +
			'2:100:d=2026102700:PRMSL:mean sea level:3 hour fcst:\n';
		serve({ [PGRB2]: { file: built.file, index: backwards } });
		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null)
		).rejects.toThrow('has no GRIB message of -400 bytes at byte 500');
		expect(rangesAsked()).toEqual([]);

		built.file.fill(0, 0, 4);
		serve({ [PGRB2]: built });
		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null)
		).rejects.toThrow('holds no GRIB message at byte 0');
	});

	it('rejects a record that shares its message with other fields', async () => {
		const built = buildFile({ 'UGRD:10 m above ground:3 hour fcst': message(kelvin(4)) });
		// As NCEP lists two fields of one message
		const index =
			'1.1:0:d=2026102700:UGRD:10 m above ground:3 hour fcst:\n' +
			'1.2:0:d=2026102700:VGRD:10 m above ground:3 hour fcst:\n';
		serve({ [PGRB2]: { file: built.file, index } });

		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'wind_v_component_10m', null)
		).rejects.toThrow('shares its GRIB message with other fields');
		expect(rangesAsked()).toEqual([]);
	});

	it('rejects a derived variable one of whose sources has no record, also when the other fails', async () => {
		// Listed as stored by its name and level, but only as a period average,
		// which the wind components are not read from
		const index =
			'1:0:d=2026102700:UGRD:10 m above ground:3 hour fcst:\n' +
			'2:500:d=2026102700:VGRD:10 m above ground:0-3 hour ave fcst:\n' +
			'3:900:d=2026102700:PRMSL:mean sea level:3 hour fcst:\n';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) =>
				url.endsWith('.idx')
					? new Response(index, { status: 200 })
					: new Response('gone', { status: 404 })
			)
		);

		await expect(
			createReader().readVariable(PGRB2 + '.idx', 'wind_speed_10m', null)
		).rejects.toThrow();
		// The read of the first component fails after the second was found
		// missing: left without a handler, its rejection would fail the run here
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
});

describe('GribFileReader while a message loads', () => {
	const built = buildFile({
		[TEMPERATURE]: message(kelvin(4)),
		'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
	});
	/** The range requests under way: `answer` serves one, and its signal tells whether it was cancelled. */
	let pending: { signal: AbortSignal; answer: () => void }[];

	beforeEach(() => {
		pending = [];
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string, init?: RequestInit) => {
				if (url.endsWith('.idx')) return Promise.resolve(new Response(built.index));
				const range = (init?.headers as Record<string, string>).Range;
				const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/)!;
				return new Promise<Response>((resolve, reject) => {
					const signal = init!.signal!;
					signal.addEventListener('abort', () => reject(signal.reason));
					pending.push({
						signal,
						answer: () =>
							resolve(
								new Response(built.file.subarray(Number(start), Number(end) + 1), { status: 206 })
							)
					});
				});
			})
		);
	});

	const read = (reader: GribFileReader, signal?: AbortSignal) =>
		reader.readVariable(PGRB2 + '.idx', 'temperature_2m', null, signal);

	it('cancels the download once its last reader has left, and starts afresh for the next', async () => {
		const reader = createReader();
		const first = new AbortController();
		const second = new AbortController();
		const reads = [read(reader, first.signal), read(reader, second.signal)];
		const failed = Promise.allSettled(reads);
		await vi.waitFor(() => expect(pending).toHaveLength(1));

		first.abort();
		await expect(reads[0]).rejects.toThrow();
		// Shared with a reader still waiting for it
		expect(pending[0].signal.aborted).toBe(false);

		second.abort();
		await failed;
		expect(pending[0].signal.aborted).toBe(true);

		const again = read(reader);
		await vi.waitFor(() => expect(pending).toHaveLength(2));
		pending[1].answer();
		expect(rounded((await again).values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
	});

	it('lets a reader that stays have the field another one gave up on', async () => {
		const reader = createReader();
		const leaving = new AbortController();
		const left = read(reader, leaving.signal);
		const stays = read(reader);
		await vi.waitFor(() => expect(pending).toHaveLength(1));

		leaving.abort();
		await expect(left).rejects.toThrow();
		pending[0].answer();

		expect(rounded((await stays).values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		expect(pending).toHaveLength(1);
	});

	it('forgets the inventories and decoded fields on clear, also of a read under way', async () => {
		const reader = createReader();
		const loading = read(reader);
		await vi.waitFor(() => expect(pending).toHaveLength(1));

		reader.clear();
		pending[0].answer();
		await loading;

		// Decoded again from the block cache, after the inventory was fetched anew
		const calls = vi.mocked(fetch).mock.calls.length;
		await read(reader);
		expect(
			vi
				.mocked(fetch)
				.mock.calls.slice(calls)
				.map(([url]) => url)
		).toEqual([PGRB2 + '.idx']);
	});
});

describe('GribFileReader field cache', () => {
	it('keeps decoded fields within its budget, the least recently read going first', async () => {
		serve({
			[PGRB2]: buildFile({
				[TEMPERATURE]: message(kelvin(4)),
				'MSLET:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8]),
				'GUST:surface:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
			})
		});
		// One block of raw bytes and one decoded field of 4 x 2 values at a
		// time: a field that left both caches shows as a request
		const reader = createReader(new LruBlockCache(32 * 1024, 1), 8 * 4);
		const read = (variable: string) => reader.readVariable(PGRB2 + '.idx', variable, null);

		// Over and over, so a count of bytes drifting either way would show:
		// upwards nothing is kept any more, downwards everything is
		for (let round = 0; round < 3; round++) {
			await read('temperature_2m');
			let asked = rangesAsked().length;
			await read('temperature_2m');
			expect(rangesAsked()).toHaveLength(asked);

			await read('pressure_msl');
			asked = rangesAsked().length;
			await read('pressure_msl');
			expect(rangesAsked()).toHaveLength(asked);

			await read('temperature_2m');
			expect(rangesAsked()).toHaveLength(asked + 1);
		}
	});
});

describe('GribFileReader retries', () => {
	const built = buildFile({
		[TEMPERATURE]: message(kelvin(4)),
		'PRMSL:mean sea level:3 hour fcst': message([1, 2, 3, 4, 5, 6, 7, 8])
	});
	/** Serves the file after failing each URL (of `only`) once with what `fail` returns or throws. */
	const failOnce = (fail: () => Response, only: (url: string) => boolean = () => true) => {
		const failed = new Set<string>();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				const range = (init?.headers as Record<string, string> | undefined)?.Range;
				requests.push([url, range]);
				if (!failed.has(url) && only(url)) {
					failed.add(url);
					return fail();
				}
				if (!range) return new Response(built.index);
				const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/)!;
				return new Response(built.file.subarray(Number(start), Number(end) + 1), { status: 206 });
			})
		);
	};

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		['a server error', () => new Response('busy', { status: 503 })],
		[
			'a network error',
			() => {
				throw new TypeError('Failed to fetch');
			}
		]
	] as const)('asks again after %s, after a pause', async (_, fail) => {
		failOnce(fail);
		const reading = createReader().readVariable(PGRB2 + '.idx', 'temperature_2m', null);

		// Nothing more is asked while the pause lasts
		await vi.advanceTimersByTimeAsync(400);
		expect(requests).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(1000);
		expect(rounded((await reading).values)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
		expect(requests.map(([url]) => url)).toEqual([PGRB2 + '.idx', PGRB2 + '.idx', PGRB2, PGRB2]);
	});

	it('gives up a pause when the read is aborted', async () => {
		failOnce(
			() => new Response('busy', { status: 503 }),
			(url) => url === PGRB2
		);
		const controller = new AbortController();
		const reading = createReader().readVariable(
			PGRB2 + '.idx',
			'temperature_2m',
			null,
			controller.signal
		);
		const settled = reading.catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(100);
		expect(rangesAsked()).toHaveLength(1);

		controller.abort();
		expect(await settled).toBeInstanceOf(Error);
		const asked = requests.length;
		await vi.advanceTimersByTimeAsync(5000);
		expect(requests).toHaveLength(asked);
	});
});

describe('WeatherMapLayerFileReader with an index URL', () => {
	it('reads it as an indexed GRIB file', async () => {
		serve({
			[PGRB2]: buildFile({
				'TMP:2 m above ground:3 hour fcst': message([
					274.15, 274.15, 274.15, 274.15, 274.15, 274.15, 274.15, 274.15
				])
			})
		});
		const reader = new WeatherMapLayerFileReader({ useSAB: false, retries: 0 });

		const data = await reader.readVariable(PGRB2 + '.idx', 'temperature_2m');

		expect(rounded(data.values)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
	});

	it('credits the producer of the GRIB file', async () => {
		const reader = new WeatherMapLayerFileReader({ useSAB: false, retries: 0 });

		expect(await reader.gribAttribution(PGRB2 + '.idx')).toContain('NOAA GFS');
		expect(await reader.gribAttribution(BUCKET + 'step.index')).toContain('ECMWF');
	});

	it('reads precipitation without a time step, as GFS stores a rate', async () => {
		serve({
			[PGRB2]: buildFile({
				'PRATE:surface:3 hour fcst': message(
					[0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001],
					3
				)
			})
		});
		const reader = new WeatherMapLayerFileReader({ useSAB: false, retries: 0 });

		const data = await reader.readVariable(PGRB2 + '.idx', 'precipitation');

		expect(rounded(data.values, 1)).toEqual([3.6, 3.6, 3.6, 3.6, 3.6, 3.6, 3.6, 3.6]);
	});
});
