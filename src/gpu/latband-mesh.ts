/**
 * Mesh of a file-backed native ICON grid (latband.ts) for the GPU layer: the
 * grid's own polygons (LatBandGrid.triangulation, computed once per grid and
 * shared with the CPU tiles), uploaded once and drawn with vertex pulling as
 * fans of triangles around their centres. Every fan triangle reads the
 * values of its polygon's cells, so per fragment 'nearest' picks the closer
 * of its two cells, 'linear' interpolates between them and the centre, and
 * the smooth methods follow the same cubic patch as the tiles. A view draws
 * the polygon ranges around it; nothing is thinned, so the layer keeps the
 * mesh to views where a cell spans a few pixels (latband-lattice.ts draws
 * the others).
 */
import type { LatBandGrid } from '../grids/latband/latband';
import type { LatBandTriangulation } from '../grids/latband/triangulation';

/** Texels per row of the mesh textures (as wide as the value textures). */
export const MESH_TEX_WIDTH = 4096;

/** Vertices drawn per polygon: a fan of six triangles (see POLYGON_CORNERS). */
export const FAN_VERTICES = 18;

/** What a draw needs of a native ICON grid's mesh. */
export interface LatBandMeshDraw {
	/** Uploaded once per grid, keyed by identity. */
	triangulation: LatBandTriangulation;
	/** Polygons in and around the view: (first, count) pairs. */
	ranges: number[];
	/**
	 * The cells next to each cell, when a smooth method draws its cubic patch:
	 * a cell has to span a few pixels for it to show, and below that it only
	 * costs. The table is built and uploaded for the first such draw.
	 */
	neighbours?: Uint32Array;
}

/**
 * The polygon ranges of `grid` around the view (geographic bounds, west/east
 * unwrapped like MapLibre's getBounds), as (first, count) pairs. A view covers
 * one run of polygons per latitude band; runs closer than their own length
 * merge, trading a few off-screen polygons for fewer draw calls.
 */
export const latbandRanges = (
	grid: LatBandGrid,
	view: [west: number, south: number, east: number, north: number]
): number[] => {
	const [west, south, east, north] = view;
	const ranges: number[] = [];
	grid.forEachPolygonRange(south, west, north, east, (first, end) => {
		const last = ranges.length - 2;
		if (last >= 0) {
			const previousEnd = ranges[last] + ranges[last + 1];
			if (first - previousEnd <= Math.max(ranges[last + 1], end - first)) {
				ranges[last + 1] = end - ranges[last];
				return;
			}
		}
		ranges.push(first, end - first);
	});
	return ranges;
};
