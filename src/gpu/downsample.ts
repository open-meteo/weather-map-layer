/**
 * NaN-aware box downsampling of a regular grid, for the low-zoom contour
 * pass: below a few screen pixels per cell the bilinear derivative of the
 * full-resolution field speckles, so the isolines sample a coarser copy whose
 * cells stay comfortably larger than a pixel. The particle pass can advect
 * through such a copy of a vector field too (fieldDownsample), averaged by
 * component. Cached per source array (one per timestep/viewport) and factor.
 */
import type { GpuGridUniforms } from './grid-uniforms';

interface DownsampledGrid {
	values: Float32Array;
	nx: number;
	ny: number;
}

const cache = new WeakMap<Float32Array, Map<string, DownsampledGrid>>();

export const downsampleRegular = (
	values: Float32Array,
	nx: number,
	ny: number,
	factor: number,
	/** Cells skipped at the start of each axis, aligning blocks across crops. */
	skipX = 0,
	skipY = 0
): DownsampledGrid | undefined => {
	const outNx = Math.floor((nx - skipX) / factor);
	const outNy = Math.floor((ny - skipY) / factor);
	if (outNx < 2 || outNy < 2) return undefined;

	let byFactor = cache.get(values);
	const key = `${factor}:${skipX}:${skipY}`;
	const cached = byFactor?.get(key);
	if (cached) return cached;

	const out = new Float32Array(outNx * outNy);
	for (let j = 0; j < outNy; j++) {
		for (let i = 0; i < outNx; i++) {
			let sum = 0;
			let count = 0;
			const j0 = skipY + j * factor;
			const i0 = skipX + i * factor;
			for (let dj = 0; dj < factor; dj++) {
				const row = (j0 + dj) * nx + i0;
				for (let di = 0; di < factor; di++) {
					const v = values[row + di];
					if (Number.isFinite(v)) {
						sum += v;
						count++;
					}
				}
			}
			out[j * outNx + i] = count > 0 ? sum / count : NaN;
		}
	}

	const result: DownsampledGrid = { values: out, nx: outNx, ny: outNy };
	if (!byFactor) {
		byFactor = new Map();
		cache.set(values, byFactor);
	}
	byFactor.set(key, result);
	return result;
};

/** Cells to skip per axis so the blocks line up with the uncropped grid. */
const blockSkip = (
	g: GpuGridUniforms,
	factor: number,
	fullOrigin?: [number, number]
): [number, number] => {
	if (!fullOrigin) return [0, 0];
	const kx = Math.round((g.originX - fullOrigin[0]) / g.dx);
	const ky = Math.round((g.originY - fullOrigin[1]) / g.dy);
	return [((-kx % factor) + factor) % factor, ((-ky % factor) + factor) % factor];
};

/** Uniforms of the lattice the blocks of `g` form. */
const coarseUniforms = (
	g: GpuGridUniforms,
	factor: number,
	skipX: number,
	skipY: number,
	ds: { nx: number; ny: number }
): GpuGridUniforms => {
	// Box averaging over factor×factor cells puts the coarse cell centre half
	// a block further in than the (alignment-shifted) origin. On a wrapping
	// grid the seam cell spans what the whole blocks leave of the circle: one
	// step on a full-circle grid (GFS), two on one stored a point short of the
	// seam (ICON) — the native grid's double-width rule (grid-uniforms.ts)
	// applied to the coarse lattice tells them apart.
	const dx = g.dx * factor;
	return {
		...g,
		nx: ds.nx,
		ny: ds.ny,
		originX: g.originX + g.dx * (skipX + (factor - 1) / 2),
		originY: g.originY + g.dy * (skipY + (factor - 1) / 2),
		dx,
		dy: g.dy * factor,
		wrapLastCellDouble: g.lonWrap && ds.nx * Math.abs(dx) < 360 - 0.5 * Math.abs(dx)
	};
};

interface DownsampledVectorGrid {
	values: Float32Array;
	directions: Float32Array;
	nx: number;
	ny: number;
}

const vectorCache = new WeakMap<Float32Array, Map<string, DownsampledVectorGrid>>();

/**
 * A box-downsampled copy of a regular or projected grid's vector field, with
 * the uniforms of the coarse lattice on the same axes. The field comes as the
 * protocol stores it, magnitude + direction (where the flow comes from, in
 * degrees). A block is the mean of its points' east/north components, since
 * directions cannot be averaged across 0/360, written back in the stored form
 * so the particle pass reads coarse and native fields alike. The blocks are
 * anchored to the uncropped grid (`fullOrigin`), so the coarse field stays put
 * when panning re-crops the data. Undefined when the crop is too small.
 */
export const downsampleVectorGrid = (
	values: Float32Array,
	directions: Float32Array,
	g: GpuGridUniforms,
	factor: number,
	fullOrigin?: [number, number]
):
	{ values: Float32Array; directions: Float32Array; gridUniforms: GpuGridUniforms } | undefined => {
	const [skipX, skipY] = blockSkip(g, factor, fullOrigin);
	const nx = Math.floor((g.nx - skipX) / factor);
	const ny = Math.floor((g.ny - skipY) / factor);
	if (nx < 2 || ny < 2) return undefined;

	let byFactor = vectorCache.get(values);
	const key = `${factor}:${skipX}:${skipY}`;
	let ds = byFactor?.get(key);
	if (!ds) {
		const outValues = new Float32Array(nx * ny);
		const outDirections = new Float32Array(nx * ny);
		for (let j = 0; j < ny; j++) {
			for (let i = 0; i < nx; i++) {
				let east = 0;
				let north = 0;
				let count = 0;
				const j0 = skipY + j * factor;
				const i0 = skipX + i * factor;
				for (let dj = 0; dj < factor; dj++) {
					const row = (j0 + dj) * g.nx + i0;
					for (let di = 0; di < factor; di++) {
						const magnitude = values[row + di];
						const direction = directions[row + di];
						if (!Number.isFinite(magnitude) || !Number.isFinite(direction)) continue;
						const bearing = ((direction + 180) * Math.PI) / 180;
						east += magnitude * Math.sin(bearing);
						north += magnitude * Math.cos(bearing);
						count++;
					}
				}
				const cell = j * nx + i;
				if (count === 0) {
					outValues[cell] = NaN;
					outDirections[cell] = NaN;
					continue;
				}
				east /= count;
				north /= count;
				outValues[cell] = Math.hypot(east, north);
				outDirections[cell] = ((Math.atan2(east, north) * 180) / Math.PI + 180) % 360;
			}
		}
		ds = { values: outValues, directions: outDirections, nx, ny };
		if (!byFactor) {
			byFactor = new Map();
			vectorCache.set(values, byFactor);
		}
		byFactor.set(key, ds);
	}

	return {
		values: ds.values,
		directions: ds.directions,
		gridUniforms: coarseUniforms(g, factor, skipX, skipY, ds)
	};
};
