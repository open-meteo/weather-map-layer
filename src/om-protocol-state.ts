import { boundsIncluded, constrainBounds } from './utils/bounds';
import { DEFAULT_INTERPOLATION, VALID_INTERPOLATIONS } from './utils/constants';
import { normalizeLon } from './utils/math';
import {
	normalizeUrl,
	parseUrlComponents,
	replaceUrlDomain,
	urlDomainValue
} from './utils/parse-url';
import { type Samplers, createSamplers } from './utils/samplers';
import { thinField } from './utils/thinning';

import { type SeamlessLayerFilter, isSeamlessDomain, selectSeamlessLayers } from './domain-helpers';
import { GridFactory } from './grids';
import type { LatBandGrid } from './grids/latband/latband';
import { WeatherMapLayerFileReader } from './om-file-reader';

import type {
	Bounds,
	Data,
	DataIdentityOptions,
	DimensionRange,
	Domain,
	GridData,
	InterpolationMethod,
	LayerRenderData,
	OmProtocolInstance,
	OmProtocolSettings,
	OmUrlState,
	PostReadCallback
} from './types';

interface InflightRequest {
	controller: AbortController;
	subscriberCount: number;
	/** The read this entry owns — identifies it once it settles. */
	promise?: Promise<Data>;
}

const inflightRequests = new WeakMap<OmUrlState, InflightRequest>();

/** Default max states that keep data loaded (see `OmProtocolSettings.maxStatesWithData`).
 *
 * This should be as low as possible, but needs to be at least the number of
 * variables that you want to display simultaneously. */
export const DEFAULT_MAX_STATES_WITH_DATA = 2;
/** 1 minute for hard eviction on new data fetches */
const STALE_THRESHOLD_MS = 1 * 60 * 1000;

// THIS is shared global state. The protocol can be added only once with different settings!
let omProtocolInstance: OmProtocolInstance | undefined = undefined;

export const getProtocolInstance = (settings: OmProtocolSettings): OmProtocolInstance => {
	if (omProtocolInstance) {
		// Warn if critical settings differ from initial configuration
		if (settings.fileReaderConfig.useSAB !== omProtocolInstance.omFileReader.config.useSAB) {
			throw new Error(
				'omProtocol: useSAB setting differs from initial configuration. ' +
					'The protocol instance is shared and uses the first settings provided.'
			);
		}
		// Domains may change between calls (a consumer swapping its list), and
		// the tiles already follow the latest settings, so lookups do too.
		omProtocolInstance.domainOptions = settings.domainOptions;
		return omProtocolInstance;
	}

	const instance = {
		omFileReader: new WeatherMapLayerFileReader(settings.fileReaderConfig),
		domainOptions: settings.domainOptions,
		stateByKey: new Map()
	};
	omProtocolInstance = instance;
	return instance;
};

export const clearBlockCache = async (): Promise<void> => {
	await omProtocolInstance?.omFileReader.cache.clear();
	omProtocolInstance?.omFileReader.clearGribCache();
	omProtocolInstance?.stateByKey.clear();
};

/** Drop all memoized HTTP backends, so the next read re-fetches file metadata. */
export const clearBackends = (): void => {
	omProtocolInstance?.omFileReader.clearBackends();
};

export const getRanges = (gridData: GridData, bounds: Bounds | undefined): DimensionRange[] => {
	// Native ICON cell orders have no contiguous range for a lat/lon box: the
	// range is the whole cell array, of which a read with bounds only fetches
	// the runs they need (see coveringRuns). This synchronous path cannot await
	// the grid's geometry, so answer here.
	if (gridData.type === 'latband') {
		return [
			{ start: 0, end: gridData.ny },
			{ start: 0, end: gridData.nx }
		];
	}
	if (bounds) {
		const gridGetter = GridFactory.create(gridData, null);
		// Clamp to grid extent so padded snap bounds don't produce out-of-range indices
		const clampedBounds = constrainBounds(bounds, gridGetter.getBounds()) ?? bounds;
		return gridGetter.getCoveringRanges(
			clampedBounds[1],
			clampedBounds[0],
			clampedBounds[3],
			clampedBounds[2]
		);
	} else {
		return [
			{ start: 0, end: gridData.ny },
			{ start: 0, end: gridData.nx }
		];
	}
};

/**
 * The runs of cells a native ICON grid needs for `bounds`, read instead of
 * its whole cell array (see `getRanges`). They follow from the grid's cell
 * centres, which is why they are resolved here, where a read can wait for
 * that file, and not with the ranges.
 */
const coveringRuns = async (gridData: GridData, bounds: Bounds): Promise<DimensionRange[]> => {
	await GridFactory.preload(gridData);
	const grid = GridFactory.create(gridData, null) as LatBandGrid;
	return grid.getCoveringRuns(bounds[1], bounds[0], bounds[3], bounds[2]);
};

/** One concrete domain a request reads: the file URL it lives at and the state it is cached under. */
export interface RequestLayer {
	domain: Domain;
	omFileUrl: string;
	stateKey: string;
}

/**
 * The concrete domains a request is served from, finest-first, each under the
 * server path its file actually lives at. A plain domain is its own single
 * layer. A seamless composite only exists client-side: it resolves to the
 * sub-domains active for `filter`, with the composite's path segment swapped
 * for each one's, so a sub-domain's state is shared with plain requests for it.
 */
export const resolveLayers = (
	domain: Domain,
	omFileUrl: string,
	stateKey: string,
	domainOptions: Domain[],
	filter?: SeamlessLayerFilter
): RequestLayer[] =>
	isSeamlessDomain(domain)
		? selectSeamlessLayers(domain, domainOptions, filter).map((layer) => ({
				domain: layer.domain,
				omFileUrl: replaceUrlDomain(omFileUrl, domain.value, layer.domain.value),
				stateKey: replaceUrlDomain(stateKey, domain.value, layer.domain.value)
			}))
		: [{ domain, omFileUrl, stateKey }];

export const getOrCreateState = (
	stateByKey: Map<string, OmUrlState>,
	stateKey: string,
	dataOptions: DataIdentityOptions,
	omFileUrl: string,
	maxStatesWithData: number = DEFAULT_MAX_STATES_WITH_DATA,
	/**
	 * Reuse an existing state only when its crop bounds are exactly the
	 * requested ones. The default included-bounds reuse is right for
	 * rendering (a larger crop covers the view), but the GPU temporal blend
	 * re-resolves the outgoing frame to match the incoming frame's grid
	 * geometry exactly — a zoomed-in view reusing the old, larger crop there
	 * fails the geometry check and degrades every morph into a crossfade.
	 */
	exactCrop = false,
	/** See `OmProtocolSettings.maxStateBytes`. */
	maxStateBytes?: number
): OmUrlState => {
	// Kept beside the full field of the same file and variable, not instead of it
	if (dataOptions.stride) stateKey += `|every ${dataOptions.stride}`;
	const existingState = stateByKey.get(stateKey);
	if (existingState) {
		const existingBounds = existingState.dataOptions.bounds;
		const requestedBounds = dataOptions.bounds;
		if (existingBounds && requestedBounds) {
			const reusable = exactCrop
				? existingBounds.every((value, i) => value === requestedBounds[i])
				: boundsIncluded(requestedBounds, existingBounds);
			if (reusable) {
				touchState(stateByKey, stateKey, existingState);
				return existingState;
			}
		} else if (existingBounds === undefined && requestedBounds === undefined) {
			touchState(stateByKey, stateKey, existingState);
			return existingState;
		}
		// else we need to create a new state
	}

	const ranges = getRanges(dataOptions.domain.grid, dataOptions.bounds);
	const state: OmUrlState = {
		dataOptions,
		ranges,
		omFileUrl,
		data: null,
		dataPromise: null,
		lastAccess: Date.now()
	};

	stateByKey.set(stateKey, state);
	// Evict after inserting so the cap actually holds `maxStatesWithData`
	// data-bearing states (the new key itself is never evicted).
	evictStaleStates(stateByKey, stateKey, maxStatesWithData, maxStateBytes);
	return state;
};

/**
 * Ensures that data for a given state is loaded.
 * Handles multiple concurrent requests for the same data by sharing a promise.
 * Correctly handles AbortSignals by tracking all active subscribers and
 * only cancelling the underlying fetch if all subscribers have aborted.
 *
 * A read whose subscribers have all aborted is no longer joinable even while
 * its rejection is still in flight — the next caller starts a fresh one
 * instead of inheriting a cancellation it did not ask for.
 */
export const ensureData = async (
	state: OmUrlState,
	omFileReader: WeatherMapLayerFileReader,
	postReadCallback: PostReadCallback,
	signal?: AbortSignal
): Promise<Data> => {
	if (state.data) return state.data;
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

	let inflight = inflightRequests.get(state);
	let pending = state.dataPromise;
	if (!inflight || !pending) {
		const entry: InflightRequest = { controller: new AbortController(), subscriberCount: 0 };
		inflightRequests.set(state, entry);

		state.lastError = undefined;
		const promise = (async () => {
			try {
				// A rule turning accumulations into rates divides by the file's time
				// step, which neither the reader nor the protocol can know: the host
				// sets it on the om URL (`delta_time_hours`) from the run's valid times
				const { domain, bounds, deltaTimeHours, stride } = state.dataOptions;
				// Only a native ICON grid waits here (for its cell centres): every
				// other read starts in the same tick as before
				const runs =
					domain.grid.type === 'latband' && bounds
						? await coveringRuns(domain.grid, bounds)
						: undefined;
				// Every subscriber may have left while the grid was loading
				if (entry.controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
				const data = await omFileReader.readVariable(
					state.omFileUrl,
					state.dataOptions.variable,
					state.ranges,
					entry.controller.signal,
					{
						deltaTimeHours,
						domain,
						runs,
						thin: stride ? (values) => thinField(values, state.ranges, stride) : undefined
					}
				);

				if (postReadCallback) {
					postReadCallback(omFileReader, data, state);
				}

				state.data = data;
				return data;
			} catch (error) {
				// Recorded so getDataState can report 'error': MapLibre counts
				// failed tiles as complete, so renderers cannot see this otherwise.
				// An abort is every subscriber cancelling (normal map navigation),
				// not a failed load, so it leaves no error behind.
				if (!(error instanceof Error && error.name === 'AbortError')) {
					state.lastError = error;
				}
				throw error;
			} finally {
				// Only clear what still belongs to this read: an abandoned one can
				// have been replaced by a fresh read before it settles
				if (state.dataPromise === entry.promise) state.dataPromise = null;
				if (inflightRequests.get(state) === entry) inflightRequests.delete(state);
			}
		})();
		entry.promise = promise;
		state.dataPromise = promise;

		inflight = entry;
		pending = promise;
	}
	inflight.subscriberCount += 1;

	let finished = false;
	const cleanup = () => {
		if (finished) return;
		finished = true;

		// Not `inflightRequests.get(state)`: our read may already have been
		// replaced, and releasing a subscriber of the newer one would abort it
		if (inflightRequests.get(state) !== inflight) return;

		inflight.subscriberCount -= 1;
		if (inflight.subscriberCount <= 0) {
			inflightRequests.delete(state);
			inflight.controller.abort();
		}
	};

	if (signal) {
		signal.addEventListener('abort', cleanup, { once: true });
	}

	try {
		return await pending;
	} finally {
		if (signal) {
			signal.removeEventListener('abort', cleanup);
		}
		cleanup();
	}
};

export type OmDataState = 'loaded' | 'loading' | 'error' | 'missing';

/** The state of an om url (with or without the om:// prefix), if any. */
const stateOf = (omUrl: string): OmUrlState | undefined => {
	if (!omProtocolInstance) return undefined;
	try {
		const url = omUrl.startsWith('om://') ? omUrl : 'om://' + omUrl;
		const { fileAndVariableKey } = parseUrlComponents(url);
		return omProtocolInstance.stateByKey.get(fileAndVariableKey);
	} catch {
		return undefined;
	}
};

/**
 * Synchronous data-availability check for an om url (with or without the
 * om:// prefix). Lets renderers await actual data instead of inferring it
 * from tile events: failed tiles count as complete in MapLibre, so a purely
 * tile-based check can show an empty frame.
 *
 * States are keyed by the normalized URL: meta-JSON URLs (`latest.json`,
 * `in-progress.json`) must be resolved to their dated `.om` form first (see
 * `normalizeUrl`), otherwise this always returns 'missing'.
 */
export const getDataState = (omUrl: string): OmDataState => {
	const state = stateOf(omUrl);
	if (!state) return 'missing';
	if (state.data) return 'loaded';
	if (state.dataPromise) return 'loading';
	return state.lastError !== undefined ? 'error' : 'missing';
};

/**
 * The loaded layers a point lookup on `omUrl` samples from, finest-first, and
 * samplers over them, or undefined while no layer has data. `zoom` as in
 * `getValueFromLatLong`.
 */
const lookupSamplers = async (
	omUrl: string,
	zoom?: number
): Promise<{ layers: LayerRenderData[]; samplers: Samplers } | undefined> => {
	if (!omProtocolInstance) {
		throw new Error('OmProtocolInstance is not initialized');
	}
	const { stateByKey, domainOptions } = omProtocolInstance;

	const url = await normalizeUrl(omUrl, domainOptions);
	const { baseUrl, fileAndVariableKey, params } = parseUrlComponents(url);

	// A composite has no state of its own: its value comes from its sub-domains'
	// states, finest-first, like its pixels.
	const domainValue = urlDomainValue(baseUrl, params);
	const domain = domainOptions.find((d) => d.value === domainValue);
	const stateKeys = domain
		? resolveLayers(domain, baseUrl, fileAndVariableKey, domainOptions, { zoom }).map(
				(l) => l.stateKey
			)
		: [fileAndVariableKey];
	const states = stateKeys.flatMap((key) => stateByKey.get(key) ?? []);
	if (states.length === 0) {
		throw new Error(`State not found for key: ${fileAndVariableKey}`);
	}

	const layers: LayerRenderData[] = [];
	for (const state of states) {
		state.lastAccess = Date.now();
		if (state.data?.values) {
			layers.push({ domain: state.dataOptions.domain, data: state.data, ranges: state.ranges });
		}
	}
	if (layers.length === 0) {
		return undefined;
	}

	// A grid whose geometry lives outside the bundle must be fetched before the
	// samplers can build it synchronously.
	await Promise.all(layers.map((layer) => GridFactory.preload(layer.domain.grid)));
	// Sample with the same interpolation the tiles are rendered with (encoded in
	// the URL) so the popup value matches the pixel under the cursor.
	const interpolation = resolveInterpolation(params.get('interpolation'));
	return { layers, samplers: createSamplers(layers, interpolation) };
};

/**
 * The value (and direction, for vector variables) at a point, sampled from the
 * loaded state of `omUrl` the way its tiles are rendered.
 *
 * `zoom` is the map zoom the point is looked at. A seamless composite only
 * renders the layers active at the tile's zoom, but a layer zoomed away from
 * can still have its state loaded; passing the zoom keeps the lookup to the
 * layers the pixels come from. Without it every layer with loaded data takes
 * part.
 */
export const getValueFromLatLong = async (
	lat: number,
	lon: number,
	omUrl: string,
	zoom?: number
): Promise<{ value: number; direction?: number }> => {
	const lookup = await lookupSamplers(omUrl, zoom);
	if (!lookup) {
		return { value: NaN };
	}
	const { layers, samplers } = lookup;
	const { sampleValue, sampleVector } = samplers;
	const lonNormalized = normalizeLon(lon);

	// Derived variables (u/v components, speed+direction, wave height+direction)
	// carry a direction field. Sampled the same way the arrows are (circular on
	// the degrees), so a popup arrow points exactly like the arrow under it.
	if (layers[0].data.directions === undefined) {
		return { value: sampleValue(lat, lonNormalized) };
	}
	const { value, direction } = sampleVector(lat, lonNormalized);
	return { value, direction };
};

/**
 * Outline of the grid cell under a point as a closed `[lon, lat]` ring: the
 * cell of the node nearest-neighbour sampling reads there, in the layer
 * `getValueFromLatLong` takes its value from (a composite's finest layer with
 * data at the point). Undefined where there is no data; `zoom` as in
 * `getValueFromLatLong`.
 */
export const getCellFromLatLong = async (
	lat: number,
	lon: number,
	omUrl: string,
	zoom?: number
): Promise<Array<[number, number]> | undefined> => {
	const lookup = await lookupSamplers(omUrl, zoom);
	const normalized = normalizeLon(lon);
	const cell = lookup?.samplers.sampleCell(lat, normalized);
	// Sampled on the normalized longitude, drawn on the caller's world copy: a
	// click east of the antimeridian can come in as e.g. lon 181
	const shift = lon - normalized;
	return shift === 0 ? cell : cell?.map(([cellLon, cellLat]) => [cellLon + shift, cellLat]);
};

/**
 * The loaded value array of a URL's state, if any: the identity key of the
 * GPU renderer's texture cache, so hosts can tell RAM residency (values
 * present) from VRAM residency (a texture exists for these values).
 */
export const getStateValues = (omUrl: string): Float32Array | undefined =>
	stateOf(omUrl)?.data?.values ?? undefined;

/** Parse the `interpolation` URL param, falling back to the default on absent or invalid values. */
const resolveInterpolation = (value: string | null): InterpolationMethod => {
	if (value && VALID_INTERPOLATIONS.includes(value as InterpolationMethod)) {
		return value as InterpolationMethod;
	}
	return DEFAULT_INTERPOLATION;
};

/** Bytes of the data a state keeps loaded. */
const stateBytes = (state: OmUrlState): number =>
	(state.data?.values?.byteLength ?? 0) + (state.data?.directions?.byteLength ?? 0);

/**
 * Evicts old state entries.
 * Since Map maintains insertion order and we re-insert on access,
 * the oldest entries are always at the front - no sorting needed.
 */
const evictStaleStates = (
	stateByKey: Map<string, OmUrlState>,
	currentKey: string | undefined,
	maxStatesWithData: number,
	maxStateBytes?: number
): void => {
	// With a memory budget the count is only what always stays: beyond it the
	// oldest states go while the data does not fit, and idle ones are kept.
	if (maxStateBytes !== undefined) {
		let bytes = 0;
		for (const state of stateByKey.values()) bytes += stateBytes(state);
		for (const [key, state] of stateByKey) {
			if (stateByKey.size <= maxStatesWithData || bytes <= maxStateBytes) break;
			if (key === currentKey) continue;
			stateByKey.delete(key);
			bytes -= stateBytes(state);
		}
		return;
	}

	const now = Date.now();

	// Iterate from oldest to newest (Map iteration order)
	for (const [key, state] of stateByKey) {
		// Stop if we're under the limit and remaining entries aren't stale
		if (stateByKey.size <= maxStatesWithData) {
			const age = now - state.lastAccess;
			if (age <= STALE_THRESHOLD_MS) break; // Remaining entries are newer
		}

		if (key === currentKey) continue;

		const age = now - state.lastAccess;
		const isStale = age > STALE_THRESHOLD_MS;
		const exceedsMax = stateByKey.size > maxStatesWithData;

		if (isStale || exceedsMax) {
			stateByKey.delete(key);
		} else {
			break; // All remaining entries are newer, stop iterating
		}
	}
};

/**
 * Moves an entry to the end of the map (most recently used position).
 * This maintains LRU order without sorting.
 */
const touchState = (stateByKey: Map<string, OmUrlState>, key: string, state: OmUrlState): void => {
	state.lastAccess = Date.now();
	// Delete and re-insert to move to end (most recent)
	stateByKey.delete(key);
	stateByKey.set(key, state);
};
