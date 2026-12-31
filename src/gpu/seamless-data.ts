/**
 * Seamless composite data access for the GPU layer.
 *
 * Mirrors the layer selection of the protocol's `resolveLayers` (minZoom
 * gate, viewport gate, maxForecastHours gate, seamless→concrete URL
 * substitution) but loads into per-layer entries the render loop can draw as
 * one multi-layer GPU pass. Data goes through the same protocol state as the
 * CPU path, so both share fetches and in-memory copies.
 */
import { resolveConcreteDomain } from '../domain-helpers';
import { GridFactory } from '../grids/index';
import type { LatBandGrid } from '../grids/latband/latband';
import {
	DEFAULT_MAX_STATES_WITH_DATA,
	ensureData,
	getOrCreateState,
	getProtocolInstance
} from '../om-protocol-state';
import { boundsIntersect } from '../utils/bounds';
import { parseLeadTimeHours, replaceUrlDomain } from '../utils/parse-url';

import { computeGridUniforms, thinnedUniforms } from './grid-uniforms';
import type { GpuGridUniforms } from './grid-uniforms';

import type {
	Bounds,
	Data,
	DataIdentityOptions,
	DimensionRange,
	Domain,
	OmProtocolSettings,
	ParsedRequest,
	SeamlessDomain,
	SeamlessLayer
} from '../types';

export interface GpuSeamlessLayerData {
	domain: Domain;
	values: Float32Array;
	/** The full protocol data (incl. directions for wind) and its read ranges. */
	data: Data;
	ranges: DimensionRange[];
	/** Concrete URL-state key, labelling the texture for residency queries. */
	stateKey: string;
	scaleFactor?: number;
	gridUniforms: GpuGridUniforms;
	/** Origin of the uncropped grid, anchoring the downsampled contour blocks. */
	fullOrigin?: [number, number];
	/** A native ICON grid, drawn as its mesh (gridKind 'latband'). */
	latband?: LatBandGrid;
}

/** The sub-layers active for a zoom level (finest-first, minZoom gate). */
export const activeSeamlessLayers = (domain: SeamlessDomain, zoom: number): SeamlessLayer[] =>
	domain.layers.filter((layer) => layer.minZoom <= zoom);

/**
 * True when this (non-global) layer cannot contribute: outside the viewport or
 * past its forecast horizon. Mirrors the gates of `selectSeamlessLayers`.
 */
const isLayerGated = (
	layerDef: SeamlessLayer,
	isGlobal: boolean,
	concreteBaseUrl: string,
	domainBounds: Bounds,
	viewportBounds: Bounds | undefined
): boolean => {
	if (isGlobal) return false;
	if (viewportBounds && !boundsIntersect(domainBounds, viewportBounds)) return true;
	if (layerDef.maxForecastHours !== undefined) {
		const leadTime = parseLeadTimeHours(concreteBaseUrl);
		if (leadTime !== undefined && leadTime > layerDef.maxForecastHours) return true;
	}
	return false;
};

/**
 * Loads one seamless sub-layer through the shared protocol state. Returns null
 * when the layer is gated, unresolvable or fails to load (the caller falls
 * through to the next coarser layer, like the CPU path). An abort is not a
 * failed layer and propagates, so a cancelled prepare neither skips the
 * layer nor keeps fetching it.
 */
export const loadSeamlessLayer = async (
	request: ParsedRequest,
	seamlessDomain: SeamlessDomain,
	layerDef: SeamlessLayer,
	isGlobal: boolean,
	settings: OmProtocolSettings,
	activeLayerCount: number,
	signal?: AbortSignal,
	/** Require the exact current crop (see getOrCreateState) — used when
	 *  re-resolving the outgoing composite for a temporal morph. */
	exactCrop = false,
	/** See DataIdentityOptions.stride. */
	stride?: number
): Promise<GpuSeamlessLayerData | null> => {
	const concreteDomain = resolveConcreteDomain(layerDef.domainValue, settings.domainOptions);
	if (!concreteDomain) {
		console.warn(`[seamless] Domain not found: ${layerDef.domainValue}`);
		return null;
	}

	// Known without the grid's geometry: a gated native layer never fetches its file
	const domainBounds = GridFactory.bounds(concreteDomain.grid);
	// The same URL and state-key substitution as the protocol's `resolveLayers`,
	// so a sub-layer's state is shared with the CPU tiles for it.
	const concreteBaseUrl = replaceUrlDomain(
		request.baseUrl,
		seamlessDomain.value,
		concreteDomain.value
	);
	if (isLayerGated(layerDef, isGlobal, concreteBaseUrl, domainBounds, request.dataOptions.bounds)) {
		return null;
	}

	const concreteKey = replaceUrlDomain(
		request.fileAndVariableKey,
		seamlessDomain.value,
		concreteDomain.value
	);
	const concreteDataOptions: DataIdentityOptions = {
		domain: concreteDomain,
		variable: request.dataOptions.variable,
		bounds: request.dataOptions.bounds,
		// A rate's rule divides by the file's time step, which only the host
		// knows (the om URL's delta_time_hours): the reader rejects the read
		// without it, so the sub-layer inherits it from the composite request
		deltaTimeHours: request.dataOptions.deltaTimeHours,
		stride
	};

	const instance = getProtocolInstance(settings);

	// `maxStatesWithData` counts states, but callers size it in variables. A
	// composite needs one state per sub-layer for a single variable, so the
	// cap is scaled by the layer count like the protocol's own: otherwise a
	// composite would keep a fraction of the timesteps a plain domain keeps,
	// down to its finest layers evicting the coarser ones of the same request.
	const state = getOrCreateState(
		instance.stateByKey,
		concreteKey,
		concreteDataOptions,
		concreteBaseUrl,
		(settings.maxStatesWithData ?? DEFAULT_MAX_STATES_WITH_DATA) * activeLayerCount,
		exactCrop,
		settings.maxStateBytes
	);

	try {
		const [data] = await Promise.all([
			ensureData(state, instance.omFileReader, settings.postReadCallback, signal),
			GridFactory.preload(concreteDomain.grid)
		]);
		const values = data.values;
		if (!values) return null;

		const gridUniforms = computeGridUniforms(concreteDomain.grid, state.ranges);
		const lattice = gridUniforms.gridKind !== 'gaussian' && gridUniforms.gridKind !== 'latband';
		const fullUniforms = lattice ? computeGridUniforms(concreteDomain.grid, null) : undefined;
		return {
			domain: concreteDomain,
			values,
			data,
			ranges: state.ranges,
			stateKey: concreteKey,
			scaleFactor: data.scaleFactor,
			gridUniforms: stride ? thinnedUniforms(gridUniforms, state.ranges, stride) : gridUniforms,
			fullOrigin: fullUniforms ? [fullUniforms.originX, fullUniforms.originY] : undefined,
			latband:
				concreteDomain.grid.type === 'latband'
					? (GridFactory.create(concreteDomain.grid, null) as LatBandGrid)
					: undefined
		};
	} catch (error) {
		if (error instanceof Error && error.name === 'AbortError') throw error;
		return null;
	}
};
