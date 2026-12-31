/**
 * A MapLibre custom layer that renders the weather field directly in
 * the map's WebGL2 context — no tiles, no worker round-trips, no bitmaps.
 *
 * The grid values live in float textures; every frame a fragment shader maps
 * each screen pixel (mercator -> lat/lon -> grid projection -> interpolation
 * -> colour LUT). Consequences:
 *
 * - restyling (colour scale, interpolation, opacity) is just a uniform/LUT
 *   change followed by a repaint — nothing is re-rendered tile by tile;
 * - a timestep change swaps a texture and can blend the *data values* of the
 *   two timesteps in-shader (true temporal interpolation, not an alpha fade);
 * - zooming/panning never shows resampled stale tiles;
 * - a seamless composite renders as one multi-layer pass; at every pixel the
 *   finest sub-domain with data wins, like in the CPU worker;
 * - wind arrows (`setArrows`) draw as an instanced overlay pass in the same
 *   layer, sampled on the CPU with the exact tile-worker samplers and morphed
 *   in-shader together with the raster blend.
 *
 * Data loading reuses the om protocol's URL grammar and state cache, so the
 * layer accepts the same om:// URLs as the CPU raster path. Call `setUrl`
 * again (same URL is fine) after significant viewport changes so viewport-
 * cropped data and seamless viewport gates can follow the map.
 *
 * `prepareUrl` splits the load from the visual swap: it resolves to a commit
 * callback once the data is ready, so a host showing several layers can load
 * them all first and commit them in the same frame (synchronised animation).
 * `setUrl` is prepare + immediate commit.
 */
import { isSeamlessDomain } from '../domain-helpers';
import { GridFactory } from '../grids/index';
import type { LatBandGrid } from '../grids/latband/latband';
import { defaultOmProtocolSettings } from '../om-protocol';
import { boundsIncluded } from '../utils/bounds';
import { createClippingTester, resolveClippingOptions } from '../utils/clipping';
import type { ResolvedClippingOptions } from '../utils/clipping';
import { gridCellDegrees } from '../utils/contours';
import { halfQuantum as computeHalfQuantum, lat2tile } from '../utils/math';
import { parseRequest } from '../utils/parse-request';
import { normalizeUrl, parseUrlComponents } from '../utils/parse-url';
import { createSamplers } from '../utils/samplers';
import type {
	CustomLayerInterface,
	CustomRenderMethodInput,
	Map as MapLibreMap
} from 'maplibre-gl';

import { buildArrowAnchors, buildArrowInstances } from './arrows';
import type { ArrowAnchors, ArrowSampler, GpuArrowConfig } from './arrows';
import { BlendClock } from './blend-clock';
import { CompositeTarget } from './composite-target';
import { ContourField } from './contour-field';
import { type LoadedOmData, loadOmUrl } from './data';
import { downsampleVectorGrid } from './downsample';
import { computeGridUniforms, thinnedUniforms } from './grid-uniforms';
import type { GpuGridUniforms } from './grid-uniforms';
import { LatBandLattice, latbandLattice, latticeStep } from './latband-lattice';
import { latbandRanges } from './latband-mesh';
import type { LatBandMeshDraw } from './latband-mesh';
import { ParticleSystem, ZOOM_SPEED_FROM } from './particles';
import type { GpuParticleConfig, ParticleFieldLayer } from './particles';
import { WeatherGpuRenderer } from './renderer';
import type {
	ArrowInstances,
	GpuContourDraw,
	GpuContourStyle,
	GpuDrawOptions,
	GpuLayerDraw
} from './renderer';
import { activeSeamlessLayers, loadSeamlessLayer } from './seamless-data';
import type { GpuSeamlessLayerData } from './seamless-data';
import { latbandSmooth } from './shader-source';
import { SurfaceTarget } from './surface-target';
import { TerrainElevationBuilder } from './terrain-elevation';
import type { GpuElevationMap, TerrainSource } from './terrain-elevation';

import type {
	Bounds,
	ClippingOptions,
	Domain,
	GridData,
	InterpolationMethod,
	LayerRenderData,
	OmProtocolSettings,
	ParsedRequest,
	RenderableColorScale,
	SeamlessDomain,
	SeamlessLayer
} from '../types';

// The centre spacing in screen pixels from which a native ICON grid's smooth
// methods draw their cubic patch. Below it the patch is smaller than the
// pixels that would show it, and linear costs a third of the lookups.
const MESH_SMOOTH_MIN_CELL_PX = 2;

// A native ICON grid's mesh draws every polygon in view, 18 vertices each
// pulled from textures: zoomed out to a whole grid that is millions of
// vertices in every frame, more than a phone can carry. Such a view draws
// the field from a lattice of the grid instead (latband-lattice.ts), as a
// regular grid, which costs a few lookups per pixel at any zoom. The lattice
// gets this many nodes at most: as fine as the cells for the limited-area
// grids, four fifths as fine for the global one, whose field on it is then
// as large as its cell array.
const DRAW_LATTICE_MAX_NODES = 3_000_000;
// The node spacing in screen pixels up to which the lattice draws. Up to
// here the two pictures hardly differ, and beyond it a phone's screen holds
// about half a million vertices of the mesh.
const DRAW_LATTICE_MAX_STEP_PX = 2.5;

// The wind of an advected blend is kept at every n-th point of both axes. It
// turns over far longer distances than the points of a grid are apart, so the
// drift ends a fraction of a cell from where the full wind takes it. The full
// winds would take twice the memory of the fields they carry: a day of cloud
// at three heights would not fit the budgets, and a loop over it would read,
// convert and upload every timestep again each time around.
const WIND_STRIDE = 4;

/** WIND_STRIDE for a grid with two axes; the points of the others lie in one long row. */
const windStride = ({ gridKind }: GpuGridUniforms): number | undefined =>
	gridKind === 'regular' || gridKind === 'projected' ? WIND_STRIDE : undefined;

export interface WeatherGpuLayerOptions {
	id?: string;
	settings?: OmProtocolSettings;
	/** Layer opacity 0..1. @default 1 */
	opacity?: number;
	/**
	 * Duration of the in-shader temporal value blend when the URL changes to a
	 * new timestep on the same grid. 0 disables blending. @default 250
	 */
	fadeMs?: number;
	/**
	 * Most frames per second the layer asks for while it blends or dissolves.
	 * Every one of them is a redraw of the whole map, the basemap included,
	 * so on a device that is busy drawing them a lower rate (30) costs half
	 * as much for a blend that looks the same: weather moves by less than a
	 * pixel between two frames. 0 lifts the limit as well.
	 * @default undefined (every frame of the display)
	 */
	maxBlendFps?: number;
	/** Draw the colour-mapped raster field. Disable for an arrows-only layer. @default true */
	drawRaster?: boolean;
	/**
	 * Byte budget (in MB) for cached value textures in VRAM. A texture is
	 * reused while its data array stays loaded (the protocol state cache) and
	 * freed once the array is collected; the budget caps the total.
	 * @default 256
	 */
	textureCacheMb?: number;
	/**
	 * Called once when the layer cannot draw on this GPU (shader compile/link
	 * failure, a grid too large for MAX_TEXTURE_SIZE even when packed, VRAM
	 * exhausted); the layer stays blank from then on. Runs after the current
	 * render pass, so the handler may remove the layer or switch renderers.
	 */
	onFatalError?: (error: Error) => void;
}

interface RenderStyle {
	interpolation: InterpolationMethod;
	colorScale: RenderableColorScale;
	colorBlend: boolean;
	clipBounds?: Bounds;
	/** Resolved clipping of the request; polygons render via the GPU clip mask. */
	clipping?: ResolvedClippingOptions;
	/** Lazily built polygon tester for the arrow anchors (null = none needed). */
	clipTester?: ((lon: number, lat: number) => boolean) | null;
}

/** The wind the temporal blend carries a field along (setAdvection), on its own grid. */
interface DriftWind {
	speed: Float32Array;
	direction: Float32Array;
	gridUniforms: GpuGridUniforms;
}

interface PlainFrame extends RenderStyle {
	values: Float32Array;
	/** Wind directions of the data, for the particle pass's u/v derivation. */
	directions?: Float32Array;
	gridUniforms: GpuGridUniforms;
	/**
	 * A native ICON grid (gridKind 'latband'), drawn as its mesh, or zoomed out
	 * from its lattice (latbandDrawLattice).
	 */
	latband?: LatBandGrid;
	/** Identity of the grid geometry; temporal blending requires equal signatures. */
	gridSignature: string;
	halfQuantum: number;
	advect?: DriftWind;
	/** Valid time of the timestep (UTC ms), where the URL names one. */
	timeMs?: number;
	/** Wind sampler for the arrow pass; only set when the data has directions. */
	sampler?: ArrowSampler;
	/** URL-state key, labelling the texture for residency queries. */
	stateKey: string;
	/** Width of the grid's cells (gridCellDegrees): how the contour lattice samples it. */
	cellDegrees: number;
	/** Domain + variable identity, for the particle reseed on data switches. */
	dataKey: string;
	/** Full domain extent (lon/lat), for the particle budget of limited-area
	 *  domains zoomed far out. */
	domainBounds?: Bounds;
	/** The crop the data was loaded for, for the particle churn on expansion. */
	cropBounds?: Bounds;
	/** Contour levels of the request (a single entry means a step interval). */
	intervals: number[];
	/** Normalized om:// URL of this frame, for re-resolving on a new crop. */
	url: string;
	/** Full-grid origin of regular grids, anchoring the downsampled contours. */
	fullOrigin?: [number, number];
}

interface SeamlessEntry {
	status: 'loading' | 'loaded' | 'skipped';
	data?: GpuSeamlessLayerData;
	wind?: DriftWind;
	/** First timestep of a held pair, on the grid geometry of `data`. */
	from?: GpuSeamlessLayerData;
}

interface SeamlessFrame extends RenderStyle {
	domain: SeamlessDomain;
	request: ParsedRequest;
	/** Per sub-domain load state, keyed by the layer's domainValue. */
	entries: Map<string, SeamlessEntry>;
	/**
	 * First timestep of a pair held by setUrlPair, and the factor it was
	 * requested at. Every sub-layer then loads both timesteps, also the ones
	 * a later zoom brings in, and keeps the first on its entry.
	 */
	from?: { request: ParsedRequest; factor: number; timeMs?: number };
	/** The same request for each wind variable of the advected blend, best first. */
	windRequests: ParsedRequest[];
	/** Valid time of the timestep (UTC ms), where the URL names one. */
	timeMs?: number;
	/** Blended wind sampler over the currently drawn sub-layers. */
	sampler?: ArrowSampler;
	/** The same over their first timesteps, for a held pair. */
	fromSampler?: ArrowSampler;
	samplerKey?: string;
	/** Contour levels of the request (a single entry means a step interval). */
	intervals: number[];
}

/**
 * One renderer per GL context, shared by every WeatherGpuLayer on the map:
 * programs, LUTs and value textures dedupe across layers (a raster slot and an
 * arrow slot of the same source reuse one texture), and the VRAM budget is a
 * single global figure instead of one per layer.
 */
const sharedRenderers = new Map<
	WebGL2RenderingContext,
	{ renderer: WeatherGpuRenderer; refs: number }
>();

/**
 * Identity of a grid's geometry (origin, spacing, size, projection, wrap);
 * the derived mercator quad is left out. Equal keys mean value arrays can be
 * blended texel for texel.
 */
const geometryKey = (g: GpuGridUniforms): string => JSON.stringify({ ...g, quad: undefined });

const isAbortError = (error: unknown): boolean =>
	error instanceof Error && error.name === 'AbortError';

const throwIfAborted = (signal: AbortSignal | undefined): void => {
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
};

/**
 * Whether two reads of a composite's sub-layer hold the same data: the same
 * array, or the same file and variable read again on the same geometry. That
 * is a native ICON grid after the view moved: its array keeps its length
 * whatever cells a view reads, so the geometry does not tell the two apart.
 */
const sameLayerData = (old: GpuSeamlessLayerData, next: GpuSeamlessLayerData): boolean =>
	old.values === next.values ||
	(old.stateKey === next.stateKey &&
		geometryKey(old.gridUniforms) === geometryKey(next.gridUniforms));

/**
 * The clip box's longitudes as an interval of the unwrapped viewport's
 * mercator x, in the world copy where the two overlap most; a box with west
 * past east continues across the antimeridian. Undefined when disjoint.
 */
const clipLonRange = (
	west: number,
	east: number,
	minX: number,
	maxX: number
): [number, number] | undefined => {
	const x0 = (west + 180) / 360;
	let x1 = (east + 180) / 360;
	if (x1 < x0) x1 += 1;
	let best: [number, number] | undefined;
	for (let world = Math.floor(minX - x1); world <= Math.ceil(maxX - x0); world++) {
		const lo = Math.max(minX, x0 + world);
		const hi = Math.min(maxX, x1 + world);
		if (hi > lo && (!best || hi - lo > best[1] - best[0])) best = [lo, hi];
	}
	return best;
};

const acquireSharedRenderer = (
	gl: WebGL2RenderingContext,
	textureCacheMb?: number
): WeatherGpuRenderer => {
	let entry = sharedRenderers.get(gl);
	if (!entry) {
		entry = { renderer: new WeatherGpuRenderer(gl, { textureCacheMb }), refs: 0 };
		sharedRenderers.set(gl, entry);
	} else if (textureCacheMb !== undefined) {
		entry.renderer.setTextureBudget(textureCacheMb);
	}
	entry.refs++;
	return entry.renderer;
};

const releaseSharedRenderer = (gl: WebGL2RenderingContext): void => {
	const entry = sharedRenderers.get(gl);
	if (!entry) return;
	entry.refs--;
	if (entry.refs <= 0) {
		entry.renderer.dispose();
		sharedRenderers.delete(gl);
	}
};

/** How much sooner than its interval a limited blend asks for its next frame (requestBlendFrame). */
const BLEND_FRAME_SLACK_MS = 2;

export class WeatherGpuLayer implements CustomLayerInterface {
	id: string;
	type = 'custom' as const;
	renderingMode = '2d' as const;

	private settings: OmProtocolSettings;
	private opacity: number;
	private fadeMs: number;
	private drawRaster: boolean;
	private textureCacheMb: number | undefined;

	private map: MapLibreMap | undefined;
	private renderer: WeatherGpuRenderer | undefined;
	private rendererGl: WebGL2RenderingContext | undefined;
	private arrowInstances: ArrowInstances | undefined;
	private onFatalError: ((error: Error) => void) | undefined;
	/** A draw failed for good (see WeatherGpuLayerOptions.onFatalError). */
	private failed = false;

	private current: PlainFrame | undefined;
	private previous:
		| (Pick<PlainFrame, 'values' | 'gridUniforms' | 'timeMs'> & {
				/** The frame these values are of, where its wind can carry the blend. */
				windOf?: PlainFrame;
		  })
		| undefined;
	/** Wind variables for the advected temporal blend, tried in order (setAdvection). */
	private advectVariables: string[] = [];
	/** Share of the wind's way the blend carries a field along (setAdvection). */
	private advectShare = 1;
	/** `domain|variable` of the winds a domain turned out not to have. */
	private advectUnavailable = new Set<string>();
	private blend = new BlendClock();
	/** Time between two frames of a blend, 0 for every frame of the display (setMaxBlendFps). */
	private blendFrameMs = 0;
	private blendFrameTimer: ReturnType<typeof setTimeout> | undefined;
	/**
	 * Blend factor of a pair held by setUrlPair (0 = first URL, 1 = second).
	 * While set it replaces the fade timer and `previous` stays loaded;
	 * undefined = timed blends.
	 */
	private heldMix: number | undefined;

	private seamless: SeamlessFrame | undefined;
	/**
	 * Replacement seamless frame still loading. The old frame keeps rendering
	 * until the new one has all zoom-active sub-layers resolved, then they swap
	 * atomically — otherwise every refresh would flash global-only (or nothing)
	 * while the finer layers reload.
	 */
	private pendingSeamless: SeamlessFrame | undefined;
	/**
	 * Previous-timestep values per sub-domain: when a seamless commit replaces a
	 * compatible composite (same domain/variable/grids), both composites blend
	 * temporally in-shader like the single-layer path.
	 */
	private seamlessPrev: Map<string, { values: Float32Array; nx: number; ny: number }> | undefined;
	/** Valid time of what `seamlessPrev` holds, for the advected blend. */
	private seamlessPrevTimeMs: number | undefined;
	/** The winds of the sub-layers `seamlessPrev` holds. */
	private seamlessPrevWind = new Map<string, DriftWind>();
	/**
	 * Per sub-domain reveal factor 0..1: a finer sub-layer joining the drawn
	 * composite (lazy load finishing, zoom entering its range) ramps up and
	 * morphs out of the coarser field; one leaving ramps down and morphs back —
	 * instead of the resolution popping. The composite identity resets the map
	 * (a domain/variable switch dissolves as a whole and must not also morph).
	 */
	private seamlessReveal = new Map<string, number>();
	private seamlessRevealKey: string | undefined;
	private seamlessRevealTime = 0;
	private static readonly SEAMLESS_REVEAL_MS = 500;
	/**
	 * The replaced visual when a commit cannot value-morph (variable or domain
	 * switch): it keeps rendering underneath while the new one dissolves in on
	 * top, with the FrameManager's opacity compensation so the combined
	 * coverage never dips or over-darkens.
	 */
	private outgoing: { plain?: PlainFrame; seamless?: SeamlessFrame } | undefined;
	private crossfade = new BlendClock();

	private arrows: GpuArrowConfig | undefined;
	private contours: GpuContourStyle | undefined;
	private particles: GpuParticleConfig | undefined;
	private particleSystem: ParticleSystem | undefined;
	/** Composites the map's terrain tiles into the elevation map (3D terrain). */
	private elevationBuilder: TerrainElevationBuilder | undefined;
	/** Offscreen target making the draped layer a solid surface (3D terrain). */
	private surface: SurfaceTarget | undefined;
	/** Offscreen target of a composite drawn layer by layer (native ICON meshes). */
	private layerwise: CompositeTarget | undefined;
	private contourField: ContourField | undefined;
	/** Native ICON grids whose particle lattice this layer repaints for once built. */
	private latticeWaits = new WeakSet<Promise<LatBandLattice>>();
	/** Last particle-update timestamp; 0 restarts the step clock. */
	private particleLastTime = 0;
	/** Resumes the particle animation, which pauses while the page has no focus. */
	private onFocus = (): void => {
		if (this.particles) this.map?.triggerRepaint();
	};
	/** Identity of the field the particles advect through (seamless sub-layer
	 *  set); a change reseeds the population. undefined = nothing drawn yet. */
	private particleDataKey: string | undefined;
	/** Previous-timestep wind of a blendable commit, for the particle morph. */
	private particlePrev: { values: Float32Array; directions: Float32Array } | undefined;
	/** Sampler of the outgoing frame, for rebuilding instances mid-blend. */
	private arrowPrevSampler: ArrowSampler | undefined;
	/** Bumped whenever the arrow data changes; part of the instance identity. */
	private arrowGeneration = 0;
	private arrowInstanceKey = '';
	/** Last anchor lattice, reused while the view/lattice identity holds. */
	private arrowAnchors: ArrowAnchors | undefined;
	/** Tester the cached lattice was filtered with (identity check only). */
	private arrowAnchorTester: ((lon: number, lat: number) => boolean) | null | undefined;

	/** Guards against out-of-order setUrl loads; only the latest wins. */
	private loadSequence = 0;

	constructor(options: WeatherGpuLayerOptions = {}) {
		this.id = options.id ?? 'weather-gpu-layer';
		this.settings = options.settings ?? defaultOmProtocolSettings;
		this.opacity = options.opacity ?? 1;
		this.fadeMs = options.fadeMs ?? 250;
		this.setMaxBlendFps(options.maxBlendFps);
		this.drawRaster = options.drawRaster ?? true;
		this.textureCacheMb = options.textureCacheMb;
		this.onFatalError = options.onFatalError;
	}

	/** VRAM used/budgeted by this layer's cached value textures. */
	getMemoryUsage(): { bytes: number; budgetBytes: number; textures: number } {
		return this.renderer?.getMemoryUsage() ?? { bytes: 0, budgetBytes: 0, textures: 0 };
	}

	/** True when a texture for this URL's data is resident in VRAM. */
	hasTextureForUrl(omUrl: string): boolean {
		if (!this.renderer) return false;
		try {
			const url = omUrl.startsWith('om://') ? omUrl : 'om://' + omUrl;
			return this.renderer.hasTextureForLabel(parseUrlComponents(url).fileAndVariableKey);
		} catch {
			return false;
		}
	}

	/**
	 * Change the temporal blend duration at runtime — an animation loop sets it
	 * to its frame interval so consecutive timesteps morph back to back. It
	 * applies from the next blend on: one in flight keeps the duration it
	 * started with.
	 */
	setFadeMs(fadeMs: number): void {
		this.fadeMs = fadeMs;
	}

	/** Change the frame rate of blends at runtime (see `maxBlendFps`); undefined or 0 lifts the limit. */
	setMaxBlendFps(fps: number | undefined): void {
		this.blendFrameMs = fps !== undefined && fps > 0 ? 1000 / fps : 0;
	}

	/**
	 * Ask for the next frame of a blend or dissolve in flight: the next one of
	 * the display, or the next one the frame rate limit allows.
	 */
	private requestBlendFrame(): void {
		if (this.blendFrameMs <= 0) {
			this.map?.triggerRepaint();
			return;
		}
		if (this.blendFrameTimer !== undefined) return;
		// Counted from the frame being drawn, less a little: the display takes
		// the request at its next refresh, and one that arrives a moment after
		// a refresh would wait for a whole further one. Layers drawn in the
		// same frame ask at the same moment, so they share their frames.
		this.blendFrameTimer = setTimeout(() => {
			this.blendFrameTimer = undefined;
			this.map?.triggerRepaint();
		}, this.blendFrameMs - BLEND_FRAME_SLACK_MS);
	}

	/**
	 * Replace the protocol settings (colour scales, clipping, …) at runtime.
	 * Hosts keep these in a store the CPU protocol reads live per request; the
	 * GPU layer must follow the same object or it parses against stale options.
	 * Takes effect on the next prepareUrl/setUrl.
	 */
	setSettings(settings: OmProtocolSettings): void {
		this.settings = settings;
	}

	/**
	 * Restyle the clipping of what is already on screen, without reloading any
	 * data: the polygons re-rasterise into a fresh clip mask, the arrow lattice
	 * re-filters, and the next frame draws with the new outline. This is the
	 * live path for interactive polygon draws/drags — the host still updates
	 * its settings (and re-issues the URL) when the edit is finished, so the
	 * data crop catches up then.
	 *
	 * Note the crop caveat: the on-screen data was loaded for the previous
	 * clipping's bounds, so regions a drag exposes beyond that crop stay empty
	 * until the finishing reload.
	 *
	 * `maskMaxPx` caps the clip-mask resolution: interactive previews pass a
	 * lower cap so each restyle re-rasterises and uploads a fraction of the
	 * full-quality mask the finishing reload will build.
	 */
	setClipping(options: ClippingOptions, maskMaxPx?: number): void {
		const resolved = resolveClippingOptions(options);
		if (resolved && maskMaxPx !== undefined) resolved.maskMaxPx = maskMaxPx;
		const apply = (frame: RenderStyle | undefined): void => {
			if (!frame) return;
			frame.clipping = resolved;
			frame.clipBounds = resolved?.bounds;
			frame.clipTester = undefined;
		};
		apply(this.current);
		apply(this.seamless);
		apply(this.pendingSeamless);
		this.map?.triggerRepaint();
	}

	/**
	 * Points the layer at an om:// URL (meta-JSON forms like latest.json are
	 * resolved exactly like the tile protocol does). Seamless composite domains
	 * are supported: their sub-layers load lazily per zoom level. Resolves once
	 * the data is loaded and shown; the next frame will draw it.
	 */
	async setUrl(omUrl: string, signal?: AbortSignal): Promise<void> {
		const commit = await this.prepareUrl(omUrl, signal);
		commit?.();
	}

	/**
	 * Loads the URL without showing it. Resolves to a commit callback that
	 * performs the visual swap (or null when a newer load superseded this one);
	 * an aborted signal rejects with an AbortError and leaves nothing behind.
	 * Committing is cheap and synchronous, so several layers can be prepared
	 * concurrently and committed in the same frame. One exception: a seamless
	 * composite prepared while the layer shows nothing draws its sub-layers as
	 * they arrive, so a first load appears progressively instead of waiting
	 * for the whole composite.
	 */
	async prepareUrl(omUrl: string, signal?: AbortSignal): Promise<(() => void) | null> {
		return this.prepare(omUrl, signal);
	}

	/**
	 * Brings the values of a URL onto the GPU without showing them, where the
	 * texture budget has room for them beside what it holds. For a host that
	 * prefetches time steps: they wait as textures, and showing one of them
	 * later takes no upload, and no read or decoding either while the layer
	 * draws from the texture alone (see keptFrameData). Unlike prepareUrl it
	 * leaves a load in flight alone, so it can run beside an animation.
	 *
	 * Resolves true when the texture is there afterwards. False without room,
	 * which tells the host to stop asking, and for what has no texture of its
	 * own to keep: a seamless composite, and a native ICON grid, which draws
	 * from fields derived from its values.
	 */
	async warmUrl(omUrl: string, signal?: AbortSignal): Promise<boolean> {
		const renderer = this.renderer;
		if (!renderer) return false;
		const url = await normalizeUrl(omUrl, this.settings.domainOptions);
		const request = parseRequest(url, this.settings);
		const { domain } = request.dataOptions;
		if (isSeamlessDomain(domain) || domain.grid.type === 'latband') return false;
		if (renderer.hasTextureForLabel(request.fileAndVariableKey)) return true;

		const loaded = await loadOmUrl(omUrl, this.settings, signal);
		const values = loaded.data.values;
		// The layer may have left the map while the data loaded
		if (!values || this.renderer !== renderer) return false;
		const { bytes, budgetBytes } = renderer.getMemoryUsage();
		if (bytes + values.byteLength > budgetBytes) return false;

		const g = computeGridUniforms(loaded.domain.grid, loaded.ranges);
		await renderer.warmValueTexture(values, g.nx, g.ny, request.fileAndVariableKey);
		renderer.keepValueTexture(values, {
			ranges: loaded.ranges,
			bounds: loaded.bounds,
			scaleFactor: loaded.data.scaleFactor
		});
		return true;
	}

	/**
	 * Holds the layer between two timesteps: every pixel shows the data values
	 * of `fromUrl` and `toUrl` mixed by `factor` (0 = `fromUrl`, 1 = `toUrl`)
	 * until the next setUrl/setUrlPair. Both URLs must be the same variable on
	 * the same grid, or on the same seamless composite. Move within the pair
	 * with `setBlendFactor`, and call this again (same URLs are fine) after
	 * significant viewport changes, like `setUrl`.
	 *
	 * The result is a linear blend of two model timesteps, not a forecast of
	 * its own: a moving feature fades between its two positions.
	 */
	async setUrlPair(
		fromUrl: string,
		toUrl: string,
		factor: number,
		signal?: AbortSignal
	): Promise<void> {
		const commit = await this.prepare(toUrl, signal, { fromUrl, factor });
		commit?.();
	}

	/** Moves the pair held by `setUrlPair`: 0 shows its first URL, 1 its second. */
	setBlendFactor(factor: number): void {
		if (this.heldMix === undefined) return;
		this.heldMix = Math.min(1, Math.max(0, factor));
		this.map?.triggerRepaint();
	}

	private async prepare(
		omUrl: string,
		signal?: AbortSignal,
		held?: { fromUrl: string; factor: number }
	): Promise<(() => void) | null> {
		const sequence = ++this.loadSequence;

		const url = await normalizeUrl(omUrl, this.settings.domainOptions);
		const request = parseRequest(url, this.settings);
		if (sequence !== this.loadSequence) return null; // superseded by a newer setUrl

		if (isSeamlessDomain(request.dataOptions.domain)) {
			let from: SeamlessFrame['from'];
			if (held) {
				const fromUrl = await normalizeUrl(held.fromUrl, this.settings.domainOptions);
				if (sequence !== this.loadSequence) return null;
				const fromRequest = parseRequest(fromUrl, this.settings);
				if (
					fromRequest.dataOptions.domain.value !== request.dataOptions.domain.value ||
					fromRequest.dataOptions.variable !== request.dataOptions.variable
				) {
					throw new Error(
						'gpu: setUrlPair needs two timesteps of the same variable on the same grid'
					);
				}
				from = {
					request: fromRequest,
					factor: Math.min(1, Math.max(0, held.factor)),
					timeMs: WeatherGpuLayer.timeOf(fromUrl)
				};
			}
			const renderOptions = request.renderOptions;
			const frame: SeamlessFrame = {
				domain: request.dataOptions.domain,
				request,
				from,
				// Parsed with the frame's own request, so they share its crop
				windRequests: this.advectVariables.map((variable) =>
					parseRequest(url.replace(/([?&])variable=[^&]*/, `$1variable=${variable}`), this.settings)
				),
				timeMs: WeatherGpuLayer.timeOf(url),
				entries: new Map(),
				interpolation: renderOptions.interpolation,
				colorScale: renderOptions.colorScale,
				colorBlend: renderOptions.colorBlend,
				clipBounds: request.clippingOptions?.bounds,
				clipping: request.clippingOptions,
				intervals: renderOptions.intervals
			};
			if (this.seamless || this.current) {
				// Something is already on screen: load the new frame behind it and
				// swap only once every zoom-active sub-layer has resolved.
				this.pendingSeamless = frame;
			} else {
				// Nothing showing yet: render progressively as sub-layers arrive.
				this.seamless = frame;
			}
			let recroppedPrev: Awaited<ReturnType<WeatherGpuLayer['recropSeamlessPrev']>>;
			try {
				// Load the layers active at the current zoom right away; render()
				// keeps them in sync when the zoom changes later.
				await this.ensureSeamlessLoads(frame, this.map?.getZoom() ?? 0, signal);
				if (sequence !== this.loadSequence) return null;
				// A crop change breaks per-sub-layer geometry equality, which would
				// otherwise degrade every pan/zoom-adjacent commit into a crossfade:
				// re-resolve the outgoing composite's sub-layers on the incoming
				// crop (mostly cache-served) so the commit can morph values instead.
				recroppedPrev = await this.recropSeamlessPrev(frame, signal);
				if (sequence !== this.loadSequence) return null;
				throwIfAborted(signal);
			} catch (error) {
				// A cancelled prepare leaves no frame behind: render() would keep
				// loading (and, for a first load, showing) what the host abandoned.
				if (this.seamless === frame) this.seamless = undefined;
				if (this.pendingSeamless === frame) this.pendingSeamless = undefined;
				throw error;
			}
			return () => {
				if (sequence !== this.loadSequence) return;
				const old = this.seamless;
				if (old && this.sameSeamlessData(old, frame)) {
					// Same data re-committed (e.g. a viewport refresh after moveend):
					// keep the in-flight blend state instead of snapping the morph. A
					// held pair still adopts the factor it was requested at.
					this.seamless = frame;
					if (this.pendingSeamless === frame) this.pendingSeamless = undefined;
					this.heldMix = frame.from?.factor;
					this.map?.triggerRepaint();
					return;
				}
				if (frame.from) {
					// Held pair: every sub-layer carries its own first timestep and the
					// factor replaces the fade timer. The neighbouring pair or a re-crop
					// swaps in place; another variable or domain dissolves.
					if (
						old?.domain.value !== frame.domain.value ||
						old.request.dataOptions.variable !== frame.request.dataOptions.variable
					) {
						this.beginCrossfade();
					}
					this.seamlessPrev = undefined;
				} else {
					// A commit landing mid-blend continues from the values on screen,
					// and from the time between the two timesteps they stand for.
					const snapshot = this.seamlessBlendSnapshot(old);
					const fromMs = this.seamlessPrevTimeMs;
					this.seamlessPrevTimeMs =
						snapshot && old && fromMs !== undefined && old.timeMs !== undefined
							? fromMs + (old.timeMs - fromMs) * this.seamlessMix(old)
							: old?.timeMs;
					this.seamlessPrev = this.seamlessPrevOf(old, frame, snapshot, recroppedPrev);
					// Its winds carry the blend where the new ones are not there yet
					this.seamlessPrevWind = new Map();
					for (const [domainValue, { wind }] of old?.entries ?? []) {
						if (wind) this.seamlessPrevWind.set(domainValue, wind);
					}
					if (this.seamlessPrev) {
						this.blend.start(this.fadeMs);
					} else {
						this.beginCrossfade();
					}
				}
				// A held pair gets its own from the first timesteps while drawing.
				this.arrowPrevSampler = this.seamlessPrev ? old?.sampler : undefined;
				this.particlePrev = undefined; // seamless particles sample the target field
				this.current = undefined;
				this.previous = undefined;
				this.heldMix = frame.from?.factor;
				this.seamless = frame;
				if (this.pendingSeamless === frame) this.pendingSeamless = undefined;
				this.arrowGeneration++;
				this.map?.triggerRepaint();
			};
		}

		// A held pair loads both timesteps on the exact current crop: a larger
		// cached crop reused for one of them would break the geometry equality
		// the value blend needs.
		const kept = held ? undefined : this.keptFrameData(request);
		const [loaded, fromLoaded] = kept
			? [kept, undefined]
			: await Promise.all([
					loadOmUrl(omUrl, this.settings, signal, held !== undefined),
					held ? loadOmUrl(held.fromUrl, this.settings, signal, true) : undefined
				]);
		if (sequence !== this.loadSequence) return null;

		const values = loaded.data.values;
		if (!values) {
			throw new Error('gpu: URL resolved to data without scalar values');
		}

		const gridUniforms = computeGridUniforms(loaded.domain.grid, loaded.ranges);
		// A native ICON grid draws its mesh (latband-mesh.ts).
		const loadedGrid = loaded.domain.grid;
		const latband =
			loadedGrid.type === 'latband'
				? (GridFactory.create(loadedGrid, null) as LatBandGrid)
				: undefined;
		// Temporal blending mixes raw data values, so it is only meaningful across
		// timesteps of the *same* variable on the same grid — a variable or domain
		// switch must swap instantly, not morph temperatures into cloud cover.
		const gridSignature = WeatherGpuLayer.frameSignature(
			gridUniforms,
			loaded.request.dataOptions.variable,
			loaded.domain.value
		);
		const renderOptions = loaded.request.renderOptions;

		// First timestep of a held pair: the blend origin until the next commit.
		let from: Pick<PlainFrame, 'values' | 'directions' | 'sampler'> | undefined;
		if (fromLoaded) {
			const fromSignature = WeatherGpuLayer.frameSignature(
				computeGridUniforms(fromLoaded.domain.grid, fromLoaded.ranges),
				fromLoaded.request.dataOptions.variable,
				fromLoaded.domain.value
			);
			if (!fromLoaded.data.values || fromSignature !== gridSignature) {
				throw new Error(
					'gpu: setUrlPair needs two timesteps of the same variable on the same grid'
				);
			}
			from = { values: fromLoaded.data.values, directions: fromLoaded.data.directions };
		}

		// The same per-point sampling the tile worker uses: magnitude with the
		// selected method, direction blended circularly.
		const directions = loaded.data.directions;
		let sampler: ArrowSampler | undefined;
		if (directions) {
			const grid = GridFactory.create(loaded.domain.grid, loaded.ranges);
			const interpolation = renderOptions.interpolation;
			const samplerOf =
				(v: Float32Array, d: Float32Array): ArrowSampler =>
				(lat, lon) => ({
					value: grid.getInterpolatedValue(v, lat, lon, interpolation),
					direction: grid.getLinearInterpolatedDirection(d, lat, lon)
				});
			sampler = samplerOf(values, directions);
			if (from?.directions) from.sampler = samplerOf(from.values, from.directions);
		}

		const frame: PlainFrame = {
			values,
			directions,
			gridUniforms,
			latband,
			gridSignature,
			interpolation: renderOptions.interpolation,
			colorScale: renderOptions.colorScale,
			colorBlend: renderOptions.colorBlend,
			halfQuantum: computeHalfQuantum(loaded.data.scaleFactor),
			timeMs: WeatherGpuLayer.timeOf(url),
			clipBounds: loaded.request.clippingOptions?.bounds,
			clipping: loaded.request.clippingOptions,
			sampler,
			stateKey: loaded.request.fileAndVariableKey,
			dataKey: `${loaded.domain.value}|${loaded.request.dataOptions.variable}`,
			domainBounds: GridFactory.create(loaded.domain.grid, null).getBounds() as Bounds,
			cropBounds: loaded.request.dataOptions.bounds,
			intervals: renderOptions.intervals,
			url,
			fullOrigin: WeatherGpuLayer.fullOriginOf(loaded.domain.grid, gridUniforms),
			cellDegrees: gridCellDegrees(loaded.domain.grid)
		};

		// The wind the blend carries the field along loads beside the frame,
		// not before it: a step in time never waits for it.
		void this.loadFrameWind(frame, url);

		// Warm the value textures so the commit itself never uploads mid-frame;
		// large grids stream in row chunks across frames instead of blocking a
		// mobile main thread with one multi-MB texImage2D.
		if (this.renderer) {
			const g = gridUniforms;
			await this.warmRasterTexture(latband, values, g, frame.stateKey);
			if (sequence !== this.loadSequence) return null;
			// The grid's own values, as read: what a later frame of this data can
			// draw from without them (keptFrameData)
			if (!latband) {
				this.renderer.keepValueTexture(values, {
					ranges: loaded.ranges,
					bounds: loaded.bounds,
					scaleFactor: loaded.data.scaleFactor
				});
			}
			// A mesh that is about to drift takes the field from its lattice too
			if (latband && this.current?.advect) {
				await this.warmRasterTexture(latband, values, g, undefined, true);
				if (sequence !== this.loadSequence) return null;
			}
			if (directions && this.particlesReadDirections(g)) {
				await this.renderer.warmValueTexture(directions, g.nx, g.ny);
				if (sequence !== this.loadSequence) return null;
			}
			if (latband) {
				await this.warmLatbandParticleField(latband, values, directions);
				if (sequence !== this.loadSequence) return null;
			}
			if (from) {
				await this.warmRasterTexture(latband, from.values, g);
				if (sequence !== this.loadSequence) return null;
			}
		}

		// A viewport-crop change cannot blend against the shown frame directly:
		// it lives on different grid geometry. Re-resolve the shown URL — the
		// protocol crops against the *current* viewport, mostly from cache — so
		// the commit can morph values on the new geometry instead of dissolving.
		let recropped: Float32Array | undefined;
		const shown = this.current;
		if (!from && shown && this.fadeMs > 0 && shown.gridSignature !== frame.gridSignature) {
			try {
				// exactCrop: on zoom-in the shown URL's state still holds its old,
				// larger crop and included-bounds reuse would hand that back — the
				// geometry check below then fails and the commit dissolves instead
				// of morphing.
				const prev = await loadOmUrl(shown.url, this.settings, signal, true);
				if (sequence !== this.loadSequence) return null;
				const prevUniforms = computeGridUniforms(prev.domain.grid, prev.ranges);
				const prevSignature = WeatherGpuLayer.frameSignature(
					prevUniforms,
					prev.request.dataOptions.variable,
					prev.domain.value
				);
				if (prevSignature === frame.gridSignature && prev.data.values) {
					recropped = prev.data.values;
					await this.renderer?.warmValueTexture(recropped, prevUniforms.nx, prevUniforms.ny);
					if (sequence !== this.loadSequence) return null;
				}
			} catch (error) {
				if (isAbortError(error)) throw error;
				// Anything else falls back to the dissolve.
			}
		}
		throwIfAborted(signal);

		return () => {
			if (sequence !== this.loadSequence) return;
			// Same variable + grid geometry -> blend the data values of old and new
			// frame in the shader. Anything else swaps instantly.
			if (from) {
				// Held pair: its first timestep is the blend origin and the factor
				// replaces the fade timer. The neighbouring pair or a re-crop swaps
				// in place; another variable or domain dissolves.
				if (this.current?.dataKey !== frame.dataKey) this.beginCrossfade();
				this.previous = {
					values: from.values,
					gridUniforms: frame.gridUniforms,
					timeMs: held && WeatherGpuLayer.timeOf(held.fromUrl)
				};
				this.arrowPrevSampler = from.sampler;
				this.particlePrev = from.directions
					? { values: from.values, directions: from.directions }
					: undefined;
			} else if (
				this.current &&
				this.fadeMs > 0 &&
				this.current.gridSignature === frame.gridSignature
			) {
				// A held pair always morphs on to the committed frame, from its
				// blend on screen, even when that frame is its second timestep.
				if (
					(frame.values === this.current.values || frame.stateKey === this.current.stateKey) &&
					this.heldMix === undefined
				) {
					// Same data re-committed (e.g. a viewport refresh after moveend):
					// keep the in-flight blend state instead of snapping the morph,
					// and still adopt the frame's fresh render options. A native ICON
					// grid reads other cells of the same file for another view into
					// an array of the same shape, which is the same data too: morphing
					// to it would only cost a blend that shows nothing.
					if (frame.values !== this.current.values) this.arrowGeneration++;
					this.seamless = undefined;
					this.pendingSeamless = undefined;
					this.current = frame;
					this.map?.triggerRepaint();
					return;
				}
				// A commit landing mid-blend continues from the values on screen:
				// the half-blended field becomes the new morph origin instead of
				// jumping to the old target first.
				// ... and so does its time: the blend on screen lies between the
				// two timesteps it was made of.
				const snapshot = this.blendSnapshot();
				const from = this.previous?.timeMs;
				const to = this.current.timeMs;
				this.previous = {
					values: snapshot ?? this.current.values,
					gridUniforms: this.current.gridUniforms,
					windOf: this.current,
					timeMs:
						snapshot && from !== undefined && to !== undefined
							? from + (to - from) * this.blendMix()
							: to
				};
				this.arrowPrevSampler = this.current.sampler;
				// Same grid geometry, so the particle pass can morph the wind
				// components from the replaced frame's own arrays.
				this.particlePrev = this.current.directions
					? { values: this.current.values, directions: this.current.directions }
					: undefined;
				this.blend.start(this.fadeMs);
			} else if (this.current && this.fadeMs > 0 && recropped) {
				this.particlePrev = undefined;
				if (recropped === frame.values) {
					// Same field re-cropped (a moveend refresh): swap silently.
					this.previous = undefined;
					this.arrowPrevSampler = undefined;
				} else {
					// Morph from the shown field re-resolved on the new geometry.
					this.previous = {
						values: recropped,
						gridUniforms: frame.gridUniforms,
						timeMs: this.current.timeMs
					};
					this.arrowPrevSampler = this.current.sampler;
					this.blend.start(this.fadeMs);
				}
			} else {
				this.previous = undefined;
				this.arrowPrevSampler = undefined;
				this.particlePrev = undefined;
				this.beginCrossfade();
			}

			this.heldMix = held ? Math.min(1, Math.max(0, held.factor)) : undefined;
			this.seamless = undefined;
			this.pendingSeamless = undefined;
			this.current = frame;
			this.arrowGeneration++;
			this.map?.triggerRepaint();
		};
	}

	/** Origin of the uncropped grid; anchors the downsampled contour blocks. */
	private static fullOriginOf(
		grid: GridData,
		gridUniforms: GpuGridUniforms
	): [number, number] | undefined {
		if (gridUniforms.gridKind === 'gaussian' || gridUniforms.gridKind === 'latband')
			return undefined;
		const full = computeGridUniforms(grid, null);
		return [full.originX, full.originY];
	}

	/** Blend-compatibility identity: grid geometry plus variable and domain. */
	private static frameSignature(
		gridUniforms: GpuGridUniforms,
		variable: unknown,
		domainValue: string
	): string {
		return `${geometryKey(gridUniforms)}|${JSON.stringify(variable)}|${domainValue}`;
	}

	/** Progress 0..1 of the temporal blend: a held pair's factor, else the fade timer. */
	private blendMix(): number {
		return this.heldMix ?? this.blend.progress();
	}

	/**
	 * The field currently on screen mid-blend (CPU lerp of previous into
	 * current), or undefined when no blend is in flight. A commit landing
	 * mid-blend morphs from this snapshot, so the visual never jumps.
	 */
	private blendSnapshot(): Float32Array | undefined {
		if (!this.previous || !this.current || this.fadeMs <= 0) return undefined;
		const mix = this.blendMix();
		// A held pair can rest at 0, where the screen shows its first timestep.
		if (mix >= 1 || (mix <= 0 && this.heldMix === undefined)) return undefined;
		const from = this.previous.values;
		const to = this.current.values;
		// A frame drawn from a kept texture has no values here to mix: the
		// commit then starts from the frame it replaces
		if (from.length !== to.length || to.length === 0) return undefined;
		return WeatherGpuLayer.lerpValues(from, to, mix);
	}

	/**
	 * CPU counterpart of the shader's temporal mix: where one timestep is
	 * missing the finite one shows, so a snapshot never opens holes along a
	 * moving missing-data boundary.
	 */
	private static lerpValues(from: Float32Array, to: Float32Array, mix: number): Float32Array {
		const out = new Float32Array(from.length);
		for (let i = 0; i < from.length; i++) {
			const a = from[i];
			const b = to[i];
			out[i] = !Number.isFinite(a) ? b : !Number.isFinite(b) ? a : a + (b - a) * mix;
		}
		return out;
	}

	/**
	 * True when every loaded sub-layer of `next` carries the same value arrays
	 * as `old`, for both timesteps when either is a held pair.
	 */
	private sameSeamlessData(old: SeamlessFrame, next: SeamlessFrame): boolean {
		if (old.domain.value !== next.domain.value) return false;
		if (old.request.dataOptions.variable !== next.request.dataOptions.variable) return false;
		let loaded = 0;
		for (const [domainValue, entry] of next.entries) {
			if (entry.status !== 'loaded' || !entry.data) continue;
			loaded++;
			const oldEntry = old.entries.get(domainValue);
			if (oldEntry?.status !== 'loaded' || !oldEntry.data) return false;
			if (!sameLayerData(oldEntry.data, entry.data)) return false;
			if (oldEntry.from?.values !== entry.from?.values) {
				if (!oldEntry.from || !entry.from || !sameLayerData(oldEntry.from, entry.from)) {
					return false;
				}
			}
		}
		return loaded > 0;
	}

	/** Mid-blend CPU lerp per sub-domain, the seamless counterpart of blendSnapshot. */
	private seamlessBlendSnapshot(
		old: SeamlessFrame | undefined
	): Map<string, Float32Array> | undefined {
		if (!old || this.fadeMs <= 0) return undefined;
		if (!old.from && !this.seamlessPrev) return undefined;
		const mix = this.seamlessMix(old);
		// A held pair can rest at 0, where the screen shows its first timestep.
		if (mix >= 1 || (mix <= 0 && !old.from)) return undefined;
		const out = new Map<string, Float32Array>();
		for (const [domainValue, entry] of old.entries) {
			const prev = this.seamlessPrevValues(old, domainValue);
			const to = entry.status === 'loaded' ? entry.data?.values : undefined;
			if (!prev || !to || to.length !== prev.values.length) continue;
			out.set(domainValue, WeatherGpuLayer.lerpValues(prev.values, to, mix));
		}
		return out.size > 0 ? out : undefined;
	}

	/** Progress 0..1 of a composite's temporal blend, the counterpart of blendMix. */
	private seamlessMix(frame: SeamlessFrame): number {
		// A first load draws before its commit sets the factor.
		if (frame.from) return this.heldMix ?? frame.from.factor;
		return this.blend.progress();
	}

	/**
	 * The values a sub-layer blends from: the first timestep of a held pair,
	 * else what the timed morph replaced.
	 */
	private seamlessPrevValues(
		frame: SeamlessFrame,
		domainValue: string
	): { values: Float32Array; nx: number; ny: number } | undefined {
		if (!frame.from) return this.seamlessPrev?.get(domainValue);
		const from = frame.entries.get(domainValue)?.from;
		return from && { values: from.values, nx: from.gridUniforms.nx, ny: from.gridUniforms.ny };
	}

	/** Keep the visual being replaced for a dissolve (variable/domain switch). */
	private beginCrossfade(): void {
		if (this.fadeMs <= 0 || (!this.current && !this.seamless)) return;
		this.outgoing = { plain: this.current, seamless: this.seamless };
		this.crossfade.start(this.fadeMs);
	}

	setOpacity(opacity: number): void {
		this.opacity = opacity;
		this.map?.triggerRepaint();
	}

	/** Configure (or remove) the instanced wind-arrow overlay pass. */
	setArrows(config: GpuArrowConfig | undefined): void {
		this.arrows = config;
		this.arrowGeneration++;
		this.map?.triggerRepaint();
	}

	/**
	 * Configure (or remove) the animated wind-particle pass: particles advect
	 * through the wind field and leave fading trails. Requires data with
	 * directions (wind variables); renders continuously while configured and
	 * the page has focus.
	 */
	setParticles(config: GpuParticleConfig | undefined): void {
		this.particles = config;
		if (!config) {
			this.particleSystem?.dispose();
			this.particleSystem = undefined;
			this.particleLastTime = 0;
		}
		this.map?.triggerRepaint();
	}

	/**
	 * Configure (or remove) the wind-advected temporal blend: while one
	 * timestep morphs into the next, the field is carried along the wind
	 * between them instead of fading in place, so rain and cloud drift with the
	 * flow. `variables` are wind variables of the same file (a speed with its
	 * direction, or a u-component with its v), tried in order: the first one
	 * the domain has is used, and a domain with none keeps the plain blend.
	 * Which wind carries a field is the host's to say: the flow at the height
	 * of the cloud, not the wind at the ground. Applies from the next URL on.
	 * A seamless composite reads the wind of every sub-domain it draws. The
	 * mesh of a native ICON grid takes the drift from the lattice of its grid.
	 *
	 * `share` is how much of the wind's way the field is carried, 1 by default.
	 * Cloud and rain belong to a weather system that moves slower than the air
	 * blowing through it: carried the whole way, high cloud under a jet runs
	 * twice as far as it really does, and the blend shows it once where it
	 * will be at the end of the step and once where it started.
	 */
	setAdvection(variables: string[] | undefined, share = 1): void {
		this.advectVariables = variables ? [...variables] : [];
		this.advectShare = share;
		this.map?.triggerRepaint();
	}

	/**
	 * How far the wind carries a field through a blend at `mix` between the
	 * timesteps of `fromMs` and `toMs`: the displacement is split over the
	 * morph, what lies behind (mix) and what is still to come (1 - mix), and
	 * carries the sign of the step, so stepping back in time rewinds the drift.
	 * Undefined where the times are unknown or more than six hours apart: a
	 * straight line along one wind field is no path any more by then.
	 */
	private advectOf(
		mix: number,
		fromMs: number | undefined,
		toMs: number | undefined
	): GpuDrawOptions['advect'] {
		if (mix >= 1 || fromMs === undefined || toMs === undefined) return undefined;
		const seconds = (toMs - fromMs) / 1000;
		if (seconds === 0 || Math.abs(seconds) > 6 * 3600) return undefined;
		const degreesPerMps = (this.advectShare * seconds) / 111_320;
		return { sincePrevious: mix * degreesPerMps, untilNext: (1 - mix) * degreesPerMps };
	}

	/**
	 * Loads the wind the temporal blend carries a frame's field along: the
	 * first of the configured variables the domain has, read from the same
	 * file. It arrives while the frame is on screen, and carries the blend to
	 * the next timestep, or the blend into this one where it is there in time;
	 * without it the blend stays in place.
	 */
	private async loadFrameWind(frame: PlainFrame, url: string): Promise<void> {
		const domain = frame.dataKey.slice(0, frame.dataKey.indexOf('|'));
		const stride = windStride(frame.gridUniforms);
		for (const variable of this.advectVariables) {
			const unavailable = `${domain}|${variable}`;
			if (this.advectUnavailable.has(unavailable)) continue;
			try {
				const windUrl = url.replace(/([?&])variable=[^&]*/, `$1variable=${variable}`);
				const wind = await loadOmUrl(windUrl, this.settings, undefined, false, stride);
				if (!wind.data.values || !wind.data.directions) {
					this.advectUnavailable.add(unavailable);
					continue;
				}
				const g = computeGridUniforms(wind.domain.grid, wind.ranges);
				frame.advect = {
					speed: wind.data.values,
					direction: wind.data.directions,
					gridUniforms: stride ? thinnedUniforms(g, wind.ranges, stride) : g
				};
				break;
			} catch {
				this.advectUnavailable.add(unavailable);
			}
		}
		if (!frame.advect || !this.renderer) return;
		const g = frame.gridUniforms;
		// A mesh takes the drift from its lattice: the field goes there as well
		if (frame.latband)
			await this.warmRasterTexture(frame.latband, frame.values, g, undefined, true);
		await this.warmWindTextures(frame.latband, frame.advect);
	}

	/** Uploads what `windTextures` hands out, ahead of the first blend it carries. */
	private async warmWindTextures(latband: LatBandGrid | undefined, wind: DriftWind): Promise<void> {
		await this.warmRasterTexture(latband, wind.speed, wind.gridUniforms, undefined, true);
		await this.warmRasterTexture(latband, wind.direction, wind.gridUniforms, undefined, true);
	}

	/** The textures of a layer's wind, on what the layer draws from (rasterTexture). */
	private windTextures(
		lattice: LatBandLattice | undefined,
		wind: DriftWind
	): NonNullable<GpuLayerDraw['wind']> {
		return {
			gridUniforms: lattice?.gridUniforms ?? wind.gridUniforms,
			magnitudeTexture: this.rasterTexture(lattice, wind.speed, wind.gridUniforms),
			directionTexture: this.rasterTexture(lattice, wind.direction, wind.gridUniforms)
		};
	}

	/** Valid time of the timestep an om URL names (UTC ms), if it names one. */
	private static timeOf(url: string): number | undefined {
		const match = url.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})\.om/);
		if (!match) return undefined;
		return Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5]);
	}

	/**
	 * Configure (or remove) the in-shader contour isolines. The levels come
	 * from the URL's render options (like the CPU tile contours); this sets the
	 * line styling. With `drawRaster: false` the layer draws lines only.
	 */
	setContours(style: GpuContourStyle | undefined): void {
		this.contours = style;
		this.map?.triggerRepaint();
	}

	/** The draw-ready contour styling for a frame's levels, if configured. */
	private contourStyleDraw(
		intervals: number[],
		opacity: number
	): Omit<GpuContourDraw, 'field'> | undefined {
		const style = this.contours;
		if (!style || intervals.length === 0 || opacity <= 0) return undefined;

		// Style widths are CSS pixels; the shader works in device pixels.
		const ratio = this.map?.getPixelRatio() ?? 1;
		const classWidths = style.classWidths.map((width) => width * ratio) as [
			number,
			number,
			number,
			number
		];
		if (intervals.length === 1) {
			return {
				...style,
				classWidths,
				step: intervals[0],
				levels: [],
				minGap: intervals[0],
				opacity
			};
		}
		const levels = [...intervals].sort((a, b) => a - b).slice(0, 48);
		let minGap = Infinity;
		for (let i = 1; i < levels.length; i++) {
			minGap = Math.min(minGap, levels[i] - levels[i - 1]);
		}
		return {
			...style,
			classWidths,
			step: 0,
			levels,
			minGap: isFinite(minGap) ? minGap : 1,
			opacity
		};
	}

	/**
	 * The isolines of what `passes` draw, coarsest first: their values are
	 * written to the contour lattice of the view (contour-field.ts), which the
	 * lines are then traced on in the passes themselves. A finer pass takes
	 * the lattice over wherever it has data, as it does the pixels of the map.
	 */
	private contourDraw(
		gl: WebGL2RenderingContext,
		intervals: number[],
		opacity: number,
		/** Width of the finest grid cells among the passes (gridCellDegrees). */
		cellDegrees: number,
		passes: GpuDrawOptions[]
	): GpuContourDraw | undefined {
		const style = this.contourStyleDraw(intervals, opacity);
		const map = this.map;
		if (!style || !map || passes.length === 0) return undefined;
		const bounds = map.getBounds();
		this.contourField ??= new ContourField(gl);
		const field = this.contourField.render(
			{
				zoom: map.getZoom(),
				cellDegrees,
				west: bounds.getWest(),
				east: bounds.getEast(),
				south: bounds.getSouth(),
				north: bounds.getNorth()
			},
			(projection, worldOffsets) => {
				for (const pass of passes) {
					this.renderer!.draw({ ...pass, projection, worldOffsets, field: true });
				}
			}
		);
		return field && { ...style, field };
	}

	onAdd(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
		if (!(gl instanceof WebGL2RenderingContext)) {
			throw new Error('gpu: WeatherGpuLayer requires a WebGL2 map context');
		}
		this.map = map;
		this.rendererGl = gl;
		this.renderer = acquireSharedRenderer(gl, this.textureCacheMb);
		window.addEventListener('focus', this.onFocus);
	}

	onRemove(): void {
		window.removeEventListener('focus', this.onFocus);
		clearTimeout(this.blendFrameTimer);
		this.blendFrameTimer = undefined;
		this.particleSystem?.dispose();
		this.particleSystem = undefined;
		this.elevationBuilder?.dispose();
		this.elevationBuilder = undefined;
		this.surface?.dispose();
		this.surface = undefined;
		this.layerwise?.dispose();
		this.layerwise = undefined;
		this.contourField?.dispose();
		this.contourField = undefined;
		if (this.renderer && this.arrowInstances) {
			this.renderer.deleteArrowInstances(this.arrowInstances);
			this.arrowInstances = undefined;
		}
		if (this.rendererGl) {
			releaseSharedRenderer(this.rendererGl);
			this.rendererGl = undefined;
		}
		this.renderer = undefined;
		this.map = undefined;
	}

	render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput): void {
		if (!this.renderer || !this.map || this.failed) return;
		// An exception escaping here would abort MapLibre's whole frame (every
		// layer above this one) on every repaint; a failing GPU layer goes
		// blank instead and reports once.
		try {
			this.renderFrame(gl as WebGL2RenderingContext, args);
		} catch (error) {
			this.failed = true;
			const err = error instanceof Error ? error : new Error(String(error));
			console.error(err);
			// The handler may remove this layer: not from inside the render pass.
			queueMicrotask(() => this.onFatalError?.(err));
		}
	}

	private renderFrame(gl2: WebGL2RenderingContext, args: CustomRenderMethodInput): void {
		if (!this.renderer || !this.map) return;

		// The map's own projectTile prelude renders mercator, globe and the
		// transition between them; the fragment shader is projection-agnostic.
		// With 3D terrain on, every pass lifts its vertices onto the ground:
		// MapLibre drapes only its built-in layer types, a custom layer would
		// stay a flat sheet at sea level.
		const terrain = (this.map as { terrain?: TerrainSource | null }).terrain;
		let elevation: GpuElevationMap | undefined;
		if (terrain) {
			this.elevationBuilder ??= new TerrainElevationBuilder(gl2);
			const built = this.elevationBuilder.update(terrain);
			if (built) {
				// Mercator z unit: the world's circumference at the centre latitude
				// (MapLibre's pixelsPerMeter / worldSize); the globe takes metres.
				const transition = args.defaultProjectionData.projectionTransition;
				const centreLat = (this.map.getCenter().lat * Math.PI) / 180;
				const mercPerMetre = 1 / (2 * Math.PI * 6371008.8 * Math.cos(centreLat));
				elevation = { ...built, scale: mercPerMetre + (1 - mercPerMetre) * transition };
			}
		}
		const projection: GpuDrawOptions['projection'] = {
			shaderData: args.shaderData,
			data: args.defaultProjectionData,
			elevation
		};
		// Over terrain the passes render into an offscreen target with a depth
		// pre-pass of the surface, so a ridge hides what lies behind it.
		if (elevation) {
			this.surface ??= new SurfaceTarget(gl2);
			this.surface.begin(
				this.renderer,
				projection,
				this.worldOffsets(projection),
				this.particles !== undefined
			);
		}

		// A variable/domain switch dissolves: the outgoing visual renders
		// underneath on the compensation curve b = p(1-e)/(1-p·e) while the new
		// one fades in on top, so the combined coverage stays at p throughout.
		let opacity = this.opacity;
		if (this.outgoing) {
			const t = this.crossfade.progress();
			if (t >= 1) {
				this.outgoing = undefined;
			} else {
				const e = t * t * (3 - 2 * t);
				const p = this.opacity;
				const under = (p * (1 - e)) / Math.max(0.001, 1 - p * e);
				const out = this.outgoing;
				if (out.seamless) {
					this.renderSeamless(gl2, projection, out.seamless, under, true);
				} else if (out.plain) {
					this.renderPlain(gl2, projection, out.plain, under, true);
				}
				opacity = p * e;
				this.requestBlendFrame();
			}
		}

		if (this.seamless) {
			this.renderSeamless(gl2, projection, this.seamless, opacity, false);
		} else if (this.current) {
			this.renderPlain(gl2, projection, this.current, opacity, false);
		}

		if (elevation) this.surface!.end();
	}

	private renderPlain(
		gl: WebGL2RenderingContext,
		projection: GpuDrawOptions['projection'],
		frame: PlainFrame,
		opacity: number,
		/** Outgoing crossfade visual: static, no blend state, no arrows. */
		still: boolean
	): void {
		const renderer = this.renderer!;

		// A frame without its values (keptFrameData) lives by its texture: once
		// the budget has evicted that one, the data is read after all
		const lost = (values: Float32Array, grid: { nx: number; ny: number }): boolean =>
			values.length === 0 && grid.nx * grid.ny > 0 && !renderer.hasValueTexture(values);
		if (lost(frame.values, frame.gridUniforms)) {
			if (!still && this.restoring !== frame) {
				this.restoring = frame;
				void this.setUrl(frame.url).catch(() => {});
			}
			return;
		}
		if (this.previous && lost(this.previous.values, this.previous.gridUniforms)) {
			this.previous = undefined;
		}

		const lattice = frame.latband && this.latbandDrawLattice(frame.latband);

		let mix = 1;
		if (!still && this.previous) mix = this.blendMix();
		let prevTexture: WebGLTexture | undefined;
		if (!still && this.previous) {
			const held = this.heldMix !== undefined;
			if (mix < 1) {
				prevTexture = this.rasterTexture(lattice, this.previous.values, this.previous.gridUniforms);
				if (!held) this.requestBlendFrame(); // keep animating the blend
			} else if (!held) {
				this.previous = undefined;
				this.arrowPrevSampler = undefined;
				this.particlePrev = undefined;
			}
		}

		const clipMask = frame.clipping?.polygons ? renderer.getClipMask(frame.clipping) : undefined;
		const g = frame.gridUniforms;
		const mesh = lattice ? undefined : frame.latband;

		// Advected blend: the field drifts along the wind between the two
		// timesteps, the wind of the new one, or of the one it replaces while
		// that is the one loaded. A mesh takes the drift from the lattice of
		// its grid.
		const previous = this.previous;
		const wind = frame.advect ?? previous?.windOf?.advect;
		let advect =
			prevTexture && previous && wind
				? this.advectOf(mix, previous.timeMs, frame.timeMs)
				: undefined;
		const drift = mesh && advect ? this.driftLattice(mesh) : undefined;
		if (mesh && !drift) advect = undefined;
		const pass: GpuDrawOptions = {
			projection,
			layers: [
				{
					gridUniforms: lattice?.gridUniforms ?? g,
					valuesTexture: this.rasterTexture(lattice, frame.values, g, frame.stateKey),
					mesh: mesh && this.latbandMeshDraw(mesh, frame.interpolation),
					wind: advect && wind && !mesh ? this.windTextures(lattice, wind) : undefined,
					lattice:
						drift && previous && wind
							? {
									gridUniforms: drift.gridUniforms,
									valuesTexture: this.rasterTexture(drift, frame.values, g),
									prevTexture: this.rasterTexture(drift, previous.values, previous.gridUniforms),
									wind: this.windTextures(drift, wind)
								}
							: undefined
				}
			],
			interpolation: frame.interpolation,
			prevTexture,
			mix,
			advect,
			lut: renderer.getLut(frame.colorScale, frame.colorBlend),
			halfQuantum: frame.halfQuantum,
			opacity: this.drawRaster ? opacity : 0,
			clipBounds: frame.clipBounds,
			clipMask,
			worldOffsets: mesh ? this.meshWorldOffsets(projection) : this.worldOffsets(projection)
		};
		const contours = this.contourDraw(gl, frame.intervals, opacity, frame.cellDegrees, [pass]);
		if (this.drawRaster || contours) renderer.draw({ ...pass, contours });

		if (!still) {
			this.drawArrowPass(gl, projection, frame.sampler, mix, opacity, frame);
			// A domain or variable switch churns the particles: the old
			// population would visibly disperse out of the previous field. So
			// does polygon clipping appearing or clearing — the spawn window
			// jumps between the clip bounds and the whole viewport — and a crop
			// that EXPANDS past the previous one (new data after a pan or
			// zoom-out): dead slots would otherwise fill the newly covered
			// region only over a lifetime. A zoom-in (crop shrinks within the
			// old coverage) churns nothing.
			this.churnParticlesOnDataChange(
				frame.dataKey + (frame.clipping?.polygons ? '|clip' : ''),
				frame.cropBounds
			);
			this.drawParticlePass(
				projection,
				this.plainParticleLayers(frame),
				this.plainParticlePrev(frame, mix),
				mix,
				opacity,
				frame.clipBounds,
				clipMask,
				this.particleBudget(frame.domainBounds)
			);
		}
	}

	/**
	 * Budget falloff for limited-area domains: dead respawns retry until they
	 * land on valid data, so the population always concentrates in the
	 * footprint. budget = coverage^FALLOFF puts the density inside at
	 * coverage^(FALLOFF - 1) times the whole-viewport norm — a smooth boost
	 * that follows the zoom through the coverage itself: ~1x at full overlap,
	 * ~1.7x at half, ~19x for the ~2% footprint a high-res domain has at a
	 * world view. Lower = livelier when zoomed far out.
	 */
	private static readonly PARTICLE_BUDGET_FALLOFF = 0.25;
	/** Density cap over the norm, so sub-percent footprints stay sane. */
	private static readonly PARTICLE_DENSITY_MAX = 16;

	/**
	 * Particle budget (alive share, 0..1) for a frame's domain at the current
	 * view, from the domain's share of the viewport. Mercator areas, wrap-aware
	 * in x.
	 */
	private particleBudget(domainBounds: Bounds | undefined): number {
		if (!domainBounds || !this.map) return 1;
		const { minX: vx0, maxX: vx1, minY: vy0, maxY: vy1 } = this.viewMercatorBounds();
		const viewSpanX = Math.min(1, vx1 - vx0);
		const viewArea = viewSpanX * (vy1 - vy0);
		if (!(viewArea > 0)) return 1;

		const dy0 = lat2tile(Math.min(85.051129, domainBounds[3]), 0);
		const dy1 = lat2tile(Math.max(-85.051129, domainBounds[1]), 0);
		const overlapY = Math.min(vy1, dy1) - Math.max(vy0, dy0);
		if (overlapY <= 0) return 1; // domain off-screen: nothing spawns anyway

		const dx0 = (domainBounds[0] + 180) / 360;
		let dx1 = (domainBounds[2] + 180) / 360;
		if (dx1 <= dx0) dx1 += 1; // dateline-crossing domain
		// Shift the domain by whole worlds onto the (possibly unwrapped)
		// viewport interval and take the best overlap.
		let overlapX = viewSpanX >= 1 ? dx1 - dx0 : 0;
		if (viewSpanX < 1) {
			for (let world = Math.floor(vx0 - dx0); world <= Math.ceil(vx1 - dx0); world++) {
				overlapX = Math.max(overlapX, Math.min(vx1, dx1 + world) - Math.max(vx0, dx0 + world));
			}
		}
		if (overlapX <= 0) return 1;

		const coverage = Math.min(1, (overlapX * overlapY) / viewArea);
		// Near-full coverage is full coverage: a global grid's lon span is a
		// cell short of 360° and must not gate anything.
		if (coverage > 0.95) return 1;
		return Math.min(
			1,
			Math.pow(coverage, WeatherGpuLayer.PARTICLE_BUDGET_FALLOFF),
			WeatherGpuLayer.PARTICLE_DENSITY_MAX * coverage
		);
	}

	/** Crop bounds the particle population last settled on. */
	private particleCropBounds: Bounds | undefined;

	/**
	 * Churn the particle population — a fast but fluent turnover that keeps
	 * the trails (see ParticleSystem.churn) — when the advected field's
	 * identity changes (domain/variable/sub-layer set, polygon clipping
	 * appearing/clearing) or the data crop expands past the previous coverage
	 * (a pan or zoom-out that brought new data). A crop that shrinks within
	 * the old coverage (zoom-in) changes nothing worth churning for.
	 */
	private churnParticlesOnDataChange(dataKey: string, cropBounds?: Bounds): void {
		const cropExpanded =
			this.particleCropBounds !== undefined &&
			cropBounds !== undefined &&
			!boundsIncluded(cropBounds, this.particleCropBounds);
		if (this.particleDataKey === dataKey && !cropExpanded) {
			this.particleCropBounds = cropBounds ?? this.particleCropBounds;
			return;
		}
		if (this.particleDataKey !== undefined) this.particleSystem?.churn();
		this.particleDataKey = dataKey;
		this.particleCropBounds = cropBounds;
	}

	/**
	 * Whether the flow particles read a grid's direction array as it is, so its
	 * texture is uploaded ahead of the commit like the values. A coarsened
	 * field (fieldDownsample) builds its own small copy instead.
	 */
	private particlesReadDirections(g: GpuGridUniforms): boolean {
		if (!this.particles) return false;
		// A native ICON grid's particles read its lattice copy (latbandParticleField)
		if (g.gridKind === 'latband') return false;
		const factor = Math.round(this.particles.fieldDownsample ?? 1);
		return factor <= 1 || g.gridKind === 'gaussian';
	}

	/** The particle pass's field layer for a plain frame. */
	private plainParticleLayers(frame: PlainFrame): ParticleFieldLayer[] {
		if (!this.particles || !frame.directions) return [];
		if (frame.latband) {
			const field = this.latbandParticleField(frame.latband, frame.values, frame.directions);
			return field ? [field] : [];
		}
		return [
			this.particleFieldOf(
				frame.values,
				frame.directions,
				frame.gridUniforms,
				frame.fullOrigin,
				frame.stateKey
			)
		];
	}

	/** Previous-timestep field textures while a blendable morph is in flight. */
	private plainParticlePrev(
		frame: PlainFrame,
		mix: number
	): { valuesTexture: WebGLTexture; directionsTexture: WebGLTexture } | undefined {
		if (mix >= 1 || !this.particlePrev || !this.particles) return undefined;
		if (frame.latband) {
			const field = this.latbandParticleField(
				frame.latband,
				this.particlePrev.values,
				this.particlePrev.directions
			);
			return (
				field && {
					valuesTexture: field.valuesTexture,
					directionsTexture: field.directionsTexture
				}
			);
		}
		// particlePrev is only set for same-geometry commits, so the previous
		// arrays share the current frame's texture dimensions (and downsample
		// onto the same coarse lattice).
		const { valuesTexture, directionsTexture } = this.particleFieldOf(
			this.particlePrev.values,
			this.particlePrev.directions,
			frame.gridUniforms,
			frame.fullOrigin
		);
		return { valuesTexture, directionsTexture };
	}

	/**
	 * The magnitude and direction textures the particles advect through: the
	 * protocol's own arrays on the native grid (the magnitude texture is the
	 * one the raster draws), or a box-downsampled copy when the config asks for
	 * one. Only the rectangular lattices (regular, projected) coarsen; gaussian
	 * rows differ in length and stay native.
	 */
	private particleFieldOf(
		values: Float32Array,
		directions: Float32Array,
		g: GpuGridUniforms,
		fullOrigin: [number, number] | undefined,
		stateKey?: string
	): ParticleFieldLayer {
		const renderer = this.renderer!;
		const factor = Math.round(this.particles?.fieldDownsample ?? 1);
		if (factor > 1 && (g.gridKind === 'regular' || g.gridKind === 'projected')) {
			const ds = downsampleVectorGrid(values, directions, g, factor, fullOrigin);
			if (ds) {
				const coarse = ds.gridUniforms;
				return {
					gridUniforms: coarse,
					valuesTexture: renderer.getValueTexture(ds.values, coarse.nx, coarse.ny),
					directionsTexture: renderer.getValueTexture(ds.directions, coarse.nx, coarse.ny)
				};
			}
		}
		return {
			gridUniforms: g,
			valuesTexture: renderer.getValueTexture(values, g.nx, g.ny, stateKey),
			directionsTexture: renderer.getValueTexture(directions, g.nx, g.ny)
		};
	}

	/**
	 * The particle field of a native ICON grid: its arrays on the grid's
	 * lattice (see LatBandLattice), since the update pass samples the field at
	 * the particles and the grid itself only draws as a mesh. Undefined while
	 * the lattice is being built; the layer repaints once it is there.
	 */
	private latbandParticleField(
		grid: LatBandGrid,
		values: Float32Array,
		directions: Float32Array
	): ParticleFieldLayer | undefined {
		const lattice = latbandLattice(grid);
		if (!(lattice instanceof LatBandLattice)) {
			this.repaintOnceBuilt(lattice);
			return undefined;
		}
		const g = lattice.gridUniforms;
		const renderer = this.renderer!;
		return {
			gridUniforms: g,
			valuesTexture: renderer.getValueTexture(lattice.field(values), g.nx, g.ny),
			directionsTexture: renderer.getValueTexture(lattice.field(directions), g.nx, g.ny)
		};
	}

	/**
	 * Builds what the flow particles read of a native ICON grid's arrays (see
	 * latbandParticleField) ahead of the commit, like the value textures are
	 * warmed: the first frame of a timestep then finds lattice, fields and
	 * textures, where it would have to make them all within the frame.
	 */
	private async warmLatbandParticleField(
		grid: LatBandGrid,
		values: Float32Array,
		directions: Float32Array | undefined
	): Promise<void> {
		if (!this.particles || !directions || !this.renderer) return;
		const lattice = await latbandLattice(grid);
		const g = lattice.gridUniforms;
		await this.renderer?.warmValueTexture(lattice.field(values), g.nx, g.ny);
		await this.renderer?.warmValueTexture(lattice.field(directions), g.nx, g.ny);
	}

	private renderSeamless(
		gl: WebGL2RenderingContext,
		projection: GpuDrawOptions['projection'],
		frame: SeamlessFrame,
		opacity: number,
		/** Outgoing crossfade visual: static, no blend state, no loads, no arrows. */
		still: boolean
	): void {
		const renderer = this.renderer!;
		const zoom = this.map!.getZoom();

		// Keep loads in sync with the zoom level: entering a finer layer's range
		// kicks its load; the frame renders with whatever is loaded meanwhile.
		if (!still) void this.ensureSeamlessLoads(frame, zoom);

		let mix = 1;
		if (!still && frame.from) {
			// A held pair rests at its factor: nothing animates, nothing expires.
			mix = this.seamlessMix(frame);
		} else if (!still && this.seamlessPrev) {
			mix = this.seamlessMix(frame);
			if (mix < 1) {
				this.requestBlendFrame(); // keep animating the blend
			} else {
				this.seamlessPrev = undefined;
				this.arrowPrevSampler = undefined;
			}
		}

		// Advance the reveal factors first: they decide which loaded sub-layers
		// still draw. A fresh composite identity snaps them (that commit already
		// dissolves as a whole); within one identity a layer joining or leaving
		// the active set ramps over SEAMLESS_REVEAL_MS, morphing the fine field
		// out of (or back into) the coarser composite. With animation off
		// (fadeMs 0, like the timestep blend) the factors snap too. The outgoing
		// crossfade (still) renders with the factors as they stand.
		const activeSet = new Set(activeSeamlessLayers(frame.domain, zoom).map((l) => l.domainValue));
		const globalLayer = frame.domain.layers[frame.domain.layers.length - 1];
		let revealAnimating = false;
		if (!still) {
			const revealKey = `${frame.domain.value}|${String(frame.request.dataOptions.variable)}`;
			const now = performance.now();
			const step =
				this.seamlessRevealKey === revealKey && this.fadeMs > 0
					? Math.min(100, now - this.seamlessRevealTime) / WeatherGpuLayer.SEAMLESS_REVEAL_MS
					: 1;
			if (this.seamlessRevealKey !== revealKey) this.seamlessReveal.clear();
			this.seamlessRevealKey = revealKey;
			this.seamlessRevealTime = now;
			for (const layerDef of frame.domain.layers) {
				const entry = frame.entries.get(layerDef.domainValue);
				const target =
					activeSet.has(layerDef.domainValue) && entry?.status === 'loaded' && entry.data ? 1 : 0;
				const value = this.seamlessReveal.get(layerDef.domainValue) ?? 0;
				const next =
					target > value ? Math.min(target, value + step) : Math.max(target, value - step);
				if (next !== value) revealAnimating = true;
				this.seamlessReveal.set(layerDef.domainValue, next);
			}
			if (revealAnimating) this.requestBlendFrame();
		}

		// Advected blend: the composite drifts along the wind between the two
		// timesteps, every sub-layer with the wind of its own domain.
		const advect = this.advectOf(
			mix,
			frame.from ? frame.from.timeMs : this.seamlessPrevTimeMs,
			frame.timeMs
		);

		const drawLayers: GpuLayerDraw[] = [];
		const drawnData: GpuSeamlessLayerData[] = [];
		const drawnFrom: GpuSeamlessLayerData[] = [];
		let finestScaleFactor: number | undefined;
		for (const layerDef of frame.domain.layers) {
			const entry = frame.entries.get(layerDef.domainValue);
			if (entry?.status !== 'loaded' || !entry.data) continue;
			const isBase = layerDef === globalLayer;
			// A still (outgoing) frame has no factors of its own; it draws its
			// active set as committed.
			const reveal = isBase
				? 1
				: (this.seamlessReveal.get(layerDef.domainValue) ??
					(activeSet.has(layerDef.domainValue) ? 1 : 0));
			if (reveal <= 0.001) continue;
			const data = entry.data;
			const g = data.gridUniforms;
			const lattice = data.latband && this.latbandDrawLattice(data.latband);
			const prev = mix < 1 ? this.seamlessPrevValues(frame, layerDef.domainValue) : undefined;
			// A mesh takes the drift from the lattice of its grid
			const mesh = lattice ? undefined : data.latband;
			// The wind of the new timestep, or of the one it replaces while that
			// is the one loaded (a held pair has none of its first timestep)
			const wind =
				entry.wind ?? (frame.from ? undefined : this.seamlessPrevWind.get(layerDef.domainValue));
			const drift = mesh && advect && wind && prev ? this.driftLattice(mesh) : undefined;
			drawLayers.push({
				gridUniforms: lattice?.gridUniforms ?? g,
				valuesTexture: this.rasterTexture(lattice, data.values, g, data.stateKey),
				prevTexture: prev ? this.rasterTexture(lattice, prev.values, prev) : undefined,
				reveal: isBase ? undefined : reveal,
				wind: advect && wind && !mesh ? this.windTextures(lattice, wind) : undefined,
				lattice:
					drift && wind && prev
						? {
								gridUniforms: drift.gridUniforms,
								valuesTexture: this.rasterTexture(drift, data.values, g),
								prevTexture: this.rasterTexture(drift, prev.values, prev),
								wind: this.windTextures(drift, wind)
							}
						: undefined
			});
			drawnData.push(data);
			if (entry.from) drawnFrom.push(entry.from);
			finestScaleFactor ??= data.scaleFactor;
		}
		if (drawLayers.length === 0) return;

		// A sub-layer without a previous state (e.g. loaded after the commit)
		// blends from its own values — identity for that layer, so a late join
		// does not snap the whole composite's morph.
		if (mix < 1) {
			for (const layer of drawLayers) layer.prevTexture ??= layer.valuesTexture;
		}

		const clipMask = frame.clipping?.polygons ? renderer.getClipMask(frame.clipping) : undefined;
		const layerwise = drawnData.some((data) => data.latband);
		if (layerwise) {
			this.drawSeamlessLayerwise(
				gl,
				projection,
				frame,
				drawLayers,
				drawnData,
				opacity,
				mix,
				advect
			);
		} else {
			const pass: GpuDrawOptions = {
				projection,
				layers: drawLayers,
				interpolation: frame.interpolation,
				mix,
				// only where every sub-layer in the pass brings its wind (renderer)
				advect,
				lut: renderer.getLut(frame.colorScale, frame.colorBlend),
				// Same convention as the CPU worker: the primary (finest) layer's
				// quantisation step drives the colour threshold offset.
				halfQuantum: computeHalfQuantum(finestScaleFactor),
				opacity: this.drawRaster ? opacity : 0,
				clipBounds: frame.clipBounds,
				clipMask,
				worldOffsets: this.worldOffsets(projection)
			};
			const contours = this.contourDraw(
				gl,
				frame.intervals,
				opacity,
				Math.min(...drawnData.map((data) => gridCellDegrees(data.domain.grid))),
				[pass]
			);
			if (this.drawRaster || contours) renderer.draw({ ...pass, contours });
		}

		if (!still && this.arrows) {
			this.updateSeamlessSampler(frame, drawnData, drawnFrom);
			if (frame.from) this.arrowPrevSampler = frame.fromSampler;
			this.drawArrowPass(gl, projection, frame.sampler, mix, opacity, frame);
		}
		if (!still) {
			// A lazily loaded (or zoom-toggled) sub-layer changes the field the
			// particles advect through; churn instead of letting the population
			// visibly disperse out of the previous composite's flow. The variable
			// and clip presence are part of the identity, the crop expansion is
			// checked separately — like the plain frame's.
			this.churnParticlesOnDataChange(
				`${String(frame.request.dataOptions.variable)}|${drawnData
					.map((data) => data.domain.value)
					.join('|')}${frame.clipping?.polygons ? '|clip' : ''}`,
				frame.request.dataOptions.bounds
			);
			this.drawParticlePass(
				projection,
				this.seamlessParticleLayers(drawnData, drawLayers),
				undefined,
				1,
				opacity,
				frame.clipBounds,
				clipMask
			);
		}
	}

	/**
	 * A composite with native ICON meshes among its layers, drawn layer by
	 * layer: a mesh only draws alone, so the layers cannot meet in one shader
	 * pass like lattice grids. They draw coarsest first into an offscreen
	 * target, where every finer layer takes over the pixels it has data for
	 * (see CompositeTarget). Each one keeps its own temporal blend, contours
	 * and quantisation step, and a layer joining or leaving fades by its reveal
	 * factor, in colours where the single pass morphs values.
	 */
	private drawSeamlessLayerwise(
		gl: WebGL2RenderingContext,
		projection: GpuDrawOptions['projection'],
		frame: SeamlessFrame,
		drawLayers: GpuLayerDraw[],
		drawnData: GpuSeamlessLayerData[],
		opacity: number,
		mix: number,
		advect: GpuDrawOptions['advect']
	): void {
		const renderer = this.renderer!;
		const clipMask = frame.clipping?.polygons ? renderer.getClipMask(frame.clipping) : undefined;
		const lut = renderer.getLut(frame.colorScale, frame.colorBlend);
		// coarsest first
		const passes: { pass: GpuDrawOptions; reveal: number }[] = [];
		for (let i = drawLayers.length - 1; i >= 0; i--) {
			const layer = drawLayers[i];
			const data = drawnData[i];
			// a native grid zoomed out draws from its lattice (latbandDrawLattice)
			const mesh = layer.gridUniforms.gridKind === 'latband' ? data.latband : undefined;
			passes.push({
				pass: {
					projection,
					layers: [
						{
							gridUniforms: layer.gridUniforms,
							valuesTexture: layer.valuesTexture,
							mesh: mesh && this.latbandMeshDraw(mesh, frame.interpolation),
							wind: layer.wind,
							lattice: layer.lattice
						}
					],
					interpolation: frame.interpolation,
					prevTexture: mix < 1 ? layer.prevTexture : undefined,
					mix,
					// each layer drifts with its own wind, where it has one
					advect,
					lut,
					halfQuantum: computeHalfQuantum(data.scaleFactor),
					opacity: this.drawRaster ? opacity : 0,
					clipBounds: frame.clipBounds,
					clipMask,
					worldOffsets: mesh ? this.meshWorldOffsets(projection) : this.worldOffsets(projection)
				},
				reveal: layer.reveal ?? 1
			});
		}
		// Before the target takes the framebuffer over: the lattice has its own
		const contours = this.contourDraw(
			gl,
			frame.intervals,
			opacity,
			Math.min(...drawnData.map((data) => gridCellDegrees(data.domain.grid))),
			passes.map(({ pass }) => pass)
		);
		// Lines only, and none to draw: nothing at all
		if (!this.drawRaster && !contours) return;
		this.layerwise ??= new CompositeTarget(gl);
		this.layerwise.begin(projection.elevation ? this.surface?.depthTexture : undefined);
		// The map's framebuffer and blend state come back whatever a draw throws
		try {
			passes.forEach(({ pass, reveal }, index) => {
				if (index > 0) this.layerwise!.replaceBy(reveal);
				renderer.draw({ ...pass, contours });
			});
		} finally {
			this.layerwise.end();
		}
	}

	/**
	 * The particle pass's field layers for a seamless composite: the same
	 * finest-first stack as the raster draw, sampled as vectors.
	 * All drawn sub-layers must carry directions, or the composite would fall
	 * through missing layers differently than the raster.
	 */
	private seamlessParticleLayers(
		drawn: GpuSeamlessLayerData[],
		/** The raster draw layers (parallel to `drawn`), carrying the reveals. */
		drawLayers: GpuLayerDraw[]
	): ParticleFieldLayer[] {
		if (!this.particles || drawn.length === 0) return [];
		if (drawn.some((data) => !data.data.directions)) return [];
		const layers: ParticleFieldLayer[] = [];
		for (const [i, data] of drawn.entries()) {
			const field = data.latband
				? this.latbandParticleField(data.latband, data.values, data.data.directions!)
				: this.particleFieldOf(
						data.values,
						data.data.directions!,
						data.gridUniforms,
						data.fullOrigin,
						data.stateKey
					);
			// Like a layer without directions: no field until every lattice is built
			if (!field) return [];
			layers.push({ ...field, reveal: drawLayers[i].reveal });
		}
		return layers;
	}

	/**
	 * Previous-timestep values per sub-domain when two composites can blend:
	 * same seamless domain, same variable, and matching sub-layers on identical
	 * grid geometry. Sub-layers without a usable counterpart just get no entry
	 * (they render with themselves as previous, so the rest still morphs).
	 */
	private seamlessPrevOf(
		old: SeamlessFrame | undefined,
		next: SeamlessFrame,
		/** Mid-blend snapshot values overriding the old frame's, per sub-domain. */
		snapshot?: Map<string, Float32Array>,
		/** Old values re-resolved on next's crop, for entries whose crop changed. */
		recropped?: Map<string, { values: Float32Array; nx: number; ny: number }>
	): Map<string, { values: Float32Array; nx: number; ny: number }> | undefined {
		if (!old || this.fadeMs <= 0) return undefined;
		if (old.domain.value !== next.domain.value) return undefined;
		if (old.request.dataOptions.variable !== next.request.dataOptions.variable) return undefined;

		const prev = new Map<string, { values: Float32Array; nx: number; ny: number }>();
		for (const [domainValue, entry] of next.entries) {
			if (entry.status !== 'loaded' || !entry.data) continue;
			const oldEntry = old.entries.get(domainValue);
			if (oldEntry?.status !== 'loaded' || !oldEntry.data) continue;
			const g = oldEntry.data.gridUniforms;
			if (geometryKey(entry.data.gridUniforms) !== geometryKey(g)) {
				// Crop changed: morph from the re-resolved copy on the new geometry.
				const recroppedEntry = recropped?.get(domainValue);
				if (recroppedEntry) prev.set(domainValue, recroppedEntry);
				continue;
			}
			prev.set(domainValue, {
				values: snapshot?.get(domainValue) ?? oldEntry.data.values,
				nx: g.nx,
				ny: g.ny
			});
		}
		return prev.size > 0 ? prev : undefined;
	}

	/**
	 * The outgoing composite's sub-layer values re-resolved on the incoming
	 * frame's crop (mostly cache-served): geometry-compatible morph sources
	 * for sub-layers whose crop a pan/zoom changed. Same-timestep refreshes
	 * resolve to the incoming values themselves — an identity morph.
	 */
	private async recropSeamlessPrev(
		frame: SeamlessFrame,
		signal?: AbortSignal
	): Promise<Map<string, { values: Float32Array; nx: number; ny: number }> | undefined> {
		const old = this.seamless;
		// A held pair brings its own blend origin.
		if (!old || old === frame || frame.from || this.fadeMs <= 0) return undefined;
		if (old.domain.value !== frame.domain.value) return undefined;
		if (old.request.dataOptions.variable !== frame.request.dataOptions.variable) return undefined;

		const active = activeSeamlessLayers(frame.domain, this.map?.getZoom() ?? 0);
		const globalLayer = frame.domain.layers[frame.domain.layers.length - 1];
		const recropped = new Map<string, { values: Float32Array; nx: number; ny: number }>();
		for (const layerDef of active) {
			const entry = frame.entries.get(layerDef.domainValue);
			if (entry?.status !== 'loaded' || !entry.data) continue;
			const oldEntry = old.entries.get(layerDef.domainValue);
			if (oldEntry?.status !== 'loaded' || !oldEntry.data) continue;
			const g = entry.data.gridUniforms;
			if (geometryKey(oldEntry.data.gridUniforms) === geometryKey(g)) continue;
			try {
				const prev = await loadSeamlessLayer(
					{
						...old.request,
						dataOptions: { ...old.request.dataOptions, bounds: frame.request.dataOptions.bounds }
					},
					frame.domain,
					layerDef,
					layerDef === globalLayer,
					this.settings,
					active.length,
					signal,
					true
				);
				if (!prev || geometryKey(prev.gridUniforms) !== geometryKey(g)) continue;
				await this.renderer?.warmValueTexture(prev.values, g.nx, g.ny);
				recropped.set(layerDef.domainValue, { values: prev.values, nx: g.nx, ny: g.ny });
			} catch (error) {
				if (isAbortError(error)) throw error;
				// This sub-layer dissolves in via its self-prev; the rest still morph.
			}
		}
		return recropped.size > 0 ? recropped : undefined;
	}

	/**
	 * Rebuild the composite wind sampler when the drawn sub-layer set changes,
	 * and the one over the first timesteps of a held pair with it.
	 */
	private updateSeamlessSampler(
		frame: SeamlessFrame,
		drawn: GpuSeamlessLayerData[],
		drawnFrom: GpuSeamlessLayerData[]
	): void {
		const key = drawn.map((data) => data.domain.value).join('|');
		if (frame.samplerKey === key) return;
		frame.samplerKey = key;
		this.arrowGeneration++;

		const samplerOf = (layers: GpuSeamlessLayerData[]): ArrowSampler | undefined => {
			if (layers.length === 0 || !layers.some((data) => data.data.directions)) return undefined;
			// The tile worker's own samplers over the same layer structures, so
			// arrows switch sub-domain exactly where the CPU path does.
			const renderData: LayerRenderData[] = layers.map((data) => ({
				domain: data.domain,
				data: data.data,
				ranges: data.ranges
			}));
			return createSamplers(renderData, frame.interpolation).sampleVector;
		};
		frame.sampler = samplerOf(drawn);
		frame.fromSampler = samplerOf(drawnFrom);
	}

	/**
	 * The instanced arrow overlay. Anchors live on a map-fixed lattice whose
	 * visible density stays constant per screen (per-anchor pop-in thresholds
	 * gated by the fractional zoom, see buildArrowAnchors); the instance
	 * buffer is resampled only when the lattice, the data or the outgoing
	 * blend state changes — the per-frame cost is one instanced draw.
	 */
	private drawArrowPass(
		gl: WebGL2RenderingContext,
		projection: GpuDrawOptions['projection'],
		sampler: ArrowSampler | undefined,
		mix: number,
		opacity: number,
		style: RenderStyle
	): void {
		const config = this.arrows;
		if (!config || !sampler) return;
		const renderer = this.renderer!;
		const map = this.map!;
		const zoom = map.getZoom();
		const clipBounds = style.clipBounds;

		const view = this.viewMercatorBounds();
		// Anchors outside the clip polygons are dropped like the rect clip drops
		// them — arrows over a masked-out raster would look detached.
		style.clipTester ??= createClippingTester(style.clipping) ?? null;
		// The anchors' key only records that a tester was present, so the cached
		// lattice must be dropped when the tester itself changes (new clipping).
		if (this.arrowAnchorTester !== style.clipTester) {
			this.arrowAnchorTester = style.clipTester;
			this.arrowAnchors = undefined;
		}
		const anchors = buildArrowAnchors(
			view,
			map.getZoom(),
			config.spacingPx,
			clipBounds,
			style.clipTester ?? undefined,
			// On the globe the lattice turns geographic (equal-area, no polar
			// convergence, bounded anchor count for globe-wide views).
			projection.data.projectionTransition > 0,
			this.arrowAnchors
		);
		this.arrowAnchors = anchors;
		const instanceKey = `${anchors.key}#${this.arrowGeneration}#${mix < 1 ? 'blend' : 'still'}`;
		this.arrowInstances ??= renderer.createArrowInstances();
		if (instanceKey !== this.arrowInstanceKey) {
			this.arrowInstanceKey = instanceKey;
			renderer.setArrowInstances(
				this.arrowInstances,
				buildArrowInstances(anchors, sampler, this.arrowPrevSampler, config.levels)
			);
		}

		const pixelRatio = map.getPixelRatio();
		renderer.drawArrows({
			instances: this.arrowInstances,
			projection,
			sizePx: config.sizePx,
			color: config.color,
			opacity,
			mix,
			zoomFrac: zoom - Math.floor(zoom),
			viewport: [gl.drawingBufferWidth / pixelRatio, gl.drawingBufferHeight / pixelRatio],
			// The shader probes a 0.0005 mercator-y step; on flat mercator that
			// spans this many screen pixels (512px world tiles at fractional zoom).
			refStepPx: 0.0005 * 512 * Math.pow(2, map.getZoom()),
			worldOffsets: this.worldOffsets(projection)
		});
	}

	/**
	 * The animated wind-particle pass: advance the GPU particle state by one
	 * step and composite the fading trail image. Requests a repaint every frame
	 * while active — the animation is the reason the map keeps rendering —
	 * unless the page has no focus (another window in front): then the map
	 * idles instead of redrawing for nobody, and focus resumes it.
	 */
	private drawParticlePass(
		projection: GpuDrawOptions['projection'],
		layers: ParticleFieldLayer[],
		prev: { valuesTexture: WebGLTexture; directionsTexture: WebGLTexture } | undefined,
		mix: number,
		opacity: number,
		clipBounds: Bounds | undefined,
		clipMask?: { texture: WebGLTexture; rect: [number, number, number, number] },
		/** Alive share of the population (limited-area domain zoomed out). */
		budget = 1
	): void {
		const config = this.particles;
		if (!config || layers.length === 0 || !this.rendererGl) return;
		const map = this.map!;

		// Zoom gate with a one-level fade-in below minZoom.
		const zoom = map.getZoom();
		const zoomFade = Math.min(1, Math.max(0, zoom - ((config.minZoom ?? 0) - 1)));
		if (zoomFade <= 0) {
			this.particleLastTime = 0;
			return;
		}

		this.particleSystem ??= new ParticleSystem(this.rendererGl);
		if (!this.particleSystem.supported) return;

		// Live/respawn window: the viewport in mercator coordinates, expanded a
		// little so particles drift in from just outside, intersected with the
		// rectangular clip (particles over a clipped-away raster look detached).
		let { minX, maxX, minY, maxY } = this.viewMercatorBounds();
		const margin = 0.02 * Math.max(maxX - minX, maxY - minY);
		minX -= margin;
		maxX += margin;
		minY = Math.max(0, minY - margin);
		maxY = Math.min(1, maxY + margin);
		if (clipBounds) {
			const xRange = clipLonRange(clipBounds[0], clipBounds[2], minX, maxX);
			if (!xRange) return;
			[minX, maxX] = xRange;
			minY = Math.max(minY, lat2tile(Math.min(85.051129, clipBounds[3]), 0));
			maxY = Math.min(maxY, lat2tile(Math.max(-85.051129, clipBounds[1]), 0));
		}
		if (maxX - minX >= 1) {
			minX = 0;
			maxX = 1;
		}
		if (maxX <= minX || maxY <= minY) return;

		const now = performance.now();
		const dt = this.particleLastTime > 0 ? Math.min(0.05, (now - this.particleLastTime) / 1000) : 0;
		this.particleLastTime = now;

		// A fixed screen speed per m/s at every zoom: physically the flow slows
		// hugely on screen when zooming in, visually it should just keep flowing.
		const speedPxPerSec =
			(config.speedPxPerSec ?? 1.4) *
			(1 + (config.zoomSpeedGain ?? 0) * Math.max(0, zoom - ZOOM_SPEED_FROM));
		const mercPerMps = (speedPxPerSec * dt) / (512 * Math.pow(2, zoom));

		// Only a tilted camera skews the screen density of a mercator-uniform
		// respawn; flat views keep the window draw (with its drift-in margin).
		const tilted = map.getPitch() > 0.5;

		// Over terrain the particles read the surface's depth/visibility maps
		// to hide behind ridges; the trail composite itself is a screen-space
		// image and never depth-tests against the surface target.
		const surface = projection.elevation ? this.surface : undefined;
		const render = (): void =>
			this.particleSystem!.render({
				layers,
				prev,
				mix,
				projection,
				config,
				clipMask,
				budget,
				dtSeconds: dt,
				mercPerMps,
				bounds: [minX, minY, maxX, maxY],
				globe: projection.data.projectionTransition,
				opacity: opacity * (config.opacity ?? 0.8) * zoomFade,
				sizeDevicePx: config.sizePx * map.getPixelRatio(),
				dashLenDevicePx: (config.dashLengthPx ?? 8) * map.getPixelRatio(),
				worldOffsets: this.worldOffsets(projection),
				depthTexture: surface?.depthTexture,
				visibility: surface?.visibilityMapOfFrame,
				screenSpawn: tilted ? { groundMap: surface?.groundMap } : undefined
			});
		if (surface) surface.withoutDepth(render);
		else render();
		if (document.hasFocus()) map.triggerRepaint();
	}

	/**
	 * Kick loads for all zoom-active sub-layers that have no entry yet. An
	 * aborted signal rejects once the loads it cancelled have let go of their
	 * entries; render() calls this without one.
	 */
	private async ensureSeamlessLoads(
		frame: SeamlessFrame,
		zoom: number,
		signal?: AbortSignal
	): Promise<void> {
		const active = activeSeamlessLayers(frame.domain, zoom);
		const globalLayer = frame.domain.layers[frame.domain.layers.length - 1];
		// Sub-layers mid fade-out are loaded like active ones: a crop refresh
		// commits a fresh frame during the reveal ramp, and without an entry the
		// fading layer would pop out of the new composite instead of finishing
		// its morph back into the coarser field.
		const wanted = frame.domain.layers.filter(
			(layerDef) =>
				active.includes(layerDef) || (this.seamlessReveal.get(layerDef.domainValue) ?? 0) > 0
		);
		const loads: Promise<void>[] = [];
		for (const layerDef of wanted) {
			if (frame.entries.has(layerDef.domainValue)) continue;
			frame.entries.set(layerDef.domainValue, { status: 'loading' });
			loads.push(
				this.loadSeamlessEntry(frame, layerDef, layerDef === globalLayer, wanted.length, signal)
			);
		}
		await Promise.all(loads);
	}

	private async loadSeamlessEntry(
		frame: SeamlessFrame,
		layerDef: SeamlessLayer,
		isGlobal: boolean,
		activeLayerCount: number,
		signal?: AbortSignal
	): Promise<void> {
		// A held pair loads both timesteps on the exact current crop, like the
		// single-domain pair.
		const from = frame.from && {
			...frame.from.request,
			dataOptions: {
				...frame.from.request.dataOptions,
				bounds: frame.request.dataOptions.bounds
			}
		};
		const load = (request: ParsedRequest, stride?: number): Promise<GpuSeamlessLayerData | null> =>
			loadSeamlessLayer(
				request,
				frame.domain,
				layerDef,
				isGlobal,
				this.settings,
				activeLayerCount,
				signal,
				from !== undefined,
				stride
			);
		let data: GpuSeamlessLayerData | null;
		let fromData: GpuSeamlessLayerData | null = null;
		try {
			[data, fromData] = await Promise.all([load(frame.request), from ? load(from) : null]);
		} catch (error) {
			// An abort is not a failed layer: the placeholder goes, so a later
			// ensureSeamlessLoads can load it instead of finding it skipped.
			if (frame.entries.get(layerDef.domainValue)?.status === 'loading') {
				frame.entries.delete(layerDef.domainValue);
			}
			throw error;
		}
		// superseded by a newer setUrl
		if (this.seamless !== frame && this.pendingSeamless !== frame) return;
		// A sub-layer with one timestep of a held pair only (past its forecast
		// horizon, or a failed load) is left out: drawn alone it would show that
		// timestep whatever the factor.
		if (
			from &&
			(!data || !fromData || geometryKey(fromData.gridUniforms) !== geometryKey(data.gridUniforms))
		) {
			data = null;
		}
		if (data) {
			// Stream the texture upload in chunks before the entry becomes drawable.
			if (this.renderer) {
				const g = data.gridUniforms;
				await this.warmRasterTexture(data.latband, data.values, g, data.stateKey);
				// A mesh that is about to drift takes the field from its lattice too
				if (data.latband && this.seamless?.entries.get(layerDef.domainValue)?.wind) {
					await this.warmRasterTexture(data.latband, data.values, g, undefined, true);
				}
				const directions = data.data.directions;
				if (directions && this.particlesReadDirections(g)) {
					await this.renderer.warmValueTexture(directions, g.nx, g.ny);
				}
				if (data.latband) {
					await this.warmLatbandParticleField(data.latband, data.values, directions);
				}
				if (fromData) {
					await this.warmRasterTexture(data.latband, fromData.values, g, fromData.stateKey);
				}
			}
			if (this.seamless !== frame && this.pendingSeamless !== frame) return;
		}
		frame.entries.set(
			layerDef.domainValue,
			data ? { status: 'loaded', data, from: fromData ?? undefined } : { status: 'skipped' }
		);
		this.map?.triggerRepaint();
		// The wind the blend carries the sub-layer along loads beside it, not
		// before it: a step in time never waits for it (see loadFrameWind).
		if (data) void this.loadEntryWind(frame, layerDef.domainValue, data, load);
	}

	/** The wind of a seamless sub-layer for the advected blend, like loadFrameWind. */
	private async loadEntryWind(
		frame: SeamlessFrame,
		domainValue: string,
		data: GpuSeamlessLayerData,
		load: (request: ParsedRequest, stride?: number) => Promise<GpuSeamlessLayerData | null>
	): Promise<void> {
		let wind: DriftWind | undefined;
		for (const request of frame.windRequests) {
			const unavailable = `${data.domain.value}|${String(request.dataOptions.variable)}`;
			if (this.advectUnavailable.has(unavailable)) continue;
			const loaded = await load(request, windStride(data.gridUniforms)).catch(() => null);
			const direction = loaded?.data.directions;
			if (!loaded || !direction) {
				this.advectUnavailable.add(unavailable);
				continue;
			}
			wind = { speed: loaded.values, direction, gridUniforms: loaded.gridUniforms };
			break;
		}
		const entry = frame.entries.get(domainValue);
		if (!wind || entry?.data !== data) return;
		entry.wind = wind;
		if (!this.renderer) return;
		const g = data.gridUniforms;
		if (data.latband) await this.warmRasterTexture(data.latband, data.values, g, undefined, true);
		await this.warmWindTextures(data.latband, wind);
	}

	/** Whether a native ICON grid draws from its lattice at the current zoom. */
	private latticeDraws(grid: LatBandGrid): boolean {
		const map = this.map;
		if (!map) return false;
		// the node spacing in screen pixels, at the middle of the view
		const worldPx = 512 * 2 ** map.getZoom();
		const cosLat = Math.cos((map.getCenter().lat * Math.PI) / 180);
		const stepPx =
			((latticeStep(grid, DRAW_LATTICE_MAX_NODES) / 360) * worldPx) / Math.max(cosLat, 1e-6);
		return stepPx <= DRAW_LATTICE_MAX_STEP_PX;
	}

	/**
	 * The lattice a native ICON grid draws from, as a regular grid, where the
	 * view is zoomed out too far for its mesh (DRAW_LATTICE_MAX_STEP_PX).
	 * Undefined where the mesh draws, which is also while the lattice is being
	 * built: the layer repaints once it is there.
	 */
	private latbandDrawLattice(grid: LatBandGrid): LatBandLattice | undefined {
		if (!this.latticeDraws(grid)) return undefined;
		const lattice = latbandLattice(grid, DRAW_LATTICE_MAX_NODES);
		if (lattice instanceof LatBandLattice) return lattice;
		this.repaintOnceBuilt(lattice);
		return undefined;
	}

	/**
	 * The lattice the mesh of a native ICON grid takes its drift from in an
	 * advected blend: a mesh cannot be read away from its own points, which is
	 * what carrying a field along the wind does. The same lattice a view
	 * zoomed out draws from. One that is not built yet is not waited for: the
	 * blends until then stay in place.
	 */
	private driftLattice(grid: LatBandGrid): LatBandLattice | undefined {
		const lattice = latbandLattice(grid, DRAW_LATTICE_MAX_NODES);
		if (lattice instanceof LatBandLattice) return lattice;
		this.repaintOnceBuilt(lattice);
		return undefined;
	}

	private repaintOnceBuilt(lattice: Promise<LatBandLattice>): void {
		if (this.latticeWaits.has(lattice)) return;
		this.latticeWaits.add(lattice);
		void lattice.then(() => this.map?.triggerRepaint());
	}

	/**
	 * The data of a request for a frame that can do without it: the value
	 * texture is still on the GPU, kept from an earlier frame of the same file
	 * and variable (keepValueTexture). Going back to that timestep then costs
	 * no read, no decoding and no upload, so a loop over time is limited by the
	 * texture budget alone, not by the decoded fields the host keeps in memory
	 * beside it. Only for a layer that draws from that texture and nothing
	 * else: arrows, particles and the wind of an advected blend sample the
	 * arrays, and a native ICON grid draws from fields derived from them.
	 */
	private keptFrameData(request: ParsedRequest): LoadedOmData | undefined {
		if (!this.renderer || this.arrows || this.particles || this.advectVariables.length > 0) {
			return undefined;
		}
		const { domain, bounds } = request.dataOptions;
		if (domain.grid.type === 'latband') return undefined;
		// Like a loaded state is reused (getOrCreateState): the data of a view
		// that contains the requested one serves it
		const kept = this.renderer.adoptValueTexture(request.fileAndVariableKey, (source) =>
			source.bounds && bounds ? boundsIncluded(bounds, source.bounds) : !source.bounds && !bounds
		);
		if (!kept) return undefined;
		return {
			request,
			domain: domain as Domain,
			data: { values: kept.values, directions: undefined, scaleFactor: kept.source.scaleFactor },
			ranges: kept.source.ranges,
			bounds: kept.source.bounds
		};
	}

	/** The frame whose data is being read again after its kept texture was evicted. */
	private restoring: PlainFrame | undefined;

	/**
	 * The texture a raster draws an array from: of a native ICON grid on
	 * `lattice` its field there, otherwise the array itself on its grid.
	 */
	private rasterTexture(
		lattice: LatBandLattice | undefined,
		values: Float32Array,
		grid: { nx: number; ny: number },
		label?: string
	): WebGLTexture {
		const renderer = this.renderer!;
		if (!lattice) return renderer.getValueTexture(values, grid.nx, grid.ny, label);
		const g = lattice.gridUniforms;
		return renderer.getValueTexture(lattice.field(values), g.nx, g.ny, label);
	}

	/**
	 * Uploads the texture a frame's raster will draw from (rasterTexture) ahead
	 * of its commit. A native ICON grid in a view that draws from its lattice
	 * waits for the lattice here, so its first frame does not have to draw the
	 * mesh.
	 */
	private async warmRasterTexture(
		latband: LatBandGrid | undefined,
		values: Float32Array,
		grid: { nx: number; ny: number },
		label?: string,
		/** What a mesh takes its drift from in an advected blend (driftLattice). */
		drift = false
	): Promise<void> {
		if (latband && drift && !this.latticeDraws(latband)) {
			const lattice = this.driftLattice(latband);
			if (!lattice) return;
			const g = lattice.gridUniforms;
			await this.renderer?.warmValueTexture(lattice.field(values), g.nx, g.ny);
			return;
		}
		if (latband && this.latticeDraws(latband)) {
			const lattice = await latbandLattice(latband, DRAW_LATTICE_MAX_NODES);
			const g = lattice.gridUniforms;
			await this.renderer?.warmValueTexture(lattice.field(values), g.nx, g.ny, label);
			return;
		}
		await this.renderer?.warmValueTexture(values, grid.nx, grid.ny, label);
	}

	/** A native ICON grid's mesh and its polygons around the current view. */
	private latbandMeshDraw(grid: LatBandGrid, interpolation: InterpolationMethod): LatBandMeshDraw {
		const map = this.map!;
		const bounds = map.getBounds();
		// the mean centre spacing in screen pixels, at the middle of the view
		const worldPx = 512 * 2 ** map.getZoom();
		const cosLat = Math.cos((map.getCenter().lat * Math.PI) / 180);
		const cellPx = (grid.spacing * worldPx) / (2 * Math.PI) / Math.max(cosLat, 1e-6);
		return {
			triangulation: grid.triangulation,
			ranges: latbandRanges(grid, [
				bounds.getWest(),
				bounds.getSouth(),
				bounds.getEast(),
				bounds.getNorth()
			]),
			neighbours:
				latbandSmooth(interpolation) && cellPx >= MESH_SMOOTH_MIN_CELL_PX
					? grid.cellNeighbours
					: undefined
		};
	}

	/**
	 * World copies of a native ICON mesh. Its triangles lie in the base world
	 * except those across the antimeridian, which reach just past either edge,
	 * so a copy draws while the view is within a sliver of it.
	 */
	private meshWorldOffsets(projection: GpuDrawOptions['projection']): number[] {
		if (projection.data.projectionTransition > 0) return [0];
		const { minX, maxX } = this.viewMercatorBounds();
		const offsets: number[] = [];
		for (let world = Math.floor(minX - 0.001); world <= Math.floor(maxX + 0.001); world++) {
			offsets.push(world);
		}
		return offsets;
	}

	/**
	 * The viewport in mercator [0..1] coordinates (x unwrapped, so the span
	 * may exceed one world), latitudes clamped to the mercator limit.
	 */
	private viewMercatorBounds(): { minX: number; maxX: number; minY: number; maxY: number } {
		const bounds = this.map!.getBounds();
		return {
			minX: (bounds.getWest() + 180) / 360,
			maxX: (bounds.getEast() + 180) / 360,
			minY: lat2tile(Math.min(85.051129, bounds.getNorth()), 0),
			maxY: lat2tile(Math.max(-85.051129, bounds.getSouth()), 0)
		};
	}

	/** World copies needed to cover the viewport across the antimeridian. */
	private worldOffsets(projection: GpuDrawOptions['projection']): number[] {
		// On the globe (and during the transition) x wraps around the sphere, so a
		// world copy would draw over the base world and double the blended alpha.
		if (projection.data.projectionTransition > 0) return [0];
		if (!this.map) return [0];
		const bounds = this.map.getBounds();
		const first = Math.floor((bounds.getWest() + 180) / 360);
		const last = Math.floor((bounds.getEast() + 180) / 360);
		const offsets: number[] = [];
		for (let world = first; world <= last; world++) {
			offsets.push(world);
		}
		return offsets.length > 0 ? offsets : [0];
	}
}
