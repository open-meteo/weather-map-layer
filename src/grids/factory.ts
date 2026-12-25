import { GaussianGrid } from './gaussian';
import { GridInterface } from './interface';
import { getGeometry, loadGeometry } from './latband/geometry';
import { LatBandGrid } from './latband/latband';
import { ProjectionGrid } from './projected';
import { RegularGrid } from './regular';

import { Bounds, DimensionRange, GridData, InterpolationMethod, SharedGeometry } from '../types';

const GRID_CACHE_MAX = 32;
const gridCache = new Map<string, GridInterface>();

export class GridFactory {
	/**
	 * Loads what a grid needs from outside the bundle before it can be built:
	 * a file-backed grid fetches and triangulates its cell index the first time
	 * it is used. A no-op for every other grid type, so it is safe to await
	 * before any create().
	 */
	static async preload(data: GridData): Promise<void> {
		if (data.type === 'latband') {
			await loadGeometry(data.geometry, data.mesh);
		}
	}

	/**
	 * Preloaded geometry the tile workers need for this grid (see
	 * WorkerPool.share). For a smooth method that includes the cells'
	 * neighbours where the geometry is shared memory: built once here, every
	 * worker reads the one copy. A worker with its own copy of the geometry
	 * builds its own (LatBandGrid.cellNeighbours).
	 */
	static sharedGeometry(data: GridData, method?: InterpolationMethod): SharedGeometry[] {
		if (data.type !== 'latband') return [];
		const geometry = getGeometry(data.geometry);
		if (!geometry) return [];
		const smooth = method !== undefined && method !== 'nearest' && method !== 'linear';
		if (smooth && !(geometry.buffer instanceof ArrayBuffer)) {
			void (this.create(data, null) as LatBandGrid).cellNeighbours;
		}
		return [{ key: data.geometry, geometry }];
	}

	/**
	 * A grid's extent, available without its geometry: a file-backed grid
	 * answers with the extent it declares (LatBandGridData.bounds), every other
	 * grid with its own bounds.
	 */
	static bounds(data: GridData): Bounds {
		if (data.type === 'latband') return data.bounds ?? [-180, -90, 180, 90];
		return this.create(data, null).getBounds();
	}

	/**
	 * A grid's outline as a closed [lon, lat] ring (see
	 * GridInterface.getBoundaryPolygon), available without its geometry: a
	 * file-backed grid that is not loaded yet answers with the box of the
	 * extent it declares, where a caller would otherwise have to load the grid
	 * to draw a border around it.
	 */
	static boundary(data: GridData): Array<[number, number]> {
		if (data.type === 'latband' && !getGeometry(data.geometry)) {
			const [west, south, east, north] = this.bounds(data);
			return [
				[west, south],
				[east, south],
				[east, north],
				[west, north],
				[west, south]
			];
		}
		return this.create(data, null).getBoundaryPolygon();
	}

	static create(data: GridData, ranges: DimensionRange[] | null = null): GridInterface {
		// Grids are immutable after construction, but get rebuilt for every tile
		// message; construction is expensive for projected grids (trig setup).
		const key = `${JSON.stringify(data)}|${ranges?.map((r) => `${r.start}-${r.end}`).join(',') ?? ''}`;
		const cached = gridCache.get(key);
		if (cached) {
			// Re-insert to keep insertion order as LRU order
			gridCache.delete(key);
			gridCache.set(key, cached);
			return cached;
		}
		const grid = this.createUncached(data, ranges);
		gridCache.set(key, grid);
		if (gridCache.size > GRID_CACHE_MAX) {
			gridCache.delete(gridCache.keys().next().value!);
		}
		return grid;
	}

	private static createUncached(data: GridData, ranges: DimensionRange[] | null): GridInterface {
		switch (data.type) {
			case 'gaussian':
				return new GaussianGrid(data, ranges);
			case 'latband': {
				const geometry = getGeometry(data.geometry);
				if (!geometry) {
					throw new Error('await GridFactory.preload(grid) before creating a latband grid');
				}
				return new LatBandGrid(data, geometry.buffer, ranges, geometry.triangulation);
			}
			case 'projectedFromBounds':
			case 'projectedFromProjectedOrigin':
			case 'projectedFromGeographicOrigin':
				return new ProjectionGrid(data, ranges);
			case 'regular':
				return new RegularGrid(data, ranges);
			default: {
				// This ensures exhaustiveness checking
				const _exhaustive: never = data;
				throw new Error(`Unknown grid type: ${_exhaustive}`);
			}
		}
	}
}
