/**
 * A native ICON grid's field on a regular lattice, for what samples a field
 * at arbitrary points in a shader: the particles, and the raster of a view
 * zoomed out so far that the grid's mesh (latband-mesh.ts) would put several
 * of its polygons into every pixel. Every lattice node reads the cell nearest
 * to it. Which cell that is depends on the grid alone, so the lookup is made
 * once per grid, in slices that leave the page responsive, and a field is a
 * gather over it from then on. The lattice is as fine as the cells up to a
 * node budget; between its nodes the shader interpolates as on any regular
 * grid.
 */
import type { LatBandGrid } from '../grids/latband/latband';
import { NO_CELL } from '../grids/latband/triangulation';
import { radiansToDegrees } from '../utils/math';

import { computeGridUniforms } from './grid-uniforms';
import type { GpuGridUniforms } from './grid-uniforms';

/**
 * Nodes the lattice of the particles may have: every field on it is a
 * texture of that size per timestep.
 */
const LATTICE_MAX_NODES = 500_000;

/** Main-thread time a slice of the lookup may take before it yields. */
const SLICE_MS = 6;

/** The node spacing in degrees of a grid's lattice of at most `maxNodes` nodes. */
export const latticeStep = (grid: LatBandGrid, maxNodes = LATTICE_MAX_NODES): number => {
	const [west, south, east, north] = grid.getBounds();
	const budget = Math.sqrt(((east - west) * (north - south)) / maxNodes);
	return Math.max(radiansToDegrees(grid.spacing), budget);
};

export class LatBandLattice {
	/** The lattice as a regular grid, as the shaders sample one. */
	readonly gridUniforms: GpuGridUniforms;
	/** Per node, row-major from the south-west: the nearest cell, NO_CELL off the grid. */
	private cells: Uint32Array;
	private fields = new WeakMap<Float32Array, Float32Array>();

	private constructor(cells: Uint32Array, gridUniforms: GpuGridUniforms) {
		this.cells = cells;
		this.gridUniforms = gridUniforms;
	}

	/** A cell array of the grid on the lattice (NaN off the grid), kept while the array lives. */
	field(values: Float32Array): Float32Array {
		let field = this.fields.get(values);
		if (!field) {
			const cells = this.cells;
			field = new Float32Array(cells.length);
			for (let i = 0; i < cells.length; i++) {
				field[i] = cells[i] === NO_CELL ? NaN : values[cells[i]];
			}
			this.fields.set(values, field);
		}
		return field;
	}

	static async build(grid: LatBandGrid, step = latticeStep(grid)): Promise<LatBandLattice> {
		const [west, south, east, north] = grid.getBounds();
		const global = east - west >= 360 - 1e-6;
		// A global lattice closes around the globe and ends on the poles
		const nx = global ? Math.round(360 / step) : Math.ceil((east - west) / step) + 1;
		const ny = global ? Math.round(180 / step) + 1 : Math.ceil((north - south) / step) + 1;
		const dx = global ? 360 / nx : step;
		const dy = global ? 180 / (ny - 1) : step;

		const cells = new Uint32Array(nx * ny);
		let sliceStart = performance.now();
		for (let j = 0; j < ny; j++) {
			const lat = Math.min(90, south + j * dy);
			for (let i = 0; i < nx; i++) {
				const cell = grid.findCell(lat, west + i * dx);
				cells[j * nx + i] = cell < 0 ? NO_CELL : cell;
			}
			if (performance.now() - sliceStart > SLICE_MS) {
				await new Promise((resolve) => setTimeout(resolve));
				sliceStart = performance.now();
			}
		}
		const gridUniforms = computeGridUniforms(
			{ type: 'regular', nx, ny, lonMin: west, latMin: south, dx, dy },
			null
		);
		return new LatBandLattice(cells, gridUniforms);
	}
}

// Per grid by node spacing: budgets that leave a grid's lattice as fine as
// its cells share the one lattice.
const lattices = new WeakMap<LatBandGrid, Map<number, LatBandLattice | Promise<LatBandLattice>>>();

/**
 * The lattice of a grid with at most `maxNodes` nodes, or the promise of it
 * while its lookup is being made.
 */
export const latbandLattice = (
	grid: LatBandGrid,
	maxNodes = LATTICE_MAX_NODES
): LatBandLattice | Promise<LatBandLattice> => {
	let bySteps = lattices.get(grid);
	if (!bySteps) {
		bySteps = new Map();
		lattices.set(grid, bySteps);
	}
	const step = latticeStep(grid, maxNodes);
	let lattice = bySteps.get(step);
	if (!lattice) {
		lattice = LatBandLattice.build(grid, step).then((built) => {
			bySteps.set(step, built);
			return built;
		});
		bySteps.set(step, lattice);
	}
	return lattice;
};
