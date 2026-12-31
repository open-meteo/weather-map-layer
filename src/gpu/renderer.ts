/**
 * WebGL2 renderer core of the custom map layer. Owns the compiled program
 * variants, the value/LUT textures and the single draw routine.
 *
 * A draw takes 1..N layers (finest-first); a plain domain is the single-layer
 * case, a seamless composite passes one entry per active sub-domain.
 */
import type { LatBandTriangulation } from '../grids/latband/triangulation';
import type { ResolvedClippingOptions } from '../utils/clipping';

import {
	ARROW_FRAGMENT_SOURCE,
	ARROW_INSTANCE_FLOATS,
	ARROW_TEMPLATE,
	arrowVertexSource
} from './arrows';
import { rasterizeClipMask } from './clip-mask';
import { LUT_SIZE, buildColorLut, colorLutKey } from './color-lut';
import type { GpuContourField } from './contour-field';
import type { GpuGridUniforms } from './grid-uniforms';
import { FAN_VERTICES, MESH_TEX_WIDTH } from './latband-mesh';
import type { LatBandMeshDraw } from './latband-mesh';
import { buildProgram, uploadProjectionUniforms, variantKey } from './program';
import {
	LATTICE,
	MISSING_SENTINEL,
	fragmentSource,
	latbandSmooth,
	latbandVertexSource,
	layerUniformNames,
	shaderKey,
	vertexSource
} from './shader-source';
import type { FragmentShaderSpec, LayerShaderSpec, ProjectionShaderData } from './shader-source';
import {
	VISIBILITY_FRAGMENT,
	VISIBILITY_VERTEX_BODY,
	elevationQuad,
	projectPointSource,
	uploadElevationUniforms,
	uploadSurfaceQuad
} from './terrain-elevation';
import type { GpuElevationMap } from './terrain-elevation';

import type { Bounds, DimensionRange, InterpolationMethod, RenderableColorScale } from '../types';

interface ProgramInfo {
	program: WebGLProgram;
	/**
	 * Geometry per mesh density (cells per side). Terrain draws pick the
	 * density per view, so a program serves several.
	 */
	vaos: Map<number, { vao: WebGLVertexArrayObject; indexCount: number }>;
	/** All active uniform locations, by name. */
	uniforms: Map<string, WebGLUniformLocation>;
}

/**
 * A layer's uploaded arrow instances: the renderer can be shared by several
 * layers on one GL context, so this state lives with the layer. VAOs are
 * cached per projection variant.
 */
export interface ArrowInstances {
	buffer: WebGLBuffer;
	capacityBytes: number;
	count: number;
	vaos: Map<string, WebGLVertexArrayObject>;
}

/** Host styling for the in-shader contour isolines. */
export interface GpuContourStyle {
	/** Line RGB 0..1 (plain black or white in practice). */
	color: [number, number, number];
	/** Alpha per modulo class: other, ×moduli[0], ×moduli[1], ×moduli[2]. */
	classAlphas: [number, number, number, number];
	/** Line width in px per modulo class. */
	classWidths: [number, number, number, number];
	/** Level divisors that upgrade a line's class (ascending), e.g. 10/50/100. */
	moduli: [number, number, number];
}

/** A draw's contour pass: the style plus the levels of this request. */
export interface GpuContourDraw extends GpuContourStyle {
	/** Lines at every multiple of this step; 0 when `levels` is explicit. */
	step: number;
	/** Explicit levels (at most 48), e.g. the colour-scale breakpoints. */
	levels: number[];
	/** The lattice the lines are traced on. */
	field: GpuContourField;
	/** Smallest level spacing, for the crowding fade. */
	minGap: number;
	opacity: number;
}

/**
 * The projection uniforms of CustomRenderMethodInput['defaultProjectionData'],
 * feeding the prelude's `projectTile` (mercator, globe and the transition).
 */
export interface GpuProjectionData {
	mainMatrix: ArrayLike<number>;
	fallbackMatrix: ArrayLike<number>;
	tileMercatorCoords: [number, number, number, number];
	clippingPlane: [number, number, number, number];
	projectionTransition: number;
}

interface LutHandle {
	texture: WebGLTexture;
	min: number;
	max: number;
}

/** An uploaded polygon clip mask (see clip-mask.ts). */
interface GpuClipMask {
	texture: WebGLTexture;
	/** (x0, y0, 1/w, 1/h) of the mask rectangle in mercator [0..1] space. */
	rect: [number, number, number, number];
}

/**
 * What the data of a value texture is, for a texture that is kept when its
 * data leaves memory: enough to draw it again without reading that data.
 */
export interface TextureSource {
	/** The ranges of the grid the values cover. */
	ranges: DimensionRange[];
	/** The view the data was read for; undefined for the whole grid. */
	bounds: Bounds | undefined;
	/** Storage scale factor of the values (see `Data.scaleFactor`). */
	scaleFactor: number | undefined;
}

/**
 * `count` values of `values` from `start` on into `target`, with the missing
 * value sentinel in place of every non-finite one and of what lies past the
 * end of the array. `bits` is `target` seen as integers. The values go over
 * in one block copy and the non-finite ones are then found by their bit
 * pattern (all exponent bits set), which takes a third of the time of
 * testing and storing value by value: on a field of several million values
 * that pass was the largest single cost of loading a time step.
 */
export const copyForUpload = (
	values: Float32Array,
	start: number,
	count: number,
	target: Float32Array,
	bits: Uint32Array
): void => {
	const present = Math.max(0, Math.min(count, values.length - start));
	if (present > 0) target.set(values.subarray(start, start + present));
	for (let i = 0; i < present; i++) {
		if ((bits[i] & 0x7f800000) === 0x7f800000) target[i] = MISSING_SENTINEL;
	}
	if (present < count) target.fill(MISSING_SENTINEL, present, count);
};

/**
 * A cached R32F value texture, keyed by its source array's identity. Holds no
 * reference to the array, so the cache never keeps one alive.
 */
interface ValueTextureEntry {
	texture: WebGLTexture;
	nx: number;
	ny: number;
	/** Texture extent (see valueTextureLayout); differs from nx/ny when packed. */
	width: number;
	height: number;
	bytes: number;
	label?: string;
	/** Set on a texture that outlives its data array (see keepValueTexture). */
	source?: TextureSource;
	/** Texture rows uploaded so far; below height while a chunked warm is streaming. */
	uploadedRows: number;
	/** The streaming warm in flight, if any (see warmValueTexture). */
	upload?: Promise<void>;
}

/**
 * Yield until the next frame. Hidden tabs get no animation frames, so a
 * timer keeps a prepare issued in the background moving instead of stalling
 * it until the tab is visible again.
 */
const nextFrame = (): Promise<void> =>
	new Promise((resolve) => {
		const timer = setTimeout(resolve, 100);
		requestAnimationFrame(() => {
			clearTimeout(timer);
			resolve();
		});
	});

const maxTextureSizes = new WeakMap<WebGL2RenderingContext, number>();

/** MAX_TEXTURE_SIZE of a context, queried once per context. */
export const maxTextureSizeOf = (gl: WebGL2RenderingContext): number => {
	let size = maxTextureSizes.get(gl);
	if (size === undefined) {
		size = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
		maxTextureSizes.set(gl, size);
	}
	return size;
};

/**
 * Texture extent for an nx×ny value grid. A grid that exceeds MAX_TEXTURE_SIZE
 * on either axis (world views of fine grids on 4096-texel GPUs) is packed
 * row-major into maxSize-wide texture rows, the layout gaussian grids already
 * use; the shaders unpack it through the layer's `pack` uniform, so the field
 * keeps its full resolution. Undefined when even the packed texture is too tall.
 */
export const valueTextureLayout = (
	nx: number,
	ny: number,
	maxSize: number
): { width: number; height: number; packed: boolean } | undefined => {
	if (nx <= maxSize && ny <= maxSize) return { width: nx, height: ny, packed: false };
	const height = Math.ceil((nx * ny) / maxSize);
	if (height > maxSize) return undefined;
	return { width: maxSize, height, packed: true };
};

export interface GpuLayerDraw {
	gridUniforms: GpuGridUniforms;
	valuesTexture: WebGLTexture;
	/**
	 * Previous-timestep values on the same grid. When every layer of a
	 * multi-layer draw carries one, the whole composite blends temporally by
	 * `mix` (single-layer draws use GpuDrawOptions.prevTexture instead).
	 */
	prevTexture?: WebGLTexture;
	/**
	 * Reveal factor 0..1 (default 1) scaling this layer's blend weight in a
	 * multi-layer composite: a sub-layer joining or leaving (lazy load, zoom
	 * crossing its range) morphs against the coarser field instead of popping.
	 * Ignored on the coarsest layer (it seeds the composite).
	 */
	reveal?: number;
	/** A native ICON grid's mesh and the part of it in view (gridKind 'latband'; single layer). */
	mesh?: LatBandMeshDraw;
	/**
	 * The wind that carries this layer's field through an advected blend
	 * (GpuDrawOptions.advect): speed in m/s and the direction it comes from,
	 * on a grid of the same kind as the layer's.
	 */
	wind?: {
		gridUniforms: GpuGridUniforms;
		magnitudeTexture: WebGLTexture;
		directionTexture: WebGLTexture;
	};
	/**
	 * For a `mesh`: the field of both timesteps and its wind on a lattice of
	 * the grid, which the mesh takes its drift from in an advected blend.
	 */
	lattice?: {
		gridUniforms: GpuGridUniforms;
		valuesTexture: WebGLTexture;
		prevTexture: WebGLTexture;
		wind: { magnitudeTexture: WebGLTexture; directionTexture: WebGLTexture };
	};
}

/** A mesh's textures (see latbandVertexSource). */
interface GpuLatBandMesh {
	points: WebGLTexture;
	polygons: WebGLTexture;
	centres: WebGLTexture;
	/** Uploaded with the first draw of a smooth patch (LatBandMeshDraw.neighbours). */
	neighbours?: WebGLTexture;
}

export interface GpuDrawOptions {
	/**
	 * MapLibre custom-layer projection support: the per-projection vertex prelude
	 * and its uniforms. Renders correctly on mercator, globe and the transition.
	 */
	projection: {
		shaderData: ProjectionShaderData;
		data: GpuProjectionData;
		/**
		 * Terrain elevation map: vertices lift onto the ground surface and the
		 * quad is clipped to the map's rectangle (the part of the world with
		 * terrain in view), where the mesh is dense enough to follow the relief.
		 */
		elevation?: GpuElevationMap;
	};
	/** Finest-first; a plain (non-seamless) domain passes exactly one. */
	layers: GpuLayerDraw[];
	interpolation: InterpolationMethod;
	/** Previous-timestep texture for in-shader temporal blending (single layer only). */
	prevTexture?: WebGLTexture;
	/** Blend factor: 0 = previous texture, 1 = current. Default 1. */
	mix?: number;
	lut: LutHandle;
	halfQuantum: number;
	opacity: number;
	/** Clip bounds [west, south, east, north]; west past east crosses the antimeridian. */
	clipBounds?: Bounds;
	/** Optional polygon clip mask multiplied into the output. */
	clipMask?: GpuClipMask;
	/**
	 * Wind-advected temporal blend: the degrees of latitude a wind of 1 m/s
	 * covers since the previous timestep and until the next. Takes effect
	 * where every layer is a lattice with its `wind` and a previous texture.
	 */
	advect?: { sincePrevious: number; untilNext: number };
	/** Whole-world x offsets to draw (antimeridian copies). Default [0]. */
	worldOffsets?: number[];
	/** Isoline pass over the contour lattice (set opacity 0 for a lines-only draw). */
	contours?: GpuContourDraw;
	/** Write the values for the contour lattice instead of colours (contour-field.ts). */
	field?: boolean;
}

export const layerSpecOf = (layer: Pick<GpuLayerDraw, 'gridUniforms'>): LayerShaderSpec => ({
	gridKind: layer.gridUniforms.gridKind,
	projectionName: layer.gridUniforms.projectionName
});

/**
 * Upload one layer's grid-geometry uniforms (everything the generated
 * sampling functions read except the value texture itself, which the caller
 * binds under its own name). Shared by the raster draw and the
 * particle-update pass.
 */
export const uploadGridLayerUniforms = (
	gl: WebGL2RenderingContext,
	u: (name: string) => WebGLUniformLocation | null,
	i: number,
	layer: Pick<GpuLayerDraw, 'gridUniforms' | 'reveal'>
): void => {
	const g = layer.gridUniforms;
	const names = layerUniformNames(i);

	// The uniform only exists for the finer layers of a multi-layer composite;
	// elsewhere the null location makes this a no-op. Must always be set — a
	// float uniform defaults to 0, which would blank the layer entirely.
	gl.uniform1f(u(names.reveal), layer.reveal ?? 1);

	// Same layout decision as the value texture upload: a packed texture
	// changes the gaussian texel row width and switches rect grids to the
	// row-major unpacking in readValue.
	const layout = valueTextureLayout(g.nx, g.ny, maxTextureSizeOf(gl));
	const packWidth = layout?.packed ? layout.width : 0;
	if (g.gridKind === 'gaussian') {
		gl.uniform4i(u(names.gauss), g.gauss[0], g.gauss[1], packWidth || g.gauss[2], g.gauss[3]);
	} else {
		gl.uniform2i(u(names.n), g.nx, g.ny);
		gl.uniform1i(u(names.pack), packWidth);
		gl.uniform2f(u(names.origin), g.originX, g.originY);
		gl.uniform2f(u(names.delta), g.dx, g.dy);
		if (g.gridKind === 'projected') {
			gl.uniform4f(u(names.projA), g.projA[0], g.projA[1], g.projA[2], g.projA[3]);
			gl.uniform4f(u(names.projB), g.projB[0], g.projB[1], g.projB[2], g.projB[3]);
		} else {
			gl.uniform2i(u(names.flags), g.lonWrap ? 1 : 0, g.wrapLastCellDouble ? 1 : 0);
		}
	}
};

/**
 * Depth pre-pass fragment stage: besides the depth it writes the ground's
 * mercator position, giving a screen-space ground map (RG32F; cleared to 0,
 * so y = 0 marks pixels without ground) that the particles respawn from on
 * tilted views.
 */
const GROUND_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
in vec2 v_mercator;
out vec4 outColor;
void main() {
	outColor = vec4(v_mercator, 1.0, 1.0);
}
`;

export class WeatherGpuRenderer {
	private gl: WebGL2RenderingContext;
	private programs = new Map<string, ProgramInfo>();
	/** Terrain depth pre-pass / visibility programs per projection variant. */
	private depthPrograms = new Map<string, ProgramInfo>();
	private visibilityPrograms = new Map<string, ProgramInfo>();
	/** Subdivided quad meshes by cells per side. */
	private meshBuffers = new Map<
		number,
		{
			vertices: WebGLBuffer;
			indices: WebGLBuffer;
			indexCount: number;
		}
	>();

	private arrowPrograms = new Map<
		string,
		{ program: WebGLProgram; uniforms: Map<string, WebGLUniformLocation> }
	>();
	private arrowTemplateBuffer: WebGLBuffer | null = null;

	// Value textures keyed by the source Float32Array identity: the protocol
	// state caches one array per variable/timestep, so identity is a stable key.
	// Weakly: every read yields fresh arrays, so once the state cache drops an
	// array its texture can never be hit again, and a strong key would only
	// keep the array (and its SharedArrayBuffer) alive. The finalizer frees the
	// texture of a collected array; the rest is LRU-evicted by a byte budget:
	// at global views a single O1280 texture is ~26 MB, and an unbounded count
	// would exhaust VRAM during animation loops (failed allocations sample as
	// uninitialised-memory noise on real drivers).
	private valueTextures = new WeakMap<Float32Array, ValueTextureEntry>();
	/** The entries holding a texture, oldest use first. */
	private residentTextures = new Set<ValueTextureEntry>();
	private textureFinalizer = new FinalizationRegistry<ValueTextureEntry>((entry) =>
		this.deleteValueTexture(entry)
	);
	/** URL-state key -> texture entry, for residency queries. */
	private textureLabels = new Map<string, ValueTextureEntry>();
	private valueTextureBytes = 0;
	private valueTextureBudget: number;
	static readonly DEFAULT_TEXTURE_CACHE_MB = 256;

	private lutTextures = new Map<string, LutHandle>();
	private static readonly LUT_CACHE_MAX = 8;

	// Clip masks keyed by the resolved clipping identity (parse-request caches
	// one resolution per options object, so identity is stable across frames).
	private clipMasks = new Map<ResolvedClippingOptions, GpuClipMask | undefined>();
	private static readonly CLIP_MASK_CACHE_MAX = 2;

	// Native ICON meshes keyed by the grid's triangulation (one per grid):
	// uploaded once, every view draws its part. A composite draws the meshes
	// of all its layers in every frame (three for ICON), which therefore have
	// to stay; one more keeps the grid of a domain just left. No more than
	// that: a global grid's mesh alone is about 80 MB.
	private latbandMeshes = new Map<LatBandTriangulation, GpuLatBandMesh>();
	private static readonly LATBAND_MESH_CACHE_MAX = 4;
	/** Bound for the attribute-less mesh draws (the vertices are pulled). */
	private emptyVao: WebGLVertexArrayObject | null = null;

	private contourLevelScratch = new Float32Array(48);

	constructor(gl: WebGL2RenderingContext, options: { textureCacheMb?: number } = {}) {
		this.gl = gl;
		this.valueTextureBudget =
			(options.textureCacheMb ?? WeatherGpuRenderer.DEFAULT_TEXTURE_CACHE_MB) * 1024 * 1024;
	}

	/** Bytes of cached value textures, the configured budget, and the count. */
	getMemoryUsage(): { bytes: number; budgetBytes: number; textures: number } {
		return {
			bytes: this.valueTextureBytes,
			budgetBytes: this.valueTextureBudget,
			textures: this.residentTextures.size
		};
	}

	/** Raise (never lower below use) the value-texture budget at runtime. */
	setTextureBudget(mb: number): void {
		this.valueTextureBudget = Math.max(this.valueTextureBudget, mb * 1024 * 1024);
	}

	/** True when a texture labelled with this URL-state key is resident. */
	hasTextureForLabel(label: string): boolean {
		const entry = this.textureLabels.get(label);
		return entry !== undefined && this.residentTextures.has(entry);
	}

	/** The resident texture entry of a data array, if any. */
	private residentEntry(
		values: Float32Array,
		nx: number,
		ny: number
	): ValueTextureEntry | undefined {
		const entry = this.valueTextures.get(values);
		if (!entry || !this.residentTextures.has(entry) || entry.nx !== nx || entry.ny !== ny) {
			return undefined;
		}
		// Re-insert to keep insertion order as LRU order
		this.residentTextures.delete(entry);
		this.residentTextures.add(entry);
		return entry;
	}

	/** Whether the texture of a data array is resident, without counting as a use of it. */
	hasValueTexture(values: Float32Array): boolean {
		const entry = this.valueTextures.get(values);
		return entry !== undefined && this.residentTextures.has(entry);
	}

	/**
	 * Keep the texture of `values` when the array is collected, until the
	 * budget evicts it: the data behind `label` can be read again at any time,
	 * and with it the same texture would only be uploaded once more. A host
	 * stepping through time keeps few decoded fields in memory; this lets the
	 * steps it comes back to draw from the GPU's copy instead (see
	 * adoptValueTexture).
	 */
	keepValueTexture(values: Float32Array, source: TextureSource): void {
		const entry = this.valueTextures.get(values);
		if (!entry || !entry.label || !this.residentTextures.has(entry)) return;
		entry.source = source;
		this.textureFinalizer.unregister(entry);
	}

	/**
	 * The texture kept for `label`, if it is resident, complete and `accept`s
	 * its source: a stand-in for the data array, which every texture lookup
	 * takes in its place, with what the texture holds. The stand-in is empty:
	 * the values themselves are on the GPU only.
	 */
	adoptValueTexture(
		label: string,
		accept: (source: TextureSource) => boolean
	): { values: Float32Array; source: TextureSource } | undefined {
		const entry = this.textureLabels.get(label);
		if (!entry?.source || !this.residentTextures.has(entry)) return undefined;
		if (entry.uploadedRows < entry.height || !accept(entry.source)) return undefined;
		const values = new Float32Array(0);
		this.valueTextures.set(values, entry);
		// Re-insert to keep insertion order as LRU order
		this.residentTextures.delete(entry);
		this.residentTextures.add(entry);
		return { values, source: entry.source };
	}

	/** Upload (or reuse) the R32F value texture for a data array. */
	getValueTexture(values: Float32Array, nx: number, ny: number, label?: string): WebGLTexture {
		const cached = this.residentEntry(values, nx, ny);
		if (cached) {
			this.labelTexture(cached, label);
			// A chunked warm may still be streaming this entry; the caller samples
			// the texture this frame, so the rest goes up right now.
			while (cached.uploadedRows < cached.height) this.uploadValueRows(cached, values);
			return cached.texture;
		}

		const maxSize = maxTextureSizeOf(this.gl);
		const layout = valueTextureLayout(nx, ny, maxSize);
		if (!layout) {
			throw new Error(`gpu: grid ${nx}x${ny} exceeds MAX_TEXTURE_SIZE ${maxSize} even when packed`);
		}
		const { width, height } = layout;

		const bytes = width * height * 4;
		// Evict to budget before allocating (never evicting what a current draw
		// uses: everything a draw binds it fetched via this call in the same
		// frame, so those entries are the most recent).
		this.evictValueTextures(this.valueTextureBudget - bytes);

		let texture = this.allocValueTextureStorage(width, height);
		if (!texture) {
			// Allocation failed (VRAM exhausted): drop the whole cache and retry
			// once — corrupt sampling from a failed allocation must never persist.
			this.evictValueTextures(0);
			texture = this.allocValueTextureStorage(width, height);
			if (!texture) throw new Error(`gpu: value texture allocation failed (${width}x${height})`);
		}

		const entry: ValueTextureEntry = { texture, nx, ny, width, height, bytes, uploadedRows: 0 };
		this.addValueTexture(values, entry, label);
		// All rows right away, through the chunk scratch: no full-size copy.
		while (entry.uploadedRows < height) this.uploadValueRows(entry, values);
		return texture;
	}

	/** Texels above which a warm upload streams in chunks instead of one call
	 *  (~1 MB of R32F — mobile viewport crops land in the chunked path too). */
	private static readonly WARM_SYNC_TEXELS = 1 << 18;
	/** Texels per streamed chunk (~2 MB of R32F per texSubImage2D). */
	private static readonly WARM_CHUNK_TEXELS = 1 << 19;
	/** Reused sanitize scratch: one allocation instead of one per upload — the
	 *  multi-MB churn showed up as GC pauses on mobile data loads. */
	private warmScratch = new Float32Array(0);
	private warmScratchBits = new Uint32Array(0);

	/**
	 * Upload (or reuse) the value texture like getValueTexture, but stream
	 * large grids in row chunks across animation frames: a single texImage2D
	 * of a world-view grid blocks a mobile main thread for a visible moment.
	 * Meant for the prepare phase: the entry registers up front so repeated
	 * warms and the later commit reuse it, and this resolves only once every
	 * row is up. A warm of an entry another prepare is still streaming waits
	 * for that stream; a getValueTexture meanwhile finishes it synchronously.
	 * Best-effort: a texture that cannot be created here fails again in the
	 * draw's getValueTexture, where the layer reports it.
	 */
	async warmValueTexture(
		values: Float32Array,
		nx: number,
		ny: number,
		label?: string
	): Promise<void> {
		const cached = this.residentEntry(values, nx, ny);
		if (cached) {
			this.labelTexture(cached, label);
			if (cached.upload) await cached.upload;
			return;
		}
		const layout = valueTextureLayout(nx, ny, maxTextureSizeOf(this.gl));
		if (!layout) return;
		const { width, height } = layout;
		const texels = width * height;
		if (
			texels <= WeatherGpuRenderer.WARM_SYNC_TEXELS ||
			typeof requestAnimationFrame === 'undefined'
		) {
			try {
				this.getValueTexture(values, nx, ny, label);
			} catch {
				// Reported by the draw that needs it (see above).
			}
			return;
		}

		const bytes = texels * 4;
		this.evictValueTextures(this.valueTextureBudget - bytes);

		let texture = this.allocValueTextureStorage(width, height);
		if (!texture) {
			this.evictValueTextures(0);
			texture = this.allocValueTextureStorage(width, height);
			if (!texture) return;
		}
		const entry: ValueTextureEntry = { texture, nx, ny, width, height, bytes, uploadedRows: 0 };
		this.addValueTexture(values, entry, label);

		entry.upload = (async () => {
			try {
				while (entry.uploadedRows < height) {
					// Evicted mid-warm (budget pressure): the texture is gone; a later
					// getValueTexture re-uploads it synchronously.
					if (!this.residentTextures.has(entry)) return;
					this.uploadValueRows(entry, values);
					if (entry.uploadedRows < height) await nextFrame();
				}
			} finally {
				entry.upload = undefined;
			}
		})();
		await entry.upload;
	}

	/**
	 * Upload the next row chunk of an entry. NaN behaviour in float textures
	 * varies per driver, so missing values go up as a large finite sentinel;
	 * texels past the end of the array (gaussian packing, the tail of a packed
	 * texture) too.
	 */
	private uploadValueRows(entry: ValueTextureEntry, values: Float32Array): void {
		const gl = this.gl;
		// Texture rows: grid rows, or maxSize-wide runs of a packed grid.
		const width = entry.width;
		const rowsPerChunk = Math.max(1, Math.floor(WeatherGpuRenderer.WARM_CHUNK_TEXELS / width));
		if (this.warmScratch.length < rowsPerChunk * width) {
			this.warmScratch = new Float32Array(rowsPerChunk * width);
			this.warmScratchBits = new Uint32Array(this.warmScratch.buffer);
		}
		const scratch = this.warmScratch;
		const row = entry.uploadedRows;
		const rows = Math.min(rowsPerChunk, entry.height - row);
		const start = row * width;
		const count = rows * width;
		copyForUpload(values, start, count, scratch, this.warmScratchBits);
		gl.bindTexture(gl.TEXTURE_2D, entry.texture);
		gl.texSubImage2D(
			gl.TEXTURE_2D,
			0,
			0,
			row,
			width,
			rows,
			gl.RED,
			gl.FLOAT,
			scratch.subarray(0, count)
		);
		entry.uploadedRows = row + rows;
	}

	/** Immutable R32F storage for the chunked uploads; null when allocation fails. */
	private allocValueTextureStorage(nx: number, ny: number): WebGLTexture | null {
		const gl = this.gl;
		const texture = gl.createTexture();
		if (!texture) return null;
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.getError();
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, nx, ny);
		if (gl.getError() !== gl.NO_ERROR) {
			gl.deleteTexture(texture);
			return null;
		}
		this.initValueTextureStorage(texture);
		return texture;
	}

	private warmClearFbo: WebGLFramebuffer | null = null;
	private warmClearSupported: boolean | undefined;

	/**
	 * Explicitly initialize fresh storage from the GPU side: the chunked
	 * uploads fill it with partial texSubImage2D calls, and the browser must
	 * otherwise lazily clear the whole texture at the first one (a console
	 * warning, and a forced clear it flags as potentially slow). Filled with
	 * the missing sentinel so never-uploaded texels sample as "no data".
	 * Needs R32F to be renderable (EXT_color_buffer_float — present wherever
	 * the particle pass runs); without it the browser's lazy clear applies.
	 */
	private initValueTextureStorage(texture: WebGLTexture): void {
		const gl = this.gl;
		this.warmClearSupported ??= gl.getExtension('EXT_color_buffer_float') !== null;
		if (!this.warmClearSupported) return;
		this.warmClearFbo ??= gl.createFramebuffer();
		if (!this.warmClearFbo) return;
		const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
		const scissor = gl.isEnabled(gl.SCISSOR_TEST);
		const mask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
		if (scissor) gl.disable(gl.SCISSOR_TEST);
		gl.colorMask(true, true, true, true);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.warmClearFbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
			gl.clearBufferfv(gl.COLOR, 0, [MISSING_SENTINEL, 0, 0, 0]);
		}
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
		gl.colorMask(mask[0], mask[1], mask[2], mask[3]);
		if (scissor) gl.enable(gl.SCISSOR_TEST);
	}

	/** Register a fresh entry; its texture goes when the array is collected. */
	private addValueTexture(
		values: Float32Array,
		entry: ValueTextureEntry,
		label: string | undefined
	): void {
		this.valueTextures.set(values, entry);
		this.residentTextures.add(entry);
		this.valueTextureBytes += entry.bytes;
		this.textureFinalizer.register(values, entry, entry);
		this.labelTexture(entry, label);
	}

	private labelTexture(entry: ValueTextureEntry, label: string | undefined): void {
		if (!label || entry.label === label) return;
		entry.label = label;
		this.textureLabels.set(label, entry);
	}

	/**
	 * A draw binds up to ~9 textures fetched one after another in the same
	 * frame; the most recent entries must survive eviction or a batch could
	 * delete a texture it is about to bind. (targetBytes 0 = full clear.)
	 */
	private static readonly MIN_RESIDENT_TEXTURES = 12;

	/** Evict least-recently-used value textures until at most `targetBytes` remain. */
	private evictValueTextures(targetBytes: number): void {
		const keepCount = targetBytes <= 0 ? 0 : WeatherGpuRenderer.MIN_RESIDENT_TEXTURES;
		for (const entry of this.residentTextures) {
			if (this.valueTextureBytes <= Math.max(0, targetBytes)) break;
			if (this.residentTextures.size <= keepCount) break;
			this.deleteValueTexture(entry);
		}
	}

	/** Free a resident entry's texture (evicted, or its array was collected). */
	private deleteValueTexture(entry: ValueTextureEntry): void {
		if (!this.residentTextures.delete(entry)) return;
		this.textureFinalizer.unregister(entry);
		this.gl.deleteTexture(entry.texture);
		this.valueTextureBytes -= entry.bytes;
		if (entry.label && this.textureLabels.get(entry.label) === entry) {
			this.textureLabels.delete(entry.label);
		}
	}

	/**
	 * Rasterise (or reuse) the polygon clip mask for resolved clipping options.
	 * Returns undefined when the options carry no polygons.
	 */
	getClipMask(clipping: ResolvedClippingOptions): GpuClipMask | undefined {
		if (this.clipMasks.has(clipping)) return this.clipMasks.get(clipping);

		const gl = this.gl;
		let mask: GpuClipMask | undefined;
		const source = rasterizeClipMask(clipping);
		if (source) {
			const texture = gl.createTexture();
			if (texture) {
				gl.bindTexture(gl.TEXTURE_2D, texture);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source.canvas);
				mask = { texture, rect: source.rect };
			}
		}

		this.clipMasks.set(clipping, mask);
		while (this.clipMasks.size > WeatherGpuRenderer.CLIP_MASK_CACHE_MAX) {
			const oldest = this.clipMasks.keys().next().value!;
			const evicted = this.clipMasks.get(oldest);
			if (evicted) gl.deleteTexture(evicted.texture);
			this.clipMasks.delete(oldest);
		}
		return mask;
	}

	/** Upload (or reuse) a native ICON mesh's textures. */
	private getLatBandMesh(triangulation: LatBandTriangulation): GpuLatBandMesh {
		const cached = this.latbandMeshes.get(triangulation);
		if (cached) {
			this.latbandMeshes.delete(triangulation);
			this.latbandMeshes.set(triangulation, cached);
			return cached;
		}
		const gl = this.gl;
		// The mesh and its values are indexed in rows of this fixed width, in the
		// shader too: a context that cannot hold such a texture cannot draw it.
		if (maxTextureSizeOf(gl) < MESH_TEX_WIDTH) {
			throw new Error(`gpu: a native grid needs MAX_TEXTURE_SIZE ${MESH_TEX_WIDTH}`);
		}
		const { mercator, polygons, centres } = triangulation;
		const gpuMesh: GpuLatBandMesh = {
			points: this.meshTexture(mercator, 2, gl.RG32F, gl.RG, gl.FLOAT),
			polygons: this.meshTexture(polygons, 4, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT),
			centres: this.meshTexture(centres, 2, gl.RG32F, gl.RG, gl.FLOAT)
		};
		this.latbandMeshes.set(triangulation, gpuMesh);
		while (this.latbandMeshes.size > WeatherGpuRenderer.LATBAND_MESH_CACHE_MAX) {
			const [oldest, evicted] = this.latbandMeshes.entries().next().value!;
			gl.deleteTexture(evicted.points);
			gl.deleteTexture(evicted.polygons);
			gl.deleteTexture(evicted.centres);
			gl.deleteTexture(evicted.neighbours ?? null);
			this.latbandMeshes.delete(oldest);
		}
		return gpuMesh;
	}

	/**
	 * One of a mesh's tables as a texture, MESH_TEX_WIDTH texels a row. The
	 * integer tables go four values to a texel, whatever they hold per polygon
	 * or cell (the shader unpacks them): a three-channel 32-bit texture is
	 * stored with four on most drivers, a quarter of it unused.
	 */
	private meshTexture(
		data: Float32Array | Uint32Array,
		channels: number,
		internalFormat: number,
		format: number,
		type: number
	): WebGLTexture {
		const gl = this.gl;
		const texture = gl.createTexture();
		if (!texture) throw new Error('gpu: could not create mesh texture');
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		// Whole rows, then the rest of the last one: straight from the (shared)
		// arrays, no padded copy but of a last texel the values do not fill.
		const texels = Math.ceil(data.length / channels);
		const rows = Math.floor(texels / MESH_TEX_WIDTH);
		const rest = texels - rows * MESH_TEX_WIDTH;
		gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, MESH_TEX_WIDTH, rows + (rest > 0 ? 1 : 0));
		if (rows > 0) {
			gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MESH_TEX_WIDTH, rows, format, type, data, 0);
		}
		if (rest > 0) {
			const offset = rows * MESH_TEX_WIDTH * channels;
			if (data.length - offset === rest * channels) {
				gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows, rest, 1, format, type, data, offset);
			} else {
				const last = new (data.constructor as Uint32ArrayConstructor)(rest * channels);
				last.set(data.subarray(offset));
				gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows, rest, 1, format, type, last, 0);
			}
		}
		return texture;
	}

	/** Bake (or reuse) the colour LUT texture for a scale. */
	getLut(scale: RenderableColorScale, blend: boolean): LutHandle {
		const key = colorLutKey(scale, blend);
		const cached = this.lutTextures.get(key);
		if (cached) {
			this.lutTextures.delete(key);
			this.lutTextures.set(key, cached);
			return cached;
		}

		const gl = this.gl;
		const lut = buildColorLut(scale, blend);
		const texture = gl.createTexture();
		if (!texture) throw new Error('gpu: could not create LUT texture');
		const filter = blend ? gl.LINEAR : gl.NEAREST;
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA,
			lut.data.length / 4,
			1,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			lut.data
		);

		const handle: LutHandle = { texture, min: lut.min, max: lut.max };
		this.lutTextures.set(key, handle);
		if (this.lutTextures.size > WeatherGpuRenderer.LUT_CACHE_MAX) {
			const oldestKey = this.lutTextures.keys().next().value!;
			gl.deleteTexture(this.lutTextures.get(oldestKey)!.texture);
			this.lutTextures.delete(oldestKey);
		}
		return handle;
	}

	draw(opts: GpuDrawOptions): void {
		const gl = this.gl;
		const layers = opts.layers;
		const multiTemporal = layers.length > 1 && layers.every((layer) => layer.prevTexture);
		const spec: FragmentShaderSpec = {
			layers: layers.map(layerSpecOf),
			interpolation: opts.interpolation,
			temporal: multiTemporal,
			contours: opts.contours !== undefined,
			field: opts.field === true,
			clipMask: opts.clipMask !== undefined,
			advect:
				opts.advect !== undefined &&
				(layers[0].mesh ? layers[0].lattice !== undefined : layers.every((layer) => layer.wind)) &&
				(layers.length > 1
					? multiTemporal
					: (opts.prevTexture ?? layers[0].prevTexture) !== undefined)
		};
		const projection = opts.projection;
		const elevation = projection.elevation;
		const info = this.getProgram(spec, projection.shaderData, elevation !== undefined);
		const u = (name: string): WebGLUniformLocation | null => info.uniforms.get(name) ?? null;
		// A native ICON grid draws its mesh's triangles in view, pulling the
		// vertices from textures; every other grid draws the subdivided quad.
		const mesh = layers[0].mesh;
		const geometry = mesh
			? undefined
			: this.getGeometry(info, elevation?.meshN ?? WeatherGpuRenderer.MESH_N);
		// Before the units are assigned: a first upload rebinds the active one.
		const gpuMesh = mesh ? this.getLatBandMesh(mesh.triangulation) : undefined;
		if (mesh?.neighbours && gpuMesh) {
			gpuMesh.neighbours ??= this.meshTexture(
				mesh.neighbours,
				4,
				gl.RGBA32UI,
				gl.RGBA_INTEGER,
				gl.UNSIGNED_INT
			);
		}

		gl.useProgram(info.program);
		this.emptyVao ??= gl.createVertexArray();
		gl.bindVertexArray(geometry ? geometry.vao : this.emptyVao);

		// Texture unit assignment: per-layer values, then the LUT and the
		// single-layer temporal-blend texture.
		let unit = 0;
		const bindTexture = (name: string, texture: WebGLTexture): void => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.uniform1i(u(name), unit);
			unit++;
		};

		for (let i = 0; i < layers.length; i++) {
			bindTexture(layerUniformNames(i).values, layers[i].valuesTexture);
			if (!mesh) uploadGridLayerUniforms(gl, u, i, layers[i]);
		}
		if (mesh && gpuMesh) {
			bindTexture('u_meshPolygons', gpuMesh.polygons);
			bindTexture('u_meshCentres', gpuMesh.centres);
			bindTexture('u_meshPoints', gpuMesh.points);
			if (latbandSmooth(opts.interpolation)) {
				// Only read while the patch is drawn (u_meshSmooth); until then
				// the sampler is given another unsigned texture
				bindTexture(
					'u_meshNeighbours',
					(mesh.neighbours && gpuMesh.neighbours) || gpuMesh.polygons
				);
				gl.uniform1f(u('u_meshSmooth'), mesh.neighbours ? 1 : 0);
			}
			gl.uniform1i(u('u_meshWidth'), MESH_TEX_WIDTH);
			gl.uniform1i(u('u_valuesWidth'), layers[0].gridUniforms.nx);
		}

		bindTexture('u_lut', opts.lut.texture);
		if (layers.length === 1) {
			// A one-layer seamless composite carries its blend state per layer.
			const prevTexture = opts.prevTexture ?? layers[0].prevTexture;
			bindTexture('u_valuesPrev', prevTexture ?? layers[0].valuesTexture);
			gl.uniform1f(u('u_mix'), prevTexture ? (opts.mix ?? 1) : 1);
		} else if (multiTemporal) {
			for (let i = 0; i < layers.length; i++) {
				bindTexture(`u_valuesPrev${i}`, layers[i].prevTexture!);
			}
			gl.uniform1f(u('u_mix'), opts.mix ?? 1);
		}

		if (spec.advect && opts.advect) {
			const lattice = layers[0].mesh && layers[0].lattice;
			if (lattice) {
				bindTexture('u_latticeValues', lattice.valuesTexture);
				bindTexture('u_latticePrev', lattice.prevTexture);
				bindTexture('u_latticeWindMagnitude', lattice.wind.magnitudeTexture);
				bindTexture('u_latticeWindDirection', lattice.wind.directionTexture);
				uploadGridLayerUniforms(gl, u, LATTICE, lattice);
			} else {
				layers.forEach((layer, i) => {
					bindTexture(`u_windMagnitude${i}`, layer.wind!.magnitudeTexture);
					bindTexture(`u_windDirection${i}`, layer.wind!.directionTexture);
					uploadGridLayerUniforms(gl, u, layers.length + i, layer.wind!);
				});
			}
			gl.uniform2f(u('u_advect'), opts.advect.sincePrevious, opts.advect.untilNext);
		}

		uploadProjectionUniforms(gl, u, projection.data);
		if (elevation) {
			uploadElevationUniforms(gl, u, elevation, unit++);
		}
		const quad = unionQuad(layers.map((layer) => layer.gridUniforms.quad));

		gl.uniform4f(
			u('u_lutRange'),
			opts.lut.min,
			1 / (opts.lut.max - opts.lut.min),
			0.5 / LUT_SIZE,
			1 - 1 / LUT_SIZE
		);
		gl.uniform1f(u('u_halfQuantum'), opts.halfQuantum);
		gl.uniform1f(u('u_opacity'), opts.opacity);

		const contours = opts.contours;
		if (contours) {
			this.contourLevelScratch.fill(0);
			this.contourLevelScratch.set(contours.levels.slice(0, 48));
			gl.uniform1fv(u('u_contourLevels'), this.contourLevelScratch);
			gl.uniform1i(u('u_contourCount'), Math.min(contours.levels.length, 48));
			gl.uniform1f(u('u_contourStep'), contours.step);
			gl.uniform1f(u('u_contourMinGap'), contours.minGap);
			gl.uniform3f(u('u_contourColor'), ...contours.color);
			gl.uniform4f(u('u_contourAlpha'), ...contours.classAlphas);
			gl.uniform4f(u('u_contourWidth'), ...contours.classWidths);
			gl.uniform3f(u('u_contourMods'), ...contours.moduli);
			gl.uniform1f(u('u_contourOpacity'), contours.opacity);
			bindTexture('u_contourField', contours.field.texture);
			gl.uniform4f(u('u_contourFieldRect'), ...contours.field.rect);
			gl.uniform3i(
				u('u_contourFieldSize'),
				contours.field.size[0],
				contours.field.size[1],
				contours.field.wrap ? 1 : 0
			);
		}

		const clip = opts.clipBounds;
		if (clip) {
			gl.uniform4f(u('u_clipBounds'), clip[0], clip[1], clip[2], clip[3]);
		} else {
			gl.uniform4f(u('u_clipBounds'), -1e9, -1e9, 1e9, 1e9);
		}
		if (opts.clipMask) {
			bindTexture('u_clipMask', opts.clipMask.texture);
			gl.uniform4f(u('u_clipMaskRect'), ...opts.clipMask.rect);
		}

		if (mesh && gpuMesh) {
			for (const offset of opts.worldOffsets ?? [0]) {
				gl.uniform1f(u('u_worldOffset'), offset);
				if (elevation) uploadSurfaceQuad(gl, u, elevation, offset);
				// The first polygon as a uniform rather than drawArrays' first:
				// gl_VertexID then counts from zero on every implementation.
				for (let i = 0; i < mesh.ranges.length; i += 2) {
					gl.uniform1i(u('u_polygonOffset'), mesh.ranges[i]);
					gl.drawArrays(gl.TRIANGLES, 0, FAN_VERTICES * mesh.ranges[i + 1]);
				}
			}
			gl.bindVertexArray(null);
			return;
		}

		for (const offset of opts.worldOffsets ?? [0]) {
			// Over terrain the mesh spans exactly the elevation map's rectangle
			// (the view's terrain), whatever the data crop: a crop far larger
			// than the view (a global grid, a seamless composite's world-wide
			// base) would spread the mesh cells too thin to follow the relief,
			// and the depth pre-pass (drawSurfaceDepth) must rasterize the very
			// same triangles for its LEQUAL test to pass. The fragment shader
			// samples by mercator position, so the quad changes nothing else.
			// The rectangle lies in the view's world copies, hence the offset.
			let q = quad;
			if (elevation) {
				q = elevationQuad(elevation.bounds, offset);
				if (q[2] <= q[0] + 1e-9 || q[3] <= q[1] + 1e-9) continue;
				if (q[2] <= quad[0] || q[0] >= quad[2] || q[3] <= quad[1] || q[1] >= quad[3]) continue;
			}
			gl.uniform4f(u('u_quad'), q[0], q[1], q[2], q[3]);
			gl.uniform1f(u('u_worldOffset'), offset);
			gl.drawElements(gl.TRIANGLES, geometry!.indexCount, gl.UNSIGNED_INT, 0);
		}

		gl.bindVertexArray(null);
	}

	/**
	 * Depth pre-pass of the terrain surface (see surface-target.ts): the
	 * elevated mesh over the elevation map's rectangle, writing depth and the
	 * ground map. Uses the colour passes' vertex shader so the rasterized
	 * depths coincide.
	 */
	drawSurfaceDepth(
		projection: NonNullable<GpuDrawOptions['projection']>,
		worldOffsets: number[]
	): void {
		const elevation = projection.elevation;
		if (!elevation) return;
		const gl = this.gl;
		const info = this.getDepthProgram(projection.shaderData);
		const u = (name: string): WebGLUniformLocation | null => info.uniforms.get(name) ?? null;
		const geometry = this.getGeometry(info, elevation.meshN);
		gl.useProgram(info.program);
		gl.bindVertexArray(geometry.vao);
		uploadProjectionUniforms(gl, u, projection.data);
		uploadElevationUniforms(gl, u, elevation, 0);
		for (const offset of worldOffsets) {
			const q = elevationQuad(elevation.bounds, offset);
			if (q[2] <= q[0] + 1e-9 || q[3] <= q[1] + 1e-9) continue;
			gl.uniform4f(u('u_quad'), q[0], q[1], q[2], q[3]);
			gl.uniform1f(u('u_worldOffset'), offset);
			gl.drawElements(gl.TRIANGLES, geometry.indexCount, gl.UNSIGNED_INT, 0);
		}
		gl.bindVertexArray(null);
	}

	/**
	 * Visibility map of the terrain surface (see terrain-elevation.ts) into
	 * the framebuffer currently bound: the mesh drawn flat over the elevation
	 * map's rectangle, comparing each ground point's projected depth with the
	 * surface depth texture (unit 1). Depth test must be off.
	 */
	drawSurfaceVisibility(
		projection: NonNullable<GpuDrawOptions['projection']>,
		depthTexture: WebGLTexture,
		depthRange: [number, number]
	): void {
		const elevation = projection.elevation;
		if (!elevation) return;
		const gl = this.gl;
		const info = this.getAuxProgram(
			this.visibilityPrograms,
			projection.shaderData,
			`#version 300 es
${projection.shaderData.vertexShaderPrelude}
${projection.shaderData.define}
${projectPointSource(true)}
${VISIBILITY_VERTEX_BODY}`,
			VISIBILITY_FRAGMENT
		);
		const u = (name: string): WebGLUniformLocation | null => info.uniforms.get(name) ?? null;
		const geometry = this.getGeometry(info, elevation.meshN);
		gl.useProgram(info.program);
		gl.bindVertexArray(geometry.vao);
		uploadProjectionUniforms(gl, u, projection.data);
		uploadElevationUniforms(gl, u, elevation, 0);
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, depthTexture);
		gl.uniform1i(u('u_depth'), 1);
		gl.uniform2f(u('u_depthRange'), depthRange[0], depthRange[1]);
		// The rectangle already lies in the view's world copies: no offset.
		gl.uniform4f(u('u_quad'), ...elevation.bounds);
		gl.drawElements(gl.TRIANGLES, geometry.indexCount, gl.UNSIGNED_INT, 0);
		gl.bindVertexArray(null);
	}

	private getDepthProgram(shaderData: ProjectionShaderData): ProgramInfo {
		return this.getAuxProgram(
			this.depthPrograms,
			shaderData,
			vertexSource(shaderData, true),
			GROUND_FRAGMENT_SOURCE
		);
	}

	/** Terrain helper programs, cached per projection variant. */
	private getAuxProgram(
		cache: Map<string, ProgramInfo>,
		shaderData: ProjectionShaderData,
		vertexSrc: string,
		fragmentSrc: string
	): ProgramInfo {
		const key = variantKey(shaderData, true);
		const cached = cache.get(key);
		if (cached) return cached;
		const info: ProgramInfo = { ...buildProgram(this.gl, vertexSrc, fragmentSrc), vaos: new Map() };
		cache.set(key, info);
		return info;
	}

	/**
	 * Create a per-layer arrow instance store. The renderer may be shared by
	 * several layers on one GL context, so instances (and their VAOs) belong to
	 * the layer, not the renderer.
	 */
	createArrowInstances(): ArrowInstances {
		const buffer = this.gl.createBuffer();
		if (!buffer) throw new Error('gpu: could not create arrow instance buffer');
		return { buffer, capacityBytes: 0, count: 0, vaos: new Map() };
	}

	deleteArrowInstances(instances: ArrowInstances): void {
		const gl = this.gl;
		gl.deleteBuffer(instances.buffer);
		for (const vao of instances.vaos.values()) gl.deleteVertexArray(vao);
		instances.vaos.clear();
		instances.count = 0;
	}

	/**
	 * Upload the instanced arrow states (ARROW_INSTANCE_FLOATS per arrow). The
	 * buffer persists; call once per data/viewport change, not per frame.
	 */
	setArrowInstances(instances: ArrowInstances, data: Float32Array): void {
		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, instances.buffer);
		if (data.byteLength > instances.capacityBytes) {
			gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
			instances.capacityBytes = data.byteLength;
		} else {
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
		}
		instances.count = data.length / ARROW_INSTANCE_FLOATS;
	}

	/** Draw an arrow instance store as a screen-space overlay pass. */
	drawArrows(opts: {
		instances: ArrowInstances;
		projection: GpuDrawOptions['projection'];
		/** Icon box size in pixels. */
		sizePx: number;
		/** Stroke RGB 0..1. */
		color: [number, number, number];
		opacity: number;
		/** Temporal blend factor between the instances' prev/cur states. */
		mix: number;
		/** Fractional zoom gating the anchors' visibility thresholds. */
		zoomFrac: number;
		/** Drawing buffer size in CSS pixels. */
		viewport: [number, number];
		/** Flat-mercator screen length of the shader's foreshortening probe step. */
		refStepPx: number;
		worldOffsets?: number[];
	}): void {
		const instances = opts.instances;
		if (instances.count === 0) return;
		const gl = this.gl;
		const { shaderData, data, elevation } = opts.projection;
		const info = this.getArrowProgram(shaderData, elevation !== undefined);
		const u = (name: string): WebGLUniformLocation | null => info.uniforms.get(name) ?? null;

		gl.useProgram(info.program);
		gl.bindVertexArray(this.getArrowVao(instances, shaderData, elevation !== undefined));

		uploadProjectionUniforms(gl, u, data);
		if (elevation) uploadElevationUniforms(gl, u, elevation, 0);

		gl.uniform1f(u('u_mix'), opts.mix);
		gl.uniform1f(u('u_zoomFrac'), opts.zoomFrac);
		gl.uniform1f(u('u_sizePx'), opts.sizePx);
		gl.uniform2f(u('u_viewport'), opts.viewport[0], opts.viewport[1]);
		gl.uniform1f(u('u_refStepPx'), opts.refStepPx);
		gl.uniform3f(u('u_color'), opts.color[0], opts.color[1], opts.color[2]);
		gl.uniform1f(u('u_opacity'), opts.opacity);

		for (const offset of opts.worldOffsets ?? [0]) {
			gl.uniform1f(u('u_worldOffset'), offset);
			if (elevation) uploadSurfaceQuad(gl, u, elevation, offset);
			gl.drawArraysInstanced(gl.TRIANGLES, 0, ARROW_TEMPLATE.length / 3, instances.count);
		}

		gl.bindVertexArray(null);
	}

	dispose(): void {
		const gl = this.gl;
		for (const entry of this.residentTextures) this.deleteValueTexture(entry);
		this.textureLabels.clear();
		for (const { texture } of this.lutTextures.values()) gl.deleteTexture(texture);
		this.lutTextures.clear();
		for (const mask of this.clipMasks.values()) {
			if (mask) gl.deleteTexture(mask.texture);
		}
		this.clipMasks.clear();
		for (const { points, polygons, centres, neighbours } of this.latbandMeshes.values()) {
			gl.deleteTexture(points);
			gl.deleteTexture(polygons);
			gl.deleteTexture(centres);
			gl.deleteTexture(neighbours ?? null);
		}
		this.latbandMeshes.clear();
		if (this.emptyVao) {
			gl.deleteVertexArray(this.emptyVao);
			this.emptyVao = null;
		}
		for (const { program, vaos } of [
			...this.programs.values(),
			...this.depthPrograms.values(),
			...this.visibilityPrograms.values()
		]) {
			gl.deleteProgram(program);
			for (const { vao } of vaos.values()) gl.deleteVertexArray(vao);
		}
		this.programs.clear();
		this.depthPrograms.clear();
		this.visibilityPrograms.clear();
		for (const { program } of this.arrowPrograms.values()) {
			gl.deleteProgram(program);
		}
		this.arrowPrograms.clear();
		for (const mesh of this.meshBuffers.values()) {
			gl.deleteBuffer(mesh.vertices);
			gl.deleteBuffer(mesh.indices);
		}
		this.meshBuffers.clear();
		if (this.arrowTemplateBuffer) {
			gl.deleteBuffer(this.arrowTemplateBuffer);
			this.arrowTemplateBuffer = null;
		}
		if (this.warmClearFbo) {
			gl.deleteFramebuffer(this.warmClearFbo);
			this.warmClearFbo = null;
		}
	}

	/**
	 * Subdivision of the quad for projectTile variants: the globe projection is
	 * non-linear, so the rectangle must be a mesh to curve around the sphere.
	 * 128 cells across the whole world keep the silhouette smooth at low zoom.
	 * Terrain draws pick a denser mesh per view (GpuElevationMap.meshN).
	 */
	private static readonly MESH_N = 128;

	private getMeshBuffers(n: number): {
		vertices: WebGLBuffer;
		indices: WebGLBuffer;
		indexCount: number;
	} {
		const cached = this.meshBuffers.get(n);
		if (cached) return cached;
		const gl = this.gl;

		const vertices = new Float32Array((n + 1) * (n + 1) * 2);
		let k = 0;
		for (let j = 0; j <= n; j++) {
			for (let i = 0; i <= n; i++) {
				vertices[k++] = i / n;
				vertices[k++] = j / n;
			}
		}
		const indices = new Uint32Array(n * n * 6);
		k = 0;
		for (let j = 0; j < n; j++) {
			for (let i = 0; i < n; i++) {
				const a = j * (n + 1) + i;
				const b = a + 1;
				const c = a + n + 1;
				const d = c + 1;
				indices[k++] = a;
				indices[k++] = c;
				indices[k++] = b;
				indices[k++] = b;
				indices[k++] = c;
				indices[k++] = d;
			}
		}

		const vertexBuffer = gl.createBuffer();
		const indexBuffer = gl.createBuffer();
		if (!vertexBuffer || !indexBuffer) throw new Error('gpu: could not create mesh buffers');
		gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
		gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

		const mesh = { vertices: vertexBuffer, indices: indexBuffer, indexCount: k };
		this.meshBuffers.set(n, mesh);
		return mesh;
	}

	private getProgram(
		spec: FragmentShaderSpec,
		shaderData: ProjectionShaderData,
		elevated: boolean
	): ProgramInfo {
		const key = `${shaderKey(spec)}|${variantKey(shaderData, elevated)}`;
		const cached = this.programs.get(key);
		if (cached) return cached;

		// Active uniforms are enumerated by buildProgram: the per-layer uniform
		// set varies per shader variant, so a fixed name list would not fit.
		const vertex =
			spec.layers[0].gridKind === 'latband'
				? latbandVertexSource(shaderData, elevated, latbandSmooth(spec.interpolation))
				: vertexSource(shaderData, elevated);
		const info: ProgramInfo = {
			...buildProgram(this.gl, vertex, fragmentSource(spec)),
			vaos: new Map()
		};
		this.programs.set(key, info);
		return info;
	}

	/** The program's VAO for a mesh density. */
	private getGeometry(
		info: ProgramInfo,
		meshN: number
	): { vao: WebGLVertexArrayObject; indexCount: number } {
		const cached = info.vaos.get(meshN);
		if (cached) return cached;
		const gl = this.gl;
		const vao = gl.createVertexArray();
		if (!vao) throw new Error('gpu: could not create VAO');
		gl.bindVertexArray(vao);
		const mesh = this.getMeshBuffers(meshN);
		gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
		const aUv = gl.getAttribLocation(info.program, 'a_uv');
		gl.enableVertexAttribArray(aUv);
		gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
		gl.bindVertexArray(null);
		const geometry = { vao, indexCount: mesh.indexCount };
		info.vaos.set(meshN, geometry);
		return geometry;
	}

	private getArrowProgram(
		shaderData: ProjectionShaderData,
		elevated: boolean
	): {
		program: WebGLProgram;
		uniforms: Map<string, WebGLUniformLocation>;
	} {
		const key = variantKey(shaderData, elevated);
		const cached = this.arrowPrograms.get(key);
		if (cached) return cached;

		const info = buildProgram(
			this.gl,
			arrowVertexSource(shaderData, elevated),
			ARROW_FRAGMENT_SOURCE,
			'gpu arrows'
		);
		this.arrowPrograms.set(key, info);
		return info;
	}

	/** VAO tying a layer's instance buffer to the projection variant's program. */
	private getArrowVao(
		instances: ArrowInstances,
		shaderData: ProjectionShaderData,
		elevated: boolean
	): WebGLVertexArrayObject {
		const key = variantKey(shaderData, elevated);
		const cached = instances.vaos.get(key);
		if (cached) return cached;

		const gl = this.gl;
		const { program } = this.getArrowProgram(shaderData, elevated);
		if (!this.arrowTemplateBuffer) {
			const buffer = gl.createBuffer();
			if (!buffer) throw new Error('gpu: could not create arrow template buffer');
			gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
			gl.bufferData(gl.ARRAY_BUFFER, ARROW_TEMPLATE, gl.STATIC_DRAW);
			this.arrowTemplateBuffer = buffer;
		}

		const vao = gl.createVertexArray();
		if (!vao) throw new Error('gpu: could not create arrow VAO');
		gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.arrowTemplateBuffer);
		const aTemplate = gl.getAttribLocation(program, 'a_template');
		gl.enableVertexAttribArray(aTemplate);
		gl.vertexAttribPointer(aTemplate, 3, gl.FLOAT, false, 0, 0);

		// Per-instance state: anchor + previous/current samples + alphas.
		gl.bindBuffer(gl.ARRAY_BUFFER, instances.buffer);
		const stride = ARROW_INSTANCE_FLOATS * 4;
		const instanceAttribute = (name: string, size: number, offsetFloats: number): void => {
			const location = gl.getAttribLocation(program, name);
			if (location < 0) return;
			gl.enableVertexAttribArray(location);
			gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offsetFloats * 4);
			gl.vertexAttribDivisor(location, 1);
		};
		instanceAttribute('a_anchor', 2, 0);
		instanceAttribute('a_prev', 4, 2);
		instanceAttribute('a_cur', 4, 6);
		instanceAttribute('a_alpha', 2, 10);
		instanceAttribute('a_threshold', 1, 12);
		gl.bindVertexArray(null);

		instances.vaos.set(key, vao);
		return vao;
	}
}

/** Union of mercator quads (top-left / bottom-right convention). */
const unionQuad = (quads: [number, number, number, number][]): [number, number, number, number] => {
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (const [qx0, qy0, qx1, qy1] of quads) {
		x0 = Math.min(x0, qx0);
		y0 = Math.min(y0, qy0);
		x1 = Math.max(x1, qx1);
		y1 = Math.max(y1, qy1);
	}
	return [x0, y0, x1, y1];
};
