import { GridInterface } from '../grids';
import { PbfWriter } from 'pbf';

import { checkAgainstBounds } from './bounds';
import { ResolvedClippingOptions, createClippingTester } from './clipping';
import { VECTOR_TILE_EXTENT } from './constants';
import { lat2tile, lon2tile, tile2lat } from './math';
import { command, writeLayer, zigzag } from './pbf';

import { Bounds } from '../types';

/**
 * Convert tile x coordinate to longitude without modular wrapping.
 * Unlike tile2lon, this does NOT wrap via % 360, so tile2lonUnwrapped(2^z, z) = 180
 */
const tile2lonUnwrapped = (x: number, z: number): number => {
	return (x / Math.pow(2, z)) * 360 - 180;
};

/** Feature ids stay unique across stacked sources: `source * stride + grid index`. */
const SOURCE_ID_STRIDE = 100_000_000;

/** One concrete domain's native grid + data for the grid-point layer. */
export interface GridPointSource {
	grid: GridInterface;
	values: Float32Array;
	directions?: Float32Array;
}

/**
 * Generate the PBF grid-point layer for a single tile.
 *
 * `sources` are ordered finest-first.  A point from a coarser source is dropped
 * when a finer source already covers that location, so seamless composite domains
 * render the best-available grid everywhere without overlapping markers.  A
 * regular domain simply passes a single-element `sources` array.
 *
 * Computes tile geographic bounds that intersect with `clippingBounds` if defined.
 */
export const generateGridPoints = (
	pbf: PbfWriter,
	sources: GridPointSource[],
	x: number,
	y: number,
	z: number,
	clippingOptions?: ResolvedClippingOptions,
	extent: number = VECTOR_TILE_EXTENT,
	margin: number = 0
) => {
	const features: Array<{
		id: number;
		type: number;
		properties: { value?: number; direction?: number };
		geom: number[];
	}> = [];

	const isInsideClip = createClippingTester(clippingOptions);

	const tileOffsetX = x * extent;
	const tileOffsetY = y * extent;

	// Tile geographic bounds with margin.
	// Use unwrapped longitude to avoid the east edge of the last tile
	const marginFrac = margin / extent;
	const tileBounds: Bounds = [
		tile2lonUnwrapped(x - marginFrac, z),
		tile2lat(y + 1 + marginFrac, z),
		tile2lonUnwrapped(x + 1 + marginFrac, z),
		tile2lat(y - marginFrac, z)
	];

	const clippingBounds = clippingOptions?.bounds;

	// Intersect tile bounds with clippingBounds when defined. A box across the
	// antimeridian (west past east) is two longitude spans, so it only narrows
	// the latitudes here; the test per point below does the rest.
	const clipCrosses = clippingBounds !== undefined && clippingBounds[0] > clippingBounds[2];
	const iterBounds: Bounds = clippingBounds
		? [
				clipCrosses ? tileBounds[0] : Math.max(tileBounds[0], clippingBounds[0]),
				Math.max(tileBounds[1], clippingBounds[1]),
				clipCrosses ? tileBounds[2] : Math.min(tileBounds[2], clippingBounds[2]),
				Math.min(tileBounds[3], clippingBounds[3])
			]
		: tileBounds;

	// If the intersection is empty, skip iteration entirely.
	if (iterBounds[0] > iterBounds[2] || iterBounds[1] > iterBounds[3]) {
		pbf.writeMessage(3, writeLayer, { name: 'grid', extent, features });
		return;
	}

	/** True when a finer source than `sourceIndex` already has data at (lat, lon). */
	const coveredByFiner = (sourceIndex: number, lat: number, lon: number): boolean => {
		for (let j = 0; j < sourceIndex; j++) {
			if (isFinite(sources[j].grid.getLinearInterpolatedValue(sources[j].values, lat, lon))) {
				return true;
			}
		}
		return false;
	};

	sources.forEach((source, sourceIndex) => {
		source.grid.forEachPoint(({ index, lat, lon }) => {
			const worldPx = Math.floor(lon2tile(lon, z) * extent);
			const worldPy = Math.floor(lat2tile(lat, z) * extent);

			const px = worldPx - tileOffsetX;
			const py = worldPy - tileOffsetY;
			if (px < -margin || px > extent + margin) return;
			if (py < -margin || py > extent + margin) return;

			const value = source.values[index];
			if (isNaN(value)) return;

			// `iterBounds` only limits the iteration: a grid may visit points outside
			// of it, and one spanning the globe visits its rows in full.
			if (
				clippingBounds &&
				(checkAgainstBounds(lat, clippingBounds[1], clippingBounds[3]) ||
					checkAgainstBounds(lon, clippingBounds[0], clippingBounds[2]))
			) {
				return;
			}

			if (isInsideClip && !isInsideClip(lon, lat)) {
				return;
			}

			// Skip points already represented by a finer domain to avoid double markers.
			if (sourceIndex > 0 && coveredByFiner(sourceIndex, lat, lon)) {
				return;
			}

			const properties: { value?: number; direction?: number } = {};
			properties.value = Number(value.toFixed(2));
			if (source.directions) {
				properties.direction = source.directions[index];
			}

			features.push({
				id: sourceIndex * SOURCE_ID_STRIDE + index,
				type: 1, // Point
				properties,
				geom: [command(1, 1), zigzag(px), zigzag(py)]
			});
		}, iterBounds);
	});

	// write Layer
	pbf.writeMessage(3, writeLayer, {
		name: 'grid',
		extent,
		features
	});
};
