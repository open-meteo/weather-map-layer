import type { ReadContext, WeatherMapLayerFileReader } from '../om-file-reader';
import { defaultOmProtocolSettings } from '../om-protocol';
import {
	ensureData,
	getDataState,
	getOrCreateState,
	getProtocolInstance,
	getRanges
} from '../om-protocol-state';
import { parseUrlComponents } from '../utils/parse-url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
	Data,
	DataIdentityOptions,
	Domain,
	GridData,
	OmUrlState,
	RegularGridFromOrigin
} from '../types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ReadCall = {
	omUrl: unknown;
	variable: unknown;
	ranges: unknown;
	signal: AbortSignal | undefined;
	read: unknown;
	resolve: (v: Data | PromiseLike<Data>) => void;
	reject: (err?: unknown) => void;
	aborted: boolean;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flush the microtask queue without relying on arbitrary timer durations. */
const flushMicrotasks = () => new Promise<void>((r) => setTimeout(r, 0));

const makeDomain = (): Domain => ({
	value: 'd',
	label: 'd',
	grid: { type: 'regular', nx: 10, ny: 10, lonMin: 0, latMin: 0, dx: 1, dy: 1 },
	time_interval: 'hourly',
	model_interval: '3_hourly'
});

const makeDataOptions = (overrides: Partial<DataIdentityOptions> = {}): DataIdentityOptions => ({
	domain: makeDomain(),
	variable: 'temp',
	bounds: undefined,
	...overrides
});

const makeMockData = (size = 100): Data => ({
	values: new Float32Array(size),
	directions: undefined
});

// ---------------------------------------------------------------------------
// FakeReader
// ---------------------------------------------------------------------------

/**
 * Controllable test double for WeatherMapLayerFileReader.
 *
 * Each call to readVariable is recorded in `calls` and returns a
 * Promise that the test controls via resolveCall / rejectCall.
 */
class FakeReader {
	calls: ReadCall[] = [];
	// Default rules: ensureData asks them which variables need the time step
	config = {} as WeatherMapLayerFileReader['config'];

	// Must match the WeatherMapLayerFileReader interface used by ensureData
	readVariable(
		omUrl: unknown,
		variable: unknown,
		ranges: unknown,
		signal?: AbortSignal,
		read?: unknown
	): Promise<Data> {
		return new Promise<Data>((resolve, reject) => {
			const call: ReadCall = {
				omUrl,
				variable,
				ranges,
				signal,
				read,
				resolve,
				reject,
				aborted: false
			};
			this.calls.push(call);

			if (signal?.aborted) {
				call.aborted = true;
				reject(new DOMException('Aborted', 'AbortError'));
				return;
			}

			signal?.addEventListener(
				'abort',
				() => {
					call.aborted = true;
					reject(new DOMException('Aborted', 'AbortError'));
				},
				{ once: true }
			);
		});
	}

	resolveCall(index: number, value: Data): void {
		const call = this.calls[index];
		if (!call) throw new Error(`No call at index ${index}`);
		call.resolve(value);
	}

	rejectCall(index: number, err: unknown): void {
		const call = this.calls[index];
		if (!call) throw new Error(`No call at index ${index}`);
		call.reject(err);
	}

	get lastCall(): ReadCall {
		const call = this.calls.at(-1);
		if (!call) throw new Error('No calls recorded');
		return call;
	}
}

// ---------------------------------------------------------------------------
// Helpers to cast the fake safely
// ---------------------------------------------------------------------------

/** Cast only when FakeReader structurally satisfies the subset used by ensureData. */
const asReader = (r: FakeReader) => r as unknown as WeatherMapLayerFileReader;

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

const makeState = (
	stateByKey: Map<string, OmUrlState>,
	key: string,
	dataOptions = makeDataOptions()
): OmUrlState => getOrCreateState(stateByKey, key, dataOptions, 'https://example.com/file.om');

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('ensureData – request deduplication', () => {
	it('issues only one underlying readVariable call for concurrent subscribers', async () => {
		const state = makeState(new Map(), 'dedup');
		const reader = new FakeReader();

		ensureData(state, asReader(reader), undefined);
		ensureData(state, asReader(reader), undefined);

		await flushMicrotasks();

		expect(reader.calls).toHaveLength(1);
	});
});

describe('ensureData – single-subscriber cancellation', () => {
	it('does not abort the underlying request when one of multiple subscribers cancels', async () => {
		const state = makeState(new Map(), 's1');
		const reader = new FakeReader();

		const ac1 = new AbortController();
		const ac2 = new AbortController();

		// Subscribe with two independent abort controllers
		const p1 = ensureData(state, asReader(reader), undefined, ac1.signal);
		const p2 = ensureData(state, asReader(reader), undefined, ac2.signal);

		await flushMicrotasks();

		expect(reader.calls).toHaveLength(1);
		expect(reader.calls[0].signal!.aborted).toBe(false);

		// Cancel only the first subscriber
		ac1.abort();

		// The underlying request must remain active
		expect(reader.calls[0].signal!.aborted).toBe(false);

		// Resolve the underlying read
		const mockData = makeMockData();
		reader.resolveCall(0, mockData);

		// Subscriber 2 receives the data
		await expect(p2).resolves.toBe(mockData);

		// Subscriber 1 aborted before the data arrived.
		// The current implementation still resolves aborted subscribers when
		// the underlying request succeeds (abort is best-effort, not guaranteed).
		await expect(p1).resolves.toBe(mockData);
	});
});

describe('ensureData – full cancellation', () => {
	it('aborts the underlying request only when all subscribers cancel', async () => {
		const state = makeState(new Map(), 's2');
		const reader = new FakeReader();

		const ac1 = new AbortController();
		const ac2 = new AbortController();

		const p1 = ensureData(state, asReader(reader), undefined, ac1.signal);
		const p2 = ensureData(state, asReader(reader), undefined, ac2.signal);

		await flushMicrotasks();

		expect(reader.calls).toHaveLength(1);

		// First cancellation — underlying still active
		ac1.abort();
		expect(reader.calls[0].signal!.aborted).toBe(false);

		// Second cancellation — all subscribers gone, underlying should abort
		ac2.abort();
		expect(reader.calls[0].signal!.aborted).toBe(true);

		await expect(p1).rejects.toThrow();
		await expect(p2).rejects.toThrow();

		// State must be cleaned up so a new request can be issued
		expect(state.dataPromise).toBeNull();
	});

	it('allows a new request after full cancellation', async () => {
		const state = makeState(new Map(), 's3');
		const reader = new FakeReader();

		const ac = new AbortController();
		const abandoned = ensureData(state, asReader(reader), undefined, ac.signal);

		await flushMicrotasks();
		ac.abort();
		await expect(abandoned).rejects.toThrow();

		// New subscriber — must trigger a fresh underlying call
		const p = ensureData(state, asReader(reader), undefined);

		await flushMicrotasks();

		expect(reader.calls).toHaveLength(2);

		const mockData = makeMockData(50);
		reader.resolveCall(1, mockData);

		await expect(p).resolves.toBe(mockData);
	});
});

describe('ensureData – already-aborted signal', () => {
	it('rejects immediately without issuing an underlying request', async () => {
		const state = makeState(new Map(), 's4');
		const reader = new FakeReader();

		const ac = new AbortController();
		ac.abort(); // abort before calling ensureData

		await expect(ensureData(state, asReader(reader), undefined, ac.signal)).rejects.toThrow(
			'Aborted'
		);

		expect(reader.calls).toHaveLength(0);
	});
});

describe('ensureData – data already cached', () => {
	it('returns cached data without issuing an underlying request', async () => {
		const state = makeState(new Map(), 's5');
		const cachedData = makeMockData();
		state.data = cachedData;

		const reader = new FakeReader();
		const result = await ensureData(state, asReader(reader), undefined);

		expect(result).toBe(cachedData);
		expect(reader.calls).toHaveLength(0);
	});
});

// ---------------------------------------------------------------------------
// getRanges
// ---------------------------------------------------------------------------

describe('getRanges', () => {
	const makeGrid = (overrides: Partial<RegularGridFromOrigin> = {}): GridData => ({
		type: 'regular',
		nx: 360,
		ny: 180,
		lonMin: -180,
		latMin: -90,
		dx: 1,
		dy: 1,
		...overrides
	});

	it('returns full grid ranges when bounds is undefined', () => {
		const grid = makeGrid();
		const ranges = getRanges(grid, undefined);

		expect(ranges).toEqual([
			{ start: 0, end: 180 },
			{ start: 0, end: 360 }
		]);
	});

	it('returns subset ranges when bounds is provided', () => {
		const grid = makeGrid();
		const bounds = [10, 40, 20, 50] as [number, number, number, number];
		const ranges = getRanges(grid, bounds);

		// Ranges should be a subset of the full grid
		expect(ranges[0].start).toBeGreaterThan(0);
		expect(ranges[0].end).toBeLessThan(180);
		expect(ranges[1].start).toBeGreaterThan(0);
		expect(ranges[1].end).toBeLessThan(360);
	});

	it('clamps bounds that exceed grid extent', () => {
		const grid = makeGrid({ lonMin: 0, latMin: 0, nx: 100, ny: 50, dx: 1, dy: 1 });
		// Bounds go beyond the grid's extent
		const bounds = [-10, -10, 200, 100] as [number, number, number, number];

		// Should not throw — bounds are clamped to grid extent
		const ranges = getRanges(grid, bounds);

		expect(ranges[0].start).toBe(0);
		expect(ranges[1].start).toBe(0);
		expect(ranges[0].end).toBe(50);
		expect(ranges[1].end).toBe(100);
	});
});

// ---------------------------------------------------------------------------
// getOrCreateState – eviction
// ---------------------------------------------------------------------------

describe('getOrCreateState – eviction', () => {
	it('evicts oldest states when exceeding MAX_STATES_WITH_DATA', () => {
		const stateByKey = new Map<string, OmUrlState>();

		// MAX_STATES_WITH_DATA = 2. Eviction runs after insertion, so the cap
		// holds exactly: creating k3 evicts k1, creating k4 evicts k2.
		makeState(stateByKey, 'k1');
		makeState(stateByKey, 'k2');
		makeState(stateByKey, 'k3');
		makeState(stateByKey, 'k4');

		expect(stateByKey.has('k1')).toBe(false);
		expect(stateByKey.has('k2')).toBe(false);
		expect(stateByKey.has('k4')).toBe(true);
		expect(stateByKey.size).toBe(2);
	});

	it('respects a custom maxStatesWithData', () => {
		const stateByKey = new Map<string, OmUrlState>();

		// With maxStatesWithData = 4 the cap holds exactly: creating k5 evicts
		// the oldest (k1), creating k6 evicts k2.
		for (const key of ['k1', 'k2', 'k3', 'k4', 'k5']) {
			getOrCreateState(stateByKey, key, makeDataOptions(), 'https://example.com/file.om', 4);
		}
		expect(stateByKey.size).toBe(4);
		expect(stateByKey.has('k1')).toBe(false);

		getOrCreateState(stateByKey, 'k6', makeDataOptions(), 'https://example.com/file.om', 4);

		expect(stateByKey.has('k2')).toBe(false);
		expect(stateByKey.has('k3')).toBe(true);
		expect(stateByKey.has('k6')).toBe(true);
		expect(stateByKey.size).toBe(4);
	});

	it('keeps states beyond the count while their data fits the memory budget', () => {
		const stateByKey = new Map<string, OmUrlState>();
		const create = (key: string): OmUrlState =>
			getOrCreateState(
				stateByKey,
				key,
				makeDataOptions(),
				'https://example.com/file.om',
				2,
				false,
				40
			);
		const load = (key: string): void => {
			create(key).data = { values: new Float32Array(4), directions: undefined };
		};

		// 16 bytes each: two fit the budget of 40, the third exceeds it
		load('k1');
		load('k2');
		load('k3');
		expect(stateByKey.size).toBe(3);

		// The oldest goes once the data no longer fits
		load('k4');
		expect(stateByKey.has('k1')).toBe(false);
		expect(stateByKey.has('k2')).toBe(true);
		expect(stateByKey.size).toBe(3);
	});

	it('keeps idle states under a memory budget', () => {
		const stateByKey = new Map<string, OmUrlState>();
		const create = (key: string): OmUrlState =>
			getOrCreateState(
				stateByKey,
				key,
				makeDataOptions(),
				'https://example.com/file.om',
				4,
				false,
				1000
			);
		create('k1');
		create('k2');

		// Past the idle threshold, which without a budget drops both
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60 * 1000);
		create('k3');

		expect(stateByKey.size).toBe(3);
	});

	it('never evicts below the count, whatever the memory budget', () => {
		const stateByKey = new Map<string, OmUrlState>();
		for (const key of ['k1', 'k2', 'k3']) {
			getOrCreateState(
				stateByKey,
				key,
				makeDataOptions(),
				'https://example.com/file.om',
				2,
				false,
				0
			).data = { values: new Float32Array(4), directions: undefined };
		}

		expect(stateByKey.has('k1')).toBe(false);
		expect(stateByKey.size).toBe(2);
	});

	it('reuses existing state when bounds are included', () => {
		const stateByKey = new Map<string, OmUrlState>();
		const dataOptions = makeDataOptions({ bounds: [-50, -50, 50, 50] });
		const state1 = getOrCreateState(stateByKey, 'k1', dataOptions, 'https://example.com/file.om');

		// Request with smaller bounds (included in existing state)
		const dataOptions2 = makeDataOptions({ bounds: [-30, -30, 30, 30] });
		const state2 = getOrCreateState(stateByKey, 'k1', dataOptions2, 'https://example.com/file.om');

		expect(state2).toBe(state1);
	});

	it('creates new state when bounds are not included', () => {
		const stateByKey = new Map<string, OmUrlState>();
		const dataOptions = makeDataOptions({ bounds: [0, 0, 10, 10] });
		const state1 = getOrCreateState(stateByKey, 'k1', dataOptions, 'https://example.com/file.om');

		// Request with larger/different bounds
		const dataOptions2 = makeDataOptions({ bounds: [-50, -50, 50, 50] });
		const state2 = getOrCreateState(stateByKey, 'k1', dataOptions2, 'https://example.com/file.om');

		expect(state2).not.toBe(state1);
	});
});

describe('ensureData – error state', () => {
	it('leaves no half-loaded state on failure and recovers on retry', async () => {
		const state = makeState(new Map(), 'err');
		const reader = new FakeReader();

		const p = ensureData(state, asReader(reader), undefined);
		const failure = new Error('fetch failed');
		reader.rejectCall(0, failure);
		await expect(p).rejects.toThrow('fetch failed');

		// The failed load must not leave the promise behind, or every later
		// request would await the rejection instead of retrying
		expect(state.data).toBeNull();
		expect(state.dataPromise).toBeNull();
		// getDataState reports 'error' from exactly this field
		expect(state.lastError).toBe(failure);

		// A retry clears the recorded error while the new load is in flight
		const retry = ensureData(state, asReader(reader), undefined);
		expect(state.lastError).toBeUndefined();
		reader.resolveCall(1, { values: new Float32Array(1), directions: undefined });
		await retry;
		expect(state.data).not.toBeNull();
	});

	it('propagates an abort instead of swallowing it', async () => {
		const state = makeState(new Map(), 'abort-no-err');
		const reader = new FakeReader();
		const ac = new AbortController();

		const p = ensureData(state, asReader(reader), undefined, ac.signal);
		ac.abort();
		expect(reader.calls[0].signal!.aborted).toBe(true);

		// The underlying read rejects the way a cancelled fetch does
		reader.rejectCall(0, new DOMException('Aborted', 'AbortError'));
		await expect(p).rejects.toMatchObject({ name: 'AbortError' });
		expect(state.dataPromise).toBeNull();
		// All subscribers cancelling is normal navigation, not a failed load,
		// so getDataState must not report 'error' afterwards
		expect(state.lastError).toBeUndefined();
	});
});

describe('ensureData – cancelled read still settling', () => {
	it('starts a fresh read instead of handing on the cancellation', async () => {
		const state = makeState(new Map(), 'late-joiner');
		const reader = new FakeReader();

		const ac = new AbortController();
		const abandoned = ensureData(state, asReader(reader), undefined, ac.signal);
		// Attach the rejection handler before aborting to avoid an unhandled rejection.
		const abandonedRejected = expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
		await flushMicrotasks();

		ac.abort();
		// The read is cancelled, but its rejection has not propagated yet — a
		// subscriber arriving in this window asked for data, not for an abort
		expect(state.dataPromise).not.toBeNull();

		const p = ensureData(state, asReader(reader), undefined);
		const replacementPromise = state.dataPromise;
		expect(replacementPromise).not.toBeNull();
		await flushMicrotasks();
		await abandonedRejected;
		expect(reader.calls).toHaveLength(2);

		// The abandoned read's cleanup must preserve the pending replacement.
		expect(state.dataPromise).toBe(replacementPromise);
		const joined = ensureData(state, asReader(reader), undefined);
		expect(reader.calls).toHaveLength(2);

		const mockData = makeMockData();
		reader.resolveCall(1, mockData);
		await expect(p).resolves.toBe(mockData);
		await expect(joined).resolves.toBe(mockData);

		// The replacement caches its result and clears its own pending promise.
		expect(state.data).toBe(mockData);
		expect(state.dataPromise).toBeNull();
	});
});

describe('ensureData – derivation context', () => {
	it('passes the time step length and domain of the data identity on to the reader', async () => {
		const dataOptions = makeDataOptions({ variable: 'precipitation', deltaTimeHours: 3 });
		const state = makeState(new Map<string, OmUrlState>(), 'rate', dataOptions);
		const reader = new FakeReader();

		const p = ensureData(state, asReader(reader), undefined);
		await flushMicrotasks();

		expect(reader.lastCall.read).toEqual({ deltaTimeHours: 3, domain: dataOptions.domain });
		reader.resolveCall(0, makeMockData());
		await p;
	});

	it('passes no step when the identity carries none', async () => {
		const state = makeState(new Map<string, OmUrlState>(), 'k');
		const reader = new FakeReader();

		const p = ensureData(state, asReader(reader), undefined);
		await flushMicrotasks();

		expect(reader.lastCall.read).toEqual({
			deltaTimeHours: undefined,
			domain: state.dataOptions.domain
		});
		reader.resolveCall(0, makeMockData());
		await p;
	});
});

describe('a field kept at every n-th point', () => {
	it('has a state of its own beside the full field, and is thinned as it is read', async () => {
		const stateByKey = new Map<string, OmUrlState>();
		const full = makeState(stateByKey, 'wind');
		const thinned = makeState(stateByKey, 'wind', makeDataOptions({ stride: 4 }));
		expect(thinned).not.toBe(full);
		expect(makeState(stateByKey, 'wind')).toBe(full);
		expect(makeState(stateByKey, 'wind', makeDataOptions({ stride: 4 }))).toBe(thinned);

		const reader = new FakeReader();
		const p = ensureData(thinned, asReader(reader), undefined);
		await flushMicrotasks();
		// the whole 10x10 grid is read, and handed over with what is kept of it
		expect(reader.lastCall.ranges).toEqual(full.ranges);
		const { thin } = reader.lastCall.read as ReadContext;
		expect(Array.from(thin!(Float32Array.from({ length: 100 }, (_, i) => i)))).toEqual([
			0, 4, 8, 9, 40, 44, 48, 49, 80, 84, 88, 89, 90, 94, 98, 99
		]);
		reader.resolveCall(0, makeMockData());
		await p;
	});
});

describe('getDataState', () => {
	it('follows a url from missing through loading and error to loaded', async () => {
		const { stateByKey } = getProtocolInstance(defaultOmProtocolSettings);
		const url = 'https://example.com/data_spatial/domain1/file.om?variable=temperature_2m';
		const { fileAndVariableKey } = parseUrlComponents('om://' + url);
		expect(getDataState(url)).toBe('missing');

		const state = makeState(stateByKey, fileAndVariableKey);
		const reader = new FakeReader();
		const load = ensureData(state, asReader(reader), undefined);
		expect(getDataState(url)).toBe('loading');
		expect(getDataState('om://' + url)).toBe('loading');

		reader.rejectCall(0, new Error('fetch failed'));
		await expect(load).rejects.toThrow('fetch failed');
		expect(getDataState(url)).toBe('error');

		const retry = ensureData(state, asReader(reader), undefined);
		reader.resolveCall(1, makeMockData());
		await retry;
		expect(getDataState(url)).toBe('loaded');

		stateByKey.delete(fileAndVariableKey);
	});
});
