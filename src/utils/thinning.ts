/**
 * A field kept at every n-th point of both axes of its grid, for one that only
 * matters in broad strokes: the wind an advected blend is carried along. What
 * is derived from it, held in memory and uploaded shrinks with the square of n.
 */
import type { DimensionRange } from '../types';

/**
 * The points of an axis that are kept: `count` of them from `first` on,
 * counted from the start of `range`. They lie on the multiples of `stride` of
 * the uncropped grid, so every crop of a field keeps the same points, and
 * reach up to both ends of the range or just past them: the thinned field
 * covers all of the full one.
 */
export const thinnedAxis = (
	{ start, end }: DimensionRange,
	stride: number
): { first: number; count: number } => {
	const first = 0 - (start % stride);
	return { first, count: Math.ceil((end - start - 1 - first) / stride) + 1 };
};

/** The value nearest to a point, among those up to `reach` points away. */
const nearestValue = (
	values: Float32Array,
	width: number,
	height: number,
	x: number,
	y: number,
	reach: number
): number => {
	let nearest = NaN;
	let nearestDistance = Infinity;
	for (let j = Math.max(0, y - reach); j <= Math.min(height - 1, y + reach); j++) {
		for (let i = Math.max(0, x - reach); i <= Math.min(width - 1, x + reach); i++) {
			const value = values[j * width + i];
			const distance = (i - x) ** 2 + (j - y) ** 2;
			if (distance < nearestDistance && !Number.isNaN(value)) {
				nearest = value;
				nearestDistance = distance;
			}
		}
	}
	return nearest;
};

/**
 * The values of a field, row-major over `ranges` (rows, then columns), at the
 * points of `thinnedAxis`. A point past the edge takes the value at it, and
 * one without a value the nearest within `stride` points: a model whose data
 * ends inside its grid would otherwise lose up to that many cells along the
 * border. Not a mean, which a field of directions does not have.
 */
export const thinField = (
	values: Float32Array,
	ranges: DimensionRange[],
	stride: number
): Float32Array => {
	const [height, width] = ranges.map(({ start, end }) => end - start);
	const [rows, columns] = ranges.map((range) => thinnedAxis(range, stride));
	const thinned = new Float32Array(rows.count * columns.count);
	for (let j = 0; j < rows.count; j++) {
		const y = Math.min(Math.max(rows.first + j * stride, 0), height - 1);
		for (let i = 0; i < columns.count; i++) {
			const x = Math.min(Math.max(columns.first + i * stride, 0), width - 1);
			const value = values[y * width + x];
			thinned[j * columns.count + i] = Number.isNaN(value)
				? nearestValue(values, width, height, x, y, stride)
				: value;
		}
	}
	return thinned;
};
