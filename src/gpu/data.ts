/**
 * Data access for the GPU paths. Deliberately reuses the om protocol's
 * URL grammar, state cache and file reader (om-protocol-state.ts), so a GPU
 * layer and the CPU tile protocol pointed at the same om:// URL share one
 * fetch and one in-memory copy of the variable data.
 */
import { isSeamlessDomain } from '../domain-helpers';
import { GridFactory } from '../grids/index';
import { defaultOmProtocolSettings } from '../om-protocol';
import { ensureData, getOrCreateState, getProtocolInstance } from '../om-protocol-state';
import { parseRequest } from '../utils/parse-request';
import { normalizeUrl } from '../utils/parse-url';

import type {
	Bounds,
	Data,
	DimensionRange,
	Domain,
	OmProtocolSettings,
	ParsedRequest
} from '../types';

export interface LoadedOmData {
	request: ParsedRequest;
	domain: Domain;
	data: Data;
	ranges: DimensionRange[];
	/**
	 * The view the data was read for, which can be a larger one than the
	 * request's (see getOrCreateState); undefined for the whole grid.
	 */
	bounds: Bounds | undefined;
}

/**
 * Resolves an om:// URL (meta-JSON forms included) and loads the variable data
 * through the shared protocol state.
 */
export const loadOmUrl = async (
	omUrl: string,
	settings: OmProtocolSettings = defaultOmProtocolSettings,
	signal?: AbortSignal,
	/** Require the exact current crop (see getOrCreateState) — used when
	 *  re-resolving the outgoing frame for a temporal morph. */
	exactCrop = false,
	/** See DataIdentityOptions.stride. */
	stride?: number
): Promise<LoadedOmData> => {
	const url = await normalizeUrl(omUrl, settings.domainOptions);
	const request = parseRequest(url, settings);

	if (isSeamlessDomain(request.dataOptions.domain)) {
		// Seamless composites load per sub-layer; see seamless-data.ts.
		throw new Error('gpu: seamless domains load through loadSeamlessLayer');
	}

	// A file-backed grid (native ICON) fetches its cell index before the GPU
	// layer can build it (uniforms, arrow sampler, bounds).
	await GridFactory.preload(request.dataOptions.domain.grid);
	const instance = getProtocolInstance(settings);
	const state = getOrCreateState(
		instance.stateByKey,
		request.fileAndVariableKey,
		{ ...request.dataOptions, stride },
		request.baseUrl,
		settings.maxStatesWithData,
		exactCrop,
		settings.maxStateBytes
	);
	const data = await ensureData(state, instance.omFileReader, settings.postReadCallback, signal);

	return {
		request,
		domain: request.dataOptions.domain as Domain,
		data,
		ranges: state.ranges,
		bounds: state.dataOptions.bounds
	};
};
